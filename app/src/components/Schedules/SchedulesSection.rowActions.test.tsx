/**
 * A schedule row's Run now…, Stop, Duplicate and reason line (#9551): the
 * shared row menu, stop path and `RowReasonLine` of the automation rows.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { chooseFrom } from "@/test/automationEditorHarness";
import { openMenu } from "@/test/automationRowMenu";
import { flushAsync } from "@/test/flushAsync";
import { offReasonOf } from "@/test/offReason";
import { useAppStore } from "@/store/appStore";
import { registerScheduledRunStop } from "@/store/scheduledRunStops";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import { withTooltip } from "@/test/tooltip";
import type { ScheduleView } from "@/types/schedule";
import { SchedulesSection } from "./SchedulesSection";
import { freezeDate } from "@/test/frozenDate";

freezeDate();

vi.mock("@/services/scheduleApi", async (original) => ({
  ...(await original<typeof import("@/services/scheduleApi")>()),
  previewScheduleNextRun: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));

setupConnectionsRegion();

let container: HTMLDivElement;
let root: Root;
const query = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

function view(over: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: "s1",
    name: "Nightly",
    action: { kind: "automation", automationId: "wf-1" },
    targets: { kind: "connections", connectionIds: ["c1"] },
    rule: { kind: "interval", everyMinutes: 15 },
    missedRuns: "skip",
    enabled: true,
    confirmedAt: "x",
    running: false,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

const failed = (message: string) => ({
  at: new Date().toISOString(),
  outcome: "failed" as const,
  message,
});

let runScheduleNow: ReturnType<typeof vi.fn>;
let duplicateSchedule: ReturnType<typeof vi.fn>;
let openScheduleEditor: ReturnType<typeof vi.fn>;

async function render(schedules: ScheduleView[]) {
  act(() => {
    useAppStore.setState({
      schedules,
      automations: [
        {
          id: "wf-1",
          name: "Backup",
          tags: [],
          steps: [],
          triggers: [],
          createdAt: "",
          updatedAt: "",
        },
      ],
      runScheduleNow,
      duplicateSchedule,
      openScheduleEditor,
    } as never);
  });
  await act(async () => root.render(withTooltip(<SchedulesSection />)));
  await flushAsync();
}

/** The labels of the row menu's items, in order. */
function menuLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].map(
    (item) => item.textContent?.trim() ?? ""
  );
}

