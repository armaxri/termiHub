import { describe, it, expect } from "vitest";
import { sshAgentSetupTab, sshAgentStartCommand } from "./sshAgentSetup";

describe("sshAgentStartCommand", () => {
  it("returns the elevated PowerShell service command on Windows", () => {
    const cmd = sshAgentStartCommand("windows");
    expect(cmd).toContain("Set-Service ssh-agent");
    expect(cmd).toContain("Start-Service ssh-agent");
  });

  // #2088: the Windows service command is meaningless on macOS/Linux — those
  // platforms start an agent for the shell and add keys instead.
  it("returns the ssh-agent/ssh-add command on macOS", () => {
    expect(sshAgentStartCommand("macos")).toBe('eval "$(ssh-agent -s)" && ssh-add');
  });

  it("returns the ssh-agent/ssh-add command on Linux", () => {
    expect(sshAgentStartCommand("linux")).toBe('eval "$(ssh-agent -s)" && ssh-add');
  });

  it("never returns the Windows service command on non-Windows platforms", () => {
    expect(sshAgentStartCommand("macos")).not.toContain("Set-Service");
    expect(sshAgentStartCommand("linux")).not.toContain("Set-Service");
  });
});

// #6966: the "Set up SSH agent" tab, shared by the editor and the
// agent-forwarding notice.
describe("sshAgentSetupTab", () => {
  it("is null when no local shell is available", () => {
    expect(sshAgentSetupTab([], "macos")).toBeNull();
  });

  it("starts an agent in the first shell and adds keys on macOS / Linux", () => {
    for (const platform of ["macos", "linux"] as const) {
      const tab = sshAgentSetupTab(["zsh", "bash"], platform)!;
      expect(tab.title).toBe("Set up SSH agent");
      expect(tab.config).toEqual({
        type: "local",
        config: { shell: "zsh", initialCommand: 'eval "$(ssh-agent -s)" && ssh-add' },
      });
    }
  });

  it("enables and starts the ssh-agent service in PowerShell on Windows", () => {
    const tab = sshAgentSetupTab(["cmd"], "windows")!;
    const config = tab.config.config as { shell: string; initialCommand: string };
    expect(config.shell).toBe("powershell");
    expect(config.initialCommand).toContain("Start-Service ssh-agent");
    expect(config.initialCommand).toContain("ssh-add");
  });
});
