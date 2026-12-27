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
import { freezeDate } from "@/test/frozenDate";

freezeDate();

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
            <HistoryRunRow
              key={r.id}
              run={r}
              expanded={false}
              onToggle={vi.fn()}
              onRemove={vi.fn()}
              showSeconds
            />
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

  it("when cut, cuts only the name in the trigger, never its words", () => {
    // The trigger moves to its own line before it is cut (#6318); a cut then
    // takes only the name, with its ellipsis, and the words stay whole.
    expect(rule(".automation-history__tag-fixed")).toMatch(/flex-shrink:\s*0/);
    expect(rule(".automation-history__tag .automation-history__tag-name")).toMatch(
      /flex:\s*0 1 auto/
    );
    const tag = rule(".ui-badge.automation-history__tag");
    expect(tag).toMatch(/min-width:\s*0/);
    expect(tag).toMatch(/overflow:\s*hidden/);
    render(NESTED);
    const name = q("automation-run-tag-nested")!.querySelector(".automation-history__tag-name")!;
    expect(name.classList.contains("ui-truncate--middle")).toBe(true);
    // The outcome and the time keep their words.
    expect(rule(".automation-history__outcome")).toMatch(/flex:\s*0 0 auto/);
  });

  it("puts the whole line in its tooltip", () => {
    render(NESTED);
    const line = q("automation-run-time-nested")!.closest(".automation-history__line")!;
    expect(line.getAttribute("title")).toBe(
      "by History caller ec8811fa · on pr-hist-local-ec8811fa · 01:56:15 · Completed"
    );
  });
});

describe("every row's text starts at the same x (#6326, hist-r2)", () => {
  it("draws who started it after the name, not in a column before it", () => {
    render(BY_HAND, NESTED);
    for (const id of ["you", "nested"]) {
      const toggle = q(`automation-run-toggle-${id}`)!;
      // The same columns before the text on every row: chevron, outcome, text;
      // the row menu's "…" after it (#7967).
      const columns = Array.from(toggle.children).map((c) =>
        ["chevron", "outcome-icon", "main", "more"].find((name) =>
          c.classList.contains(`automation-history__${name}`)
        )
      );
      expect(columns).toEqual(["chevron", "outcome-icon", "main", "more"]);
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

describe("every run is a two-line row that never wraps (#8076)", () => {
  it("is a shared two-line row: the name on line 1, every other part on line 2", () => {
    render(NESTED, BY_HAND);
    for (const id of ["nested", "you"]) {
      const toggle = q(`automation-run-toggle-${id}`)!;
      expect(toggle.classList.contains("ui-row--two-line")).toBe(true);
      const main = toggle.querySelector(".automation-history__main")!;
      // Exactly two lines: the name's and the parts'.
      expect(Array.from(main.children).map((c) => c.className)).toEqual([
        "automation-history__name-line",
        "automation-history__line",
      ]);
    }
    // The row takes its height and padding from the shared density, not its own.
    expect(rule(".automation-history__row")).not.toMatch(/min-height|padding-block/);
  });

  it("keeps line 2 on one line: the outcome and time stay whole, the rest gives way", () => {
    // One line tall, and nothing below it.
    expect(rule(".automation-history__line")).toMatch(/height:\s*1lh/);
    expect(rule(".automation-history__line")).toMatch(/overflow:\s*hidden/);
    expect(rule(".automation-history__parts")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".automation-history__parts")).toMatch(/flex-wrap:\s*nowrap/);
    // Never shrunk to a stub: a part is whole, left out, or the one that is
    // cut (historyLineFit.ts).
    expect(rule(".automation-history__part")).toMatch(/flex:\s*0 0 auto/);
    expect(rule('.automation-history__part[data-fit="cut"]')).toMatch(/flex-shrink:\s*1/);
    // A part left out takes no room, but stays in the text and the tooltip.
    expect(rule(".automation-history__part[hidden]")).toMatch(/display:\s*none/);
    render(NESTED);
    const parts = q("automation-run-toggle-nested")!.querySelectorAll(".automation-history__part");
    // In the DOM (and to a screen reader) they read in their order.
    expect(Array.from(parts).map((p) => p.getAttribute("data-part"))).toEqual([
      "tag",
      "target",
      "time",
      "outcome",
    ]);
  });

  it("names the whole cut line in its tooltip", () => {
    render(NESTED);
    const line = q("automation-run-toggle-nested")!.querySelector(".automation-history__line")!;
    expect(line.getAttribute("title")).toBe(
      "by History caller ec8811fa · on pr-hist-local-ec8811fa · 01:56:15 · Completed"
    );
  });
});

describe("an open run's details never break a value mid-word (#8076)", () => {
  function renderOpen(r: AutomationRun) {
    act(() =>
      root.render(
        withTooltip(
          <HistoryRunRow run={r} expanded onToggle={vi.fn()} onRemove={vi.fn()} showSeconds />
        )
      )
    );
  }

  it("lays a value out as whole pieces, each cut on its one line, keeping a name's end", () => {
    renderOpen(NESTED);
    const origin = q("automation-run-origin-nested")!;
    const target = q("automation-run-target-nested")!;
    const when = q("automation-run-when-nested")!;
    for (const dd of [origin, target, when]) {
      // One shared cut per piece, with its tooltip for the whole text.
      const pieces = dd.querySelectorAll(".automation-history__value > .automation-history__piece");
      expect(pieces.length, dd.getAttribute("data-testid")!).toBeGreaterThan(0);
      for (const piece of Array.from(pieces)) {
        const cut = piece.querySelector(".ui-truncate")!;
        expect(cut).not.toBeNull();
        expect(cut.hasAttribute("data-full-text-tooltip")).toBe(true);
      }
    }
    // Names keep the end that tells them apart.
    expect(target.querySelector(".ui-truncate__tail")!.textContent).toBe("ec8811fa");
    expect(target.textContent).toBe("pr-hist-local-ec8811fa");
    // The time and how long it took are two pieces: the second moves down whole.
    expect(
      Array.from(when.querySelectorAll(".automation-history__piece")).map((p) => p.textContent)
    ).toEqual(["today 01:56:14", " · took 1s"]);
  });

  it("never breaks a word to fit: the values' cell does not break inside words", () => {
    // The facts are the shared DetailsList (#9678): its value cell breaks a word
    // only when that word alone is wider than the line, never anywhere.
    const shared = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "DetailsList.css"),
      "utf8"
    );
    expect(shared).not.toMatch(/overflow-wrap:\s*anywhere/);
    expect(shared).not.toMatch(/word-break:\s*break-all/);
    expect(shared).toMatch(/min-width:\s*0/);
    // A value of pieces clips the separator strip and never wraps inside a piece.
    expect(rule(".automation-history__facts dd:has(> .automation-history__value)")).toMatch(
      /overflow:\s*hidden/
    );
    expect(rule(".automation-history__value")).toMatch(/white-space:\s*nowrap/);
    // A piece that does not fit goes to the next line whole, never broken.
    expect(rule(".automation-history__value")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(".automation-history__piece")).toMatch(/max-width:\s*100%/);
  });
});
