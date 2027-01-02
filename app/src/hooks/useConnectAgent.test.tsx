/**
 * A connect started away from the agent's row says why in the row's words,
 * offers Retry, and links Show agent, which goes to the row and its next steps
 * (#6591, #9226).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";

const toastMock = vi.hoisted(() => ({
  error: vi.fn(),
  failure: vi.fn(),
  success: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock("@/components/ui", () => ({ toast: toastMock }));

const connectMock = vi.hoisted(() => vi.fn());
vi.mock("@/utils/connectAgent", () => ({ connectAgentWithCredentials: connectMock }));

const AGENT = {
  id: "agent-1",
  name: "Edge gateway",
  config: { host: "edge.example", authMethod: "password" },
};
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [AGENT] }),
}));

import { revealAgentRow, useConnectAgent } from "./useConnectAgent";

let container: HTMLDivElement;
let root: Root;
let connect: (agentId: string) => Promise<boolean>;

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

  it("toasts the row's words with Retry and the link Show agent (#9226)", async () => {
    connectMock.mockRejectedValueOnce("[thub-code:timeout] timed out");
    await act(async () => connect("agent-1"));
    expect(toastMock.failure).toHaveBeenCalledWith({
      id: "agent-connect-failure-agent-1",
      title: "Couldn't connect to “Edge gateway”",
      reason: "Timed out connecting to edge.example.",
      retry: expect.any(Function),
      retryTestId: "agent-connect-retry-agent-1",
      link: {
        label: "Show agent",
        onClick: expect.any(Function),
        testId: "agent-connect-show-agent-1",
      },
    });
    // Navigation is the link, never the action slot.
    expect(toastMock.failure.mock.calls[0][0].action).toBeUndefined();
  });

  it("Retry connects again; a second failure replaces the toast, a success takes it down", async () => {
    connectMock.mockRejectedValueOnce("[thub-code:timeout] timed out");
    await act(async () => connect("agent-1"));
    connectMock.mockRejectedValueOnce("[thub-code:timeout] timed out");
    await act(async () => toastMock.failure.mock.calls[0][0].retry());
    expect(connectMock).toHaveBeenCalledTimes(2);
    expect(toastMock.failure).toHaveBeenCalledTimes(2);
    expect(toastMock.failure.mock.calls[1][0].id).toBe("agent-connect-failure-agent-1");
    connectMock.mockResolvedValueOnce(true);
    await act(async () => toastMock.failure.mock.calls[1][0].retry());
    expect(connectMock).toHaveBeenCalledTimes(3);
    expect(toastMock.failure).toHaveBeenCalledTimes(2);
    expect(toastMock.dismiss).toHaveBeenCalledWith("agent-connect-failure-agent-1");
  });

  it("says whether the agent connected (#7249)", async () => {
    connectMock.mockResolvedValueOnce(true);
    await expect(connect("agent-1")).resolves.toBe(true);
    connectMock.mockResolvedValueOnce(false);
    await expect(connect("agent-1")).resolves.toBe(false);
    connectMock.mockRejectedValueOnce("[thub-code:timeout] timed out");
    let result: boolean | undefined;
    await act(async () => {
      result = await connect("agent-1");
    });
    expect(result).toBe(false);
    await expect(connect("unknown-agent")).resolves.toBe(false);
  });

  // #10133: a rejected password is typed again, as the row's first step says.
  it("a rejected password offers Sign in again…, which asks for it again", async () => {
    connectMock.mockRejectedValueOnce("[thub-code:auth_failed] permission denied");
    await act(async () => connect("agent-1"));
    const options = toastMock.failure.mock.calls[0][0];
    expect(options.retry).toBeUndefined();
    expect(options.action).toMatchObject({
      label: "Sign in again…",
      testId: "agent-connect-sign-in-again-agent-1",
    });
    expect(options.link).toMatchObject({ label: "Show agent" });
    connectMock.mockResolvedValueOnce(true);
    await act(async () => options.action.onClick());
    expect(connectMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "agent-1" }),
      expect.objectContaining({ reenter: true })
    );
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

  // #10133: Show agent from a toast raised while the sidebar was hidden.
  it("shows a hidden sidebar again", () => {
    const layoutConfig = useAppStore.getState().layoutConfig;
    useAppStore.setState({
      layoutConfig: { ...layoutConfig, sidebarVisible: false },
      sidebarView: "connections",
      sidebarCollapsed: false,
    });
    revealAgentRow("agent-1");
    expect(useAppStore.getState().layoutConfig.sidebarVisible).toBe(true);
    useAppStore.setState({ layoutConfig });
  });

  it("leaves an open Connections sidebar open", () => {
    const setSidebarView = vi.fn();
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false, setSidebarView });
    revealAgentRow("agent-1");
    expect(setSidebarView).not.toHaveBeenCalled();
  });
});
