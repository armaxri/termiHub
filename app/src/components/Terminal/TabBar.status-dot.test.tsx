import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TabBar } from "./TabBar";
import { TooltipProvider } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import {
  clearAwaitingFirstPrompt,
  markAwaitingFirstPrompt,
  useShellPromptStore,
} from "@/store/shellPromptStore";
import { TerminalTab } from "@/types/terminal";
import {
  connecting,
  disconnected,
  flushSessionRegion,
  withExit,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";

// Render the *real* Tab so we exercise the actual state-dot markup, but stub out
// the dnd-kit sortable wrapper and the terminal registry so the component mounts
// cleanly in jsdom.
vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  horizontalListSortingStrategy: {},
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("./TerminalRegistry", () => ({
  useTerminalRegistry: () => ({
    clearTerminal: vi.fn(),
    saveTerminalToFile: vi.fn().mockResolvedValue(undefined),
    copyTerminalToClipboard: vi.fn().mockResolvedValue(undefined),
    openTerminalInEditor: vi.fn(),
  }),
}));

vi.mock("./ColorPickerDialog", () => ({ ColorPickerDialog: () => null }));
vi.mock("./RenameDialog", () => ({ RenameDialog: () => null }));

const PANEL_ID = "panel-1";

// The connecting/reconnecting AND disconnected(exited) status the dot reads is
// sourced purely from the projected `session-lifecycle` region (#2205 / #2625), so
// seed the region for those states. Only the failed dot still reads its `appStore`
// slice (`terminalSpawnErrors`).
const harness = installSessionLifecycleHarness();

function makeTerminalTab(id: string, isActive: boolean): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: `Tab ${id}`,
    // Concrete connection type — NOT "remote" (the old dead-code path).
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: PANEL_ID,
    isActive,
  };
}

let container: HTMLDivElement;
let root: Root;

