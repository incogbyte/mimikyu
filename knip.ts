import type { KnipConfig } from "knip";

const config: KnipConfig = {
  workspaces: {
    ".": {
      entry: ["caido.config.ts", "tests/e2e/**/*.mjs"],
    },
    "agent": {
      // Direct declaration makes the cross-platform optional binaries visible
      // to the Caido asset packager; impers loads Koffi at runtime.
      ignoreDependencies: ["koffi"],
    },
    "packages/shared": {
      project: ["src/**/*.ts"],
    },
    "packages/backend": {
      project: ["src/**/*.ts"],
      ignoreDependencies: ["caido"],
    },
    "packages/frontend": {
      entry: ["src/index.ts"],
      project: ["src/**/*.{ts,vue}"],
    },
  },
};

export default config;
