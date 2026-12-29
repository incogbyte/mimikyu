import { type ChildProcess, spawn } from "child_process";
import { randomBytes } from "crypto";
import { constants } from "fs";
import { access } from "fs/promises";
import os from "os";
import path from "path";

import type { Result, TransportStatus } from "shared";

import { SerialQueue } from "./serial";
import type { BackendSDK } from "./types";

const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 5_000;
const AGENT_VERSION = "0.1.0";

export type AgentRequestEvent = {
  event: "request";
  trace: string;
  outcome: "succeeded" | "failed";
  statusCode?: number;
  durationMs: number;
  error?: string;
};

type ReadyEvent = {
  event: "ready";
  port: number;
  token: string;
  version: string;
};

export class AgentService {
  private child: ChildProcess | undefined;
  private readonly exitedChildren = new WeakSet<ChildProcess>();
  private readonly operations = new SerialQueue();
  private status: TransportStatus;
  private port: number | undefined;
  private token: string | undefined;

  public constructor(
    private readonly sdk: BackendSDK,
    private readonly onRequestEvent: (event: AgentRequestEvent) => void,
    private readonly onExit: (reason: string) => void = () => {},
  ) {
    this.status = {
      state: "idle",
      version: AGENT_VERSION,
      platform: `${os.platform()}/${os.arch()}`,
      impersonation: "unknown",
    };
  }

  public getStatus(): TransportStatus {
    return { ...this.status };
  }

  public setRoutingError(error: string): void {
    this.setStatus({ routingError: error });
  }

  public getConnectionDetails(): { port: number; token: string } | undefined {
    if (
      this.status.state !== "running" ||
      this.port === undefined ||
      this.token === undefined
    ) {
      return undefined;
    }
    return { port: this.port, token: this.token };
  }

  public start(): Promise<Result<TransportStatus>> {
    return this.operations.run(() => this.startInternal());
  }

  private async startInternal(): Promise<Result<TransportStatus>> {
    if (this.status.state === "running") {
      return { kind: "Ok", value: this.getStatus() };
    }

    this.setStatus({
      state: "starting",
      impersonation: "unknown",
      error: undefined,
      routingError: undefined,
    });

    const runtimeProcess = (
      globalThis as unknown as {
        process?: { env?: Record<string, string | undefined> };
      }
    ).process;
    const environment = runtimeProcess?.env ?? {};
    const agentPath =
      environment.MIMIKYU_AGENT_PATH ??
      path.join(this.sdk.meta.assetsPath(), "server.mjs");
    const token = randomBytes(32).toString("hex");

    try {
      const nodePath = await this.findNodeExecutable(environment);
      const child = spawn(nodePath, [agentPath], {
        cwd: path.dirname(agentPath),
        env: {
          ...environment,
          MIMIKYU_AGENT_HOST: "127.0.0.1",
          MIMIKYU_AGENT_PORT: "0",
          MIMIKYU_TOKEN: token,
        },
        stdio: ["ignore", "pipe", "pipe"],
      } as never);
      this.child = child;
      const ready = await this.waitUntilReady(child);
      if (ready.version !== AGENT_VERSION) {
        throw new Error(
          `Agent version mismatch: expected ${AGENT_VERSION}, received ${ready.version}`,
        );
      }
      this.port = ready.port;
      this.token = ready.token;
      this.setStatus({
        state: "running",
        port: ready.port,
        impersonation: "ready",
        error: undefined,
      });
      return { kind: "Ok", value: this.getStatus() };
    } catch (error) {
      await this.terminateChild().catch(() => {});
      const message =
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
          ? "Node.js 20+ was not found. Install Node.js or set MIMIKYU_AGENT_NODE to its executable path"
          : String(error);
      return this.fail(message);
    }
  }

