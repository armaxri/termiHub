import { describe, it, expect } from "vitest";
import {
  stampWindowId,
  buildWindowsMeta,
  collectWindowIds,
  hasWindowDimension,
  planWindowRestore,
  assembleWindowedGroups,
  promoteSaverToMain,
  restoreFocusWindowId,
} from "./windowPersistence";
import { MAIN_WINDOW_LABEL } from "@/types/window";
import type { WorkspaceTabGroupDef } from "@/types/workspace";

/** A minimal leaf group for tests. */
function group(name: string, windowId?: string): WorkspaceTabGroupDef {
  return {
    name,
    layout: { type: "leaf", tabs: [] },
    ...(windowId ? { windowId } : {}),
  };
}

describe("stampWindowId", () => {
  it("omits windowId for the main window (legacy-compatible shape)", () => {
    const stamped = stampWindowId([group("A"), group("B")], MAIN_WINDOW_LABEL);
    expect(stamped.every((g) => g.windowId === undefined)).toBe(true);
    expect("windowId" in stamped[0]).toBe(false);
  });

  it("stamps a secondary window id onto every group", () => {
    const stamped = stampWindowId([group("A"), group("B")], "win-1");
    expect(stamped.map((g) => g.windowId)).toEqual(["win-1", "win-1"]);
  });

  it("overwrites a stale windowId when re-stamping to main", () => {
    const stamped = stampWindowId([group("A", "win-9")], MAIN_WINDOW_LABEL);
    expect("windowId" in stamped[0]).toBe(false);
  });

  it("overwrites a stale windowId when re-stamping to another window", () => {
    const stamped = stampWindowId([group("A", "win-1")], "win-2");
    expect(stamped[0].windowId).toBe("win-2");
  });

  it("does not mutate the input groups", () => {
    const input = [group("A")];
    stampWindowId(input, "win-1");
    expect(input[0].windowId).toBeUndefined();
  });
});

describe("collectWindowIds", () => {
  it("returns just main when every group is unassigned", () => {
    expect(collectWindowIds([group("A"), group("B")])).toEqual([MAIN_WINDOW_LABEL]);
  });

  it("lists main first then secondary windows in first-appearance order", () => {
    const groups = [group("A", "win-2"), group("B"), group("C", "win-1"), group("D", "win-2")];
    expect(collectWindowIds(groups)).toEqual([MAIN_WINDOW_LABEL, "win-2", "win-1"]);
  });

  it("omits main when no group lives in it", () => {
    expect(collectWindowIds([group("A", "win-1"), group("B", "win-1")])).toEqual(["win-1"]);
  });

  it("returns main for an empty group list", () => {
    expect(collectWindowIds([])).toEqual([MAIN_WINDOW_LABEL]);
  });
});

describe("buildWindowsMeta", () => {
  it("is undefined for a single main window (legacy shape)", () => {
    expect(buildWindowsMeta([group("A"), group("B")])).toBeUndefined();
  });

  it("lists every window when the layout spans more than one", () => {
    const meta = buildWindowsMeta([group("A"), group("B", "win-1")]);
    expect(meta).toEqual([{ id: MAIN_WINDOW_LABEL }, { id: "win-1" }]);
  });

  it("preserves an empty window (owns no groups) via extraWindowIds", () => {
    // win-2 holds no tab group but must still round-trip (#1902 empty window).
    const meta = buildWindowsMeta([group("A"), group("B", "win-1")], ["win-2"]);
    expect(meta).toEqual([{ id: MAIN_WINDOW_LABEL }, { id: "win-1" }, { id: "win-2" }]);
  });

  it("ignores an extra id that already owns groups and drops an extra main", () => {
    const meta = buildWindowsMeta([group("A", "win-1")], ["win-1", MAIN_WINDOW_LABEL]);
    expect(meta).toEqual([{ id: "win-1" }]);
  });
});

describe("hasWindowDimension", () => {
  it("is false for a legacy layout", () => {
    expect(hasWindowDimension([group("A"), group("B")])).toBe(false);
  });

  it("is true when a group carries a secondary windowId", () => {
    expect(hasWindowDimension([group("A"), group("B", "win-1")])).toBe(true);
  });

  it("is true when windows[] declares a secondary window even with no assigned group", () => {
    expect(hasWindowDimension([group("A")], [{ id: MAIN_WINDOW_LABEL }, { id: "win-3" }])).toBe(
      true
    );
  });

  it("is false when windows[] holds only main", () => {
    expect(hasWindowDimension([group("A")], [{ id: MAIN_WINDOW_LABEL }])).toBe(false);
  });
});

