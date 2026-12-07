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
    ["notReachable", "disconnected", "Not reachable"],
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
