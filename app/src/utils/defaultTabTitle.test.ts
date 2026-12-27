import { describe, it, expect } from "vitest";
import {
  agentSerialTabTitle,
  agentShellTabTitle,
  numberedTabTitle,
  serialPortShortName,
} from "./defaultTabTitle";

describe("agentShellTabTitle (#5829)", () => {
  it("names the agent and the shell, never 'Shell:' or 'local'", () => {
    expect(agentShellTabTitle("pi", "/bin/bash")).toBe("pi · Bash");
    expect(agentShellTabTitle("pi", "C:\\Windows\\System32\\cmd.exe")).toBe("pi · Command Prompt");
  });

  it("keeps just the agent when the shell is unknown", () => {
    expect(agentShellTabTitle("build box", undefined)).toBe("build box");
    expect(agentShellTabTitle("build box", "  ")).toBe("build box");
  });

  it("keeps just the shell when the agent has no name", () => {
    expect(agentShellTabTitle("  ", "zsh")).toBe("Zsh");
    expect(agentShellTabTitle("  ", undefined)).toBe("Shell");
  });
});

describe("numberedTabTitle (#5829)", () => {
  it("keeps a free name as it is", () => {
    expect(numberedTabTitle("zsh", ["bash", "web"])).toBe("zsh");
  });

  it("numbers a taken name from 2", () => {
    expect(numberedTabTitle("zsh", ["zsh"])).toBe("zsh 2");
    expect(numberedTabTitle("zsh", ["zsh", "zsh 2"])).toBe("zsh 3");
  });

  it("reuses the smallest free number after a close", () => {
    expect(numberedTabTitle("zsh", ["zsh", "zsh 3"])).toBe("zsh 2");
    expect(numberedTabTitle("zsh", ["zsh 2"])).toBe("zsh");
  });

  it("numbers agent tabs the same way", () => {
    expect(numberedTabTitle("pi · bash", ["pi · bash"])).toBe("pi · bash 2");
  });
});

describe("agentSerialTabTitle (#9469)", () => {
  it("names the agent and the port's short name", () => {
    expect(agentSerialTabTitle("pi", "/dev/ttyUSB0")).toBe("pi · ttyUSB0");
    expect(agentSerialTabTitle("bench", "COM3")).toBe("bench · COM3");
    expect(agentSerialTabTitle("bench", "\\\\.\\COM10")).toBe("bench · COM10");
  });

  it("tells two agents' tabs on the same port apart", () => {
    expect(agentSerialTabTitle("pi", "/dev/ttyACM0")).not.toBe(
      agentSerialTabTitle("bench", "/dev/ttyACM0")
    );
  });

  it("keeps whichever half has a name", () => {
    expect(agentSerialTabTitle("  ", "/dev/ttyS0")).toBe("ttyS0");
    expect(agentSerialTabTitle("pi", "  ")).toBe("pi");
    expect(agentSerialTabTitle("", "")).toBe("Serial");
  });
});

describe("serialPortShortName (#9469)", () => {
  it("keeps the last part of the device path", () => {
    expect(serialPortShortName("/dev/serial/by-id/usb-FTDI-if00")).toBe("usb-FTDI-if00");
    expect(serialPortShortName("COM4")).toBe("COM4");
  });
});
