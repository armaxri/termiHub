import { afterEach, describe, it, expect } from "vitest";
import {
  compareSerialPorts,
  forgetSerialDevices,
  isSerialPortListed,
  lastSeenSerialDevice,
  rankSerialPortsFor,
  rememberSerialDevices,
  serialDeviceName,
  serialPortLabel,
  sortSerialPorts,
} from "./serialPorts";

describe("sortSerialPorts (#5066)", () => {
  it("orders Windows COM ports numerically", () => {
    // The order the maintainer saw in the dropdown.
    const raw = ["COM7", "COM27", "COM29", "COM28", "COM30", "COM9", "COM10", "COM11", "COM3"];
    expect(sortSerialPorts(raw)).toEqual([
      "COM3",
      "COM7",
      "COM9",
      "COM10",
      "COM11",
      "COM27",
      "COM28",
      "COM29",
      "COM30",
    ]);
  });

  it("orders Linux device paths numerically", () => {
    expect(
      sortSerialPorts(["/dev/ttyUSB10", "/dev/ttyS0", "/dev/ttyUSB2", "/dev/ttyACM0"])
    ).toEqual(["/dev/ttyACM0", "/dev/ttyS0", "/dev/ttyUSB2", "/dev/ttyUSB10"]);
  });

  it("groups macOS cu.* before tty.* and orders suffix numbers naturally", () => {
    expect(
      sortSerialPorts([
        "/dev/tty.usbserial-110",
        "/dev/cu.usbserial-110",
        "/dev/tty.usbserial-2",
        "/dev/cu.usbserial-2",
      ])
    ).toEqual([
      "/dev/cu.usbserial-2",
      "/dev/cu.usbserial-110",
      "/dev/tty.usbserial-2",
      "/dev/tty.usbserial-110",
    ]);
  });

  it("drops duplicates and does not mutate its input", () => {
    const raw = ["COM10", "COM2", "COM10"];
    expect(sortSerialPorts(raw)).toEqual(["COM2", "COM10"]);
    expect(raw).toEqual(["COM10", "COM2", "COM10"]);
  });

  it("compareSerialPorts is a usable Array.sort comparator", () => {
    expect(compareSerialPorts("COM3", "COM10")).toBeLessThan(0);
    expect(compareSerialPorts("COM10", "COM3")).toBeGreaterThan(0);
    expect(compareSerialPorts("COM3", "COM3")).toBe(0);
  });
});

// ── Ports as devices (#6932) ───────────────────────────────────────────────

describe("serialPortLabel / serialDeviceName", () => {
  it("names a macOS USB adapter before its cu path", () => {
    const port = {
      path: "/dev/cu.usbserial-110",
      description: "CP2102 USB to UART Bridge Controller",
      manufacturer: "Silicon Labs",
      vendorId: "10c4",
      productId: "ea60",
    };
    expect(serialPortLabel(port)).toBe(
      "CP2102 USB to UART Bridge Controller — /dev/cu.usbserial-110"
    );
  });

  it("shows a Windows friendly name that already names the COM port as it is", () => {
    expect(serialPortLabel({ path: "COM5", description: "USB Serial Device (COM5)" })).toBe(
      "USB Serial Device (COM5)"
    );
  });

  it("falls back to the maker, then the USB ids, then the bare path", () => {
    expect(serialDeviceName({ path: "/dev/ttyACM0", manufacturer: "Arduino" })).toBe("Arduino");
    expect(serialPortLabel({ path: "/dev/ttyUSB0", vendorId: "0403", productId: "6001" })).toBe(
      "USB device 0403:6001 — /dev/ttyUSB0"
    );
    expect(serialPortLabel({ path: "/dev/ttyS0" })).toBe("/dev/ttyS0");
    expect(serialDeviceName({ path: "/dev/ttyS0", description: "  " })).toBeUndefined();
  });
});

describe("isSerialPortListed", () => {
  const listed = ["/dev/cu.usbserial-110", "/dev/ttyUSB0", "COM5"];

  it("finds a listed port", () => {
    expect(isSerialPortListed("COM5", listed)).toBe(true);
    expect(isSerialPortListed("/dev/ttyUSB0", listed)).toBe(true);
  });

  it("counts a macOS tty path as present when its cu twin is listed", () => {
    expect(isSerialPortListed("/dev/tty.usbserial-110", listed)).toBe(true);
    expect(isSerialPortListed("/dev/tty.usbserial-9", listed)).toBe(false);
  });

  it("does not treat a Linux tty path as a macOS twin", () => {
    expect(isSerialPortListed("/dev/ttyUSB1", listed)).toBe(false);
  });
});

describe("rankSerialPortsFor", () => {
  const ftdiA = { path: "COM7", vendorId: "0403", productId: "6001", serialNumber: "A1" };
  const ftdiB = { path: "COM3", vendorId: "0403", productId: "6001", serialNumber: "B2" };
  const ch340 = { path: "COM4", vendorId: "1a86", productId: "7523" };
  const bare = { path: "COM1" };

  it("puts the same serial number first, then the same model, then the rest in order", () => {
    const known = { path: "COM5", vendorId: "0403", productId: "6001", serialNumber: "A1" };
    expect(
      rankSerialPortsFor([bare, ftdiB, ch340, ftdiA], known).map((r) => [r.port.path, r.sameDevice])
    ).toEqual([
      ["COM7", true],
      ["COM3", true],
      ["COM1", false],
      ["COM4", false],
    ]);
  });

  it("keeps the listed order when the missing port's device is unknown", () => {
    const ranked = rankSerialPortsFor([bare, ftdiB], undefined);
    expect(ranked.map((r) => r.port.path)).toEqual(["COM1", "COM3"]);
    expect(ranked.every((r) => !r.sameDevice)).toBe(true);
  });
});

describe("remembered devices", () => {
  afterEach(() => forgetSerialDevices());

  it("remembers the USB devices of a listing by path, cu twin included", () => {
    rememberSerialDevices([
      { path: "/dev/cu.usbserial-110", vendorId: "10c4", productId: "ea60" },
      { path: "/dev/ttyS0" },
    ]);
    expect(lastSeenSerialDevice("/dev/cu.usbserial-110")?.vendorId).toBe("10c4");
    expect(lastSeenSerialDevice("/dev/tty.usbserial-110")?.vendorId).toBe("10c4");
    expect(lastSeenSerialDevice("/dev/ttyS0")).toBeUndefined();
  });

  it("keeps an agent host's devices apart from this computer's (#6956)", () => {
    const ftdi = { path: "/dev/ttyUSB0", vendorId: "0403", productId: "6001" };
    rememberSerialDevices([ftdi], "agent-1");
    expect(lastSeenSerialDevice("/dev/ttyUSB0", "agent-1")).toEqual(ftdi);
    expect(lastSeenSerialDevice("/dev/ttyUSB0")).toBeUndefined();
    expect(lastSeenSerialDevice("/dev/ttyUSB0", "agent-2")).toBeUndefined();
  });
});
