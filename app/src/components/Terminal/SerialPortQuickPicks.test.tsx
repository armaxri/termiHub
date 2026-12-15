/**
 * The "Use COM5" picks of a "Serial port not found" screen (#6932), with
 * fixture port lists in place of hardware: the same USB device first, the
 * chosen port used for this session, saved only when asked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { listSerialPortInfos } from "@/services/api";
import { connectTabOnSerialPort, saveSerialPortToConnection } from "@/services/serialPortPick";
import { forgetSerialDevices, rememberSerialDevices } from "@/utils/serialPorts";
import { SerialPortQuickPicks } from "./SerialPortQuickPicks";

vi.mock("@/services/api", () => ({ listSerialPortInfos: vi.fn() }));
vi.mock("@/services/serialPortPick", () => ({
  connectTabOnSerialPort: vi.fn(),
  saveSerialPortToConnection: vi.fn(() => Promise.resolve()),
}));

const lister = listSerialPortInfos as ReturnType<typeof vi.fn>;
const connect = connectTabOnSerialPort as ReturnType<typeof vi.fn>;
const save = saveSerialPortToConnection as ReturnType<typeof vi.fn>;

const FTDI = { vendorId: "0403", productId: "6001", serialNumber: "A10K3Z" };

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
      />
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SerialPortQuickPicks (#6932)", () => {
  beforeEach(() => {
    lister.mockReset();
    connect.mockReset();
    save.mockClear();
    forgetSerialDevices();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("lists the Windows ports found now as Use actions with their names", async () => {
    lister.mockResolvedValue([
      { path: "COM3", description: "Communications Port (COM3)" },
      { path: "COM5", description: "USB Serial Device (COM5)" },
    ]);
    await render("COM4");
    expect(rows()).toEqual([
      "Use COM3Communications Port (COM3)",
      "Use COM5USB Serial Device (COM5)",
    ]);
  });

  it("puts the adapter that came back under another name first", async () => {
    // The adapter was seen on ttyUSB0 earlier in this session.
    rememberSerialDevices([{ path: "/dev/ttyUSB0", description: "FT232R USB UART", ...FTDI }]);
    lister.mockResolvedValue([
      { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
      { path: "/dev/ttyUSB1", description: "FT232R USB UART", ...FTDI },
    ]);
    await render("/dev/ttyUSB0");
    expect(rows()).toEqual([
      "Use /dev/ttyUSB1FT232R USB UARTSame device",
      "Use /dev/ttyACM0Arduino Uno",
    ]);
  });

  it("uses the chosen port for this session without saving it", async () => {
    lister.mockResolvedValue([{ path: "/dev/cu.usbserial-110", description: "CP2102" }]);
    await render("/dev/cu.usbserial-2", "conn-1");
    act(() => query("serial-port-pick-use-/dev/cu.usbserial-110")?.click());
    expect(connect).toHaveBeenCalledWith("tab-1", "/dev/cu.usbserial-110");
    expect(save).not.toHaveBeenCalled();
  });

  it("also saves it to the connection when asked", async () => {
    lister.mockResolvedValue([{ path: "COM5" }]);
    await render("COM4", "conn-1");
    act(() => query("serial-port-picks-save")?.click());
    act(() => query("serial-port-pick-use-COM5")?.click());
    expect(save).toHaveBeenCalledWith("conn-1", "COM5");
    expect(connect).toHaveBeenCalledWith("tab-1", "COM5");
  });

  it("offers no save for a tab without a saved connection", async () => {
    lister.mockResolvedValue([{ path: "COM5" }]);
    await render("COM4");
    expect(query("serial-port-picks-save")).toBeNull();
  });

  it("says when no port is there now", async () => {
    lister.mockResolvedValue([{ path: "COM4" }]);
    await render("COM4");
    // The missing port itself is never offered.
    expect(rows()).toEqual([]);
    expect(query("serial-port-picks-none")?.textContent).toBe(
      "No serial ports found — plug in a device"
    );
  });
});
