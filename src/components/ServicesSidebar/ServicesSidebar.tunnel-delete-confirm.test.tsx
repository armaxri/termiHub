/**
 * Regression tests for GAP 7 from the SSH tunnel audit (#1141).
 *
 * Deleting an ACTIVE (connecting / connected / reconnecting) tunnel silently
 * killed it with no chance to reconsider. These tests pin that the sidebar
 * prompts for confirmation before deleting an active tunnel. Since #5158 an
 * inactive tunnel is confirmed too (with a "don't ask again" opt-out), and every
 * sidebar delete is undoable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";
import { TooltipProvider } from "@/components/ui";
import { __emitSettingsViewForTest, stopSettingsSubscription } from "@/store/settingsBridge";
import { ServicesSidebar } from "./ServicesSidebar";
import { serviceMenuItem } from "@/test/serviceMenu";

const mockDeleteTunnel = vi.fn((_id: string, _opts?: { undoable?: boolean }) => Promise.resolve());
const mockUpdateSettings = vi.fn((_s: unknown) => Promise.resolve());

vi.mock("@/store/appStore", () => {
  const state: Record<string, unknown> = {};
  const useAppStore = (selector: (s: Record<string, unknown>) => unknown) => selector(state);
  useAppStore.setState = (patch: Record<string, unknown>) => Object.assign(state, patch);
  useAppStore.getState = () => state;
  return { useAppStore };
});

function makeTunnel(id: string, name: string): TunnelConfig {
  return {
    id,
    name,
    sshConnectionId: "conn-1",
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 8080, remoteHost: "127.0.0.1", remotePort: 80 },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

function makeState(id: string, status: TunnelState["status"]): TunnelState {
  return {
    tunnelId: id,
    status,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function seedStore(tunnel: TunnelConfig, state?: TunnelState) {
  (useAppStore as unknown as { setState: (p: Record<string, unknown>) => void }).setState({
    embeddedServers: [],
    embeddedServerStates: {},
    tunnels: [tunnel],
    tunnelStates: state ? { [tunnel.id]: state } : {},
    connections: [],
    startTunnel: vi.fn(),
    stopTunnel: vi.fn(),
    saveTunnel: vi.fn(),
    deleteTunnel: mockDeleteTunnel,
    updateSettings: mockUpdateSettings,
    // The opt-out persists through the read-modify-write writer (#7038).
    updateSettingsWith: (fn: (s: object) => object) => mockUpdateSettings(fn({})),
    openTunnelEditorTab: vi.fn(),
  });
}

describe("Services, tunnels — delete confirmation (GAP 7, #1141)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    stopSettingsSubscription();
    vi.clearAllMocks();
  });

  it("prompts for confirmation before deleting an active tunnel", async () => {
    seedStore(makeTunnel("tun-1", "Active Tunnel"), makeState("tun-1", "connected"));
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <ServicesSidebar />
        </TooltipProvider>
      );
    });
    await flush();

    const deleteBtn = serviceMenuItem("tunnel-delete-tun-1");
    expect(deleteBtn).not.toBeNull();
    await act(async () => {
      deleteBtn!.click();
    });
    await flush();

    // The confirm dialog must appear, and delete must NOT have fired yet.
    const dialog = document.querySelector('[data-testid="confirm-delete-dialog"]');
    expect(dialog).not.toBeNull();
    expect(mockDeleteTunnel).not.toHaveBeenCalled();

    // Confirming the dialog performs the delete.
    const confirm = document.querySelector<HTMLButtonElement>(
      '[data-testid="confirm-delete-confirm"]'
    );
    expect(confirm).not.toBeNull();
    await act(async () => {
      confirm!.click();
    });
    await flush();
    expect(mockDeleteTunnel).toHaveBeenCalledWith("tun-1", { undoable: true });
  });

  async function renderAndClickDelete(id: string) {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <ServicesSidebar />
        </TooltipProvider>
      );
    });
    await flush();
    const deleteBtn = serviceMenuItem(`tunnel-delete-${id}`);
    await act(async () => {
      deleteBtn!.click();
    });
    await flush();
  }

  function click(testId: string) {
    const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    expect(el).not.toBeNull();
    act(() => el!.click());
  }

  it("confirms an inactive tunnel delete, with the opt-out offered (#5158)", async () => {
    seedStore(makeTunnel("tun-2", "Idle Tunnel"), makeState("tun-2", "disconnected"));
    await renderAndClickDelete("tun-2");

    const dialog = document.querySelector('[data-testid="confirm-delete-dialog"]');
    expect(dialog?.textContent).toContain("Idle Tunnel");
    expect(document.querySelector('[data-testid="confirm-delete-dont-ask-again"]')).not.toBeNull();
    expect(mockDeleteTunnel).not.toHaveBeenCalled();

    click("confirm-delete-confirm");
    await flush();
    expect(mockDeleteTunnel).toHaveBeenCalledWith("tun-2", { undoable: true });
    expect(mockUpdateSettings).not.toHaveBeenCalled();
  });

  it("keeps the tunnel when the confirm is cancelled", async () => {
    seedStore(makeTunnel("tun-2", "Idle Tunnel"), makeState("tun-2", "disconnected"));
    await renderAndClickDelete("tun-2");
    click("confirm-delete-cancel");
    await flush();
    expect(document.querySelector('[data-testid="confirm-delete-dialog"]')).toBeNull();
    expect(mockDeleteTunnel).not.toHaveBeenCalled();
  });

  it("persists the opt-out only when confirmed with the box ticked", async () => {
    seedStore(makeTunnel("tun-2", "Idle Tunnel"), makeState("tun-2", "disconnected"));
    await renderAndClickDelete("tun-2");
    click("confirm-delete-dont-ask-again");
    click("confirm-delete-confirm");
    await flush();
    expect(mockDeleteTunnel).toHaveBeenCalledWith("tun-2", { undoable: true });
    expect(mockUpdateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ confirmUndoableDelete: false })
    );
  });

  it("does not offer the opt-out for an active tunnel", async () => {
    seedStore(makeTunnel("tun-1", "Active Tunnel"), makeState("tun-1", "connected"));
    await renderAndClickDelete("tun-1");
    expect(document.querySelector('[data-testid="confirm-delete-dialog"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="confirm-delete-dont-ask-again"]')).toBeNull();
  });

  it("deletes an inactive tunnel without prompting once opted out", async () => {
    act(() =>
      __emitSettingsViewForTest(
        {
          version: "1",
          externalConnectionFiles: [],
          powerMonitoringEnabled: true,
          fileBrowserEnabled: true,
          confirmUndoableDelete: false,
        },
        1
      )
    );
    seedStore(makeTunnel("tun-2", "Idle Tunnel"), makeState("tun-2", "disconnected"));
    await renderAndClickDelete("tun-2");

    expect(document.querySelector('[data-testid="confirm-delete-dialog"]')).toBeNull();
    expect(mockDeleteTunnel).toHaveBeenCalledWith("tun-2", { undoable: true });
  });
});