  private async findNodeExecutable(
    environment: Record<string, string | undefined>,
  ): Promise<string> {
    const configured = environment.MIMIKYU_AGENT_NODE;
    if (configured !== undefined && configured !== "") return configured;

    const executable = os.platform() === "win32" ? "node.exe" : "node";
    const home = environment.HOME ?? os.homedir();
    const candidates = [
      environment.npm_node_execpath,
      environment.NVM_BIN === undefined
        ? undefined
        : path.join(environment.NVM_BIN, executable),
      path.join(home, ".nvm", "current", "bin", executable),
      os.platform() === "darwin"
        ? path.join("/opt/homebrew/bin", executable)
        : undefined,
      path.join("/usr/local/bin", executable),
      path.join("/usr/bin", executable),
      path.join(home, ".volta", "bin", executable),
      path.join(home, ".asdf", "shims", executable),
      path.join(home, ".local", "share", "mise", "shims", executable),
      environment.ProgramFiles === undefined
        ? undefined
        : path.join(environment.ProgramFiles, "nodejs", executable),
    ].filter((candidate): candidate is string => candidate !== undefined);

    for (const candidate of candidates) {
      try {
        await access(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Try the next installation location.
      }
    }
    return executable;
  }

  public stop(): Promise<Result<TransportStatus>> {
    return this.operations.run(async () => {
      this.setStatus({ state: "stopping", error: undefined });
      try {
        await this.terminateChild();
      } catch (error) {
        return this.fail(String(error));
      }
      this.port = undefined;
      this.token = undefined;
      this.setStatus({
        state: "idle",
        port: undefined,
        impersonation: "unknown",
        error: undefined,
      });
      return { kind: "Ok", value: this.getStatus() };
    });
  }

  private waitUntilReady(child: ChildProcess): Promise<ReadyEvent> {
    return new Promise((resolve, reject) => {
      let buffer = "";
      let settled = false;
      const timeout = setTimeout(
        () => settle(() => reject(new Error("Agent startup timed out"))),
        START_TIMEOUT_MS,
      );

      const settle = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        callback();
      };

      child.stdout?.on("data", (data) => {
        buffer += String(data);
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines)
          this.handleAgentLine(line, resolve, reject, settle);
      });
      child.stderr?.on("data", (data) => {
        const message = String(data).trim();
        if (message !== "")
          this.sdk.console.error(`[Mimikyu agent] ${message}`);
      });
      child.once("error", (error) => {
        this.exitedChildren.add(child);
        settle(() => reject(error));
      });
      child.once("close", (code, signal) => {
        this.exitedChildren.add(child);
        if (this.child !== child) return;
        this.child = undefined;
        this.onExit(
          `Mimikyu agent exited with ${code === null ? `signal ${String(signal)}` : `code ${code}`}`,
        );
        settle(() => reject(new Error("Mimikyu agent exited during startup")));
      });
    });
  }

  private handleAgentLine(
    line: string,
    resolve: (event: ReadyEvent) => void,
    reject: (error: Error) => void,
    settle: (callback: () => void) => void,
  ): void {
    if (line.trim() === "") return;
    try {
      const event = JSON.parse(line) as {
        event?: string;
        port?: number;
        token?: string;
        version?: string;
        state?: string;
        trace?: string;
        outcome?: "succeeded" | "failed";
        statusCode?: number;
        durationMs?: number;
        error?: string;
      };
      if (
        event.event === "ready" &&
        typeof event.port === "number" &&
        typeof event.token === "string" &&
        typeof event.version === "string"
      ) {
        settle(() => resolve(event as ReadyEvent));
        return;
      }
      if (event.event === "impersonation") {
        this.setStatus({
          impersonation: event.state === "ready" ? "ready" : "unavailable",
          error:
            event.state === "ready"
              ? undefined
              : (event.error ?? "Impersonation transport is unavailable"),
        });
        return;
      }
      if (
        event.event === "request" &&
        typeof event.trace === "string" &&
        (event.outcome === "succeeded" || event.outcome === "failed")
      ) {
        this.onRequestEvent(event as AgentRequestEvent);
      }
    } catch {
      this.sdk.console.log(`[Mimikyu agent] ${line}`);
    }
    void reject;
  }

  private async terminateChild(): Promise<void> {
    const child = this.child;
    if (child === undefined) return;
    if (this.child === child) this.child = undefined;
    if (this.exitedChildren.has(child)) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      let forced: Timeout | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (forced !== undefined) clearTimeout(forced);
        resolve();
      };
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        forced = setTimeout(() => {
          this.sdk.console.error(
            "[Mimikyu] Agent process did not confirm exit after SIGKILL",
          );
          finish();
        }, STOP_TIMEOUT_MS);
      }, STOP_TIMEOUT_MS);
      child.once("close", () => {
        this.exitedChildren.add(child);
        finish();
      });
      child.kill("SIGTERM");
      if (this.exitedChildren.has(child)) finish();
    });
  }

  private setStatus(update: Partial<TransportStatus>): void {
    this.status = { ...this.status, ...update };
    this.sdk.api.send("transport:status", this.getStatus());
  }

  private fail(error: string): Result<TransportStatus> {
    this.setStatus({
      state: "error",
      port: undefined,
      impersonation: "unavailable",
      error,
    });
    return { kind: "Error", error };
  }
}
