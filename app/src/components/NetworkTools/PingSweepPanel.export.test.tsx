/**
 * Export and state-cell tests for the Ping Sweep panel (#8339).
 *
 * Ping sweep offers Export like every other network tool's results table, and
 * its Status column draws the shared result-state badge (the same icon and
 * tone as Port check's "open"), never a bare word.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { saveExportFile } from "@/services/api";
import { onSweepResult } from "@/services/networkApi";
import { PingSweepPanel } from "./PingSweepPanel";

vi.mock("@/services/networkApi", () => ({
  networkPingSweep: vi.fn(() => Promise.resolve("task-1")),
  networkPingSweepCancel: vi.fn(() => Promise.resolve()),
  onSweepResult: vi.fn(() => Promise.resolve(() => {})),
  onSweepProgress: vi.fn(() => Promise.resolve(() => {})),
  onSweepComplete: vi.fn(() => Promise.resolve(() => {})),
  onSweepError: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  saveExportFile: vi.fn(),
}));

const mockedSave = vi.mocked(save);
const mockedSaveExportFile = vi.mocked(saveExportFile);

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function exportBtn(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>('[data-testid="ping-sweep-export"]')!;
}

async function startWithResults() {
  await act(async () => {
    root.render(<PingSweepPanel prefillHost="10.0.0.0/30" />);
  });
  expect(exportBtn().disabled).toBe(true);
  await act(async () => {
    container.querySelector<HTMLButtonElement>('[data-testid="ping-sweep-run"]')!.click();
  });
  await flush();
  const cb = vi.mocked(onSweepResult).mock.calls[0][0];
  await act(async () => {
    cb({ taskId: "task-1", host: "10.0.0.2", latencyMs: 7, hostname: "nas.local" });
    cb({ taskId: "task-1", host: "10.0.0.1", latencyMs: 3, hostname: null });
  });
  await flush();
}

describe("PingSweepPanel — export and status", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("disables Export until there are responders, then writes CSV in the shown order", async () => {
    await startWithResults();
    expect(exportBtn().disabled).toBe(false);
    expect(exportBtn().textContent).toContain("Export");

    mockedSave.mockResolvedValue("/tmp/ping-sweep.csv");
    await act(async () => {
      exportBtn().click();
    });
    await flush();

    expect(mockedSave).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "ping-sweep-10.0.0.0_30.csv" })
    );
    expect(mockedSaveExportFile).toHaveBeenCalledWith(
      "/tmp/ping-sweep.csv",
      "host,hostname,latency_ms\n10.0.0.1,,3\n10.0.0.2,nas.local,7\n",
      { private: false, plainText: true }
    );
  });

  it("places Export beside Copy, before it, like the other tools", async () => {
    await startWithResults();
    const ids = [...container.querySelectorAll(".network-panel__actions--run [data-testid]")].map(
      (el) => el.getAttribute("data-testid")
    );
    expect(ids.indexOf("ping-sweep-export")).toBe(ids.indexOf("ping-sweep-copy") - 1);
  });

  it("draws each responder's status with the shared answered state", async () => {
    await startWithResults();
    const states = [...container.querySelectorAll('[data-testid^="ping-sweep-result-"]')].map(
      (row) => row.querySelector(".network-result-state")
    );
    expect(states).toHaveLength(2);
    for (const state of states) {
      expect(state?.getAttribute("data-state")).toBe("up");
      expect(state?.className).toBe("network-result-state network-result-state--success");
      expect(state?.querySelector("svg.network-result-state__icon")).not.toBeNull();
      expect(state?.textContent).toBe("up");
    }
  });
});
