/**
 * A connect started away from the agent's row says why in the row's words and
 * offers Show agent, which goes to the row and its next steps (#6591).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";

const toastMock = vi.hoisted(() => ({ error: vi.fn(), failure: vi.fn(), success: vi.fn() }));
vi.mock("@/components/ui", () => ({ toast: toastMock }));

const connectMock = vi.hoisted(() => vi.fn());
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: connectMock }));

const AGENT = { id: "agent-1", name: "Edge gateway", config: { host: "edge.example" } };
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [AGENT] }),
}));

import { revealAgentRow, useConnectAgent } from "./useConnectAgent";

let container: HTMLDivElement;
let root: Root;
let connect: (agentId: string) => Promise<void>;

function Probe() {
  connect = useConnectAgent();
  return null;
}

describe("useConnectAgent (#6591)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(React.createElement(Probe)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("toasts the row's words with Show agent", async () => {
    connectMock.mockRejectedValueOnce("[thub-code:timeout] timed out");
    await act(async () => connect("agent-1"));
    expect(toastMock.failure).toHaveBeenCalledWith({
      title: "Couldn't connect to Edge gateway",
      reason: "Timed out connecting to edge.example.",
      action: { label: "Show agent", onClick: expect.any(Function) },
    });
  });

  it("keeps an unknown code's own message (an older agent)", async () => {
    connectMock.mockRejectedValueOnce("[thub-code:future_kind] odd failure");
    await act(async () => connect("agent-1"));
    expect(toastMock.failure.mock.calls[0][0].reason).toBe("odd failure");
  });
});

describe("revealAgentRow (#6591)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("opens the Connections sidebar and focuses the agent's header", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    const setSidebarView = vi.fn();
    useAppStore.setState({ sidebarView: "services", sidebarCollapsed: false, setSidebarView });
    const header = document.createElement("div");
    header.tabIndex = 0;
    header.setAttribute("data-testid", "agent-header-agent-1");
    header.scrollIntoView = vi.fn();
    document.body.appendChild(header);

    revealAgentRow("agent-1");

    expect(setSidebarView).toHaveBeenCalledWith("connections");
    expect(header.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(header);
  });

  it("leaves an open Connections sidebar open", () => {
    const setSidebarView = vi.fn();
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false, setSidebarView });
    revealAgentRow("agent-1");
    expect(setSidebarView).not.toHaveBeenCalled();
  });
});
