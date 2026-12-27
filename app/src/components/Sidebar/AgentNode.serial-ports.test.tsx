/**
 * "New serial session ▸" in a connected agent's context menu (#5075, #9469):
 * one row per port the agent reports, then Other…, which opens the agent's
 * New connection editor on the Serial type with the port filled in. An agent
 * advertising `serialPortRescan` is asked for its current ports while the menu
 * is open (rescanned with the editor's backoff), so an adapter plugged in after
 * connect is offered and an unplugged one is not. Older agents keep the
 * connect-time `availableSerialPorts` snapshot. With no port the item stays,
 * off, with a reason. The tab names the agent: `Lab Box · ttyUSB0`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { AgentNode } from "./AgentNode";
import { DEFAULT_AGENT_SETTINGS, type RemoteAgentDefinition } from "@/types/connection";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import type { AgentSerialPortsResult } from "@/services/api";
import { SERIAL_PORT_RESCAN_INTERVAL_MS } from "@/components/DynamicForm/useSerialPortRescan";
import { offReasonOf } from "@/test/offReason";
import { collectLiveTabs } from "@/store/layoutHelpers";

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useDndContext: () => ({ active: null }),
  useDndMonitor: () => {},
}));

vi.mock("@dnd-kit/utilities", () => ({
  CSS: { Transform: { toString: () => "" } },
}));

const listAgentSerialPortsMock = vi.fn(
  (..._args: unknown[]): Promise<AgentSerialPortsResult> =>
    Promise.resolve({ supported: true, ports: [] })
);

vi.mock("@/services/api", () => ({
  removeCredential: vi.fn(() => Promise.resolve()),
  storeCredential: vi.fn(() => Promise.resolve()),
  cancelConnectAgent: vi.fn(() => Promise.resolve()),
  disconnectAgent: vi.fn(() => Promise.resolve()),
  shutdownAgent: vi.fn(() => Promise.resolve(0)),
  listAgentConnections: vi.fn(() => Promise.resolve({ connections: [], folders: [] })),
  saveAgentDefinition: vi.fn(),
  updateAgentDefinition: vi.fn(),
  deleteAgentDefinition: vi.fn(() => Promise.resolve()),
  createAgentFolder: vi.fn(),
  updateAgentFolder: vi.fn(),
  deleteAgentFolder: vi.fn(() => Promise.resolve()),
  listSerialPorts: vi.fn(() => Promise.resolve(["/dev/local-should-not-be-used"])),
  listAgentSerialPorts: (...args: unknown[]) => listAgentSerialPortsMock(...args),
}));

vi.mock("@/hooks/useDesktopVersion", () => ({ useDesktopVersion: () => "0.5.0" }));
vi.mock("@/components/ui/Tooltip", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/Tooltip")>()),
  Tooltip: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    Tooltip: ({ children }: { children: React.ReactNode }) => children,
  };
});
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendError: vi.fn() }));
vi.mock("./AgentSetupDialog", () => ({ AgentSetupDialog: () => null }));
vi.mock("./ConnectionErrorDialog", () => ({ ConnectionErrorDialog: () => null }));
vi.mock("./InlineFolderInput", () => ({ InlineFolderInput: () => null }));
vi.mock("@/components/AgentUpdateBanner", () => ({
  useAgentUpdateStrip: () => ({ element: null, text: undefined, steps: [], onStep: () => {} }),
  useAgentUpdateMarker: () => null,
}));

const AGENT_ID = "agent-serial-menu-test";

function makeAgent(snapshot: string[], serialPortRescan?: boolean): RemoteAgentDefinition {
  return {
    id: AGENT_ID,
    name: "Lab Box",
    config: { host: "lab.example.com", port: 22, username: "user", authMethod: "password" },
    connectionState: "connected",
    isExpanded: true,
    agentSettings: DEFAULT_AGENT_SETTINGS,
    capabilities: {
      connectionTypes: [],
      maxSessions: 10,
      availableShells: ["bash"],
      availableSerialPorts: snapshot,
      availableDockerImages: [],
      agentVersion: "0.5.0",
      ...(serialPortRescan === undefined ? {} : { serialPortRescan }),
    },
  };
}

let container: HTMLDivElement;
let root: Root;
let addTab: ReturnType<typeof vi.fn<(...args: unknown[]) => string>>;
let openAgentDefinitionEditorTab: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const serialItem = () =>
  document.querySelector<HTMLElement>('[data-testid="context-agent-new-serial"]');
const portRows = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="context-agent-new-serial-port"]')
  );
const portNames = () => portRows().map((row) => row.dataset.port);
const otherRow = () =>
  document.querySelector<HTMLElement>('[data-testid="context-agent-new-serial-other"]');

setupAgentsRegion();

describe("AgentNode — New serial session port submenu (#5075, #9469)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    addTab = vi.fn((..._args: unknown[]) => "tab-id");
    openAgentDefinitionEditorTab = vi.fn();
    useAppStore.setState({ addTab, openAgentDefinitionEditorTab });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
    listAgentSerialPortsMock.mockReset();
    listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: [] });
  });

  function render(agent: RemoteAgentDefinition): void {
    seedAgentsRegion({ remoteAgents: [agent] });
    act(() => {
      root.render(React.createElement(AgentNode, { agent }));
    });
  }

  async function openMenu(): Promise<void> {
    const header = container.querySelector(`[data-testid="agent-header-${AGENT_ID}"]`);
    expect(header).not.toBeNull();
    act(() => {
      header!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await flush();
  }

  async function openSubmenu(): Promise<void> {
    await openMenu();
    const item = serialItem();
    expect(item).not.toBeNull();
    act(() => item!.click());
    await flush();
  }

  async function choosePort(port: string): Promise<void> {
    const row = portRows().find((r) => r.dataset.port === port);
    expect(row).toBeDefined();
    act(() => row!.click());
    await flush();
  }

  function expectSerialTab(title: string, port: string): void {
    expect(addTab).toHaveBeenCalledWith(
      title,
      "remote-session",
      expect.objectContaining({
        config: expect.objectContaining({ agentId: AGENT_ID, sessionType: "serial", port }),
      })
    );
  }

  describe("no port", () => {
    it("keeps the item, off, saying the list refreshes, for a rescanning agent", async () => {
      listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: [] });
      render(makeAgent(["/dev/ttyACM0"], true));
      await openMenu();
      const item = serialItem();
      expect(item).not.toBeNull();
      expect(item!.getAttribute("aria-disabled")).toBe("true");
      expect(offReasonOf(item)).toBe(
        "No serial port found on Lab Box. Plug one in; the list refreshes."
      );
      act(() => item!.click());
      await flush();
      expect(portRows()).toHaveLength(0);
      expect(otherRow()).toBeNull();
      expect(addTab).not.toHaveBeenCalled();
    });

    it("names an agent too old to look again with a reason of its own", async () => {
      render(makeAgent([], false));
      await openMenu();
      const item = serialItem();
      expect(item).not.toBeNull();
      expect(offReasonOf(item)).toMatch(/^No serial port found on Lab Box when it connected\./);
      expect(offReasonOf(item)).toMatch(/too old to look again/);
      expect(listAgentSerialPortsMock).not.toHaveBeenCalled();
    });

    it("gives the too-old reason when the agent answers rescan as unsupported", async () => {
      listAgentSerialPortsMock.mockResolvedValue({ supported: false, ports: [] });
      render(makeAgent([], true));
      await openMenu();
      expect(offReasonOf(serialItem())).toMatch(/too old to look again/);
    });
  });

  describe("one port", () => {
    it("lists it, then Other…, and opens a tab that names the agent", async () => {
      listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: ["/dev/ttyUSB0"] });
      render(makeAgent([], true));
      await openSubmenu();

      expect(listAgentSerialPortsMock).toHaveBeenCalledWith(AGENT_ID);
      expect(portNames()).toEqual(["/dev/ttyUSB0"]);
      expect(otherRow()).not.toBeNull();
      await choosePort("/dev/ttyUSB0");
      expectSerialTab("Lab Box · ttyUSB0", "/dev/ttyUSB0");
      // The agent's serial backend reads `port` only (#6970).
      const { config } = addTab.mock.calls[0][2] as { config: Record<string, unknown> };
      expect("serialPort" in config).toBe(false);
      expect(config.title).toBe("Lab Box · ttyUSB0");
    });

    it("numbers the title when a tab already carries it", async () => {
      listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: ["/dev/ttyUSB0"] });
      render(makeAgent([], true));
      // A real tab already carries the title.
      useAppStore.getInitialState().addTab("Lab Box · ttyUSB0", "local", {
        type: "local",
        config: {},
      });
      expect(collectLiveTabs(useAppStore.getState()).map((t) => t.title)).toContain(
        "Lab Box · ttyUSB0"
      );
      await openSubmenu();
      await choosePort("/dev/ttyUSB0");
      expectSerialTab("Lab Box · ttyUSB0 2", "/dev/ttyUSB0");
    });

    it("shows the device the agent reports beside the port", async () => {
      listAgentSerialPortsMock.mockResolvedValue({
        supported: true,
        ports: ["/dev/ttyUSB0"],
        details: [{ path: "/dev/ttyUSB0", description: "FT232R USB UART" }],
      });
      render(makeAgent([], true));
      await openSubmenu();
      expect(portRows()[0].textContent).toContain("FT232R USB UART");
    });
  });

  describe("several ports", () => {
    it("lists every port in natural order and opens the one chosen", async () => {
      listAgentSerialPortsMock.mockResolvedValue({
        supported: true,
        ports: ["/dev/ttyUSB10", "/dev/ttyACM0", "/dev/ttyUSB2"],
      });
      render(makeAgent(["/dev/ttyS0"], true));
      await openSubmenu();
      expect(portNames()).toEqual(["/dev/ttyACM0", "/dev/ttyUSB2", "/dev/ttyUSB10"]);
      await choosePort("/dev/ttyUSB10");
      expect(addTab).toHaveBeenCalledTimes(1);
      expectSerialTab("Lab Box · ttyUSB10", "/dev/ttyUSB10");
    });

    it("Other… opens the agent's new Serial connection with the first port filled in", async () => {
      listAgentSerialPortsMock.mockResolvedValue({
        supported: true,
        ports: ["/dev/ttyUSB0", "/dev/ttyACM0"],
      });
      render(makeAgent([], true));
      await openSubmenu();
      act(() => otherRow()!.click());
      await flush();
      expect(addTab).not.toHaveBeenCalled();
      expect(openAgentDefinitionEditorTab).toHaveBeenCalledWith(AGENT_ID, "new", null, undefined, {
        type: "serial",
        config: { port: "/dev/ttyACM0" },
      });
    });
  });

  it("does not scan the agent while the menu is closed", async () => {
    render(makeAgent(["/dev/ttyUSB0"], true));
    await flush();
    expect(listAgentSerialPortsMock).not.toHaveBeenCalled();
  });

  it("drops an unplugged snapshot port", async () => {
    listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: ["/dev/ttyUSB2"] });
    render(makeAgent(["/dev/ttyACM0"], true));
    await openSubmenu();
    expect(portNames()).toEqual(["/dev/ttyUSB2"]);
  });

  it("rescans while the menu stays open, so a newly plugged port appears", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listAgentSerialPortsMock.mockResolvedValueOnce({ supported: true, ports: [] });
    listAgentSerialPortsMock.mockResolvedValue({ supported: true, ports: ["COM3"] });
    render(makeAgent([], true));
    await openMenu();
    expect(serialItem()!.getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(SERIAL_PORT_RESCAN_INTERVAL_MS);
    });
    await flush();
    expect(listAgentSerialPortsMock).toHaveBeenCalledTimes(2);
    expect(serialItem()!.getAttribute("aria-disabled")).toBeNull();
    act(() => serialItem()!.click());
    await flush();
    expect(portNames()).toEqual(["COM3"]);
  });

  it("keeps the snapshot while a scan fails", async () => {
    listAgentSerialPortsMock.mockRejectedValue(new Error("agent did not answer"));
    render(makeAgent(["/dev/ttyACM0"], true));
    await openSubmenu();
    await choosePort("/dev/ttyACM0");
    expectSerialTab("Lab Box · ttyACM0", "/dev/ttyACM0");
  });

  it("keeps the snapshot when the agent reports rescan as unsupported", async () => {
    listAgentSerialPortsMock.mockResolvedValue({ supported: false, ports: [] });
    render(makeAgent(["/dev/ttyACM0"], true));
    await openSubmenu();
    expect(portNames()).toEqual(["/dev/ttyACM0"]);
  });

  describe("older agent without serialPortRescan", () => {
    it("lists every snapshot port in natural order and never asks the agent", async () => {
      render(makeAgent(["/dev/ttyS1", "/dev/ttyS0"]));
      await openSubmenu();
      expect(listAgentSerialPortsMock).not.toHaveBeenCalled();
      expect(portNames()).toEqual(["/dev/ttyS0", "/dev/ttyS1"]);
      await choosePort("/dev/ttyS1");
      expectSerialTab("Lab Box · ttyS1", "/dev/ttyS1");
    });
  });
});
