/**
 * "Save, apply later" on a running tunnel or file server (#6774): the row keeps
 * the address it listens on, says that the changes wait for a restart, and its
 * Restart step restarts it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TunnelListItem } from "./TunnelListItem";
import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import { chooseInRowMore, rowMark, rowTip } from "@/test/sharedRow";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

// Saved with port 15433 while it runs on 15432.
const TUNNEL: TunnelConfig = {
  id: "tun-1",
  name: "Prod DB",
  sshConnectionId: "ssh-1",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 15433, remoteHost: "db", remotePort: 5432 },
  },
};

const SERVER: EmbeddedServerConfig = {
  id: "srv-1",
  name: "Docs",
  serverType: "http",
  rootDirectory: "/srv",
  bindHost: "0.0.0.0",
  port: 9090,
  autoStart: false,
  readOnly: true,
};

let container: HTMLDivElement;
let root: Root;
const onReconnect = vi.fn();
const onRestart = vi.fn(() => Promise.resolve());

function renderTunnel(state: TunnelState) {
  act(() => {
    root.render(
      withTooltip(
        <TunnelListItem
          tunnel={TUNNEL}
          state={state}
          context={NO_CONTEXT}
          onStart={vi.fn()}
          onStop={vi.fn()}
          onReconnect={onReconnect}
          onEdit={vi.fn()}
          onDuplicate={vi.fn()}
          onDelete={vi.fn()}
          onUsePort={vi.fn()}
        />
      )
    );
  });
}

function renderServer(state: ServerState) {
  act(() => {
    root.render(
      withTooltip(
        <EmbeddedServerItem
          config={SERVER}
          state={state}
          context={NO_CONTEXT}
          onStart={vi.fn()}
          onStop={vi.fn()}
          onRestart={onRestart}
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

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onReconnect.mockClear();
  onRestart.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a running tunnel with saved changes (#6774)", () => {
  it("keeps its address, marks the row and restarts from its menu", async () => {
    renderTunnel({
      tunnelId: "tun-1",
      status: "connected",
      stats: STATS,
      boundAddress: "127.0.0.1:15432",
      restartPending: true,
    });
    const tip = rowTip("tunnel-item-tun-1").join("\n");
    expect(tip).toContain("localhost:15432");
    expect(rowMark("tunnel-item-tun-1")).toContain("Restart to apply your changes.");
    await chooseInRowMore("tunnel-more-tun-1", "tunnel-restart-to-apply-tun-1");
    expect(onReconnect).toHaveBeenCalledWith("tun-1");
  });

  it("is a plain running row once restarted", () => {
    renderTunnel({
      tunnelId: "tun-1",
      status: "connected",
      stats: STATS,
      boundAddress: "127.0.0.1:15433",
    });
    expect(rowTip("tunnel-item-tun-1").join("\n")).toContain("localhost:15433");
    expect(rowMark("tunnel-item-tun-1")).not.toContain("Restart");
    expect(q("tunnel-restart-to-apply-tun-1")).toBeNull();
  });
});

describe("a running file server with saved changes (#6774)", () => {
  it("keeps its address and reach, marks the row and restarts from its menu", async () => {
    renderServer({
      serverId: "srv-1",
      status: "running",
      stats: STATS,
      boundAddress: "127.0.0.1:8080",
      restartPending: true,
    });
    const tip = rowTip("server-item-srv-1").join("\n");
    expect(tip).toContain("http://localhost:8080");
    expect(tip).toContain("only this computer");
    expect(rowMark("server-item-srv-1")).toContain("Restart to apply your changes.");
    await chooseInRowMore("server-more-srv-1", "server-restart-to-apply-srv-1");
    expect(onRestart).toHaveBeenCalledWith("srv-1");
  });
});
