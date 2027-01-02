/**
 * The one list of local shell choices (#8845): detected shells, then the WSL
 * distributions, then a custom default, named and marked the same everywhere.
 */
import { describe, expect, it } from "vitest";
import type { WslDistributionListing } from "@/types/generated/WslDistributionListing";
import {
  buildLocalShellChoices,
  localShellValues,
  newTerminalChoiceLabel,
  shellChoiceLabel,
  shellsFailedReason,
  wslUnreadableMenuReason,
} from "./localShellChoices";

const UBUNTU: WslDistributionListing = { state: "listed", distros: ["Ubuntu", "Debian"] };

describe("localShellValues", () => {
  it("lists the detected shells, then the WSL distributions", () => {
    expect(localShellValues(["pwsh", "cmd"], UBUNTU)).toEqual([
      "pwsh",
      "cmd",
      "wsl:Ubuntu",
      "wsl:Debian",
    ]);
  });

  it("never lists a distribution twice", () => {
    expect(localShellValues(["cmd", "wsl:Ubuntu"], UBUNTU)).toEqual([
      "cmd",
      "wsl:Ubuntu",
      "wsl:Debian",
    ]);
  });

  it("adds nothing when none is installed, the list is unreadable or not read yet", () => {
    expect(localShellValues(["zsh"], { state: "noneInstalled" })).toEqual(["zsh"]);
    expect(localShellValues(["zsh"], { state: "unreadable", reason: "x" })).toEqual(["zsh"]);
    expect(localShellValues(["zsh"], null)).toEqual(["zsh"]);
  });
});

describe("buildLocalShellChoices", () => {
  it("names each shell and marks the platform default", () => {
    const { choices, wslUnreadable } = buildLocalShellChoices({
      shells: ["powershell", "pwsh"],
      wsl: UBUNTU,
      settings: {},
      platformDefault: "powershell",
    });
    expect(choices.map(shellChoiceLabel)).toEqual([
      "PowerShell (default)",
      "PowerShell 7",
      "WSL: Ubuntu",
      "WSL: Debian",
    ]);
    expect(choices.map((c) => c.wsl)).toEqual([false, false, true, true]);
    expect(wslUnreadable).toBeNull();
  });

  it("marks a WSL distribution chosen as Default shell", () => {
    const { choices } = buildLocalShellChoices({
      shells: ["cmd"],
      wsl: UBUNTU,
      settings: { defaultShell: "wsl:Debian" },
      platformDefault: "cmd",
    });
    expect(choices.filter((c) => c.isDefault).map((c) => c.key)).toEqual(["wsl:Debian"]);
  });

  it("offers a custom default shell last, under its program's name", () => {
    const { choices } = buildLocalShellChoices({
      shells: ["zsh"],
      wsl: { state: "noneInstalled" },
      settings: { defaultShell: "custom", defaultCustomShellPath: "/opt/bin/xonsh" },
      platformDefault: "zsh",
    });
    expect(choices.map(shellChoiceLabel)).toEqual(["Zsh", "xonsh (default)"]);
    expect(choices[1].shell).toEqual({ shell: "custom", customShellPath: "/opt/bin/xonsh" });
  });

  it("passes on why the WSL distributions could not be read", () => {
    const { wslUnreadable } = buildLocalShellChoices({
      shells: ["cmd"],
      wsl: { state: "unreadable", reason: "wsl.exe did not answer within 5 seconds" },
      settings: {},
      platformDefault: "cmd",
    });
    expect(wslUnreadable).toBe("wsl.exe did not answer within 5 seconds");
  });

  it("passes on why the shell detection failed (#10269)", () => {
    const base = { shells: [], wsl: null, settings: {}, platformDefault: "zsh" };
    expect(
      buildLocalShellChoices({ ...base, detection: "failed", detectionError: "backend gone" })
        .detectionError
    ).toBe("backend gone");
    expect(buildLocalShellChoices(base).detectionError).toBeNull();
  });
});

describe("shellsFailedReason (#10269)", () => {
  it("says what went wrong and how to retry", () => {
    expect(shellsFailedReason("backend gone")).toBe("backend gone. Open the menu again to retry.");
  });

  it("does not double the full stop of an error that ends in one", () => {
    expect(shellsFailedReason("The backend is gone.  ")).toBe(
      "The backend is gone. Open the menu again to retry."
    );
  });

  it("still says how to retry when the error is unknown", () => {
    expect(shellsFailedReason(null)).toBe("Open the menu again to retry.");
    expect(shellsFailedReason("  ")).toBe("Open the menu again to retry.");
  });
});

describe("wslUnreadableMenuReason (#10269)", () => {
  it("words the reason as the connection editor does, with the retry for a menu", () => {
    expect(wslUnreadableMenuReason("WSL isn't enabled.")).toBe(
      "termiHub couldn't list your WSL distributions: WSL isn't enabled. " +
        "Check that WSL works (run wsl --status), then open the menu again."
    );
  });
});

describe("newTerminalChoiceLabel", () => {
  it("names the palette entry after the shell", () => {
    const { choices } = buildLocalShellChoices({
      shells: ["zsh", "fish"],
      wsl: null,
      settings: {},
      platformDefault: "zsh",
    });
    expect(choices.map(newTerminalChoiceLabel)).toEqual([
      "New terminal: Zsh (default)",
      "New terminal: Fish",
    ]);
  });
});
