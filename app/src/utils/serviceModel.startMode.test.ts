/**
 * Which services start by themselves (#6776): the line of every row's tooltip,
 * and the quiet words after "Stopped" on a row that comes back by itself.
 */
import { describe, expect, it } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { EmbeddedServerConfig, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelStatus } from "@/types/tunnel";
import {
  fileServerModel,
  serviceStartMode,
  tunnelModel,
  type ServiceContext,
} from "./serviceModel";

const CONTEXT: ServiceContext = {
  agents: [],
  connections: [
    {
      id: "box",
      name: "Build Box",
      config: { type: "ssh", config: {} },
    } as unknown as SavedConnection,
  ],
};
const STATS = { bytesSent: 0, bytesReceived: 0, activeConnections: 0, totalConnections: 0 };

function tunnel(over: Partial<TunnelConfig> = {}): TunnelConfig {
  return {
    id: "t",
    name: "Grafana",
    sshConnectionId: "box",
    autoStart: false,
    reconnectOnDisconnect: false,
    tunnelType: {
      type: "local",
      config: { localHost: "127.0.0.1", localPort: 3000, remoteHost: "db", remotePort: 3000 },
    },
    ...over,
  };
}

function server(over: Partial<EmbeddedServerConfig> = {}): EmbeddedServerConfig {
  return {
    id: "s",
    name: "Docs",
    serverType: "http",
    rootDirectory: "/srv",
    bindHost: "127.0.0.1",
    port: 8080,
    autoStart: false,
    readOnly: true,
    ...over,
  };
}

const tunnelIn = (status: TunnelStatus, over: Partial<TunnelConfig> = {}) =>
  tunnelModel(tunnel(over), { tunnelId: "t", status, stats: STATS }, CONTEXT);
const serverIn = (status: ServerStatus, over: Partial<EmbeddedServerConfig> = {}) =>
  fileServerModel(server(over), { serverId: "s", status, stats: STATS }, CONTEXT);

describe("how a service starts (#6776)", () => {
  it.each([
    [false, undefined, "Starts only when you start it.", undefined],
    [true, undefined, "Starts when termiHub starts.", "starts with termiHub"],
    [
      false,
      "Build Box",
      "Starts with sessions to Build Box; keeps running after they close.",
      "starts with sessions to Build Box",
    ],
    [
      true,
      "Build Box",
      "Starts when termiHub starts and with sessions to Build Box; keeps running after they close.",
      "starts with termiHub or sessions to Build Box",
    ],
  ])("termiHub %s, sessions to %s", (autoStart, session, line, suffix) => {
    expect(serviceStartMode(autoStart, session)).toEqual(suffix ? { line, suffix } : { line });
  });
});

describe("a stopped row says when it comes back by itself (#6776)", () => {
  it("for a tunnel, naming its SSH server", () => {
    expect(tunnelIn("disconnected").startsBy).toBeUndefined();
    expect(tunnelIn("disconnected", { autoStart: true }).startsBy).toBe("starts with termiHub");
    const withSessions = tunnelIn("disconnected", { startWithConnection: true });
    expect(withSessions.startsBy).toBe("starts with sessions to Build Box");
    expect(withSessions.startMode).toBe(
      "Starts with sessions to Build Box; keeps running after they close."
    );
  });

  it("only while it is stopped", () => {
    for (const status of ["connected", "error", "waiting", "connecting"] as const) {
      expect(tunnelIn(status, { autoStart: true }).startsBy).toBeUndefined();
    }
    expect(tunnelIn("connected", { autoStart: true }).startMode).toBe(
      "Starts when termiHub starts."
    );
  });

  it("for a file server, unless it is shared for now", () => {
    expect(serverIn("stopped", { autoStart: true }).startsBy).toBe("starts with termiHub");
    expect(serverIn("running", { autoStart: true }).startsBy).toBeUndefined();
    expect(serverIn("stopped", { autoStart: true, temporary: true }).startsBy).toBeUndefined();
    expect(serverIn("stopped").startMode).toBe("Starts only when you start it.");
  });
});
