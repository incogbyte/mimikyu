import { randomBytes } from "crypto";
import { mkdir, open, readdir, readFile, rename, rm } from "fs/promises";
import path from "path";

import type { Settings } from "shared";

import { SerialQueue } from "./serial";
import type { BackendSDK } from "./types";

const SETTINGS_FILE = "settings.json";

const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  autoStart: true,
  impersonateTarget: "chrome",
  requestTimeoutSeconds: 30,
  verifyTls: true,
  followRedirects: true,
  maxRedirects: 10,
  autoUserAgent: true,
  maximumUploadMiB: 8,
};

export class SettingsStore {
  private settings: Settings | undefined;
  private readonly operations = new SerialQueue();
  private loadError = "Settings have not been loaded";

  public get(): Settings {
    if (this.settings === undefined) throw new Error(this.loadError);
    return { ...this.settings };
  }

  public load(sdk: BackendSDK): Promise<Settings> {
    return this.operations.run(async () => {
      const settingsPath = this.getPath(sdk);
      try {
        await mkdir(path.dirname(settingsPath), { recursive: true });
        const files = await readdir(path.dirname(settingsPath));
        if (files.includes(SETTINGS_FILE)) {
          this.settings = this.parse(
            JSON.parse(await readFile(settingsPath, "utf8")) as unknown,
          );
        } else {
          this.settings = { ...DEFAULT_SETTINGS };
        }
      } catch (error) {
        this.settings = undefined;
        this.loadError = `Failed to load settings: ${String(error)}`;
        throw new Error(this.loadError);
      }
      return this.get();
    });
  }

  public save(sdk: BackendSDK, settings: Settings): Promise<Settings> {
    const snapshot = this.parse(settings);
    return this.operations.run(async () => {
      const settingsPath = this.getPath(sdk);
      const temporaryPath = `${settingsPath}.${randomBytes(16).toString("hex")}.tmp`;
      await mkdir(path.dirname(settingsPath), { recursive: true });
      try {
        const file = await open(temporaryPath, "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify(snapshot, null, 2));
        } finally {
          await file.close();
        }
        await rename(temporaryPath, settingsPath);
      } finally {
        await rm(temporaryPath, { force: true });
      }
      this.settings = { ...snapshot };
      sdk.api.send("settings:updated", this.get());
      return this.get();
    });
  }

  private getPath(sdk: BackendSDK): string {
    return path.join(sdk.meta.path(), SETTINGS_FILE);
  }

  private parse(value: unknown): Settings {
    if (typeof value !== "object" || value === null) {
      throw new Error("Settings file must contain an object");
    }
    const candidate = value as Partial<Settings>;
    const impersonateTarget =
      candidate.impersonateTarget ?? DEFAULT_SETTINGS.impersonateTarget;
    const requestTimeoutSeconds =
      candidate.requestTimeoutSeconds ?? DEFAULT_SETTINGS.requestTimeoutSeconds;
    const verifyTls = candidate.verifyTls ?? DEFAULT_SETTINGS.verifyTls;
    const followRedirects =
      candidate.followRedirects ?? DEFAULT_SETTINGS.followRedirects;
    const maxRedirects =
      candidate.maxRedirects ?? DEFAULT_SETTINGS.maxRedirects;
    const autoUserAgent =
      candidate.autoUserAgent ?? DEFAULT_SETTINGS.autoUserAgent;
    const maximumUploadMiB = candidate.maximumUploadMiB;
    if (
      typeof candidate.enabled !== "boolean" ||
      typeof candidate.autoStart !== "boolean" ||
      typeof impersonateTarget !== "string" ||
      impersonateTarget.length === 0 ||
      impersonateTarget.length > 128 ||
      typeof requestTimeoutSeconds !== "number" ||
      !Number.isFinite(requestTimeoutSeconds) ||
      requestTimeoutSeconds < 1 ||
      requestTimeoutSeconds > 300 ||
      typeof verifyTls !== "boolean" ||
      typeof followRedirects !== "boolean" ||
      typeof maxRedirects !== "number" ||
      !Number.isInteger(maxRedirects) ||
      maxRedirects < 0 ||
      maxRedirects > 50 ||
      typeof autoUserAgent !== "boolean" ||
      typeof maximumUploadMiB !== "number" ||
      !Number.isSafeInteger(maximumUploadMiB) ||
      maximumUploadMiB < 0 ||
      maximumUploadMiB > 1_048_576
    ) {
      throw new Error("Settings file contains invalid values");
    }
    return {
      enabled: candidate.enabled,
      autoStart: candidate.autoStart,
      impersonateTarget,
      requestTimeoutSeconds,
      verifyTls,
      followRedirects,
      maxRedirects,
      autoUserAgent,
      maximumUploadMiB,
    };
  }
}
