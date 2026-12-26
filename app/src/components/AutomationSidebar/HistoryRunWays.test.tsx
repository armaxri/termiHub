/**
 * A History run's ways on (#9303): its details and row menu lead with the
 * way its failure toast leads with, Run again… opens on the terminal it ran
 * in, and a run whose terminal's link dropped offers that terminal's Reconnect.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { HistorySection } from "./HistorySection";
import { withTooltip } from "@/test/tooltip";
import { entriesByShiftF10 } from "@/test/rowMenuContract";
import { freezeDate } from "@/test/frozenDate";
import { seedLayoutState } from "@/test/layoutState";
import {
  disconnected,
  installSessionLifecycleHarness,
} from "@/test/sessionLifecycleRegionTestHarness";
import { OPEN_RUN_AUTOMATION_EVENT, type OpenRunPickerDetail } from "@/services/contextCommands";
import { useAppStore } from "@/store/appStore";
import { ensureSessionSubscribed } from "@/store/sessionBridge";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

freezeDate();

function run(overrides: Partial<AutomationRun>): AutomationRun {
  return {
    id: "r1",
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-09-20T00:00:00Z",
    endedAt: "2026-09-20T00:00:03Z",
    status: "failed",
    stepsCompleted: 0,
    total: 1,
    failedStepIndex: 0,
    targetLabel: "Build Box",
    tabId: "t1",
    origin: "manual",
    ...overrides,
  };
}

/** The link dropped: running it again, once reconnected, fixes it. */
const DROPPED = run({ failure: { kind: "disconnected" } });
/** The automation itself is wrong: only its editor fixes it. */
const BROKEN = run({ id: "r2", failure: { kind: "invalidPattern", pattern: "(" } });

function term(id: string): TerminalTab {
  return {
    id,
    sessionId: `sess-${id}`,
    title: id === "t1" ? "Build Box" : "Other",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: {} },
    panelId: "leaf-1",
    isActive: id === "t0",
  };
}

/** Terminals open here; the first one is in front. */
function seedTabs(ids: string[]) {
  const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: ids.map(term), activeTabId: ids[0] };
  seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
}

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(runs: AutomationRun[]) {
  useAppStore.setState({
    automationRuns: runs,
    automations: [
      {
        id: "a1",
        name: "Deploy",
        steps: [{ kind: "send-command", command: "make" }],
        triggers: [],
        updatedAt: "2026-09-01T00:00:00Z",
      } as never,
    ],
    loadAutomationRuns: () => Promise.resolve(),
  });
  act(() => {
    root.render(withTooltip(<HistorySection automationId={null} onFilterChange={vi.fn()} />));
  });
}

/** The test ids of a run's detail buttons, in order. */
function detailButtons(id: string): string[] {
  act(() => q(`automation-run-toggle-${id}`)!.click());
  return Array.from(
    document.querySelectorAll<HTMLElement>(".automation-history__actions [data-testid]")
  ).map((b) => b.dataset.testid!);
}

/** The run picker's details, while `fn` runs. */
function pickerAsks(fn: () => void): OpenRunPickerDetail[] {
  const asked: OpenRunPickerDetail[] = [];
  const listen = (e: Event) => asked.push((e as CustomEvent<OpenRunPickerDetail>).detail);
  window.addEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
  try {
    fn();
  } finally {
    window.removeEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
  }
  return asked;
}

describe("History run ways on (#9303)", () => {
  const sessionHarness = installSessionLifecycleHarness();

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState());
    await ensureSessionSubscribed();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    vi.restoreAllMocks();
  });

  it("leads with Run again… for a failure running again fixes, as its toast does", () => {
    render([DROPPED]);
    const ids = detailButtons("r1");
    expect(ids.slice(0, 2)).toEqual(["automation-run-again-r1", "automation-run-edit-r1"]);
    expect(q("automation-run-again-r1")!.className).toContain("ui-btn--primary");
    expect(q("automation-run-edit-r1")!.className).toContain("ui-btn--secondary");
    expect(q("automation-run-edit-r1")!.textContent).toBe("Edit step 1");
  });

  it("leads with Edit step N for a failure only changing the automation fixes", () => {
    render([BROKEN]);
    const ids = detailButtons("r2");
    expect(ids.slice(0, 2)).toEqual(["automation-run-edit-r2", "automation-run-again-r2"]);
    expect(q("automation-run-edit-r2")!.className).toContain("ui-btn--primary");
  });

  it("orders the row menu the same way", () => {
    render([DROPPED, BROKEN]);
    const order = (id: string) =>
      entriesByShiftF10(q(`automation-run-toggle-${id}`)!).filter((e) =>
        /^(Edit|Run again)/.test(e)
      );
    expect(order("r1")).toEqual(["Run again…", "Edit step 1…"]);
    expect(order("r2")).toEqual(["Edit step 1…", "Run again…"]);
  });

  it("opens Run again… on the terminal the run went to while it is open", () => {
    seedTabs(["t0", "t1"]);
    render([DROPPED]);
    detailButtons("r1");
    const asked = pickerAsks(() => act(() => q("automation-run-again-r1")!.click()));
    expect(asked).toEqual([{ automationId: "a1", targetTabIds: ["t1"] }]);
  });

  it("opens Run again… on the last choice once that terminal is closed", () => {
    seedTabs(["t0"]);
    render([DROPPED]);
    detailButtons("r1");
    const asked = pickerAsks(() => act(() => q("automation-run-again-r1")!.click()));
    expect(asked).toHaveLength(1);
    expect(asked[0].targetTabIds).toBeUndefined();
  });

  it("offers the terminal's own Reconnect when its link dropped the run", () => {
    seedTabs(["t0", "t1"]);
    sessionHarness.transport.setSession("t1", disconnected("unexpected"));
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    render([DROPPED]);
    const ids = detailButtons("r1");
    expect(ids).toContain("automation-run-show-r1");
    const button = q("automation-run-reconnect-r1")!;
    expect(button.textContent).toBe("Reconnect");
    act(() => button.click());
    expect(reconnectTerminal).toHaveBeenCalledWith("t1");
  });

  it("offers no Reconnect for a failure a dropped link did not cause", () => {
    seedTabs(["t0", "t1"]);
    sessionHarness.transport.setSession("t1", disconnected("unexpected"));
    render([BROKEN]);
    detailButtons("r2");
    expect(q("automation-run-reconnect-r2")).toBeNull();
  });
});