describe("SchedulesSection row actions (#9551)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    runScheduleNow = vi.fn(() => Promise.resolve());
    duplicateSchedule = vi.fn(() => Promise.resolve(null));
    openScheduleEditor = vi.fn();
    seedConnectionsRegion({
      connections: [{ id: "c1", name: "web-1", config: {} as never, folderId: null }],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("leads the menu with Run now…, which asks and then runs it on its targets", async () => {
    await render([view()]);
    openMenu("schedule-more-s1");
    await flushAsync();
    expect(menuLabels()[0]).toBe("Run now…");
    act(() => query("schedule-menu-run-now-s1")!.click());
    await flushAsync();
    const dialog = query("schedule-run-now-confirm")!;
    expect(dialog.textContent).toContain("Run “Nightly” now?");
    expect(dialog.textContent).toContain("It runs “Backup” on web-1 now");
    expect(runScheduleNow).not.toHaveBeenCalled();
    await act(async () => query("schedule-run-now-confirm-confirm")!.click());
    await flushAsync();
    expect(runScheduleNow).toHaveBeenCalledWith("s1");
  });

  it("keeps Run now… off, with the reason, while it is blocked", async () => {
    await render([view({ targets: { kind: "connections", connectionIds: ["gone"] } })]);
    openMenu("schedule-more-s1");
    await flushAsync();
    const run = query("schedule-menu-run-now-s1")!;
    expect(run.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(run)).toMatch(/its connections were deleted/);
  });

  it("offers Stop first while it runs, through the run's own stop", async () => {
    await render([view({ running: true })]);
    openMenu("schedule-more-s1");
    await flushAsync();
    expect(menuLabels()[0]).toMatch(/^Stop/);
    expect(query("schedule-menu-run-now-s1")).toBeNull();
    // Nothing of it runs in this window yet: Stop says why it is off.
    const off = query("schedule-menu-stop-s1")!;
    expect(off.getAttribute("aria-disabled")).toBe("true");
    act(() => root.unmount());
    root = createRoot(container);

    const stop = vi.fn();
    const unregister = registerScheduledRunStop("s1", stop);
    try {
      await render([view({ running: true })]);
      await chooseFrom("schedule-more-s1", "schedule-menu-stop-s1");
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it("duplicates it from its menu", async () => {
    await render([view()]);
    await chooseFrom("schedule-more-s1", "schedule-menu-duplicate-s1");
    expect(duplicateSchedule).toHaveBeenCalledWith("s1");
  });

  it("says under a failed schedule why, with Edit, Run now… and History", async () => {
    await render([view({ lastResult: failed("web-1: disk full") })]);
    const line = query("schedule-reason-s1")!;
    expect(line.textContent).toContain("Last run failed. web-1: disk full");
    expect(line.getAttribute("data-state")).toBe("error");
    expect([...line.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Edit",
      "Run now…",
      "History",
    ]);
    // The row's description says the sentence first; the tooltip does not repeat it.
    const description = query("schedule-item-s1")!.getAttribute("aria-description")!;
    expect(description.split("\n")[0]).toBe("Last run failed. web-1: disk full");
    expect(description).not.toContain("Last run failed: web-1");
    act(() => query("schedule-reason-step-edit-s1")!.click());
    expect(openScheduleEditor).toHaveBeenCalledWith({ scheduleId: "s1" });
  });

  it("says under a skipped schedule how its last run went, with Run now… and History", async () => {
    await render([
      view({
        lastResult: {
          at: new Date().toISOString(),
          outcome: "skipped",
          message: "Skipped: no terminal was open",
        },
      }),
    ]);
    const line = query("schedule-reason-s1")!;
    expect(line.textContent).toContain("Last run skipped: no terminal was open");
    expect(line.getAttribute("data-state")).toBe("warning");
    expect([...line.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Run now…",
      "History",
    ]);
  });

  it("asks before the reason line's Run now… runs it, as the menu's does (#10265)", async () => {
    await render([
      view({
        lastResult: {
          at: new Date().toISOString(),
          outcome: "skipped",
          missedDueAt: new Date().toISOString(),
          message: "termiHub was closed or the computer was asleep",
        },
      }),
    ]);
    act(() => query("schedule-reason-step-runNow-s1")!.click());
    await flushAsync();
    expect(query("schedule-run-now-confirm")!.textContent).toContain("Run “Nightly” now?");
    expect(runScheduleNow).not.toHaveBeenCalled();
    await act(async () => query("schedule-run-now-confirm-confirm")!.click());
    await flushAsync();
    expect(runScheduleNow).toHaveBeenCalledWith("s1");
  });

  it("offers no Run now… under a blocked schedule (#10265)", async () => {
    await render([
      view({
        targets: { kind: "connections", connectionIds: ["gone"] },
        lastResult: failed("web-1: disk full"),
      }),
    ]);
    expect(query("schedule-reason-s1")).not.toBeNull();
    expect(query("schedule-reason-step-runNow-s1")).toBeNull();
  });

  it("says under a blocked schedule why, leading with Choose a connection", async () => {
    await render([view({ targets: { kind: "connections", connectionIds: ["gone"] } })]);
    const line = query("schedule-reason-s1")!;
    expect(line.textContent).toContain("Blocked · its connections were deleted.");
    act(() => query("schedule-reason-step-repair-s1")!.click());
    expect(openScheduleEditor).toHaveBeenCalledWith({
      scheduleId: "s1",
      startAtConnections: true,
    });
  });

  it("draws no reason line under a healthy or a running schedule", async () => {
    await render([
      view(),
      view({ id: "s2", running: true, lastResult: failed("web-1: disk full") }),
    ]);
    expect(query("schedule-reason-s1")).toBeNull();
    expect(query("schedule-reason-s2")).toBeNull();
  });
});
