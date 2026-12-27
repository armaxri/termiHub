/**
 * Tests for the macro *playback* Zustand slice (#1675).
 *
 * Pins `playMacro` / `cancelMacroPlayback`: steps are injected in order through
 * the registered terminal-input injector, timing modes change observable
 * behaviour, playback can be cancelled mid-run, and the guards (missing macro,
 * empty macro, no connected terminal) surface a recoverable toast instead of
 * injecting. The injector and terminal are mocked so no real session is needed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { Macro } from "@/types/macro";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/automationApi", () => ({
  listAutomations: vi.fn(() => Promise.resolve([])),
  saveAutomation: vi.fn((a: unknown) => Promise.resolve(a)),
  deleteAutomation: vi.fn(() => Promise.resolve()),
  listAutomationRuns: vi.fn(() => Promise.resolve([])),
  recordAutomationRun: vi.fn(() => Promise.resolve([])),
  clearAutomationRunHistory: vi.fn(() => Promise.resolve([])),
}));

import { useAppStore } from "./appStore";
import { recordAutomationRun } from "@/services/automationApi";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { registerTerminalInputInjector } from "@/services/macroPlayback";
import { toast } from "@/components/ui";
import { installSessionLifecycleHarness } from "@/test/sessionLifecycleRegionTestHarness";
import { subscribeAutomationTyping, type AutomationTyping } from "@/services/automationTypingMarks";
import {
  SHOW_AUTOMATION_RUNS_EVENT,
  type AutomationEventDetail,
} from "./slices/automationRunActions";
import type { AutomationRun } from "@/types/generated/AutomationRun";

const macro = (id: string, steps: Macro["steps"]): Macro => ({
  id,
  name: `Macro ${id}`,
  description: "",
  tags: [],
  steps,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
});

/** Seed an active, connected terminal tab so playback has a valid target. */
function seedConnectedTerminal(tabId = "tab-active", sessionId: string | null = "sess-1") {
  const tab: TerminalTab = {
    id: tabId,
    sessionId,
    title: "term",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "leaf-1",
    isActive: true,
  };
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tabId };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  // The exited guard is region-only now (#2625); the harness resets the region per
  // test, so the target starts non-exited with no explicit reset needed.
}

