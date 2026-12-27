import { describe, it, expect } from "vitest";
import {
  effectiveDefaultShell,
  getShellLabel,
  isShellKind,
  labelShellOptions,
  localShellDisplayName,
  SHELL_LABELS,
  shellDisplayName,
  shellFieldText,
  shellValueFromText,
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

describe("shellDisplayName: one name per shell on every surface (#8045)", () => {
  it.each([
    ["zsh", "Zsh"],
    ["bash", "Bash"],
    ["fish", "Fish"],
    ["pwsh", "PowerShell 7"],
    ["powershell", "PowerShell"],
    ["cmd", "Command Prompt"],
    ["gitbash", "Git Bash"],
    ["nushell", "Nushell"],
    ["wsl:Ubuntu-22.04", "WSL: Ubuntu-22.04"],
  ])("names the shell kind %s as %s", (kind, name) => {
    expect(shellDisplayName(kind)).toBe(name);
  });

  it.each([
    ["/bin/zsh", "Zsh"],
    ["/bin/bash", "Bash"],
    ["/opt/homebrew/bin/fish", "Fish"],
    ["/usr/local/bin/nu", "Nushell"],
    ["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "PowerShell 7"],
    ["C:\\Windows\\System32\\cmd.exe", "Command Prompt"],
    ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\PowerShell.exe", "PowerShell"],
    ["/usr/bin/xonsh", "xonsh"],
    ["/bin/sh", "sh"],
  ])("names the shell path %s as %s", (path, name) => {
    expect(shellDisplayName(path)).toBe(name);
  });

  it("names a missing shell 'Local shell'", () => {
    expect(shellDisplayName(undefined)).toBe("Local shell");
    expect(shellDisplayName(null)).toBe("Local shell");
    expect(shellDisplayName("  ")).toBe("Local shell");
    expect(shellDisplayName("/")).toBe("Local shell");
  });
});

describe("localShellDisplayName (#8045)", () => {
  it("names a connection config's shell", () => {
    expect(localShellDisplayName({ shell: "zsh" })).toBe("Zsh");
    expect(localShellDisplayName({ shellType: "bash" })).toBe("Bash");
    expect(localShellDisplayName({ shell: "wsl:Debian" })).toBe("WSL: Debian");
  });

  it("names a custom shell after its program", () => {
    expect(
      localShellDisplayName({ shell: "custom", customShellPath: "/opt/homebrew/bin/fish" })
    ).toBe("Fish");
    expect(localShellDisplayName({ shell: "custom" })).toBe("Custom");
  });

  it("names a config without a shell 'Local shell'", () => {
    expect(localShellDisplayName({})).toBe("Local shell");
    expect(localShellDisplayName(undefined)).toBe("Local shell");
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

describe("isShellKind (#9582)", () => {
  it("tells a shell kind from a program path", () => {
    expect(isShellKind("gitbash")).toBe(true);
    expect(isShellKind("sh")).toBe(true);
    expect(isShellKind("wsl:Ubuntu")).toBe(true);
    expect(isShellKind("/opt/bin/xonsh")).toBe(false);
    expect(isShellKind("xonsh")).toBe(false);
    expect(isShellKind("custom")).toBe(false);
  });

  it("shows a shell kind by its name in a picker's field, a path as typed (#9654)", () => {
    expect(shellFieldText("gitbash")).toBe("Git Bash");
    expect(shellFieldText("pwsh")).toBe("PowerShell 7");
    expect(shellFieldText("wsl:Ubuntu")).toBe("WSL: Ubuntu");
    expect(shellFieldText("/bin/zsh")).toBe("/bin/zsh");
    expect(shellFieldText("Git Bas")).toBe("Git Bas");
    expect(shellFieldText("")).toBe("");
  });

  it("stores the kind for a shell's name typed into a picker (#9654)", () => {
    expect(shellValueFromText("Git Bash")).toBe("gitbash");
    expect(shellValueFromText("git bash")).toBe("gitbash");
    expect(shellValueFromText("PowerShell 7")).toBe("pwsh");
    expect(shellValueFromText("PowerShell")).toBe("powershell");
    expect(shellValueFromText("Command Prompt")).toBe("cmd");
    expect(shellValueFromText("WSL: Ubuntu")).toBe("wsl:Ubuntu");
    expect(shellValueFromText("zsh")).toBe("zsh");
    expect(shellValueFromText("/opt/bin/xonsh")).toBe("/opt/bin/xonsh");
    expect(shellValueFromText("Custom")).toBe("Custom");
    for (const kind of ["zsh", "bash", "sh", "cmd", "powershell", "pwsh", "gitbash", "fish"]) {
      expect(shellValueFromText(shellFieldText(kind))).toBe(kind);
    }
  });
});
