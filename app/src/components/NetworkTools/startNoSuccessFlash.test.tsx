/**
 * A network tool's Start never flashes "success" (#6886).
 *
 * Start only begins a run: the click resolves when the backend accepted (or
 * refused) the task, not when the run succeeded. The shared Button used to
 * flash its success state on that resolve, so a port scan that ended in "Host
 * name not found" showed a green Start next to the red error. The results, or
 * the error panel, are the feedback; Start stays in its resting look.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkPingStart, networkPortScan, onScanError } from "@/services/networkApi";
import { PingPanel } from "./PingPanel";
import { PortScannerPanel } from "./PortScannerPanel";

vi.mock("@/services/networkApi", () => ({
  networkPingStart: vi.fn(() => Promise.resolve("task-1")),
  networkPingStop: vi.fn(() => Promise.resolve()),
  onPingResult: vi.fn(() => Promise.resolve(() => {})),
  onPingComplete: vi.fn(() => Promise.resolve(() => {})),
  onPingError: vi.fn(() => Promise.resolve(() => {})),
  networkPortScan: vi.fn(() => Promise.resolve("task-1")),
  networkPortScanCancel: vi.fn(() => Promise.resolve()),
  onScanResult: vi.fn(() => Promise.resolve(() => {})),
  onScanProgress: vi.fn(() => Promise.resolve(() => {})),
  onScanComplete: vi.fn(() => Promise.resolve(() => {})),
  onScanError: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

const HERE = dirname(fileURLToPath(import.meta.url));

/** The panels whose primary button starts a run, sends or refreshes. */
const START_BUTTON_FILES = [
  "PingPanel.tsx",
  "PingSweepPanel.tsx",
  "PortScannerPanel.tsx",
  "DnsLookupPanel.tsx",
  "TraceroutePanel.tsx",
  "WolPanel.tsx",
  "OpenPortsPanel.tsx",
  "HttpMonitorEditor.tsx",
];

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function click(testId: string) {
  await act(async () => {
    container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)!.click();
  });
  await flush();
  await flush();
}

function hasSuccessFlash(testId: string): boolean {
  const btn = container.querySelector(`[data-testid="${testId}"]`);
  expect(btn, testId).not.toBeNull();
  return btn!.classList.contains("ui-btn--success");
}

describe("network tool Start never flashes success (#6886)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("port scan: a refused start shows the error and a resting Start", async () => {
    vi.mocked(networkPortScan).mockRejectedValueOnce(new Error("Host name not found"));
    await act(async () => {
      root.render(<PortScannerPanel prefillHost="does-not-exist.invalid" />);
    });
    await click("port-scanner-run");

    expect(container.querySelector('[data-testid="port-scanner-error"]')).not.toBeNull();
    expect(hasSuccessFlash("port-scanner-run")).toBe(false);
  });

  it("port scan: a run that fails after starting leaves Start resting", async () => {
    await act(async () => {
      root.render(<PortScannerPanel prefillHost="does-not-exist.invalid" />);
    });
    await click("port-scanner-run");

    const errorCb = vi.mocked(onScanError).mock.calls[0][0];
    await act(async () => {
      errorCb({ taskId: "task-1", error: "Host name not found" });
    });
    await flush();

    expect(container.textContent).toContain("Host name not found");
    expect(hasSuccessFlash("port-scanner-run")).toBe(false);
  });

  it("ping: a refused start shows no success state on Start", async () => {
    vi.mocked(networkPingStart).mockRejectedValueOnce(new Error("Host name not found"));
    await act(async () => {
      root.render(<PingPanel prefillHost="does-not-exist.invalid" />);
    });
    await click("ping-start");

    expect(hasSuccessFlash("ping-start")).toBe(false);
  });

  it.each(START_BUTTON_FILES)("%s turns the success flash off on its primary", (file) => {
    const src = readFileSync(join(HERE, file), "utf8");
    const primaries = [...src.matchAll(/<Button\s+variant="primary"[\s\S]*?\n\s*>/g)].map(
      (m) => m[0]
    );
    const async = primaries.filter((p) => /pendingLabel=/.test(p));
    expect(async.length, `async primary buttons in ${file}`).toBeGreaterThan(0);
    for (const p of async) expect(p).toContain("successFlash={false}");
  });
});
