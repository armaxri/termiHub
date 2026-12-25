/**
 * Tests for the network-tool error mapping (#6836): each common failure reads
 * as a kind with a heading, one sentence and at most one next step.
 */
import { describe, it, expect } from "vitest";
import {
  classifyNetworkError,
  invalidInputField,
  invalidInputReason,
  networkErrorCopy,
} from "./networkErrors";

describe("classifyNetworkError", () => {
  it.each([
    ["DNS resolution failed for “nowhere.invalid”: no such host", "dns"],
    ["Could not resolve host nowhere.invalid", "dns"],
    ["failed to lookup address information: nodename nor servname provided", "dns"],
    ["Permission denied reading the socket table", "permission"],
    ["Insufficient privileges for ICMP: operation not permitted", "permission"],
    ["connection timed out", "timeout"],
    ["Host unreachable: no route", "unreachable"],
    ["Network is unreachable (os error 51)", "unreachable"],
    ["connection refused by host", "unreachable"],
    ["Invalid parameter: invalid port: “x”", "invalid"],
    ["agent returned no result", "other"],
  ])("reads %j as %s", (message, kind) => {
    expect(classifyNetworkError(message)).toBe(kind);
  });
});

describe("classifyNetworkError with a backend code (#6846)", () => {
  it.each([
    ["dns", "dns"],
    ["timeout", "timeout"],
    ["agent_timeout", "timeout"],
    ["unreachable", "unreachable"],
    ["refused", "unreachable"],
    ["permission_denied", "permission"],
    ["invalid_params", "invalid"],
  ])("reads code %s as %s", (code, kind) => {
    // The code decides even when the text says nothing (a localised OS error).
    expect(classifyNetworkError("Fehler", code)).toBe(kind);
  });

  it("prefers the code over the text", () => {
    expect(classifyNetworkError("Could not resolve host x", "timeout")).toBe("timeout");
  });

  it("falls back to the text without a code (an older agent)", () => {
    expect(classifyNetworkError("Could not resolve host x", undefined)).toBe("dns");
    expect(classifyNetworkError("Could not resolve host x", null)).toBe("dns");
  });

  it("falls back to the text for a generic code", () => {
    expect(classifyNetworkError("Host unreachable: x", "remote_error")).toBe("unreachable");
    expect(classifyNetworkError("boom", "network_error")).toBe("other");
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

  it("keeps Name not found for a lookup's NXDOMAIN only (#8815)", () => {
    expect(networkErrorCopy("dns", "dns-lookup").heading).toBe("Name not found");
    expect(networkErrorCopy("dns", "dns-lookup").text).toContain("does not exist");
  });

  it("blames the DNS server, not the name, when a lookup gets no answer (#8815)", () => {
    const timeout = networkErrorCopy("timeout", "dns-lookup");
    expect(timeout.heading).toBe("The DNS server did not answer");
    expect(timeout.step).toBeUndefined();
    expect(timeout.text).toContain("another DNS server");
    const unreachable = networkErrorCopy("unreachable", "dns-lookup");
    expect(unreachable.heading).toBe("No DNS server could be reached");
    expect(unreachable.step).toBeUndefined();
    expect(unreachable.text).not.toMatch(/spelling/i);
  });

  it("offers a traceroute for a timeout or an unreachable host", () => {
    expect(networkErrorCopy("timeout", "ping").step).toBe("traceroute");
    expect(networkErrorCopy("unreachable", "port-scanner").step).toBe("traceroute");
    expect(networkErrorCopy("unreachable", "traceroute").step).toBeUndefined();
  });

  it("says no port can be listed on this computer, without admin advice (#8338)", () => {
    const copy = networkErrorCopy("permission", "open-ports");
    expect(copy.heading).toBe("Not allowed to list ports");
    expect(copy.text).toContain("Listing ports on this computer needs more rights");
    expect(copy.text).toContain("none can be listed");
    // The listing failed as a whole: never promise the user's own ports.
    expect(copy.text).not.toMatch(/own user's ports/);
    expect(copy.text).not.toMatch(/administrator/i);
    expect(copy.step).toBeUndefined();
  });

  it("names the agent and its user for an open-ports run on an agent (#8338)", () => {
    const copy = networkErrorCopy("permission", "open-ports", {
      place: { kind: "agent", name: "build-box" },
    });
    expect(copy.text).toContain("Listing ports on build-box");
    expect(copy.text).toContain("the agent's user");
    expect(copy.text).not.toMatch(/termiHub|administrator/i);
  });

  it.each(["ping", "traceroute", "ping-sweep", "port-scanner"] as const)(
    "never advises running termiHub as administrator for %s (#8338)",
    (tool) => {
      const local = networkErrorCopy("permission", tool);
      const agent = networkErrorCopy("permission", tool, {
        place: { kind: "agent", name: "edge" },
      });
      expect(local.text).not.toMatch(/administrator/i);
      expect(local.text).toContain("Run the tool from an agent");
      expect(agent.text).not.toMatch(/administrator|termiHub/i);
      expect(agent.text).toContain("on edge");
    }
  );

  it("shows an invalid input's own reason, naming the value (#8338)", () => {
    const copy = networkErrorCopy("invalid", "ping-sweep", {
      message: "Invalid parameter: invalid CIDR “192.168.1.0/33”: invalid prefix",
    });
    expect(copy.heading).toBe("Check the input");
    expect(copy.text).toBe("Invalid CIDR “192.168.1.0/33”: invalid prefix");
  });

  it("keeps the generic sentence only for an empty reason", () => {
    expect(networkErrorCopy("invalid", "ping").text).toBe("One of the values is not valid.");
  });

  it("gives no guessed advice for an unknown failure", () => {
    expect(networkErrorCopy("other", "ping")).toEqual({
      heading: "The tool failed",
      text: "",
    });
  });
});

describe("invalidInputReason (#8338)", () => {
  it.each([
    ["Invalid parameter: invalid port: “abc”", "Invalid port: “abc”"],
    [
      "Invalid params for tool “port_scan”: Invalid parameter: invalid port: “0x”",
      "Invalid port: “0x”",
    ],
    // An older agent still quotes straight (#8484).
    [
      "Invalid params for tool 'port_scan': Invalid parameter: invalid port: '0x'",
      "Invalid port: '0x'",
    ],
    ["invalid MAC address “zz”", "Invalid MAC address “zz”"],
    ["  ", "One of the values is not valid."],
  ])("reads %j as %j", (message, reason) => {
    expect(invalidInputReason(message)).toBe(reason);
  });
});

describe("invalidInputField (#8338)", () => {
  it.each([
    ["port-scanner", "Invalid parameter: invalid port: “x”", "port-scanner-ports"],
    ["port-scanner", "Invalid parameter: invalid CIDR “10.0.0.0/40”: x", "port-scanner-host"],
    [
      "port-scanner",
      "Invalid parameter: target spec expands to more than 65536 hosts",
      "port-scanner-host",
    ],
    ["ping-sweep", "Invalid parameter: invalid CIDR “1.2.3.0/99”: x", "ping-sweep-host"],
    ["dns-lookup", "Invalid parameter: invalid DNS server: “x” (expected an IP)", "dns-server"],
    ["wol", "Invalid parameter: invalid MAC address “zz”", "wol-mac"],
    ["wol", "Invalid parameter: invalid broadcast address: “x:9”", "wol-broadcast"],
  ] as const)("maps a %s failure %j to #%s", (tool, message, id) => {
    expect(invalidInputField(tool, message)?.id).toBe(id);
  });

  it("names no field it does not know", () => {
    expect(invalidInputField("open-ports", "Invalid parameter: x")).toBeNull();
    expect(invalidInputField("dns-lookup", "Invalid parameter: missing field")).toBeNull();
  });
});
