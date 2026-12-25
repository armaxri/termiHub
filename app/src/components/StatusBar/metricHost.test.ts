/**
 * #6421: a metric names the host it measures, so "Disk 91%" beside an
 * icon-only host chip still says whose disk it is.
 */
import { describe, expect, it } from "vitest";
import { hostNamedByTab, metricOnHost } from "./metricHost";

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

describe("hostNamedByTab (#8717)", () => {
  const host = "build-server-in-the-frankfurt-datacenter.example.com";

  it("is true when an SSH or telnet tab names the same machine", () => {
    expect(hostNamedByTab(host, "ssh", host)).toBe(true);
    expect(hostNamedByTab(host, "telnet", host)).toBe(true);
  });

  it("ignores the user and letter case on either side", () => {
    expect(hostNamedByTab(`deploy@${host}`, "ssh", host)).toBe(true);
    expect(hostNamedByTab(host, "ssh", ` ${host.toUpperCase()} `)).toBe(true);
  });

  it("is false for another machine", () => {
    expect(hostNamedByTab(host, "ssh", "db-1.example.com")).toBe(false);
  });

  it("is false for tabs whose chip does not name a host", () => {
    expect(hostNamedByTab(host, "local", host)).toBe(false);
    expect(hostNamedByTab(host, "serial", host)).toBe(false);
  });

  it("is false when either side is unknown", () => {
    expect(hostNamedByTab(null, "ssh", host)).toBe(false);
    expect(hostNamedByTab(host, null, host)).toBe(false);
    expect(hostNamedByTab(host, "ssh", null)).toBe(false);
    expect(hostNamedByTab("", "ssh", "")).toBe(false);
  });
});
