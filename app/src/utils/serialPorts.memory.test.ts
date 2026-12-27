/**
 * The last-seen USB identity of a serial port is kept in settings (#6969), so
 * the "Same device" ranking of the "port not found" picks survives a restart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/store/appStore";
import { cancelDebouncedWrites, flushDebouncedWrites } from "@/utils/debouncedWrites";
import { currentSettingsView } from "@/store/settingsBridge";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import type { AppSettings } from "@/types/connection";
import {
  forgetSerialDevices,
  forgetSerialDevicesOfHost,
  lastSeenSerialDevice,
  MAX_REMEMBERED_SERIAL_DEVICES,
  nextSerialDeviceMemory,
  rankSerialPortsFor,
  rememberSerialDevices,
  sanitizeSerialDeviceMemory,
  saveSerialDeviceMemory,
  SERIAL_DEVICE_SAVE_DELAY_MS,
  type RememberedSerialDevice,
} from "./serialPorts";

setupSettingsRegion();

const FTDI = { vendorId: "0403", productId: "6001", serialNumber: "A50285BI" };
const CP2102 = { vendorId: "10c4", productId: "ea60" };

let saves: AppSettings[];

beforeEach(() => {
  vi.useFakeTimers();
  saves = [];
  // The save goes through the store; here it lands straight in the region, as
  // the backend fold would.
  useAppStore.setState({
    updateSettings: vi.fn(async (settings: AppSettings) => {
      saves.push(settings);
      seedSettings(settings);
    }),
  });
});

afterEach(() => {
  forgetSerialDevices();
  vi.useRealTimers();
});

/** What a restart leaves: the stored list, nothing from the old session. */
function restart(): void {
  forgetSerialDevices();
}

