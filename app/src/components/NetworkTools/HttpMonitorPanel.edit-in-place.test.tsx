/**
 * #6343: a saved monitor is edited in place. "Edit" on the open monitor's
 * header (or on its sidebar row) loads it into the form, titled "Edit <name>"; Save keeps it
 * stopped, Save and start starts it, and a running one has one "Save and
 * restart". The update keeps its id, so its checks stay.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorResume,
  networkHttpMonitorStart,
  networkHttpMonitorUpdate,
} from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorEditRequest } from "./monitorEditRequest";
import { useMonitorShowRequest } from "./monitorShowRequest";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() =>
    Promise.resolve({ monitorId: "mon-new", started: true, reason: null })
  ),
  networkHttpMonitorUpdate: vi.fn(() => Promise.resolve()),
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: vi.fn(() => Promise.resolve()),
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: vi.fn(() => Promise.resolve()),
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 3; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const input = (testId: string) => q(testId) as HTMLInputElement;
async function click(testId: string) {
  await act(async () => {
    (q(testId) as HTMLButtonElement).click();
  });
  await flush();
}

function saved(running: boolean): HttpMonitorState {
  return {
    config: {
      id: "mon-1",
      url: "https://shop.example/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: "Shop",
      description: "Shop health",
    },
    running,
    paused: false,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

/** "Edit" on its sidebar row: the page loads it into the form. */
async function edit(id = "mon-1") {
  await act(async () => useMonitorEditRequest.getState().request(id));
  await flush();
}

async function render(list: HttpMonitorState[]) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

describe("HttpMonitorPanel — edit a saved monitor in place (#6343)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useMonitorEditRequest.getState().clear();
    useMonitorShowRequest.getState().clear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("loads a stopped monitor into the form, titled by its name", async () => {
    await render([saved(false)]);
    await edit();
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    expect(input("http-monitor-url").value).toBe("https://shop.example/health");
    expect(input("http-monitor-name").value).toBe("Shop");
    expect(input("http-monitor-description").value).toBe("Shop health");
    expect(q("http-monitor-save")?.textContent).toContain("Save");
    expect(q("http-monitor-start")?.textContent).toContain("Save and start");
    expect(q("http-monitor-edit-cancel")).not.toBeNull();
  });

  it("saves the changes under the same id and keeps it stopped", async () => {
    await render([saved(false)]);
    await edit();
    act(() => setInputValue(input("http-monitor-name"), "Shop front"));
    await flush();
    await click("http-monitor-save");
    expect(networkHttpMonitorUpdate).toHaveBeenCalledWith(
      "mon-1",
      "https://shop.example/health",
      30_000,
      "GET",
      200,
      10_000,
      { kind: "thisComputer" },
      false,
      "Shop front",
      "Shop health"
    );
    expect(networkHttpMonitorStart).not.toHaveBeenCalled();
    expect(networkHttpMonitorResume).not.toHaveBeenCalled();
    expect(q("http-monitor-saved")?.textContent).toContain("Saved “Shop front”.");
    // The form folds and the edited monitor is in view (#7955): no blank New
    // monitor form with a Save and start that would make another one.
    expect(q("http-monitor-editor")).toBeNull();
    expect(q("http-monitor-start")).toBeNull();
    expect(q("http-monitor-new")).toBeNull();
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");
    // New monitor, behind its button, is a blank draft.
    await act(async () => useMonitorShowRequest.getState().requestNew());
    await flush();
    expect(q("http-monitor-page-title")?.textContent).toBe("New monitor");
    expect(input("http-monitor-name").value).toBe("");
  });

  it("Edit on the open monitor's header loads it into the form (#7955)", async () => {
    await render([saved(false)]);
    await act(async () => useMonitorShowRequest.getState().request("mon-1"));
    await flush();
    await click("http-monitor-edit");
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    await click("http-monitor-save");
    expect(q("http-monitor-editor")).toBeNull();
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");
  });

  it("starts a stopped one with Save and start", async () => {
    await render([saved(false)]);
    // The backend lists it running once resumed; the line reads that (#6696).
    vi.mocked(networkHttpMonitorResume).mockImplementationOnce(async () => {
      vi.mocked(networkHttpMonitorList).mockResolvedValue([saved(true)]);
    });
    await edit();
    await click("http-monitor-start");
    expect(networkHttpMonitorUpdate).toHaveBeenCalledTimes(1);
    expect(networkHttpMonitorResume).toHaveBeenCalledWith("mon-1");
    expect(q("http-monitor-saved")?.textContent).toContain("Saved and started “Shop”.");
  });

  it("offers one Save and restart for a running one", async () => {
    await render([saved(true)]);
    await edit();
    expect(q("http-monitor-save")).toBeNull();
    expect(q("http-monitor-start")?.textContent).toContain("Save and restart");
    await click("http-monitor-start");
    expect(networkHttpMonitorUpdate).toHaveBeenCalledTimes(1);
    // The backend restarts it; the page does not start it again.
    expect(networkHttpMonitorResume).not.toHaveBeenCalled();
    expect(q("http-monitor-saved")?.textContent).toContain("Saved and restarted “Shop”.");
  });

  it("Cancel leaves the monitor unchanged and the form new again", async () => {
    await render([saved(false)]);
    await edit();
    await click("http-monitor-edit-cancel");
    expect(networkHttpMonitorUpdate).not.toHaveBeenCalled();
    expect(q("http-monitor-page-title")?.textContent).toBe("New monitor");
    expect(input("http-monitor-url").value).toBe("https://");
  });

  it("takes an Edit asked for from the sidebar", async () => {
    useMonitorEditRequest.getState().request("mon-1");
    await render([saved(false)]);
    expect(q("http-monitor-page-title")?.textContent).toBe("Shop");
    expect(useMonitorEditRequest.getState().editId).toBeNull();
  });
});
