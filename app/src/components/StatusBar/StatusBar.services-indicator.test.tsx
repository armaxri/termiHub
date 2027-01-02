/**
 * The status-bar running-services indicator (#4498, #5858).
 *
 * Services graduated from the experimental switch (#5858), so the indicator is
 * a button that opens the Services sidebar whether experimental features are
 * on or off.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { statusBarCountForms } from "@/test/statusBarCount";
import { flushAsync } from "@/test/flushAsync";
import { seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import type { EmbeddedServerConfig } from "@/types/embeddedServer";
import type { TunnelConfig } from "@/types/tunnel";
import { subscribeServiceReveal } from "@/components/ServicesSidebar/showService";
import { StatusBar } from "./StatusBar";

setupSettingsRegion();

function renderStatusBar(root: Root) {
  root.render(React.createElement(TooltipProvider, null, React.createElement(StatusBar)));
}

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

const server = (id: string): EmbeddedServerConfig => ({
  id,
  name: id,
  serverType: "http",
  rootDirectory: "/srv",
  bindHost: "127.0.0.1",
  port: 8080,
  autoStart: false,
  readOnly: true,
});

const tunnel = (id: string): TunnelConfig => ({
  id,
  name: id,
  sshConnectionId: "conn",
  tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
  autoStart: false,
  reconnectOnDisconnect: false,
});

describe("StatusBar — services indicator (#4498, #5858)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let setSidebarView: ReturnType<typeof vi.fn<(view: string) => void>>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    setSidebarView = vi.fn<(view: string) => void>();
    // A reveal an earlier click left waiting goes (#10148).
    subscribeServiceReveal(() => {})();
    useAppStore.setState({
      embeddedServers: [server("s1")],
      embeddedServerStates: { s1: { status: "running", stats: STATS } as never },
      setSidebarView,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  const indicator = () =>
    container.querySelector<HTMLElement>('[data-testid="services-indicator"]');

  it("opens the Services sidebar on click with experimental features off (#5858)", async () => {
    seedSettings({ experimentalFeaturesEnabled: false });
    act(() => renderStatusBar(root));
    await flushAsync();

    const item = indicator();
    expect(item).not.toBeNull();
    expect(item!.tagName).toBe("BUTTON");
    expect(item!.getAttribute("aria-label")).toBe("1 file server running — click to open Services");
    // With no mark, the short form keeps the leading number (#9915).
    expect(statusBarCountForms(item!)).toEqual({ full: "1 file server running", short: "1" });
    expect(item!.querySelector(".status-bar__count--short")).toBeNull();
    act(() => item!.click());
    expect(setSidebarView).toHaveBeenCalledWith("services");
  });

  it("opens the Services sidebar on click when experimental is on", async () => {
    seedSettings({ experimentalFeaturesEnabled: true });
    act(() => renderStatusBar(root));
    await flushAsync();

    const item = indicator();
    expect(item).not.toBeNull();
    expect(item!.tagName).toBe("BUTTON");
    expect(item!.getAttribute("aria-label")).toBe("1 file server running — click to open Services");
    act(() => item!.click());
    expect(setSidebarView).toHaveBeenCalledWith("services");
  });

  it("says a tunnel reconnects, also when nothing else runs (#6117)", async () => {
    seedSettings({ experimentalFeaturesEnabled: false });
    useAppStore.setState({
      embeddedServers: [],
      embeddedServerStates: {},
      tunnels: [{ ...tunnel("Shop database"), reconnectOnDisconnect: true }],
      tunnelStates: {
        "Shop database": { status: "reconnecting", stats: STATS } as never,
      },
    });
    act(() => renderStatusBar(root));
    await flushAsync();
    const item = indicator();
    expect(item?.textContent).toBe("1 service reconnecting");
    expect(item?.getAttribute("aria-label")).toMatch(
      /^Shop database.* — click to show “Shop database”$/
    );
    // Down for now: the amber dot, as its row carries (#7091).
    const dot = container.querySelector('[data-testid="services-indicator-dot"]');
    expect(dot?.classList.contains("attention-mark--notice")).toBe(true);
  });

  it("counts tunnels, too (#6063)", async () => {
    seedSettings({ experimentalFeaturesEnabled: false });
    const at = (status: string) => ({ status, stats: STATS });
    const tunnelStates = {
      a: at("connected"),
      b: at("connected"),
      c: at("notReachable"),
      // Of a tunnel that is not there.
      gone: at("connected"),
    } as never;
    const tunnels = ["a", "b", "c"].map(tunnel);
    useAppStore.setState({ tunnels, tunnelStates });
    act(() => renderStatusBar(root));
    await flushAsync();
    // What is not reachable needs a look (#6028, slice 6), by the row's word (#6217).
    // Shrunk, it shows the 1 offline its amber mark is about, not the 3 running (#9915).
    expect(statusBarCountForms(indicator()!)).toEqual({
      full: "3 services running · 1 offline",
      short: "1",
    });
    expect(indicator()!.getAttribute("aria-label")).toBe(
      "2 tunnels and 1 file server running, 1 offline — click to show “c”"
    );

    act(() => useAppStore.setState({ embeddedServerStates: {} }));
    expect(statusBarCountForms(indicator()!).full).toBe("2 tunnels running · 1 offline");
    act(() => indicator()!.click());
    expect(setSidebarView).toHaveBeenCalledWith("services");

    act(() => useAppStore.setState({ tunnelStates: {} }));
    expect(indicator()).toBeNull();
  });

  it("says errors, also when nothing runs (#6076)", async () => {
    const at = (status: string) => ({ status, stats: STATS });
    const states = { a: at("connected"), b: at("error"), c: at("error") } as never;
    useAppStore.setState({ tunnels: ["a", "b", "c"].map(tunnel), tunnelStates: states });
    act(() => renderStatusBar(root));
    await flushAsync();
    expect(statusBarCountForms(indicator()!)).toEqual({
      full: "2 services running · 2 errors",
      short: "2",
    });
    expect(indicator()!.getAttribute("aria-label")).toBe(
      "1 tunnel and 1 file server running, 2 errors — click to show “b”"
    );
    act(() =>
      useAppStore.setState({ embeddedServerStates: {}, tunnelStates: { b: at("error") } as never })
    );
    // Every count names what it counts (#8756).
    expect(statusBarCountForms(indicator()!)).toEqual({ full: "1 service error", short: "1" });
    expect(indicator()!.getAttribute("aria-label")).toBe("1 service error — click to show “b”");
  });

  it("counts one that runs but fails as failing, not as running (#8499)", async () => {
    const at = (status: string, refused = 0) => ({ status, stats: { ...STATS, refused } });
    const states = { a: at("connected", 3), b: at("error") } as never;
    useAppStore.setState({
      tunnels: ["a", "b"].map(tunnel),
      tunnelStates: states,
      embeddedServerStates: {},
    });
    act(() => renderStatusBar(root));
    await flushAsync();
    expect(indicator()!.textContent).toBe("1 service error · 1 failing");
    expect(indicator()!.getAttribute("aria-label")).toBe(
      "1 service error, 1 failing — click to show “b”"
    );
  });

  it("says errors and what else needs a look together (#6028, slice 6)", async () => {
    const at = (status: string) => ({ status, stats: STATS });
    const states = { a: at("error"), b: at("notReachable") } as never;
    useAppStore.setState({
      tunnels: ["a", "b"].map(tunnel),
      tunnelStates: states,
      embeddedServerStates: {},
    });
    act(() => renderStatusBar(root));
    await flushAsync();
    // Each by the word its rows and the list's counts use (#6217).
    expect(indicator()!.textContent).toBe("1 service error · 1 offline");
    // Red for the error: shrunk, it shows the 1 error (#9915).
    expect(statusBarCountForms(indicator()!).short).toBe("1");
  });

  it("marks what needs a look with the shared attention dot (#6901)", async () => {
    const at = (status: string) => ({ status, stats: STATS });
    const dot = () => container.querySelector('[data-testid="services-indicator-dot"]');
    useAppStore.setState({
      tunnels: ["a", "b"].map(tunnel),
      tunnelStates: { a: at("connected"), b: at("connected") } as never,
      embeddedServerStates: {},
    });
    act(() => renderStatusBar(root));
    await flushAsync();
    // All running: no dot, the chip rests.
    expect(dot()).toBeNull();

    // Offline: amber.
    act(() =>
      useAppStore.setState({
        tunnelStates: { a: at("connected"), b: at("notReachable") } as never,
      })
    );
    expect(dot()!.classList.contains("attention-mark--notice")).toBe(true);

    // An error outranks it: red, and the name says the count.
    act(() =>
      useAppStore.setState({ tunnelStates: { a: at("error"), b: at("notReachable") } as never })
    );
    expect(dot()!.classList.contains("attention-mark--error")).toBe(true);
    expect(indicator()!.getAttribute("aria-label")).toBe(
      "1 service error, 1 offline — click to show “a”"
    );
  });

  it("does not count what ran on a removed agent (#6076)", async () => {
    const host = { kind: "agent", agentId: "removed" } as never;
    seedAgentsRegion({ remoteAgents: [] });
    useAppStore.setState({ embeddedServers: [{ ...server("s1"), host }] });
    act(() => renderStatusBar(root));
    await flushAsync();
    // Not counted as running; it may run there.
    expect(indicator()?.textContent).toBe("1 service offline");
  });
  describe("a click shows the first service that needs a look (#10148)", () => {
    const at = (status: string) => ({ status, stats: STATS });
    /** The service a reveal asked for, taking up the request left waiting. */
    const revealed = () => {
      const asked: string[] = [];
      subscribeServiceReveal((id) => asked.push(id))();
      return asked;
    };

    it("shows the first service in error, in the order the list's counts use", async () => {
      useAppStore.setState({
        tunnels: ["a", "b", "c"].map(tunnel),
        // Offline comes after an error in the counts, whatever the list order.
        tunnelStates: { a: at("notReachable"), b: at("connected"), c: at("error") } as never,
        embeddedServerStates: {},
      });
      act(() => renderStatusBar(root));
      await flushAsync();
      expect(indicator()!.getAttribute("aria-label")).toMatch(/ — click to show “c”$/);
      act(() => indicator()!.click());
      expect(setSidebarView).toHaveBeenCalledWith("services");
      expect(revealed()).toEqual(["c"]);
    });

    it("shows a reconnecting tunnel when nothing else needs a look", async () => {
      useAppStore.setState({
        tunnels: [{ ...tunnel("t"), reconnectOnDisconnect: true }],
        tunnelStates: { t: at("reconnecting") } as never,
        embeddedServerStates: {},
      });
      act(() => renderStatusBar(root));
      await flushAsync();
      act(() => indicator()!.click());
      expect(revealed()).toEqual(["t"]);
    });

    it("only opens Services when nothing needs a look", async () => {
      act(() => renderStatusBar(root));
      await flushAsync();
      act(() => indicator()!.click());
      expect(setSidebarView).toHaveBeenCalledWith("services");
      expect(revealed()).toEqual([]);
    });
  });
});
