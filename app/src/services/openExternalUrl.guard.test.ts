/**
 * Guard: nothing in `app/src/` reaches the opener plugin (#7347).
 *
 * The plugin's `openUrl` starts the desktop's launcher with the app's own
 * environment — from an AppImage, the image's library and GTK paths, which
 * the browser then inherits. Every link goes through the backend's
 * `open_external_url` command instead (`openExternalUrl`), which applies the
 * host's environment. Eight files once called the plugin directly; this test
 * fails when one does again, in production code or in a test's mock.
 *
 * ESLint's `no-restricted-imports` says the same at edit time; this is the
 * check that also covers dynamic imports, mocks and files ESLint skips.
 */
import { describe, it, expect } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = join(SRC, "..", "..");

/** The module specifier, built so this file does not match its own scan. */
const PLUGIN = ["@tauri-apps", "plugin-opener"].join("/");

/** Every TypeScript source under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** The files under `app/src/` whose text names the opener plugin. */
function filesNamingTheOpenerPlugin(root: string = SRC): string[] {
  return sources(root)
    .filter((path) => readFileSync(path, "utf8").includes(PLUGIN))
    .map((path) => relative(root, path))
    .sort();
}

describe("the opener plugin is never called from the webview (#7347)", () => {
  it("no file under app/src/ imports or mocks it", () => {
    expect(
      filesNamingTheOpenerPlugin(),
      "open links with safeOpenExternal (@/utils/safeOpenExternal) or openExternalUrl " +
        "(@/services/openExternalUrl); both go through the backend's open_external_url"
    ).toEqual([]);
  });

  it("the scan reports a file that does name it, in code or in a mock", () => {
    const dir = mkdtempSync(join(tmpdir(), "opener-guard-"));
    try {
      mkdirSync(join(dir, "components"));
      writeFileSync(join(dir, "components", "About.tsx"), `import { openUrl } from "${PLUGIN}";\n`);
      writeFileSync(join(dir, "about.test.ts"), `vi.mock("${PLUGIN}", () => ({}));\n`);
      writeFileSync(join(dir, "clean.ts"), `import { safeOpenExternal } from "@/utils/x";\n`);
      writeFileSync(join(dir, "notes.md"), `${PLUGIN}\n`);

      expect(filesNamingTheOpenerPlugin(dir)).toEqual([
        "about.test.ts",
        join("components", "About.tsx"),
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the one helper sends links to the backend command", () => {
    const helper = readFileSync(join(SRC, "services", "openExternalUrl.ts"), "utf8");
    expect(helper).toContain('invoke("open_external_url", { url })');
  });

  it("the webview holds no opener permission at all", () => {
    const dir = join(REPO_ROOT, "app", "src-tauri", "capabilities");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, `${file} grants an opener permission`).not.toMatch(/"opener:/);
    }
  });
});
