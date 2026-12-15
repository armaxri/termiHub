/**
 * Switching a serial tab's line ending live (#7110), and where the switched
 * ending is saved: a direct tab's local connection, or the agent definition
 * an agent-hosted tab came from.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { SavedConnection } from "@/types/connection";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";

const saved = vi.hoisted(() => ({ connections: [] as SavedConnection[] }));
vi.mock("@/store/connectionsBridge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/connectionsBridge")>();
  return {
    ...real,
    currentConnectionsView: () => ({ ...real.currentConnectionsView(), ...saved }),
  };
});

const agents = vi.hoisted(() => ({
  agentDefinitions: {} as Record<string, AgentDefinitionInfo[]>,
  mirrorAgentIntent: vi.fn(),
}));
vi.mock("@/store/agentsBridge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/agentsBridge")>();
  return {
    ...real,
    currentAgentsView: () => ({
      ...real.currentAgentsView(),
      agentDefinitions: agents.agentDefinitions,
    }),
    mirrorAgentIntent: agents.mirrorAgentIntent,
  };
});

const api = vi.hoisted(() => ({ updateAgentDefinition: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));

import { useAppStore } from "@/store/appStore";
import { TERMINAL_NOTE_EVENT, type TerminalNoteDetail } from "./serialLine";
import {
  lineEndingSaveTarget,
  liveLineEnding,
  saveLineEnding,
  switchLineEnding,
} from "./serialLineEnding";

type TabFields = Pick<TerminalTab, "id" | "connectionId" | "config" | "workspaceAgentRef">;

const directConfig: ConnectionConfig = { type: "serial", config: { port: "COM3" } };
const definition = (terminalOptions?: AgentDefinitionInfo["terminalOptions"]) =>
  ({
    id: "def-1",
    name: "board",
    sessionType: "serial",
    config: { port: "/dev/ttyUSB0" },
    persistent: false,
    folderId: null,
    ...(terminalOptions ? { terminalOptions } : {}),
  }) as AgentDefinitionInfo;
const agentTab: TabFields = {
  id: "t2",
  config: {
    type: "remote-session",
    config: { agentId: "agent-1", sessionType: "serial", definitionId: "def-1" },
  } as ConnectionConfig,
};

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ tabTerminalOptions: {} });
  saved.connections = [
    {
      id: "c1",
      name: "board",
      config: directConfig,
      folderId: null,
      terminalOptions: { lineEnding: "cr", fontSize: 13 },
    } as SavedConnection,
  ];
  agents.agentDefinitions = { "agent-1": [definition({ lineEnding: "lf" })] };
});

describe("switchLineEnding", () => {
  const notes: TerminalNoteDetail[] = [];
  const onNote = (e: Event) => notes.push((e as CustomEvent<TerminalNoteDetail>).detail);
  beforeEach(() => {
    notes.length = 0;
    window.addEventListener(TERMINAL_NOTE_EVENT, onNote);
  });
  afterEach(() => window.removeEventListener(TERMINAL_NOTE_EVENT, onNote));

  it("sets the tab's ending, which the terminal pushes to the session", () => {
    switchLineEnding("t1", "crlf");
    expect(useAppStore.getState().tabTerminalOptions.t1?.lineEnding).toBe("crlf");
    expect(liveLineEnding("t1")).toBe("crlf");
  });

  it("keeps the tab's other terminal options", () => {
    useAppStore.setState({ tabTerminalOptions: { t1: { fontSize: 15, lineEnding: "cr" } } });
    switchLineEnding("t1", "lf");
    expect(useAppStore.getState().tabTerminalOptions.t1).toEqual({
      fontSize: 15,
      lineEnding: "lf",
    });
  });

  it("marks the change in the tab's scrollback", () => {
    switchLineEnding("t1", "crlf");
    expect(notes).toHaveLength(1);
    expect(notes[0].tabId).toBe("t1");
    expect(notes[0].text).toMatch(/^— line ending CR\+LF \S+ —$/);
  });
});

describe("lineEndingSaveTarget", () => {
  it("offers nothing until the tab's ending differs from the saved one", () => {
    const tab: TabFields = { id: "t1", connectionId: "c1", config: directConfig };
    expect(lineEndingSaveTarget(tab)).toBeUndefined();
    switchLineEnding("t1", "cr");
    expect(lineEndingSaveTarget(tab)).toBeUndefined();
    switchLineEnding("t1", "crlf");
    expect(lineEndingSaveTarget(tab)).toEqual({
      kind: "local",
      connectionId: "c1",
      ending: "crlf",
    });
  });

  it("offers nothing for an unsaved direct tab", () => {
    switchLineEnding("t1", "crlf");
    expect(lineEndingSaveTarget({ id: "t1", config: directConfig })).toBeUndefined();
  });

  it("targets an agent-hosted tab's definition", () => {
    switchLineEnding("t2", "lf");
    expect(lineEndingSaveTarget(agentTab)).toBeUndefined();
    switchLineEnding("t2", "cr");
    expect(lineEndingSaveTarget(agentTab)).toEqual({
      kind: "agent",
      agentId: "agent-1",
      definitionId: "def-1",
      ending: "cr",
    });
  });
});

describe("saveLineEnding", () => {
  it("writes the ending into the saved connection's terminal options", async () => {
    const update = vi.fn().mockResolvedValue("c1");
    useAppStore.setState({ updateConnection: update });
    await saveLineEnding({ kind: "local", connectionId: "c1", ending: "crlf" });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "c1",
        terminalOptions: { lineEnding: "crlf", fontSize: 13 },
      })
    );
  });

  it("writes the ending into the agent definition's terminal options", async () => {
    api.updateAgentDefinition.mockResolvedValue(definition({ lineEnding: "cr" }));
    await saveLineEnding({
      kind: "agent",
      agentId: "agent-1",
      definitionId: "def-1",
      ending: "cr",
    });
    expect(api.updateAgentDefinition).toHaveBeenCalledWith("agent-1", {
      id: "def-1",
      terminal_options: { lineEnding: "cr" },
    });
    expect(agents.mirrorAgentIntent).toHaveBeenCalledOnce();
  });
});
