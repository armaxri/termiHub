import { describe, expect, it } from "vitest";

import {
  CONNECTION_NETWORK_TOOLS,
  connectionNetworkTarget,
  connectionToolPrefill,
  hopRowActions,
  hostRowActions,
  networkToolStepFor,
  newConnectionTitle,
  portScanRowActions,
} from "./networkToolActions";

describe("connectionNetworkTarget (#6833)", () => {
  it("reads the host and port of a network connection", () => {
    expect(connectionNetworkTarget("ssh", { host: " db1 ", port: 2222 })).toEqual({
      host: "db1",
      port: 2222,
    });
    expect(connectionNetworkTarget("telnet", { host: "sw1", port: "2323" })).toEqual({
      host: "sw1",
      port: 2323,
    });
  });

  it("falls back to the type's default port", () => {
    expect(connectionNetworkTarget("ssh", { host: "db1" })).toEqual({ host: "db1", port: 22 });
    expect(connectionNetworkTarget("telnet", { host: "sw1", port: "x" })).toEqual({
      host: "sw1",
      port: 23,
    });
    expect(connectionNetworkTarget("custom", { host: "box" })).toEqual({ host: "box" });
  });

  it("has no target without a host", () => {
    expect(connectionNetworkTarget("local", { shell: "zsh" })).toBeNull();
    expect(connectionNetworkTarget("serial", { port: "/dev/ttyUSB0" })).toBeNull();
    expect(connectionNetworkTarget("ssh", { host: "  " })).toBeNull();
    expect(connectionNetworkTarget("ssh", undefined)).toBeNull();
  });
});

describe("connection network tools (#6833)", () => {
  it("offers Ping, Traceroute and Port check, in that order", () => {
    expect(CONNECTION_NETWORK_TOOLS.map((t) => [t.tool, t.label])).toEqual([
      ["ping", "Ping"],
      ["traceroute", "Traceroute"],
      ["port-scanner", "Port check"],
    ]);
  });

  it("prefills a port check with the connection's port, the rest with the host", () => {
    const target = { host: "db1", port: 2222 };
    expect(connectionToolPrefill("port-scanner", target)).toEqual({ host: "db1", ports: "2222" });
    expect(connectionToolPrefill("ping", target)).toEqual({ host: "db1" });
    expect(connectionToolPrefill("port-scanner", { host: "box" })).toEqual({ host: "box" });
  });
});

describe("networkToolStepFor (#6833)", () => {
  it("pings an unreachable host and looks up one that does not resolve", () => {
    expect(networkToolStepFor("unreachable")).toEqual({ tool: "ping", label: "Ping host" });
    expect(networkToolStepFor("timeout")).toEqual({ tool: "ping", label: "Ping host" });
    expect(networkToolStepFor("dns")).toEqual({ tool: "dns-lookup", label: "Look up host" });
  });

  it("offers nothing when the host answered or the cause is elsewhere", () => {
    for (const kind of ["refused", "auth", "host-key-rejected", "other"] as const) {
      expect(networkToolStepFor(kind)).toBeNull();
    }
  });
});

describe("result row actions (#6833)", () => {
  it("leads a found host to ping, traceroute and a port scan", () => {
    expect(hostRowActions("192.168.1.7").map((a) => a.id)).toEqual([
      "ping",
      "traceroute",
      "scan-ports",
    ]);
    expect(hostRowActions("")).toEqual([]);
  });

  it("scans a port again with that port only", () => {
    const [again] = portScanRowActions("db1", 443, "closed");
    expect(again).toMatchObject({ tool: "port-scanner", host: "db1", ports: "443" });
  });

  it("offers a new SSH or Telnet connection for an open port 22 or 23 only", () => {
    const ssh = portScanRowActions("db1", 22, "open").find((a) => a.kind === "new-connection");
    expect(ssh).toEqual({
      kind: "new-connection",
      id: "new-ssh",
      label: "New SSH connection to this host",
      prefill: { typeId: "ssh", settings: { host: "db1", port: 22 } },
    });
    const telnet = portScanRowActions("sw1", 23, "open").find((a) => a.kind === "new-connection");
    expect(telnet?.label).toBe("New Telnet connection to this host");
    expect(portScanRowActions("db1", 22, "closed").some((a) => a.kind === "new-connection")).toBe(
      false
    );
    expect(portScanRowActions("db1", 80, "open").some((a) => a.kind === "new-connection")).toBe(
      false
    );
  });

  it("pings a hop that answered, and offers nothing for a silent one", () => {
    expect(hopRowActions("10.0.0.1")[0]).toMatchObject({ tool: "ping", host: "10.0.0.1" });
    expect(hopRowActions(null)).toEqual([]);
  });

  it("titles a prefilled new connection by its type", () => {
    expect(newConnectionTitle({ typeId: "ssh", settings: {} })).toBe("New SSH connection");
    expect(newConnectionTitle({ typeId: "vnc", settings: {} })).toBe("New connection");
  });
});
