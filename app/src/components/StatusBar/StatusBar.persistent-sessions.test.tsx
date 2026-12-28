/**
 * Tests for the background persistent-session count segment (#1882).
 *
 * The status bar shows an infinity-icon segment with the number of persistent
 * connections whose background process is currently running (state `running`
 * or `attached`). It counts across desktop-local and agent-hosted sessions
 * (both live in the store's `persistentSessions` map), is hidden when none are
 * running, and opens the Connections sidebar when clicked.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { StatusBar } from "./StatusBar";
import type {
  PersistentRunState,
  PersistentSessionEntry,
  SavedConnection,
} from "@/types/connection";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { flushAsync } from "@/test/flushAsync";
import { getComposedLayout } from "@/store/layoutHelpers";
import { findLeafByTab } from "@/utils/panelTree";

function renderStatusBar(root: Root) {
  root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)));
}

function entry(connectionId: string, state: PersistentRunState): PersistentSessionEntry {
  return { connectionId, sessionId: "s1", state, attachedTabIds: [] };
}

function setSessions(sessions: Record<string, PersistentSessionEntry>) {
  useAppStore.setState({ persistentSessions: sessions });
}

setupConnectionsRegion();

describe("StatusBar — persistent-session count segment", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const query = () => container.querySelector('[data-testid="persistent-sessions-indicator"]');

  it("is hidden when no persistent sessions are running", async () => {
    setSessions({
      a: entry("a", "stopped"),
      b: entry("b", "starting"),
      c: entry("c", "error"),
    });

    act(() => renderStatusBar(root));
    await flushAsync();

    expect(query()).toBeNull();
  });

  it("counts only running and attached sessions", async () => {
    setSessions({
      a: entry("a", "running"),
      b: entry("b", "attached"),
      c: entry("c", "starting"),
      d: entry("d", "stopping"),
      e: entry("e", "stopped"),
      f: entry("f", "error"),
    });

    act(() => renderStatusBar(root));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("2");
    expect(item!.getAttribute("aria-label")).toContain("2 background sessions running");
  });

  it("uses the singular label for a single running session", async () => {
    setSessions({ a: entry("a", "running") });

    act(() => renderStatusBar(root));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("1");
    expect(item!.getAttribute("aria-label")).toContain("1 background session running");
    expect(item!.getAttribute("aria-label")).not.toContain("sessions");
  });

  it("says what it counts in the bar, not only on hover (#7473)", async () => {
    setSessions({ a: entry("a", "running"), b: entry("b", "attached") });

    act(() => renderStatusBar(root));
    await flushAsync();

    const item = query()!;
    expect(item.querySelector(".status-bar__count")?.textContent).toBe("2");
    // #7498: "in background" read wrong while the session was the front tab.
    expect(item.querySelector(".status-bar__label")?.textContent).toBe("background sessions");
    expect(item.getAttribute("aria-label")).toBe(
      "2 background sessions running — click to open Connections"
    );
  });

  it("opens the Connections sidebar when clicked", async () => {
    useAppStore.setState({ sidebarView: "services" });
    setSessions({ a: entry("a", "running") });

    act(() => renderStatusBar(root));
    await flushAsync();

    act(() => {
      query()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(useAppStore.getState().sidebarView).toBe("connections");
  });

  // #9606: the click toggled the view, so Connections already showing collapsed.
  it("leaves the Connections sidebar open when it already shows", async () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    setSessions({ a: entry("a", "running") });

    act(() => renderStatusBar(root));
    await flushAsync();

    act(() => {
      query()!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(useAppStore.getState().sidebarView).toBe("connections");
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });

  // #7498: the chip said "1 in background" while that session was the
  // foreground tab. It names what it counts, background sessions (copy-style:
  // "Background session"), and its tooltip lists them by name.
  it('reads "1 background session" and lists the sessions in its tooltip', async () => {
    setSessions({ a: entry("conn-a", "attached") });
    seedConnectionsRegion({
      connections: [
        {
          id: "conn-a",
          name: "Persisting Shell",
          config: { type: "local", config: {} },
          folderId: null,
        } as SavedConnection,
      ],
    });

    act(() => renderStatusBar(root));
    await flushAsync();

    const item = query() as HTMLButtonElement;
    expect(item.textContent).toContain("1");
    expect(item.textContent).toContain("background session");
    expect(item.textContent).not.toContain("in background");
    expect(item.textContent).not.toContain("sessions");

    await act(async () => {
      item.dispatchEvent(new FocusEvent("focus"));
      item.focus();
    });
    await flushAsync();
    const tooltip = document.querySelector('[data-testid="persistent-sessions-names"]');
    expect(tooltip?.textContent).toContain("Persisting Shell");
  });
  // #7558: the chip counts only the sessions with no tab in view.
  describe("only sessions with no tab in view (#7558)", () => {
    function openTab(persistentConnectionId?: string, sessionId: string | null = null): string {
      return useAppStore.getState().addTab(
        persistentConnectionId ?? "plain",
        "local",
        { type: "local", config: {} },
        {
          contentType: "terminal",
          sessionId,
          ...(persistentConnectionId ? { persistentConnectionId } : {}),
        }
      );
    }

    it("is hidden while the session's tab is the front tab", async () => {
      setSessions({ a: entry("a", "attached") });
      openTab("a");

      act(() => renderStatusBar(root));
      await flushAsync();

      expect(query()).toBeNull();
    });

    it("counts the session once its tab is behind another tab, and drops it when shown again", async () => {
      setSessions({ a: entry("a", "attached"), b: entry("b", "running") });
      const persistentTab = openTab("a");
      openTab();

      act(() => renderStatusBar(root));
      await flushAsync();
      // "a" sits behind the plain tab; "b" has no tab at all.
      expect(query()?.querySelector(".status-bar__count")?.textContent).toBe("2");

      const panelId = findLeafByTab(
        getComposedLayout(useAppStore.getState()).rootPanel,
        persistentTab
      )!.id;
      act(() => useAppStore.getState().setActiveTab(persistentTab, panelId));
      await flushAsync();
      expect(query()?.querySelector(".status-bar__count")?.textContent).toBe("1");
    });

    it("leaves out a session another window shows", async () => {
      setSessions({
        a: { ...entry("a", "attached"), sessionId: "sess-a" },
        b: { ...entry("b", "running"), sessionId: "sess-b" },
      });
      useAppStore.setState({ sessionOwners: { "sess-a": "win-1" } });

      act(() => renderStatusBar(root));
      await flushAsync();

      expect(query()?.querySelector(".status-bar__count")?.textContent).toBe("1");
    });
  });
});