async function render(tabs: TerminalTab[]) {
  act(() => {
    root.render(
      <TooltipProvider>
        <TabBar panelId={PANEL_ID} tabs={tabs} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

/** Return the state-dot element for a given tab id, or null. */
function dotFor(tabId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="tab-state-dot-${tabId}"]`);
}

function resetStore() {
  useAppStore.setState({
    terminalSpawnErrors: {},
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  resetStore();
  useShellPromptStore.setState({ awaitingFirstPrompt: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("TabBar — per-tab connection status dot", () => {
  it("renders a 'connected' dot for a terminal tab with no lifecycle flags", async () => {
    await render([makeTerminalTab("t1", true)]);
    const dot = dotFor("t1");
    expect(dot).not.toBeNull();
    expect(dot?.className).toContain("tab__state-dot--connected");
  });

  it("renders a 'connecting' dot while the terminal is connecting", async () => {
    harness.transport.setSession("t1", connecting());
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.className).toContain("tab__state-dot--connecting");
  });

  it("renders a 'failed' dot when the terminal has a spawn error", async () => {
    await render([makeTerminalTab("t1", true)]);
    act(() => {
      useAppStore.setState({ terminalSpawnErrors: { t1: "boom" } });
    });
    expect(dotFor("t1")?.className).toContain("tab__state-dot--failed");
  });

  it("exposes a non-colour accessible name for the connected state", async () => {
    await render([makeTerminalTab("t1", true)]);
    const dot = dotFor("t1");
    // role=img + aria-label surface the status to AT without hover/colour.
    expect(dot?.getAttribute("role")).toBe("img");
    expect(dot?.getAttribute("aria-label")).toBe("Connected");
  });

  it("exposes a non-colour accessible name for the failed state", async () => {
    await render([makeTerminalTab("t1", true)]);
    act(() => {
      useAppStore.setState({ terminalSpawnErrors: { t1: "boom" } });
    });
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe("Connection failed");
  });

  it("exposes a non-colour accessible name for the connecting state", async () => {
    harness.transport.setSession("t1", connecting());
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe("Connecting");
  });

  it("exposes a non-colour accessible name for the disconnected state", async () => {
    harness.transport.setSession("t1", disconnected());
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe("Session ended");
  });

  it("renders a 'disconnected' dot when the terminal session has exited", async () => {
    harness.transport.setSession("t1", disconnected());
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.className).toContain("tab__state-dot--disconnected");
  });

  it("renders a neutral 'exited' marker when the session's process exited (#5955)", async () => {
    harness.transport.setSession("t1", withExit(disconnected(), { code: 3, reason: "dropped" }));
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.className).toContain("tab__state-dot--exited");
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe("Process exited");
  });

  it("keeps the 'disconnected' plug for a dropped link (#5955)", async () => {
    harness.transport.setSession(
      "t1",
      withExit(disconnected("unexpected"), { code: null, reason: "dropped" })
    );
    await render([makeTerminalTab("t1", true)]);
    await flushSessionRegion();
    expect(dotFor("t1")?.className).toContain("tab__state-dot--disconnected");
  });

  it("reflects state changes on a background (inactive) tab without focusing it", async () => {
    // t1 is active/focused, t2 is a background tab.
    await render([makeTerminalTab("t1", true), makeTerminalTab("t2", false)]);
    // Establish the region subscription before mutating it post-render.
    await flushSessionRegion();

    // Background tab starts connected.
    expect(dotFor("t2")?.className).toContain("tab__state-dot--connected");

    // Its session drops while it stays in the background.
    act(() => harness.transport.setSession("t2", disconnected()));
    await flushSessionRegion();

    expect(dotFor("t2")?.className).toContain("tab__state-dot--disconnected");
    // The focused tab is unaffected.
    expect(dotFor("t1")?.className).toContain("tab__state-dot--connected");
  });

  it("stays neutral until the shell's first prompt mark, then turns connected (#5891)", async () => {
    await render([makeTerminalTab("t1", true), makeTerminalTab("t2", false)]);
    act(() => markAwaitingFirstPrompt("t1"));
    const dot = dotFor("t1");
    expect(dot?.className).toContain("tab__state-dot--starting");
    expect(dot?.className).not.toContain("tab__state-dot--connected");
    expect(dot?.getAttribute("aria-label")).toBe("Waiting for the shell's first prompt");
    // The tab\'s one tooltip names the state (#9751).
    expect(dot?.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toContain(
      "Waiting for the shell's first prompt"
    );
    // A tab without shell integration is never marked and stays connected.
    expect(dotFor("t2")?.className).toContain("tab__state-dot--connected");

    act(() => clearAwaitingFirstPrompt("t1"));
    expect(dotFor("t1")?.className).toContain("tab__state-dot--connected");
    expect(dotFor("t1")?.getAttribute("aria-label")).toBe("Connected");
  });
});

describe("TabBar — remote-desktop tab state (#7112)", () => {
  function makeDesktopTab(id: string, isActive: boolean): TerminalTab {
    return {
      ...makeTerminalTab(id, isActive),
      connectionType: "rdp",
      contentType: "remote-desktop",
      config: { type: "rdp", config: { host: "desk.example" } },
    };
  }

  beforeEach(() => {
    useAppStore.setState({ remoteDesktopStates: {} });
  });

  it("draws no mark before the desktop's pane reports a state", async () => {
    await render([makeDesktopTab("d1", false)]);
    expect(dotFor("d1")).toBeNull();
  });

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["authenticating", "connecting", "Connecting"],
    ["active", "connected", "Connected"],
    ["reconnecting", "connecting", "Reconnecting"],
    ["connectFailed", "failed", "Connection failed"],
    ["authFailed", "failed", "Connection failed"],
    ["disconnected", "disconnected", "Session ended"],
    ["serverClosed", "disconnected", "Session ended"],
    ["closed", "disconnected", "Session ended"],
  ] as const)(
    "marks a background %s desktop with the %s dot, named %s",
    async (state, dot, label) => {
      await render([makeTerminalTab("t1", true), makeDesktopTab("d1", false)]);
      act(() => useAppStore.getState().setRemoteDesktopState("d1", state));
      const mark = dotFor("d1");
      expect(mark?.className).toContain(`tab__state-dot--${dot}`);
      expect(mark?.getAttribute("aria-label")).toBe(label);
      // The tab\'s one tooltip names the state (#9751).
      expect(mark?.closest("[data-tooltip]")?.getAttribute("data-tooltip")).toContain(label);
    }
  );

  it("follows the desktop from live to reconnecting to ended", async () => {
    await render([makeTerminalTab("t1", true), makeDesktopTab("d1", false)]);
    act(() => useAppStore.getState().setRemoteDesktopState("d1", "active"));
    expect(dotFor("d1")?.className).toContain("tab__state-dot--connected");
    act(() => useAppStore.getState().setRemoteDesktopState("d1", "reconnecting"));
    expect(dotFor("d1")?.getAttribute("aria-label")).toBe("Reconnecting");
    act(() => useAppStore.getState().setRemoteDesktopState("d1", "serverClosed"));
    expect(dotFor("d1")?.className).toContain("tab__state-dot--disconnected");
  });
});
