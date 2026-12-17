import { describe, it, expect } from "vitest";
import { agentShellTabTitle, numberedTabTitle } from "./defaultTabTitle";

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
