import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * Loading-toast guard (#9497).
 *
 * A loading toast has no close button: it sits over the terminal until its
 * work ends. Work running in the background (an automation or scheduled run,
 * an agent setup or update, a bulk reconnect) goes through the shared
 * `toast.progress` instead, which always offers Hide and offers Stop where the
 * work can be stopped. So a bare `toast.loading(` outside the toast layer is
 * allowed only for the short actions in {@link ALLOWED}, each with its reason,
 * or as work pending its move onto `toast.progress` (#9518).
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOAST_LAYER = join(SRC_DIR, "components", "ui", "Toast");

/** The `toast.loading(` sites outside the toast layer: file → how many, and why. */
const ALLOWED: Record<string, { count: number; why: string }> = {
  "components/FileEditor/FileEditor.tsx": { count: 1, why: "short: save a copy" },
  "components/Plugins/usePluginFileInstall.ts": { count: 1, why: "short: validate a plugin" },
  "components/Plugins/usePluginUpdateDownload.tsx": {
    count: 1,
    why: "short: download one plugin update",
  },
  "components/Settings/PluginCatalogSettings.tsx": {
    count: 1,
    why: "short: download one catalog plugin",
  },
  "components/Settings/PluginUrlInstall.tsx": { count: 1, why: "short: download one plugin" },
  "store/slices/pluginsSlice.ts": {
    count: 4,
    why: "short: install, uninstall, enable, disable a plugin",
  },
  "store/slices/tunnelSlice.ts": { count: 3, why: "short: start, stop a tunnel" },
  "store/serviceDeleteUndo.ts": { count: 1, why: "short: delete a tunnel or file server" },
  "utils/connectSavedConnection.ts": {
    count: 2,
    why: "connecting: its toast carries Abort and resolves into the connect outcome",
  },
  "components/RemoteDesktop/fileTransfer.ts": { count: 2, why: "pending #9518" },
  "hooks/transferFeedback.ts": { count: 2, why: "pending #9518" },
  "hooks/transferBatch.ts": { count: 1, why: "pending #9518" },
  "hooks/useFileDragOut.ts": { count: 2, why: "pending #9518" },
  "hooks/useInterruptedFolderPastes.ts": { count: 1, why: "pending #9518" },
  "services/folderWalkGuard.ts": { count: 1, why: "pending #9518" },
};

/** Every production `.ts`/`.tsx` file under `app/src/`, tests and the toast layer excluded. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (full === TOAST_LAYER) continue;
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "test" || entry === "__mocks__") continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** How many `toast.loading(` calls `text` makes, comment lines skipped. */
export function loadingCalls(text: string): number {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .reduce((n, line) => n + (line.match(/\btoast\.loading\(/g)?.length ?? 0), 0);
}

/** Every file's `toast.loading(` count, keyed by its path under `app/src/`. */
function loadingSites(): Record<string, number> {
  const sites: Record<string, number> = {};
  for (const file of sourceFiles(SRC_DIR)) {
    const count = loadingCalls(readFileSync(file, "utf8"));
    if (count > 0) sites[relative(SRC_DIR, file).split(sep).join("/")] = count;
  }
  return sites;
}

describe("loading-toast guard (#9497)", () => {
  it("counts calls, not comments", () => {
    expect(loadingCalls('// toast.loading("x")\n * toast.loading(\nconst a = 1;')).toBe(0);
    expect(loadingCalls("const id = ok ? toast.loading(a, { id }) : toast.loading(a);")).toBe(2);
  });

  it("raises no bare loading toast outside the allow-list: background work uses toast.progress", () => {
    const offenders = Object.entries(loadingSites())
      .filter(([file, count]) => count > (ALLOWED[file]?.count ?? 0))
      .map(([file, count]) => `${file}: ${count} toast.loading call(s)`);
    expect(offenders).toEqual([]);
  });

  it("keeps the allow-list tight: no entry outlives its call sites", () => {
    const sites = loadingSites();
    const stale = Object.entries(ALLOWED)
      .filter(([file, { count }]) => (sites[file] ?? 0) < count)
      .map(([file, { count }]) => `${file}: allows ${count}, has ${sites[file] ?? 0}`);
    expect(stale).toEqual([]);
  });
});
