/**
 * The "Session ended" strip's auto-reconnect-off note is actionable (#7545):
 * for a saved connection it links to the connection editor, focused on the
 * Auto-reconnect switch, instead of only saying where the setting lives.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { TerminalDisconnectOverlay } from "./TerminalDisconnectOverlay";
import { withTooltip } from "@/test/tooltip";
import {
  disconnected,
  flushSessionRegion,
  installSessionLifecycleHarness,
  withExit,
} from "@/test/sessionLifecycleRegionTestHarness";
import type { ProjectedSessionLifecycle } from "@/store/sessionBridge";
import type { TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { useAppStore } from "@/store/appStore";

const TAB = "tab-ar-link";
const NOTE = "[data-testid='terminal-disconnect-auto-reconnect-off']";
const LINK = "[data-testid='terminal-disconnect-turn-on-auto-reconnect']";

const SSH_NO_AUTO = {
  type: "ssh",
  config: { host: "web", username: "me", autoReconnect: false },
} as const;
const TELNET = { type: "telnet", config: { host: "router", port: 23 } } as const;

function seedTab(config: TerminalTab["config"], connectionId?: string) {
  const leafId = layoutState().rootPanel.id;
  const tab: TerminalTab = {
    id: TAB,
    sessionId: "sess-1",
    title: "dev",
    connectionType: config.type,
    contentType: "terminal",
    config,
    panelId: leafId,
    isActive: true,
    ...(connectionId ? { connectionId } : {}),
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [tab], activeTabId: tab.id },
    activePanelId: leafId,
  });
}

/** A dropped link (no exit code) whose server closed the connection. */
function dropped(): ProjectedSessionLifecycle {
  return {
    ...withExit(disconnected("unexpected"), { code: null, reason: "dropped" }),
    endCause: "remote_closed",
  };
}

describe("TerminalDisconnectOverlay — actionable auto-reconnect-off note (#7545)", () => {
  const harness = installSessionLifecycleHarness();
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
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

  async function renderWith(life: ProjectedSessionLifecycle): Promise<void> {
    harness.transport.setSession(TAB, life);
    act(() => {
      root.render(withTooltip(<TerminalDisconnectOverlay tabId={TAB} isActive />));
    });
    await flushSessionRegion();
  }

  it("a saved SSH connection's note links to its Auto-reconnect switch", async () => {
    seedTab(SSH_NO_AUTO, "conn-ssh");
    await renderWith(dropped());

    const note = container.querySelector(NOTE);
    expect(note?.textContent).toBe(
      "Auto-reconnect is off for this connection. Turn on auto-reconnect…"
    );
    const link = container.querySelector<HTMLButtonElement>(LINK);
    expect(link?.tagName).toBe("BUTTON");
    expect(link?.textContent).toBe("Turn on auto-reconnect…");

    act(() => link!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledTimes(1);
    const [connectionId, folderId, focusRequest] = openConnectionEditorTab.mock.calls[0];
    expect(connectionId).toBe("conn-ssh");
    expect(folderId).toBeUndefined();
    expect(focusRequest).toMatchObject({ field: "autoReconnect" });
    expect(typeof focusRequest.nonce).toBe("number");
  });

  it("a saved telnet connection keeps its why and gets the same link", async () => {
    seedTab(TELNET, "conn-telnet");
    await renderWith(dropped());

    expect(container.querySelector(NOTE)?.textContent).toBe(
      "Auto-reconnect is off for this connection: telnet connections start with it off. " +
        "Turn on auto-reconnect…"
    );
    act(() => container.querySelector<HTMLButtonElement>(LINK)!.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith(
      "conn-telnet",
      undefined,
      expect.objectContaining({ field: "autoReconnect" })
    );
  });

  it("the link does not take the strip's focus from its Reconnect action", async () => {
    seedTab(SSH_NO_AUTO, "conn-ssh");
    await renderWith(dropped());
    // The primary action keeps autofocus; the link is a secondary path.
    await act(async () => {
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(document.activeElement).not.toBe(container.querySelector(LINK));
  });

  it("without a saved connection there is no editor to open, so the note says where", async () => {
    seedTab(SSH_NO_AUTO);
    await renderWith(dropped());

    expect(container.querySelector(LINK)).toBeNull();
    expect(container.querySelector(NOTE)?.textContent).toBe(
      "Auto-reconnect is off for this connection. " +
        "Turn it on with “Auto-reconnect” in the connection's settings."
    );
  });
});
