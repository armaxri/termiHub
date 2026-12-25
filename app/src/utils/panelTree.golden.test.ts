/**
 * Dual-run of the panel-close golden vectors (#8863).
 *
 * `crates/core/tests/fixtures/golden/panel_tree/remove_leaf.json` and
 * `merge_target_leaf.json` are replayed by the Rust port in
 * `crates/core/tests/panel_tree_golden.rs`. This suite replays the same files
 * against the TypeScript `removeLeaf` and `mergeTargetLeaf`, so where a closed
 * panel's space and focus go is pinned from both sides by one set of vectors.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PanelNode } from "@/types/terminal";
import { removeLeaf } from "./panelTree";
import { mergeTargetLeaf } from "./panelTargets";

interface GoldenCase {
  name: string;
  input: PanelNode;
  args: { leafId: string };
  expected: unknown;
}

interface GoldenFixture {
  operation: string;
  cases: GoldenCase[];
}

const FIXTURE_DIR = join(process.cwd(), "crates/core/tests/fixtures/golden/panel_tree");

function load(file: string): GoldenFixture {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, file), "utf8")) as GoldenFixture;
}

const RUNNERS: Record<string, (c: GoldenCase) => unknown> = {
  removeLeaf: (c) => removeLeaf(c.input, c.args.leafId),
  mergeTargetLeaf: (c) => mergeTargetLeaf(c.input, c.args.leafId),
};

describe.each(["remove_leaf.json", "merge_target_leaf.json"])("golden %s", (file) => {
  const fixture = load(file);
  const run = RUNNERS[fixture.operation];

  it("names a known operation", () => {
    expect(run).toBeDefined();
  });

  it.each(fixture.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(run(c)).toEqual(c.expected);
  });
});
