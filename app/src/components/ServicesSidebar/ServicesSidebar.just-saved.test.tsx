/**
 * The service just saved from its editor shows the one shared just-saved mark
 * (#8029, #7954) on its row, and only for a moment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { TunnelConfig } from "@/types/tunnel";
import { TooltipProvider } from "@/components/ui";
import { ServicesSidebar } from "./ServicesSidebar";
import { ROW_JUST_SAVED_MS } from "@/components/ui/rowState";
import { markRowSaved, serviceItemKey } from "@/store/savedRows";

const toastSuccess = vi.fn();
const toastError = vi.fn();

vi.mock("@/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui")>("@/components/ui");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
      info: vi.fn(),
      loading: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@/store/appStore", () => {
  const state: Record<string, unknown> = {};
  const useAppStore = (selector: (s: Record<string, unknown>) => unknown) => selector(state);
  useAppStore.setState = (patch: Record<string, unknown>) => Object.assign(state, patch);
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

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function seedStore(
  saveTunnel: (config: TunnelConfig) => Promise<void>,
  tunnels = [makeTunnel("tun-1", "My Tunnel"), makeTunnel("tun-2", "Other")]
) {
  (useAppStore as unknown as { setState: (p: Record<string, unknown>) => void }).setState({
    embeddedServers: [],
    embeddedServerStates: {},
    tunnels,
    tunnelStates: {},
    connections: [],
    startTunnel: vi.fn(),
    stopTunnel: vi.fn(),
    reconnectTunnel: vi.fn(),
    saveTunnel,
    deleteTunnel: vi.fn(),
    openTunnelEditorTab: vi.fn(),
  });
}

async function renderSidebar() {
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <ServicesSidebar />
      </TooltipProvider>
    );
  });
  await flush();
}

/** The shared row's box, which carries its states (#8114). */
const rowOf = (id: string) =>
  document
    .querySelector<HTMLElement>(`[data-testid="tunnel-item-${id}"]`)!
    .closest<HTMLElement>(".tree-list-row")!;
const marked = (id: string) => rowOf(id).classList.contains("ui-row--just-saved");

describe("Services — the just-saved row (#8029)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("marks the service the editor saved with the shared mark, then unmarks it", async () => {
    seedStore(vi.fn(() => Promise.resolve()));
    await renderSidebar();
    expect(marked("tun-1")).toBe(false);

    act(() => markRowSaved("services", serviceItemKey("tunnel", "tun-1")));
    expect(marked("tun-1")).toBe(true);
    expect(rowOf("tun-1").getAttribute("data-just-saved")).toBe("true");
    expect(rowOf("tun-1").classList.contains("ui-row--selected")).toBe(false);
    expect(marked("tun-2")).toBe(false);

    act(() => vi.advanceTimersByTime(ROW_JUST_SAVED_MS));
    expect(marked("tun-1")).toBe(false);
  });

  it("does not mark a tunnel for a file server saved with the same id", async () => {
    seedStore(vi.fn(() => Promise.resolve()));
    await renderSidebar();
    act(() => markRowSaved("services", serviceItemKey("fileServer", "tun-1")));
    expect(marked("tun-1")).toBe(false);
  });
});
