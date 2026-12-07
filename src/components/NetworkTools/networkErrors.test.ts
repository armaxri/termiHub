/**
 * Tests for the network-tool error mapping (#6836): each common failure reads
 * as a kind with a heading, one sentence and at most one next step.
 */
import { describe, it, expect } from "vitest";
import { classifyNetworkError, networkErrorCopy } from "./networkErrors";

describe("classifyNetworkError", () => {
  it.each([
    ["DNS resolution failed for 'nowhere.invalid': no such host", "dns"],
    ["Could not resolve host nowhere.invalid", "dns"],
    ["failed to lookup address information: nodename nor servname provided", "dns"],
    ["Permission denied reading the socket table", "permission"],
    ["Insufficient privileges for ICMP: operation not permitted", "permission"],
    ["connection timed out", "timeout"],
    ["Host unreachable: no route", "unreachable"],
    ["Network is unreachable (os error 51)", "unreachable"],
    ["Invalid parameter: invalid port: 'x'", "invalid"],
    ["agent returned no result", "other"],
  ])("reads %j as %s", (message, kind) => {
    expect(classifyNetworkError(message)).toBe(kind);
  });
});

describe("networkErrorCopy", () => {
  it("offers a DNS lookup when a host name does not resolve", () => {
    for (const tool of ["ping", "traceroute", "port-scanner"] as const) {
      expect(networkErrorCopy("dns", tool)).toMatchObject({
        heading: "Host name not found",
        step: "dns-lookup",
      });
    }
  });

  it("does not send a failed DNS lookup to itself", () => {
    const copy = networkErrorCopy("dns", "dns-lookup");
    expect(copy.step).toBeUndefined();
    expect(copy.text).toContain("another DNS server");
  });

  it("offers a traceroute for a timeout or an unreachable host", () => {
    expect(networkErrorCopy("timeout", "ping").step).toBe("traceroute");
    expect(networkErrorCopy("unreachable", "port-scanner").step).toBe("traceroute");
    expect(networkErrorCopy("unreachable", "traceroute").step).toBeUndefined();
  });

  it("explains the open-ports permission limit", () => {
    const copy = networkErrorCopy("permission", "open-ports");
    expect(copy.text).toBe(
      "termiHub can only see its own user's ports. Run it as administrator to see all."
    );
    expect(copy.step).toBeUndefined();
  });

  it("gives no guessed advice for an unknown failure", () => {
    expect(networkErrorCopy("other", "ping")).toEqual({
      heading: "The tool failed",
      text: "",
    });
  });
});
