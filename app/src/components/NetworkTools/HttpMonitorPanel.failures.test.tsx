/**
 * #8434: every failed monitor action names itself ("The new monitor could not
 * be saved", "… could not be started / stopped / paused / resumed"), says one
 * plain sentence read with the tools' classifier, keeps the raw text behind
 * Details and offers Retry (or Edit URL when the URL is the problem). A form
 * action's failure sits above the form's actions and scrolls into view; Run on
 * is the editor's first row.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import {
  networkHttpMonitorList,
  networkHttpMonitorPause,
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
const scrolled = vi.fn();

async function flush() {
  for (let i = 0; i < 4; i++) {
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
const heading = () =>
  q("http-monitor-error")?.querySelector(".network-error__heading")?.textContent;
const text = () => q("http-monitor-error")?.querySelector(".network-error__text")?.textContent;

async function click(testId: string) {
  await act(async () => {
    (q(testId) as HTMLButtonElement).click();
  });
  await flush();
}

function saved(running: boolean, paused = false): HttpMonitorState {
  return {
    config: {
      id: "mon-1",
      url: "https://shop.example/health",
      intervalMs: 30_000,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 10_000,
      name: "Shop",
    },
    running,
    paused,
    lastResult: null,
  } as unknown as HttpMonitorState;
}

async function render(list: HttpMonitorState[] = []) {
  vi.mocked(networkHttpMonitorList).mockResolvedValue(list);
  await act(async () => {
    root.render(withTooltip(<HttpMonitorPanel />));
  });
  await flush();
}

async function fillUrl(url = "https://example.com") {
  act(() => setInputValue(q("http-monitor-url") as HTMLInputElement, url));
  await flush();
}

describe("HttpMonitorPanel — one failure per action (#8434)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
    useMonitorEditRequest.getState().clear();
    useMonitorShowRequest.getState().clear();
    Element.prototype.scrollIntoView = scrolled;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("names a failed new monitor as not saved, with plain text, Details and Retry", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce({
      code: "timeout",
      message: "request timed out after 10000 ms",
    });
    await render();
    await fillUrl();
    await click("http-monitor-start");

    expect(heading()).toBe("The new monitor could not be saved");
    expect(text()).toBe("The host did not answer in time. Check that it is up, then try again.");
    expect(q("http-monitor-error-details")?.textContent).toContain(
      "request timed out after 10000 ms"
    );
    // In view where it was pressed: the pinned footer's status row (#9934).
    expect(q("http-monitor-page-note")?.contains(q("http-monitor-error"))).toBe(true);
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest" });

    // Retry runs the same save again; on success the notice goes.
    await click("http-monitor-error-retry");
    expect(networkHttpMonitorStart).toHaveBeenCalledTimes(2);
    expect(q("http-monitor-error")).toBeNull();
  });

  it("offers Edit URL when the URL's host name is not found", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce(
      "DNS resolution failed for “nowhere.invalid”: no such host"
    );
    await render();
    await fillUrl("https://nowhere.invalid");
    await click("http-monitor-start");

    expect(text()).toBe("The host name in the URL was not found. Check its spelling.");
    expect(q("http-monitor-error-retry")).toBeNull();
    await click("http-monitor-error-field");
    expect(document.activeElement).toBe(q("http-monitor-url"));
  });

  it("shows an unrecognised failure's own words, with Retry and no Details", async () => {
    vi.mocked(networkHttpMonitorStart).mockRejectedValueOnce("agent returned no result");
    await render();
    await fillUrl();
    await click("http-monitor-start");

    expect(text()).toBe("agent returned no result");
    expect(q("http-monitor-error-details")).toBeNull();
    expect(q("http-monitor-error-retry")).not.toBeNull();
  });

  it("names a failed edit as changes not saved", async () => {
    vi.mocked(networkHttpMonitorUpdate).mockRejectedValueOnce("Host unreachable: no route");
    await render([saved(false)]);
    await act(async () => useMonitorEditRequest.getState().request("mon-1"));
    await flush();
    await click("http-monitor-save");

    expect(q("http-monitor-error")?.getAttribute("data-action")).toBe("save");
    expect(heading()).toBe("The changes could not be saved");
  });

  it("names a saved edit that could not start as not started", async () => {
    vi.mocked(networkHttpMonitorResume).mockRejectedValueOnce("Host unreachable: no route");
    await render([saved(false)]);
    await act(async () => useMonitorEditRequest.getState().request("mon-1"));
    await flush();
    await click("http-monitor-start");

    expect(networkHttpMonitorUpdate).toHaveBeenCalledTimes(1);
    expect(heading()).toBe("The monitor could not be started");
  });

  it("names a failed pause under the open monitor's header, and Retry pauses again", async () => {
    vi.mocked(networkHttpMonitorPause).mockRejectedValueOnce("boom");
    useMonitorShowRequest.getState().request("mon-1");
    await render([saved(true)]);
    await click("http-monitor-pause");

    expect(heading()).toBe("The monitor could not be paused");
    expect(q("http-monitor-editor")).toBeNull();
    await click("http-monitor-error-retry");
    expect(networkHttpMonitorPause).toHaveBeenCalledTimes(2);
    expect(q("http-monitor-error")).toBeNull();
  });

  it("names a failed resume", async () => {
    vi.mocked(networkHttpMonitorResume).mockRejectedValueOnce("boom");
    useMonitorShowRequest.getState().request("mon-1");
    await render([saved(true, true)]);
    await click("http-monitor-resume");

    expect(heading()).toBe("The monitor could not be resumed");
  });
});

describe("HttpMonitorPanel — Run on placement (#8434)", () => {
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

  it("puts Run on first, under the form's heading, as every tool shows it", async () => {
    await render();
    const runOn = q("http-monitor-runon")!;
    // The shell heads the form (#9934); Run on is its first field.
    expect(q("http-monitor-editor")!.firstElementChild).toBe(runOn);
    expect(runOn.className).toBe("network-panel__runon");
    expect(runOn.querySelector('[data-testid="http-monitor-run-location"]')).not.toBeNull();
    expect(runOn.querySelector(".network-panel__runon-label")?.textContent).toBe("Run on");
    expect(
      container.querySelector(".network-panel__form [data-testid='http-monitor-run-location']")
    ).toBeNull();
  });
});
