import { describe, expect, it } from "vitest";

import {
  CONNECTION_NETWORK_TOOLS,
  NETWORK_TOOL_QUICK_ACTIONS,
  connectionOffersNewTunnel,
  agentConnectionToolOpen,
  agentRunLocation,
  failureStepRunLocation,
  connectionNetworkTarget,
  connectionToolPrefill,
  dnsRecordRowActions,
  hopRowActions,
  hostRowActions,
  networkToolStepFor,
  newConnectionTitle,
  portScanRowActions,
} from "./networkToolActions";
import type { DnsRecordType } from "@/types/network";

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
  it("offers Ping, Traceroute, DNS lookup and Port check, in that order (#7089)", () => {
    // Each ends in "…" like the launchers (#8342): the tab waits for Run.
    expect(CONNECTION_NETWORK_TOOLS.map((t) => [t.tool, t.label])).toEqual([
      ["ping", "Ping…"],
      ["traceroute", "Traceroute…"],
      ["dns-lookup", "DNS lookup…"],
      ["port-scanner", "Port check…"],
    ]);
  });

  it("offers New tunnel… on an SSH connection only (#7089)", () => {
    expect(connectionOffersNewTunnel("ssh")).toBe(true);
    for (const type of ["telnet", "local", "serial", "vnc", "rdp"]) {
      expect(connectionOffersNewTunnel(type)).toBe(false);
    }
  });

  it("prefills a port check with the connection's port, the rest with the host", () => {
    const target = { host: "db1", port: 2222 };
    expect(connectionToolPrefill("port-scanner", target)).toEqual({ host: "db1", ports: "2222" });
    expect(connectionToolPrefill("ping", target)).toEqual({ host: "db1" });
    expect(connectionToolPrefill("port-scanner", { host: "box" })).toEqual({ host: "box" });
  });
});

