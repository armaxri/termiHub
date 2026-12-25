import { describe, expect, it } from "vitest";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  TERMINAL_MIN_WIDTH,
  clampStoredSidebarWidth,
  displayedSidebarWidth,
  maxSidebarWidthFor,
} from "./sidebarWidthCap";

/** Activity bar (48) and resize handle (4). */
const CHROME = 52;

describe("sidebar width cap (#8762)", () => {
  it("caps nothing before layout", () => {
    expect(maxSidebarWidthFor(null, CHROME)).toBe(SIDEBAR_MAX_WIDTH);
    expect(displayedSidebarWidth(600, null, CHROME)).toBe(600);
  });

  it("keeps the stored width in a wide window", () => {
    expect(displayedSidebarWidth(260, 1280, CHROME)).toBe(260);
    expect(displayedSidebarWidth(600, 1920, CHROME)).toBe(600);
  });

  it("caps a wide sidebar so the terminal keeps its minimum at 800x600", () => {
    const width = displayedSidebarWidth(600, 800, CHROME);
    expect(width).toBe(800 - CHROME - TERMINAL_MIN_WIDTH);
    expect(800 - CHROME - width).toBe(TERMINAL_MIN_WIDTH);
  });

  it("caps a 300 px sidebar at 125 % in an 800 px window (640 layout px)", () => {
    const width = displayedSidebarWidth(300, 640, CHROME);
    expect(width).toBe(640 - CHROME - TERMINAL_MIN_WIDTH);
    expect(640 - CHROME - width).toBeGreaterThanOrEqual(TERMINAL_MIN_WIDTH);
  });

  it("keeps the sidebar's minimum when the window has no room for both", () => {
    // 150 % in an 800 px window: 533 layout px.
    expect(displayedSidebarWidth(260, 533, CHROME)).toBe(SIDEBAR_MIN_WIDTH);
    expect(maxSidebarWidthFor(300, CHROME)).toBe(SIDEBAR_MIN_WIDTH);
  });

  it("restores the stored width when the window grows again", () => {
    expect(displayedSidebarWidth(400, 700, CHROME)).toBe(700 - CHROME - TERMINAL_MIN_WIDTH);
    expect(displayedSidebarWidth(400, 1400, CHROME)).toBe(400);
  });

  it("keeps the stored width inside the drag limits", () => {
    expect(clampStoredSidebarWidth(50)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampStoredSidebarWidth(9000)).toBe(SIDEBAR_MAX_WIDTH);
    expect(displayedSidebarWidth(50, 1280, CHROME)).toBe(SIDEBAR_MIN_WIDTH);
  });
});
