/**
 * Which other tab already has a serial port open (#7109): port-name matching
 * and the holder search used before a serial tab connects.
 */
import { describe, it, expect } from "vitest";
import type { TerminalTab } from "@/types/terminal";
import {
  findSerialPortHolder,
  normalizeSerialPort,
  sameSerialPort,
  serialPortOfTab,
} from "./serialPortHolder";

function serialTab(id: string, port: string, extra: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    sessionId: `session-${id}`,
    title: `Tab ${id}`,
    connectionType: "serial",
    contentType: "terminal",
    config: { type: "serial", config: { port, baudRate: 115200 } },
    panelId: `panel-${id}`,
    isActive: false,
    ...extra,
  } as TerminalTab;
}

function agentSerialTab(id: string, agentId: string, port: string): TerminalTab {
  return serialTab(id, port, {
    connectionType: "remote-session",
    config: { type: "remote-session", config: { agentId, sessionType: "serial", port } },
  } as Partial<TerminalTab>);
}

describe("normalizeSerialPort", () => {
  it("treats the macOS call-out and dial-in nodes as one port", () => {
    expect(normalizeSerialPort("/dev/cu.usbserial-10")).toBe(
      normalizeSerialPort("/dev/tty.usbserial-10")
    );
  });

  it("keeps Linux device paths as they are", () => {
    expect(normalizeSerialPort("/dev/ttyUSB0")).toBe("/dev/ttyUSB0");
    expect(normalizeSerialPort("/dev/ttyUSB0")).not.toBe(normalizeSerialPort("/dev/ttyUSB1"));
  });

  it("ignores case and the device-namespace prefix of Windows COM names", () => {
    expect(normalizeSerialPort("com3")).toBe("COM3");
    expect(normalizeSerialPort("\\\\.\\COM12")).toBe("COM12");
  });
});

describe("sameSerialPort", () => {
  it("matches the same port on the same machine only", () => {
    expect(sameSerialPort({ port: "COM3" }, { port: "com3" })).toBe(true);
    expect(sameSerialPort({ port: "COM3", agentId: "a" }, { port: "COM3" })).toBe(false);
    expect(
      sameSerialPort({ port: "/dev/ttyS0", agentId: "a" }, { port: "/dev/ttyS0", agentId: "b" })
    ).toBe(false);
    expect(
      sameSerialPort({ port: "/dev/ttyS0", agentId: "a" }, { port: "/dev/ttyS0", agentId: "a" })
    ).toBe(true);
  });
});

describe("serialPortOfTab", () => {
  it("reads a direct and an agent-hosted serial tab's port", () => {
    expect(serialPortOfTab(serialTab("1", "/dev/ttyUSB0"))).toEqual({ port: "/dev/ttyUSB0" });
    expect(serialPortOfTab(agentSerialTab("2", "agent-1", "/dev/ttyS1"))).toEqual({
      port: "/dev/ttyS1",
      agentId: "agent-1",
    });
  });

  it("is null for other connection types", () => {
    const ssh = serialTab("3", "", {
      config: { type: "ssh", config: { host: "h" } },
    } as Partial<TerminalTab>);
    expect(serialPortOfTab(ssh)).toBeNull();
  });
});

describe("findSerialPortHolder", () => {
  const always = () => true;

  it("names the other tab that holds the same port", () => {
    const tabs = [serialTab("a", "/dev/cu.usbmodem1"), serialTab("b", "/dev/tty.usbmodem1")];
    expect(findSerialPortHolder(tabs, "b", always)).toEqual({
      tabId: "a",
      title: "Tab a",
      panelId: "panel-a",
    });
  });

  it("ignores tabs whose session does not hold the port", () => {
    const tabs = [serialTab("a", "/dev/ttyUSB0"), serialTab("b", "/dev/ttyUSB0")];
    expect(findSerialPortHolder(tabs, "b", (t) => t.id !== "a")).toBeNull();
  });

  it("ignores other ports, other agents and the tab itself", () => {
    const tabs = [
      serialTab("a", "/dev/ttyUSB1"),
      agentSerialTab("b", "agent-1", "/dev/ttyUSB0"),
      serialTab("c", "/dev/ttyUSB0"),
    ];
    expect(findSerialPortHolder(tabs, "c", always)).toBeNull();
  });

  it("matches agent tabs on the same agent", () => {
    const tabs = [
      agentSerialTab("a", "agent-1", "/dev/ttyUSB0"),
      agentSerialTab("b", "agent-1", "/dev/ttyUSB0"),
    ];
    expect(findSerialPortHolder(tabs, "b", always)?.tabId).toBe("a");
  });

  it("is null for a tab that is not a serial terminal", () => {
    const tabs = [serialTab("a", "/dev/ttyUSB0")];
    expect(findSerialPortHolder(tabs, "missing", always)).toBeNull();
  });
});
