/**
 * Every open tab and where it is (#7930), across panels and tab groups, and a
 * saved connection's open session tab in any group.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { seedTwoGroupLayout } from "@/test/openTabsLayout";
import type { TerminalTab } from "@/types/terminal";
import {
  openAgentSessionIn,
  openSessionOfConnection,
  openTabPlaces,
  type OpenTabPlace,
} from "./openTabPlaces";

beforeEach(() => {
  useAppStore.setState({ ...useAppStore.getInitialState() });
});

describe("openTabPlaces", () => {
  it("lists the tabs of every group, hidden ones too, with where each is", () => {
    seedTwoGroupLayout();
    const places = openTabPlaces(useAppStore.getState());
    expect(places.map((p) => [p.tab.id, p.where, p.current])).toEqual([
      ["local", "Main · Left panel", true],
      ["prod", "Main · Left panel", false],
      ["logs", "Main · Right panel", false],
      ["db", "Lab", false],
    ]);
  });

  it("says nothing about where with one group and one panel", () => {
    useAppStore.getState().addTab("Only", "local");
    const [only] = openTabPlaces(useAppStore.getState());
    expect(only.where).toBe("");
    expect(only.title).toBe("Only");
  });
});

describe("openSessionOfConnection", () => {
  it("finds a connection's tab in a hidden tab group", () => {
    seedTwoGroupLayout();
    const place = openSessionOfConnection(useAppStore.getState(), "c-db");
    expect(place?.tab.id).toBe("db");
    expect(place?.groupId).toBe("g-lab");
  });

  it("is null for a connection with no open tab", () => {
    seedTwoGroupLayout();
    expect(openSessionOfConnection(useAppStore.getState(), "c-none")).toBeNull();
    expect(openSessionOfConnection(useAppStore.getState(), "")).toBeNull();
  });
});

describe("openAgentSessionIn (#9224)", () => {
  /** A place of a remote session tab on agent `agentId`, of `definitionId`. */
  function agentPlace(
    id: string,
    agentId: string,
    definitionId: string,
    contentType: TerminalTab["contentType"] = "terminal"
  ): OpenTabPlace {
    const tab = {
      id,
      contentType,
      isActive: false,
      config: { type: "remote-session", config: { agentId, definitionId } },
    } as unknown as TerminalTab;
    return { tab, title: id, groupId: "g", panelId: "p", where: "", current: false };
  }

  it("finds the session of a definition on its agent only", () => {
    const places = [
      agentPlace("other-agent", "box", "d1"),
      agentPlace("other-def", "lab", "d2"),
      agentPlace("editor", "lab", "d1", "connection-editor"),
      agentPlace("build", "lab", "d1"),
    ];
    expect(openAgentSessionIn(places, "g", "lab", "d1")?.tab.id).toBe("build");
  });

  it("finds a workspace-launched session by its agent reference", () => {
    const place = agentPlace("ws", "", "");
    place.tab.workspaceAgentRef = { agentId: "lab", definitionId: "d1" };
    expect(openAgentSessionIn([place], "g", "lab", "d1")?.tab.id).toBe("ws");
  });

  it("is null when it has no open tab", () => {
    expect(openAgentSessionIn([agentPlace("x", "lab", "d2")], "g", "lab", "d1")).toBeNull();
    expect(openAgentSessionIn([agentPlace("x", "lab", "d1")], "g", "", "d1")).toBeNull();
  });
});
