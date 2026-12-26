/**
 * Which parts of a history row's second line stay when it is short of room
 * (#8118). In the product run two runs of "Deploy smoke" on two terminals
 * both read "00:41:27 · Completed": the terminal, the one part that told them
 * apart, was the first to go. Now the trigger goes first, and a twin run
 * keeps its terminal, cut so the part where the names part stays.
 *
 * jsdom does not lay out: the line's width and the text widths are pinned
 * (six pixels a character), so the fit runs as it does in the app.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/textMeasure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/textMeasure")>()),
  textMeasurer: () => (text: string) => Array.from(text).length * 6,
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { freezeDate } from "@/test/frozenDate";
import type { AutomationRun } from "@/types/generated/AutomationRun";
import { HistoryRunRow } from "./HistoryRunRow";

freezeDate();

const SSH = "pr-auto-ssh-0c243c7e";
const LOCAL = "pr-auto-local-0c243c7e";
const TWINS = [SSH, LOCAL];

function run(id: string, targetLabel: string): AutomationRun {
  const ended = new Date();
  ended.setHours(0, 41, 27, 0);
  return {
    id,
    automationId: "deploy",
    automationName: "Deploy smoke",
    startedAt: ended.toISOString(),
    endedAt: ended.toISOString(),
    status: "completed",
    stepsCompleted: 1,
    total: 1,
    targetLabel,
    origin: "manual",
  };
}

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
  vi.restoreAllMocks();
});

function render(width: number, runs: AutomationRun[], twinTargets?: readonly string[]) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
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
              twinTargets={twinTargets}
            />
          ))}
        </>
      )
    )
  );
}

const part = (id: string, key: string) =>
  container
    .querySelector(`[data-testid="automation-run-toggle-${id}"]`)!
    .querySelector<HTMLElement>(`.automation-history__part[data-part="${key}"]`)!;
const shown = (id: string) =>
  ["tag", "target", "time", "outcome"].filter((key) => !part(id, key).hidden);

describe("a history row keeps its terminal before its trigger (#8118)", () => {
  it("leaves the trigger out first, and cuts the terminal in its middle", () => {
    // "by you" 36 + "on pr-auto-ssh-0c243c7e" 138 + "00:41:27" 48 + "Completed" 54.
    render(200, [run("a", SSH)]);
    expect(shown("a")).toEqual(["target", "time", "outcome"]);
    expect(part("a", "target").dataset.fit).toBe("cut");
  });

  it("shows every part when they all fit", () => {
    render(400, [run("a", SSH)]);
    expect(shown("a")).toEqual(["tag", "target", "time", "outcome"]);
  });
});

describe("two runs told apart only by their terminal read apart (#8118)", () => {
  it("keep their terminals at the narrowest sidebar, where their names part", () => {
    render(139, [run("ssh", SSH), run("local", LOCAL)], TWINS);
    for (const id of ["ssh", "local"]) expect(shown(id)).toEqual(["target"]);
    const tail = (id: string) =>
      container
        .querySelector(`[data-testid="automation-run-row-target-${id}"]`)!
        .querySelector(".ui-truncate__tail")!.textContent;
    expect(tail("ssh")).toBe("ssh-0c243c7e");
    expect(tail("local")).toBe("local-0c243c7e");
  });

  it("say their outcome by its icon when the word gave way", () => {
    render(139, [run("ssh", SSH)], TWINS);
    const icon = container.querySelector('[data-testid="automation-run-outcome-icon-ssh"]')!;
    expect(icon.getAttribute("role")).toBe("img");
    expect(icon.getAttribute("aria-label")).toBe("Completed");
    expect(icon.getAttribute("aria-hidden")).toBeNull();
  });

  it("keep the outcome word, and its icon hidden from readers, while it fits", () => {
    render(400, [run("ssh", SSH)], TWINS);
    expect(shown("ssh")).toEqual(["tag", "target", "time", "outcome"]);
    const icon = container.querySelector('[data-testid="automation-run-outcome-icon-ssh"]')!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.getAttribute("aria-label")).toBeNull();
  });
});

describe("a run whose failures were tolerated says when and where it ran (#9095)", () => {
  // At the default sidebar (260 px) the line has about 200 px. Its neighbours
  // read "on prod-web · 00:41:27 · Completed"; it read only "00:41:27 ·
  // Completed, 1 step failed", the one warning run that did not say where.
  const tolerated = (): AutomationRun => ({
    ...run("warn", "prod-web"),
    continuedFailures: 1,
  });

  it("keeps its terminal and time beside the short warning at the default width", () => {
    // "on prod-web" 66 + "00:41:27" 48 + "1 step failed" 78 = 192.
    render(200, [tolerated()]);
    expect(shown("warn")).toEqual(["target", "time", "outcome"]);
    expect(part("warn", "target").dataset.fit).toBe("full");
    expect(part("warn", "outcome").textContent).toContain("1 step failed");
    expect(part("warn", "outcome").textContent).not.toContain("Completed");
  });

  it("reads like its successful neighbour at the same width", () => {
    render(200, [run("ok", "prod-web"), tolerated()]);
    expect(shown("warn")).toEqual(shown("ok"));
  });

  it("keeps the whole outcome in the line's tooltip", () => {
    render(200, [tolerated()]);
    const line = container
      .querySelector('[data-testid="automation-run-toggle-warn"]')!
      .querySelector(".automation-history__line")!;
    expect(line.getAttribute("title")).toBe(
      "by you · on prod-web · 00:41:27 · Completed, 1 step failed"
    );
  });
});
