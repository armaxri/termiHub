/**
 * #8717: the one ranking table keeps CPU, Mem and the notification bell in a
 * busy 800 px bar (an SSH tab, live host stats, warnings, counts), while
 * lower-ranked items leave first.
 */
import { describe, expect, it } from "vitest";
import { computeStatusBarCollapse, type CollapseSlot } from "./statusBarCollapse";
import {
  STATUS_BAR_RANKS,
  WARNING_COMPACT_RANK,
  WARNING_HIDE_RANK,
  statusBarRank,
  type StatusBarRankId,
} from "./statusBarRanks";

interface Busy {
  id: StatusBarRankId;
  full: number;
  compact?: number;
  warning?: boolean;
  side?: "left" | "right";
}

/** Widths measured in the busy visual scenario (tests/visual/statusBarCollapse.spec.ts). */
const BUSY: Busy[] = [
  { id: "schedules", full: 134, compact: 33, warning: true },
  { id: "ssh", full: 284, compact: 160 },
  // Beside the SSH chip for the same host: its icon alone (#8717).
  { id: "monitoring", full: 24 },
  { id: "metric-cpu", full: 63 },
  { id: "metric-mem", full: 67 },
  { id: "metric-disk", full: 64, warning: true },
  { id: "metric-swap", full: 70 },
  { id: "metric-net", full: 158 },
  { id: "services", full: 82, compact: 35 },
  { id: "agents", full: 157, compact: 48, warning: true },
  { id: "update", full: 70, side: "right" },
  { id: "notifications", full: 24, side: "right" },
];

/** A slot as the layout ranks it: a warning is raised the way the bar raises it. */
function slot(item: Busy): CollapseSlot {
  const rank = statusBarRank(item.id);
  return {
    id: item.id,
    priority: item.warning ? Math.max(rank.priority, WARNING_HIDE_RANK) : rank.priority,
    compactPriority: item.warning
      ? Math.max(rank.compactPriority ?? rank.priority, WARNING_COMPACT_RANK)
      : rank.compactPriority,
    side: item.side ?? "left",
    full: item.full,
    compact: item.compact ?? null,
  };
}

/** The bar's room at an 800 px window: its padding and the empty centre taken off. */
const AVAILABLE_800 = 776;

function layout800(items: Busy[] = BUSY) {
  return computeStatusBarCollapse({
    slots: items.map(slot),
    available: AVAILABLE_800,
    gap: 8,
    overflowWidth: 64,
  });
}

describe("status bar ranks (#8717)", () => {
  it("keeps CPU, Mem and the bell in a busy 800 px bar", () => {
    const { hidden } = layout800();
    for (const id of ["metric-cpu", "metric-mem", "notifications", "ssh", "monitoring"]) {
      expect(hidden, id).not.toContain(id);
    }
  });

  it("lets Swap, Net, the neutral counts and the develop badge leave first", () => {
    const { hidden } = layout800();
    expect(hidden).toEqual(
      expect.arrayContaining(["metric-swap", "metric-net", "services", "update"])
    );
  });

  it("ranks the bell with the lock, and both above every metric", () => {
    expect(STATUS_BAR_RANKS.notifications.priority).toBe(
      STATUS_BAR_RANKS["credential-store"].priority
    );
    const metrics = (["metric-cpu", "metric-mem", "metric-disk"] as const).map(
      (id) => STATUS_BAR_RANKS[id].priority
    );
    expect(STATUS_BAR_RANKS.notifications.priority).toBeGreaterThan(Math.max(...metrics));
  });

  it("ranks the develop badge below Mem, CPU and Disk", () => {
    const lowest = Math.min(
      ...(["metric-cpu", "metric-mem", "metric-disk"] as const).map(
        (id) => STATUS_BAR_RANKS[id].priority
      )
    );
    expect(STATUS_BAR_RANKS.update.priority).toBeLessThan(lowest);
  });

  it("would have pushed Mem out with the host named twice", () => {
    // The host-stats item with its own copy of the name (before #8717).
    const named = BUSY.map((item) => (item.id === "monitoring" ? { ...item, full: 245 } : item));
    expect(layout800(named).hidden).toContain("metric-mem");
  });
});

describe("the Automations chip's rank (#9552)", () => {
  it("sits beside Schedules: shortens with the neutral counts, leaves just after Schedules", () => {
    const { automations, schedules } = STATUS_BAR_RANKS;
    expect(automations.compactPriority).toBe(schedules.compactPriority);
    expect(automations.priority).toBeGreaterThan(schedules.priority);
    expect(automations.priority).toBeLessThan(WARNING_HIDE_RANK);
  });
});

describe("the Docker chip's rank (#10267)", () => {
  it("ranks with the other session chips", () => {
    expect(statusBarRank("docker")).toEqual(STATUS_BAR_RANKS["local-shell"]);
    expect(statusBarRank("docker")).toEqual({ priority: 100, compactPriority: 90 });
  });
});
