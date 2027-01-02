import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import {
  automationSectionOpen,
  useAutomationSections,
} from "@/components/AutomationSidebar/automationSections";
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { ScheduleRunResult, ScheduleView } from "@/types/schedule";
import { openMenu } from "@/test/automationRowMenu";
import { ScheduleStatus } from "./ScheduleStatus";

setupSettingsRegion();

function view(id: string, enabled: boolean, running = false): ScheduleView {
  return {
    id,
    name: id,
    action: { kind: "automation", automationId: "wf" },
    targets: { kind: "connections", connectionIds: ["c"] },
    rule: { kind: "interval", everyMinutes: 5 },
    missedRuns: "skip",
    enabled,
    running,
    createdAt: "",
    updatedAt: "",
  };
}

/** ISO time `days` from today at `hour`:00, local time. */
function at(days: number, hour: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

function result(outcome: ScheduleRunResult["outcome"], when: string, more = {}): ScheduleRunResult {
  return { at: when, startedAt: when, outcome, ...more };
}

describe("ScheduleStatus", () => {
  let container: HTMLDivElement;
  let root: Root;
  const pill = () => container.querySelector<HTMLButtonElement>('[data-testid="schedule-status"]');
  const render = () => act(() => root.render(withTooltip(<ScheduleStatus />)));

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationSections.setState(useAutomationSections.getInitialState());
  });

  it("renders nothing while no schedule is enabled", () => {
    useAppStore.setState({ schedules: [view("a", false)] });
    render();
    expect(pill()).toBeNull();
  });

  it("counts the enabled schedules and flags a running one", () => {
    useAppStore.setState({ schedules: [view("a", true), view("b", true, true), view("c", false)] });
    render();
    expect(pill()!.textContent).toBe("2 schedules on · running");
  });

  it("says paused under the global pause", () => {
    useAppStore.setState({ schedules: [view("a", true)], schedulesPaused: true });
    render();
    expect(pill()!.textContent).toBe("Schedules paused");
  });

  it.each([
    ["another view", { sidebarView: "connections", sidebarCollapsed: false }],
    ["a closed sidebar", { sidebarView: "automations", sidebarCollapsed: true }],
    ["Automations already open", { sidebarView: "automations", sidebarCollapsed: false }],
  ] as const)("opens the Schedules section of Automations from %s (#5818)", (_name, before) => {
    useAppStore.setState({ schedules: [view("a", true)], ...before });
    render();
    // A click opens the chip's menu (#10266); Show all schedules opens the section.
    openMenu("schedule-status");
    act(() => document.querySelector<HTMLElement>('[data-testid="schedule-status-open"]')!.click());
    // Never closes the sidebar it leads to.
    const { sidebarView, sidebarCollapsed } = useAppStore.getState();
    expect({ sidebarView, sidebarCollapsed }).toEqual({
      sidebarView: "automations",
      sidebarCollapsed: false,
    });
    expect(automationSectionOpen("schedules")).toBe(true);
  });

  describe("what runs next and what went wrong (#8586)", () => {
    const said = () => pill()!.getAttribute("aria-label")!;

    it("names the earliest next run of the schedules that are on, with its target", () => {
      useAppStore.setState({
        schedules: [
          { ...view("Later", true), nextRunAt: at(1, 5) },
          { ...view("Clean up every night", true), nextRunAt: at(1, 2) },
          // Off: its next run is not the chip's.
          { ...view("Off one", false), nextRunAt: at(0, 0) },
        ],
      });
      render();
      expect(said()).toMatch(
        /^2 schedules on\. Next: “Clean up every night” tomorrow 02:00 on .+\. /u
      );
      expect(said()).not.toContain("Later");
      // The short visible label stays.
      expect(pill()!.textContent).toBe("2 schedules on");
    });

    it("names the schedule whose run failed, with the failure glyph, not amber", () => {
      useAppStore.setState({
        schedules: [
          {
            ...view("Copy to the archive", true),
            lastResult: result("failed", at(0, 1), { message: "Connection refused" }),
          },
        ],
      });
      render();
      expect(said()).toContain("Failed: “Copy to the archive” today 01:00.");
      expect(pill()!.textContent).toBe("1 failed · 1 schedule on");
      expect(pill()!.querySelector('[data-icon="failure"]')).not.toBeNull();
      expect(pill()!.querySelector(".attention-mark--error")).not.toBeNull();
      expect(pill()!.querySelector('[data-icon="warning"]')).toBeNull();
      expect(pill()!.classList.contains("status-bar__item--warning")).toBe(false);
    });

    it("names the schedule whose run was missed, with the warning triangle", () => {
      const due = at(0, 2);
      useAppStore.setState({
        schedules: [
          {
            ...view("Clean up every night", true),
            lastResult: result("skipped", at(0, 3), { missedDueAt: due }),
          },
        ],
      });
      render();
      expect(said()).toContain("Missed: “Clean up every night” today 02:00.");
      expect(pill()!.querySelector('[data-icon="warning"]')).not.toBeNull();
      expect(pill()!.querySelector('[data-icon="failure"]')).toBeNull();
    });

    it("lists a failure before a missed run", () => {
      useAppStore.setState({
        schedules: [
          {
            ...view("Missed one", true),
            lastResult: result("skipped", at(0, 3), { missedDueAt: at(0, 2) }),
          },
          { ...view("Failed one", true), lastResult: result("failed", at(0, 1)) },
        ],
      });
      render();
      expect(said().indexOf("Failed: “Failed one”")).toBeLessThan(
        said().indexOf("Missed: “Missed one”")
      );
      // A failure among them: the failure glyph alone.
      expect(pill()!.querySelector('[data-icon="warning"]')).toBeNull();
    });

    it("names no next run and no glyph under the global pause", () => {
      useAppStore.setState({
        schedules: [{ ...view("Nightly", true), nextRunAt: at(1, 2) }],
        schedulesPaused: true,
      });
      render();
      expect(said()).toMatch(/^Schedules paused\. All schedules are paused/u);
      expect(said()).not.toContain("Next:");
      expect(pill()!.querySelector("[data-icon]")).toBeNull();
    });
  });
});
