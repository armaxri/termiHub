import { describe, it, expect } from "vitest";
import {
  holdBackCandidate,
  makeWayCandidate,
  SHORT_STACK_ROOM,
  splitStack,
  stackCapacityFor,
  VISIBLE_TOASTS,
  type StackEntry,
  type StackKind,
} from "./toastStackModel";
import { stackRoom, type Box, type ToastZone } from "./toastAvoid";

/** A stack from kinds, newest first. */
function stackOf(...kinds: StackKind[]): StackEntry[] {
  return kinds.map((kind, i) => ({ sonnerId: `s${i}`, id: `t${i}`, kind }));
}

describe("toast stack ranking (#8553)", () => {
  it("splits the stack at its capacity, newest first", () => {
    const { visible, hidden } = splitStack(stackOf("plain", "failure", "offer", "failure"), 3);
    expect(visible.map((e) => e.id)).toEqual(["t0", "t1", "t2"]);
    expect(hidden.map((e) => e.id)).toEqual(["t3"]);
  });

  it("holds back the oldest plain toast in view while a failure is out of view", () => {
    const entries = stackOf("plain", "plain", "plain", "failure", "failure");
    expect(holdBackCandidate(entries, 3)?.id).toBe("t2");
  });

  it("holds nothing back while every failure is in view", () => {
    expect(holdBackCandidate(stackOf("failure", "plain", "plain", "plain"), 3)).toBeNull();
    expect(holdBackCandidate(stackOf("plain", "plain"), 3)).toBeNull();
  });

  it("never holds back an undo offer or a loading toast", () => {
    expect(holdBackCandidate(stackOf("offer", "loading", "offer", "failure"), 3)).toBeNull();
  });

  it("ranks warnings with failures, ahead of a plain toast", () => {
    expect(holdBackCandidate(stackOf("offer", "plain", "failure", "failure"), 3)?.id).toBe("t1");
  });

  it("works at a capacity of one (docked or pinned)", () => {
    expect(holdBackCandidate(stackOf("plain", "failure"), 1)?.id).toBe("t0");
  });
});

/** A stack from `[kind, actionable]` pairs, newest first. */
function actionStack(...items: [StackKind, boolean][]): StackEntry[] {
  return items.map(([kind, actionable], i) => ({
    sonnerId: `s${i}`,
    id: `t${i}`,
    kind,
    actionable,
  }));
}

describe("an actionable toast is never collapsed behind '+N more' (#8878)", () => {
  it("holds back a newer warning without a button for a warning with one", () => {
    // The workspace import: "Imported 1 workspace" with Review…, then the
    // plain "needs attention" warning on top of it.
    const entries = actionStack(["failure", false], ["failure", true]);
    expect(makeWayCandidate(entries, 1)?.id).toBe("t0");
  });

  it("holds back a plain confirmation for an undo offer", () => {
    expect(makeWayCandidate(actionStack(["plain", false], ["offer", true]), 1)?.id).toBe("t0");
  });

  it("never holds back a failure for an undo offer", () => {
    expect(makeWayCandidate(actionStack(["failure", false], ["offer", true]), 1)).toBeNull();
  });

  it("never holds back a loading toast", () => {
    expect(makeWayCandidate(actionStack(["loading", false], ["offer", true]), 1)).toBeNull();
  });

  it("leaves the stack alone while every toast in view carries a button", () => {
    expect(makeWayCandidate(actionStack(["offer", true], ["failure", true]), 1)).toBeNull();
  });

  it("leaves the stack alone while nothing is out of view", () => {
    expect(makeWayCandidate(actionStack(["failure", false], ["failure", true]), 3)).toBeNull();
  });

  it("holds back the oldest toast without a button in view first", () => {
    const entries = actionStack(
      ["failure", false],
      ["offer", true],
      ["plain", false],
      ["failure", true]
    );
    expect(makeWayCandidate(entries, 3)?.id).toBe("t2");
  });
});

/** The window's zone in layout px, with the status bar (22 px) across its bottom. */
function zoneOf(width: number, height: number, zoom = 1): { zone: ToastZone; boxes: Box[] } {
  const w = width / zoom;
  const h = height / zoom;
  return {
    zone: { viewportWidth: w, viewportHeight: h, width: 340, height: 0, edge: 16, baseInset: 0 },
    boxes: [{ left: 0, top: h - 22, right: w, bottom: h }],
  };
}

/** The capacity the bottom-right stack gets in a `width`x`height` window. */
function capacityAt(width: number, height: number, zoom = 1, extra: Box[] = []): number {
  const { zone, boxes } = zoneOf(width, height, zoom);
  return stackCapacityFor({
    room: stackRoom([...boxes, ...extra], zone),
    compact: false,
    expanded: false,
  });
}

describe("stack capacity in a short window (#8766)", () => {
  it("shows one toast at 800x600, where three covered most of the terminal", () => {
    expect(capacityAt(800, 600)).toBe(1);
  });

  it("keeps three at 1280x800 and 1280x720", () => {
    expect(capacityAt(1280, 800)).toBe(VISIBLE_TOASTS);
    expect(capacityAt(1280, 720)).toBe(VISIBLE_TOASTS);
  });

  it("goes short under interface zoom: 1280x800 at 125 % and 150 %", () => {
    expect(capacityAt(1280, 800, 1.25)).toBe(1);
    expect(capacityAt(1280, 800, 1.5)).toBe(1);
  });

  it("counts a keep-clear box under the stack, such as the Transfers panel", () => {
    const panel: Box = { left: 0, top: 800 - 22 - 180, right: 1280, bottom: 800 - 22 };
    expect(capacityAt(1280, 800, 1, [panel])).toBe(1);
  });

  it("measures the room as for a stack of no height, so it cannot flip back", () => {
    const { zone, boxes } = zoneOf(1280, 800);
    expect(stackRoom(boxes, { ...zone, height: 400 })).toBe(stackRoom(boxes, zone));
    expect(stackRoom(boxes, zone)).toBe(800 - 22 - 16);
  });

  it("decides on the room, not on how many toasts there are", () => {
    expect(stackCapacityFor({ room: SHORT_STACK_ROOM - 1, compact: false, expanded: false })).toBe(
      1
    );
    expect(stackCapacityFor({ room: SHORT_STACK_ROOM, compact: false, expanded: false })).toBe(
      VISIBLE_TOASTS
    );
    // Not measured yet: the usual three.
    expect(stackCapacityFor({ room: Infinity, compact: false, expanded: false })).toBe(
      VISIBLE_TOASTS
    );
  });

  it("shows three once expanded, and one while docked or pinned", () => {
    expect(stackCapacityFor({ room: 500, compact: false, expanded: true })).toBe(VISIBLE_TOASTS);
    expect(stackCapacityFor({ room: 900, compact: true, expanded: false })).toBe(1);
    expect(stackCapacityFor({ room: 500, compact: true, expanded: true })).toBe(1);
  });

  it("keeps a failure in view at a short window's capacity", () => {
    const entries = stackOf("plain", "failure", "plain");
    const cap = capacityAt(800, 600);
    expect(holdBackCandidate(entries, cap)?.id).toBe("t0");
  });
});
