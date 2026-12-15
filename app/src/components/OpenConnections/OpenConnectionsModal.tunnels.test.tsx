/**
 * Tests for the "SSH Tunnels" section of the Open Connections panel (#1141,
 * GAP 9): the tunnel list must be driven by the store's live `tunnelStates`
 * (the single source of truth) rather than a one-shot status snapshot fetched
 * only when the modal opens (that `get_tunnel_statuses` command is gone, #4344).
 * This keeps the panel in sync with the sidebar and reflects store updates
 * without re-opening the modal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

// jsdom lacks the observer/pointer-capture APIs Radix Tooltip touches when it
// mounts its trigger; shim them so tooltip-wrapped controls render.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (!("ResizeObserver" in globalThis)) {
  (globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
    ResizeObserverStub;
}
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
}

vi.mock("@/services/api", () => ({
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  focusWindow: vi.fn(() => Promise.resolve()),
  listLocalSessions: vi.fn(() => Promise.resolve([])),
  listAgentSessions: vi.fn(() => Promise.resolve([])),
  closeTerminal: vi.fn(() => Promise.resolve()),
  closeAgentSession: vi.fn(() => Promise.resolve()),
  cancelConnecting: vi.fn(() => Promise.resolve(true)),
  xServerStatus: vi.fn(() =>
    Promise.resolve({ state: "absent", platform: "linux", managed: false })
  ),
  xServerStop: vi.fn(() => Promise.resolve()),
}));

// No status fetch is mocked: any tunnel rows that render must come from the
// store's live map.

import { OpenConnectionsModal } from "./OpenConnectionsModal";

function tunnelConfig(id: string, name: string): TunnelConfig {
  return {
    id,
    name,
    sshConnectionId: "ssh-1",
    tunnelType: {
      type: "local",
      config: {
        localHost: "127.0.0.1",
        localPort: 8080,
        remoteHost: "example.com",
        remotePort: 80,
      },
    },
    autoStart: false,
    reconnectOnDisconnect: false,
  };
}

function tunnelState(id: string, status: TunnelState["status"]): TunnelState {
  return {
    tunnelId: id,
    status,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

function tunnelRows(): Element[] {
  const section = Array.from(document.querySelectorAll(".oc-section__title")).find(
    (t) => t.textContent === "SSH Tunnels"
  );
  if (!section) return [];
  const sectionEl = section.closest("div")?.parentElement;
  return Array.from(sectionEl?.querySelectorAll(".oc-row") ?? []);
}

describe("OpenConnectionsModal — SSH Tunnels section (live store source)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderModal() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <OpenConnectionsModal open={true} onOpenChange={() => {}} />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it("renders tunnels from the store's live tunnelStates", async () => {
    // Store holds a connected tunnel; nothing else supplies statuses.
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "web-forward")],
      tunnelStates: { t1: tunnelState("t1", "connected") },
    });

    await renderModal();

    const titles = Array.from(document.querySelectorAll(".oc-row__title")).map(
      (t) => t.textContent
    );
    expect(titles.some((t) => t?.includes("web-forward"))).toBe(true);
  });

  it("claims no more of a remote tunnel's reach than is known (#6034, #6775)", async () => {
    // It listens on the SSH server, which has the last word on who reaches it:
    // said in the words its row in Services uses.
    const remote: TunnelConfig = {
      ...tunnelConfig("t1", "web-forward"),
      tunnelType: {
        type: "remote",
        config: { remoteHost: "0.0.0.0", remotePort: 9000, localHost: "127.0.0.1", localPort: 80 },
      },
    };
    useAppStore.setState({
      tunnels: [remote],
      tunnelStates: {
        t1: { ...tunnelState("t1", "connected"), reachableFrom: "sshServer" as const },
      },
    });
    await renderModal();
    const where = document.querySelector('[data-testid="oc-row-where"]')?.textContent ?? "";
    expect(where).not.toContain("0.0.0.0");
    expect(where).not.toContain("only this computer");
    expect(where).toContain("Its address is not known");
  });

  it("reflects a store tunnelStates change without re-opening the modal", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "web-forward")],
      tunnelStates: {},
    });

    await renderModal();

    // Nothing connected yet → no tunnel rows.
    expect(tunnelRows()).toHaveLength(0);

    // A live store update (as tunnel events would push) must appear.
    act(() => {
      useAppStore.setState({ tunnelStates: { t1: tunnelState("t1", "connecting") } });
    });

    const titles = Array.from(document.querySelectorAll(".oc-row__title")).map(
      (t) => t.textContent
    );
    expect(titles.some((t) => t?.includes("web-forward"))).toBe(true);
  });
});
