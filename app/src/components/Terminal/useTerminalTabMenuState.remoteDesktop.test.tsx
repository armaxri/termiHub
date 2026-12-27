/**
 * The tab menus' Disconnect and Reconnect reach a remote desktop's pane
 * (#9542): they run what its toolbar's Disconnect and overlay's Reconnect run,
 * and a terminal keeps its store actions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { registerPaneSessionControls } from "@/services/paneSessionControls";
import { disconnectTab, runSessionMenuAction } from "./useTerminalTabMenuState";
import { sessionMenuActionFor } from "./terminalTabMenuItems";

let unregister: (() => void) | null = null;
const disconnect = vi.fn();
const reconnect = vi.fn();

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState());
  unregister = registerPaneSessionControls("rd", { disconnect, reconnect });
});

afterEach(() => {
  unregister?.();
  vi.clearAllMocks();
});

describe("remote-desktop session actions from the tab menus (#9542)", () => {
  it("Disconnect runs the pane's disconnect, not the terminal's", () => {
    const disconnectTerminal = vi.fn();
    useAppStore.setState({ disconnectTerminal });
    disconnectTab("rd");
    expect(disconnect).toHaveBeenCalledOnce();
    expect(disconnectTerminal).not.toHaveBeenCalled();
  });

  it("Reconnect runs the pane's reconnect", () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal });
    runSessionMenuAction("rd", "reconnect");
    expect(reconnect).toHaveBeenCalledOnce();
    expect(reconnectTerminal).not.toHaveBeenCalled();
  });

  it("a terminal keeps its store actions", () => {
    const disconnectTerminal = vi.fn();
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ disconnectTerminal, reconnectTerminal });
    disconnectTab("term");
    runSessionMenuAction("term", "reconnect");
    expect(disconnectTerminal).toHaveBeenCalledWith("term");
    expect(reconnectTerminal).toHaveBeenCalledWith("term");
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("an unmounted pane's controls are gone", () => {
    unregister?.();
    unregister = null;
    const disconnectTerminal = vi.fn();
    useAppStore.setState({ disconnectTerminal });
    disconnectTab("rd");
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("offers Reconnect once it ended or failed, nothing while live", () => {
    const tab = { contentType: "remote-desktop" as const, config: { type: "rdp", config: {} } };
    expect(sessionMenuActionFor(tab, "disconnected")).toBe("reconnect");
    expect(sessionMenuActionFor(tab, "failed")).toBe("reconnect");
    expect(sessionMenuActionFor(tab, "connected")).toBeNull();
    expect(sessionMenuActionFor(tab, "connecting")).toBeNull();
  });
});

describe("file-browser session actions from the tab menus (#9550)", () => {
  it("offers Reconnect once it ended or failed, nothing while live", () => {
    const tab = { contentType: "file-browser" as const, config: { type: "ftp", config: {} } };
    expect(sessionMenuActionFor(tab, "disconnected")).toBe("reconnect");
    expect(sessionMenuActionFor(tab, "failed")).toBe("reconnect");
    expect(sessionMenuActionFor(tab, "connected")).toBeNull();
    expect(sessionMenuActionFor(tab, "connecting")).toBeNull();
  });
});
