/**
 * Tests for the shared remote-desktop status-bar segment (#1709).
 *
 * While a graphical `remote-desktop` tab is active, the status bar shows a
 * `<monitor> host:port · WxH · N-bit` segment: host:port and colour depth from
 * the connection config, and the live resolution from the framebuffer surfaced
 * to the store. It disappears for any other active tab.
 */
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { StatusBar } from "./StatusBar";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { flushAsync } from "@/test/flushAsync";

function setActiveTab(tab: Partial<TerminalTab> & { config: ConnectionConfig }) {
  const leafId = layoutState().rootPanel.id;
  const fullTab: TerminalTab = {
    id: "tab-1",
    sessionId: "s1",
    title: "target",
    connectionType: "remote-session",
    contentType: "remote-desktop",
    panelId: leafId,
    isActive: true,
    ...tab,
  };
  seedLayoutState({
    rootPanel: { type: "leaf", id: leafId, tabs: [fullTab], activeTabId: fullTab.id },
    activePanelId: leafId,
  });
  // A live session unless a test says otherwise (#7112).
  useAppStore.getState().setRemoteDesktopState(fullTab.id, "active");
}

describe("StatusBar — remote-desktop segment", () => {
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

  const query = () =>
    container.querySelector<HTMLElement>('[data-testid="status-bar-remote-desktop"]');

  it("shows host:port and colour depth for an active RDP tab", async () => {
    setActiveTab({
      config: { type: "rdp", config: { host: "kiosk", port: 5901, colorDepth: "32" } },
    });
    act(() => useAppStore.getState().setRemoteDesktopResolution("s1", 800, 600));

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("kiosk:5901");
    expect(item!.textContent).toContain("32-bit");
  });

  it("includes the live framebuffer resolution once it is surfaced to the store", async () => {
    setActiveTab({
      sessionId: "vnc-1",
      config: { type: "rdp", config: { host: "kiosk", port: 5901, colorDepth: "16" } },
    });
    act(() => useAppStore.getState().setRemoteDesktopResolution("vnc-1", 1920, 1080));

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("1920×1080");
    expect(item!.textContent).toContain("16-bit");
  });

  it("shows the negotiated 16-bit colour depth for VNC (#3464)", async () => {
    setActiveTab({
      config: { type: "vnc", config: { host: "kiosk", port: 5901, colorDepth: "16" } },
    });
    act(() => useAppStore.getState().setRemoteDesktopResolution("s1", 800, 600));

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("kiosk:5901");
    expect(item!.textContent).toContain("16-bit");
  });

  it("shows a stale VNC colour depth as the 32-bit it connects at", async () => {
    setActiveTab({
      config: { type: "vnc", config: { host: "kiosk", port: 5901, colorDepth: "24" } },
    });
    act(() => useAppStore.getState().setRemoteDesktopResolution("s1", 800, 600));

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item!.textContent).toContain("32-bit");
    expect(item!.textContent).not.toContain("24-bit");
  });

  it("omits the colour depth for a VNC config saved without one", async () => {
    setActiveTab({
      config: { type: "vnc", config: { host: "kiosk", port: 5901 } },
    });

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item!.textContent).toContain("kiosk:5901");
    expect(item!.textContent).not.toContain("-bit");
  });

  it("hides the resolution before the first frame arrives", async () => {
    setActiveTab({
      sessionId: "vnc-2",
      config: { type: "vnc", config: { host: "kiosk", port: 5901, colorDepth: "24" } },
    });

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    const item = query();
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("kiosk:5901");
    expect(item!.textContent).not.toContain("×");
    // Nothing claims a healthy session before a frame painted (#5626).
    expect(item!.textContent).not.toContain("-bit");
  });

  it("names the SSH gateway of a tunnelled session (#5626)", async () => {
    setActiveTab({
      config: {
        type: "vnc",
        config: {
          host: "127.0.0.1",
          port: 5901,
          useSshTunnel: true,
          sshHost: "bastion",
          sshUsername: "arne",
        },
      },
    });

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    expect(query()!.textContent).toContain("via SSH arne@bastion");
  });

  it("spaces the type glyph from its text like the other items (#5626)", async () => {
    setActiveTab({ config: { type: "vnc", config: { host: "kiosk", port: 5901 } } });

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    expect(query()!.classList.contains("status-bar__item--with-icon")).toBe(true);
  });

  it.each([
    ["rdp", "lucide-laptop"],
    ["vnc", "lucide-screen-share"],
  ])(
    "draws the %s type glyph, the one its tab draws, never the monitor (#8280)",
    async (type, glyph) => {
      setActiveTab({ config: { type, config: { host: "kiosk", port: 5901 } } });

      act(() => root.render(withTooltip(React.createElement(StatusBar))));
      await flushAsync();

      expect(query()!.querySelector(`svg.${glyph}`)).not.toBeNull();
      expect(query()!.querySelector("svg.lucide-monitor")).toBeNull();
    }
  );

  it.each([
    ["reconnecting", "Reconnecting"],
    ["serverClosed", "Session ended"],
    ["disconnected", "Session ended"],
    ["closed", "Session ended"],
    ["connectFailed", "Connection failed"],
    ["authenticating", "Connecting"],
  ] as const)(
    "shows the %s session's state, not its last resolution (#7112)",
    async (state, word) => {
      setActiveTab({
        config: { type: "rdp", config: { host: "desk.example", port: 3389, colorDepth: "32" } },
      });
      act(() => {
        useAppStore.getState().setRemoteDesktopResolution("s1", 1280, 720);
        useAppStore.getState().setRemoteDesktopState("tab-1", state);
      });

      act(() => root.render(withTooltip(React.createElement(StatusBar))));
      await flushAsync();

      const item = query()!;
      expect(item.textContent).toBe(`desk.example:3389 · ${word}`);
      // The shared session-chip suffix (#9387): the state leads the tooltip,
      // and the chip greys as every down session chip does.
      expect(tooltipOf(item)).toBe(`${word}\nRemote desktop: desk.example:3389`);
      expect(item.dataset.down).toBe("true");
      expect(item.classList).toContain("status-bar__item--down");
    }
  );

  it("brings the resolution back once the session is live again (#7112)", async () => {
    setActiveTab({ config: { type: "rdp", config: { host: "desk.example", port: 3389 } } });
    act(() => {
      useAppStore.getState().setRemoteDesktopResolution("s1", 1280, 720);
      useAppStore.getState().setRemoteDesktopState("tab-1", "reconnecting");
    });
    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();
    expect(query()!.textContent).not.toContain("1280×720");

    act(() => useAppStore.getState().setRemoteDesktopState("tab-1", "resizing"));
    expect(query()!.textContent).toBe("desk.example:3389 · 1280×720");
  });

  it("claims nothing before the tab's pane reports a state (#7112)", async () => {
    setActiveTab({ config: { type: "rdp", config: { host: "desk.example", port: 3389 } } });
    act(() => {
      useAppStore.setState({ remoteDesktopStates: {} });
      useAppStore.getState().setRemoteDesktopResolution("s1", 1280, 720);
    });
    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();
    expect(query()!.textContent).toBe("desk.example:3389");
  });

  it("renders nothing when the active tab is not a remote-desktop tab", async () => {
    setActiveTab({
      connectionType: "ssh",
      contentType: "terminal",
      config: { type: "ssh", config: { host: "app-server", username: "deploy" } },
    });

    act(() => root.render(withTooltip(React.createElement(StatusBar))));
    await flushAsync();

    expect(query()).toBeNull();
  });
});
