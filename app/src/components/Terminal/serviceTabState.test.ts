/**
 * A service tab's state (#6777): the terminal tabs' mark per service state,
 * and the state in the tab's accessible name.
 */
import { describe, expect, it } from "vitest";
import type { TerminalTab } from "@/types/terminal";
import type { TunnelStatus } from "@/types/tunnel";
import type { ServerStatus } from "@/types/embeddedServer";
import { serviceTabLabel, serviceTabState, type ServiceStateMaps } from "./serviceTabState";

type ServiceTab = Pick<TerminalTab, "contentType" | "tunnelEditorMeta" | "serverEditorMeta">;

const tunnelTab: ServiceTab = { contentType: "tunnel-editor", tunnelEditorMeta: { tunnelId: "t" } };
const serverTab: ServiceTab = { contentType: "server-editor", serverEditorMeta: { serverId: "s" } };

function tunnel(status: TunnelStatus): ServiceStateMaps {
  return { tunnelStates: { t: { status } }, serverStates: {} };
}
function server(status: ServerStatus): ServiceStateMaps {
  return { tunnelStates: {}, serverStates: { s: { status } } };
}

describe("serviceTabState (#6777)", () => {
  it.each<[TunnelStatus, string | undefined, string]>([
    ["connected", "connected", "Running"],
    ["connecting", "connecting", "Starting"],
    ["reconnecting", "connecting", "Reconnecting"],
    ["stopping", "connecting", "Stopping"],
    ["error", "failed", "Error"],
    ["missingConnection", "failed", "Needs a connection"],
    ["notReachable", "disconnected", "Offline"],
    ["waiting", undefined, "Waiting"],
    ["disconnected", undefined, "Stopped"],
  ])("a tunnel that is %s gets mark %s and reads %s", (raw, status, word) => {
    expect(serviceTabState(tunnelTab, tunnel(raw))).toEqual({ status, word, kind: "tunnel" });
  });

  it.each<[ServerStatus, string | undefined]>([
    ["running", "connected"],
    ["starting", "connecting"],
    ["error", "failed"],
    ["stopped", undefined],
  ])("a file server that is %s gets mark %s", (raw, status) => {
    expect(serviceTabState(serverTab, server(raw))).toMatchObject({ status, kind: "file server" });
  });

  it("reads a service with no state yet as stopped, without a mark", () => {
    const empty = { tunnelStates: {}, serverStates: {} };
    expect(serviceTabState(tunnelTab, empty)).toEqual({
      status: undefined,
      word: "Stopped",
      kind: "tunnel",
    });
  });

  it("gives no state to the editor of an unsaved service or to other tabs", () => {
    const maps = tunnel("error");
    expect(
      serviceTabState({ contentType: "tunnel-editor", tunnelEditorMeta: { tunnelId: null } }, maps)
    ).toBeNull();
    expect(
      serviceTabState({ contentType: "server-editor", serverEditorMeta: { serverId: null } }, maps)
    ).toBeNull();
    expect(serviceTabState({ contentType: "settings" }, maps)).toBeNull();
  });

  it("says title, kind and state in the accessible name", () => {
    const state = serviceTabState(tunnelTab, tunnel("error"))!;
    expect(serviceTabLabel("Shop database", state)).toBe("Shop database, tunnel, error");
    const shared = serviceTabState(serverTab, server("running"))!;
    expect(serviceTabLabel("Photos", shared)).toBe("Photos, file server, running");
  });
});

describe("serviceTabState, a running tunnel that does not work (#8414)", () => {
  it("warns while what it reaches refuses, as its row does", () => {
    const maps: ServiceStateMaps = {
      tunnelStates: { t: { status: "connected", stats: { refused: 3 } } },
      serverStates: {},
    };
    expect(serviceTabState(tunnelTab, maps)).toEqual({
      status: "degraded",
      word: "Running, but what it reaches refuses connections",
      kind: "tunnel",
    });
  });

  it("warns while its chained hop is down, and not while it runs", () => {
    const pair = (hop: TunnelStatus): ServiceStateMaps => ({
      tunnelStates: { t: { status: "connected" }, h: { status: hop } },
      tunnels: [{ id: "t" }, { id: "h", companionOf: "t" }],
      serverStates: {},
    });
    expect(serviceTabState(tunnelTab, pair("error"))).toMatchObject({
      status: "degraded",
      word: "Running, but it does not work on this computer",
    });
    expect(serviceTabState(tunnelTab, pair("connected"))?.status).toBe("connected");
    expect(serviceTabState(tunnelTab, pair("connecting"))?.status).toBe("connected");
  });

  it("does not warn of refusals once it no longer runs", () => {
    const maps: ServiceStateMaps = {
      tunnelStates: { t: { status: "error", stats: { refused: 3 } } },
      serverStates: {},
    };
    expect(serviceTabState(tunnelTab, maps)?.status).toBe("failed");
  });
});

describe("serviceTabState, network tool tabs (#7088)", () => {
  const toolTab = { id: "n1", contentType: "network-diagnostic" as const };
  const maps: ServiceStateMaps = { tunnelStates: {}, serverStates: {} };

  it.each([
    ["running", "connecting", "Running"],
    ["done", "finished", "Done"],
    ["failed", "failed", "Failed"],
  ] as const)("shows a %s run as %s, %s", (run, status, word) => {
    expect(serviceTabState(toolTab, { ...maps, networkToolRunStates: { n1: run } })).toEqual({
      status,
      word,
      kind: null,
    });
  });

  it("shows nothing for a tool tab without a run", () => {
    expect(serviceTabState(toolTab, maps)).toBeNull();
    expect(
      serviceTabState(toolTab, { ...maps, networkToolRunStates: { other: "running" } })
    ).toBeNull();
  });

  it("names the run in the tab's accessible name, after the tool's title", () => {
    const state = serviceTabState(toolTab, { ...maps, networkToolRunStates: { n1: "running" } })!;
    expect(serviceTabLabel("Ping: db1", state)).toBe("Ping: db1, running");
  });
});
