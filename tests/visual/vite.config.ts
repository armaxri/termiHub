// The rendered visual checks' Vite server (#4712): the app's own config
// (app/vite.config.ts), served from the repo root instead of app/ (#7645), so
// the harness pages under tests/visual/harness/ are reachable. App modules are
// then served as "/app/src/…".
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";

import appConfig from "../../app/vite.config.ts";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(async (env) => {
  const base = (await (typeof appConfig === "function" ? appConfig(env) : appConfig)) as UserConfig;
  return {
    ...base,
    root: repoRoot,
    optimizeDeps: { ...base.optimizeDeps, entries: ["app/src/**/*.{ts,tsx}"] },
  };
});
