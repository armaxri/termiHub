/**
 * The row actions of an Open ports listing (#9808): a listening TCP port
 * leads to a port check of that port, on the place it was listed on.
 */
import { describe, expect, it } from "vitest";

import { openPortRowActions, openPortTarget } from "./networkToolActions";

describe("openPortTarget (#9808)", () => {
  it("splits an IPv4 address and port", () => {
    expect(openPortTarget("192.168.1.5:5432")).toEqual({ host: "192.168.1.5", port: 5432 });
  });

  it("checks a wildcard listener on the loopback address", () => {
    expect(openPortTarget("0.0.0.0:22")).toEqual({ host: "127.0.0.1", port: 22 });
    expect(openPortTarget("*:53")).toEqual({ host: "127.0.0.1", port: 53 });
    expect(openPortTarget("[::]:8080")).toEqual({ host: "::1", port: 8080 });
  });

  it("unwraps a bracketed IPv6 address", () => {
    expect(openPortTarget("[::1]:631")).toEqual({ host: "::1", port: 631 });
    expect(openPortTarget("[fe80::1%en0]:7000")).toEqual({ host: "fe80::1%en0", port: 7000 });
  });

  it("has no target without a usable port", () => {
    expect(openPortTarget("0.0.0.0:*")).toBeNull();
    expect(openPortTarget("127.0.0.1:0")).toBeNull();
    expect(openPortTarget("127.0.0.1")).toBeNull();
    expect(openPortTarget("")).toBeNull();
  });
});

describe("openPortRowActions (#9808)", () => {
  it("offers a port check of a listening TCP port", () => {
    expect(openPortRowActions("TCP", "127.0.0.1:5432")).toEqual([
      {
        kind: "tool",
        id: "port-check",
        label: "Port check this port",
        tool: "port-scanner",
        host: "127.0.0.1",
        ports: "5432",
      },
    ]);
  });

  it("runs the port check where the ports were listed", () => {
    const [check] = openPortRowActions("TCP", "0.0.0.0:22", { kind: "agent", agentId: "a1" });
    expect(check).toMatchObject({
      host: "127.0.0.1",
      ports: "22",
      runLocation: { kind: "agent", agentId: "a1" },
    });
  });

  it("offers nothing for a UDP socket, which a TCP port check cannot test", () => {
    expect(openPortRowActions("UDP", "0.0.0.0:5353")).toEqual([]);
  });

  it("offers nothing without a port", () => {
    expect(openPortRowActions("TCP", "0.0.0.0:*")).toEqual([]);
  });
});
