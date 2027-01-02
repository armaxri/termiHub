/**
 * #10266: the Schedules chip is a menu like the Automations chip beside it:
 * the schedules that need a look (each shows its row), what runs next, Pause
 * all / Resume all, and Show all schedules.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { openMenu } from "@/test/automationRowMenu";
import { flushAsync } from "@/test/flushAsync";
import { seedConnectionsRegion, setupConnectionsRegion } from "@/test/connectionsHarness";
import {
  automationSectionOpen,
  useAutomationSectionOpen,
  useAutomationSections,
} from "@/components/AutomationSidebar/automationSections";
import { SchedulesSection } from "@/components/Schedules/SchedulesSection";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import { ScheduleStatus } from "./ScheduleStatus";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn() }));
vi.mock("@/services/scheduleApi", async (original) => ({
  ...(await original<typeof import("@/services/scheduleApi")>()),
  previewScheduleNextRun: vi.fn(() => Promise.resolve(null)),
}));

setupConnectionsRegion();

function view(id: string, name: string, over: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id,
    name,
    action: { kind: "automation", automationId: "wf" },
    targets: { kind: "connections", connectionIds: ["c1"] },
    rule: { kind: "interval", everyMinutes: 5 },
    missedRuns: "skip",
    enabled: true,
    confirmedAt: "2026-10-01T00:00:00Z",
    running: false,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

/** ISO time `days` from today at `hour`:00, local time. */
function at(days: number, hour: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

function result(outcome: ScheduleRunResult["outcome"], more = {}): ScheduleRunResult {
  const when = at(0, 1);
  return { at: when, startedAt: when, outcome, ...more };
}

const FAILED = view("archive", "Copy to the archive", { lastResult: result("failed") });
const MISSED = view("nightly", "Clean up every night", {
  lastResult: result("skipped", { missedDueAt: at(0, 2) }),
  nextRunAt: at(1, 2),
});
// Its automation was deleted: it cannot start.
const BLOCKED = view("gone", "Deploy keys", { action: { kind: "automation", automationId: "x" } });

/** The Automations sidebar's Schedules section, open or closed as the store says. */
function Section() {
  const open = useAutomationSectionOpen("schedules");
  const setOpen = useAutomationSections((s) => s.setSchedulesOpen);
  return <SchedulesSection collapse={{ expanded: open, onChange: setOpen }} />;
}

describe("ScheduleStatus menu (#10266)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const item = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const setSchedulesPaused = vi.fn(() => Promise.resolve());

  async function render(schedules: ScheduleView[], paused = false, withSection = false) {
    act(() => {
      useAppStore.setState({
        schedules,
        schedulesPaused: paused,
        setSchedulesPaused,
        automations: [
          {
            id: "wf",
            name: "Backup",
            tags: [],
            steps: [],
            triggers: [],
            createdAt: "",
            updatedAt: "",
          },
        ],
      } as never);
    });
    await act(async () =>
      root.render(
        withTooltip(
          <>
            <ScheduleStatus />
            {withSection && <Section />}
          </>
        )
      )
    );
    await flushAsync();
  }

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    setSchedulesPaused.mockClear();
    seedConnectionsRegion({
      connections: [{ id: "c1", name: "Build Box", config: {} as never, folderId: null }],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationSections.setState(useAutomationSections.getInitialState());
  });

  it("lists the schedules that need a look, failures first, then the blocked and missed ones", async () => {
    await render([MISSED, BLOCKED, FAILED]);
    openMenu("schedule-status");
    const menu = item("schedule-status-menu")!;
    const shows = [...menu.querySelectorAll<HTMLElement>('[data-testid^="schedule-status-show-"]')];
    expect(shows.map((s) => s.textContent)).toEqual([
      "Show “Copy to the archive” (failed)",
      "Show “Deploy keys” (blocked)",
      "Show “Clean up every night” (missed)",
    ]);
    expect(shows.map((s) => s.dataset.testid)).toEqual([
      "schedule-status-show-archive",
      "schedule-status-show-gone",
      "schedule-status-show-nightly",
    ]);
  });

  it("names what runs next, then offers Pause all and Show all", async () => {
    await render([MISSED]);
    openMenu("schedule-status");
    const menu = item("schedule-status-menu")!;
    expect(item("schedule-status-next")!.textContent).toMatch(
      /^Next: “Clean up every night” tomorrow 02:00 on Build Box$/u
    );
    expect(item("schedule-status-pause")!.textContent).toBe("Pause all schedules");
    expect(item("schedule-status-open")!.textContent).toBe("Show all schedules");
    // The order: concerns, next, then the actions.
    const text = menu.textContent!;
    expect(text.indexOf("Show “Clean")).toBeLessThan(text.indexOf("Next:"));
    expect(text.indexOf("Next:")).toBeLessThan(text.indexOf("Pause all"));
    expect(text.indexOf("Pause all")).toBeLessThan(text.indexOf("Show all"));
  });

  it("pauses every schedule from the chip, and resumes them under the pause", async () => {
    await render([view("a", "A")]);
    openMenu("schedule-status");
    expect(item("schedule-status-next")).toBeNull();
    act(() => item("schedule-status-pause")!.click());
    await flushAsync();
    expect(setSchedulesPaused).toHaveBeenCalledWith(true);

    await render([view("a", "A", { nextRunAt: at(1, 2) })], true);
    openMenu("schedule-status");
    // Under the pause nothing runs next.
    expect(item("schedule-status-next")).toBeNull();
    expect(item("schedule-status-pause")!.textContent).toBe("Resume all schedules");
    act(() => item("schedule-status-pause")!.click());
    await flushAsync();
    expect(setSchedulesPaused).toHaveBeenCalledWith(false);
  });

  it("says what a click does in its tooltip and accessible name", async () => {
    await render([FAILED]);
    expect(item("schedule-status")!.getAttribute("aria-label")).toMatch(
      /Click to show the schedule that needs a look, pause or resume them\.$/u
    );
    expect(item("schedule-status")!.getAttribute("aria-haspopup")).toBe("menu");
  });

  it("reveals and focuses a failed schedule in a closed Schedules section", async () => {
    useAppStore.setState({ sidebarView: "connections", sidebarCollapsed: false });
    await render([view("ok", "Fine"), MISSED, FAILED], false, true);
    expect(automationSectionOpen("schedules")).toBe(false);
    expect(item("schedule-item-archive")).toBeNull();

    openMenu("schedule-status");
    await act(async () => item("schedule-status-show-archive")!.click());
    // The row takes the focus once the closing menu lets go of it.
    await act(async () => {
      for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r));
    });

    expect(useAppStore.getState().sidebarView).toBe("automations");
    expect(automationSectionOpen("schedules")).toBe(true);
    const row = item("schedule-item-archive")!;
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(useAutomationSections.getState().scheduleReveal).toBeNull();
  });

  it("shows the sidebar when it was hidden", async () => {
    useAppStore.setState({
      layoutConfig: { ...useAppStore.getState().layoutConfig, sidebarVisible: false },
    });
    await render([FAILED]);
    openMenu("schedule-status");
    act(() => item("schedule-status-show-archive")!.click());
    expect(useAppStore.getState().layoutConfig.sidebarVisible).toBe(true);
    expect(useAppStore.getState().sidebarView).toBe("automations");
  });
});
