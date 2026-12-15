/**
 * Session-only terminal text size per tab (#6754): Cmd/Ctrl + = / - / 0 change
 * the focused terminal's text size by 1 px, leave other tabs and the saved
 * settings alone, and reset to the effective setting.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { CONTEXT_COMMANDS } from "./contextCommands";
import { useAppStore } from "@/store/appStore";
import { prunedTabState } from "@/store/tabTeardown";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { currentSettingsView } from "@/store/settingsBridge";
import type { TabContentType } from "@/types/terminal";
import {
  MAX_TERMINAL_TEXT_SIZE,
  MIN_TERMINAL_TEXT_SIZE,
  effectiveTerminalTextSize,
} from "./terminalTextSize";

setupSettingsRegion();

/** Add a tab and make it the active tab of its panel. */
function addActiveTab(contentType: TabContentType = "terminal"): string {
  const id = useAppStore.getState().addTab("Tab", "local", undefined, { contentType });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) => p.tabs.some((t) => t.id === id))!;
  useAppStore.getState().setActivePanel(panel.id);
  useAppStore.getState().setActiveTab(id, panel.id);
  return id;
}

const run = (action: string) => CONTEXT_COMMANDS[action].run();
const sizeOf = (tabId: string) => effectiveTerminalTextSize(tabId);

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState() });
  seedSettings({ fontSize: 14 });
});

describe("terminal text size shortcuts", () => {
  it("are only available while a terminal is the active tab", () => {
    expect(CONTEXT_COMMANDS["increase-terminal-text"].isAvailable()).toBe(false);
    addActiveTab("settings");
    expect(CONTEXT_COMMANDS["increase-terminal-text"].isAvailable()).toBe(false);
    addActiveTab();
    for (const action of [
      "increase-terminal-text",
      "decrease-terminal-text",
      "reset-terminal-text",
    ]) {
      expect(CONTEXT_COMMANDS[action].isAvailable()).toBe(true);
    }
  });

  it("step the focused terminal by 1 px from the effective setting", () => {
    const tab = addActiveTab();
    run("increase-terminal-text");
    run("increase-terminal-text");
    expect(sizeOf(tab)).toBe(16);
    run("decrease-terminal-text");
    expect(sizeOf(tab)).toBe(15);
  });

  it("do not leak into other tabs", () => {
    const first = addActiveTab();
    run("increase-terminal-text");
    const second = addActiveTab();
    expect(sizeOf(second)).toBe(14);
    run("decrease-terminal-text");
    expect(sizeOf(first)).toBe(15);
    expect(sizeOf(second)).toBe(13);
  });

  it("start from a connection's own font size", () => {
    const tab = addActiveTab();
    useAppStore.setState((s) => ({
      tabTerminalOptions: { ...s.tabTerminalOptions, [tab]: { fontSize: 20 } },
    }));
    run("increase-terminal-text");
    expect(sizeOf(tab)).toBe(21);
  });

  it("reset to the effective setting and then follow it", () => {
    const tab = addActiveTab();
    run("increase-terminal-text");
    run("reset-terminal-text");
    expect(useAppStore.getState().tabTextSize[tab]).toBeUndefined();
    seedSettings({ fontSize: 18 });
    expect(sizeOf(tab)).toBe(18);
  });

  it("drop the override once a step lands back on the setting", () => {
    const tab = addActiveTab();
    run("increase-terminal-text");
    run("decrease-terminal-text");
    expect(useAppStore.getState().tabTextSize[tab]).toBeUndefined();
  });

  it("stay within the Settings range", () => {
    const tab = addActiveTab();
    for (let i = 0; i < 40; i++) run("increase-terminal-text");
    expect(sizeOf(tab)).toBe(MAX_TERMINAL_TEXT_SIZE);
    for (let i = 0; i < 40; i++) run("decrease-terminal-text");
    expect(sizeOf(tab)).toBe(MIN_TERMINAL_TEXT_SIZE);
  });

  it("signal every press, even a reset that changes nothing, so the level shows", () => {
    const tab = addActiveTab();
    run("reset-terminal-text");
    run("reset-terminal-text");
    expect(useAppStore.getState().tabTextSizeNotice[tab]).toBe(2);
  });

  it("touch neither the saved font size nor the interface size", () => {
    addActiveTab();
    run("increase-terminal-text");
    expect(currentSettingsView().fontSize).toBe(14);
    expect(useAppStore.getState().zoomLevel).toBe(1);
  });

  it("are forgotten when the tab leaves the window", () => {
    const tab = addActiveTab();
    run("increase-terminal-text");
    const patch = prunedTabState(useAppStore.getState(), tab);
    expect(patch.tabTextSize[tab]).toBeUndefined();
    expect(patch.tabTextSizeNotice[tab]).toBeUndefined();
  });
});
