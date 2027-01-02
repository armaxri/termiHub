/**
 * #9686: a sidebar monitor row's menu offers Duplicate, as every saved-item
 * list does: a new monitor with the same settings, named "Copy of …", put
 * right after its original.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorReorder,
  networkHttpMonitorStart,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { chooseMenuItem, rightClick } from "@/test/rowMenuContract";
import { NetworkToolsSidebar } from "./NetworkToolsSidebar";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "copy-1", started: true, reason: null })
  ),
  networkHttpMonitorReorder: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

function monitor(id: string, name: string): HttpMonitorState {
  return {
    config: {
      id,
      url: `https://${id}.example/health`,
      intervalMs: 60_000,
      method: "HEAD",
      expectedStatus: 204,
      timeoutMs: 5_000,
      name,
      description: "Checks the shop",
      allowPrivateNetwork: true,
    },
    running: true,
    paused: false,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

let container: HTMLDivElement;
let root: Root;
const flush = () => act(async () => void (await Promise.resolve()));

describe("NetworkToolsSidebar — Duplicate a monitor (#9686)", () => {
  beforeEach(() => {
    useAppStore.setState({ httpMonitors: [] });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    useAppStore.setState({ httpMonitors: [] });
  });

  it("starts a copy with the same settings, named Copy of …, right after its original", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([
      monitor("shop", "Shop"),
      monitor("blog", "Blog"),
    ]);
    await act(async () => {
      root.render(withTooltip(<NetworkToolsSidebar />));
    });
    await flush();
    rightClick(container.querySelector('[data-testid="monitor-row-shop"]')!);
    await flush();
    await act(async () => chooseMenuItem("monitor-menu-duplicate-shop"));
    await flush();
    await flush();

    expect(networkHttpMonitorStart).toHaveBeenCalledWith(
      "https://shop.example/health",
      60_000,
      "HEAD",
      204,
      5_000,
      undefined,
      true,
      "Copy of Shop",
      "Checks the shop"
    );
    expect(networkHttpMonitorReorder).toHaveBeenCalledWith(["shop", "copy-1", "blog"]);
  });
});
