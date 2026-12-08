/**
 * The local foreground-process probe behind the close confirm (#6804): a local
 * shell without OSC 133 marks is asked of the backend, so an idle prompt closes
 * without asking under "only when a program is running", a running program
 * asks and is named, and a probe that cannot tell (or fails, or is slow) still
 * asks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  registerCommandMarkTracker,
  type CommandActivity,
  type CommandMarkTracker,
} from "@/services/commandMarks";
import type { ForegroundProgram } from "@/types/generated/ForegroundProgram";
import type { TerminalTab } from "@/types/terminal";
import { getAllLeaves } from "./panelTree";
import {
  FOREGROUND_PROBE_TIMEOUT_MS,
  needsForegroundProbe,
  probeTabActivity,
  withProbedActivity,
} from "./foregroundProbe";
import { continueTabClose } from "./tabCloseFlow";
import { closePanelGuarded } from "./tabGroupCloseGuard";
import { closeTabsGuarded } from "./closeTabs";

const foreground = vi.fn<(sessionId: string) => Promise<ForegroundProgram | null>>();
vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, sessionForegroundProgram: (id: string) => foreground(id) };
});

setupSettingsRegion();

const IDLE: ForegroundProgram = { isShell: true, name: "bash" };
const MAKE: ForegroundProgram = { isShell: false, name: "make" };

const unregister: Array<() => void> = [];
function shellReports(tabId: string, activity: CommandActivity) {
  const tracker = { commandActivity: () => activity } as unknown as CommandMarkTracker;
  unregister.push(registerCommandMarkTracker(tabId, tracker));
}

/** A split whose new (active) panel holds `count` local shell tabs with sessions. */
function seedPanel(count: number): { panelId: string; tabs: () => TerminalTab[] } {
  useAppStore.getState().addTab("left", "local", undefined, { contentType: "editor" });
  act(() => useAppStore.getState().splitPanel("horizontal"));
  const panelId = layoutState().activePanelId!;
  for (let i = 0; i < count; i++) {
    const id = useAppStore.getState().addTab(`sh${i}`, "local", undefined, { panelId });
    useAppStore.getState().setTabSessionId(id, `sess-${i}`);
  }
  const tabs = () =>
    getAllLeaves(layoutState().rootPanel).find((l) => l.id === panelId)?.tabs ?? [];
  return { panelId, tabs };
}

const panelIds = () => getAllLeaves(layoutState().rootPanel).map((l) => l.id);
const pending = () => useAppStore.getState().pendingSessionCloseConfirm;

