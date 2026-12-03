/**
 * The history row at the product run's narrow sidebar (#6326, hist-r1, hist-r2).
 * The nested run read "Completed · today 01:56:15 · ec8811": "by History caller"
 * was gone with no ellipsis, the palette run read "from pal…", and the ↳ mark
 * pushed the nested row's text 28 px right of its siblings.
 *
 * jsdom does not lay out, so the contract is pinned on the DOM structure plus
 * the rules in `HistorySection.css` that keep it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { withTooltip } from "@/test/tooltip";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { HistoryRunRow } from "./HistoryRunRow";

const CSS = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "HistorySection.css"),
  "utf8"
);

/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (!match) throw new Error(`no CSS rule for ${selector}`);
  return match[1];
}

const today = (h: number, m: number, s: number) => {
  const d = new Date();
  d.setHours(h, m, s, 0);
  return d.toISOString();
};

function run(overrides: Partial<AutomationRun>): AutomationRun {
  return {
    id: "r",
    automationId: "a",
    automationName: "History macro ec8811fa",
    startedAt: today(1, 56, 14),
    endedAt: today(1, 56, 15),
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    targetLabel: "pr-hist-local-ec8811fa",
    origin: "manual",
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
const q = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

function render(...runs: AutomationRun[]) {
  act(() =>
    root.render(
      withTooltip(
        <>
          {runs.map((r) => (
            <HistoryRunRow key={r.id} run={r} expanded={false} onToggle={vi.fn()} showSeconds />
          ))}
        </>
      )
    )
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const NESTED = run({
  id: "nested",
  origin: "run-by-automation",
  startedByName: "History caller ec8811fa",
});
const PALETTE = run({ id: "pal", origin: "palette" });
const BY_HAND = run({ id: "you", origin: "manual" });

describe("the trigger has priority on a narrow row (#6326, hist-r1)", () => {
  it("drops the repeated 'today' so the trigger has the room", () => {
    render(NESTED);
    expect(q("automation-run-time-nested")!.textContent).toBe("01:56:15");
    expect(q("automation-run-time-nested")!.getAttribute("title")).toBeTruthy();
  });

  it("never cuts 'by' / 'from'; only the name in it, keeping its end", () => {
    render(NESTED, PALETTE);
    const prefix = q("automation-run-tag-prefix-nested")!;
    expect(prefix.textContent).toBe("by ");
    expect(prefix.classList.contains("automation-history__tag-fixed")).toBe(true);
    const name = q("automation-run-tag-nested")!.querySelector(".automation-history__tag-name")!;
    expect(name.querySelector(".ui-truncate__tail")!.textContent).toBe("ec8811fa");
    // A trigger without a name keeps its first word.
    expect(q("automation-run-tag-prefix-pal")!.textContent).toBe("from ");
    expect(q("automation-run-tag-pal")!.textContent).toBe("from palette");
    expect(rule(".automation-history__tag-fixed")).toMatch(/flex-shrink:\s*0/);
  });

  it("a cut always shows its ellipsis: the cut part keeps room for it", () => {
    const stub = rule(
      ".automation-history__tag .automation-history__tag-name--long,\n.automation-history__tag-name--long .ui-truncate__head"
    );
    expect(stub).toMatch(/min-width:\s*2\.5em/);
    expect(rule(".automation-history__tag .automation-history__tag-name")).toMatch(
      /flex:\s*0 1 auto/
    );
    render(NESTED);
    expect(
      q("automation-run-tag-nested")!.querySelector(".automation-history__tag-name--long")
    ).not.toBeNull();
    // The trigger shrinks to fit its line: its name gives way, its words stay;
    // where not even that fits, it moves under the rest, whole, with its "·".
    expect(rule(".automation-history__tag")).toMatch(/min-width:\s*0/);
    expect(rule(".automation-history__line")).toMatch(/flex-wrap:\s*wrap/);
    const trigger = rule(".automation-history__trigger");
    expect(trigger).toMatch(/flex:\s*1 1 9em/);
    expect(trigger).toMatch(/max-width:\s*max-content/);
    // The outcome and the time keep their words.
    expect(rule(".automation-history__outcome")).toMatch(/flex:\s*0 0 auto/);
  });

  it("the trigger carries its own '·', so a moved trigger never leaves one dangling", () => {
    render(NESTED);
    const trigger = q("automation-run-tag-nested")!.parentElement!;
    expect(trigger.classList.contains("automation-history__trigger")).toBe(true);
    expect(trigger.firstElementChild!.classList.contains("automation-history__sep")).toBe(true);
  });

  it("puts the whole line in its tooltip", () => {
    render(NESTED);
    const line = q("automation-run-time-nested")!.parentElement!;
    expect(line.getAttribute("title")).toBe("Completed · 01:56:15 · by History caller ec8811fa");
  });
});

describe("every row's text starts at the same x (#6326, hist-r2)", () => {
  it("draws who started it after the name, not in a column before it", () => {
    render(BY_HAND, NESTED);
    for (const id of ["you", "nested"]) {
      const toggle = q(`automation-run-toggle-${id}`)!;
      // The same columns before the text on every row: chevron, outcome, text.
      const columns = Array.from(toggle.children).map((c) =>
        ["chevron", "outcome-icon", "main"].find((name) =>
          c.classList.contains(`automation-history__${name}`)
        )
      );
      expect(columns).toEqual(["chevron", "outcome-icon", "main"]);
    }
    const mark = q("automation-run-origin-icon-nested")!;
    const nameLine = mark.parentElement!;
    expect(nameLine.classList.contains("automation-history__name-line")).toBe(true);
    expect(nameLine.firstElementChild!.getAttribute("data-testid")).toBe(
      "automation-run-name-nested"
    );
    expect(rule(".automation-history__origin")).toMatch(/flex-shrink:\s*0/);
  });
});