describe("serial device memory (#6969)", () => {
  it("saves a new identity once, debounced, without descriptions", () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", description: "FT232R USB UART", ...FTDI }]);
    rememberSerialDevices([{ path: "/dev/ttyUSB1", ...CP2102 }]);
    expect(saves).toHaveLength(0);

    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(saves).toHaveLength(1);
    expect(currentSettingsView().serialDeviceMemory).toEqual([
      { path: "/dev/ttyUSB1", ...CP2102 },
      { path: "/dev/ttyUSB0", ...FTDI },
    ]);
  });

  it("does not save again when a listing shows nothing new", () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }]);
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    rememberSerialDevices([{ path: "/dev/ttyUSB0", description: "other text", ...FTDI }]);
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(saves).toHaveLength(1);
  });

  it("saves a changed identity on a known port", () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }]);
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...CP2102 }]);
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(saves).toHaveLength(2);
    expect(currentSettingsView().serialDeviceMemory).toEqual([{ path: "/dev/ttyUSB0", ...CP2102 }]);
  });

  it("still knows the device after a restart and ranks it as the same device", () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }], "agent-1");
    rememberSerialDevices([{ path: "/dev/cu.usbserial-110", ...CP2102 }]);
    saveSerialDeviceMemory();
    restart();

    expect(lastSeenSerialDevice("/dev/ttyUSB0", "agent-1")).toEqual({
      path: "/dev/ttyUSB0",
      ...FTDI,
    });
    expect(lastSeenSerialDevice("/dev/ttyUSB0")).toBeUndefined();
    expect(lastSeenSerialDevice("/dev/tty.usbserial-110")?.vendorId).toBe("10c4");

    // The adapter came back as ttyUSB3 on the agent's host.
    const ranked = rankSerialPortsFor(
      [{ path: "/dev/ttyS0" }, { path: "/dev/ttyUSB3", ...FTDI }],
      lastSeenSerialDevice("/dev/ttyUSB0", "agent-1")
    );
    expect(ranked[0]).toEqual({ port: { path: "/dev/ttyUSB3", ...FTDI }, sameDevice: true });
  });

  it("reloads a stored list written before this session", () => {
    seedSettings({
      serialDeviceMemory: [{ host: "agent-2", path: "COM5", ...CP2102 }],
    });
    expect(lastSeenSerialDevice("COM5", "agent-2")?.productId).toBe("ea60");
  });

  it("keeps stored identities a listing made before the settings loaded did not see", () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }]);
    seedSettings({ serialDeviceMemory: [{ path: "COM5", ...CP2102 }] });
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(currentSettingsView().serialDeviceMemory).toEqual([
      { path: "/dev/ttyUSB0", ...FTDI },
      { path: "COM5", ...CP2102 },
    ]);
  });

  it("drops the least recently seen past the cap", () => {
    const ports = Array.from({ length: MAX_REMEMBERED_SERIAL_DEVICES + 3 }, (_, i) => ({
      path: `/dev/ttyUSB${i}`,
      ...CP2102,
    }));
    for (const port of ports) rememberSerialDevices([port]);
    saveSerialDeviceMemory();
    restart();

    const stored = currentSettingsView().serialDeviceMemory ?? [];
    expect(stored).toHaveLength(MAX_REMEMBERED_SERIAL_DEVICES);
    expect(stored[0].path).toBe(`/dev/ttyUSB${MAX_REMEMBERED_SERIAL_DEVICES + 2}`);
    expect(lastSeenSerialDevice("/dev/ttyUSB0")).toBeUndefined();
    expect(lastSeenSerialDevice("/dev/ttyUSB2")).toBeUndefined();
    expect(lastSeenSerialDevice("/dev/ttyUSB3")).toBeDefined();
  });

  it("forgets a deleted agent's ports and keeps the rest", () => {
    seedSettings({
      serialDeviceMemory: [
        { host: "agent-1", path: "/dev/ttyUSB0", ...FTDI },
        { path: "COM5", ...CP2102 },
      ],
    });
    rememberSerialDevices([{ path: "/dev/ttyUSB1", ...CP2102 }], "agent-1");

    forgetSerialDevicesOfHost("agent-1");
    expect(currentSettingsView().serialDeviceMemory).toEqual([{ path: "COM5", ...CP2102 }]);
    expect(lastSeenSerialDevice("/dev/ttyUSB1", "agent-1")).toBeUndefined();
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(saves).toHaveLength(1);
  });

  it("writes a waiting save on quit and drops it when a test ends", async () => {
    rememberSerialDevices([{ path: "/dev/ttyUSB0", ...FTDI }]);
    await flushDebouncedWrites();
    expect(saves).toHaveLength(1);

    rememberSerialDevices([{ path: "/dev/ttyUSB1", ...CP2102 }]);
    cancelDebouncedWrites();
    vi.advanceTimersByTime(SERIAL_DEVICE_SAVE_DELAY_MS);
    expect(saves).toHaveLength(1);
  });
});

describe("serial device memory list helpers (#6969)", () => {
  it("moves a listed port to the front with its current identity", () => {
    const current: RememberedSerialDevice[] = [
      { path: "a", ...CP2102 },
      { path: "b", ...CP2102 },
    ];
    expect(nextSerialDeviceMemory(current, [{ path: "b", ...FTDI }, { path: "x" }])).toEqual([
      { path: "b", ...FTDI },
      { path: "a", ...CP2102 },
    ]);
  });

  it("reads a stored list defensively", () => {
    expect(sanitizeSerialDeviceMemory(undefined)).toEqual([]);
    expect(sanitizeSerialDeviceMemory("x")).toEqual([]);
    expect(
      sanitizeSerialDeviceMemory([
        null,
        { path: "a" },
        { path: "b", vendorId: "1", productId: "2", description: "kept out", serialNumber: "" },
        { path: "b", vendorId: "3", productId: "4" },
        { host: "h", path: "b", vendorId: "5", productId: "6" },
      ])
    ).toEqual([
      { path: "b", vendorId: "1", productId: "2" },
      { host: "h", path: "b", vendorId: "5", productId: "6" },
    ]);
    const long = Array.from({ length: 100 }, (_, i) => ({ path: `p${i}`, ...CP2102 }));
    expect(sanitizeSerialDeviceMemory(long)).toHaveLength(MAX_REMEMBERED_SERIAL_DEVICES);
  });
});
