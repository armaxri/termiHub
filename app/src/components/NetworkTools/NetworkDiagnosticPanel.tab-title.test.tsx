/**
 * A network tool run retitles its tab after the target, and typing marks the
 * tab as holding input so a quick action does not take it over (#6832).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import type { NetworkDiagnosticMeta, NetworkTool } from "@/types/terminal";
import { NetworkDiagnosticPanel } from "./NetworkDiagnosticPanel";

vi.mock("@/services/networkApi", () => {
  const unlisten = () => {};
  const onEvent = () => Promise.resolve(unlisten);
  return {
    networkPingStart: vi.fn(() => Promise.resolve("task-1")),
    networkPingStop: vi.fn(() => Promise.resolve()),
    onPingResult: vi.fn(onEvent),
    onPingComplete: vi.fn(onEvent),
    onPingError: vi.fn(onEvent),
    networkTraceroute: vi.fn(() => Promise.resolve("task-1")),
    networkTracerouteCancel: vi.fn(() => Promise.resolve()),
    onTracerouteHop: vi.fn(onEvent),
    onTracerouteComplete: vi.fn(onEvent),
    onTracerouteError: vi.fn(onEvent),
    networkPortScan: vi.fn(() => Promise.resolve("task-1")),
    networkPortScanCancel: vi.fn(() => Promise.resolve()),
    onScanResult: vi.fn(onEvent),
    onScanProgress: vi.fn(onEvent),
    onScanComplete: vi.fn(onEvent),
    onScanError: vi.fn(onEvent),
    networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
    networkPingSweepCancel: vi.fn(() => Promise.resolve()),
    onSweepResult: vi.fn(onEvent),
    onSweepProgress: vi.fn(onEvent),
    onSweepComplete: vi.fn(onEvent),
    onSweepError: vi.fn(onEvent),
    networkDnsLookup: vi.fn(() => Promise.resolve({ records: [], queryMs: 1 })),
    networkWolSend: vi.fn(() => Promise.resolve()),
    networkWolDevicesList: vi.fn(() => Promise.resolve([])),
    networkWolDeviceSave: vi.fn(() => Promise.resolve()),
    networkWolDeviceDelete: vi.fn(() => Promise.resolve()),
    networkHttpMonitorStart: vi.fn(() =>
      Promise.resolve({ monitorId: "mon-1", started: true, reason: null })
    ),
    networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
    networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
    networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
    networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
    networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
    onHttpMonitorCheck: vi.fn(onEvent),
    onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
  };
});

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));
vi.mock("./NetworkToolRunLocation", () => ({ NetworkToolRunLocation: () => <div /> }));

let container: HTMLDivElement;
let root: Root;
const markRun = vi.fn();
const setEdited = vi.fn();

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function render(tool: NetworkTool, isVisible = true) {
  await act(async () => {
    root.render(
      withTooltip(
        <NetworkDiagnosticPanel
          tabId="tab-1"
          meta={{ tool } as NetworkDiagnosticMeta}
          isVisible={isVisible}
        />
      )
    );
  });
  await flush();
}

function setValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function fillAndSubmit(inputTestId: string, formTestId: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`[data-testid="${inputTestId}"]`)!;
  await act(async () => setValue(input, value));
  await flush();
  const form = container.querySelector<HTMLFormElement>(`[data-testid="${formTestId}"]`)!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();
}

describe("network tool tab title and idle state (#6832)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ markNetworkToolRun: markRun, setNetworkToolEdited: setEdited });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("a ping run names its host", async () => {
    await render("ping");
    await fillAndSubmit("ping-host", "ping-panel", "db1.example.com");
    expect(markRun).toHaveBeenCalledWith("tab-1", "db1.example.com", undefined);
  });

  it("a traceroute run names its host", async () => {
    await render("traceroute");
    await fillAndSubmit("traceroute-host", "traceroute-panel", "gateway");
    expect(markRun).toHaveBeenCalledWith("tab-1", "gateway", undefined);
  });

  it("a DNS lookup names its name and record type", async () => {
    await render("dns-lookup");
    await fillAndSubmit("dns-hostname", "dns-lookup-panel", "example.com");
    expect(markRun).toHaveBeenCalledWith("tab-1", "example.com", "A");
  });

  it("typing marks the tab edited, and hiding the tab keeps it so (#6871)", async () => {
    await render("ping");
    const input = container.querySelector<HTMLInputElement>('[data-testid="ping-host"]')!;
    await act(async () => setValue(input, "db"));
    expect(setEdited).toHaveBeenCalledWith("tab-1", true);

    setEdited.mockClear();
    await render("ping", false);
    expect(setEdited).not.toHaveBeenCalled();
  });
});