describe("planWindowRestore", () => {
  it("puts every group into the main window for a legacy layout", () => {
    const plan = planWindowRestore([group("A"), group("B")]);
    expect(plan).toHaveLength(1);
    expect(plan[0].windowId).toBe(MAIN_WINDOW_LABEL);
    expect(plan[0].isMain).toBe(true);
    expect(plan[0].tabGroups.map((g) => g.name)).toEqual(["A", "B"]);
  });

  it("partitions groups by window, main first", () => {
    const groups = [group("A"), group("B", "win-1"), group("C", "win-1"), group("D", "win-2")];
    const plan = planWindowRestore(groups, [
      { id: MAIN_WINDOW_LABEL },
      { id: "win-1" },
      { id: "win-2" },
    ]);
    expect(plan.map((e) => e.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-1", "win-2"]);
    expect(plan[0].tabGroups.map((g) => g.name)).toEqual(["A"]);
    expect(plan[1].tabGroups.map((g) => g.name)).toEqual(["B", "C"]);
    expect(plan[2].tabGroups.map((g) => g.name)).toEqual(["D"]);
    expect(plan.map((e) => e.isMain)).toEqual([true, false, false]);
  });

  it("preserves an empty declared window as an entry with no groups", () => {
    const plan = planWindowRestore(
      [group("A"), group("B", "win-1")],
      [{ id: MAIN_WINDOW_LABEL }, { id: "win-1" }, { id: "win-2" }]
    );
    const empty = plan.find((e) => e.windowId === "win-2");
    expect(empty).toBeDefined();
    expect(empty?.tabGroups).toEqual([]);
  });

  it("honours the declared window order over first-appearance order", () => {
    const groups = [group("A", "win-2"), group("B", "win-1")];
    const plan = planWindowRestore(groups, [
      { id: MAIN_WINDOW_LABEL },
      { id: "win-1" },
      { id: "win-2" },
    ]);
    expect(plan.map((e) => e.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-1", "win-2"]);
  });

  it("falls back to first-appearance order for windows not declared", () => {
    const groups = [group("A", "win-2"), group("B", "win-1")];
    const plan = planWindowRestore(groups);
    // main is always synthesised first even when it owns no groups.
    expect(plan.map((e) => e.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-2", "win-1"]);
    expect(plan[0].tabGroups).toEqual([]);
  });

  it("round-trips a stamped capture back into the same partition", () => {
    const captured = [
      ...stampWindowId([group("A"), group("B")], MAIN_WINDOW_LABEL),
      ...stampWindowId([group("C")], "win-1"),
    ];
    const windows = buildWindowsMeta(captured);
    const plan = planWindowRestore(captured, windows);
    expect(plan.map((e) => e.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-1"]);
    expect(plan[0].tabGroups.map((g) => g.name)).toEqual(["A", "B"]);
    expect(plan[1].tabGroups.map((g) => g.name)).toEqual(["C"]);
  });
});

describe("assembleWindowedGroups (#1925)", () => {
  it("produces the legacy shape for a single main window", () => {
    const result = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("A"), group("B")] },
    ]);
    expect(result.windows).toBeUndefined();
    expect(result.tabGroups.every((g) => g.windowId === undefined)).toBe(true);
  });

  it("stamps each window's groups and records windows[] main-first", () => {
    const result = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("A")] },
      { windowId: "win-1", tabGroups: [group("B")] },
    ]);
    expect(result.windows).toEqual([{ id: MAIN_WINDOW_LABEL }, { id: "win-1" }]);
    expect(result.tabGroups.map((g) => g.windowId)).toEqual([undefined, "win-1"]);
    // Round-trips: assembling then planning recovers the per-window partition.
    const plan = planWindowRestore(result.tabGroups, result.windows);
    expect(plan.map((e) => e.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-1"]);
    expect(plan[1].tabGroups.map((g) => g.name)).toEqual(["B"]);
  });

  it("records a secondary window that owns no groups as an empty window", () => {
    const result = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("A")] },
      { windowId: "win-1", tabGroups: [] },
    ]);
    // win-1 carries no group, so it survives only via the explicit windows[] entry.
    expect(result.windows).toEqual([{ id: MAIN_WINDOW_LABEL }, { id: "win-1" }]);
    expect(result.tabGroups.map((g) => g.name)).toEqual(["A"]);
    const plan = planWindowRestore(result.tabGroups, result.windows);
    expect(plan.find((e) => e.windowId === "win-1")?.tabGroups).toEqual([]);
  });
});

