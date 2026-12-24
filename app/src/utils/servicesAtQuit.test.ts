import { describe, expect, it } from "vitest";
import type { EmbeddedServerConfig, ServerState, ServerStatus } from "@/types/embeddedServer";
import type { TunnelConfig, TunnelState, TunnelStatus } from "@/types/tunnel";
import { servicesAtQuit, servicesAtQuitSentence } from "./servicesAtQuit";

const stats = (active: number) => ({
  bytesSent: 0,
  bytesReceived: 0,
  activeConnections: active,
  totalConnections: active,
});
const tunnel = (id: string, host?: object, extra: object = {}) =>
  ({
    id,
    name: `T ${id}`,
    tunnelType: { type: "local" },
    ...(host ? { host } : {}),
    ...extra,
  }) as TunnelConfig;
const server = (id: string, host?: object) =>
  ({ id, name: `S ${id}`, serverType: "http", ...(host ? { host } : {}) }) as EmbeddedServerConfig;
const tState = (status: TunnelStatus, active = 0) =>
  ({ status, stats: stats(active) }) as TunnelState;
const sState = (status: ServerStatus, active = 0) =>
  ({ status, stats: stats(active) }) as ServerState;
const EDGE = { kind: "agent", agentId: "edge" };
const AGENTS = [{ id: "edge", name: "Edge box" }] as never;

describe("what quitting stops (#6028, question 2)", () => {
  it("is not asked about while nothing is open", () => {
    expect(
      servicesAtQuit({
        tunnels: [tunnel("a")],
        tunnelStates: { a: tState("connected") },
        servers: [server("s")],
        serverStates: { s: sState("running") },
        agents: [],
      })
    ).toEqual([]);
  });

  it("lists every service that runs once one has a connection open, on agents too", () => {
    const rows = servicesAtQuit({
      tunnels: [
        tunnel("a"),
        tunnel("off"),
        tunnel("far", EDGE),
        tunnel("lost", { kind: "agent", agentId: "x" }),
      ],
      tunnelStates: {
        a: tState("connected", 2),
        off: tState("disconnected", 3),
        far: tState("reconnecting"),
        lost: tState("connected"),
      },
      servers: [server("s"), server("t")],
      serverStates: { s: sState("running", 1), t: sState("error") },
      agents: AGENTS,
    });
    expect(rows).toStrictEqual([
      { key: "a", name: "T a", type: "local", open: 2 },
      { key: "s", name: "S s", type: "http", open: 1 },
      { key: "far", name: "T far", type: "local", open: 0, agent: "Edge box" },
      { key: "lost", name: "T lost", type: "local", open: 0, agent: "x" },
    ]);
  });

  it("says once that they stop, and who is cut off, in plain counts (#8502)", () => {
    const row = (open: number) => ({ key: "k", name: "n", open });
    expect(servicesAtQuitSentence([row(2), row(0), row(1), row(0)])).toBe(
      "4 services will be stopped, and 3 connections to them will be cut off."
    );
    expect(servicesAtQuitSentence([row(1)])).toBe(
      "1 service will be stopped, and 1 connection to it will be cut off."
    );
    expect(servicesAtQuitSentence([row(0), row(0)])).toBe("2 services will be stopped.");
  });

  it("marks a chained hop, so its row draws the link (#8502)", () => {
    const rows = servicesAtQuit({
      tunnels: [tunnel("p"), tunnel("hop", undefined, { companionOf: "p" })],
      tunnelStates: { p: tState("connected", 1), hop: tState("connected") },
      servers: [],
      serverStates: {},
      agents: [],
    });
    expect(rows.map((row) => row.hop)).toEqual([undefined, true]);
  });

  it("lists the services in use first, the rest in their order (#8420)", () => {
    const rows = servicesAtQuit({
      tunnels: [tunnel("idle"), tunnel("used"), tunnel("quiet")],
      tunnelStates: {
        idle: tState("connected"),
        used: tState("connected", 1),
        quiet: tState("connected"),
      },
      servers: [server("busy")],
      serverStates: { busy: sState("running", 2) },
      agents: [],
    });
    expect(rows.map((row) => row.key)).toEqual(["used", "busy", "idle", "quiet"]);
  });
});
