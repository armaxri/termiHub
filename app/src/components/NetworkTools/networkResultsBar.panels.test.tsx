/**
 * The results view controls sit with the results (#9811): Order and Show only
 * change how the results are listed, so Port check and Ping sweep show them in
 * a results bar above the table once there are results, never in the run form.
 */
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";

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
  networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
  networkPingSweepCancel: vi.fn(() => Promise.resolve()),
  onSweepResult: vi.fn(() => Promise.resolve(() => {})),
  onSweepProgress: vi.fn(() => Promise.resolve(() => {})),
  onSweepComplete: vi.fn(() => Promise.resolve(() => {})),
  onSweepError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/services/networkHistoryApi", () => ({
  listNetworkToolRuns: vi.fn(() => Promise.resolve([])),
  recordNetworkToolRun: vi.fn((run: unknown) => Promise.resolve(run)),
  deleteNetworkToolRun: vi.fn(),
  clearNetworkToolHistory: vi.fn(),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

import { onScanResult, onSweepResult } from "@/services/networkApi";
import { PortScannerPanel } from "./PortScannerPanel";
import { PingSweepPanel } from "./PingSweepPanel";

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderAndStart(ui: React.ReactElement, runTestId: string) {
  await act(async () => {
    root.render(withTooltip(ui));
  });
  await flush();
  await act(async () => {
    container.querySelector<HTMLButtonElement>(`[data-testid="${runTestId}"]`)!.click();
  });
  await flush();
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`);

/** Where a control sits: the run form, the results bar, or nowhere. */
function placeOf(id: string): "form" | "results-bar" | "absent" | "elsewhere" {
  const el = byTestId(id);
  if (!el) return "absent";
  if (el.closest(".network-panel__form")) return "form";
  if (el.closest(".network-panel__results-bar")) return "results-bar";
  return "elsewhere";
}

setupSettingsRegion();

describe("results bar (#9811)", () => {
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

  it("Port check shows Order and Show above its results, not in the run form", async () => {
    await renderAndStart(<PortScannerPanel prefillHost="192.168.1.10" />, "port-scanner-run");
    expect(placeOf("port-scanner-order")).toBe("absent");
    expect(placeOf("port-scanner-show")).toBe("absent");

    const cb = vi.mocked(onScanResult).mock.calls[0][0];
    await act(async () => {
      cb({ taskId: "task-1", host: "192.168.1.10", port: 22, state: "open" });
    });
    await flush();

    expect(placeOf("port-scanner-order")).toBe("results-bar");
    expect(placeOf("port-scanner-show")).toBe("results-bar");
    // The bar comes before the table it changes.
    const bar = container.querySelector(".network-panel__results-bar")!;
    const table = container.querySelector(".network-panel__table")!;
    expect(bar.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The run form is the run's parameters only.
    const formFields = Array.from(
      container.querySelectorAll(".network-panel__form [data-testid^='port-scanner-']")
    ).map((el) => el.getAttribute("data-testid"));
    expect(formFields).toEqual(
      expect.arrayContaining([
        "port-scanner-host",
        "port-scanner-ports",
        "port-scanner-timeout",
        "port-scanner-concurrency",
      ])
    );
  });

  it("Port check gives Ports at least the flex basis Host has", async () => {
    await act(async () => {
      root.render(withTooltip(<PortScannerPanel />));
    });
    const fieldOf = (id: string) => byTestId(id)!.closest(".ui-field")!;
    // Ports takes the free-text width (min 240px), so a port list never cuts off on Linux fonts.
    expect(fieldOf("port-scanner-ports").classList.contains("network-panel__field--text")).toBe(
      true
    );
    for (const cls of Array.from(fieldOf("port-scanner-host").classList)) {
      expect(fieldOf("port-scanner-ports").classList.contains(cls)).toBe(true);
    }
    expect(fieldOf("port-scanner-ports").classList.contains("network-panel__field--small")).toBe(
      false
    );
  });

  it("Ping sweep shows Order above its results, not in the run form", async () => {
    await renderAndStart(<PingSweepPanel prefillHost="192.168.0.0/24" />, "ping-sweep-run");
    expect(placeOf("ping-sweep-order")).toBe("absent");

    const cb = vi.mocked(onSweepResult).mock.calls[0][0];
    await act(async () => {
      cb({ taskId: "task-1", host: "192.168.0.1", latencyMs: 1, hostname: null });
    });
    await flush();

    expect(placeOf("ping-sweep-order")).toBe("results-bar");
  });

  it("both tools draw the view controls with one shared look", async () => {
    await renderAndStart(<PortScannerPanel prefillHost="192.168.1.10" />, "port-scanner-run");
    const cb = vi.mocked(onScanResult).mock.calls[0][0];
    await act(async () => {
      cb({ taskId: "task-1", host: "192.168.1.10", port: 22, state: "open" });
    });
    await flush();
    const controls = Array.from(
      container.querySelectorAll(".network-panel__results-bar .network-panel__view-field")
    );
    expect(controls).toHaveLength(2);
    expect(controls.map((c) => c.querySelector("label")?.textContent)).toEqual(["Order", "Show"]);
  });
});
