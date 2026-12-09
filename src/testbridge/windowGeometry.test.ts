import { describe, expect, it } from "vitest";
import { readWindowGeometry, type GeometryMonitor, type GeometryWindow } from "./windowGeometry";

const win: GeometryWindow = {
  label: "win-2",
  scaleFactor: async () => 1.5,
  outerPosition: async () => ({ x: -12, y: 30 }),
  outerSize: async () => ({ width: 1216, height: 948 }),
  innerPosition: async () => ({ x: -4, y: 74 }),
  innerSize: async () => ({ width: 1200, height: 900 }),
};

const monitor: GeometryMonitor = {
  name: "DP-1",
  scaleFactor: 1.5,
  position: { x: 0, y: 0 },
  size: { width: 2560, height: 1440 },
  workArea: { position: { x: 0, y: 38 }, size: { width: 2560, height: 1330 } },
};

describe("readWindowGeometry (#7064)", () => {
  it("reports the outer and inner rect, scale and every monitor in physical pixels", async () => {
    const geometry = await readWindowGeometry(win, async () => [monitor]);

    expect(geometry).toEqual({
      label: "win-2",
      scaleFactor: 1.5,
      outer: { x: -12, y: 30, width: 1216, height: 948 },
      inner: { x: -4, y: 74, width: 1200, height: 900 },
      monitors: [
        {
          name: "DP-1",
          scaleFactor: 1.5,
          bounds: { x: 0, y: 0, width: 2560, height: 1440 },
          workArea: { x: 0, y: 38, width: 2560, height: 1330 },
        },
      ],
    });
  });

  it("reports no monitors when the OS lists none", async () => {
    const geometry = await readWindowGeometry(win, async () => []);

    expect(geometry.monitors).toEqual([]);
  });
});