describe("window geometry (#7057)", () => {
  const g1 = { x: 10, y: 20, width: 900, height: 700 };
  const g2 = { x: 1500, y: 40, width: 800, height: 600, maximized: true };

  it("keeps the legacy shape when no geometry is known", () => {
    expect(buildWindowsMeta([group("a")])).toBeUndefined();
    expect(
      assembleWindowedGroups([{ windowId: MAIN_WINDOW_LABEL, tabGroups: [group("a")] }]).windows
    ).toBeUndefined();
  });

  it("records a single main window's geometry", () => {
    const { windows } = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("a")], geometry: g1 },
    ]);
    expect(windows).toEqual([{ id: MAIN_WINDOW_LABEL, geometry: g1 }]);
  });

  it("records each window's geometry, empty windows included", () => {
    const { windows } = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("a")], geometry: g1 },
      { windowId: "win-2", tabGroups: [], geometry: g2 },
    ]);
    expect(windows).toEqual([
      { id: MAIN_WINDOW_LABEL, geometry: g1 },
      { id: "win-2", geometry: g2 },
    ]);
  });

  it("hands each window's saved geometry to its restore entry", () => {
    const plan = planWindowRestore(
      [group("a"), group("b", "win-2")],
      [
        { id: MAIN_WINDOW_LABEL, geometry: g1 },
        { id: "win-2", geometry: g2 },
      ]
    );
    expect(plan.map((e) => e.geometry)).toEqual([g1, g2]);
    expect(planWindowRestore([group("a")])[0]).not.toHaveProperty("geometry");
  });

  it("does not treat a main-only geometry as a window dimension", () => {
    expect(hasWindowDimension([group("a")], [{ id: MAIN_WINDOW_LABEL, geometry: g1 }])).toBe(false);
  });
});

describe("promoteSaverToMain (#7303)", () => {
  const group = (name: string): WorkspaceTabGroupDef =>
    ({ name, layout: { type: "leaf", tabs: [] } }) as unknown as WorkspaceTabGroupDef;

  it("leaves the layouts alone while a main window is open", () => {
    const layouts = [
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("a")] },
      { windowId: "win-1", tabGroups: [group("b")] },
    ];
    expect(promoteSaverToMain(layouts, "win-1")).toBe(layouts);
  });

  it("records the saving window as main once the main window is gone", () => {
    const geometry = { x: 1, y: 2, width: 300, height: 200 };
    const layouts = [
      { windowId: "win-1", tabGroups: [group("other")] },
      { windowId: "win-2", tabGroups: [group("mine")], geometry },
    ];
    const promoted = promoteSaverToMain(layouts, "win-2");
    expect(promoted.map((l) => l.windowId)).toEqual([MAIN_WINDOW_LABEL, "win-1"]);
    expect(promoted[0].geometry).toEqual(geometry);

    // A lone Dock-reopened window saves the legacy single-window shape, so the
    // next start restores its tabs into the primary window.
    const alone = assembleWindowedGroups(
      promoteSaverToMain([{ windowId: "win-3", tabGroups: [group("solo")] }], "win-3")
    );
    expect(alone.tabGroups).toHaveLength(1);
    expect(alone.tabGroups[0].windowId).toBeUndefined();
    expect(alone.windows).toBeUndefined();
  });

  it("changes nothing when the saving window reported no slice", () => {
    const layouts = [{ windowId: "win-1", tabGroups: [group("a")] }];
    expect(promoteSaverToMain(layouts, "win-9")).toBe(layouts);
  });
});

describe("focused window (#8684)", () => {
  it("records the window that had focus", () => {
    const { windows } = assembleWindowedGroups([
      { windowId: MAIN_WINDOW_LABEL, tabGroups: [group("a")] },
      { windowId: "win-2", tabGroups: [group("b")], focused: true },
    ]);
    expect(windows).toEqual([{ id: MAIN_WINDOW_LABEL }, { id: "win-2", focused: true }]);
  });

  it("keeps the mark when the saving window takes the main role", () => {
    const { windows } = assembleWindowedGroups(
      promoteSaverToMain(
        [
          { windowId: "win-1", tabGroups: [group("a")], focused: true },
          { windowId: "win-2", tabGroups: [group("b")] },
        ],
        "win-1"
      )
    );
    expect(windows).toEqual([{ id: MAIN_WINDOW_LABEL, focused: true }, { id: "win-2" }]);
  });

  it("carries the mark into the restore plan and picks it as the focus", () => {
    const plan = planWindowRestore(
      [group("a"), group("b", "win-2")],
      [{ id: MAIN_WINDOW_LABEL }, { id: "win-2", focused: true }]
    );
    expect(plan.map((e) => e.focused ?? false)).toEqual([false, true]);
    expect(restoreFocusWindowId(plan)).toBe("win-2");
  });

  it("focuses the main window for a session saved without a focused window", () => {
    const plan = planWindowRestore(
      [group("a"), group("b", "win-2")],
      [{ id: MAIN_WINDOW_LABEL }, { id: "win-2" }]
    );
    expect(restoreFocusWindowId(plan)).toBe(MAIN_WINDOW_LABEL);
    expect(restoreFocusWindowId(planWindowRestore([group("a")]))).toBe(MAIN_WINDOW_LABEL);
  });
});