describe("network tool quick actions (#7089)", () => {
  it("opens every tool the Network tools view opens, the port tool as Port check", () => {
    expect(NETWORK_TOOL_QUICK_ACTIONS.map((a) => [a.tool, a.label])).toEqual([
      ["ping", "Ping host…"],
      ["traceroute", "Traceroute…"],
      ["ping-sweep", "Ping sweep…"],
      ["port-scanner", "Port check…"],
      ["dns-lookup", "DNS lookup…"],
      ["wol", "Wake-on-LAN…"],
      // Lists at once, on this computer or an agent: no "…" (#8342).
      ["open-ports", "View open ports"],
    ]);
  });

  it("keeps the tools' other names as search words", () => {
    const words = (tool: string) => NETWORK_TOOL_QUICK_ACTIONS.find((a) => a.tool === tool)?.words;
    expect(words("port-scanner")).toEqual(expect.arrayContaining(["Scan ports", "Check port"]));
    expect(words("dns-lookup")).toEqual(expect.arrayContaining(["nslookup", "dig"]));
    expect(words("traceroute")).toEqual(expect.arrayContaining(["tracert", "mtr"]));
    expect(words("open-ports")).toEqual(expect.arrayContaining(["netstat", "Listening ports"]));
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
  it("leads a found host to ping, traceroute and a port check", () => {
    expect(hostRowActions("192.168.1.7").map((a) => a.id)).toEqual([
      "ping",
      "traceroute",
      "scan-ports",
    ]);
    expect(hostRowActions("")).toEqual([]);
  });

  it("checks a port again with that port only", () => {
    const [again] = portScanRowActions("db1", 443, "closed");
    expect(again).toMatchObject({
      label: "Check this port again",
      tool: "port-scanner",
      host: "db1",
      ports: "443",
    });
  });

  it("offers a new SSH or Telnet connection for an open port 22 or 23 only", () => {
    const ssh = portScanRowActions("db1", 22, "open").find((a) => a.kind === "new-connection");
    expect(ssh).toEqual({
      kind: "new-connection",
      id: "new-ssh",
      label: "New SSH connection to this host",
      prefill: { type: "ssh", config: { host: "db1", port: 22 } },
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
    expect(newConnectionTitle({ type: "ssh", config: {} })).toBe("New SSH connection");
    expect(newConnectionTitle({ type: "vnc", config: {} })).toBe("New connection");
  });
});

describe("dnsRecordRowActions (#9812)", () => {
  const record = (recordType: DnsRecordType, value: string) => ({ recordType, value });
  const toolsOf = (actions: ReturnType<typeof dnsRecordRowActions>) =>
    actions.map((a) => (a.kind === "tool" ? `${a.tool} ${a.host}` : a.id));

  it("offers Ping, Traceroute and Port check on an A or AAAA address", () => {
    expect(dnsRecordRowActions(record("A", "93.184.215.14"))).toEqual(
      hostRowActions("93.184.215.14")
    );
    expect(toolsOf(dnsRecordRowActions(record("AAAA", "2606:2800::1")))).toEqual([
      "ping 2606:2800::1",
      "traceroute 2606:2800::1",
      "port-scanner 2606:2800::1",
    ]);
  });

  it("offers the host tools and Look up on a name, without its trailing dot", () => {
    for (const type of ["CNAME", "NS", "PTR"] as const) {
      expect(toolsOf(dnsRecordRowActions(record(type, "edge.example.net.")))).toEqual([
        "ping edge.example.net",
        "traceroute edge.example.net",
        "port-scanner edge.example.net",
        "dns-lookup edge.example.net",
      ]);
    }
    const lookUp = dnsRecordRowActions(record("CNAME", "edge.example.net.")).slice(-1)[0];
    expect(lookUp).toMatchObject({ id: "look-up", label: "Look up this name" });
  });

  it("takes the host part of an MX or SRV value", () => {
    expect(toolsOf(dnsRecordRowActions(record("MX", "10 mx1.example.com.")))[0]).toBe(
      "ping mx1.example.com"
    );
    expect(toolsOf(dnsRecordRowActions(record("SRV", "10 5 5060 sip.example.com.")))).toEqual([
      "ping sip.example.com",
      "traceroute sip.example.com",
      "port-scanner sip.example.com",
      "dns-lookup sip.example.com",
    ]);
  });

  it("offers nothing on a value that is not a host", () => {
    expect(dnsRecordRowActions(record("TXT", "v=spf1 -all"))).toEqual([]);
    expect(
      dnsRecordRowActions(record("SOA", "ns1.example.com. admin.example.com. 1 2 3 4 5"))
    ).toEqual([]);
    // A null MX ("0 .") says the domain takes no mail: no host to go to.
    expect(dnsRecordRowActions(record("MX", "0 ."))).toEqual([]);
    expect(dnsRecordRowActions(record("A", ""))).toEqual([]);
  });
});

// A connection saved on an agent connects from the agent, so its tools run
// there (#6878).
describe("agentConnectionToolOpen (#6878)", () => {
  const ssh = { id: "def-1", sessionType: "ssh", config: { host: "db1", port: 2222 } };

  it("runs the tool on the agent the connection is saved on", () => {
    expect(agentConnectionToolOpen("agent-lab", ssh, "ping")).toEqual({
      tool: "ping",
      host: "db1",
      connectionId: "def-1",
      runLocation: { kind: "agent", agentId: "agent-lab" },
    });
  });

  it("prefills a port check with the connection's port", () => {
    expect(agentConnectionToolOpen("agent-lab", ssh, "port-scanner")).toEqual({
      tool: "port-scanner",
      host: "db1",
      ports: "2222",
      connectionId: "def-1",
      runLocation: { kind: "agent", agentId: "agent-lab" },
    });
  });

  it("falls back to the type's default port", () => {
    const telnet = { id: "def-2", sessionType: "telnet", config: { host: "sw1" } };
    expect(agentConnectionToolOpen("a", telnet, "port-scanner")?.ports).toBe("23");
  });

  it("opens nothing for a connection without a network host", () => {
    const shell = { id: "def-3", sessionType: "shell", config: { shell: "bash" } };
    expect(agentConnectionToolOpen("a", shell, "ping")).toBeNull();
    expect(agentConnectionToolOpen("a", { ...shell, config: undefined }, "ping")).toBeNull();
  });
});

describe("failureStepRunLocation (#6878)", () => {
  it("runs a local session's step under the tool's own choice", () => {
    expect(failureStepRunLocation(false, undefined)).toBeUndefined();
    expect(failureStepRunLocation(false, "agent-lab")).toBeUndefined();
  });

  it("runs an agent session's step on its agent", () => {
    expect(failureStepRunLocation(true, "agent-lab")).toEqual(agentRunLocation("agent-lab"));
  });

  it("offers no step for an agent session that names no agent", () => {
    expect(failureStepRunLocation(true, undefined)).toBeNull();
  });
});
