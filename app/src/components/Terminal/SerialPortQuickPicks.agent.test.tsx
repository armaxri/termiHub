/**
 * The "Use …" picks of an agent-hosted serial tab whose port is missing
 * (#6956): the agent host's ports, the same USB device first when it was seen
 * on that host, and "Save to connection" writing the agent definition.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { listSerialPortInfos } from "@/services/api";
import {
  connectTabOnSerialPort,
  saveSerialPortToAgentDefinition,
  saveSerialPortToConnection,
  serialAgentDefinitionOfTab,
} from "@/services/serialPortPick";
import { forgetSerialDevices, rememberSerialDevices } from "@/utils/serialPorts";
import { SerialPortQuickPicks } from "./SerialPortQuickPicks";

const agentPorts = vi.hoisted(() => vi.fn());

vi.mock("@/services/api", () => ({ listSerialPortInfos: vi.fn() }));
vi.mock("@/services/serialPortPick", () => ({
  agentSerialPortLister: (agentId: string) => () => agentPorts(agentId),
  connectTabOnSerialPort: vi.fn(),
  saveSerialPortToConnection: vi.fn(() => Promise.resolve()),
  saveSerialPortToAgentDefinition: vi.fn(() => Promise.resolve()),
  serialAgentDefinitionOfTab: vi.fn(),
}));

const localLister = listSerialPortInfos as ReturnType<typeof vi.fn>;
const connect = connectTabOnSerialPort as ReturnType<typeof vi.fn>;
const saveLocal = saveSerialPortToConnection as ReturnType<typeof vi.fn>;
const saveAgent = saveSerialPortToAgentDefinition as ReturnType<typeof vi.fn>;
const definitionOf = serialAgentDefinitionOfTab as ReturnType<typeof vi.fn>;

const FTDI = { vendorId: "0403", productId: "6001", serialNumber: "A10K3Z" };
const REF = { agentId: "agent-1", definitionId: "def-1" };

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function rows(): string[] {
  return Array.from(container.querySelectorAll("li")).map((li) => li.textContent ?? "");
}

async function render(configuredPort: string, connectionId?: string): Promise<void> {
  await act(async () => {
    root.render(
      <SerialPortQuickPicks
        tabId="tab-1"
        configuredPort={configuredPort}
        connectionId={connectionId}
        agentId="agent-1"
      />
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SerialPortQuickPicks on an agent-hosted tab (#6956)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    forgetSerialDevices();
    definitionOf.mockReturnValue(REF);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the agent host's ports, not this computer's", async () => {
    agentPorts.mockResolvedValue([
      { path: "/dev/ttyACM0", description: "Arduino Uno" },
      { path: "/dev/ttyUSB1", description: "FT232R USB UART" },
    ]);
    await render("/dev/ttyUSB0");
    expect(agentPorts).toHaveBeenCalledWith("agent-1");
    expect(localLister).not.toHaveBeenCalled();
    expect(rows()).toEqual(["Use /dev/ttyACM0Arduino Uno", "Use /dev/ttyUSB1FT232R USB UART"]);
  });

  it("lists bare paths from an agent before protocol 0.52.0", async () => {
    agentPorts.mockResolvedValue(["/dev/ttyACM0", "/dev/ttyUSB1"]);
    await render("/dev/ttyUSB0");
    expect(rows()).toEqual(["Use /dev/ttyACM0", "Use /dev/ttyUSB1"]);
  });

  it("puts the device last seen on that host's missing port first", async () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }], "agent-1");
    agentPorts.mockResolvedValue([
      { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
      { path: "/dev/ttyUSB1", description: "FT232R USB UART", ...FTDI },
    ]);
    await render("/dev/ttyUSB0");
    expect(rows()[0]).toBe("Use /dev/ttyUSB1FT232R USB UARTSame device");
  });

  it("does not match a device seen on this computer's port of the same name", async () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }]);
    agentPorts.mockResolvedValue([{ path: "/dev/ttyUSB1", description: "FT232R", ...FTDI }]);
    await render("/dev/ttyUSB0");
    expect(rows()).toEqual(["Use /dev/ttyUSB1FT232R"]);
  });

  it("reconnects on the chosen port without saving it", async () => {
    agentPorts.mockResolvedValue([{ path: "/dev/ttyUSB1" }]);
    await render("/dev/ttyUSB0");
    act(() => query("serial-port-pick-use-/dev/ttyUSB1")?.click());
    expect(connect).toHaveBeenCalledWith("tab-1", "/dev/ttyUSB1");
    expect(saveAgent).not.toHaveBeenCalled();
  });

  it("saves it to the agent definition when asked, never to a local connection", async () => {
    agentPorts.mockResolvedValue([{ path: "/dev/ttyUSB1" }]);
    await render("/dev/ttyUSB0", "conn-1");
    act(() => query("serial-port-picks-save")?.click());
    act(() => query("serial-port-pick-use-/dev/ttyUSB1")?.click());
    expect(saveAgent).toHaveBeenCalledWith(REF, "/dev/ttyUSB1");
    expect(saveLocal).not.toHaveBeenCalled();
    expect(connect).toHaveBeenCalledWith("tab-1", "/dev/ttyUSB1");
  });

  it("offers no save for an ad-hoc agent session", async () => {
    definitionOf.mockReturnValue(undefined);
    agentPorts.mockResolvedValue([{ path: "/dev/ttyUSB1" }]);
    await render("/dev/ttyUSB0", "conn-1");
    expect(query("serial-port-picks-save")).toBeNull();
  });
});
