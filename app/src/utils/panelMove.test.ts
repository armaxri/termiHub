/**
 * Moving a tab into an existing panel and merging a split into its neighbour
 * (#6750): order, focus, the emptied split going away, and sessions kept.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "./panelTree";
import { mergePanel, moveTabToPanel, panelMergeTarget } from "./panelMove";

const { announce } = vi.hoisted(() => ({ announce: vi.fn() }));
vi.mock("@/services/announcer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/announcer")>()),
  announce,
}));

/** Left panel with tabs l1, l2; right (active) panel with r1, r2 (r1 active). */
function seed() {
  const store = useAppStore.getState();
  const l1 = store.addTab("l1", "local");
  const leftId = layoutState().activePanelId!;
  const l2 = useAppStore.getState().addTab("l2", "local", undefined, { panelId: leftId });
  act(() => useAppStore.getState().splitPanel("horizontal"));
  const rightId = layoutState().activePanelId!;
  const r1 = useAppStore.getState().addTab("r1", "local", undefined, { panelId: rightId });
  const r2 = useAppStore.getState().addTab("r2", "local", undefined, { panelId: rightId });
  useAppStore.getState().setTabSessionId(r1, "sess-r1");
  useAppStore.getState().setTabSessionId(r2, "sess-r2");
  useAppStore.getState().setActiveTab(r1, rightId);
  return { leftId, rightId, l1, l2, r1, r2 };
}

const leaves = () => getAllLeaves(layoutState().rootPanel);
const leaf = (id: string) => leaves().find((l) => l.id === id);
const ids = (id: string) => leaf(id)?.tabs.map((t) => t.id);

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  announce.mockClear();
});

describe("moveTabToPanel", () => {
  it("appends the tab to the target panel, makes it active there and focuses it", () => {
    const { leftId, rightId, l1, l2, r2 } = seed();
    const focus = vi.fn();
    window.addEventListener("termihub:focus-terminal", focus);
    moveTabToPanel(r2, rightId, leftId);
    window.removeEventListener("termihub:focus-terminal", focus);
    expect(ids(leftId)).toEqual([l1, l2, r2]);
    expect(leaf(leftId)?.activeTabId).toBe(r2);
    expect(layoutState().activePanelId).toBe(leftId);
    expect(leaf(leftId)?.tabs.find((t) => t.id === r2)?.sessionId).toBe("sess-r2");
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("is a no-op for the same panel or a tab that is not in the source", () => {
    const { leftId, rightId, l1, r1, r2 } = seed();
    moveTabToPanel(r1, rightId, rightId);
    moveTabToPanel(l1, rightId, leftId);
    expect(ids(rightId)).toContain(r1);
    expect(ids(rightId)).toContain(r2);
  });
});

describe("mergePanel", () => {
  it("moves every tab in order into the neighbour, drops the split and keeps sessions", () => {
    const { leftId, rightId, l1, l2, r1, r2 } = seed();
    expect(panelMergeTarget(rightId)?.id).toBe(leftId);
    expect(mergePanel(rightId)).toBe(true);
    expect(leaves().map((l) => l.id)).toEqual([leftId]);
    expect(ids(leftId)).toEqual([l1, l2, r1, r2]);
    const sessions = Object.fromEntries(leaf(leftId)!.tabs.map((t) => [t.id, t.sessionId]));
    expect(sessions[r1]).toBe("sess-r1");
    expect(sessions[r2]).toBe("sess-r2");
  });

  it("keeps the merged panel's active tab active", () => {
    const { leftId, rightId, r1 } = seed();
    mergePanel(rightId);
    expect(leaf(leftId)?.activeTabId).toBe(r1);
  });

  it("does nothing for the only panel", () => {
    const store = useAppStore.getState();
    store.addTab("only", "local");
    const only = layoutState().activePanelId!;
    expect(panelMergeTarget(only)).toBeNull();
    expect(mergePanel(only)).toBe(false);
    expect(leaves()).toHaveLength(1);
  });
});

describe("panel moves are announced (#10274)", () => {
  it("moveTabToPanel says which pane the tab went to", () => {
    const { leftId, rightId, r2 } = seed();
    moveTabToPanel(r2, rightId, leftId);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Moved “r2” to pane 1 of 2");
  });

  it("moveTabToPanel names the pane after an emptied source pane closed", () => {
    const { leftId, rightId, l1, l2 } = seed();
    moveTabToPanel(l1, leftId, rightId);
    moveTabToPanel(l2, leftId, rightId);
    expect(announce).toHaveBeenLastCalledWith("Moved “l2” to the only pane");
  });

  it("mergePanel says how many tabs moved and where", () => {
    const { rightId } = seed();
    mergePanel(rightId);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith("Moved 2 tabs to the only pane");
  });

  it("mergePanel of a single tab names it", () => {
    const { leftId, rightId, r2 } = seed();
    moveTabToPanel(r2, rightId, leftId);
    announce.mockClear();
    mergePanel(rightId);
    expect(announce).toHaveBeenCalledWith("Moved “r1” to the only pane");
  });

  it("a refused move or merge says nothing", () => {
    const { rightId, r1 } = seed();
    moveTabToPanel(r1, rightId, rightId);
    const store = useAppStore.getState();
    act(() => store.removePanel(rightId));
    expect(mergePanel(layoutState().activePanelId!)).toBe(false);
    expect(announce).not.toHaveBeenCalled();
  });
});
