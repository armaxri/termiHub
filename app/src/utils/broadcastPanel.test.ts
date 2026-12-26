import { describe, it, expect } from "vitest";
import { broadcastPanelClass } from "./broadcastPanel";

/**
 * Unit tests for the broadcast panel-ring helper (#1957, #9114): the ring is
 * drawn from the visible tab's shared broadcast role.
 */
describe("broadcastPanelClass", () => {
  it("draws no ring for a tab with no role", () => {
    expect(broadcastPanelClass("none")).toBe("");
  });

  it("rings the source panel with the source class (ring + glow)", () => {
    expect(broadcastPanelClass("source")).toBe("panel--broadcast-source");
  });

  it("rings a connected target with the plain target ring", () => {
    expect(broadcastPanelClass("target")).toBe("panel--broadcast-target");
  });

  it("draws a target that is not connected with the dashed offline ring (#9114)", () => {
    expect(broadcastPanelClass("target-offline")).toBe(
      "panel--broadcast-target panel--broadcast-offline"
    );
  });
});
