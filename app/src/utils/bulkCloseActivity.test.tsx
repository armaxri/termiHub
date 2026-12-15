/**
 * Bulk closes (panel, tab group, several tabs) under "only when a program is
 * running" (#6751): idle prompts close at once, a running program or a shell
 * that does not report what runs asks, and running programs are counted apart
 * from the other sessions.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  registerCommandMarkTracker,
  type CommandActivity,
  type CommandMarkTracker,
} from "@/services/commandMarks";
import { getAllLeaves } from "./panelTree";
import { assessBulkClose, closePanelGuarded } from "./tabGroupCloseGuard";

setupSettingsRegion();

const unregister: Array<() => void> = [];
function shellReports(tabId: string, activity: CommandActivity) {
  const tracker = { commandActivity: () => activity } as unknown as CommandMarkTracker;
  unregister.push(registerCommandMarkTracker(tabId, tracker));
}

/** A split whose new (active) panel holds one shell tab per given activity. */
function seedPanel(activities: CommandActivity[]): { panelId: string; tabIds: string[] } {
  useAppStore.getState().addTab("left", "local", undefined, { contentType: "editor" });
  act(() => useAppStore.getState().splitPanel("horizontal"));
  const panelId = layoutState().activePanelId!;
  const tabIds = activities.map((activity, i) => {
    const id = useAppStore.getState().addTab(`sh${i}`, "local", undefined, { panelId });
    shellReports(id, activity);
    return id;
  });
  return { panelId, tabIds };
}

const panelTabs = (panelId: string) =>
  getAllLeaves(layoutState().rootPanel).find((l) => l.id === panelId)?.tabs ?? [];

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  seedSettings({ closeLiveSessionConfirm: "running" });
});

afterEach(() => {
  while (unregister.length > 0) unregister.pop()?.();
});

describe("assessBulkClose — 'only when a program is running' (#6751)", () => {
  it("does not prompt when every session sits at an idle prompt", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "idle" }]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toEqual({
      liveCount: 2,
      runningCount: 0,
      dirtyCount: 0,
      prompt: false,
    });
  });

  it("prompts and counts a running program apart from idle sessions", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "running", command: "make" }]);
    expect(assessBulkClose(panelTabs(panelId), "shortcut")).toEqual({
      liveCount: 2,
      runningCount: 1,
      dirtyCount: 0,
      prompt: true,
    });
  });

  it("prompts when a shell does not report what runs", () => {
    const { panelId } = seedPanel([{ state: "idle" }, { state: "unknown" }]);
    expect(assessBulkClose(panelTabs(panelId), "pointer")).toMatchObject({
      runningCount: 0,
      prompt: true,
    });
  });

  it("offers only the merge for a panel of idle prompts (#6750)", () => {
    // Nothing runs, so the close confirm alone would not ask; the dialog shows
    // because merging would keep the sessions the close ends.
    const { panelId } = seedPanel([{ state: "idle" }]);
    act(() => closePanelGuarded(panelId));
    expect(getAllLeaves(layoutState().rootPanel).map((l) => l.id)).toContain(panelId);
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      runningCount: 0,
      mergeInto: { place: "Left" },
    });
  });

  it("asks before closing a panel with a running program, with the count", () => {
    const { panelId } = seedPanel([{ state: "running", command: "make" }, { state: "idle" }]);
    act(() => closePanelGuarded(panelId));
    expect(useAppStore.getState().pendingSessionCloseConfirm).toMatchObject({
      kind: "panel",
      panelId,
      liveCount: 2,
      runningCount: 1,
    });
  });
});
