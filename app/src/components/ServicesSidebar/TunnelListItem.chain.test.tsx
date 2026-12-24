/**
 * Chained-pair rendering for the tunnel list item (#2597): a companion nests
 * under its parent with a link badge + "this computer" host badge; a parent with
 * a companion shows the combined "Linked · …" status; a degraded pair shows the
 * inline fix (Retry / different local port); a redundant companion offers removal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TunnelListItem } from "./TunnelListItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { chooseInRowMore, rowMark, rowTip } from "@/test/sharedRow";

const noop = () => {};

const PARENT: TunnelConfig = {
  id: "p1",
  name: "db",
  sshConnectionId: "ssh-1",
  autoStart: false,
  reconnectOnDisconnect: false,
  host: { kind: "agent", agentId: "agent-1" },
  tunnelType: {
    type: "local",
    config: {
      localHost: "127.0.0.1",
      localPort: 5432,
      remoteHost: "db.internal",
      remotePort: 5432,
    },
  },
};

const COMPANION: TunnelConfig = {
  id: "p1-hop",
  name: "db (hop on this computer)",
  sshConnectionId: "ssh-agent",
  autoStart: false,
  reconnectOnDisconnect: false,
  host: { kind: "thisComputer" },
  companionOf: "p1",
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "127.0.0.1", remotePort: 5432 },
  },
};

function stateOf(id: string, status: TunnelState["status"]): TunnelState {
  return {
    tunnelId: id,
    status,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

let container: HTMLDivElement;
let root: Root;

function render(node: React.ReactElement): void {
  act(() => {
    root.render(withTooltip(node));
  });
}

function q(sel: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(sel);
}

setupAgentsRegion();

describe("TunnelListItem — chained pair (#2597)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedAgentsRegion({ remoteAgents: [{ id: "agent-1", name: "build-box" } as any] });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const common = {
    context: NO_CONTEXT,
    onStart: noop,
    onStop: noop,
    onReconnect: noop,
    onEdit: noop,
    onDuplicate: noop,
    onDelete: noop,
    onUsePort: noop,
  };

  it("names the companion after what it is for, and where it can be used", () => {
    render(
      <TunnelListItem
        {...common}
        tunnel={COMPANION}
        state={stateOf("p1-hop", "connected")}
        nested
        pairStatus="connected"
      />
    );
    expect(q('[data-testid="tunnel-name-p1-hop"]')?.textContent).toBe("On this computer");
    expect(rowTip("tunnel-item-p1-hop").join("\n")).toContain("only this computer");
    // This computer is where a service runs unless its tooltip says otherwise (#8199).
    expect(q('[data-testid="tunnel-item-p1-hop"]')?.getAttribute("aria-description")).not.toContain(
      "Runs on"
    );
  });

  it("says nothing on the parent row while the pair works", () => {
    render(
      <TunnelListItem
        {...common}
        tunnel={PARENT}
        state={stateOf("p1", "connected")}
        pairStatus="connected"
      />
    );
    expect(q('[data-testid="tunnel-reason-p1"]')).toBeNull();
    expect(q('[data-testid="tunnel-status-p1"] .status-dot--success')).not.toBeNull();
  });

  it("says on the parent row that it cannot be used here, and is not green", () => {
    render(
      <TunnelListItem
        {...common}
        tunnel={PARENT}
        state={stateOf("p1", "connected")}
        pairStatus="degraded"
      />
    );
    expect(rowMark("tunnel-item-p1")).toContain("Does not work on this computer, see below.");
    // The warning mark with its triangle, never an amber dot alone (#8414).
    expect(q('[data-testid="tunnel-reason-p1"] [data-icon="warning"]')).not.toBeNull();
    expect(q('[data-testid="tunnel-item-p1"] .status-dot')).toBeNull();
    // Its address is another program's on this computer.
    expect(q('[data-testid="tunnel-copy-address-p1"]')).toBeNull();
    expect(container.textContent).not.toMatch(/linked|degraded|hop down/i);
  });

  it("offers a taken port's remedies on the companion's menu, each once", async () => {
    const onStart = vi.fn();
    const onEdit = vi.fn();
    const onUsePort = vi.fn();
    render(
      <TunnelListItem
        {...common}
        tunnel={COMPANION}
        state={{ ...stateOf("p1-hop", "error"), error: "taken", cause: "portInUse" }}
        nested
        pairStatus="degraded"
        onStart={onStart}
        onEdit={onEdit}
        onUsePort={onUsePort}
      />
    );
    const port = COMPANION.tunnelType.config.localPort as number;
    await chooseInRowMore("tunnel-more-p1-hop", "tunnel-use-port-p1-hop");
    expect(onUsePort).toHaveBeenCalledWith("p1-hop", port + 1);
    await chooseInRowMore("tunnel-more-p1-hop", "tunnel-edit-port-p1-hop");
    expect(onEdit).toHaveBeenCalledWith("p1-hop");
    // The remedies are not repeated as a "Retry now" step; the run control's
    // labelled Retry (#6734) is the one way to start it again.
    expect(q('[data-testid="tunnel-retry-now-p1-hop"]')).toBeNull();
    expect(document.body.textContent?.match(/Retry/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(onStart).not.toHaveBeenCalled();
  });

  it("offers to remove a redundant companion on the parent row's menu", async () => {
    const onRemoveCompanion = vi.fn();
    render(
      <TunnelListItem
        {...common}
        tunnel={PARENT}
        state={stateOf("p1", "connected")}
        pairStatus="connected"
        companionRedundant
        onRemoveCompanion={onRemoveCompanion}
      />
    );
    expect(rowMark("tunnel-item-p1")).toBe("Linked hop is now redundant.");
    await chooseInRowMore("tunnel-more-p1", "tunnel-remove-redundant-p1");
    expect(onRemoveCompanion).toHaveBeenCalledOnce();
  });
});