describe("appStore — macro playback slice (#1675)", () => {
  let injected: string[];
  installSessionLifecycleHarness();

  beforeEach(() => {
    // The user is at the window: a finished run in its shown terminal stays quiet (#8582).
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    useAppStore.setState(useAppStore.getInitialState());
    injected = [];
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      return true;
    });
    vi.spyOn(toast, "error");
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "info");
    vi.spyOn(toast, "success");
    vi.spyOn(toast, "loading");
  });

  afterEach(() => {
    registerTerminalInputInjector(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("injects every step in order into the active terminal (instant)", async () => {
    seedConnectedTerminal();
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "l", delayMs: 0 },
          { data: "s", delayMs: 300 },
          { data: "\r", delayMs: 50 },
        ]),
      ],
    });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual(["l", "s", "\r"]);
    // Playback state is cleared once the run finishes.
    expect(useAppStore.getState().macroPlayback).toBeNull();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("defaults the target to the active terminal tab", async () => {
    const tabIds: string[] = [];
    registerTerminalInputInjector(async (tabId, data) => {
      tabIds.push(tabId);
      injected.push(data);
      return true;
    });
    seedConnectedTerminal("tab-xyz", "sess-xyz");
    useAppStore.setState({ macros: [macro("m1", [{ data: "hi", delayMs: 0 }])] });

    await useAppStore.getState().playMacro("m1");

    expect(tabIds).toEqual(["tab-xyz"]);
  });

  it("honours real-time delays between steps", async () => {
    vi.useFakeTimers();
    seedConnectedTerminal();
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "a", delayMs: 0 },
          { data: "b", delayMs: 500 },
        ]),
      ],
    });

    const done = layoutState().playMacro("m1");

    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toEqual(["a"]);

    await vi.advanceTimersByTimeAsync(499);
    expect(injected).toEqual(["a"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(injected).toEqual(["a", "b"]);

    await done;
    expect(useAppStore.getState().macroPlayback).toBeNull();
  });

  it("can be cancelled mid-run and stops promptly", async () => {
    vi.useFakeTimers();
    seedConnectedTerminal();
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "a", delayMs: 0 },
          { data: "b", delayMs: 10_000 },
        ]),
      ],
    });

    const done = layoutState().playMacro("m1");
    await vi.advanceTimersByTimeAsync(0);
    expect(injected).toEqual(["a"]);
    expect(useAppStore.getState().macroPlayback).not.toBeNull();

    useAppStore.getState().cancelMacroPlayback();
    await done;

    expect(injected).toEqual(["a"]);
    expect(useAppStore.getState().macroPlayback).toBeNull();
    // The one stopped-run toast (#9030): the stop square, where it stopped,
    // the keys left on the line, and Show + History like a step-by-step stop.
    expect(toast.info).toHaveBeenCalledWith(
      "“Macro m1” stopped",
      expect.objectContaining({
        glyph: "stopped",
        description:
          "Stopped in term with 50 % typed. Keys it typed may still be on the command line " +
          "in term. Clear the line before typing there.",
        action: expect.objectContaining({ label: "Show term" }),
        link: expect.objectContaining({ label: "History" }),
      })
    );
    // History is a link, never a decline (#9123).
    expect(vi.mocked(toast.info).mock.calls[0]?.[1]?.cancel).toBeUndefined();
  });

  it("says a reconnect is in progress when its terminal drops and reconnects (#9030)", async () => {
    seedConnectedTerminal();
    registerTerminalInputInjector(async (tabId, data) => {
      if (data === "b") {
        // The link drops; the terminal retries on its own.
        useAppStore.setState({ terminalAutoRetryCount: { [tabId]: 1 } });
        return false;
      }
      injected.push(data);
      return true;
    });
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "a", delayMs: 0 },
          { data: "b", delayMs: 0 },
        ]),
      ],
    });

    await useAppStore.getState().playMacro("m1");

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/^“Macro m1” failed in /),
      expect.objectContaining({
        description: expect.stringContaining(
          "A reconnect is in progress. Run it again once the terminal is back."
        ),
      })
    );
  });

  it("errors when the macro does not exist", async () => {
    seedConnectedTerminal();
    await useAppStore.getState().playMacro("missing");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("errors when there is no connected terminal", async () => {
    seedConnectedTerminal("tab-active", null); // no session → not connected
    useAppStore.setState({ macros: [macro("m1", [{ data: "x", delayMs: 0 }])] });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("errors when the target terminal has exited", async () => {
    seedConnectedTerminal();
    useAppStore.setState({
      macros: [macro("m1", [{ data: "x", delayMs: 0 }])],
    });
    // Drive the target exited in the region (region-only now, #2625).
    useAppStore.getState().setTerminalExited("tab-active", { code: null, reason: "dropped" });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual([]);
    expect(toast.error).toHaveBeenCalled();
  });

  it("does nothing but inform the user for an empty macro", async () => {
    seedConnectedTerminal();
    useAppStore.setState({ macros: [macro("m1", [])] });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual([]);
    expect(toast.info).toHaveBeenCalled();
    expect(useAppStore.getState().macroPlayback).toBeNull();
  });

  it("cancelMacroPlayback is a no-op when nothing is playing", () => {
    expect(() => useAppStore.getState().cancelMacroPlayback()).not.toThrow();
  });

  it("warns briefly when there is no active terminal at all (#2979, #9501)", async () => {
    // No layout seeded → getActiveTab returns nothing → no default target.
    useAppStore.setState({ macros: [macro("m1", [{ data: "x", delayMs: 0 }])] });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual([]);
    // A slip, not a failure: a short warning kept out of Recent notifications.
    expect(toast.warning).toHaveBeenCalledWith("No active terminal to run the automation on", {
      duration: 4000,
      history: false,
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(useAppStore.getState().macroPlayback).toBeNull();
  });

  it("ends in error and toasts when the injector seam is unavailable (#2979)", async () => {
    seedConnectedTerminal();
    // Clear the module-level injector so the inject seam short-circuits to false,
    // which the scheduler reports as an `error` outcome. Omitting opts also
    // exercises the default `real-time` timing branch.
    registerTerminalInputInjector(null);
    useAppStore.setState({ macros: [macro("m1", [{ data: "x", delayMs: 0 }])] });

    await useAppStore.getState().playMacro("m1");

    expect(injected).toEqual([]);
    // The failed-run toast every run shows (#8583): a lost terminal needs no
    // edit, so Run again… and History, never Edit.
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringMatching(/^“.*” failed in /),
      expect.objectContaining({
        description: expect.stringContaining("The terminal stopped accepting input after 0 of 1"),
        action: expect.objectContaining({ label: "Run again…" }),
        link: expect.objectContaining({ label: "History" }),
        cancel: undefined,
      })
    );
    expect(useAppStore.getState().macroPlayback).toBeNull();
  });

  it("its toast's History link and its terminal marks open the run's record (#9162)", async () => {
    seedConnectedTerminal();
    const recorded = vi.mocked(recordAutomationRun);
    recorded.mockClear();
    const marks: AutomationTyping[] = [];
    const unsubscribe = subscribeAutomationTyping("tab-active", (typing) => marks.push(typing));
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      return data !== "b";
    });
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "a\r", delayMs: 0 },
          { data: "b", delayMs: 0 },
        ]),
      ],
    });

    await useAppStore.getState().playMacro("m1");
    unsubscribe();

    const runId = (recorded.mock.calls[0] as unknown as [AutomationRun])[0].id;
    expect(runId).toBeTruthy();
    expect(marks.map((m) => m.runId)).toEqual([runId, runId]);
    const asked: AutomationEventDetail[] = [];
    const listen = (e: Event) => asked.push((e as CustomEvent<AutomationEventDetail>).detail);
    window.addEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    vi.mocked(toast.error).mock.calls[0][1]!.link!.onClick();
    window.removeEventListener(SHOW_AUTOMATION_RUNS_EVENT, listen);
    expect(asked).toEqual([{ automationId: "m1", runId }]);
  });

  it("cancels an in-flight playback when a new one starts (#2979)", async () => {
    seedConnectedTerminal();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => (firstStarted = r));
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      if (data === "m1-a") {
        firstStarted();
        await gate; // hold the first playback in flight
      }
      return true;
    });
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "m1-a", delayMs: 0 },
          { data: "m1-b", delayMs: 0 },
        ]),
        macro("m2", [{ data: "m2-a", delayMs: 0 }]),
      ],
    });

    const done1 = layoutState().playMacro("m1");
    await started;
    // A second playback while the first is in flight cancels the first.
    const done2 = layoutState().playMacro("m2");
    release();
    await Promise.all([done1, done2]);

    // m2 played fully; m1 was cancelled after its first (gated) step, so its
    // second step never injected.
    expect(injected).toContain("m2-a");
    expect(injected).not.toContain("m1-b");
    expect(useAppStore.getState().macroPlayback).toBeNull();
  });

  it("says in the History what stopped it (#6042)", async () => {
    seedConnectedTerminal();
    const recorded = vi.mocked(recordAutomationRun);
    recorded.mockClear();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => (firstStarted = r));
    registerTerminalInputInjector(async (_tabId, data) => {
      injected.push(data);
      if (data === "m1-a") {
        firstStarted();
        await gate;
      }
      return true;
    });
    useAppStore.setState({
      macros: [
        macro("m1", [
          { data: "m1-a", delayMs: 0 },
          { data: "m1-b", delayMs: 0 },
        ]),
        macro("m2", [{ data: "m2-a", delayMs: 0 }]),
      ],
    });
    const done1 = layoutState().playMacro("m1");
    await started;
    const done2 = layoutState().playMacro("m2");
    release();
    await Promise.all([done1, done2]);
    const runs = recorded.mock.calls.map(([run]) => [run.automationId, run.status, run.error]);
    expect(runs).toContainEqual(["m1", "cancelled", "“Macro m2” was started"]);

    // Stopped in its terminal for a step-by-step run, it says that run's name.
    recorded.mockClear();
    let again!: () => void;
    const held = new Promise<void>((r) => (again = r));
    let heldNow!: () => void;
    const holding = new Promise<void>((r) => (heldNow = r));
    registerTerminalInputInjector(async (_tabId, data) => {
      if (data === "m1-a") {
        heldNow();
        await held;
      }
      return true;
    });
    const done3 = layoutState().playMacro("m1");
    await holding;
    useAppStore
      .getState()
      .cancelMacroPlaybackOnTab("tab-active", "“Deploy” was started in this terminal");
    again();
    await done3;
    expect(recorded.mock.calls.map(([run]) => run.error)).toEqual([
      "“Deploy” was started in this terminal",
    ]);

    // Stopped by the user: nothing is named.
    recorded.mockClear();
    const done4 = layoutState().playMacro("m1");
    useAppStore.getState().cancelMacroPlayback();
    await done4;
    expect(recorded.mock.calls.map(([run]) => run.error)).toEqual([undefined]);
  });
});
