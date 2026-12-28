/**
 * A network history row's hover hints use the shared Tooltip, never a native
 * `title=` (#9828). A failed run's reason names the raw error; a cut summary
 * shows its full text (`TruncatedText`); line 2 names all its parts once one
 * of them has given way, and says nothing while every part is in view.
 *
 * jsdom does not lay out: the line's width and the text widths are pinned
 * (six pixels a character), so the line fit runs as it does in the app.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/utils/textMeasure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/textMeasure")>()),
  textMeasurer: () => (text: string) => Array.from(text).length * 6,
}));

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import type { NetworkToolRun } from "@/types/network";
import { NetworkToolHistoryRow } from "./NetworkToolHistoryRow";

const done: NetworkToolRun = {
  id: "p1",
  tool: "ping",
  params: { host: "alpha.example", intervalMs: 1000, count: 4 },
  runLocation: { kind: "thisComputer" },
  startedAt: "2026-09-26T10:00:00Z",
  endedAt: "2026-09-26T10:00:04Z",
  status: "completed",
  summary: "alpha.example: 4/4 received",
};

const failed: NetworkToolRun = {
  ...done,
  id: "p2",
  status: "error",
  summary: "",
  error: "failed to lookup address information: nodename nor servname provided",
};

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

function render(run: NetworkToolRun, width = 1000) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  act(() =>
    root.render(
      withTooltip(
        <ul>
          <NetworkToolHistoryRow
            run={run}
            name="ping"
            agentNames={{}}
            onView={vi.fn()}
            onRemove={vi.fn()}
          />
        </ul>
      )
    )
  );
  return container.querySelector<HTMLElement>('[data-testid="network-history-row"]')!;
}

const line = (row: HTMLElement) => row.querySelector<HTMLElement>(".automation-history__line")!;
const summary = (row: HTMLElement) =>
  row.querySelector<HTMLElement>('[data-testid="network-history-summary"]')!;

describe("NetworkToolHistoryRow: shared tooltips, no native title (#9828)", () => {
  it("puts no native title anywhere in the row", () => {
    for (const run of [done, failed]) {
      const row = render(run, 40);
      expect(row.querySelectorAll("[title]")).toHaveLength(0);
      expect(row.hasAttribute("title")).toBe(false);
    }
  });

  it("names a failed run's raw error in the shared tooltip of its reason", () => {
    const row = render(failed);
    expect(summary(row).textContent).toBe("Host name not found");
    expect(tooltipOf(summary(row))).toContain("nodename nor servname");
  });

  it("shows a cut summary in full through TruncatedText", () => {
    const row = render(done);
    expect(summary(row).classList.contains("ui-truncate")).toBe(true);
    expect(summary(row).hasAttribute("data-full-text-tooltip")).toBe(true);
  });

  it("names every part of line 2 once one has given way", () => {
    const row = render(done, 60);
    const hidden = row.querySelectorAll('.automation-history__part[data-fit="hidden"]');
    expect(hidden.length).toBeGreaterThan(0);
    expect(tooltipOf(line(row))).toBe(
      [...row.querySelectorAll(".automation-history__part")]
        .map((part) => part.textContent!.replace("·", ""))
        .join(" · ")
    );
  });

  it("gives line 2 no tooltip while every part is in view", () => {
    const row = render(done, 1000);
    expect(row.querySelectorAll('.automation-history__part:not([data-fit="full"])')).toHaveLength(
      0
    );
    expect(tooltipOf(line(row))).toBeNull();
  });
});
