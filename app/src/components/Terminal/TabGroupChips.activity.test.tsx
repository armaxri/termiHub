/**
 * #8436: a bell or output in a tab of a group that is not shown shows on that
 * group's chip, with the tab strip's mark (a bell outranks output), and the
 * chip's accessible name says it. Output shows only while the "new output"
 * setting is on; showing the tab clears the mark.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { getActiveTabGroupId, getLayoutTabGroups } from "@/store/layoutSelectors";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf } from "@/test/tooltip";
import { settingsDoc, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { accessibleName } from "@/test/accessibleRoles";
import type { PanelNode, TabGroup, TerminalTab } from "@/types/terminal";
import {
  markTabActivitySeen,
  reportTabActivity,
  resetTabActivityForTest,
  type TabActivity,
} from "./tabActivity";
import { TabGroupChips } from "./TabGroupChips";
import { tabGroupActivity } from "./tabGroupActivity";

let container: HTMLDivElement;
let root: Root;

setupSettingsRegion();

async function render() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <TabGroupChips />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const chipOf = (groupId: string) =>
  container.querySelector<HTMLElement>(`[data-tab-group-id="${groupId}"]`)!;
const markOf = (groupId: string) =>
  container.querySelector<HTMLElement>(`[data-testid="tab-group-chip-activity-${groupId}"]`);

/** Two tabs in a first group, then a second group, which is shown. */
function seed(): { groupId: string; build: string; logs: string } {
  const state = useAppStore.getState();
  const build = state.addTab("build", "local");
  const logs = state.addTab("logs", "local");
  const groupId = getActiveTabGroupId()!;
  act(() => {
    useAppStore.getState().addTabGroup("Staging");
  });
  expect(getActiveTabGroupId()).not.toBe(groupId);
  return { groupId, build, logs };
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  resetTabActivityForTest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetTabActivityForTest();
  vi.restoreAllMocks();
});

describe("a tab group's chip shows its tabs' unseen activity (#8436)", () => {
  it("draws the bell on the chip of a hidden group whose tab rang", async () => {
    const { groupId, build } = seed();
    await render();
    expect(markOf(groupId)).toBeNull();

    act(() => reportTabActivity(build, "bell", { onScreen: false, title: "build" }));
    await flushAsync();

    const mark = markOf(groupId)!;
    expect(mark.getAttribute("data-activity")).toBe("bell");
    expect(mark.getAttribute("aria-label")).toBe("1 bell");
    // In the shared tooltip, never a native title (#9751).
    expect(mark.hasAttribute("title")).toBe(false);
    expect(tooltipOf(mark)).toBe("1 bell");
    expect(accessibleName(chipOf(groupId))).toContain("1 bell");
  });

  it("lets a bell outrank output and names both", async () => {
    const { groupId, build, logs } = seed();
    await render();
    act(() => {
      reportTabActivity(logs, "output", { onScreen: false });
      reportTabActivity(build, "bell", { onScreen: false, title: "build" });
    });
    await flushAsync();
    const mark = markOf(groupId)!;
    expect(mark.getAttribute("data-activity")).toBe("bell");
    expect(mark.getAttribute("aria-label")).toBe("1 bell, 1 with new output");
  });

  it("draws output only while the new-output mark is on", async () => {
    const { groupId, logs } = seed();
    await render();
    act(() => reportTabActivity(logs, "output", { onScreen: false }));
    await flushAsync();
    expect(markOf(groupId)?.getAttribute("data-activity")).toBe("output");

    await act(async () => {
      await useAppStore.getState().updateSettings(settingsDoc({ backgroundTabOutputMark: false }));
    });
    await flushAsync();
    expect(markOf(groupId)).toBeNull();
  });

  it("goes when the tab is shown", async () => {
    const { groupId, build } = seed();
    await render();
    act(() => reportTabActivity(build, "bell", { onScreen: false, title: "build" }));
    await flushAsync();
    expect(markOf(groupId)).not.toBeNull();

    act(() => markTabActivitySeen(build));
    await flushAsync();
    expect(markOf(groupId)).toBeNull();
  });

  it("leaves a group without activity unmarked", async () => {
    const { build } = seed();
    await render();
    act(() => reportTabActivity(build, "bell", { onScreen: false, title: "build" }));
    await flushAsync();
    const shown = getLayoutTabGroups().find((g) => g.id === getActiveTabGroupId())!;
    expect(markOf(shown.id)).toBeNull();
  });
});

describe("tabGroupActivity (#8436)", () => {
  const tab = (id: string): TerminalTab => ({
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "p",
    isActive: false,
  });
  const group = (...leaves: string[][]): TabGroup => ({
    id: "g",
    name: "G",
    activePanelId: null,
    rootPanel: {
      type: "split",
      id: "s",
      direction: "horizontal",
      children: leaves.map(
        (ids, i): PanelNode => ({
          type: "leaf",
          id: `l${i}`,
          tabs: ids.map(tab),
          activeTabId: null,
        })
      ),
    } as PanelNode,
  });
  const of = (marks: Record<string, TabActivity>) => (id: string) => marks[id];

  it("takes the strongest activity over every pane's tabs", () => {
    expect(tabGroupActivity(group(["a"], ["b", "c"]), of({ a: "output", c: "bell" }))).toEqual({
      activities: ["output", undefined, "bell"],
      words: "1 bell, 1 with new output",
      mark: "bell",
    });
  });

  it("is empty when no tab has activity", () => {
    expect(tabGroupActivity(group(["a", "b"]), of({}))).toMatchObject({
      words: "",
      mark: undefined,
    });
  });
});
