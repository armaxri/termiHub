/**
 * How tall the Transfers list may be (#10046): the old fixed cap is the
 * default and the floor, and the user may grow it to about half the window.
 */
import { describe, it, expect } from "vitest";
import {
  TRANSFER_LIST_FLOOR,
  TRANSFER_LIST_DEFAULT_MAX,
  TRANSFER_LIST_CEILING,
  defaultTransferListHeight,
  displayedTransferListHeight,
  maxTransferListHeight,
  nextTransferListHeightOnDoubleClick,
} from "./transferPanelHeight";

describe("defaultTransferListHeight (#10046)", () => {
  it("is the old clamp(132px, 26vh, 184px)", () => {
    expect(defaultTransferListHeight(400)).toBe(TRANSFER_LIST_FLOOR);
    expect(defaultTransferListHeight(600)).toBe(156);
    expect(defaultTransferListHeight(800)).toBe(TRANSFER_LIST_DEFAULT_MAX);
    expect(defaultTransferListHeight(1200)).toBe(TRANSFER_LIST_DEFAULT_MAX);
  });

  it("takes the cap's upper end when the window height is unknown", () => {
    expect(defaultTransferListHeight(null)).toBe(TRANSFER_LIST_DEFAULT_MAX);
  });
});

describe("maxTransferListHeight (#10046)", () => {
  it("lets the panel take about half the window", () => {
    // 600 px window: half is 300, less the header and footer.
    expect(maxTransferListHeight(600)).toBeGreaterThan(defaultTransferListHeight(600));
    expect(maxTransferListHeight(600)).toBeLessThanOrEqual(300);
    expect(maxTransferListHeight(1200)).toBeGreaterThan(400);
    expect(maxTransferListHeight(1200)).toBeLessThanOrEqual(600);
  });

  it("shrinks with the window but never below the default", () => {
    expect(maxTransferListHeight(1200)).toBeGreaterThan(maxTransferListHeight(800));
    expect(maxTransferListHeight(200)).toBe(defaultTransferListHeight(200));
  });

  it("caps nothing beyond its ceiling when the window height is unknown", () => {
    expect(maxTransferListHeight(null)).toBe(TRANSFER_LIST_CEILING);
  });
});

describe("displayedTransferListHeight (#10046)", () => {
  it("is the default until the user sizes the panel", () => {
    expect(displayedTransferListHeight(null, 800)).toBe(defaultTransferListHeight(800));
  });

  it("is the user's height within the floor and the window's cap", () => {
    expect(displayedTransferListHeight(250, 800)).toBe(250);
    expect(displayedTransferListHeight(10, 800)).toBe(defaultTransferListHeight(800));
    expect(displayedTransferListHeight(5000, 800)).toBe(maxTransferListHeight(800));
  });

  it("follows a shrinking window without losing the user's height", () => {
    const stored = 500;
    expect(displayedTransferListHeight(stored, 600)).toBe(maxTransferListHeight(600));
    expect(displayedTransferListHeight(stored, 1400)).toBe(500);
  });
});

describe("nextTransferListHeightOnDoubleClick (#10046)", () => {
  it("opens a default-height panel to its maximum", () => {
    expect(nextTransferListHeightOnDoubleClick(null, 800)).toBe(maxTransferListHeight(800));
  });

  it("opens a panel sized below its maximum to the maximum", () => {
    expect(nextTransferListHeightOnDoubleClick(250, 800)).toBe(maxTransferListHeight(800));
  });

  it("puts a panel at its maximum back to the default", () => {
    expect(nextTransferListHeightOnDoubleClick(maxTransferListHeight(800), 800)).toBeNull();
    expect(nextTransferListHeightOnDoubleClick(5000, 800)).toBeNull();
  });
});
