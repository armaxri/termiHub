/**
 * Tests for errored / stale tunnels in the Open connections kill panel (#1240,
 * Stage S1 / GAP 3).
 *
 * The canonical kill panel must list an `error` tunnel (its leaked
 * `active_tunnels` entry is still holding resources) and offer a working
 * force-**Stop** that dispatches a `tunnel.stop` intent (which, per #1238, also
 * clears the persisted error).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { flushAsync } from "@/test/flushAsync";
import { useAppStore } from "@/store/appStore";
import { TooltipProvider } from "@/components/ui";
import type { TunnelConfig, TunnelState } from "@/types/tunnel";

// Post-#2150 the store's `stopTunnel` action dispatches a `tunnel.stop` intent
// over the projection transport (the typed `stop_tunnel` command is gone);
// capture the dispatched intent to assert the force-Stop wiring.
const { dispatchMock } = vi.hoisted(() => ({ dispatchMock: vi.fn() }));
vi.mock("@/services/transport", () => ({
  createTransport: () => ({ dispatch: dispatchMock, subscribe: vi.fn(), resync: vi.fn() }),
  newClientId: () => "client-test",
  newIntentId: () => "intent-test",
  ProjectionClient: class {
    onChange() {
      return () => {};
    }
    async start() {}
    stop() {}
  },
}));

// jsdom lacks the observer/pointer-capture APIs Radix Tooltip touches.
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

function erroredState(id: string, error: string): TunnelState {
  return {
    tunnelId: id,
    status: "error",
    error,
    stats: { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 },
  };
}

function tunnelRows(): Element[] {
  const section = Array.from(document.querySelectorAll(".oc-section__title")).find(
    (t) => t.textContent === "Services"
  );
  if (!section) return [];
  const sectionEl = section.closest("div")?.parentElement;
  return Array.from(sectionEl?.querySelectorAll(".oc-row") ?? []);
}

describe("OpenConnectionsModal — errored tunnels (#1240)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    dispatchMock.mockReset();
    dispatchMock.mockResolvedValue({ intentId: "intent-test", status: "accepted", produced: [] });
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

  it("lists an errored tunnel so its leaked resources can be force-stopped", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: { t1: erroredState("t1", "SSH session closed by peer") },
    });

    await renderModal();

    const rows = tunnelRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("expose-web");
  });

  it("focuses Close, never Stop all…, so Enter stops nothing (#6117)", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: { t1: { ...erroredState("t1", ""), status: "connected", error: undefined } },
    });
    await renderModal();
    const close = document.querySelector("[data-testid='open-connections-close']");
    expect(document.activeElement).toBe(close);
    const stopAll = document.querySelector<HTMLElement>(".oc-section__kill-all");
    expect(stopAll?.textContent).toBe("Stop all…");
    expect(document.activeElement).not.toBe(stopAll);
  });

  it("offers Retry, not Stop, on an errored tunnel, as its row in Services does (#6117)", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: { t1: erroredState("t1", "SSH session closed by peer") },
    });

    await renderModal();

    expect(tunnelRows()[0].querySelector(".oc-row__kill")).toBeNull();
    const retry = tunnelRows()[0].querySelector<HTMLButtonElement>("[data-testid='oc-row-retry']");
    expect(retry?.textContent).toBe("Retry");
    await act(async () => {
      retry!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(dispatchMock.mock.calls[0][0]).toMatchObject({
      kind: "tunnel.start",
      payload: { id: "t1" },
    });
  });

  it("shows the whole reason on its own line, with the state word (#6117)", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: { t1: erroredState("t1", "SSH session closed by peer") },
    });
    await renderModal();
    const row = tunnelRows()[0];
    const reason = row.querySelector<HTMLElement>("[data-testid='oc-row-reason']");
    expect(reason?.textContent).toBeTruthy();
    // A reason cut to two lines names itself in the shared tooltip (#9821).
    expect(reason?.hasAttribute("title")).toBe(false);
    expect(reason?.hasAttribute("data-full-text-tooltip")).toBe(true);
    expect(row.querySelector(".oc-row__state")?.textContent).toBe("Error");
  });

  it("offers the same remedy as the tunnel's row (#6028, slice 10)", async () => {
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: {
        t1: { ...erroredState("t1", "Build Box refused the sign-in."), cause: "signInRefused" },
      },
      openConnectionEditorTab,
    });
    await renderModal();
    const row = tunnelRows()[0];
    expect(row.textContent).toContain("Build Box refused the sign-in.");
    await act(async () => {
      row
        .querySelector<HTMLButtonElement>('[data-testid="oc-service-t1-next-editConnection"]')!
        .click();
    });
    expect(openConnectionEditorTab).toHaveBeenCalledWith("ssh-1");
  });

  it("makes the fix the button and Retry a quiet step after it (#7874)", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: {
        t1: { ...erroredState("t1", "Build Box refused the sign-in."), cause: "signInRefused" },
      },
    });
    await renderModal();
    const row = tunnelRows()[0];
    const fix = row.querySelector<HTMLElement>(
      '[data-testid="oc-service-t1-next-editConnection"]'
    )!;
    const retry = row.querySelector<HTMLElement>("[data-testid='oc-row-retry']")!;
    expect(fix.className).toContain("ui-btn--secondary");
    // The step's label is its name; a cut one shows in the shared tooltip (#9821).
    expect(fix.hasAttribute("title")).toBe(false);
    expect(fix.querySelector(".oc-row__step-label[data-full-text-tooltip]")).not.toBeNull();
    expect(retry.className).not.toContain("ui-btn--secondary");
    // The fix first, then Retry.
    expect(fix.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.querySelectorAll(".ui-btn--secondary")).toHaveLength(1);
  });

  it("keeps Retry the button when nothing else clears the error (#7874)", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: { t1: erroredState("t1", "SSH session closed by peer") },
    });
    await renderModal();
    const retry = tunnelRows()[0].querySelector<HTMLElement>("[data-testid='oc-row-retry']")!;
    expect(retry.className).toContain("ui-btn--secondary");
  });

  it("says when its target refuses while it runs", async () => {
    useAppStore.setState({
      tunnels: [tunnelConfig("t1", "expose-web")],
      tunnelStates: {
        t1: {
          tunnelId: "t1",
          status: "connected",
          stats: {
            bytesSent: 0,
            bytesReceived: 0,
            activeConnections: 0,
            totalConnections: 3,
            refused: 3,
            lastRefusedMs: new Date(2026, 10, 26, 14, 20).getTime(),
          },
        },
      },
    });
    await renderModal();
    expect(tunnelRows()[0].textContent).toContain(
      "example.com:80 refused the connection. Last: 14:20, 3 times."
    );
    // #8499: an amber "Failing" chip with its row's triangle, never a green "Running";
    // its fix is the button and Stop the quiet one.
    const chip = tunnelRows()[0].querySelector<HTMLElement>(".oc-row__state")!;
    expect(chip.getAttribute("data-state")).toBe("failing");
    expect(chip.textContent).toBe("Failing");
    expect(chip.querySelector("[data-icon=warning]")).not.toBeNull();
    expect(tunnelRows()[0].querySelectorAll(".ui-btn--secondary")).toHaveLength(1);
    expect(
      tunnelRows()[0].querySelector<HTMLElement>("[data-testid='oc-service-t1-next-edit']")!
        .className
    ).toContain("ui-btn--secondary");
  });
});
