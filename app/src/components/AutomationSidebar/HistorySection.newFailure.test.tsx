/**
 * #9308: the closed History's "N new failures" opens the History at the newest
 * of them, its row opened and focused, the History narrowed to what failed or
 * warned. The History is narrowed by outcome with the shared "Show only" chips,
 * and runs that ended since it was last open carry the shared "New" mark.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { withTooltip } from "@/test/tooltip";
import { freezeDate } from "@/test/frozenDate";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import {
  showHistoryInSidebar,
  useAutomationSectionOpen,
  useAutomationSections,
} from "./automationSections";
import { HistorySection } from "./HistorySection";

freezeDate();

const at = (minute: number) => `2026-06-10T09:${String(minute).padStart(2, "0")}:00Z`;

function run(id: string, minute: number, overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id,
    automationId: "a1",
    automationName: "Deploy",
    startedAt: at(minute),
    endedAt: at(minute),
    status: "completed",
    stepsCompleted: 3,
    total: 3,
    targetLabel: "prod-1",
    origin: "manual",
    ...overrides,
  };
}

const failedRun = (id: string, minute: number, overrides: Partial<AutomationRun> = {}) =>
  run(id, minute, {
    status: "failed",
    stepsCompleted: 1,
    failedStepIndex: 1,
    error: "timed out",
    ...overrides,
  });

/** Newest first, as the store holds them. */
const RUNS: AutomationRun[] = [
  run("newest", 50),
  run("stopped", 40, { status: "cancelled", stepsCompleted: 1 }),
  failedRun("fail-new", 30, { automationId: "a2", automationName: "Rotate logs" }),
  run("ok-old", 20),
  failedRun("fail-old", 10),
];

function History() {
  const automationId = useAutomationSections((s) => s.historyAutomationId);
  const setAutomationId = useAutomationSections((s) => s.setHistoryAutomationId);
  const open = useAutomationSectionOpen("history");
  const setOpen = useAutomationSections((s) => s.setHistoryOpen);
  return (
    <HistorySection
      automationId={automationId}
      onFilterChange={setAutomationId}
      collapse={{ expanded: open, onChange: setOpen }}
    />
  );
}

let container: HTMLDivElement;
let root: Root;

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const toggle = (id: string) => q(`automation-run-toggle-${id}`);
const shownRuns = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="automation-run-toggle-"]')].map((el) =>
    el.dataset.testid!.replace("automation-run-toggle-", "")
  );
const expandedRuns = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="automation-run-toggle-"]')]
    .filter((el) => el.getAttribute("aria-expanded") === "true")
    .map((el) => el.dataset.testid!.replace("automation-run-toggle-", ""));
const newRuns = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="automation-run-new-"]')].map((el) =>
    el.dataset.testid!.replace("automation-run-new-", "")
  );
const click = (testId: string) => act(() => q(testId)!.click());

function render(runs: AutomationRun[] = RUNS) {
  useAppStore.setState({
    automationRuns: runs,
    loadAutomationRuns: vi.fn(() => Promise.resolve()),
  });
  act(() => root.render(withTooltip(<History />)));
}

const setOpen = (open: boolean) => act(() => useAutomationSections.getState().setHistoryOpen(open));

