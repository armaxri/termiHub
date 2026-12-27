import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { HistorySection } from "./HistorySection";
import { withTooltip } from "@/test/tooltip";
import { checkA11y } from "@/test/axe";
import { OPEN_RUN_AUTOMATION_EVENT } from "@/services/contextCommands";
import { useAppStore } from "@/store/appStore";
import type { ScheduleView } from "@/types/schedule";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { freezeDate } from "@/test/frozenDate";
import { openMenu } from "@/test/automationRowMenu";

freezeDate();

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: "run-1",
    automationId: "a1",
    automationName: "Deploy",
    startedAt: "2026-09-20T00:00:00Z",
    endedAt: "2026-09-20T00:00:03Z",
    status: "completed",
    stepsCompleted: 3,
    total: 3,
    targetLabel: "prod-1",
    origin: "manual",
    ...overrides,
  };
}

const RUNS: AutomationRun[] = [
  run(),
  run({
    id: "run-2",
    automationId: "a2",
    automationName: "Rotate logs",
    status: "failed",
    stepsCompleted: 2,
    total: 5,
    failedStepIndex: 2,
    error: "timed out",
    origin: "scheduled",
    targetLabel: "db-1",
  }),
  run({
    id: "run-3",
    automationId: "a3",
    automationName: "Sudo password",
    status: "cancelled",
    stepsCompleted: 0,
    total: 1,
    origin: "palette",
    targetLabel: undefined,
    targetCount: 2,
    targetLabels: ["web-1", "web-2"],
  }),
];

let container: HTMLDivElement;
let root: Root;
let loadAutomationRuns: ReturnType<typeof vi.fn<() => Promise<void>>>;
let clearAutomationRuns: ReturnType<typeof vi.fn<(ids?: string[]) => Promise<void>>>;
let onFilterChange: ReturnType<typeof vi.fn<(id: string | null) => void>>;

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function render(runs: AutomationRun[], automationId: string | null = null) {
  useAppStore.setState({ automationRuns: runs, loadAutomationRuns, clearAutomationRuns });
  act(() => {
    root.render(
      withTooltip(<HistorySection automationId={automationId} onFilterChange={onFilterChange} />)
    );
  });
}

/** The header's "…" ▸ clear entry (#8180): opens the menu, returns the item. */
function clearItem(): HTMLElement {
  if (!query("automation-history-clear")) openMenu("automation-history-header-overflow");
  return query("automation-history-clear")!;
}

async function openClearConfirm() {
  const item = clearItem();
  await act(async () => {
    item.click();
  });
}

