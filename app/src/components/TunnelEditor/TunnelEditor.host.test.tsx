/**
 * Tunnel host (run-location) tests for the TunnelEditor (S3, #2155): the
 * "Tunnel host" field, named endpoint lines naming the concrete machine, the
 * non-blocking reachability warning for an agent-hosted loopback listen, and its
 * "Widen bind" remediation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { expectNoIcon, expectOwnStatusRow } from "@/test/editorFootStatus";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState } from "@/test/layoutState";
import { setupConnectionsRegion, seedConnectionsRegion } from "@/test/connectionsHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { TunnelEditor } from "./TunnelEditor";
import { TooltipProvider } from "@/components/ui";
import type { SavedConnection } from "@/types/connection";
import type { TunnelConfig } from "@/types/tunnel";

vi.mock("@/services/embeddedServerApi", () => ({
  listNetworkInterfaces: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

const TAB_ID = "tab-tun-host";
const PANEL_ID = "panel-tun-host";

const SSH_CONN: SavedConnection = {
  id: "ssh-1",
  name: "bastion",
  config: { type: "ssh", config: { host: "h", username: "u" } },
  folderId: null,
};

// The editor only reads id + name off a remote agent.
const AGENT = { id: "agent-1", name: "build-box" };

const AGENT_TUNNEL: TunnelConfig = {
  id: "tun-agent",
  name: "db",
  sshConnectionId: "ssh-1",
  tunnelType: {
    type: "local",
    config: {
      localHost: "127.0.0.1",
      localPort: 5432,
      remoteHost: "db.internal",
      remotePort: 5432,
    },
  },
  host: { kind: "agent", agentId: "agent-1" },
  autoStart: false,
  reconnectOnDisconnect: false,
};

const ROOT_PANEL = {
  type: "leaf",
  id: PANEL_ID,
  tabs: [{ id: TAB_ID }],
  activeTabId: TAB_ID,
};

let container: HTMLDivElement;
let root: Root;
let saveTunnel: (config: TunnelConfig) => Promise<void>;

async function render(tunnelId: string | null) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TunnelEditor tabId={TAB_ID} meta={{ tunnelId }} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const showPath = () => act(() => q("tunnel-editor-show-path")!.click());

function q(testid: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
}

setupConnectionsRegion();
setupAgentsRegion();

describe("TunnelEditor — tunnel host (S3, #2155)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    saveTunnel = vi.fn(() => Promise.resolve());
    seedConnectionsRegion({ connections: [SSH_CONN] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedAgentsRegion({ remoteAgents: [AGENT as any] });
    useAppStore.setState({
      ...useAppStore.getInitialState(),
      tunnels: [AGENT_TUNNEL],
      saveTunnel,
      startTunnel: vi.fn(() => Promise.resolve()),
      closeTab: vi.fn(),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    seedLayoutState({ rootPanel: ROOT_PANEL as any });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("exposes a Run on field", async () => {
    await render(null);
    expect(q("tunnel-editor-host")).not.toBeNull();
  });

  it("names the concrete machine in the endpoint lines for a new (desktop) tunnel", async () => {
    await render(null);
    showPath();
    const endpoints = q("tunnel-editor-endpoints");
    expect(endpoints?.textContent).toContain("this computer");
    expect(endpoints?.textContent).toContain("Listens on");
    // No reachability warning for a desktop-hosted tunnel.
    expect(q("tunnel-editor-reachability")).toBeNull();
  });

  it("names the agent and warns for an agent-hosted loopback listen", async () => {
    await render("tun-agent");
    showPath();
    const endpoints = q("tunnel-editor-endpoints");
    expect(endpoints?.textContent).toContain("agent build-box");
    const warning = q("tunnel-editor-reachability");
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain("build-box");
  });

  it("Widen bind rewrites the loopback listen to 0.0.0.0 and clears the warning", async () => {
    await render("tun-agent");
    const widen = q("tunnel-editor-widen-bind") as HTMLButtonElement;
    expect(widen).not.toBeNull();
    act(() => widen.click());
    showPath();
    // The warning is gone (bind is no longer loopback) and the endpoint line
    // reflects the widened address.
    expect(q("tunnel-editor-reachability")).toBeNull();
    expect(q("tunnel-editor-endpoints")?.textContent).toContain("0.0.0.0:5432");
  });

  it("persists the agent host through Save", async () => {
    await render("tun-agent");
    const save = q("tunnel-editor-save") as HTMLButtonElement;
    await act(async () => {
      save.click();
    });
    expect(vi.mocked(saveTunnel)).toHaveBeenCalledTimes(1);
    const saved = vi.mocked(saveTunnel).mock.calls[0][0];
    expect(saved.host).toEqual({ kind: "agent", agentId: "agent-1" });
  });

  it("keeps a host it cannot read, and does not call it this computer (#6028)", async () => {
    useAppStore.setState({
      tunnels: [{ ...AGENT_TUNNEL, host: { kind: "cluster" } as unknown as TunnelConfig["host"] }],
    });
    await render("tun-agent");
    expect(q("tunnel-editor-host")?.textContent).toBe("Unknown machine");
    showPath();
    expect(q("tunnel-editor-endpoints")?.textContent).toContain("an unknown machine");
    expect(q("tunnel-editor-endpoints")?.textContent).not.toContain("this computer");
    await act(async () => q("tunnel-editor-save")!.click());
    // Left out, so the stored value stays.
    expect(vi.mocked(saveTunnel).mock.calls[0][0].host).toBeUndefined();
  });

  it("shows an agent that was removed as that (#6028)", async () => {
    useAppStore.setState({
      tunnels: [{ ...AGENT_TUNNEL, host: { kind: "agent", agentId: "gone" } }],
    });
    await render("tun-agent");
    expect(q("tunnel-editor-host")?.textContent).toBe("Removed agent");
    await act(async () => q("tunnel-editor-save")!.click());
    expect(vi.mocked(saveTunnel).mock.calls[0][0].host).toEqual({ kind: "agent", agentId: "gone" });
  });

  it("says that moving a running tunnel stops it (#6028)", async () => {
    useAppStore.setState({
      tunnelStates: {
        "tun-agent": {
          tunnelId: "tun-agent",
          status: "connected",
          stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
        },
      },
    });
    await render("tun-agent");
    const field = () => q("tunnel-editor-host-field")?.textContent;
    expect(field()).not.toContain("Saving stops it");
    act(() => q("tunnel-editor-host")!.focus());
    act(() =>
      q("tunnel-editor-host")!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      )
    );
    const here = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (o) => o.textContent === "This computer"
    )!;
    act(() => here.focus());
    act(() => here.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(field()).toContain("Saving stops it");
    // It is stopped, not restarted.
    expect(q("tunnel-editor-note")?.textContent).toBe("Starts only when you start it.");
    // A plain note: the same row above the actions, no icon (#9713).
    expectOwnStatusRow(q("tunnel-editor-note"), q("tunnel-editor-actions"));
    expectNoIcon(q("tunnel-editor-note"));
  });
});
