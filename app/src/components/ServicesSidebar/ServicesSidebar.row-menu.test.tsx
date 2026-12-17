/**
 * The one row menu of a Services row (#7908): right-click, "…" and Shift+F10
 * show the same items, F2 renames in place and Delete deletes.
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
import { expectOneRowMenu, keyDown, pressOnRow, renameField, typeIn } from "@/test/rowMenuContract";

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
  tunnel = makeTunnel("tun-1", "My Tunnel")
) {
  (useAppStore as unknown as { setState: (p: Record<string, unknown>) => void }).setState({
    embeddedServers: [],
    embeddedServerStates: {},
    tunnels: [tunnel],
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

const row = () => document.querySelector<HTMLElement>('[data-testid="tunnel-item-tun-1"]')!;

describe("Services — one row menu (#7908)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("opens the same menu by right-click, … and Shift+F10, in the shared words", async () => {
    seedStore(vi.fn(() => Promise.resolve()));
    await renderSidebar();
    const entries = expectOneRowMenu(row()).map((e) => e.replace(/(Space|Enter|F2|Delete)$/, ""));
    expect(entries).toEqual(expect.arrayContaining(["Edit…", "Rename", "Duplicate", "Delete…"]));
    expect(entries.indexOf("Rename")).toBe(entries.indexOf("Edit…") + 1);
  });

  it("renames in place with F2, keeping everything else", async () => {
    const saveTunnel = vi.fn((_c: TunnelConfig) => Promise.resolve());
    seedStore(saveTunnel);
    await renderSidebar();
    pressOnRow(row(), "F2");
    typeIn(renameField()!, "DB tunnel");
    keyDown(renameField()!, "Enter");
    await flush();
    expect(saveTunnel).toHaveBeenCalledWith({
      ...makeTunnel("tun-1", "My Tunnel"),
      name: "DB tunnel",
    });
  });

  it("deletes with the Delete key through the shared confirmation", async () => {
    seedStore(vi.fn(() => Promise.resolve()));
    await renderSidebar();
    pressOnRow(row(), "Delete");
    await flush();
    expect(document.querySelector('[data-testid="confirm-delete-dialog"]')).not.toBeNull();
  });
});
