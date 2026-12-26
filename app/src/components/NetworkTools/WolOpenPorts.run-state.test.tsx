/**
 * Wake-on-LAN and Open ports report their run to their tab like every network
 * tool (#8438): running, then done or failed. WoL confirms a sent packet with
 * the shared success status line.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkOpenPorts, networkWolSend, networkWolDevicesList } from "@/services/networkApi";
import { withTooltip } from "@/test/tooltip";
import { NetworkToolTabContext } from "./networkToolTab";
import { useNetworkToolRunStates } from "./networkToolRunState";
import { WolPanel } from "./WolPanel";
import { OpenPortsPanel } from "./OpenPortsPanel";
import type { OpenPortsListing } from "@/types/network";

vi.mock("@/services/networkApi", () => ({
  networkWolSend: vi.fn(() => Promise.resolve()),
  networkWolDevicesList: vi.fn(() => Promise.resolve([])),
  networkWolDeviceSave: vi.fn(() => Promise.resolve()),
  networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
  networkOpenPorts: vi.fn(() => Promise.resolve({ ports: [], partial: null })),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./NetworkToolHistory", () => ({ NetworkToolHistory: () => null }));

let container: HTMLDivElement;
let root: Root;

const runState = () => useNetworkToolRunStates.getState().states["tab-1"];
const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderInTab(panel: React.ReactNode) {
  await act(async () => {
    root.render(
      withTooltip(
        <NetworkToolTabContext.Provider value="tab-1">{panel}</NetworkToolTabContext.Provider>
      )
    );
  });
  await flush();
}

async function typeMac(value: string) {
  const input = q("wol-mac") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
      input,
      value
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function send() {
  await act(async () => {
    (q("wol-send") as HTMLButtonElement).click();
  });
  await flush();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useNetworkToolRunStates.setState({ states: {} });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("WolPanel run state (#8438)", () => {
  it("shows no mark before a send", async () => {
    await renderInTab(<WolPanel />);
    expect(runState()).toBeUndefined();
  });

  it("marks the tab running while sending, then done with a neutral sent line (#8818)", async () => {
    let resolveSend: () => void = () => {};
    vi.mocked(networkWolSend).mockImplementationOnce(
      () => new Promise<void>((resolve) => (resolveSend = resolve))
    );
    await renderInTab(<WolPanel />);
    await typeMac("AA:BB:CC:DD:EE:FF");
    await send();
    expect(runState()).toBe("running");

    await act(async () => resolveSend());
    await flush();
    expect(runState()).toBe("done");
    const sent = q("wol-sent")!;
    expect(sent.classList.contains("ui-inline-status")).toBe(true);
    expect(sent.getAttribute("data-kind")).toBe("info");
    expect(sent.querySelector("svg.ui-inline-status__icon")).not.toBeNull();
    expect(sent.textContent).toBe(
      "Packet sent to AA:BB:CC:DD:EE:FF. Wake-on-LAN gets no reply, so the device may take a minute to start."
    );
    expect(container.querySelector(".network-panel__info")).toBeNull();
  });

  it("marks the tab failed when the send fails", async () => {
    vi.mocked(networkWolSend).mockRejectedValueOnce(new Error("Network is unreachable"));
    await renderInTab(<WolPanel />);
    await typeMac("AA:BB:CC:DD:EE:FF");
    await send();
    expect(runState()).toBe("failed");
    expect(q("wol-sent")).toBeNull();
  });

  it("marks the tab failed when waking a saved device fails", async () => {
    vi.mocked(networkWolDevicesList).mockResolvedValueOnce([
      { id: "d1", name: "NAS", mac: "11:22:33:44:55:66", broadcast: "255.255.255.255", port: 9 },
    ]);
    vi.mocked(networkWolSend).mockRejectedValueOnce(new Error("network down"));
    await renderInTab(<WolPanel />);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Wake NAS"]')!.click();
    });
    await flush();
    expect(runState()).toBe("failed");
  });

  it("leaves no mark behind once its tab closes", async () => {
    await renderInTab(<WolPanel />);
    await typeMac("AA:BB:CC:DD:EE:FF");
    await send();
    expect(runState()).toBe("done");
    act(() => root.render(<div />));
    expect(runState()).toBeUndefined();
  });
});

describe("OpenPortsPanel run state (#8438)", () => {
  it("marks the tab running while the first listing loads, then done", async () => {
    let resolveList: (v: OpenPortsListing) => void = () => {};
    vi.mocked(networkOpenPorts).mockImplementationOnce(
      () => new Promise((resolve) => (resolveList = resolve))
    );
    await renderInTab(<OpenPortsPanel />);
    expect(runState()).toBe("running");

    await act(async () => resolveList({ ports: [], partial: null }));
    await flush();
    expect(runState()).toBe("done");
  });

  it("marks the tab failed when the listing fails", async () => {
    vi.mocked(networkOpenPorts).mockRejectedValueOnce(
      new Error("Permission denied reading the socket table")
    );
    await renderInTab(<OpenPortsPanel />);
    expect(runState()).toBe("failed");
  });
});
