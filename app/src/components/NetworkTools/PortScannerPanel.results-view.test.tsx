/**
 * Tests for the port scanner's results view (#6834): the Open only / All
 * filter and its defaults, the footer still counting every result, a tone and
 * icon per state, the filtered tooltip, the service column and the per-host
 * open count.
 */
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import type { PortState } from "@/types/network";

vi.mock("@/services/storage", async () => {
  const actual = await vi.importActual<typeof import("@/services/storage")>("@/services/storage");
  return { ...actual, saveSettings: vi.fn(() => Promise.resolve()) };
});

vi.mock("@/services/networkApi", () => ({
  networkPortScan: vi.fn(() => Promise.resolve("task-1")),
  networkPortScanCancel: vi.fn(() => Promise.resolve()),
  onScanResult: vi.fn(() => Promise.resolve(() => {})),
  onScanProgress: vi.fn(() => Promise.resolve(() => {})),
  onScanComplete: vi.fn(() => Promise.resolve(() => {})),
  onScanError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { onScanComplete, onScanResult } from "@/services/networkApi";
import { PortScannerPanel } from "./PortScannerPanel";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function start(host: string) {
  await act(async () => {
    root.render(withTooltip(<PortScannerPanel prefillHost={host} />));
  });
  await flush();
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="port-scanner-run"]')!.click();
  });
  await flush();
}

async function emit(host: string, port: number, state: PortState) {
  const cb = vi.mocked(onScanResult).mock.calls[0][0];
  await act(async () => {
    cb({ taskId: "task-1", host, port, state });
  });
  await flush();
}

async function complete(open: number, closed: number, filtered: number) {
  const cb = vi.mocked(onScanComplete).mock.calls[0][0];
  await act(async () => {
    cb({
      taskId: "task-1",
      summary: { total: open + closed + filtered, open, closed, filtered, elapsedMs: 1200 },
    });
  });
  await flush();
}

const rows = () => Array.from(container.querySelectorAll('[data-testid^="port-scanner-result-"]'));
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
const showValue = () => byTestId("port-scanner-show")?.textContent ?? "";

setupSettingsRegion();

describe("PortScannerPanel — results view (#6834)", () => {
  beforeEach(() => {
    seedSettings({});
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows only open ports for a CIDR scan, and the footer still counts all", async () => {
    await start("10.0.0.0/28");
    // Show sits with the results (#9811): there once the first one is in.
    expect(byTestId("port-scanner-show")).toBeNull();
    await emit("10.0.0.1", 22, "open");
    expect(showValue()).toContain("Open only");
    await emit("10.0.0.1", 80, "closed");
    await emit("10.0.0.2", 22, "filtered");
    await emit("10.0.0.2", 3306, "open");
    await complete(2, 1, 1);

    expect(rows()).toHaveLength(2);
    expect(byTestId("port-scanner-hidden")?.textContent).toContain(
      "2 closed or filtered results hidden"
    );
    const footer = byTestId("port-scanner-footer")?.textContent ?? "";
    expect(footer).toContain("Scanned 4 ports");
    expect(footer).toContain("2 open, 1 closed, 1 filtered");
  });

  it("shows every result after Show all", async () => {
    await start("10.0.0.0/28");
    await emit("10.0.0.1", 22, "open");
    await emit("10.0.0.1", 80, "closed");

    await act(async () => {
      byTestId("port-scanner-show-all")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();

    expect(rows()).toHaveLength(2);
    expect(showValue()).toContain("All");
    expect(byTestId("port-scanner-hidden")).toBeNull();
  });

  it("says so when a range scan finds no open port", async () => {
    await start("10.0.0.0/28");
    await emit("10.0.0.1", 22, "closed");
    await complete(0, 1, 0);

    expect(rows()).toHaveLength(0);
    expect(byTestId("port-scanner-hidden")?.textContent).toContain("No open ports.");
  });

  it("shows every result for a single host", async () => {
    await start("10.0.0.1");
    await emit("10.0.0.1", 22, "open");
    expect(showValue()).toContain("All");
    await emit("10.0.0.1", 80, "closed");
    await emit("10.0.0.1", 443, "filtered");

    expect(rows()).toHaveLength(3);
    expect(byTestId("port-scanner-hidden")).toBeNull();
  });

  it("gives each state its own tone and icon, and names the service", async () => {
    await start("10.0.0.1");
    await emit("10.0.0.1", 22, "open");
    await emit("10.0.0.1", 5432, "closed");
    await emit("10.0.0.1", 8443, "filtered");

    const states = rows().map((r) => r.querySelector(".network-result-state")!);
    expect(states.map((s) => s.getAttribute("data-state"))).toEqual(["open", "closed", "filtered"]);
    expect(states.map((s) => s.className)).toEqual([
      "network-result-state network-result-state--success",
      "network-result-state network-result-state--neutral",
      "network-result-state network-result-state--warning",
    ]);
    // Distinct icon shapes, so the states read apart without colour.
    const icons = states.map((s) => s.querySelector("svg")!.getAttribute("class"));
    expect(new Set(icons).size).toBe(3);
    expect(states.map((s) => s.textContent)).toEqual(["open", "closed", "filtered"]);

    const services = rows().map((r) => r.querySelectorAll("td")[1].textContent);
    expect(services).toEqual(["ssh", "postgres", "https-alt"]);
    const headers = Array.from(container.querySelectorAll("th")).map((th) => th.textContent);
    // The last, visually hidden header names the row actions column (#6833).
    expect(headers).toEqual(["Port", "Service", "State", "Latency", "Actions"]);
  });

  it("explains filtered next to the results", async () => {
    await start("10.0.0.1");
    await emit("10.0.0.1", 443, "filtered");

    expect(byTestId("port-scanner-note")?.textContent).toContain(
      "Filtered means no answer: a firewall probably drops it."
    );
  });

  it("shows a dash for a port with no well-known service", async () => {
    await start("10.0.0.1");
    await emit("10.0.0.1", 49152, "open");

    expect(rows()[0].querySelectorAll("td")[1].textContent).toBe("—");
  });

  it("groups a multi-host scan by host with each host's open count", async () => {
    await start("10.0.0.0/28");
    await emit("10.0.0.1", 80, "closed");
    await act(async () => {
      byTestId("port-scanner-show-all")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await emit("10.0.0.2", 22, "open");
    await emit("10.0.0.2", 80, "open");
    await emit("10.0.0.1", 22, "open");

    const counts = Array.from(
      container.querySelectorAll('[data-testid="port-scanner-host-open"]')
    ).map((c) => c.textContent);
    // Address order: 10.0.0.1 first (1 open), then 10.0.0.2 (2 open).
    expect(counts).toEqual(["1 open", "2 open"]);
    expect(rows().map((r) => r.querySelector(".port-scan__host--repeat") !== null)).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(rows().map((r) => r.querySelectorAll("td")[1].textContent)).toEqual([
      "22",
      "80",
      "22",
      "80",
    ]);
  });
});
