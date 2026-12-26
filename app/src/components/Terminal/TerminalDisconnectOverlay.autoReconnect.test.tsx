import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import {
  flushSessionRegion,
  installSessionLifecycleHarness,
  reconnecting,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedReconnect } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";

// Stub lucide-react icons used in the overlay.
vi.mock("lucide-react", async (importOriginal) => ({
  // The real glyphs the shared maps (MEANING_ICONS) import, then the stubs.
  ...(await importOriginal<typeof import("lucide-react")>()),
  RotateCcw: () => null,
  PanelBottom: () => null,
  ChevronsRight: () => null,
  Code: () => null,
  RadioTower: () => null,
  MonitorCloud: () => null,
  Activity: () => null,
  Stethoscope: () => null,
  Signal: () => null,
  FileClock: () => null,
  ChartColumn: () => null,
  Usb: () => null,
  Unplug: () => null,
  Plus: () => null,
  WifiOff: () => null,
  RefreshCw: () => null,
  X: () => null,
  OctagonX: () => null,
  TriangleAlert: () => null,
  Loader2: () => null,
  CheckCircle2: () => null,
}));

/** A `waiting` reconnect detail (the countdown-driving phase). */
function waiting(over: Partial<ProjectedReconnect> = {}): ProjectedReconnect {
  return { phase: "waiting", attempt: 0, delayMs: 2_000, ...over };
}

/**
 * Seed a terminal tab into the active panel tree so the countdown overlay can read
 * its connection config — the source of the on-reconnect command since #2205
 * moved the loop off `appStore` (`onReconnectCommandForTabId`).
 */
function seedTabConfig(onReconnectCommand?: string) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "sess-tab-1",
    title: "srv",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: onReconnectCommand ? { onReconnectCommand } : {} },
    panelId: leafId,
    isActive: true,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

describe("TerminalDisconnectOverlay — agentless auto-reconnect variant (#1962)", () => {
  // The reconnect loop is now sourced purely from the projected `session-lifecycle`
  // region (#2205), so seed a `waiting` reconnect there rather than the removed
  // `appStore.terminalAutoReconnect` record. The on-reconnect command still comes
  // from the tab's connection config (see `seedTabConfig`).
  const harness = installSessionLifecycleHarness();

  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    // Reset the panel tree so a tab's `onReconnectCommand` config seeded by one
    // test (via `seedTabConfig`) does not leak into the next (the command is now
    // read from the tab config, not the removed auto-reconnect record).
    const leafId = layoutState().rootPanel.id;
    seedLayoutState({ rootPanel: { type: "leaf", id: leafId, tabs: [], activeTabId: null } });
    useAppStore.setState({
      terminalViewMode: {},
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("shows the countdown, attempt progress, and the honest continuity note while waiting", async () => {
    seedTabConfig();
    harness.transport.setSession("tab-1", reconnecting(waiting({ attempt: 1, delayMs: 3_400 })));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId="tab-1" />));
    });
    await flushSessionRegion();

    expect(container.querySelector("[data-testid='terminal-disconnect-overlay']")).not.toBeNull();
    expect(container.textContent).toContain("reconnecting");
    const countdown = container.querySelector("[data-testid='terminal-auto-reconnect-countdown']");
    expect(countdown?.textContent).toContain("Attempt 2 of 10");
    // Honest about agentless continuity, in one sentence (#8040).
    expect(container.querySelector("[data-testid='terminal-reconnect-detail']")?.textContent).toBe(
      "Running programs are lost; input is paused: keys you press now are not sent."
    );
  });

  it("announces the on-reconnect command when one is configured (#1978)", async () => {
    seedTabConfig("tmux attach");
    harness.transport.setSession("tab-1", reconnecting(waiting()));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId="tab-1" />));
    });
    await flushSessionRegion();

    const note = container.querySelector("[data-testid='terminal-auto-reconnect-command']");
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain("Will run");
    expect(note?.querySelector("code")?.textContent).toBe("tmux attach");
  });

  it("omits the on-reconnect note when no command is configured (#1978)", async () => {
    harness.transport.setSession("tab-1", reconnecting(waiting()));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId="tab-1" />));
    });
    await flushSessionRegion();
    expect(container.querySelector("[data-testid='terminal-auto-reconnect-command']")).toBeNull();
  });

  it("takes precedence over the exited/disconnected overlay", async () => {
    harness.transport.setSession("tab-1", reconnecting(waiting()));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId="tab-1" />));
    });
    await flushSessionRegion();
    // The manual "Session ended" heading must NOT appear while auto-
    // reconnect is counting down.
    expect(container.textContent).not.toContain("Session ended");
    expect(container.textContent).toContain("Reconnecting…");
  });

  it("cancel button stops the loop via cancelAutoReconnect", async () => {
    const cancelSpy = vi.fn();
    useAppStore.setState({ cancelAutoReconnect: cancelSpy });
    harness.transport.setSession("tab-1", reconnecting(waiting()));
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId="tab-1" />));
    });
    await flushSessionRegion();

    const btn = container.querySelector<HTMLButtonElement>(
      "[data-testid='terminal-auto-reconnect-cancel-btn']"
    );
    expect(btn).not.toBeNull();
    act(() => {
      btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(cancelSpy).toHaveBeenCalledWith("tab-1");
  });
});
