import { describe, expect, it, vi } from "vitest";
import type { WorkspaceTabGroupDef } from "@/types/workspace";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui", () => ({ toast: { info: toastInfo } }));

import {
  announceSkippedRestoreTabs,
  shownGroupIndex,
  skippedRestoreMessage,
} from "./restoredLayout";

const group = (name: string, active?: boolean): WorkspaceTabGroupDef => ({
  name,
  layout: { type: "leaf", tabs: [] },
  ...(active ? { active } : {}),
});

describe("shownGroupIndex (#7057)", () => {
  it("prefers the group saved as shown", () => {
    expect(shownGroupIndex([group("a"), group("b", true)], 0)).toBe(1);
  });

  it("falls back to the stored index, clamped, for an older save", () => {
    expect(shownGroupIndex([group("a"), group("b")], 1)).toBe(1);
    expect(shownGroupIndex([group("a"), group("b")], 9)).toBe(1);
    expect(shownGroupIndex([group("a")], -3)).toBe(0);
    expect(shownGroupIndex([])).toBe(0);
  });
});

describe("announceSkippedRestoreTabs (#7057)", () => {
  it("names every skipped tab and why", () => {
    expect(
      skippedRestoreMessage([
        { title: "Untitled", reason: "it was never saved" },
        { title: "hosts", reason: "the file is on a remote session" },
      ])
    ).toBe(
      "Couldn't reopen 2 tabs: Untitled (it was never saved), hosts (the file is on a remote session)"
    );
  });

  it("raises the notice only when something was skipped", () => {
    announceSkippedRestoreTabs([]);
    expect(toastInfo).not.toHaveBeenCalled();
    announceSkippedRestoreTabs([{ title: "Gone", reason: "its connection no longer exists" }]);
    expect(toastInfo).toHaveBeenCalledWith(
      "Couldn't reopen 1 tab: Gone (its connection no longer exists)",
      { id: "restore-skipped-tabs" }
    );
  });
});
