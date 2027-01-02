/**
 * "Save and start" on a monitor set up again edits it in place
 * and starts it (#6347): its id, and so its recorded checks, stay. Nothing is
 * created or deleted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { networkHttpMonitorList } from "@/services/networkApi";
import type { HttpMonitorState } from "@/types/network";
import { withTooltip } from "@/test/tooltip";
import { HttpMonitorPanel } from "./HttpMonitorPanel";
import { useMonitorEditRequest } from "./monitorEditRequest";

const { start, remove, update, resume } = vi.hoisted(() => ({
  start: vi.fn(() => Promise.resolve({ monitorId: "new-1", started: true, reason: null })),
  remove: vi.fn(() => Promise.resolve()),
  update: vi.fn(() => Promise.resolve()),
  resume: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/services/networkApi", () => ({
  networkHttpMonitorStart: start,
  networkHttpMonitorStop: vi.fn(() => Promise.resolve()),
  networkHttpMonitorRemove: remove,
  networkHttpMonitorUpdate: update,
  networkHttpMonitorPause: vi.fn(() => Promise.resolve()),
  networkHttpMonitorResume: resume,
  networkHttpMonitorList: vi.fn(() => Promise.resolve([])),
  onHttpMonitorCheck: vi.fn(() => Promise.resolve(() => {})),
  onHttpMonitorChanged: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/networkHistoryApi", () => ({
  listHttpMonitorChecks: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn() }));
vi.mock("./LatencyChart", () => ({ LatencyChart: () => null }));
vi.mock("@/components/RunLocationSelect", () => ({
  RunLocationSelect: (props: { onChange: (v: object) => void; "data-testid"?: string }) => (
    <button
      type="button"
      data-testid={props["data-testid"]}
      onClick={() => props.onChange({ kind: "thisComputer" })}
    />
  ),
}));

const ODD: HttpMonitorState = {
  config: {
    id: "odd",
    url: "https://status.cloud/",
    intervalMs: 45_000,
    method: "HEAD",
    expectedStatus: 204,
    timeoutMs: 7_000,
    name: "Cloud status",
    description: "The provider's page",
    host: { kind: "cloud" } as never,
  },
  running: false,
  paused: false,
  status: "error",
  reason: "Not started: termiHub cannot read where it runs.",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("save and start (round 2)", () => {
  it("sets it up again in place where chosen, then starts it", async () => {
    vi.mocked(networkHttpMonitorList).mockResolvedValue([ODD]);
    // The backend lists it running once resumed; the line reads that (#6696).
    resume.mockImplementationOnce(async () => {
      vi.mocked(networkHttpMonitorList).mockResolvedValue([{ ...ODD, running: true }]);
    });
    await act(async () => root.render(withTooltip(<HttpMonitorPanel />)));
    await act(async () => {
      await Promise.resolve();
    });
    // "Set it up again" on its sidebar row (#7955).
    await act(async () => useMonitorEditRequest.getState().request("odd", "repair"));
    await act(async () => q("http-monitor-run-location")!.click());
    await act(async () => q("http-monitor-start")!.click());
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    expect(update).toHaveBeenCalledWith(
      "odd",
      "https://status.cloud/",
      45_000,
      "HEAD",
      204,
      7_000,
      { kind: "thisComputer" },
      false,
      "Cloud status",
      "The provider's page"
    );
    expect(resume).toHaveBeenCalledWith("odd");
    // The same monitor: no new one, none deleted.
    expect(start).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    // The page is headed by the open monitor now, with its state (#9934).
    expect(q("http-monitor-page-subtitle")?.textContent).toMatch(/^HTTP monitor · /);
    expect(q("http-monitor-saved")?.textContent).toContain("Saved and started “Cloud status”.");
  });
});
