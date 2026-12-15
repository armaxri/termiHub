import { describe, it, expect } from "vitest";
import type { TracerouteHop } from "@/types/network";
import {
  hopAverageRtt,
  hopRouterLabel,
  hopRouterName,
  traceOutcome,
  traceReachedTarget,
} from "./tracerouteText";

const hop = (n: number, ip?: string, host?: string | null, rtt = 10): TracerouteHop => ({
  hop: n,
  ip,
  host,
  rttMs: ip ? [rtt, rtt, rtt] : [null, null, null],
});

describe("traceroute hop names (#6835)", () => {
  it("uses the reverse-DNS name when there is one", () => {
    expect(hopRouterName(hop(1, "10.0.0.1", "gw.lan"))).toBe("gw.lan");
    expect(hopRouterLabel(hop(1, "10.0.0.1", "gw.lan"))).toBe("gw.lan (10.0.0.1)");
  });

  it("treats an older agent's address-as-host as no name", () => {
    expect(hopRouterName(hop(1, "10.0.0.1", "10.0.0.1"))).toBeNull();
    expect(hopRouterLabel(hop(1, "10.0.0.1", "10.0.0.1"))).toBe("10.0.0.1");
  });

  it("shows just the address without a name, and nothing for a silent hop", () => {
    expect(hopRouterLabel(hop(1, "10.0.0.1"))).toBe("10.0.0.1");
    expect(hopRouterLabel(hop(1, "10.0.0.1", "  "))).toBe("10.0.0.1");
    expect(hopRouterLabel(hop(1))).toBeNull();
  });
});

describe("traceroute outcome (#6835)", () => {
  it("averages only the answered probes", () => {
    expect(hopAverageRtt({ hop: 1, ip: "x", rttMs: [10, null, 20] })).toBe(15);
    expect(hopAverageRtt(hop(1))).toBeNull();
    expect(hopAverageRtt(undefined)).toBeNull();
  });

  it("a trace that stopped before max hops reached its target", () => {
    const hops = [hop(1, "192.168.1.1"), hop(2), hop(3, "93.184.215.14", null, 21.4)];
    expect(traceReachedTarget(hops, "example.com", 30)).toBe(true);
    expect(traceOutcome(hops, "example.com", 30)).toBe(
      "Reached example.com in 3 hops · 21 ms round trip"
    );
  });

  it("a trace that ran out of hops did not reach a named target", () => {
    const hops = [hop(1, "192.168.1.1"), hop(2, "10.0.0.2")];
    expect(traceOutcome(hops, "example.com", 2)).toBe("Did not reach example.com after 2 hops");
  });

  it("reaching an address target on the last allowed hop still counts", () => {
    const hops = [hop(1, "192.168.1.1"), hop(2, "8.8.8.8", null, 5)];
    expect(traceOutcome(hops, "8.8.8.8", 2)).toBe("Reached 8.8.8.8 in 2 hops · 5 ms round trip");
  });

  it("a silent last hop or an empty trace did not reach the target", () => {
    expect(traceOutcome([hop(1, "10.0.0.1"), hop(2)], "example.com", 30)).toBe(
      "Did not reach example.com after 2 hops"
    );
    expect(traceOutcome([], "example.com", 30)).toBe("Did not reach example.com after 0 hops");
  });
});
