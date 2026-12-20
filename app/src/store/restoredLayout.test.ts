import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceTabGroupDef } from "@/types/workspace";

const toastInfo = vi.hoisted(() => vi.fn());
const toastWarning = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui", () => ({ toast: { info: toastInfo, warning: toastWarning } }));

import {
  announceSkippedRestoreTabs,
  lostTextNotice,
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
  beforeEach(() => {
    toastInfo.mockReset();
    toastWarning.mockReset();
  });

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

  it("warns, until dismissed, when an unsaved buffer's text is lost (#8359)", () => {
    announceSkippedRestoreTabs([
      { title: "Untitled", reason: "it was never saved", lostText: true },
    ]);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith("Couldn't reopen “Untitled”", {
      id: "restore-lost-text",
      description: "It was never saved, so its text is lost.",
      details: undefined,
      duration: Infinity,
      testId: "restore-lost-text",
    });
    // Nothing else was skipped, so no info notice beside it.
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("groups several lost buffers into one warning, apart from the other skipped tabs", () => {
    announceSkippedRestoreTabs([
      { title: "Untitled", reason: "it was never saved", lostText: true },
      { title: "hosts", reason: "the file is on a remote session" },
      { title: "Untitled 2", reason: "it was never saved", lostText: true },
    ]);
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith(
      "Couldn't reopen 2 unsaved tabs",
      expect.objectContaining({
        description: "“Untitled” and “Untitled 2” were never saved, so their text is lost.",
        duration: Infinity,
      })
    );
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo).toHaveBeenCalledWith(
      "Couldn't reopen 1 tab: hosts (the file is on a remote session)",
      { id: "restore-skipped-tabs" }
    );
  });
});

describe("lostTextNotice (#8359)", () => {
  const lost = (title: string) => ({
    title,
    reason: "it was never saved",
    lostText: true as const,
  });

  it("names three lost tabs in the description", () => {
    expect(lostTextNotice([lost("a"), lost("b"), lost("c")])).toEqual({
      title: "Couldn't reopen 3 unsaved tabs",
      description: "“a”, “b” and “c” were never saved, so their text is lost.",
    });
  });

  it("lists more than three behind the details", () => {
    expect(lostTextNotice([lost("a"), lost("b"), lost("c"), lost("d")])).toEqual({
      title: "Couldn't reopen 4 unsaved tabs",
      description: "They were never saved, so their text is lost.",
      details: ["a", "b", "c", "d"],
    });
  });
});
