import { describe, it, expect } from "vitest";
import { computeDockedSpan, MIN_DOCKED_WIDTH, type DockZone } from "./toastDock";
import type { Box } from "./toastAvoid";

/** The 800x600 minimum window: a 340px compact toast docked 8px from the top. */
const ZONE: DockZone = { viewportWidth: 800, top: 8, height: 34, width: 340, edge: 16 };

const box = (left: number, right: number, top = 20, bottom = 44): Box => ({
  left,
  right,
  top,
  bottom,
});

/** The panel zoom overlay's head at 800x600: title, close hint, close button. */
const TITLE = box(26, 74);
const HINT = box(558, 743);
const CLOSE = box(754, 772);

describe("computeDockedSpan (#6797)", () => {
  it("keeps the top-centre spot when it hides nothing", () => {
    expect(computeDockedSpan([TITLE, CLOSE], ZONE)).toBeNull();
    expect(computeDockedSpan([], ZONE)).toBeNull();
  });

  it("moves the toast off a head hint the centre would cover", () => {
    const span = computeDockedSpan([TITLE, HINT, CLOSE], ZONE)!;
    expect(span).not.toBeNull();
    expect(span.top).toBe(8);
    expect(span.width).toBe(340);
    // Clear of the hint (with room to spare) and of the title.
    expect(span.left + span.width).toBeLessThanOrEqual(HINT.left - 8);
    expect(span.left).toBeGreaterThanOrEqual(TITLE.right + 8);
  });

  it("stays as near the centre as the gap allows", () => {
    const span = computeDockedSpan([TITLE, HINT, CLOSE], ZONE)!;
    // The gap ends at 550, so the toast ends there rather than further left.
    expect(span.left + span.width).toBe(HINT.left - 8);
  });

  it("narrows the toast to fit a gap down to the minimum width", () => {
    const wideTitle = box(26, 300);
    const span = computeDockedSpan([wideTitle, HINT, CLOSE], ZONE)!;
    expect(span.width).toBe(HINT.left - 8 - (wideTitle.right + 8));
    expect(span.width).toBeGreaterThanOrEqual(MIN_DOCKED_WIDTH);
    expect(span.left).toBe(wideTitle.right + 8);
  });

  it("drops below the head when no gap is wide enough", () => {
    const longTitle = box(26, 450);
    const span = computeDockedSpan([longTitle, HINT, CLOSE], ZONE)!;
    expect(span.top).toBeGreaterThanOrEqual(44);
    expect(span.width).toBe(340);
    expect(span.left).toBe(230);
  });

  it("ignores chrome outside the toast's row", () => {
    const lower = box(300, 500, 60, 80);
    expect(computeDockedSpan([lower], ZONE)).toBeNull();
  });
});
