import { describe, it, expect } from "vitest";
import {
  effectiveDefaultShell,
  getShellLabel,
  labelShellOptions,
  SHELL_LABELS,
  shellDisplayName,
} from "./shellLabels";

describe("shellLabels", () => {
  it("labels PowerShell 7 distinctly from Windows PowerShell (#3728)", () => {
    expect(SHELL_LABELS.pwsh).toBe("PowerShell 7");
    expect(SHELL_LABELS.powershell).toBe("PowerShell");
    expect(getShellLabel("pwsh", "bash")).toBe("PowerShell 7");
  });

  it("keeps the existing powershell label for saved connections", () => {
    expect(getShellLabel("powershell", "bash")).toBe("PowerShell");
  });

  it("marks the default, and the platform default in Settings", () => {
    expect(getShellLabel("pwsh", "pwsh")).toBe("PowerShell 7 (default)");
    expect(getShellLabel("pwsh", "pwsh", "platform default")).toBe(
      "PowerShell 7 (platform default)"
    );
    expect(getShellLabel("cmd", "pwsh")).toBe("Command Prompt");
    expect(getShellLabel("cmd", undefined)).toBe("Command Prompt");
  });

  it("labels WSL distros and falls back to the raw name", () => {
    expect(getShellLabel("wsl:Ubuntu", "pwsh")).toBe("WSL: Ubuntu");
    expect(getShellLabel("custom", "bash")).toBe("Custom");
  });

  it("names every shell kind the same way everywhere (#6996)", () => {
    expect(shellDisplayName("gitbash")).toBe("Git Bash");
    expect(shellDisplayName("nushell")).toBe("Nushell");
    expect(shellDisplayName("wsl:Debian")).toBe("WSL: Debian");
    expect(shellDisplayName("xonsh")).toBe("xonsh");
  });
});

describe("effectiveDefaultShell (#6996)", () => {
  it("prefers the configured default when this host has it", () => {
    expect(effectiveDefaultShell("fish", "zsh", ["zsh", "fish"])).toBe("fish");
  });

  it("falls back to the platform default, then the first shell", () => {
    expect(effectiveDefaultShell("fish", "zsh", ["bash", "zsh"])).toBe("zsh");
    expect(effectiveDefaultShell(undefined, "pwsh", ["bash", "zsh"])).toBe("bash");
    expect(effectiveDefaultShell(undefined, undefined, [])).toBeUndefined();
  });
});

describe("labelShellOptions (#6996)", () => {
  it("relabels shell kinds, marks the default and keeps values and paths", () => {
    const options = [
      { value: "pwsh", label: "pwsh (default)", description: "C:\\pwsh.exe" },
      { value: "gitbash", label: "gitbash" },
      { value: "custom", label: "Custom..." },
    ];
    expect(labelShellOptions(options, "gitbash")).toEqual([
      { value: "pwsh", label: "PowerShell 7", description: "C:\\pwsh.exe" },
      { value: "gitbash", label: "Git Bash (default)" },
      { value: "custom", label: "Custom..." },
    ]);
  });
});
