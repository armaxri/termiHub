import { describe, expect, it } from "vitest";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  TERMINAL_MIN_WIDTH,
  TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH,
  clampStoredSidebarWidth,
  contentMinWidthFor,
  displayedSidebarWidth,
  isNarrowWindow,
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

describe("narrow window (#8770)", () => {
  it("is never narrow before layout", () => {
    expect(isNarrowWindow(null, CHROME)).toBe(false);
    expect(isNarrowWindow(0, CHROME)).toBe(false);
  });

  it("is narrow at 150 % in an 800 px window: the minimum sidebar leaves under 320", () => {
    // 800 / 1.5 = 533 layout px; 533 - 52 - 200 = 281.
    expect(isNarrowWindow(533, CHROME)).toBe(true);
  });

  it("is not narrow at 125 % in an 800 px window", () => {
    // 640 - 52 - 200 = 388.
    expect(isNarrowWindow(640, CHROME)).toBe(false);
  });

  it("turns narrow exactly where the minimum sidebar leaves the terminal under its minimum", () => {
    const edge = CHROME + SIDEBAR_MIN_WIDTH + TERMINAL_MIN_WIDTH;
    expect(isNarrowWindow(edge, CHROME)).toBe(false);
    expect(isNarrowWindow(edge - 1, CHROME)).toBe(true);
  });
});

describe("narrow window beside the transfer view (#9054)", () => {
  it("is narrow at 800x600: the minimum sidebar would stack the panes", () => {
    // 800 - 52 - 200 = 548, under the 560 two side-by-side panes need.
    expect(isNarrowWindow(800, CHROME, TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH)).toBe(true);
    // The same window beside a terminal keeps its sidebar.
    expect(isNarrowWindow(800, CHROME)).toBe(false);
  });

  it("keeps the sidebar beside the panes in a 1280 px window", () => {
    expect(isNarrowWindow(1280, CHROME, TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH)).toBe(false);
  });

  it("turns narrow exactly where the minimum sidebar would stack the panes", () => {
    const edge = CHROME + SIDEBAR_MIN_WIDTH + TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH;
    expect(isNarrowWindow(edge, CHROME, TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH)).toBe(false);
    expect(isNarrowWindow(edge - 1, CHROME, TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH)).toBe(true);
  });
});

describe("the room the active tab needs beside the sidebar (#9054)", () => {
  it("is the side-by-side panes' width for a transfer view", () => {
    expect(contentMinWidthFor("transfer-view")).toBe(TRANSFER_VIEW_SIDE_BY_SIDE_WIDTH);
  });

  it("is the terminal's minimum for anything else, or no tab", () => {
    expect(contentMinWidthFor("terminal")).toBe(TERMINAL_MIN_WIDTH);
    expect(contentMinWidthFor("editor")).toBe(TERMINAL_MIN_WIDTH);
    expect(contentMinWidthFor(undefined)).toBe(TERMINAL_MIN_WIDTH);
  });
});
