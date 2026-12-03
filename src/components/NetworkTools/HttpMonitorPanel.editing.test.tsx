/**
 * #6341: the HTTP monitor page has one editing meaning. Its form is always a
 * "New monitor" draft with one "Save and start", like the services' editors;
 * a saved monitor is started, stopped and deleted from its own entry, and the
 * displayed monitor's Stop sits with its checks, not beside the form's action.
 * After a save the form is a blank draft again and says what was saved.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList, networkHttpMonitorStart } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { withTooltip } from "@/test/tooltip";

vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: vi.fn(() => Promise.resolve("mon-1")),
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
  await act(async () => {
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const input = (testId: string) => q(testId) as HTMLInputElement;

const SAVED: HttpMonitorState = {
  config: {
    id: "mon-1",
    url: "https://example.com/health",
    intervalMs: 30_000,
    method: "GET",
    expectedStatus: 200,
    timeoutMs: 10_000,
    name: "Shop",
    description: "Shop health",
  },
  running: true,
  paused: false,
  lastResult: null,
} as unknown as HttpMonitorState;

async function render() {
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

async function saveAndStart() {
  act(() => setInputValue(input("http-monitor-url"), "https://example.com/health"));
  act(() => setInputValue(input("http-monitor-name"), "Shop"));
  act(() => setInputValue(input("http-monitor-description"), "Shop health"));
  await flush();
  vi.mocked(networkHttpMonitorList).mockResolvedValue([SAVED]);
  await act(async () => {
    (q("http-monitor-start") as HTMLButtonElement).click();
  });
  await flush();
  await flush();
}

describe("HttpMonitorPanel — one editing meaning (#6341)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.mocked(networkHttpMonitorList).mockResolvedValue([]);
    vi.mocked(networkHttpMonitorStart).mockClear();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("titles the form as a new monitor and saves it with one 'Save and start'", async () => {
    await render();
    expect(q("http-monitor-form-title")?.textContent).toBe("New monitor");
    expect(q("http-monitor-start")?.textContent).toContain("Save and start");
    // The form's action is part of the form, not the page header.
    expect(q("http-monitor-editor")?.contains(q("http-monitor-start"))).toBe(true);
  });

  it("empties the draft after a save and says what was saved", async () => {
    await render();
    await saveAndStart();
    expect(networkHttpMonitorStart).toHaveBeenCalledTimes(1);
    expect(input("http-monitor-name").value).toBe("");
    expect(input("http-monitor-description").value).toBe("");
    expect(input("http-monitor-url").value).toBe("https://");
    expect(q("http-monitor-saved")?.textContent).toContain("Saved and started “Shop”");
    expect(q("http-monitor-form-title")?.textContent).toBe("New monitor");
  });

  it("offers one Start per saved monitor: the form never doubles as its Start", async () => {
    await render();
    await saveAndStart();
    // The displayed monitor's Stop sits with its checks, outside the form.
    const stop = q("http-monitor-stop");
    expect(stop).not.toBeNull();
    expect(q("http-monitor-editor")?.contains(stop)).toBe(false);
    expect(q("http-monitor-displayed-title")?.textContent).toContain("Shop");
    // Nothing labelled a bare "Start" besides the saved entry's own.
    const starts = [...container.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Start"
    );
    expect(starts).toHaveLength(0);
  });

  it("shows an empty state, not an empty axis, before a check has a response time", async () => {
    await render();
    await saveAndStart();
    expect(q("http-monitor-chart-empty")?.textContent).toContain("No checks yet");
  });
});
