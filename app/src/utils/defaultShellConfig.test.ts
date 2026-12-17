import { describe, expect, it } from "vitest";
import {
  CUSTOM_SHELL,
  customDefaultShellPath,
  localShellProgram,
  newTerminalShell,
} from "./defaultShellConfig";

describe("newTerminalShell (#7896)", () => {
  it("opens the platform default while Default shell is unset", () => {
    expect(newTerminalShell({}, "zsh")).toEqual({ shell: "zsh" });
  });

  it("opens the detected shell Settings names", () => {
    expect(newTerminalShell({ defaultShell: "fish" }, "zsh")).toEqual({ shell: "fish" });
  });

  it("opens Other shell… with its path, like a saved connection's customShellPath", () => {
    expect(
      newTerminalShell(
        { defaultShell: CUSTOM_SHELL, defaultCustomShellPath: " /opt/local/bin/tcsh " },
        "zsh"
      )
    ).toEqual({ shell: "custom", customShellPath: "/opt/local/bin/tcsh" });
  });

  it("falls back to the platform default while Other shell… has no path", () => {
    expect(newTerminalShell({ defaultShell: CUSTOM_SHELL }, "zsh")).toEqual({ shell: "zsh" });
    expect(
      newTerminalShell({ defaultShell: CUSTOM_SHELL, defaultCustomShellPath: "  " }, "zsh")
    ).toEqual({ shell: "zsh" });
  });

  it("ignores a leftover path while a detected shell is chosen", () => {
    expect(
      newTerminalShell({ defaultShell: "bash", defaultCustomShellPath: "/opt/tcsh" }, "zsh")
    ).toEqual({ shell: "bash" });
  });

  it("keeps a Windows path as typed", () => {
    expect(
      newTerminalShell(
        { defaultShell: CUSTOM_SHELL, defaultCustomShellPath: "C:\\tools\\elvish.exe" },
        "pwsh"
      )
    ).toEqual({ shell: "custom", customShellPath: "C:\\tools\\elvish.exe" });
  });
});

describe("localShellProgram", () => {
  it("names the custom path for a custom shell, the kind otherwise", () => {
    expect(localShellProgram({ shell: "custom", customShellPath: "/opt/tcsh" })).toBe("/opt/tcsh");
    expect(localShellProgram({ shell: "zsh" })).toBe("zsh");
  });
});

describe("customDefaultShellPath", () => {
  it("trims, and treats blank as unset", () => {
    expect(customDefaultShellPath({ defaultCustomShellPath: " /a/b " })).toBe("/a/b");
    expect(customDefaultShellPath({ defaultCustomShellPath: " " })).toBeUndefined();
    expect(customDefaultShellPath({})).toBeUndefined();
  });
});
