import { describe, expect, it } from "vitest";

import type { SavedConnection } from "@/types/connection";
import type { TerminalOptions } from "@/types/terminal";
import { EMPTY_AGENTS_VIEW, type AgentsView } from "./agentsBridge";
import { connectionsOverriding } from "./connectionOverrides";

function saved(id: string, name: string, terminalOptions?: TerminalOptions): SavedConnection {
  return {
    id,
    name,
    config: { type: "local", config: {} },
    folderId: null,
    terminalOptions,
  } as SavedConnection;
}

function agentsWith(
  definitions: { id: string; name: string; terminalOptions?: TerminalOptions }[]
): AgentsView {
  return {
    ...EMPTY_AGENTS_VIEW,
    remoteAgents: [{ id: "agent-lab", name: "Lab" } as AgentsView["remoteAgents"][number]],
    agentDefinitions: {
      "agent-lab": definitions.map((d) => ({
        ...d,
        sessionType: "shell",
        config: {},
        persistent: false,
        folderId: null,
      })),
    },
  };
}

describe("connectionsOverriding", () => {
  it("finds nothing when no connection sets its own value", () => {
    const connections = [saved("a", "Alpha"), saved("b", "Beta", { fontFamily: "Menlo" })];
    expect(connectionsOverriding("fontSize", connections, EMPTY_AGENTS_VIEW)).toEqual([]);
  });

  it("lists saved connections that set the option", () => {
    const connections = [
      saved("a", "Alpha", { fontSize: 18 }),
      saved("b", "Beta"),
      saved("c", "Gamma", { fontSize: 11 }),
    ];
    expect(connectionsOverriding("fontSize", connections, EMPTY_AGENTS_VIEW)).toEqual([
      { kind: "saved", id: "a", name: "Alpha" },
      { kind: "saved", id: "c", name: "Gamma" },
    ]);
  });

  it("counts agent-hosted connections and names their agent", () => {
    const agents = agentsWith([
      { id: "d1", name: "Bench", terminalOptions: { lineEnding: "crlf" } },
      { id: "d2", name: "Shell" },
    ]);
    expect(connectionsOverriding("lineEnding", [], agents)).toEqual([
      { kind: "agent", agentId: "agent-lab", agentName: "Lab", id: "d1", name: "Bench" },
    ]);
  });

  it("counts a switch set to false as its own value", () => {
    const connections = [saved("a", "Alpha", { cursorBlink: false })];
    expect(connectionsOverriding("cursorBlink", connections, EMPTY_AGENTS_VIEW)).toHaveLength(1);
  });

  it("lists connections with their own line height (#8720)", () => {
    const connections = [saved("a", "Alpha", { lineHeight: 1.4 }), saved("b", "Beta", {})];
    expect(connectionsOverriding("lineHeight", connections, EMPTY_AGENTS_VIEW)).toEqual([
      { kind: "saved", id: "a", name: "Alpha" },
    ]);
  });

  it("ignores an empty font family, which means the global one", () => {
    const connections = [saved("a", "Alpha", { fontFamily: "" })];
    expect(connectionsOverriding("fontFamily", connections, EMPTY_AGENTS_VIEW)).toEqual([]);
  });
});
