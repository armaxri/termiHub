/**
 * "Connect and start" on a service whose agent was not connected in time
 * connects the agent and then starts the service, as Unlock does (#9819).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const connectAgent = vi.fn<(agentId: string) => Promise<boolean>>();
vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => connectAgent }));
vi.mock("@/hooks/useConnectSavedConnection", () => ({
  useConnectSavedConnection: () => ({ connect: vi.fn() }),
}));
vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ folders: [], connections: [] }),
}));
vi.mock("@/services/embeddedServerApi", () => ({
  startEmbeddedServer: vi.fn(() => Promise.resolve()),
  checkEmbeddedServers: vi.fn(() => Promise.resolve()),
  keepEmbeddedServerRunning: vi.fn(() => Promise.resolve()),
}));

import { startEmbeddedServer } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import { useServiceStepRunner, type ServiceStepRunner } from "./useServiceNextStep";
import type { ServiceNextStep } from "@/utils/serviceModel";

const connectAndStart: ServiceNextStep = {
  id: "connectAgent",
  label: "Connect and start",
  fix: true,
  thenStart: true,
};
const connectOnly: ServiceNextStep = { id: "connectAgent", label: "Connect agent", fix: true };
const targets = { edit: vi.fn(), listenOn: vi.fn() };
const where = { agentId: "edge" };

let run: ServiceStepRunner | undefined;
function Runner() {
  run = useServiceStepRunner();
  return null;
}

describe("the Connect and start next step (#9819)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const startTunnel = vi.fn(() => Promise.resolve());

  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ startTunnel });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(createElement(Runner)));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("connects the agent, then starts the tunnel once connected", async () => {
    let connected: (ok: boolean) => void = () => {};
    connectAgent.mockReturnValue(new Promise((resolve) => (connected = resolve)));
    let done: void | Promise<void> = undefined;
    await act(async () => {
      done = run?.({ id: "t1", kind: "tunnel", name: "db", where }, connectAndStart, targets);
    });

    expect(connectAgent).toHaveBeenCalledWith("edge");
    expect(startTunnel).not.toHaveBeenCalled();

    await act(async () => {
      connected(true);
      await done;
    });

    expect(startTunnel).toHaveBeenCalledWith("t1");
  });

  it("starts a file server the same way", async () => {
    connectAgent.mockResolvedValue(true);
    await act(async () => {
      await run?.({ id: "s1", kind: "fileServer", name: "share", where }, connectAndStart, targets);
    });

    expect(startEmbeddedServer).toHaveBeenCalledWith("s1");
  });

  it("starts nothing when the agent did not connect", async () => {
    connectAgent.mockResolvedValue(false);
    await act(async () => {
      await run?.({ id: "t1", kind: "tunnel", name: "db", where }, connectAndStart, targets);
    });

    expect(connectAgent).toHaveBeenCalledWith("edge");
    expect(startTunnel).not.toHaveBeenCalled();
  });

  it("a plain Connect agent only connects: what waits starts by itself", async () => {
    connectAgent.mockResolvedValue(true);
    await act(async () => {
      await run?.({ id: "t1", kind: "tunnel", name: "db", where }, connectOnly, targets);
    });

    expect(connectAgent).toHaveBeenCalledWith("edge");
    expect(startTunnel).not.toHaveBeenCalled();
  });
});
