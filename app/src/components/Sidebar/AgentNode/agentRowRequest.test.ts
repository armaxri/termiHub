import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const showRemoteAgent = vi.fn();
vi.mock("../showRemoteAgent", () => ({
  showRemoteAgent: (...args: unknown[]) => showRemoteAgent(...args),
}));

import {
  AGENT_ROW_REQUEST_TTL_MS,
  requestAgentRowAction,
  useAgentRowRequest,
  useAgentRowRequests,
} from "./agentRowRequest";

const roots: Root[] = [];

/** Mount a component that calls `hook`, as a row would. */
function renderHook(hook: () => void): void {
  function Probe() {
    hook();
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  act(() => root.render(createElement(Probe)));
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
});

beforeEach(() => {
  showRemoteAgent.mockClear();
  useAgentRowRequests.setState({ pending: null });
});

describe("agent row requests (#8516)", () => {
  it("shows the agent's row and runs the request there, once", () => {
    const run = vi.fn();
    const other = vi.fn();
    renderHook(() => useAgentRowRequest("pi", run));
    renderHook(() => useAgentRowRequest("edge", other));
    act(() => requestAgentRowAction("pi", "connect"));
    expect(showRemoteAgent).toHaveBeenCalledWith("pi");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("connect");
    expect(other).not.toHaveBeenCalled();
    expect(useAgentRowRequests.getState().pending).toBeNull();
  });

  it("runs a request made before the row shows once it mounts", () => {
    act(() => requestAgentRowAction("pi", "disconnect"));
    const run = vi.fn();
    renderHook(() => useAgentRowRequest("pi", run));
    expect(run).toHaveBeenCalledWith("disconnect");
  });

  it("drops a request its row did not take in time", () => {
    useAgentRowRequests.setState({
      pending: { agentId: "pi", kind: "connect", at: Date.now() - AGENT_ROW_REQUEST_TTL_MS - 1 },
    });
    const run = vi.fn();
    renderHook(() => useAgentRowRequest("pi", run));
    expect(run).not.toHaveBeenCalled();
    expect(useAgentRowRequests.getState().pending).toBeNull();
  });
});
