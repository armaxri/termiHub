/**
 * "Save, apply later" on a running tunnel or file server (#6774): the row keeps
 * the address it listens on, says that the changes wait for a restart, and its
 * Restart step restarts it. At rest it draws the shared amber warning mark, not
 * the green running dot, and its hover action is Restart (#8228).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TunnelListItem } from "./TunnelListItem";
import { EmbeddedServerItem } from "./EmbeddedServerItem";
import { NO_CONTEXT } from "@/test/serviceContext";
import { serviceItemKey } from "@/store/savedRows";
import { ServiceRunList } from "@/test/serviceRunList";
import { withTooltip } from "@/test/tooltip";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import type { EmbeddedServerConfig, ServerState } from "@/types/embeddedServer";
import { chooseInRowMore, openRowMore, rowMark, rowTip } from "@/test/sharedRow";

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
const onStop = vi.fn();

function renderTunnel(state: TunnelState) {
  act(() => {
    root.render(
      withTooltip(
        <ServiceRunList rowKey={serviceItemKey("tunnel", TUNNEL.id)}>
          <TunnelListItem
            tunnel={TUNNEL}
            state={state}
            context={NO_CONTEXT}
            onStart={vi.fn()}
            onStop={onStop}
            onReconnect={onReconnect}
            onEdit={vi.fn()}
            onDuplicate={vi.fn()}
            onDelete={vi.fn()}
            onUsePort={vi.fn()}
          />
        </ServiceRunList>
      )
    );
  });
}

function renderServer(state: ServerState) {
  act(() => {
    root.render(
      withTooltip(
        <ServiceRunList rowKey={serviceItemKey("fileServer", SERVER.id)}>
          <EmbeddedServerItem
            config={SERVER}
            state={state}
            context={NO_CONTEXT}
            onStart={vi.fn()}
            onStop={onStop}
            onRestart={onRestart}
            onEdit={vi.fn()}
            onDuplicate={vi.fn()}
            onDelete={vi.fn()}
            onUsePort={vi.fn()}
          />
        </ServiceRunList>
      )
    );
  });
}

/** The menu lists Restart once, first, as its fix, with the run key (#8501). */
function expectOneRestartFirst(items: string[]) {
  expect(items.filter((item) => item.startsWith("Restart"))).toEqual([items[0]]);
  expect(items[0]).toBe("RestartSpace");
  expect(items).toContain("Stop");
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The one mark of a row: its tone class and the glyph it draws (#8206, #8228). */
function markOf(rowTestId: string) {
  const mark = q(rowTestId)?.querySelector<HTMLElement>(".tree-row-mark");
  return {
    warning: !!mark?.classList.contains("tree-row-mark--warning"),
    glyph: mark?.querySelector("svg[data-icon]")?.getAttribute("data-icon") ?? null,
    dot: !!mark?.querySelector(".status-dot"),
  };
}

/** Press Space on the focused row, as the keyboard does. */
function pressSpace(rowTestId: string) {
  const row = q(rowTestId)!;
  act(() => {
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  });
}

/** The row's one hover action: the button beside its "…" (#8114). */
function hoverActionOf(wrapperTestId: string) {
  return q(wrapperTestId)?.querySelector<HTMLElement>(".connection-tree__connect") ?? null;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  onReconnect.mockClear();
  onRestart.mockClear();
  onStop.mockClear();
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

  it("draws the amber warning mark at rest and offers Restart on hover (#8228)", async () => {
    renderTunnel({
      tunnelId: "tun-1",
      status: "connected",
      stats: STATS,
      boundAddress: "127.0.0.1:15432",
      restartPending: true,
    });
    expect(markOf("tunnel-item-tun-1")).toEqual({ warning: true, glyph: "warning", dot: false });
    expect(rowMark("tunnel-item-tun-1")).toBe("Restart to apply your changes.");
    const action = hoverActionOf("tunnel-row-tun-1");
    expect(action?.getAttribute("aria-label")).toBe("Restart");
    expect(action?.getAttribute("data-testid")).toBe("tunnel-reconnect-tun-1");
    expect(q("tunnel-stop-tun-1")).toBeNull();
    onReconnect.mockClear();
    await act(async () => action!.click());
    expect(onReconnect).toHaveBeenCalledWith("tun-1");
  });

  it("lists Restart once in its menu, first, with Space (#8501)", async () => {
    renderTunnel({
      tunnelId: "tun-1",
      status: "connected",
      stats: STATS,
      boundAddress: "127.0.0.1:15432",
      restartPending: true,
    });
    expectOneRestartFirst(await openRowMore("tunnel-more-tun-1"));
    expect(document.querySelector(`[data-testid="tunnel-restart-to-apply-tun-1"]`)).not.toBeNull();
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
    // #8228: the plain running mark and its Stop again.
    expect(markOf("tunnel-item-tun-1")).toEqual({ warning: false, glyph: null, dot: true });
    expect(hoverActionOf("tunnel-row-tun-1")?.getAttribute("data-testid")).toBe(
      "tunnel-stop-tun-1"
    );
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

  it("draws the amber warning mark at rest and offers Restart on hover (#8228)", async () => {
    renderServer({
      serverId: "srv-1",
      status: "running",
      stats: STATS,
      boundAddress: "127.0.0.1:8080",
      restartPending: true,
    });
    expect(markOf("server-item-srv-1")).toEqual({ warning: true, glyph: "warning", dot: false });
    expect(rowMark("server-item-srv-1")).toMatch(/^Restart to apply your changes\./);
    const action = hoverActionOf("server-row-srv-1");
    expect(action?.getAttribute("aria-label")).toBe("Restart");
    expect(action?.getAttribute("data-testid")).toBe("server-restart-srv-1");
    expect(q("server-stop-srv-1")).toBeNull();
    onRestart.mockClear();
    await act(async () => action!.click());
    expect(onRestart).toHaveBeenCalledWith("srv-1");
  });

  it("lists Restart once in its menu, first, with Space (#8501)", async () => {
    renderServer({
      serverId: "srv-1",
      status: "running",
      stats: STATS,
      boundAddress: "127.0.0.1:8080",
      restartPending: true,
    });
    expectOneRestartFirst(await openRowMore("server-more-srv-1"));
    expect(document.querySelector(`[data-testid="server-restart-to-apply-srv-1"]`)).not.toBeNull();
  });

  it("is a plain running row once restarted (#8228)", () => {
    renderServer({
      serverId: "srv-1",
      status: "running",
      stats: STATS,
      boundAddress: "0.0.0.0:9090",
    });
    expect(rowMark("server-item-srv-1") ?? "").not.toContain("Restart");
    expect(hoverActionOf("server-row-srv-1")?.getAttribute("data-testid")).toBe(
      "server-stop-srv-1"
    );
  });
});

describe("Space does what the hover action does (#8228)", () => {
  const pending = { boundAddress: "127.0.0.1:15432", restartPending: true };

  it("restarts a tunnel whose changes wait, and its row says Space is Restart", () => {
    renderTunnel({ tunnelId: "tun-1", status: "connected", stats: STATS, ...pending });
    expect(q("tunnel-item-tun-1")?.getAttribute("aria-keyshortcuts")).toContain("Space");
    pressSpace("tunnel-item-tun-1");
    expect(onReconnect).toHaveBeenCalledWith("tun-1");
    expect(onStop).not.toHaveBeenCalled();
  });

  it("stops a plain running tunnel", () => {
    renderTunnel({ tunnelId: "tun-1", status: "connected", stats: STATS });
    pressSpace("tunnel-item-tun-1");
    expect(onStop).toHaveBeenCalledWith("tun-1");
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it("restarts a file server whose changes wait, and stops a plain running one", () => {
    renderServer({ serverId: "srv-1", status: "running", stats: STATS, ...pending });
    pressSpace("server-item-srv-1");
    expect(onRestart).toHaveBeenCalledWith("srv-1");
    expect(onStop).not.toHaveBeenCalled();
    renderServer({ serverId: "srv-1", status: "running", stats: STATS });
    pressSpace("server-item-srv-1");
    expect(onStop).toHaveBeenCalledWith("srv-1");
    expect(onRestart).toHaveBeenCalledTimes(1);
  });
});
