/**
 * What a tunnel's row says while it waits, stops or cannot be reached (#6028):
 * the state in words, why, and a way out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TunnelListItem } from "./TunnelListItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { chooseInRowMore, rowMark, rowTip } from "@/test/sharedRow";
import type { TunnelConfig, TunnelState, TunnelStatus } from "@/types/tunnel";

const TUNNEL: TunnelConfig = {
  id: "tun-1",
  name: "Prod DB",
  sshConnectionId: "ssh-1",
  autoStart: true,
  reconnectOnDisconnect: false,
  host: { kind: "agent", agentId: "edge" },
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};
const WHY = "Agent Edge box is offline. It may still run there; termiHub cannot tell.";

let container: HTMLDivElement;
let root: Root;
const onStop = vi.fn();

function render(status: TunnelStatus, extra: Partial<TunnelState> = {}) {
  const state: TunnelState = {
    tunnelId: "tun-1",
    status,
    error: WHY,
    stats: { bytesSent: 9, bytesReceived: 9, activeConnections: 1, totalConnections: 1 },
    ...extra,
  };
  act(() => {
    root.render(
      withTooltip(
        <TunnelListItem
          tunnel={TUNNEL}
          state={state}
          context={NO_CONTEXT}
          onStart={vi.fn()}
          onStop={onStop}
          onReconnect={vi.fn()}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onUsePort={vi.fn()}
        />
      )
    );
  });
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

describe("TunnelListItem — honest states (#6028)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onStop.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it.each<[TunnelStatus, string, string]>([
    ["waiting", "Waiting", "Don't start"],
    ["notReachable", "Not reachable", "Stop when back"],
  ])("%s says so, says why, and can be stopped", (status, word, control) => {
    render(status);
    // Its one mark says its state and why (#8114).
    expect(rowMark("tunnel-item-tun-1")).toBe(`${word} · ${WHY}`);
    const stop = q("tunnel-stop-tun-1")!;
    expect(stop.getAttribute("aria-label")).toBe(control);
    act(() => stop.click());
    expect(onStop).toHaveBeenCalledWith("tun-1");
    expect(q("tunnel-start-tun-1")).toBeNull();
    // Reconnect needs something that runs.
    expect(q("tunnel-reconnect-tun-1")).toBeNull();
  });

  it("stopping says so and says why, and is not stopped a second time", () => {
    render("stopping");
    expect(rowMark("tunnel-item-tun-1")).toBe(`Stopping · ${WHY}`);
    expect(container.querySelector(".connection-tree__connect")).toBeNull();
  });

  it("an unplugged mark, not a green dot, when it is not known whether it runs", () => {
    render("notReachable");
    expect(q("tunnel-reason-tun-1")!.querySelector("svg")).not.toBeNull();
    expect(container.querySelector(".status-dot--success")).toBeNull();
  });

  it("shows no address while it is not reachable", () => {
    render("notReachable", { boundAddress: "127.0.0.1:5432", reachableFrom: "agentOnly" });
    expect(q("tunnel-address-tun-1")).toBeNull();
  });

  it.each<TunnelStatus>(["connected", "disconnected", "connecting"])(
    "%s has no reason line",
    (status) => {
      render(status);
      expect(q("tunnel-reason-tun-1")).toBeNull();
    }
  );

  it("an error says why once", () => {
    render("error");
    expect(rowMark("tunnel-item-tun-1")).toBe(`Error · ${WHY}`);
    expect(rowTip("tunnel-item-tun-1").join("\n").split(WHY)).toHaveLength(2);
  });

  it("reconnecting says why, and can try again now from its menu", async () => {
    const retryTunnelNow = vi.fn(() => Promise.resolve());
    useAppStore.setState({ retryTunnelNow });
    render("reconnecting");
    expect(rowMark("tunnel-item-tun-1")).toBe(`Reconnecting · ${WHY}`);
    await chooseInRowMore("tunnel-more-tun-1", "tunnel-retry-now-tun-1");
    expect(retryTunnelNow).toHaveBeenCalledWith("tun-1");
    useAppStore.setState(useAppStore.getInitialState());
  });
});
