/**
 * The serial Port field lists devices, not bare paths (#6932): each detected
 * port is labelled with its device's name, a status line says how many ports
 * were found (or that none were), and the selected port's device is named.
 * Fixture port lists stand in for real hardware.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { listAgentSerialPorts, listSerialPortInfos } from "@/services/api";
import type { SettingsField } from "@/types/schema";
import type { SerialPortInfo } from "@/types/generated/SerialPortInfo";
import { SerialPortField } from "./SerialPortField";
import { forgetSerialDevices } from "@/utils/serialPorts";
import { readSerialPortList } from "@/test/serialPortList";

vi.mock("@/services/api", () => ({ listSerialPortInfos: vi.fn(), listAgentSerialPorts: vi.fn() }));

const lister = listSerialPortInfos as ReturnType<typeof vi.fn>;
const agentLister = listAgentSerialPorts as ReturnType<typeof vi.fn>;

const field: SettingsField = {
  key: "port",
  label: "Port",
  fieldType: { type: "serialPort" },
  required: true,
};

/** A Mac with two USB adapters, as the backend reports it (tty twins and Bluetooth hidden). */
const MACOS: SerialPortInfo[] = [
  {
    path: "/dev/cu.usbmodem14201",
    description: "STM32 STLink",
    manufacturer: "STMicroelectronics",
    vendorId: "0483",
    productId: "374b",
  },
  {
    path: "/dev/cu.usbserial-110",
    description: "CP2102 USB to UART Bridge Controller",
    vendorId: "10c4",
    productId: "ea60",
    serialNumber: "0001",
  },
];

/** Linux: a CDC ACM board, an FTDI adapter and a built-in UART. */
const LINUX: SerialPortInfo[] = [
  { path: "/dev/ttyACM0", description: "Arduino Uno", vendorId: "2341", productId: "0043" },
  { path: "/dev/ttyS0" },
  { path: "/dev/ttyUSB0", description: "FT232R USB UART", manufacturer: "FTDI" },
];

/** Windows: friendly names already carry the COM name. */
const WINDOWS: SerialPortInfo[] = [
  { path: "COM3", description: "Communications Port (COM3)" },
  { path: "COM5", description: "USB Serial Device (COM5)", vendorId: "1a86", productId: "7523" },
];

let container: HTMLDivElement;
let root: Root;

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Each listed port's path and the device line under it (#7455). */
function optionLabels(): [string, string | null][] {
  return readSerialPortList().map((o) => [o.value, o.description]);
}

async function render(value: string, props: { agentId?: string; availablePorts?: string[] } = {}) {
  await act(async () => {
    root.render(
      <SerialPortField
        field={field}
        value={value}
        onChange={vi.fn()}
        a11y={{ id: "port", invalid: false }}
        testIdBase="field-port"
        {...props}
      />
    );
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SerialPortField lists devices (#6932)", () => {
  beforeEach(() => {
    lister.mockReset();
    agentLister.mockReset();
    forgetSerialDevices();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("labels macOS ports with their device and counts them", async () => {
    lister.mockResolvedValue(MACOS);
    await render("");
    expect(optionLabels()).toEqual([
      ["/dev/cu.usbmodem14201", "STM32 STLink"],
      ["/dev/cu.usbserial-110", "CP2102 USB to UART Bridge Controller"],
    ]);
    expect(query("field-port-status")?.textContent).toBe("2 ports found");
  });

  it("opens the port list from a visible chevron: path first, device under it (#7455)", async () => {
    lister.mockResolvedValue(LINUX);
    await render("");
    const toggle = query("field-port-toggle") as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.disabled).toBe(false);
    expect(toggle.getAttribute("aria-label")).toBe("Show detected serial ports");
    expect(query("field-port")?.getAttribute("role")).toBe("combobox");
    expect(readSerialPortList()).toEqual([
      { value: "/dev/ttyACM0", label: "/dev/ttyACM0", description: "Arduino Uno" },
      { value: "/dev/ttyS0", label: "/dev/ttyS0", description: null },
      { value: "/dev/ttyUSB0", label: "/dev/ttyUSB0", description: "FT232R USB UART" },
    ]);
  });

  it("puts the picked port into the field", async () => {
    lister.mockResolvedValue(LINUX);
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <SerialPortField
          field={field}
          value=""
          onChange={onChange}
          a11y={{ id: "port", invalid: false }}
          testIdBase="field-port"
        />
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    act(() => (query("field-port-toggle") as HTMLButtonElement).click());
    const usb = document.querySelector('[role="option"][data-value="/dev/ttyUSB0"]') as HTMLElement;
    act(() => usb.click());
    expect(onChange).toHaveBeenLastCalledWith("/dev/ttyUSB0");
    expect(document.querySelector('[data-testid="field-port-listbox"]')).toBeNull();
  });

  it("labels Linux USB devices and leaves a built-in UART bare", async () => {
    lister.mockResolvedValue(LINUX);
    await render("/dev/ttyUSB0");
    expect(optionLabels()).toEqual([
      ["/dev/ttyACM0", "Arduino Uno"],
      ["/dev/ttyS0", null],
      ["/dev/ttyUSB0", "FT232R USB UART"],
    ]);
    expect(query("field-port-status")?.textContent).toBe("3 ports found");
    expect(query("field-port-note")?.textContent).toBe("FT232R USB UART");
  });

  it("shows Windows friendly names as they are", async () => {
    lister.mockResolvedValue(WINDOWS);
    await render("COM5");
    expect(optionLabels()).toEqual([
      ["COM3", "Communications Port (COM3)"],
      ["COM5", "USB Serial Device (COM5)"],
    ]);
    expect(query("field-port-note")?.textContent).toBe("USB Serial Device (COM5)");
  });

  it("says when no port was found", async () => {
    lister.mockResolvedValue([]);
    await render("");
    expect(query("field-port-status")?.textContent).toBe(
      "No serial ports found — plug in a device"
    );
  });

  it("says one port in the singular", async () => {
    lister.mockResolvedValue([LINUX[1]]);
    await render("");
    expect(query("field-port-status")?.textContent).toBe("1 port found");
  });

  it("keeps a typed macOS tty path connected when its cu twin is listed", async () => {
    lister.mockResolvedValue(MACOS);
    await render("/dev/tty.usbserial-110");
    expect(query("field-port-unlisted")).toBeNull();
    expect((query("field-port") as HTMLInputElement).value).toBe("/dev/tty.usbserial-110");
  });

  it("shows no device line for an unplugged selection", async () => {
    lister.mockResolvedValue(MACOS);
    await render("/dev/cu.usbserial-999");
    expect(query("field-port-unlisted")?.textContent).toContain("/dev/cu.usbserial-999");
    expect(query("field-port-note")).toBeNull();
  });

  it("uses a new agent's details and an old agent's bare paths", async () => {
    agentLister.mockResolvedValueOnce({
      supported: true,
      ports: ["/dev/ttyUSB0", "/dev/ttyS0"],
      details: [{ path: "/dev/ttyUSB0", description: "CP2102" }],
    });
    await render("", { agentId: "agent-1", availablePorts: [] });
    expect(optionLabels()).toEqual([["/dev/ttyUSB0", "CP2102"]]);
    expect(lister).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(container);
    agentLister.mockResolvedValueOnce({ supported: true, ports: ["/dev/ttyUSB0"] });
    await render("", { agentId: "agent-2", availablePorts: [] });
    expect(optionLabels()).toEqual([["/dev/ttyUSB0", null]]);
    expect(query("field-port-status")?.textContent).toBe("1 port found");
  });
});
