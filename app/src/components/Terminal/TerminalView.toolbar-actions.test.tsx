/**
 * TerminalView toolbar actions (#5172): broadcast stop/start, the
 * split and close-panel handlers, macro playback cancel, and the wiring of the
 * three toolbar dialogs.
 *
 * Runs against the real store and the real broadcast bridge (fed by the
 * in-memory {@link installBroadcastHarness} region double), so an "active"
 * broadcast is a genuinely projected view and a Stop click must round-trip a
 * `broadcast.stop` intent. Only xterm, the Tauri API and the dialog bodies are
 * stubbed; the dialogs are replaced by probes that expose the props
 * TerminalView passes, so the callbacks can be driven without Radix in jsdom.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { toast } from "@/components/ui";
import { closePanelGuarded } from "@/utils/tabGroupCloseGuard";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { getSerialLineState, sessionLoggingStart } from "@/services/api";
import {
  OPEN_RUN_AUTOMATION_EVENT,
  openRunPicker,
  TOGGLE_SESSION_LOGGING_EVENT,
} from "@/services/contextCommands";
import { getAllLeaves } from "@/utils/panelTree";
import { usePanelSizeStore } from "@/utils/panelSplitFit";
import { useSerialLineStore } from "@/services/serialLine";
import { installBroadcastHarness } from "@/test/broadcastHarness";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import type { LeafPanel, PanelNode, TerminalTab } from "@/types/terminal";
import type { RunTargetsDialogProps } from "@/components/Automations/RunTargetsDialog";
import type { BroadcastScopeDialogProps } from "./BroadcastScopeDialog";

const probes = vi.hoisted(() => ({
  playback: null as RunTargetsDialogProps | null,
  scope: null as BroadcastScopeDialogProps | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("./TerminalRegistry", () => ({
  TerminalPortalProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./TerminalCommandBridge", () => ({ TerminalCommandBridge: () => null }));
vi.mock("@/testbridge/TestBridge", () => ({ TestBridge: () => null }));
vi.mock("./Terminal", () => ({ Terminal: () => null }));
vi.mock("@/components/ui", async () =>
  (await import("@/test/terminalViewUiMock")).terminalViewUiMock()
);
vi.mock("./TabGroupChips", () => ({ TabGroupChips: () => null }));
vi.mock("@/components/Recording", () => ({ RecordingBar: () => null }));
vi.mock("@/components/Automations/RunTargetsDialog", () => ({
  RunTargetsDialog: (p: RunTargetsDialogProps) => {
    probes.playback = p;
    return null;
  },
}));
vi.mock("./BroadcastScopeDialog", () => ({
  BroadcastScopeDialog: (p: BroadcastScopeDialogProps) => {
    probes.scope = p;
    return null;
  },
}));
vi.mock("@/components/SplitView", () => ({ SplitView: () => null }));
// The pill's own suite covers what it shows; here only where it sits (#9500).
vi.mock("@/components/StatusBar/HiddenStatusBarPill", () => ({
  HiddenStatusBarPill: () => <div data-testid="status-bar-pill-probe" />,
}));
vi.mock("@/services/events", () => ({ terminalDispatcher: { init: vi.fn() } }));
vi.mock("@/services/api", () => ({
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  sessionGetCapabilities: vi.fn(() => Promise.resolve(null)),
  sessionLoggingStart: vi.fn(() => Promise.resolve("/tmp/session.log")),
  sessionLoggingStop: vi.fn(() => Promise.resolve(null)),
  sessionLoggingStatus: vi.fn(() => Promise.resolve(null)),
  getSerialLineState: vi.fn(() => Promise.resolve(null)),
  serialLineControl: vi.fn(),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));
// The guard's confirm flow is covered by its own suite; here we only assert
// TerminalView routes the close through it (never a raw removePanel).
vi.mock("@/utils/tabGroupCloseGuard", () => ({ closePanelGuarded: vi.fn() }));

import { TerminalView } from "./TerminalView";

let container: HTMLDivElement;
let root: Root;
let harness: ReturnType<typeof installBroadcastHarness>;

function tab(id: string, panelId: string, contentType = "terminal"): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    connectionType: "local",
    contentType,
    config: {} as TerminalTab["config"],
    panelId,
    isActive: true,
  } as TerminalTab;
}

function leaf(id: string, tabs: TerminalTab[]): LeafPanel {
  return { type: "leaf", id, tabs, activeTabId: tabs[0]?.id ?? null };
}

function seed(rootPanel: PanelNode, activePanelId: string): void {
  seedLayoutState({
    rootPanel,
    activePanelId,
    tabGroups: [{ id: "g1", name: "G1", rootPanel, activePanelId }],
    activeTabGroupId: "g1",
  });
}

function button(testId: string): HTMLButtonElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function click(testId: string): void {
  act(() => button(testId)!.click());
}

async function renderView(): Promise<void> {
  await act(async () => {
    root.render(<TerminalView />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  usePanelSizeStore.setState({ sizes: {} });
  harness = installBroadcastHarness();
  probes.playback = probes.scope = null;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  harness.teardown();
  clearOverrides();
  useSerialLineStore.setState({ states: {} });
  vi.clearAllMocks();
});

describe("TerminalView — broadcast toggle (#5172)", () => {
  it("stops an active broadcast through a broadcast.stop intent", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    harness.transport.seed({
      active: true,
      sourceTabId: "t1",
      scope: "all",
      targetTabIds: ["t1"],
    });
    await renderView();
    const btn = button("terminal-view-broadcast")!;
    expect(btn.getAttribute("data-active")).toBe("true");
    expect(btn.textContent).toContain("Stop broadcast");

    await act(async () => {
      btn.click();
      await Promise.resolve();
    });

    expect(harness.transport.dispatched.map((i) => i.kind)).toEqual(["broadcast.stop"]);
    expect(probes.scope?.open).toBe(false);
  });

  it("opens the scope dialog for the active terminal when idle", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();

    click("terminal-view-broadcast");

    expect(probes.scope).toMatchObject({ open: true, sourceTabId: "t1" });
    expect(harness.transport.dispatched).toEqual([]);
    act(() => probes.scope!.onOpenChange(false));
    expect(probes.scope?.open).toBe(false);
  });

  it("guides the user when no terminal is focused", async () => {
    seed(leaf("a", [tab("e1", "a", "settings")]), "a");
    await renderView();

    click("terminal-view-broadcast");

    expect(toast.info).toHaveBeenCalledWith("Focus a terminal to start broadcasting input");
    expect(probes.scope?.open).toBe(false);
  });
});

describe("TerminalView — split and close panel (#5172)", () => {
  it.each([
    ["terminal-view-split-horizontal", "horizontal"],
    ["terminal-view-split-vertical", "vertical"],
  ] as const)("%s splits the active panel %s", async (testId, direction) => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(button("terminal-view-close-panel")).toBeNull();

    click(testId);

    const { rootPanel } = layoutState();
    expect(rootPanel.type).toBe("split");
    expect(rootPanel.type === "split" && rootPanel.direction).toBe(direction);
    expect(getAllLeaves(rootPanel)).toHaveLength(2);
    // With two panels the Close Panel action appears.
    expect(button("terminal-view-close-panel")).not.toBeNull();
  });

  it("disables Split right with a reason on a panel too narrow to split right (#9034)", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    usePanelSizeStore.getState().setSize("a", { width: 200, height: 900 });
    await renderView();

    const right = button("terminal-view-split-horizontal")!;
    expect(right.getAttribute("aria-disabled")).toBe("true");
    expect(right.getAttribute("aria-description")).toBe("This panel is too narrow to split right");
    click("terminal-view-split-horizontal");
    expect(layoutState().rootPanel.type).toBe("leaf");

    // The panel is tall enough to split down.
    const down = button("terminal-view-split-vertical")!;
    expect(down.getAttribute("aria-disabled")).toBeNull();
    click("terminal-view-split-vertical");
    expect(getAllLeaves(layoutState().rootPanel)).toHaveLength(2);
  });

  it("closes the active panel through the unsaved-work guard", async () => {
    const tree: PanelNode = {
      type: "split",
      id: "s",
      direction: "horizontal",
      children: [leaf("a", [tab("t1", "a")]), leaf("b", [tab("t2", "b")])],
    };
    seed(tree, "b");
    await renderView();

    click("terminal-view-close-panel");

    expect(closePanelGuarded).toHaveBeenCalledTimes(1);
    expect(closePanelGuarded).toHaveBeenCalledWith("b");
  });

  it("names the close-panel shortcut in its tooltip label (#5779)", async () => {
    setOverride("close-panel", { key: "F10", alt: true });
    const tree: PanelNode = {
      type: "split",
      id: "s",
      direction: "horizontal",
      children: [leaf("a", [tab("t1", "a")]), leaf("b", [tab("t2", "b")])],
    };
    seed(tree, "b");
    await renderView();
    expect(button("terminal-view-close-panel")!.getAttribute("aria-label")).toBe(
      "Close panel 2 of 2 (Alt+F10)"
    );
  });

  it("names the active panel in every layout icon's label when split (#7062)", async () => {
    const tree: PanelNode = {
      type: "split",
      id: "s",
      direction: "horizontal",
      children: [
        leaf("a", [tab("t1", "a")]),
        {
          type: "split",
          id: "s2",
          direction: "vertical",
          children: [leaf("b", [tab("t2", "b")]), leaf("c", [tab("t3", "c")])],
        },
      ],
    };
    seed(tree, "b");
    await renderView();
    const label = (id: string) => button(id)!.getAttribute("aria-label")!;
    expect(label("terminal-view-new-terminal")).toMatch(/^New terminal in panel 2 of 3\b/);
    expect(label("terminal-view-split-horizontal")).toMatch(/^Split panel 2 of 3 right\b/);
    expect(label("terminal-view-split-vertical")).toMatch(/^Split panel 2 of 3 down\b/);
    expect(label("terminal-view-close-panel")).toMatch(/^Close panel 2 of 3\b/);
  });
});

describe("TerminalView — logging and play shortcuts (#5779)", () => {
  it("toggles the active session's logging on the shortcut event", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    await act(async () => {
      window.dispatchEvent(new CustomEvent(TOGGLE_SESSION_LOGGING_EVENT));
      await Promise.resolve();
    });
    expect(sessionLoggingStart).toHaveBeenCalledWith("sess-t1", undefined, false, "Tab t1");
  });

  it("opens the macro picker on the play shortcut event", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(probes.playback?.open).toBe(false);
    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_RUN_AUTOMATION_EVENT));
    });
    expect(probes.playback?.open).toBe(true);
  });
});

describe("TerminalView — macro playback and dialogs (#5172)", () => {
  it("opens the picker on the one automation the palette asked for (#5818)", async () => {
    const named = (id: string) => ({
      id,
      name: id,
      tags: [],
      steps: [],
      triggers: [],
      createdAt: "",
      updatedAt: "",
    });
    useAppStore.setState({ automations: [named("a1"), named("a2")] });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    act(() => openRunPicker("a2"));
    expect(probes.playback?.open).toBe(true);
    expect(probes.playback?.automations.map((a) => a.id)).toEqual(["a2"]);
    act(() => probes.playback!.onOpenChange(false));
    act(() => openRunPicker());
    expect(probes.playback?.automations.map((a) => a.id)).toEqual(["a1", "a2"]);
  });

  it("opens the picker on the terminals a History run went to, not the last choice (#9303)", async () => {
    seed(leaf("a", [tab("t1", "a"), tab("t2", "a")]), "a");
    await renderView();
    act(() => openRunPicker("a1", undefined, ["t2"]));
    expect(probes.playback?.open).toBe(true);
    expect(probes.playback?.pickTabIds).toEqual(["t2"]);
    expect(probes.playback?.startOnActive).toBe(false);
    act(() => probes.playback!.onOpenChange(false));
    act(() => openRunPicker("a1"));
    expect(probes.playback?.pickTabIds).toBeUndefined();
  });

  it("opens the playback dialog and forwards a play request to the store", async () => {
    const runAutomation = vi.fn(() => Promise.resolve());
    useAppStore.setState({ runAutomation });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(probes.playback?.open).toBe(false);

    click("terminal-view-run-automation");
    expect(probes.playback?.open).toBe(true);

    act(() => probes.playback!.onRun("m1", ["t1"], { parallel: false }));
    expect(runAutomation).toHaveBeenCalledWith("m1", { targetTabIds: ["t1"], parallel: false });
    act(() => probes.playback!.onOpenChange(false));
    expect(probes.playback?.open).toBe(false);
  });

  it("cancels a running playback instead of opening the dialog", async () => {
    const cancelMacroPlayback = vi.fn();
    useAppStore.setState({
      cancelMacroPlayback,
      macroPlayback: {
        macroId: "m1",
        macroName: "Deploy",
        tabId: "t1",
        played: 2,
        total: 5,
      },
    });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const btn = button("terminal-view-run-automation")!;
    // The chip's words, as the palette says them (#8735).
    expect(btn.textContent).toBe("Stop “Deploy” (40 % typed)");
    expect(btn.getAttribute("data-active")).toBe("true");

    click("terminal-view-run-automation");

    expect(cancelMacroPlayback).toHaveBeenCalledTimes(1);
    expect(probes.playback?.open).toBe(false);
  });

  it("opens a new local terminal from the toolbar", async () => {
    const addLocalShellTab = vi.fn();
    useAppStore.setState({ addLocalShellTab });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();

    click("terminal-view-new-terminal");

    expect(addLocalShellTab).toHaveBeenCalledWith();
  });
});

describe("TerminalView — toolbar layout icons and the … menu (#5559, #5756)", () => {
  function ids(selector: string): string[] {
    const el = container.querySelector(selector);
    expect(el, selector).not.toBeNull();
    return Array.from(el!.querySelectorAll("button")).map(
      (b) => b.getAttribute("data-testid") ?? ""
    );
  }

  it("keeps the layout icons visible and moves session and macro actions into the menu", async () => {
    seed(
      {
        type: "split",
        id: "s",
        direction: "horizontal",
        children: [leaf("a", [tab("t1", "a")]), leaf("b", [])],
        sizes: [50, 50],
      } as PanelNode,
      "a"
    );
    await renderView();

    expect(ids('[data-testid="terminal-view-toolbar-layout"]')).toEqual([
      "terminal-view-new-terminal",
      // "+" and its shell menu are one split control (#8845).
      "terminal-view-new-terminal-menu",
      "terminal-view-split-horizontal",
      "terminal-view-split-vertical",
      "terminal-view-close-panel",
    ]);
    // #5849: the sidebar toggle sits behind a divider, apart from the split icons.
    const sidebar = button("terminal-view-toggle-sidebar")!;
    expect(sidebar.closest('[data-testid="terminal-view-toolbar-layout"]')).toBeNull();
    expect(sidebar.previousElementSibling?.getAttribute("role")).toBe("separator");
    expect(button("terminal-view-more-actions")).not.toBeNull();
    // Two panels: Maximize panel (#8864), then "Merge panels" (#6750).
    expect(ids('[data-testid="terminal-view-more-menu"]')).toEqual([
      "terminal-view-maximize-panel",
      "terminal-view-merge-panel",
      "terminal-view-even-out-panels",
      "terminal-view-broadcast",
      "terminal-view-toggle-logging",
      "terminal-view-record",
      "terminal-view-run-automation",
    ]);
    // The old session and macro groups are gone from the toolbar.
    expect(container.querySelector('[data-testid="terminal-view-toolbar-session"]')).toBeNull();
    expect(container.querySelector('[data-testid="terminal-view-toolbar-macros"]')).toBeNull();
  });

  it("names the registry shortcut in each layout icon's tooltip label", async () => {
    setOverride("new-terminal", { key: "F7" });
    setOverride("split-right", { key: "F8" });
    setOverride("split-down", { key: "F9" });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(button("terminal-view-new-terminal")!.getAttribute("aria-label")).toBe(
      "New terminal (F7)"
    );
    expect(button("terminal-view-split-horizontal")!.getAttribute("aria-label")).toBe(
      "Split right (F8)"
    );
    expect(button("terminal-view-split-vertical")!.getAttribute("aria-label")).toBe(
      "Split down (F9)"
    );
  });

  it("right-aligns the broadcast shortcut in its menu row", async () => {
    setOverride("toggle-broadcast", { key: "F6" });
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const row = button("terminal-view-broadcast")!;
    expect(row.querySelector(".ui-menu__shortcut")?.textContent).toBe("F6");
    // A click asks for the scope (#1956), so the row names none (#8735).
    expect(row.textContent).toContain("Start broadcasting input…");
  });

  it("draws Record automation as a record glyph, not a plain circle", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const svg = button("terminal-view-record")!.querySelector("svg")!;
    expect(svg.getAttribute("class")).toContain("lucide-circle-dot");
  });

  it("draws each layout icon with its own glyph, and only new terminal as a plus (#5849)", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const glyph = (id: string) =>
      (button(id)!.querySelector("svg")!.getAttribute("class") ?? "")
        .split(/\s+/)
        .find((c) => c.startsWith("lucide-"));
    const glyphs = [
      "terminal-view-new-terminal",
      "terminal-view-split-horizontal",
      "terminal-view-split-vertical",
      "terminal-view-toggle-sidebar",
    ].map(glyph);
    expect(glyphs).toEqual([
      "lucide-plus",
      "lucide-square-split-horizontal",
      "lucide-square-split-vertical",
      "lucide-panel-left",
    ]);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    expect(container.querySelectorAll(".terminal-view__toolbar svg.lucide-plus")).toHaveLength(1);
  });

  it("reports the sidebar toggle's state through aria-pressed (#5849)", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const sidebar = () => button("terminal-view-toggle-sidebar")!;
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    expect(sidebar().getAttribute("aria-pressed")).toBe("true");
    expect(sidebar().className).toContain("terminal-view__toolbar-action--active");
    act(() => sidebar().click());
    expect(sidebar().getAttribute("aria-pressed")).toBe("false");
    expect(sidebar().className).not.toContain("terminal-view__toolbar-action--active");
  });

  it("keeps every icon-only action named for tooltips and assistive tech", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const buttons = container.querySelectorAll(
      ".terminal-view__toolbar-actions button:not([role^='menuitem'])"
    );
    expect(buttons.length).toBeGreaterThanOrEqual(5);
    for (const b of buttons) expect(b.getAttribute("aria-label")).toBeTruthy();
  });
});

describe("TerminalView — running actions stay visible as chips (#5756)", () => {
  it("shows no chip while nothing runs", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(container.querySelector('[data-testid="terminal-view-active-states"]')).toBeNull();
    expect(button("terminal-view-more-actions")!.getAttribute("data-active-count")).toBe("0");
  });

  it("names an active broadcast and stops it from the chip", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    harness.transport.seed({
      active: true,
      sourceTabId: "t1",
      scope: "all",
      targetTabIds: ["t1"],
    });
    await renderView();
    const chip = button("terminal-view-active-broadcast")!;
    expect(chip.textContent).toBe("Broadcasting");
    expect(chip.getAttribute("aria-label")).toMatch(/^Stop broadcasting input/);
    expect(button("terminal-view-more-actions")!.getAttribute("data-active-count")).toBe("1");

    await act(async () => {
      chip.click();
      await Promise.resolve();
    });
    expect(harness.transport.dispatched.map((i) => i.kind)).toEqual(["broadcast.stop"]);
  });

  it("records the active terminal from the menu, and stops there (#1674, #5818)", async () => {
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    const row = () => button("terminal-view-record")!;
    // The palette's words: where it records (#8735).
    expect(row().textContent).toBe("Start recording in Tab t1");
    expect(row().getAttribute("data-active")).toBe("false");
    expect(button("terminal-view-active-recording")).toBeNull();

    click("terminal-view-record");
    expect(useAppStore.getState().recording?.tabId).toBe("t1");
    // #8044: the row says what a click does now, in the chip's words.
    expect(row().textContent).toBe("Stop recording");
    expect(row().getAttribute("data-active")).toBe("true");

    act(() => useAppStore.getState().recordInput("t1", "ls\r"));
    click("terminal-view-record");
    expect(useAppStore.getState()).toMatchObject({ recording: null, recordingSaveOpen: true });
  });

  it("names a running recording and playback, each stoppable from its chip", async () => {
    const cancelMacroPlayback = vi.fn();
    const toggleRecording = vi.fn();
    useAppStore.setState({
      cancelMacroPlayback,
      toggleRecording,
      recording: {
        tabId: "t1",
        tabTitle: "a",
        keys: 1,
        atPrompt: false,
        judging: 0,
        stopping: false,
        intoEditor: null,
      },
      macroPlayback: {
        macroId: "m1",
        macroName: "Deploy",
        tabId: "t1",
        played: 1,
        total: 3,
      },
    } as unknown as Parameters<typeof useAppStore.setState>[0]);
    seed(leaf("a", [tab("t1", "a")]), "a");
    await renderView();
    expect(button("terminal-view-active-recording")!.textContent).toBe("Stop recording");
    expect(button("terminal-view-active-playback")!.textContent).toBe("Stop “Deploy” (33 % typed)");

    click("terminal-view-active-recording");
    click("terminal-view-active-playback");
    expect(toggleRecording).toHaveBeenCalledTimes(1);
    expect(cancelMacroPlayback).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalView — agent-hosted serial tab (#6761)", () => {
  it("adds the serial rows to the menu once the agent reported the levels", async () => {
    const agentSerial = {
      ...tab("t1", "a"),
      config: {
        type: "remote-session",
        config: { agentId: "a1", sessionType: "serial", port: "/dev/ttyUSB0" },
      } as TerminalTab["config"],
    };
    seed(leaf("a", [agentSerial]), "a");
    await renderView();
    const serialRow = () => container.querySelector('[data-testid="terminal-view-serial-break"]');
    // An agent that has not answered (or never will, an older one) shows none.
    expect(serialRow()).toBeNull();

    const levels = { dtr: true, rts: true, rtsFlowControlled: false };
    // The rows re-read the levels as they render.
    vi.mocked(getSerialLineState).mockResolvedValue(levels);
    await act(async () => {
      useSerialLineStore.getState().setState("sess-t1", levels);
    });
    expect(serialRow()).not.toBeNull();
  });
});

describe("TerminalView — hidden status bar pill (#9500)", () => {
  it("puts the pill last in the toolbar, the window's top-right corner", async () => {
    seed(leaf("p1", [tab("t1", "p1")]), "p1");
    await renderView();
    const actions = button("terminal-view-toolbar-actions")!;
    expect(actions.lastElementChild?.getAttribute("data-testid")).toBe("status-bar-pill-probe");
  });

  it("keeps it in an empty window, which has no tab bar", async () => {
    seed(leaf("p1", []), "p1");
    await renderView();
    expect(button("status-bar-pill-probe")).not.toBeNull();
  });
});
