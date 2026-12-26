/**
 * Where a new terminal starts (#8847): Settings ▸ General ▸ New terminal
 * starts in, the current terminal's known folder, and the workspace's
 * directory.
 */
import { describe, expect, it } from "vitest";
import {
  newTerminalStartingDirectory,
  newTerminalTarget,
  resolveNewTerminalStartFolder,
  type NewTerminalSourceTab,
} from "./defaultShellConfig";

const localTab: NewTerminalSourceTab = {
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: { shell: "zsh" } },
};
const wslTab = (distribution: string): NewTerminalSourceTab => ({
  connectionType: "wsl",
  contentType: "terminal",
  config: { type: "wsl", config: { distribution } },
});
const local = newTerminalTarget({ shell: "zsh" });
const ubuntu = newTerminalTarget({ shell: "wsl:Ubuntu" });

describe("resolveNewTerminalStartFolder (#8847)", () => {
  it("defaults to the folder of the current terminal", () => {
    expect(resolveNewTerminalStartFolder({})).toBe("current");
  });

  it("keeps a home folder choice", () => {
    expect(resolveNewTerminalStartFolder({ newTerminalStartFolder: "home" })).toBe("home");
  });
});

describe("newTerminalStartingDirectory (#8847)", () => {
  const base = { target: local, startFolder: "current" as const, activeTab: localTab };

  it("starts a local shell in the local tab's known folder", () => {
    expect(newTerminalStartingDirectory({ ...base, cwd: "/work/project" })).toBe("/work/project");
  });

  it("falls back while the folder is unknown", () => {
    expect(newTerminalStartingDirectory({ ...base, cwd: undefined })).toBeUndefined();
  });

  it("falls back with no active tab", () => {
    expect(
      newTerminalStartingDirectory({ ...base, activeTab: null, cwd: "/work" })
    ).toBeUndefined();
  });

  it("starts in home when the setting says so", () => {
    expect(
      newTerminalStartingDirectory({ ...base, startFolder: "home", cwd: "/work/project" })
    ).toBeUndefined();
  });

  it("lets the workspace's directory win for a local shell", () => {
    expect(
      newTerminalStartingDirectory({ ...base, cwd: "/work/project", workspaceDirectory: "/srv" })
    ).toBeUndefined();
  });

  it("ignores the folder of a tab that is not a local or WSL terminal", () => {
    const ssh: NewTerminalSourceTab = {
      connectionType: "ssh",
      contentType: "terminal",
      config: { type: "ssh", config: { host: "h" } },
    };
    expect(newTerminalStartingDirectory({ ...base, activeTab: ssh, cwd: "/home/u" })).toBe(
      undefined
    );
    const editor = { ...localTab, contentType: "editor" };
    expect(newTerminalStartingDirectory({ ...base, activeTab: editor, cwd: "/w" })).toBe(undefined);
  });

  it("hands a WSL tab's Linux path to the same distribution", () => {
    expect(
      newTerminalStartingDirectory({
        target: ubuntu,
        startFolder: "current",
        activeTab: wslTab("Ubuntu"),
        cwd: "/home/u/src",
      })
    ).toBe("/home/u/src");
  });

  it("never hands a WSL path to a native shell, nor a native path to WSL", () => {
    expect(
      newTerminalStartingDirectory({ ...base, activeTab: wslTab("Ubuntu"), cwd: "/home/u" })
    ).toBeUndefined();
    expect(
      newTerminalStartingDirectory({
        target: ubuntu,
        startFolder: "current",
        activeTab: localTab,
        cwd: "C:\\Users\\u",
      })
    ).toBeUndefined();
  });

  it("does not hand a path to another WSL distribution", () => {
    expect(
      newTerminalStartingDirectory({
        target: ubuntu,
        startFolder: "current",
        activeTab: wslTab("Debian"),
        cwd: "/home/u",
      })
    ).toBeUndefined();
  });
});
