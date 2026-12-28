/**
 * A remote desktop that dropped says why nothing retries (#9544), with the
 * terminal strip's shared note: Auto-reconnect is off (with a **Turn on
 * auto-reconnect** link to the saved connection's switch), or termiHub tried
 * N times and stopped. A non-retryable drop, "You disconnected" and "The
 * server ended the session" show no note.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RemoteDesktopOverlay } from "./RemoteDesktopOverlay";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import { MAX_RECONNECT_ATTEMPTS } from "@/types/remoteDesktop";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { useAppStore } from "@/store/appStore";

const TAB = "tab-rd-note";
const OFF = "remote-desktop-auto-reconnect-off";
const LINK = "remote-desktop-turn-on-auto-reconnect";
const GAVE_UP = "remote-desktop-reconnect-gave-up";

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function seedRdpTab(autoReconnect: boolean, connectionId?: string) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: null,
    title: "desk.example",
    connectionType: "rdp",
    contentType: "remote-desktop",
    config: { type: "rdp", config: { host: "desk.example", autoReconnect } },
    panelId: leafId,
    isActive: true,
    ...(connectionId ? { connectionId } : {}),
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

function render(state: GraphicalSessionState, reconnectAttempt = 0, message: string | null = null) {
  act(() => {
    root.render(
      <RemoteDesktopOverlay
        tabId={TAB}
        state={state}
        host="desk.example"
        reconnectAttempt={reconnectAttempt}
        message={message}
        onCancel={vi.fn()}
        onCancelConnect={vi.fn()}
        onReconnect={vi.fn()}
        onCloseTab={vi.fn()}
        isActive
      />
    );
  });
}

describe("RemoteDesktopOverlay — why a dropped desktop does not retry (#9544)", () => {
  const openConnectionEditorTab = vi.fn();
  let original: ReturnType<typeof useAppStore.getState>["openConnectionEditorTab"];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    original = useAppStore.getState().openConnectionEditorTab;
    openConnectionEditorTab.mockReset();
    useAppStore.setState({ openConnectionEditorTab });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState({ openConnectionEditorTab: original });
  });

  it("Auto-reconnect off: the terminal's note under the cause, linking to the switch", () => {
    seedRdpTab(false, "conn-rdp");
    render("disconnected");
    expect(query("remote-desktop-ended-cause")?.textContent).toBe(
      "The connection to desk.example was lost."
    );
    expect(query(OFF)?.textContent).toBe(
      "Auto-reconnect is off for this connection. Turn on auto-reconnect…"
    );
    expect(query(GAVE_UP)).toBeNull();

    act(() => query(LINK)!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "conn-rdp",
      undefined,
      expect.objectContaining({ field: "autoReconnect" })
    );
  });

  it("Auto-reconnect off without a saved connection says where the setting lives", () => {
    seedRdpTab(false);
    render("disconnected");
    expect(query(LINK)).toBeNull();
    expect(query(OFF)?.textContent).toBe(
      "Auto-reconnect is off for this connection. " +
        "Turn it on with “Auto-reconnect” in the connection's settings."
    );
  });

  it("a spent budget says how often termiHub tried, then the last error (#9886)", () => {
    seedRdpTab(true, "conn-rdp");
    render(
      "disconnected",
      MAX_RECONNECT_ATTEMPTS,
      `Reconnect failed after ${MAX_RECONNECT_ATTEMPTS} attempts: Connection refused (os error 61)`
    );
    expect(query("remote-desktop-ended-cause")?.textContent).toBe(
      "The connection to desk.example was lost."
    );
    expect(query(GAVE_UP)?.textContent).toBe(
      `termiHub tried ${MAX_RECONNECT_ATTEMPTS} times and stopped.`
    );
    expect(query(OFF)).toBeNull();
    // Unclassified here (no typed code), so the backend's words are the line.
    expect(query("remote-desktop-ended-last-error")?.textContent).toContain(
      "Connection refused (os error 61)"
    );
  });

  it("a non-retryable drop with Auto-reconnect on shows no note", () => {
    seedRdpTab(true, "conn-rdp");
    const reason = "The VNC server sent data termiHub can't handle: unsupported encoding 7";
    render("disconnected", 0, reason);
    expect(query("remote-desktop-ended-cause")?.textContent).toBe(reason);
    expect(query(OFF)).toBeNull();
    expect(query(GAVE_UP)).toBeNull();
  });

  it.each(["closed", "serverClosed"] as const)(
    "%s was never retried, so it shows no note even with Auto-reconnect off",
    (state) => {
      seedRdpTab(false, "conn-rdp");
      render(state);
      expect(query(OFF)).toBeNull();
      expect(query(GAVE_UP)).toBeNull();
    }
  );
});
