/**
 * The session rules know remote desktops (#9542): a connected RDP/VNC tab is
 * live, so its menus offer Disconnect and its close asks, like a terminal's.
 */
import { describe, it, expect } from "vitest";
import {
  remoteDesktopLiveness,
  tabHasLiveSession,
  tabHoldsSession,
  tabKindHoldsSession,
  tabSessionLiveness,
  type CloseSessionMaps,
  type TabSessionLiveness,
} from "./tabLiveSession";
import type { TabContentType, TerminalTab } from "@/types/terminal";
import type { GraphicalSessionState } from "@/types/remoteDesktop";

function desktop(overrides: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id: "rd-1",
    sessionId: "rd-sess-1",
    title: "desk.example",
    connectionType: "rdp",
    contentType: "remote-desktop",
    config: { type: "rdp", config: { host: "desk.example" } },
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

function maps(state?: GraphicalSessionState): CloseSessionMaps {
  return {
    terminalExitedTabs: {},
    terminalSpawnErrors: {},
    startingConnects: {},
    sessions: {},
    remoteDesktopStates: state ? { "rd-1": state } : {},
  };
}

const EXPECTED: Record<GraphicalSessionState, TabSessionLiveness> = {
  connecting: "connecting",
  authenticating: "connecting",
  active: "live",
  resizing: "live",
  reconnecting: "reconnecting",
  disconnected: "none",
  serverClosed: "none",
  authFailed: "none",
  connectFailed: "none",
  closed: "none",
};

describe("remote-desktop liveness (#9542)", () => {
  it.each(Object.entries(EXPECTED))("%s is %s", (state, liveness) => {
    const s = state as GraphicalSessionState;
    expect(remoteDesktopLiveness(s)).toBe(liveness);
    expect(tabSessionLiveness(desktop(), maps(s))).toBe(liveness);
    // Disconnect is offered while it holds a session at all (also cancels a connect).
    expect(tabHoldsSession(desktop(), maps(s))).toBe(liveness !== "none");
  });

  it("a live remote desktop warrants the close confirm", () => {
    expect(tabHasLiveSession(desktop(), maps("active"))).toBe(true);
    expect(tabHasLiveSession(desktop(), maps("closed"))).toBe(false);
  });

  it("holds nothing before its pane reported a state", () => {
    expect(tabSessionLiveness(desktop(), maps())).toBe("none");
    expect(tabHoldsSession(desktop(), maps())).toBe(false);
  });

  it("is taken over when another window controls its session", () => {
    const evicted = { ...maps("active"), isSessionWindowEvicted: (id?: string | null) => !!id };
    expect(tabSessionLiveness(desktop(), evicted)).toBe("takenOver");
    expect(tabHasLiveSession(desktop(), evicted)).toBe(false);
  });
});

/**
 * Guard: every tab kind says whether the session rules cover it. A new kind
 * fails to compile here until someone decides; a kind marked as holding a
 * session must come out `live` when its session is up.
 */
const KIND_HOLDS_SESSION: Record<TabContentType, boolean> = {
  terminal: true,
  "remote-desktop": true,
  "agent-error": false,
  settings: false,
  editor: false,
  "connection-editor": false,
  "log-viewer": false,
  "tunnel-editor": false,
  "server-editor": false,
  "workspace-editor": false,
  "network-diagnostic": false,
  "plugin-detail": false,
  // A terminal-less (FTP) connection (#9550).
  "file-browser": true,
  "transfer-view": false,
};

describe("every session-holding tab kind is covered by tabSessionLiveness (#9542)", () => {
  it.each(Object.entries(KIND_HOLDS_SESSION))("%s holds a session: %s", (kind, holds) => {
    const contentType = kind as TabContentType;
    expect(tabKindHoldsSession(contentType)).toBe(holds);
    const tab = desktop({
      contentType,
      connectionType: "ssh",
      config: { type: "ssh", config: {} },
    });
    const up = { ...maps("active"), fileBrowserTabStates: { [tab.id]: "connected" as const } };
    expect(tabSessionLiveness(tab, up)).toBe(holds ? "live" : "none");
  });
});
