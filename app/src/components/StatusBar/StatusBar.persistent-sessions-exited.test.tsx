/**
 * #7495: a persistent session whose process exited is no background session.
 * Its tab shows "Process exited"; the "∞ N background sessions" count must agree and
 * leave it out, from the same session state the tab mark reads.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { StatusBar } from "./StatusBar";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalExitInfo } from "@/types/terminal";
import { flushAsync } from "@/test/flushAsync";

const CONN = "agent-1:def-persist";
let viewVersion = 1000;

function renderStatusBar(root: Root) {
  root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)));
}

function openPersistentTab(): string {
  return useAppStore
    .getState()
    .addTab(
      "persist",
      "remote-session",
      { type: "remote-session", config: { agentId: "agent-1", sessionType: "shell" } },
      { contentType: "terminal", sessionId: null, persistentConnectionId: CONN }
    );
}

/**
 * A plain tab opened last, so it is the front tab and the persistent tabs sit
 * behind it: a session in view is no background session (#7558).
 */
function openFrontTab(): void {
  useAppStore
    .getState()
    .addTab("plain", "local", { type: "local", config: {} }, { contentType: "terminal" });
}

function lifecycle(sessions: Record<string, TerminalExitInfo | null>) {
  const view: Record<string, ProjectedSessionLifecycle> = {};
  for (const [tabId, exit] of Object.entries(sessions)) {
    view[tabId] = {
      status: "connected",
      reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
      ...(exit ? { exit } : {}),
    } as ProjectedSessionLifecycle;
  }
  act(() => __emitSessionViewForTest({ sessions: view }, ++viewVersion));
}

describe("StatusBar — exited persistent sessions leave the background count (#7495)", () => {
  let container: HTMLDivElement;
  let root: Root;

  const query = () => container.querySelector('[data-testid="persistent-sessions-indicator"]');

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({
      persistentSessions: {
        [CONN]: { connectionId: CONN, sessionId: "s1", state: "attached", attachedTabIds: [] },
      },
    });
  });

  afterEach(() => {
    lifecycle({});
    act(() => root.unmount());
    container.remove();
  });

  it("counts a persistent session whose tab still runs it", async () => {
    const tab = openPersistentTab();
    openFrontTab();
    lifecycle({ [tab]: null });
    act(() => renderStatusBar(root));
    await flushAsync();

    expect(query()?.querySelector(".status-bar__count")?.textContent).toBe("1");
  });

  it("hides the count once the session's process exited", async () => {
    const tab = openPersistentTab();
    openFrontTab();
    act(() => renderStatusBar(root));
    await flushAsync();
    expect(query()).not.toBeNull();

    lifecycle({ [tab]: { code: 1, reason: "dropped" } });
    await flushAsync();

    expect(query()).toBeNull();
  });

  it("counts it again when another tab restarted the session", async () => {
    const exitedTab = openPersistentTab();
    const liveTab = openPersistentTab();
    openFrontTab();
    lifecycle({ [exitedTab]: { code: 1, reason: "dropped" }, [liveTab]: null });
    act(() => renderStatusBar(root));
    await flushAsync();

    expect(query()?.querySelector(".status-bar__count")?.textContent).toBe("1");
  });
});
