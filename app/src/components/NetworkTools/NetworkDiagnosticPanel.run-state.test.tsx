/**
 * A tool panel reports its run to its tab (#7088): an endless ping reads
 * "Pinging … until stopped" with Stop, its tab shows it running, and a run that
 * ends unseen keeps its mark until the tab's slot is shown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { NetworkDiagnosticMeta } from "@/types/terminal";
import { NetworkDiagnosticPanel } from "./NetworkDiagnosticPanel";
import { useNetworkToolRunStates } from "./networkToolRunState";
import { NetworkToolSlot } from "@/components/SplitView/NetworkToolSlot";

const handlers = vi.hoisted(() => ({
  result: null as null | ((payload: unknown) => void),
  complete: null as null | ((payload: unknown) => void),
  error: null as null | ((payload: unknown) => void),
}));

vi.mock("@/services/networkApi", () => {
  const unlisten = () => {};
  return {
    networkPingStart: vi.fn(() => Promise.resolve("task-1")),
    networkPingStop: vi.fn(() => Promise.resolve()),
    onPingResult: vi.fn((cb: (payload: unknown) => void) => {
      handlers.result = cb;
      return Promise.resolve(unlisten);
    }),
    onPingComplete: vi.fn((cb: (payload: unknown) => void) => {
      handlers.complete = cb;
      return Promise.resolve(unlisten);
    }),
    onPingError: vi.fn((cb: (payload: unknown) => void) => {
      handlers.error = cb;
      return Promise.resolve(unlisten);
    }),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));
vi.mock("./NetworkToolRunLocation", () => ({ NetworkToolRunLocation: () => <div /> }));
vi.mock("./NetworkToolHistory", () => ({ NetworkToolHistory: () => null }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render(isVisible: boolean) {
  await act(async () => {
    root.render(
      withTooltip(
        <NetworkDiagnosticPanel
          tabId="tab-1"
          meta={{ tool: "ping", prefillHost: "db1.example.com" } as NetworkDiagnosticMeta}
          isVisible={isVisible}
        />
      )
    );
  });
  await flush();
}

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const runState = () => useNetworkToolRunStates.getState().states["tab-1"];

async function start() {
  await act(async () => {
    q("ping-start")!.click();
  });
  await flush();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useNetworkToolRunStates.setState({ states: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("NetworkDiagnosticPanel run state (#7088)", () => {
  it("shows an endless ping as running, in the panel and on its tab", async () => {
    await render(true);
    expect(runState()).toBeUndefined();
    await start();
    expect(runState()).toBe("running");
    expect(q("ping-running")?.textContent).toBe("Pinging db1.example.com until stopped…");
    // Said once (#9813): no second "Waiting for first reply…" line, no info box.
    expect(document.body.textContent).not.toContain("Waiting for first reply");
    expect(q("ping-running")!.classList).not.toContain("network-panel__info");
    expect(q("ping-stop")).not.toBeNull();
    await act(async () => {
      handlers.result!({
        taskId: "task-1",
        result: { seq: 1, latencyMs: 4, timedOut: false, tcpFallback: false },
      });
    });
    expect(q("ping-running")?.textContent).toBe("Pinging db1.example.com until stopped… (1 sent)");
  });

  it("keeps a finished run's mark until its tab's slot is shown", async () => {
    await render(true);
    await start();
    await act(async () => {
      handlers.complete!({ taskId: "task-1", stats: null, canceled: false });
    });
    await flush();
    expect(runState()).toBe("done");
    expect(q("ping-running")).toBeNull();

    const slotHost = document.createElement("div");
    const slotRoot = createRoot(slotHost);
    act(() => slotRoot.render(<NetworkToolSlot tabId="tab-1" isVisible={false} />));
    expect(runState()).toBe("done");
    act(() => slotRoot.render(<NetworkToolSlot tabId="tab-1" isVisible={true} />));
    expect(runState()).toBeUndefined();
    act(() => slotRoot.unmount());
  });

  it("keeps a failed run's mark, even once shown", async () => {
    await render(true);
    await start();
    await act(async () => {
      handlers.error!({ taskId: "task-1", error: "no such host" });
    });
    await flush();
    expect(runState()).toBe("failed");
    const slotHost = document.createElement("div");
    const slotRoot = createRoot(slotHost);
    act(() => slotRoot.render(<NetworkToolSlot tabId="tab-1" isVisible={true} />));
    expect(runState()).toBe("failed");
    act(() => slotRoot.unmount());
  });

  it("draws no mark for a ping the user stopped", async () => {
    await render(true);
    await start();
    await act(async () => {
      handlers.complete!({ taskId: "task-1", stats: null, canceled: true });
    });
    await flush();
    expect(runState()).toBeUndefined();
  });
});
