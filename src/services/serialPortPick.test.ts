/**
 * Picking another port for an agent-hosted serial tab whose port is missing
 * (#6956): the agent host's ports are listed, the chosen port reconnects the
 * agent session, and "Save to connection" writes the agent definition.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { ConnectionConfig, TerminalTab } from "@/types/terminal";

const agents = vi.hoisted(() => ({
  agentDefinitions: {} as Record<string, AgentDefinitionInfo[]>,
  remoteAgents: [] as { id: string; capabilities?: { availableSerialPorts?: string[] } }[],
  mirrorAgentIntent: vi.fn(),
}));
vi.mock("@/store/agentsBridge", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/agentsBridge")>();
  return {
    ...real,
    currentAgentsView: () => ({
      ...real.currentAgentsView(),
      agentDefinitions: agents.agentDefinitions,
      remoteAgents: agents.remoteAgents,
    }),
    mirrorAgentIntent: agents.mirrorAgentIntent,
  };
});

const api = vi.hoisted(() => ({ updateAgentDefinition: vi.fn(), listAgentSerialPorts: vi.fn() }));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  ...api,
}));

const store = vi.hoisted(() => ({
  tabs: [] as Pick<TerminalTab, "id" | "config" | "workspaceAgentRef">[],
  setTabConnectionConfig: vi.fn(),
  startFreshShellForTab: vi.fn(),
}));
vi.mock("@/store/layoutHelpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/layoutHelpers")>()),
  collectLiveTabs: () => store.tabs,
}));
vi.mock("@/store/appStore", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/store/appStore")>();
  const getState = () => ({
    ...real.useAppStore.getState(),
    setTabConnectionConfig: store.setTabConnectionConfig,
    startFreshShellForTab: store.startFreshShellForTab,
  });
  return { ...real, useAppStore: Object.assign(() => undefined, { getState }) };
});

const toast = vi.hoisted(() => ({ success: vi.fn(), failure: vi.fn() }));
vi.mock("@/components/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui")>()),
  toast,
}));

import {
  agentSerialPortLister,
  connectTabOnSerialPort,
  saveSerialPortToAgentDefinition,
  serialAgentDefinitionOf,
} from "./serialPortPick";

const definition = (config: Record<string, unknown>): AgentDefinitionInfo => ({
  id: "def-1",
  name: "board",
  sessionType: "serial",
  config,
  persistent: false,
  folderId: null,
});

const agentConfig = (config: Record<string, unknown>): ConnectionConfig =>
  ({
    type: "remote-session",
    config: { agentId: "agent-1", sessionType: "serial", ...config },
  }) as ConnectionConfig;

beforeEach(() => {
  vi.clearAllMocks();
  agents.agentDefinitions = {
    "agent-1": [definition({ port: "/dev/ttyUSB0", baudRate: "115200" })],
  };
  agents.remoteAgents = [];
  store.tabs = [];
});

describe("agentSerialPortLister", () => {
  it("lists the agent host's ports with their devices (protocol 0.52.0)", async () => {
    const details = [{ path: "/dev/ttyUSB1", description: "FT232R USB UART" }];
    api.listAgentSerialPorts.mockResolvedValue({
      supported: true,
      ports: ["/dev/ttyUSB1"],
      details,
    });
    await expect(agentSerialPortLister("agent-1")()).resolves.toBe(details);
    expect(api.listAgentSerialPorts).toHaveBeenCalledWith("agent-1");
  });

  it("lists bare paths from an agent before 0.52.0", async () => {
    api.listAgentSerialPorts.mockResolvedValue({ supported: true, ports: ["/dev/ttyACM0"] });
    await expect(agentSerialPortLister("agent-1")()).resolves.toEqual(["/dev/ttyACM0"]);
  });

  it("falls back to the connect-time snapshot of an agent that cannot list on demand", async () => {
    agents.remoteAgents = [
      { id: "agent-1", capabilities: { availableSerialPorts: ["/dev/ttyS1"] } },
    ];
    api.listAgentSerialPorts.mockResolvedValue({ supported: false, ports: [] });
    await expect(agentSerialPortLister("agent-1")()).resolves.toEqual(["/dev/ttyS1"]);
  });
});

describe("connectTabOnSerialPort on an agent-hosted tab", () => {
  it("reconnects the agent session on the chosen port", () => {
    store.tabs = [
      { id: "t1", config: agentConfig({ port: "/dev/ttyUSB0", definitionId: "def-1" }) },
    ];
    connectTabOnSerialPort("t1", "/dev/ttyUSB1");
    expect(store.setTabConnectionConfig).toHaveBeenCalledWith(
      "t1",
      agentConfig({ port: "/dev/ttyUSB1", definitionId: "def-1" })
    );
    expect(store.startFreshShellForTab).toHaveBeenCalledWith("t1");
  });

  it("keeps an ad-hoc session's serialPort in step", () => {
    store.tabs = [{ id: "t1", config: agentConfig({ serialPort: "/dev/ttyUSB0" }) }];
    connectTabOnSerialPort("t1", "/dev/ttyUSB1");
    expect(store.setTabConnectionConfig).toHaveBeenCalledWith(
      "t1",
      agentConfig({ serialPort: "/dev/ttyUSB1", port: "/dev/ttyUSB1" })
    );
  });

  it("leaves an agent shell tab alone", () => {
    store.tabs = [{ id: "t1", config: agentConfig({ sessionType: "shell" }) }];
    connectTabOnSerialPort("t1", "/dev/ttyUSB1");
    expect(store.startFreshShellForTab).not.toHaveBeenCalled();
  });
});

describe("serialAgentDefinitionOf", () => {
  it("names the definition the tab was opened from", () => {
    expect(serialAgentDefinitionOf({ config: agentConfig({ definitionId: "def-1" }) })).toEqual({
      agentId: "agent-1",
      definitionId: "def-1",
    });
  });

  it("finds the definition of a workspace-restored tab", () => {
    const tab = {
      config: agentConfig({}),
      workspaceAgentRef: { agentId: "agent-1", definitionId: "def-1" },
    };
    expect(serialAgentDefinitionOf(tab)?.definitionId).toBe("def-1");
  });

  it("has none for an ad-hoc session, a deleted definition or a direct tab", () => {
    expect(serialAgentDefinitionOf({ config: agentConfig({ serialPort: "x" }) })).toBeUndefined();
    expect(
      serialAgentDefinitionOf({ config: agentConfig({ definitionId: "gone" }) })
    ).toBeUndefined();
    const direct = { type: "serial", config: { port: "COM3" } } as ConnectionConfig;
    expect(serialAgentDefinitionOf({ config: direct })).toBeUndefined();
  });
});

describe("saveSerialPortToAgentDefinition", () => {
  const ref = { agentId: "agent-1", definitionId: "def-1" };

  it("writes the port into the definition and refreshes the agent tree", async () => {
    const updated = definition({ port: "/dev/ttyUSB1", baudRate: "115200" });
    api.updateAgentDefinition.mockResolvedValue(updated);
    await saveSerialPortToAgentDefinition(ref, "/dev/ttyUSB1");
    expect(api.updateAgentDefinition).toHaveBeenCalledWith("agent-1", {
      id: "def-1",
      config: { port: "/dev/ttyUSB1", baudRate: "115200" },
    });
    expect(agents.mirrorAgentIntent).toHaveBeenCalledWith("agent.updateDefinition", {
      id: "agent-1",
      definition: updated,
    });
    expect(toast.success).toHaveBeenCalledOnce();
  });

  it("says so, with Retry, when the agent refuses", async () => {
    api.updateAgentDefinition.mockRejectedValue(new Error("agent offline"));
    await saveSerialPortToAgentDefinition(ref, "/dev/ttyUSB1");
    expect(agents.mirrorAgentIntent).not.toHaveBeenCalled();
    expect(toast.failure).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't save /dev/ttyUSB1 to the connection" })
    );
  });
});
