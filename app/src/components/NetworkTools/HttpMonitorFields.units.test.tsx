/**
 * #8341: the monitor form says its times in milliseconds, as every network
 * tool does ("Every (ms)", "Timeout (ms)"), with the value in words under each,
 * and a saved monitor's times go back unchanged. Its description's hint says
 * where the description shows: the row's tooltip.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import type { HttpMonitorState } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { HttpMonitorFields } from "./HttpMonitorFields";
import {
  MONITOR_DESCRIPTION_HINT,
  NEW_DRAFT,
  draftArgs,
  draftErrors,
  draftFromMonitor,
  msInWords,
} from "./httpMonitorDraft";
import { THIS_COMPUTER } from "@/utils/runLocation";

vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const NO_ERRORS = { url: null, interval: null, timeout: null, status: null, valid: true };

function render() {
  act(() =>
    root.render(
      withTooltip(
        <HttpMonitorFields
          draft={NEW_DRAFT}
          onChange={vi.fn()}
          errors={NO_ERRORS}
          agents={[]}
          onUrlLeft={vi.fn()}
        />
      )
    )
  );
}

/** The label of the field whose control is `id`. */
const labelOf = (id: string) =>
  container.querySelector(`label[for="${id}"]`)?.textContent?.trim() ?? "";

describe("HttpMonitorFields — units and hints (#8341)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("labels its times in milliseconds, as the network tools do", () => {
    render();
    expect(labelOf("http-monitor-interval")).toContain("Interval (ms)");
    expect(labelOf("http-monitor-timeout")).toContain("Timeout (ms)");
    expect(container.textContent).not.toMatch(/\((?:s|secs?)\)/);
    const interval = container.querySelector<HTMLInputElement>(
      '[data-testid="http-monitor-interval"]'
    );
    expect(interval?.value).toBe("30000");
    // The value in words, so 30000 is not read as 30 000 seconds.
    expect(container.textContent).toContain("= 30 s");
    expect(container.textContent).toContain("= 10 s");
  });

  it("says the description shows when hovering the row, not under its name", () => {
    render();
    expect(container.textContent).toContain(MONITOR_DESCRIPTION_HINT);
    expect(MONITOR_DESCRIPTION_HINT).toBe("Shown when you hover the monitor in the sidebar.");
    expect(container.textContent).not.toContain("under the name");
  });
});

describe("the draft's times (#8341)", () => {
  const saved = {
    config: {
      id: "m",
      url: "https://m.example/",
      intervalMs: 1_500,
      method: "GET",
      expectedStatus: 200,
      timeoutMs: 750,
    },
    running: true,
    paused: false,
  } as HttpMonitorState;

  it("keeps a saved monitor's stored milliseconds exactly", () => {
    const draft = draftFromMonitor(saved);
    expect(draft.intervalMs).toBe(1_500);
    expect(draft.timeoutMs).toBe(750);
    const [, intervalMs, , , timeoutMs] = draftArgs(draft, THIS_COMPUTER);
    expect([intervalMs, timeoutMs]).toEqual([1_500, 750]);
  });

  it("starts a new monitor every 30 s with a 10 s timeout", () => {
    const [, intervalMs, , , timeoutMs] = draftArgs(
      { ...NEW_DRAFT, url: "https://x.example/" },
      THIS_COMPUTER
    );
    expect([intervalMs, timeoutMs]).toEqual([30_000, 10_000]);
  });

  it("refuses an interval under a second, as the backend would clamp it", () => {
    expect(draftErrors({ ...NEW_DRAFT, intervalMs: 500 }, false).interval).not.toBeNull();
    expect(draftErrors({ ...NEW_DRAFT, intervalMs: 1_000 }, false).interval).toBeNull();
  });

  it.each([
    [750, "= 750 ms"],
    [1_500, "= 1.5 s"],
    [30_000, "= 30 s"],
    [90_000, "= 1.5 min"],
    [7_200_000, "= 2 h"],
    ["", undefined],
    [0, undefined],
  ] as const)("%s ms reads %s", (ms, said) => {
    expect(msInWords(ms)).toBe(said);
  });
});
