/**
 * The terminal toolbar exposes a session-logging toggle (#1960): it starts and
 * stops writing the active session's output to a file. With no terminal focused
 * it surfaces guidance rather than silently doing nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { useSessionLoggingStore } from "@/store/sessionLoggingState";
import { toast } from "@/components/ui";
import { sessionLoggingStart } from "@/services/api";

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
vi.mock("@/components/Automations/RunTargetsDialog", () => ({ RunTargetsDialog: () => null }));
vi.mock("./BroadcastScopeDialog", () => ({ BroadcastScopeDialog: () => null }));
vi.mock("@/components/SplitView", () => ({ SplitView: () => null }));
vi.mock("@/services/events", () => ({ terminalDispatcher: { init: vi.fn() } }));
vi.mock("@/services/api", () => ({
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  sessionLoggingStart: vi.fn(() => Promise.resolve("/tmp/session.log")),
  sessionLoggingStop: vi.fn(() => Promise.resolve(null)),
  sessionLoggingStatus: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendWarn: vi.fn() }));

import { TerminalView } from "./TerminalView";

let container: HTMLDivElement;
let root: Root;

function loggingButton(): HTMLButtonElement {
  return document.querySelector(
    '[data-testid="terminal-view-toggle-logging"]'
  ) as HTMLButtonElement;
}

describe("TerminalView — session logging button (#1960)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useSessionLoggingStore.setState({ sessions: new Set(), info: new Map() });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<TerminalView />));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders the logging button in an idle (not-logging) state", () => {
    const btn = loggingButton();
    expect(btn).toBeTruthy();
    expect(btn.getAttribute("data-active")).toBe("false");
    expect(btn.textContent).toBe("Log session output");
    // #5756: no running-logging chip while idle.
    expect(document.querySelector('[data-testid="terminal-view-active-logging"]')).toBeNull();
  });

  it("guides the user instead of logging when no terminal is focused", () => {
    act(() => loggingButton().click());

    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(sessionLoggingStart).not.toHaveBeenCalled();
  });
});
