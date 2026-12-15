// Layout guard for test-release-check-cmd.ps1, the Windows harness that drives
// release-check.cmd's gates. It only runs on a Windows runner (a dispatched
// workflow), so a stale repo path there stays hidden until a release check.
// The #7645 layout move (src/ -> app/src/) broke its "markers: injected TODO"
// scenario that way: it wrote its scratch file into a src\ that no longer exists.
// These checks read the harness as text and pin its checkout paths to the tree.

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SCAN_ROOTS } from "./release-marker-scan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const HARNESS = readFileSync(
  path.join(ROOT, "scripts/internal/test-release-check-cmd.ps1"),
  "utf8"
);

/** Every `Join-Path $RepoRoot '<path>'` literal, as a forward-slash relative path. */
const repoPaths = [...HARNESS.matchAll(/Join-Path \$RepoRoot '([^']+)'/g)].map((m) =>
  m[1].replaceAll("\\", "/")
);

describe("test-release-check-cmd.ps1 checkout paths", () => {
  it("finds the harness's checkout paths", () => {
    expect(repoPaths.length).toBeGreaterThan(0);
  });

  // target/ is build output the harness creates (stub artifacts); everything
  // else must be a real file, or a scratch file in a directory that exists.
  it.each(repoPaths.filter((p) => !p.startsWith("target/")))("%s resolves in the tree", (rel) => {
    const abs = path.join(ROOT, rel);
    expect(existsSync(abs) || existsSync(path.dirname(abs))).toBe(true);
  });

  it("injects its TODO marker under a tree the marker scan covers", () => {
    const injected = repoPaths.find((p) => p.endsWith("releaseCheckHarnessInjected.ts"));
    expect(injected).toBeDefined();
    expect(SCAN_ROOTS.some((root) => injected.startsWith(`${root}/`))).toBe(true);
  });
});
