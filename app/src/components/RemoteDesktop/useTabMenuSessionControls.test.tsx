/**
 * A remote desktop pane gives the tab menus its session actions (#9542):
 * Disconnect runs what the pane offers in the session's state, Reconnect the
 * overlay's Reconnect, and neither drives a session another window took over.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { GraphicalSessionState } from "@/types/remoteDesktop";
import { paneSessionControls } from "@/services/paneSessionControls";
import { useTabMenuSessionControls } from "./useTabMenuSessionControls";

const session = {
  state: "active" as GraphicalSessionState,
  disconnect: vi.fn(),
  cancelConnect: vi.fn(),
  cancelReconnect: vi.fn(),
  reconnect: vi.fn(),
};

function Probe({ state, evicted }: { state: GraphicalSessionState; evicted: boolean }) {
  useTabMenuSessionControls("rd", { ...session, state }, evicted);
  return null;
}

let root: Root | null = null;
function mount(state: GraphicalSessionState, evicted = false) {
  root ??= createRoot(document.createElement("div"));
  act(() => root!.render(<Probe state={state} evicted={evicted} />));
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  vi.clearAllMocks();
});

describe("useTabMenuSessionControls (#9542)", () => {
  it.each([
    ["active", "disconnect"],
    ["resizing", "disconnect"],
    ["connecting", "cancelConnect"],
    ["authenticating", "cancelConnect"],
    ["reconnecting", "cancelReconnect"],
  ] as const)("Disconnect while %s runs %s", (state, action) => {
    mount(state);
    paneSessionControls("rd")!.disconnect();
    expect(session[action]).toHaveBeenCalledOnce();
  });

  it("Reconnect runs the overlay's Reconnect", () => {
    mount("closed");
    paneSessionControls("rd")!.reconnect();
    expect(session.reconnect).toHaveBeenCalledOnce();
  });

  it("reads the latest state", () => {
    mount("connecting");
    mount("active");
    paneSessionControls("rd")!.disconnect();
    expect(session.disconnect).toHaveBeenCalledOnce();
    expect(session.cancelConnect).not.toHaveBeenCalled();
  });

  it("does nothing while another window controls the session", () => {
    mount("active", true);
    paneSessionControls("rd")!.disconnect();
    paneSessionControls("rd")!.reconnect();
    expect(session.disconnect).not.toHaveBeenCalled();
    expect(session.reconnect).not.toHaveBeenCalled();
  });

  it("unregisters on unmount", () => {
    mount("active");
    act(() => root!.unmount());
    root = null;
    expect(paneSessionControls("rd")).toBeUndefined();
  });
});
