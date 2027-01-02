/**
 * Bulk Start on a multi-selection of monitors (#10225) leaves out a monitor its
 * offline agent refused, as that row's own Start is held back (#10222), and its
 * words name the agent those wait for: "Start 1 (1 waits for Edge gateway to
 * connect)".
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteAgentDefinition } from "@/types/connection";
import type { HttpMonitorState } from "@/types/network";
import type { ListSelection } from "@/hooks/useListSelection";
import type { MonitorFolders, MonitorListRow } from "./monitorFolders";
import { MONITOR_GROUP } from "./monitorFolders";
import { useMonitorBulk } from "./useMonitorBulk";

function monitor(
  id: string,
  agentId: string | undefined,
  status: HttpMonitorState["status"],
  running = false
): HttpMonitorState {
  return {
    config: {
      id,
      url: `https://${id}.example/health`,
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 5_000,
      host: agentId ? { kind: "agent", agentId } : undefined,
    },
    running,
    paused: false,
    status,
  };
}

const roots: Root[] = [];

/** Mount a component that calls `hook`; its last result. */
function renderHook<T>(hook: () => T): { result: { current: T } } {
  const result = { current: undefined as T };
  function Probe() {
    result.current = hook();
    return null;
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  act(() => root.render(createElement(Probe)));
  return { result };
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
});

const agent = (id: string, name: string, connectionState: "connected" | "disconnected") =>
  ({ id, name, connectionState }) as RemoteAgentDefinition;

function setup(monitors: HttpMonitorState[], agents: RemoteAgentDefinition[]) {
  const ids = monitors.map((m) => m.config.id);
  const selection = {
    selection: { clearSelection: vi.fn() },
    targetsFor: () => ids,
    bulkCountOf: () => ids.length,
  } as unknown as ListSelection<MonitorListRow>;
  const folderTree = {
    targets: { [MONITOR_GROUP]: [] },
    actions: { [MONITOR_GROUP]: { moveItemsToFolder: vi.fn() } },
  } as unknown as MonitorFolders;
  const runs = { resume: vi.fn(), pause: vi.fn(), stop: vi.fn() };
  const { result } = renderHook(() =>
    useMonitorBulk({
      selection,
      monitors,
      agents,
      runs,
      folderTree,
      removeMany: vi.fn(),
      removeOne: vi.fn(),
    })
  );
  const startItem = () => result.current.bulkOf(ids[0])?.runItems?.find((i) => i.id === "start");
  return { result, runs, startItem };
}

describe("bulk Start with monitors whose agent is offline (#10225)", () => {
  const edgeOffline = agent("edge", "Edge gateway", "disconnected");
  const coreUp = agent("core", "Core", "connected");

  it("starts only the startable ones and names the agent the rest wait for", () => {
    const { runs, startItem } = setup(
      [
        monitor("here", undefined, "stopped"),
        monitor("core", "core", "error"),
        monitor("refused", "edge", "error"),
      ],
      [edgeOffline, coreUp]
    );
    const item = startItem();
    expect(item?.label).toBe("Start 2 (1 waits for Edge gateway to connect)");
    expect(item?.disabledReason).toBeNull();
    item?.onSelect();
    expect(runs.resume.mock.calls.map(([id]) => id)).toEqual(["here", "core"]);
  });

  it("is off, saying why, when every one waits for its agent", () => {
    const { runs, startItem } = setup(
      [monitor("a", "edge", "error"), monitor("b", "edge", "error")],
      [edgeOffline]
    );
    const item = startItem();
    expect(item?.label).toBe("Start");
    expect(item?.disabledReason).toBe("All of them wait for Edge gateway to connect");
    item?.onSelect();
    expect(runs.resume).not.toHaveBeenCalled();
  });

  it("speaks of their agents when they wait for more than one", () => {
    const { startItem } = setup(
      [
        monitor("here", undefined, "stopped"),
        monitor("a", "edge", "error"),
        monitor("b", "lab", "error"),
      ],
      [edgeOffline, agent("lab", "Lab", "disconnected")]
    );
    expect(startItem()?.label).toBe("Start 1 (2 wait for their agents to connect)");
  });

  it("Space on the selection starts only those the agent would not refuse", () => {
    const { result, runs } = setup(
      [monitor("here", undefined, "stopped"), monitor("refused", "edge", "error")],
      [edgeOffline]
    );
    expect(result.current.runSelection("here")).toBe(true);
    expect(runs.resume.mock.calls.map(([id]) => id)).toEqual(["here"]);
  });
});
