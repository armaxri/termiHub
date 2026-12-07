import { describe, it, expect } from "vitest";
import { tunnelRowTooltip } from "./tunnelRowTooltip";
import type { TunnelConfig } from "@/types/tunnel";

const LOCAL: TunnelConfig = {
  id: "t1",
  name: "Prod DB",
  sshConnectionId: "ssh-1",
  autoStart: false,
  reconnectOnDisconnect: false,
  tunnelType: {
    type: "local",
    config: { localHost: "127.0.0.1", localPort: 5432, remoteHost: "db", remotePort: 5432 },
  },
};

const LOCAL_HOST = { label: "this computer", onAgent: false };

describe("tunnelRowTooltip (#5770)", () => {
  it("lists the forwarding, what it does (#6027), the SSH connection and the host", () => {
    expect(tunnelRowTooltip(LOCAL, { sshLabel: "bastion", host: LOCAL_HOST })).toEqual([
      "Local (ssh -L) · localhost:5432 → db:5432",
      "Use something on the SSH server's side as if it ran here.",
      "Via bastion",
      "Runs on this computer",
      "Starts only when you start it.",
    ]);
  });

  it.each([
    [true, false, "Starts when termiHub starts."],
    [false, true, "Starts with sessions to bastion; keeps running after they close."],
    [
      true,
      true,
      "Starts when termiHub starts and with sessions to bastion; keeps running after they close.",
    ],
  ])("says how it starts: termiHub %s, sessions %s (#6776)", (autoStart, withSession, line) => {
    const tunnel = { ...LOCAL, autoStart, startWithConnection: withSession };
    expect(tunnelRowTooltip(tunnel, { sshLabel: "bastion", host: LOCAL_HOST })).toContain(line);
  });

  it("names the agent that hosts the tunnel", () => {
    const lines = tunnelRowTooltip(LOCAL, {
      sshLabel: "bastion",
      host: { label: "build-box", onAgent: true },
    });
    expect(lines).toContain("Runs on agent build-box");
    expect(lines[1]).toBe(
      "Use something on the SSH server's side as if it ran on agent build-box."
    );
  });

  it("adds the traffic, and a reachability note with its bound address", () => {
    const lines = tunnelRowTooltip(LOCAL, {
      sshLabel: "bastion",
      host: LOCAL_HOST,
      stats: { bytesSent: 2048, bytesReceived: 0, activeConnections: 1, totalConnections: 4 },
      upRate: 1024,
      reach: "reachable on build-box's network",
      boundAddress: "0.0.0.0:5432",
    });
    expect(lines.slice(5)).toEqual([
      "1 connection now, 4 in all · sent 2.0 KB (1 KB/s) · received 0 B",
      "Bound 0.0.0.0:5432: reachable on build-box's network",
    ]);
  });

  it("names and explains each tunnel type", () => {
    const socks = tunnelRowTooltip(
      {
        ...LOCAL,
        tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      },
      { sshLabel: "bastion", host: LOCAL_HOST }
    );
    expect(socks.slice(0, 2)).toEqual([
      "Dynamic (ssh -D) · localhost:1080",
      "Use the SSH server as a proxy for many destinations.",
    ]);
    // How a browser uses it (V-005); not said for another machine's port.
    const proxy = "Set your browser's or system's proxy to SOCKS5, host localhost, port 1080.";
    expect(socks).toContain(proxy);
    const there = tunnelRowTooltip(
      {
        ...LOCAL,
        tunnelType: { type: "dynamic", config: { localHost: "127.0.0.1", localPort: 1080 } },
      },
      { sshLabel: "bastion", host: { label: "build-box", onAgent: true } }
    );
    expect(there).not.toContain(proxy);
  });
});
