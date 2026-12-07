/**
 * Tests for the port scanner's result view helpers and service names (#6834).
 */
import { describe, it, expect } from "vitest";
import { defaultPortScanShow, filterPortScanRows, groupPortScanRows } from "./portScanView";
import { serviceForPort } from "./wellKnownPorts";

const row = (host: string, port: number, state: string) => ({ host, port, state });

describe("serviceForPort", () => {
  it.each([
    [22, "ssh"],
    [80, "http"],
    [443, "https"],
    [3306, "mysql"],
    [3389, "rdp"],
    [5432, "postgres"],
    [5900, "vnc"],
    [8080, "http-alt"],
    [8443, "https-alt"],
  ])("names port %i as %s", (port, name) => {
    expect(serviceForPort(port)).toBe(name);
  });

  it("returns null for a port the table does not name", () => {
    expect(serviceForPort(49152)).toBeNull();
    expect(serviceForPort(0)).toBeNull();
  });
});

describe("defaultPortScanShow", () => {
  it("shows open ports only for a CIDR range", () => {
    expect(defaultPortScanShow("10.0.0.0/24")).toBe("open");
  });

  it("shows every result for a single host", () => {
    expect(defaultPortScanShow("10.0.0.1")).toBe("all");
    expect(defaultPortScanShow("example.com")).toBe("all");
    expect(defaultPortScanShow("")).toBe("all");
  });
});

describe("filterPortScanRows", () => {
  const rows = [row("a", 22, "open"), row("a", 80, "closed"), row("a", 443, "filtered")];

  it("keeps only open rows for open", () => {
    expect(filterPortScanRows(rows, "open")).toEqual([row("a", 22, "open")]);
  });

  it("keeps every row for all", () => {
    expect(filterPortScanRows(rows, "all")).toBe(rows);
  });
});

describe("groupPortScanRows", () => {
  it("groups by host in first-seen order and counts each host's open ports", () => {
    const rows = [
      row("10.0.0.10", 443, "open"),
      row("10.0.0.9", 22, "closed"),
      row("10.0.0.10", 22, "open"),
      row("10.0.0.9", 80, "open"),
    ];
    const grouped = groupPortScanRows(rows, rows);
    expect(grouped.map((g) => [g.row.host, g.row.port, g.firstOfHost, g.hostOpen])).toEqual([
      ["10.0.0.10", 443, true, 2],
      ["10.0.0.10", 22, false, 2],
      ["10.0.0.9", 22, true, 1],
      ["10.0.0.9", 80, false, 1],
    ]);
  });

  it("counts open ports from all results while rows are filtered", () => {
    const all = [row("h", 22, "open"), row("h", 80, "open"), row("h", 81, "closed")];
    const grouped = groupPortScanRows([all[1]], all);
    expect(grouped).toEqual([{ row: all[1], firstOfHost: true, hostOpen: 2 }]);
  });
});