/** Let the probe's promises settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  seedSettings({ closeLiveSessionConfirm: "running" });
  foreground.mockReset();
});

afterEach(() => {
  while (unregister.length > 0) unregister.pop()?.();
  vi.useRealTimers();
});

const local = (extra: Partial<TerminalTab> = {}) =>
  ({ id: "t", sessionId: "s", connectionType: "local", ...extra }) as TerminalTab;

describe("probeTabActivity", () => {
  it("reads the shell in the foreground as idle", async () => {
    foreground.mockResolvedValue(IDLE);
    await expect(probeTabActivity(local())).resolves.toEqual({ state: "idle" });
    expect(foreground).toHaveBeenCalledWith("s");
  });

  it("reads another program as running, by name", async () => {
    foreground.mockResolvedValue(MAKE);
    await expect(probeTabActivity(local())).resolves.toEqual({
      state: "running",
      command: "make",
    });
  });

  it("shortens a long program name", async () => {
    foreground.mockResolvedValue({ isShell: false, name: "x".repeat(60) });
    const activity = await probeTabActivity(local());
    expect(activity.state === "running" && activity.command?.length).toBe(40);
  });

  it("keeps a running program without a name unnamed", async () => {
    foreground.mockResolvedValue({ isShell: false, name: null });
    await expect(probeTabActivity(local())).resolves.toEqual({
      state: "running",
      command: null,
    });
  });

  it("is unknown when the backend cannot tell or fails", async () => {
    foreground.mockResolvedValueOnce(null);
    await expect(probeTabActivity(local())).resolves.toEqual({ state: "unknown" });
    foreground.mockRejectedValueOnce(new Error("session gone"));
    await expect(probeTabActivity(local())).resolves.toEqual({ state: "unknown" });
  });

  it("is unknown when the backend does not answer in time", async () => {
    vi.useFakeTimers();
    foreground.mockReturnValue(new Promise(() => {}));
    const activity = probeTabActivity(local());
    await vi.advanceTimersByTimeAsync(FOREGROUND_PROBE_TIMEOUT_MS);
    await expect(activity).resolves.toEqual({ state: "unknown" });
  });
});

describe("needsForegroundProbe", () => {
  it("probes only a local shell with a session whose marks cannot tell", () => {
    expect(needsForegroundProbe(local())).toBe(true);
    expect(needsForegroundProbe(local({ connectionType: "ssh" }))).toBe(false);
    expect(needsForegroundProbe(local({ connectionType: "wsl" }))).toBe(false);
    expect(needsForegroundProbe(local({ sessionId: null }))).toBe(false);
    shellReports("t", { state: "idle" });
    expect(needsForegroundProbe(local())).toBe(false);
  });

  it("decides at once, without a probe, when no tab needs one", () => {
    const decide = vi.fn();
    withProbedActivity([local({ connectionType: "ssh" })], decide);
    withProbedActivity([local()], decide, false);
    expect(decide).toHaveBeenCalledTimes(2);
    expect(decide).toHaveBeenCalledWith(new Map(), false);
    expect(foreground).not.toHaveBeenCalled();
  });
});

describe("closing a local shell without OSC 133 marks (#6804)", () => {
  it("closes an idle prompt without asking", async () => {
    foreground.mockResolvedValue(IDLE);
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "shortcut");
    await settle();
    expect(foreground).toHaveBeenCalledWith("sess-0");
    expect(pending()).toBeNull();
    expect(tabs()).toHaveLength(0);
  });

  it("asks before closing a running program and names it", async () => {
    foreground.mockResolvedValue(MAKE);
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "pointer");
    await settle();
    expect(pending()).toMatchObject({ kind: "tab", tabId: tab.id, running: { program: "make" } });
    expect(tabs()).toHaveLength(1);
  });

  it("still asks when the probe cannot tell", async () => {
    foreground.mockResolvedValue(null);
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "pointer");
    await settle();
    expect(pending()).toMatchObject({ kind: "tab", tabId: tab.id });
    expect(pending()).not.toHaveProperty("running");
  });

  it("does not probe when the shell's marks already tell", () => {
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    shellReports(tab.id, { state: "idle" });
    continueTabClose(tab, panelId, "pointer");
    expect(foreground).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(0);
  });

  it("does not probe when the choice never asks", () => {
    seedSettings({ closeLiveSessionConfirm: "never" });
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "pointer");
    expect(foreground).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(0);
  });

  it("ignores a second close while the probe runs", async () => {
    foreground.mockResolvedValue(MAKE);
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "pointer");
    continueTabClose(tab, panelId, "pointer");
    await settle();
    expect(foreground).toHaveBeenCalledTimes(1);
    expect(pending()).toMatchObject({ tabId: tab.id });
  });

  it("does nothing when the tab closed while the probe ran", async () => {
    let answer: (p: ForegroundProgram) => void = () => {};
    foreground.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { panelId, tabs } = seedPanel(1);
    const [tab] = tabs();
    continueTabClose(tab, panelId, "pointer");
    act(() => useAppStore.getState().closeTab(tab.id, panelId));
    answer(MAKE);
    await settle();
    expect(pending()).toBeNull();
  });

  it("offers a split of idle prompts a merge, naming no running program", async () => {
    // The panel has a neighbour, so closing it offers "Merge into …", which
    // keeps the sessions (#6750); the probe still counts none as running.
    foreground.mockResolvedValue(IDLE);
    const { panelId } = seedPanel(2);
    closePanelGuarded(panelId);
    await settle();
    expect(foreground).toHaveBeenCalledTimes(2);
    expect(panelIds()).toContain(panelId);
    expect(pending()).toMatchObject({
      kind: "panel",
      liveCount: 2,
      runningCount: 0,
      mergeInto: { place: "Left" },
    });
  });

  it("counts a probed running program apart from idle sessions", async () => {
    foreground.mockImplementation(async (id) => (id === "sess-0" ? MAKE : IDLE));
    const { panelId, tabs } = seedPanel(2);
    closeTabsGuarded(panelId, tabs());
    await settle();
    expect(pending()).toMatchObject({ kind: "tabs", liveCount: 2, runningCount: 1 });
    expect(tabs()).toHaveLength(2);
  });
});