describe("HistorySection (#5818, slice 9)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    loadAutomationRuns = vi.fn<() => Promise<void>>(() => Promise.resolve());
    clearAutomationRuns = vi.fn<(ids?: string[]) => Promise<void>>(() => Promise.resolve());
    onFilterChange = vi.fn<(id: string | null) => void>();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useAppStore.setState(useAppStore.getInitialState());
    vi.clearAllMocks();
  });

  it("loads the run history on mount", () => {
    render([]);
    expect(loadAutomationRuns).toHaveBeenCalledTimes(1);
  });

  it("shows an empty state, no filter and a disabled Clear with no runs", () => {
    render([]);
    expect(query("automation-history-empty")!.textContent).toBe("No runs yet.");
    expect(clearItem().hasAttribute("data-disabled")).toBe(true);
    expect(query("automation-history-filter")).toBeNull();
  });

  it("lists macro and workflow runs in one list, newest first as stored", () => {
    render(RUNS);
    const rows = [
      ...query("automation-history-list")!.querySelectorAll(".automation-history__run"),
    ];
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "automation-run-run-1",
      "automation-run-run-2",
      "automation-run-run-3",
    ]);
  });

  it("a row says in words how it ended and when", () => {
    // A minute apart each, so no row needs seconds.
    const at = (minute: number) => new Date(new Date().setHours(2, minute, 0, 0)).toISOString();
    const endedAt = at(5);
    render(RUNS.map((r, i) => ({ ...r, endedAt: at(4 + i) })));
    expect(query("automation-run-outcome-run-1")!.textContent).toBe("Completed");
    const row = query("automation-run-toggle-run-2")!;
    expect(row.querySelector(".automation-history__name")!.textContent).toBe("Rotate logs");
    expect(query("automation-run-outcome-run-2")!.textContent).toBe("Failed");
    expect(query("automation-run-outcome-run-3")!.textContent).toBe("Stopped");
    expect(query("automation-run-time-run-2")!.getAttribute("dateTime")).toBe(endedAt);
    expect(query("automation-run-time-run-2")!.textContent).toBe("02:05");
    const text = query("automation-history-list")!.textContent ?? "";
    expect(text).not.toMatch(/\d+\s*\/\s*\d+|\d+ (of \d+ )?steps?/);
    // The terminal is a part of the second line (#7246); the name keeps line 1 (#6247).
    expect(query("automation-run-row-target-run-2")!.textContent).toBe("on db-1");
    expect(row.querySelector(".automation-history__name")!.textContent).not.toContain("db-1");
    expect(text).not.toContain("terminals");
    expect(text).not.toContain("Started by");
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("marks an opened entry, whose title row the list keeps pinned (#6448)", () => {
    render(RUNS);
    const entry = query("automation-run-run-2")!;
    expect(entry.getAttribute("data-expanded")).toBe("false");
    act(() => query("automation-run-toggle-run-2")!.click());
    expect(entry.getAttribute("data-expanded")).toBe("true");
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "HistorySection.css"),
      "utf8"
    );
    const pinned = css.match(
      /\.automation-history__run\[data-expanded="true"\] > \.automation-history__row \{([^}]*)\}/
    );
    expect(pinned?.[1]).toMatch(/position: sticky;/);
    // Flush with the list's top edge, over its padding: no strip of details above it.
    expect(pinned?.[1]).toMatch(/top: calc\(-1 \* var\(--spacing-xxs\)\);/);
  });

  describe("the name on its own line, outcome and time under it (#6247, history-1)", () => {
    it("gives the name the first line and puts outcome and time on the second", () => {
      render(RUNS);
      const ok = query("automation-run-toggle-run-1")!;
      const main = ok.querySelector(".automation-history__main")!;
      const first = main.firstElementChild!;
      expect(first.classList.contains("automation-history__name-line")).toBe(true);
      expect(first.querySelector(".automation-history__name")!.textContent).toBe("Deploy");
      const line = main.querySelector(".automation-history__line")!;
      expect(line.contains(query("automation-run-outcome-run-1"))).toBe(true);
      expect(line.contains(query("automation-run-time-run-1"))).toBe(true);
      expect(ok.querySelector(".automation-history__target")).toBeNull();
      expect(query("automation-run-outcome-run-1")!.textContent).toBe("Completed");
    });

    it("keeps the start of names that share their end, the end of names that share their start", () => {
      render([
        run({ id: "m", automationId: "am", automationName: "History macro 7a71e1b1" }),
        run({ id: "c", automationId: "ac", automationName: "History caller 7a71e1b1" }),
        run({ id: "x", automationId: "ax", automationName: "Deploy service be18cb12" }),
        run({ id: "y", automationId: "ay", automationName: "Deploy service 4f0a77c3" }),
      ]);
      // "macro"/"caller" is what differs: the name is cut at its end, not its middle.
      for (const id of ["m", "c"]) {
        const name = query(`automation-run-name-${id}`)!;
        expect(name.classList.contains("ui-truncate--middle")).toBe(false);
      }
      expect(query("automation-run-name-m")!.textContent).toBe("History macro 7a71e1b1");
      // The hash is what differs: it stays whole at the end.
      expect(query("automation-run-name-x")!.querySelector(".ui-truncate__tail")!.textContent).toBe(
        "be18cb12"
      );
    });

    it("says every outcome in words beside an icon of its own shape (#6214)", () => {
      render([...RUNS, run({ id: "run-4", continuedFailures: 2 })]);
      const said = (id: string) => query(`automation-run-outcome-${id}`)!.textContent;
      expect(said("run-1")).toBe("Completed");
      expect(said("run-2")).toBe("Failed");
      expect(said("run-3")).toBe("Stopped");
      // Its warning icon says it completed; the line says what failed (#9095).
      expect(said("run-4")).toBe("2 steps failed");
      // No coloured dot alone: each outcome has its own icon, and tones differ.
      expect(query("automation-run-run-1")!.querySelector(".status-dot")).toBeNull();
      const icon = (id: string) => query(`automation-run-outcome-icon-${id}`)!;
      const shapes = ["run-1", "run-2", "run-3"].map((id) => icon(id).getAttribute("class"));
      expect(new Set(shapes).size).toBe(3);
      expect(["run-1", "run-2", "run-3"].map((id) => icon(id).dataset.tone)).toEqual([
        "success",
        "error",
        // A stopped run is neutral, never the amber of a Blocked mark (#8245).
        "neutral",
      ]);
      expect(icon("run-3").getAttribute("class")).toContain("lucide-stop");
      expect(icon("run-1").getAttribute("aria-hidden")).toBe("true");
    });

    it("shows seconds only on runs that end in the same minute (#6214)", () => {
      const at = (minute: number, second: number) =>
        new Date(new Date().setHours(9, minute, second, 0)).toISOString();
      render([
        run({ id: "a", endedAt: at(30, 41) }),
        run({ id: "b", endedAt: at(30, 7) }),
        run({ id: "c", endedAt: at(29, 59) }),
      ]);
      const when = (id: string) => query(`automation-run-time-${id}`)!.textContent;
      expect(when("a")).toBe("09:30:41");
      expect(when("b")).toBe("09:30:07");
      expect(when("c")).toBe("09:29");
    });

    it("cuts a long name in its middle, keeping the end that tells it apart (#6214)", () => {
      render([run({ id: "long", automationName: "History macro be18cb12" })]);
      const name = query("automation-run-name-long")!;
      expect(name.textContent).toBe("History macro be18cb12");
      expect(name.classList.contains("ui-truncate--middle")).toBe(true);
      expect(name.querySelector(".ui-truncate__head")!.textContent).toBe("History macro ");
      expect(name.querySelector(".ui-truncate__tail")!.textContent).toBe("be18cb12");
    });

    it("shows a cut name in full in a tooltip (#6214)", () => {
      render([run({ id: "long", automationName: "History macro be18cb12" })]);
      const clippedHead = () => {
        const head = query("automation-run-name-long")!.querySelector<HTMLElement>(
          ".ui-truncate__head"
        )!;
        Object.defineProperty(head, "scrollWidth", { configurable: true, value: 200 });
        Object.defineProperty(head, "clientWidth", { configurable: true, value: 40 });
        return head;
      };
      act(() => {
        clippedHead().dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      });
      // The tooltip root mounts on the first clipped hover; measure the new head.
      act(() => {
        clippedHead().dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      });
      expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
        "History macro be18cb12"
      );
    });

    it("marks a run a schedule, a trigger or another automation started", () => {
      render([
        run({ id: "r-you", origin: "manual" }),
        run({ id: "r-sched", origin: "scheduled" }),
        run({ id: "r-trig", origin: "on-output-match" }),
        run({ id: "r-caller", origin: "run-by-automation" }),
      ]);
      expect(query("automation-run-origin-icon-r-you")).toBeNull();
      expect(query("automation-run-origin-icon-r-sched")!.getAttribute("data-kind")).toBe(
        "schedule"
      );
      expect(query("automation-run-origin-icon-r-trig")!.getAttribute("data-kind")).toBe("trigger");
      expect(query("automation-run-origin-icon-r-caller")!.getAttribute("data-kind")).toBe(
        "automation"
      );
      // Named for assistive tech, not just drawn.
      expect(query("automation-run-origin-icon-r-sched")!.getAttribute("aria-label")).toBe(
        "Started by a schedule"
      );
    });

    it("reads the same filtered or not: name, then outcome · time · trigger (#6318)", () => {
      const runs = [
        run({ id: "r1", targetLabel: "pr-auto-ssh-1", origin: "manual" }),
        run({ id: "r2", targetLabel: "pr-auto-ssh-1", origin: "palette" }),
        run({
          id: "r3",
          targetLabel: "pr-auto-ssh-1",
          origin: "run-by-automation",
          startedByName: "History caller eb87610a",
        }),
        run({ id: "r4", origin: "on-connect" }),
        run({ id: "r5", origin: "hotkey" }),
      ];
      const want: Record<string, string> = {
        r1: "by you",
        r2: "from palette",
        r3: "by History caller eb87610a",
        r4: "on connect",
        r5: "by hotkey",
      };
      const rowOf = (id: string) => ({
        name: query(`automation-run-name-${id}`)!.textContent,
        tag: query(`automation-run-tag-${id}`)!.textContent,
        line: query(`automation-run-toggle-${id}`)!.querySelector(".automation-history__line")!
          .textContent,
      });
      render(runs);
      const full = Object.fromEntries(Object.keys(want).map((id) => [id, rowOf(id)]));
      render(runs, "a1");
      for (const [id, tag] of Object.entries(want)) {
        // Line 1 is always the automation's name, line 2 always ends in the trigger.
        expect(rowOf(id)).toEqual(full[id]);
        expect(rowOf(id).name).toBe("Deploy");
        expect(rowOf(id).tag).toBe(tag);
      }
      // Only the caller's name is cut, in its middle, so its distinguishing end
      // stays (#6318) and "by" is never cut (#6326).
      const r3 = query("automation-run-tag-r3")!;
      expect(query("automation-run-tag-prefix-r3")!.textContent).toBe("by ");
      const name = r3.querySelector(".automation-history__tag-name")!;
      expect(name.classList.contains("ui-truncate--middle")).toBe(true);
      expect(name.textContent).toBe("History caller eb87610a");
      expect(name.querySelector(".ui-truncate__tail")!.textContent).toBe("eb87610a");
      expect(query("automation-run-tag-prefix-r3")!.contains(name)).toBe(false);
      // A trigger without a name keeps its first word; only the rest may be cut.
      expect(query("automation-run-tag-prefix-r2")!.textContent).toBe("from ");
      expect(query("automation-run-tag-r2")!.textContent).toBe("from palette");
      // The terminal is on the row's second line, after the trigger (#7246).
      expect(query("automation-run-row-target-r1")!.textContent).toBe("on pr-auto-ssh-1");
    });

    it("keeps the time's precision when the filter changes (#6318)", () => {
      const at = (second: number) => new Date(new Date().setHours(9, 30, second, 0)).toISOString();
      const runs = [
        run({ id: "a", endedAt: at(41) }),
        run({ id: "b", automationId: "a2", automationName: "Other", endedAt: at(7) }),
      ];
      render(runs);
      expect(query("automation-run-time-a")!.textContent).toBe("09:30:41");
      // Filtered, "a" no longer shares its minute with a shown run, but its time
      // reads the same as in the full list.
      render(runs, "a1");
      expect(query("automation-run-time-a")!.textContent).toBe("09:30:41");
    });
  });

  it("names the automation that started a nested run and links to its run (#6183, history-2)", () => {
    const caller = run({ id: "run-caller", automationName: "History caller", origin: "manual" });
    const nested = run({
      id: "run-nested",
      automationName: "Callee",
      origin: "run-by-automation",
      startedByRunId: "run-caller",
      startedByName: "History caller",
    });
    render([nested, caller]);
    act(() => query("automation-run-toggle-run-nested")!.click());
    expect(query("automation-run-origin-run-nested")!.textContent).toBe("History caller");
    act(() => query("automation-run-caller-run-nested")!.click());
    // The caller's run opens, and takes the focus.
    expect(query("automation-run-toggle-run-caller")!.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(query("automation-run-toggle-run-caller"));
  });

  it("names the caller as it is called now, never a stale or internal name (#6492)", () => {
    const caller = run({
      id: "run-caller",
      automationId: "a-caller",
      automationName: "caller ec8811fa",
      origin: "manual",
    });
    const nested = run({
      id: "run-nested",
      automationName: "Callee",
      origin: "run-by-automation",
      startedByRunId: "run-caller",
      startedByName: "caller ec8811fa",
    });
    useAppStore.setState({
      automations: [{ id: "a-caller", name: "Release" } as never],
    });
    render([nested, caller]);
    expect(query("automation-run-tag-run-nested")!.textContent).toBe("by Release");
    act(() => query("automation-run-toggle-run-nested")!.click());
    expect(query("automation-run-origin-run-nested")!.textContent).toBe("Release");
  });

  it("marks a completed run with failed steps as a warning, in words (#6492)", () => {
    render([run({ id: "r-one", continuedFailures: 1 })]);
    // Short on the line, whole in its tooltip (#9095).
    expect(query("automation-run-outcome-r-one")!.textContent).toBe("1 step failed");
    expect(
      query("automation-run-toggle-r-one")!
        .querySelector(".automation-history__line")!
        .getAttribute("title")
    ).toContain("Completed, 1 step failed");
    const icon = query("automation-run-outcome-icon-r-one")!;
    expect(icon.dataset.tone).toBe("warning");
    expect(icon.getAttribute("class")).toContain("triangle-alert");
  });

  it("shows a called run under its caller, one step in (#6342)", () => {
    const caller = run({ id: "run-caller", automationName: "History caller", origin: "manual" });
    const nested = run({
      id: "run-nested",
      automationName: "Callee",
      origin: "run-by-automation",
      startedByRunId: "run-caller",
      startedByName: "History caller",
    });
    // The called run ended first, so by time alone it would sit above its caller.
    render([nested, caller]);
    const rows = [
      ...document.querySelectorAll('[data-testid^="automation-run-"].automation-history__run'),
    ];
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "automation-run-run-caller",
      "automation-run-run-nested",
    ]);
    expect(rows.map((r) => r.getAttribute("data-depth"))).toEqual(["0", "1"]);
  });

  it("links to the caller's run when the filter hides it, clearing the filter (#6259)", () => {
    const caller = run({
      id: "run-caller",
      automationId: "a-caller",
      automationName: "History caller",
      origin: "manual",
    });
    const nested = run({
      id: "run-nested",
      automationId: "a-callee",
      automationName: "Callee",
      origin: "run-by-automation",
      startedByRunId: "run-caller",
      startedByName: "History caller",
    });
    render([nested, caller], "a-callee");
    expect(query("automation-run-toggle-run-caller")).toBeNull();
    act(() => query("automation-run-toggle-run-nested")!.click());
    // A link in the filtered list too, not plain text.
    act(() => query("automation-run-caller-run-nested")!.click());
    expect(onFilterChange).toHaveBeenCalledWith(null);
    // The parent clears the filter: the caller's run shows, opened and focused.
    render([nested, caller], null);
    expect(query("automation-run-toggle-run-caller")!.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(query("automation-run-toggle-run-caller"));
  });

  it("tells a palette, hotkey or nested run from one run by hand (#6259, #6318)", () => {
    render([
      run({ id: "r-you", origin: "manual" }),
      run({ id: "r-pal", origin: "palette" }),
      run({ id: "r-key", origin: "hotkey" }),
      run({ id: "r-sched", origin: "scheduled" }),
    ]);
    // Every row says how it started, a run by hand too (#6318).
    expect(query("automation-run-tag-r-you")!.textContent).toBe("by you");
    expect(query("automation-run-tag-r-pal")!.textContent).toBe("from palette");
    expect(query("automation-run-tag-r-key")!.textContent).toBe("by hotkey");
    expect(query("automation-run-tag-r-sched")!.textContent).toBe("by a schedule");
    // On the second line, after the time.
    const line = query("automation-run-toggle-r-pal")!.querySelector(".automation-history__line")!;
    expect(line.contains(query("automation-run-tag-r-pal"))).toBe(true);
  });

  it("wraps each part of the line whole, with its own separator (#6318)", () => {
    render([run({ id: "r-pal", origin: "palette" }), run({ id: "r-you", origin: "manual" })]);
    for (const id of ["r-pal", "r-you"]) {
      const line = query(`automation-run-toggle-${id}`)!.querySelector(
        ".automation-history__line"
      )!;
      const parts = Array.from(line.querySelectorAll<HTMLElement>(".automation-history__part"));
      // How it started, its terminal, time and outcome: never an empty part.
      // The origin leads, so rows that all completed still read apart (#6700).
      expect(parts.map((p) => p.dataset.part)).toEqual(["tag", "target", "time", "outcome"]);
      for (const part of parts) {
        // One separator, first, then the part's words: a wrap takes both along,
        // and the line clips the one that leads a line.
        const sep = part.firstElementChild!;
        expect(sep.className).toBe("automation-history__sep");
        expect(sep.getAttribute("aria-hidden")).toBe("true");
        expect(part.querySelectorAll(".automation-history__sep")).toHaveLength(1);
        expect(part.textContent!.replace("·", "").trim()).not.toBe("");
      }
      expect(line.textContent).not.toMatch(/·\s*·/);
    }
  });

  describe("names the terminal each run typed into (#7246)", () => {
    // One automation, run on two terminals at once: same trigger, same second.
    const twin = (id: string, targetLabel?: string) =>
      run({
        id,
        automationName: "Deploy smoke",
        endedAt: new Date(new Date().setHours(18, 18, 5, 0)).toISOString(),
        targetLabel,
      });
    const lineOf = (id: string) =>
      query(`automation-run-toggle-${id}`)!.querySelector(".automation-history__line")!;

    it("tells two runs of one automation on different terminals apart", () => {
      render([twin("t1", "pr-auto-ssh"), twin("t2", "pr-auto-local")]);
      expect(lineOf("t1").textContent).not.toBe(lineOf("t2").textContent);
      expect(query("automation-run-row-target-t1")!.textContent).toBe("on pr-auto-ssh");
      expect(query("automation-run-row-target-t2")!.textContent).toBe("on pr-auto-local");
      expect(lineOf("t1").getAttribute("title")).toBe(
        "by you · on pr-auto-ssh · 18:18:05 · Completed"
      );
    });

    it("cuts a long terminal name in its middle, keeping 'on' and its end", () => {
      render([twin("t1", "Work/Production database replica frankfurt-2")]);
      const target = query("automation-run-row-target-t1")!;
      expect(target.querySelector(".automation-history__terminal-fixed")!.textContent).toBe("on ");
      const name = target.querySelector(".automation-history__terminal-name")!;
      expect(name.classList.contains("ui-truncate--middle")).toBe(true);
      expect(name.textContent).toBe("Work/Production database replica frankfurt-2");
    });

    it("leaves the part out for an older record without a terminal", () => {
      render([twin("t1")]);
      expect(query("automation-run-row-target-t1")).toBeNull();
      const parts = Array.from(
        lineOf("t1").querySelectorAll<HTMLElement>(".automation-history__part")
      );
      expect(parts.map((p) => p.dataset.part)).toEqual(["tag", "time", "outcome"]);
    });
  });

  it("still says another automation started a run without its caller", () => {
    render([run({ id: "run-old", origin: "run-by-automation" })]);
    act(() => query("automation-run-toggle-run-old")!.click());
    expect(query("automation-run-origin-run-old")!.textContent).toBe("Another automation");
    expect(query("automation-run-caller-run-old")).toBeNull();
  });

  it("opens a row to show origin, outcome, steps, terminal and error", () => {
    render(RUNS);
    act(() => query("automation-run-toggle-run-2")!.click());
    expect(query("automation-run-toggle-run-2")!.getAttribute("aria-expanded")).toBe("true");
    expect(query("automation-run-origin-run-2")!.textContent).toBe("Schedule");
    expect(query("automation-run-status-run-2")!.textContent).toBe("Failed at step 3 of 5");
    // The outcome says it: no second line for the same.
    expect(query("automation-run-steps-run-2")).toBeNull();
    expect(query("automation-run-details-run-2")!.textContent).toContain(
      "The automation was deleted."
    );
    expect(query("automation-run-target-run-2")!.textContent).toBe("db-1");
    expect(query("automation-run-error-run-2")!.textContent).toBe("Timed out");
    act(() => query("automation-run-toggle-run-2")!.click());
    expect(query("automation-run-details-run-2")).toBeNull();
  });

  it("labels a palette run as run by you and names every target of a fan-out", () => {
    render(RUNS);
    act(() => query("automation-run-toggle-run-3")!.click());
    expect(query("automation-run-origin-run-3")!.textContent).toBe(
      "You · From the command palette"
    );
    // The row says "Stopped" already: the details do not repeat it (#6247, history-3).
    expect(query("automation-run-status-run-3")).toBeNull();
    expect(query("automation-run-target-run-3")!.textContent).toBe("web-1, web-2");
  });

  it("narrows to one automation and offers to show every automation again", () => {
    render(RUNS, "a2");
    expect(query("automation-run-run-1")).toBeNull();
    expect(query("automation-run-run-2")).not.toBeNull();
    expect(query("automation-history-filter")!.textContent).toContain("Rotate logs");
    act(() => query("automation-history-show-all")!.click());
    expect(onFilterChange).toHaveBeenCalledWith(null);
  });

  it("shows a filtered empty state for an automation that has not run yet", () => {
    render(RUNS, "never-ran");
    expect(query("automation-history-empty")!.textContent).toBe("No runs of this automation yet.");
    expect(clearItem().hasAttribute("data-disabled")).toBe(true);
  });

  it("asks before clearing every run, and clears them all on confirm", async () => {
    render(RUNS);
    await openClearConfirm();
    expect(clearAutomationRuns).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Clear all 3 runs?");
    expect(query("automation-history-clear-confirm-confirm")!.textContent?.trim()).toBe(
      "Clear all 3 runs"
    );
    expect(query("automation-history-clear-confirm-alternate")).toBeNull();
    await act(async () => {
      query("automation-history-clear-confirm-confirm")!.click();
    });
    expect(clearAutomationRuns).toHaveBeenCalledWith(undefined);
  });

  it("clears only the filtered automation's runs, and offers nothing wider (#6318)", async () => {
    render(
      [...RUNS, run({ id: "run-4", automationId: "a2", automationName: "Rotate logs" })],
      "a2"
    );
    expect(clearItem().textContent?.trim()).toBe("Clear runs…");
    act(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    await openClearConfirm();
    // One wording at every step, with the count of what goes.
    expect(document.body.textContent).toContain("Clear 2 runs of “Rotate logs”?");
    const confirm = query("automation-history-clear-confirm-confirm")!;
    expect(confirm.textContent?.trim()).toBe("Clear 2 runs");
    expect(confirm.className).toContain("ui-btn--danger-filled");
    // A scoped confirmation never offers the wider "clear all" beside it.
    expect(query("automation-history-clear-confirm-alternate")).toBeNull();
    expect(document.body.textContent).not.toContain("Clear all");
    await act(async () => {
      query("automation-history-clear-confirm-confirm")!.click();
    });
    expect(clearAutomationRuns).toHaveBeenCalledWith(["run-2", "run-4"]);
  });

  it("names the scope of the header's clear action (#6247), in Recent's words (#8180)", () => {
    render(RUNS);
    const all = clearItem();
    expect(all.textContent?.trim()).toBe("Clear history…");
    expect(all.getAttribute("role")).toBe("menuitem");
    expect(all.className).toContain("ui-menu__item--danger");
    act(() => root.unmount());
    root = createRoot(container);
    render(RUNS, "a2");
    expect(clearItem().textContent?.trim()).toBe("Clear runs…");
  });

  it("keeps the clear in the header's one '…', never inline (#8180)", () => {
    render(RUNS);
    const header = query("automation-history-header")!;
    const buttons = Array.from(header.querySelectorAll("button")).filter(
      (b) => !b.closest(".ui-toolbar__measure")
    );
    expect(buttons.map((b) => b.getAttribute("data-testid"))).toEqual([
      "automation-history-header-overflow",
    ]);
    expect(buttons[0].getAttribute("aria-label")).toBe("More history actions");
    expect(header.querySelector('[data-testid="automation-history-clear"]')).toBeNull();
  });

  it("details say when to the second and how long it took, not the row's words again", () => {
    const at = (second: number) => new Date(new Date().setHours(10, 20, second, 0)).toISOString();
    render([run({ id: "s", startedAt: at(19), endedAt: at(19) })]);
    act(() => query("automation-run-toggle-s")!.click());
    expect(query("automation-run-when-s")!.textContent).toBe("today 10:20:19 · took under 1s");
    expect(query("automation-run-status-s")).toBeNull();
    // The terminal is said once, in the details.
    expect(query("automation-run-target-s")!.textContent).toBe("prod-1");
  });

  it("keeps the history when the confirmation is canceled", async () => {
    render(RUNS);
    await openClearConfirm();
    await act(async () => {
      query("automation-history-clear-confirm-cancel")!.click();
    });
    expect(clearAutomationRuns).not.toHaveBeenCalled();
  });

  describe("scheduled times without a run", () => {
    const missed = {
      at: "2026-09-25T08:00:00Z",
      outcome: "skipped" as const,
      missedDueAt: "2026-09-25T00:00:00Z",
      message: "termiHub was closed",
    };
    const ran = { at: "2026-09-20T00:00:03Z", outcome: "failed" as const, runIds: ["run-2"] };
    const nightly = {
      id: "s1",
      name: "Every night",
      action: { kind: "automation", automationId: "a2" },
      history: [missed, ran],
    } as unknown as ScheduleView;
    const other = { ...nightly, id: "s2", action: { kind: "automation", automationId: "a1" } };
    const toggle = () =>
      document.querySelector<HTMLElement>('[data-testid^="automation-gap-toggle-s1"]');
    let clearScheduleHistory: ReturnType<typeof vi.fn<(ids: string[]) => Promise<void>>>;
    beforeEach(() => {
      clearScheduleHistory = vi.fn<(ids: string[]) => Promise<void>>(() => Promise.resolve());
      useAppStore.setState({ schedules: [nightly, other as ScheduleView], clearScheduleHistory });
    });

    it("stand in the list, say what happened and open to which schedule and why", () => {
      render(RUNS, "a2");
      expect(toggle()!.textContent).toContain("Missed");
      act(() => toggle()!.click());
      const details = document.querySelector('[data-testid^="automation-gap-details-s1"]')!;
      expect(details.textContent).toContain("Every night");
      expect(details.textContent).toContain("termiHub was closed");
    });

    it("separate the outcome from the time like a run's line: never `Missedtoday`", () => {
      render(RUNS, "a2");
      const parts = Array.from(
        toggle()!.querySelectorAll<HTMLElement>(
          ".automation-history__parts > .automation-history__part"
        )
      );
      expect(parts.map((p) => p.dataset.part)).toEqual(["outcome", "time"]);
      for (const part of parts) {
        expect(part.querySelector(".automation-history__sep")?.textContent).toBe("·");
      }
      expect(toggle()!.querySelector(".automation-history__line")!.getAttribute("title")).toMatch(
        /^Missed · /
      );
    });

    it("say what to do, and lead to the schedule and to a run now", () => {
      const openScheduleEditor = vi.fn();
      useAppStore.setState({ openScheduleEditor });
      const asked: unknown[] = [];
      const listen = (e: Event) => asked.push((e as CustomEvent).detail);
      window.addEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
      render(RUNS, "a2");
      act(() => toggle()!.click());
      const at = (part: string) =>
        document.querySelector<HTMLElement>(`[data-testid^="automation-gap-${part}-s1"]`)!;
      expect(at("next").textContent).toContain("“If a run is missed”");
      act(() => at("edit").click());
      expect(openScheduleEditor).toHaveBeenCalledWith({ scheduleId: "s1" });
      act(() => at("run").click());
      window.removeEventListener(OPEN_RUN_AUTOMATION_EVENT, listen);
      expect(asked).toEqual([{ automationId: "a2" }]);
    });

    it("name the schedule of a run it started", () => {
      render(RUNS);
      act(() => query("automation-run-toggle-run-2")!.click());
      expect(query("automation-run-origin-run-2")!.textContent).toBe("Schedule “Every night”");
    });

    it("name you and the schedule of a run its Run now… started (#9564)", () => {
      const runNow = {
        at: "2026-09-26T10:00:00Z",
        outcome: "completed",
        manual: true,
        runIds: ["run-1"],
      };
      const deploys = { ...nightly, id: "s3", name: "Deploys", history: [runNow] } as ScheduleView;
      useAppStore.setState({ schedules: [nightly, deploys] });
      render(RUNS);
      expect(query("automation-run-tag-run-1")!.textContent).toBe(
        "by you, from schedule “Deploys”"
      );
      act(() => query("automation-run-toggle-run-1")!.click());
      expect(query("automation-run-origin-run-1")!.textContent).toBe(
        "You, from schedule “Deploys”"
      );
    });

    it("show without any run, and are narrowed with the rest", () => {
      render([], "a3");
      expect(query("automation-history-empty")).not.toBeNull();
      render([], "a2");
      expect(query("automation-history-empty")).toBeNull();
      expect(toggle()).not.toBeNull();
    });

    it("are cleared with the runs: of the filtered automation, or all", async () => {
      render(RUNS, "a2");
      await openClearConfirm();
      await act(async () => query("automation-history-clear-confirm-confirm")!.click());
      expect(clearAutomationRuns).toHaveBeenLastCalledWith(["run-2"]);
      expect(clearScheduleHistory).toHaveBeenLastCalledWith(["s1"]);
      render(RUNS, null);
      await openClearConfirm();
      await act(async () => query("automation-history-clear-confirm-confirm")!.click());
      expect(clearScheduleHistory).toHaveBeenLastCalledWith(["s1", "s2"]);
    });
  });

  it("has no axe violations with a row open", async () => {
    render(RUNS);
    act(() => query("automation-run-toggle-run-1")!.click());
    await checkA11y(container);
  });
});
