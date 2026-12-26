/**
 * #9162: a run toast's History link, and a terminal's automation mark, open
 * Automations ▸ History at that run: its row opened in History's one expanded
 * set, scrolled to and focused. A run the History no longer holds leaves it on
 * the automation's runs, nothing opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "@/components/ui";
import { AutomationEditorHost } from "@/components/AutomationEditor/AutomationEditorHost";
import { decorateAutomationTyping } from "@/components/Terminal/automationMarkDecorations";
import { useAppStore } from "@/store/appStore";
import { failedRunActions } from "@/store/slices/automationRunActions";
import { toastFailedRun } from "@/store/slices/failedRunToast";
import { stoppedRunToastSpec } from "@/store/slices/stoppedRunToast";
import { toastFanoutSummary } from "@/store/slices/workflowFanout";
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

function run(id: string, overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id,
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-09-20T00:00:00Z",
    endedAt: "2026-09-20T00:00:03Z",
    status: "failed",
    stepsCompleted: 1,
    total: 3,
    failedStepIndex: 1,
    error: "timed out",
    targetLabel: "prod-1",
    origin: "manual",
    ...overrides,
  };
}

const RUNS: AutomationRun[] = [
  run("run-1"),
  run("run-2", { targetLabel: "prod-2" }),
  run("run-3", { automationId: "a2", automationName: "Rotate logs" }),
];

/** The Automations view's History, wired to its store as the sidebar wires it. */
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

