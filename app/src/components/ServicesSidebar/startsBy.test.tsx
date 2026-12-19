/**
 * A stopped row that starts by itself says so after its state (#6776).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TunnelListItem } from "./TunnelListItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import { rowTip } from "@/test/sharedRow";

const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };
const TUNNEL: TunnelConfig = {
  id: "tun-1",
  name: "Grafana",
  sshConnectionId: "ssh-1",
  autoStart: true,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 3000, remoteHost: "db", remotePort: 3000 },
  },
};

let container: HTMLDivElement;
let root: Root;

function render(status: TunnelStatus, over: Partial<TunnelConfig> = {}) {
  act(() => {
    root.render(
      withTooltip(
        <TunnelListItem
          tunnel={{ ...TUNNEL, ...over }}
          state={{ tunnelId: "tun-1", status, stats: STATS }}
          context={NO_CONTEXT}
          onStart={vi.fn()}
          onStop={vi.fn()}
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

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("a stopped row that starts by itself (#6776)", () => {
  it("says when after its state", () => {
    render("disconnected");
    // In its tooltip (#8114): a stopped row has no mark.
    expect(rowTip("tunnel-item-tun-1")).toContain("Stopped · starts with termiHub");
  });

  it("says nothing more when it starts only by hand, or runs", () => {
    render("disconnected", { autoStart: false });
    // No mark and nothing to add: its tooltip says no state (#8199).
    expect(rowTip("tunnel-item-tun-1").join("\n")).not.toContain("Stopped");
    expect(rowTip("tunnel-item-tun-1").join("\n")).not.toContain("starts with");
    render("connected");
    expect(rowTip("tunnel-item-tun-1").join("\n")).not.toContain("starts with");
  });
});
