// @vitest-environment node
/**
 * Which workspaces would open nothing (#9277): no tabs at all, or every tab
 * opens a saved connection that was deleted. A tab with something else to
 * open (a local shell, an inline config to fall back on) keeps it launchable.
 */
import { describe, expect, it } from "vitest";
import type { WorkspaceTabDef, WorkspaceTabGroupDef } from "@/types/workspace";
import { opensNothingOf, savedConnectionRefsOf } from "./useWorkspaceRowFacts";

function groupOf(tabs: WorkspaceTabDef[]): WorkspaceTabGroupDef[] {
  return [{ name: "Main", layout: { type: "leaf", tabs } }];
}

const summary = (connectionCount: number) => ({ id: "ws", name: "Dev", connectionCount });

describe("savedConnectionRefsOf", () => {
  it("keeps a tab's saved connection only when nothing else says what it opens", () => {
    const refs = savedConnectionRefsOf(
      groupOf([
        { connectionRef: "a" },
        { connectionRef: "b", inlineConfig: { type: "local", config: {} } },
        { inlineConfig: { type: "local", config: {} } },
        {},
      ])
    );
    expect(refs).toEqual(["a", null, null, null]);
  });
});

describe("opensNothingOf", () => {
  const saved = new Set(["kept"]);

  it("says an empty workspace opens nothing", () => {
    expect(opensNothingOf(summary(0), undefined, saved)).toBe("empty");
  });

  it("says a workspace whose every connection was deleted opens nothing", () => {
    expect(opensNothingOf(summary(2), ["gone-1", "gone-2"], saved)).toBe("deleted");
  });

  it("keeps a workspace launchable while one tab still opens something", () => {
    expect(opensNothingOf(summary(2), ["gone-1", "kept"], saved)).toBeNull();
    expect(opensNothingOf(summary(2), ["gone-1", null], saved)).toBeNull();
  });

  it("says nothing while its layout is still loading", () => {
    expect(opensNothingOf(summary(2), undefined, saved)).toBeNull();
  });
});
