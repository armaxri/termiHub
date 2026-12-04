/**
 * #6421: a metric names the host it measures, so "Disk 91%" beside an
 * icon-only host chip still says whose disk it is.
 */
import { describe, expect, it } from "vitest";
import { metricOnHost } from "./metricHost";

describe("metricOnHost (#6421)", () => {
  it("names the host after the metric", () => {
    expect(metricOnHost("Disk 91%", "build-server.example.com")).toBe(
      "Disk 91% on build-server.example.com"
    );
  });

  it("names the local machine the way the app does, in running text", () => {
    expect(metricOnHost("CPU 12%", "This computer")).toBe("CPU 12% on this computer");
  });

  it("leaves the metric alone when the host is not known", () => {
    expect(metricOnHost("Mem 50%", null)).toBe("Mem 50%");
    expect(metricOnHost("Mem 50%", "")).toBe("Mem 50%");
  });
});
