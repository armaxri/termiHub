import { describe, it, expect } from "vitest";

import {
  hasDottedNumber,
  isIdleNetworkToolTab,
  networkToolTabTitle,
  splitNetworkToolTitle,
} from "./networkToolTabTitle";
import { splitTabTitle } from "./tabTitleTruncation";

describe("networkToolTabTitle (#6832)", () => {
  it("names the tool and its target", () => {
    expect(networkToolTabTitle("ping", "db1.example.com")).toBe("Ping: db1.example.com");
    expect(networkToolTabTitle("port-scanner", "192.168.1.0/24")).toBe(
      "Port check: 192.168.1.0/24"
    );
    expect(networkToolTabTitle("dns-lookup", "example.com", "MX")).toBe("DNS: example.com (MX)");
    expect(networkToolTabTitle("traceroute", " gw ")).toBe("Traceroute: gw");
    expect(networkToolTabTitle("ping-sweep", "10.0.0.0/24")).toBe("Ping sweep: 10.0.0.0/24");
  });

  it("falls back to the tool's name without a target or for an untargeted tool", () => {
    expect(networkToolTabTitle("ping")).toBe("Ping");
    expect(networkToolTabTitle("port-scanner", "  ")).toBe("Port check");
    expect(networkToolTabTitle("open-ports", "host")).toBe("Open ports");
  });
});

describe("isIdleNetworkToolTab (#6832)", () => {
  it("is idle only before a run and without typed input", () => {
    expect(isIdleNetworkToolTab({ tool: "ping" }, "ping")).toBe(true);
    expect(isIdleNetworkToolTab({ tool: "ping", hasRun: true }, "ping")).toBe(false);
    expect(isIdleNetworkToolTab({ tool: "ping", edited: true }, "ping")).toBe(false);
  });

  it("never matches another tool, a missing meta or an untargeted tool", () => {
    expect(isIdleNetworkToolTab({ tool: "traceroute" }, "ping")).toBe(false);
    expect(isIdleNetworkToolTab(undefined, "ping")).toBe(false);
    expect(isIdleNetworkToolTab({ tool: "open-ports" }, "open-ports")).toBe(false);
  });
});

describe("splitNetworkToolTitle (#6832)", () => {
  it("splits prefix, target and record type", () => {
    expect(splitNetworkToolTitle("DNS: example.com (MX)")).toEqual({
      prefix: "DNS: ",
      target: "example.com",
      detail: " (MX)",
    });
    expect(splitNetworkToolTitle("Port check: 10.0.0.1")).toEqual({
      prefix: "Port check: ",
      target: "10.0.0.1",
      detail: "",
    });
  });

  it("returns null for other titles", () => {
    expect(splitNetworkToolTitle("Ping")).toBeNull();
    expect(splitNetworkToolTitle("Edit: prod")).toBeNull();
  });

  it("lets the tab strip cut a long target at a label boundary (#6421)", () => {
    expect(splitTabTitle("Ping: build-server-01.eu.example.com")).toEqual({
      head: "Ping: build-server-01.eu.",
      tail: "example.com",
    });
    expect(splitTabTitle("DNS: build-server-01.eu.example.com (AAAA) (2)")).toEqual({
      head: "DNS: build-server-01.eu.",
      tail: "example.com (AAAA) (2)",
    });
  });
});

describe("hasDottedNumber (#6895)", () => {
  it("finds IP addresses and versions, not host names", () => {
    expect(hasDottedNumber("Ping: 192.168.1.10")).toBe(true);
    expect(hasDottedNumber("Port scan: 10.0.0.0/24")).toBe(true);
    expect(hasDottedNumber("agent v1.2")).toBe(true);
    expect(hasDottedNumber("Ping: db1.example.com")).toBe(false);
    expect(hasDottedNumber("Ping")).toBe(false);
  });

  it("keeps every dot of an IP target in the title text", () => {
    const title = networkToolTabTitle("ping", "192.168.1.10");
    expect(title).toBe("Ping: 192.168.1.10");
    const parts = splitTabTitle(title);
    expect(parts.head + parts.tail).toBe(title);
  });
});
