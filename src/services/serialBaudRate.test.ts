/**
 * Where a switched serial baud rate is saved (#6931, #6945): a direct tab's
 * local connection, or the agent definition an agent-hosted tab came from.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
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

import { baudRateSaveTarget, saveBaudRateToAgentDefinition } from "./serialBaudRate";

const definition = (config: Record<string, unknown>): AgentDefinitionInfo => ({
  id: "def-1",
  name: "board",
  sessionType: "serial",
  config,
  persistent: false,
  folderId: null,
});

type TabFields = Pick<TerminalTab, "connectionId" | "config" | "workspaceAgentRef">;

const agentTab = (config: Record<string, unknown>, extra: Partial<TabFields> = {}): TabFields => ({
  config: {
    type: "remote-session",
    config: { agentId: "agent-1", sessionType: "serial", port: "/dev/ttyUSB0", ...config },
  } as ConnectionConfig,
  ...extra,
});

describe("baudRateSaveTarget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saved.connections = [];
    agents.agentDefinitions = { "agent-1": [definition({ baudRate: "115200" })] };
  });

  it("targets a direct tab's saved connection when the rate differs", () => {
    const config = { type: "serial", config: { port: "COM3", baudRate: "9600" } };
    saved.connections = [{ id: "c1", name: "board", config, folderId: null } as SavedConnection];
    const tab = { connectionId: "c1", config } as TabFields;
    expect(baudRateSaveTarget(tab, 9600)).toBeUndefined();
    expect(baudRateSaveTarget(tab, 57600)).toEqual({
      kind: "local",
      connectionId: "c1",
      rate: 57600,
    });
  });

  it("targets an agent-hosted tab's definition only when the rate differs (#6945)", () => {
    const tab = agentTab({ definitionId: "def-1" });
    expect(baudRateSaveTarget(tab, 115200)).toBeUndefined();
    expect(baudRateSaveTarget(tab, 921600)).toEqual({
      kind: "agent",
      agentId: "agent-1",
      definitionId: "def-1",
      rate: 921600,
    });
    expect(baudRateSaveTarget(tab, undefined)).toBeUndefined();
  });

  it("finds the definition of a tab restored from a workspace", () => {
    const tab = agentTab({}, { workspaceAgentRef: { agentId: "agent-1", definitionId: "def-1" } });
    expect(baudRateSaveTarget(tab, 921600)?.kind).toBe("agent");
  });

  it("offers nothing for an ad-hoc session or a definition the agent no longer has", () => {
    expect(baudRateSaveTarget(agentTab({ serialPort: "/dev/ttyACM0" }), 921600)).toBeUndefined();
    expect(baudRateSaveTarget(agentTab({ definitionId: "gone" }), 921600)).toBeUndefined();
  });
});

describe("saveBaudRateToAgentDefinition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps a numeric baudRate numeric and the rest of the config", async () => {
    agents.agentDefinitions = {
      "agent-1": [definition({ port: "/dev/ttyUSB0", baudRate: 9600, parity: "even" })],
    };
    api.updateAgentDefinition.mockResolvedValue(definition({}));
    await saveBaudRateToAgentDefinition("agent-1", "def-1", 57600);
    expect(api.updateAgentDefinition).toHaveBeenCalledWith("agent-1", {
      id: "def-1",
      config: { port: "/dev/ttyUSB0", baudRate: 57600, parity: "even" },
    });
    expect(agents.mirrorAgentIntent).toHaveBeenCalledOnce();
  });

  it("does nothing for an unknown definition", async () => {
    agents.agentDefinitions = {};
    await saveBaudRateToAgentDefinition("agent-1", "def-1", 57600);
    expect(api.updateAgentDefinition).not.toHaveBeenCalled();
  });
});