const toggle = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="automation-run-toggle-${id}"]`);
const expandedRuns = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="automation-run-toggle-"]')]
    .filter((el) => el.getAttribute("aria-expanded") === "true")
    .map((el) => el.dataset.testid!.replace("automation-run-toggle-", ""));

function render(runs: AutomationRun[] = RUNS) {
  useAppStore.setState({
    automationRuns: runs,
    loadAutomationRuns: vi.fn(() => Promise.resolve()),
  });
  act(() =>
    root.render(
      withTooltip(
        <>
          <AutomationEditorHost />
          <History />
        </>
      )
    )
  );
}

describe("History at a run (#9162)", () => {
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

  it("a failed run's toast History link opens exactly that run and focuses its row", () => {
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t-1");
    render();
    toastFailedRun({
      name: "Deploy",
      id: "t-1",
      automation: "a1",
      failed: [{ title: "prod-2", result: { stepsCompleted: 1, historyRunId: "run-2" } }],
    });
    const link = failure.mock.calls[0][0].link!;
    expect(link.label).toBe("History");
    act(() => link.onClick());
    expect(useAppStore.getState().sidebarView).toBe("automations");
    expect(useAutomationSections.getState().historyAutomationId).toBe("a1");
    expect(expandedRuns()).toEqual(["run-2"]);
    expect(document.activeElement).toBe(toggle("run-2"));
    // Its details show, as an opened row always has them.
    expect(document.querySelector('[data-testid="automation-run-status-run-2"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="automation-run-status-run-1"]')).toBeNull();
    // Shown once: a later opening of the History does not jump to it again.
    expect(useAutomationSections.getState().historyReveal).toBeNull();
  });

  it("keeps the focus when the toast stack hands it back on leaving", () => {
    render();
    // The toast stack gives focus back, once, to what had it before (sonner).
    const before = document.createElement("button");
    const stack = document.createElement("div");
    const link = document.createElement("button");
    stack.append(link);
    document.body.append(before, stack);
    // As a browser lands it: the focus that left the stack ends up back there.
    let handBack = false;
    stack.addEventListener("focusout", () => (handBack = true));
    const onFocusIn = () => {
      if (!handBack) return;
      handBack = false;
      before.focus();
    };
    document.addEventListener("focusin", onFocusIn);
    link.focus();
    act(() => failedRunActions("a1", { runId: "run-2" }).link!.onClick());
    expect(document.activeElement).toBe(toggle("run-2"));
    document.removeEventListener("focusin", onFocusIn);
    before.remove();
    stack.remove();
  });

  it("a fan-out failure's link opens the first terminal it failed in", () => {
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t-1");
    render();
    toastFailedRun({
      name: "Deploy",
      id: "t-1",
      automation: "a1",
      failed: [
        { title: "prod-1", result: { stepsCompleted: 1, historyRunId: "run-1" } },
        { title: "prod-2", result: { stepsCompleted: 1, historyRunId: "run-2" } },
      ],
      summary: "0 of 2 completed, 2 failed",
    });
    act(() => failure.mock.calls[0][0].link!.onClick());
    expect(expandedRuns()).toEqual(["run-1"]);
    expect(document.activeElement).toBe(toggle("run-1"));
  });

  it("a stopped run's toast History link opens that run", () => {
    render();
    const { options } = stoppedRunToastSpec({
      name: "Deploy",
      automationId: "a1",
      stopped: [{ title: "prod-2", runId: "run-2" }],
    });
    act(() => options.link!.onClick());
    expect(expandedRuns()).toEqual(["run-2"]);
    expect(document.activeElement).toBe(toggle("run-2"));
  });

  it("a fan-out stop's link opens the first terminal it was stopped in", () => {
    const info = vi.spyOn(toast, "info").mockReturnValue("f-1");
    render();
    toastFanoutSummary(
      "Deploy",
      [
        {
          title: "prod-1",
          result: { status: "completed", stepsCompleted: 3, historyRunId: "run-1" },
        },
        {
          title: "prod-2",
          result: { status: "cancelled", stepsCompleted: 1, historyRunId: "run-2" },
        },
      ],
      2,
      0,
      "f-1",
      "a1"
    );
    act(() => info.mock.calls[0][1]!.link!.onClick());
    expect(expandedRuns()).toEqual(["run-2"]);
  });

  it("a refused run's History link opens its not-run record", () => {
    render();
    act(() => failedRunActions("a2", { runId: "run-3" }).link!.onClick());
    expect(useAutomationSections.getState().historyAutomationId).toBe("a2");
    expect(expandedRuns()).toEqual(["run-3"]);
    expect(document.activeElement).toBe(toggle("run-3"));
  });

  it("a terminal's automation mark opens the run that typed the line", () => {
    render();
    const badge = document.createElement("div");
    const term = {
      cols: 80,
      registerMarker: () => ({ line: 0, isDisposed: false, dispose: vi.fn(), onDispose: vi.fn() }),
      registerDecoration: (options: { layer: string }) => ({
        dispose: vi.fn(),
        onRender: (fn: (el: HTMLElement) => void) =>
          fn(options.layer === "top" ? badge : document.createElement("div")),
      }),
    };
    decorateAutomationTyping(
      term as never,
      { automationId: "a1", runId: "run-1", name: "Deploy", origin: "manual", at: 0 },
      showHistoryInSidebar
    );
    act(() => badge.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(expandedRuns()).toEqual(["run-1"]);
    expect(document.activeElement).toBe(toggle("run-1"));
  });

  it("opens the run in a History already open, beside the rows opened there", () => {
    render();
    act(() => showHistoryInSidebar("a1"));
    act(() => toggle("run-1")!.click());
    act(() => showHistoryInSidebar("a1", "run-2"));
    expect(expandedRuns().sort()).toEqual(["run-1", "run-2"]);
    expect(document.activeElement).toBe(toggle("run-2"));
  });

  it("a run no longer in the History leaves it on the automation's runs, nothing opened", () => {
    const failure = vi.spyOn(toast, "failure");
    render();
    act(() => showHistoryInSidebar("a1", "run-gone"));
    expect(useAutomationSections.getState().historyAutomationId).toBe("a1");
    expect(toggle("run-1")).not.toBeNull();
    expect(toggle("run-3")).toBeNull();
    expect(expandedRuns()).toEqual([]);
    expect(failure).not.toHaveBeenCalled();
    // Closing the History drops the ask: a run recorded later is not opened.
    act(() => useAutomationSections.getState().setHistoryOpen(false));
    expect(useAutomationSections.getState().historyReveal).toBeNull();
    act(() => useAutomationSections.getState().setHistoryOpen(true));
    act(() => useAppStore.setState({ automationRuns: [run("run-gone"), ...RUNS] }));
    expect(expandedRuns()).toEqual([]);
  });

  it("a run whose record lands after the click opens once the History shows it", () => {
    render();
    act(() => showHistoryInSidebar("a1", "run-new"));
    expect(expandedRuns()).toEqual([]);
    act(() => useAppStore.setState({ automationRuns: [run("run-new"), ...RUNS] }));
    expect(expandedRuns()).toEqual(["run-new"]);
    expect(document.activeElement).toBe(toggle("run-new"));
  });
});