describe("the History's new failures, outcomes and unseen runs (#9308)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    useAutomationSections.setState(useAutomationSections.getInitialState());
    useAutomationSections.getState().setHistoryOpen(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });

  describe("'N new failures'", () => {
    it("opens the History on what failed or warned, at the newest unseen failure", () => {
      render();
      expect(q("automation-history-last-failed")?.textContent).toBe("2 new failures");
      click("automation-history-last");
      expect(useAutomationSections.getState().historyOutcome).toBe("problems");
      expect(q("automation-history-outcome-problems")?.getAttribute("aria-pressed")).toBe("true");
      expect(shownRuns()).toEqual(["fail-new", "fail-old"]);
      expect(expandedRuns()).toEqual(["fail-new"]);
      expect(document.activeElement).toBe(toggle("fail-new"));
    });

    it("leads past a failure seen before, to the newest one since", () => {
      useAutomationSections.setState({ historySeenAt: at(15) });
      render([run("newest", 50), failedRun("fail-old", 10), failedRun("fail-new", 30)]);
      expect(q("automation-history-last-failed")?.textContent).toBe("1 new failure");
      click("automation-history-last");
      expect(expandedRuns()).toEqual(["fail-new"]);
    });

    it("clears a filter on another automation that would hide the failure", () => {
      useAutomationSections.setState({ historyAutomationId: "a1" });
      render();
      click("automation-history-last");
      expect(useAutomationSections.getState().historyAutomationId).toBeNull();
      expect(document.activeElement).toBe(toggle("fail-new"));
    });

    it("only opens the History when nothing failed", () => {
      render([run("newest", 50), run("older", 40)]);
      expect(q("automation-history-last-failed")).toBeNull();
      click("automation-history-last");
      expect(useAutomationSections.getState().historyOutcome).toBeNull();
      expect(expandedRuns()).toEqual([]);
      expect(shownRuns()).toEqual(["newest", "older"]);
    });
  });

  describe("the outcome filter", () => {
    it("shows only the runs of the pressed outcome, and all again", () => {
      render();
      setOpen(true);
      expect(q("automation-history-outcome-problems")?.textContent).toBe("2 failed or warned");
      expect(q("automation-history-outcome-stopped")?.textContent).toBe("1 stopped");
      expect(q("automation-history-outcome-shown")).toBeNull();
      click("automation-history-outcome-stopped");
      expect(shownRuns()).toEqual(["stopped"]);
      expect(q("automation-history-outcome-shown")?.textContent).toContain("Only stopped runs.");
      click("automation-history-outcome-stopped");
      expect(shownRuns()).toHaveLength(RUNS.length);
      click("automation-history-outcome-problems");
      expect(shownRuns()).toEqual(["fail-new", "fail-old"]);
      click("automation-history-outcome-all");
      expect(shownRuns()).toHaveLength(RUNS.length);
    });

    it("counts and narrows within the automation filter", () => {
      useAutomationSections.setState({ historyAutomationId: "a1" });
      render();
      setOpen(true);
      expect(q("automation-history-outcome-problems")?.textContent).toBe("1 failed or warned");
      click("automation-history-outcome-problems");
      expect(shownRuns()).toEqual(["fail-old"]);
    });

    it("words the empty History for the outcome, and keeps its chip to press off", () => {
      useAutomationSections.setState({ historyOutcome: "stopped" });
      render([run("newest", 50)]);
      setOpen(true);
      expect(q("automation-history-empty")?.textContent).toContain("No runs were stopped.");
      expect(q("automation-history-outcome-stopped")?.textContent).toBe("0 stopped");
      click("automation-history-outcome-stopped");
      expect(shownRuns()).toEqual(["newest"]);
    });

    it("gives way to a toast's History link for a run it hides", () => {
      useAutomationSections.setState({ historyOutcome: "stopped" });
      render();
      act(() => showHistoryInSidebar("a2", "fail-new"));
      expect(expandedRuns()).toEqual(["fail-new"]);
      expect(document.activeElement).toBe(toggle("fail-new"));
    });

    it("shows every outcome of the automation a toast's link opens", () => {
      render();
      setOpen(true);
      click("automation-history-outcome-problems");
      setOpen(false);
      act(() => {
        useAutomationSections.getState().setHistoryOutcome("problems");
        showHistoryInSidebar("a1", "fail-old");
      });
      expect(useAutomationSections.getState().historyOutcome).toBeNull();
      expect(expandedRuns()).toEqual(["fail-old"]);
    });
  });

  describe("unseen runs", () => {
    it("marks the runs that ended since the History was last open", () => {
      useAutomationSections.setState({ historySeenAt: at(25) });
      render();
      setOpen(true);
      expect(newRuns()).toEqual(["newest", "stopped", "fail-new"]);
      expect(q("automation-run-new-newest")?.textContent).toBe("New");
    });

    it("clears the mark once the History has been open and closed again", () => {
      useAutomationSections.setState({ historySeenAt: at(25) });
      render();
      setOpen(true);
      expect(newRuns()).not.toEqual([]);
      setOpen(false);
      setOpen(true);
      expect(newRuns()).toEqual([]);
    });

    it("marks nothing before the History was open once this session", () => {
      render();
      setOpen(true);
      expect(newRuns()).toEqual([]);
    });
  });
});
