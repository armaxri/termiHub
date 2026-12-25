/**
 * A shell ended on purpose closes its tab (#6751), also a WSL shell and one
 * that ends with its last command's failing status (#6992); every other end
 * keeps it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  closeTabAfterShellExit,
  endedAtPromptWithLastStatus,
  isCleanShellExit,
  resolveShellExitTabAction,
  shouldCloseTabOnExit,
  type ShellExitFacts,
} from "./closeTabOnExit";

const toastInfo = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return {
    ...actual,
    toast: { ...actual.toast, info: (m: string, o?: unknown) => toastInfo(m, o) },
  };
});

setupSettingsRegion();

const CLEAN: ShellExitFacts = {
  connectionType: "local",
  persistent: false,
  exitCode: 0,
  reason: "clean",
  endCause: null,
};

describe("isCleanShellExit", () => {
  it("is a local, WSL or Docker shell that exited 0 on its own", () => {
    expect(isCleanShellExit(CLEAN)).toBe(true);
    expect(isCleanShellExit({ ...CLEAN, connectionType: "wsl" })).toBe(true);
    expect(isCleanShellExit({ ...CLEAN, connectionType: "docker" })).toBe(true);
    expect(isCleanShellExit({ ...CLEAN, endCause: undefined })).toBe(true);
  });

  it.each<[string, Partial<ShellExitFacts>]>([
    ["a non-zero exit", { exitCode: 1, reason: "dropped" }],
    ["an unknown status", { exitCode: null, reason: "dropped" }],
    ["a user kill", { reason: "killed" }],
    ["a link end cause", { endCause: "io_error" }],
    ["a shell whose status the server could not tell", { endCause: "shell_exited" }],
    ["an SSH logout", { connectionType: "ssh", endCause: "remote_closed" }],
    ["an SSH session", { connectionType: "ssh" }],
    ["a serial session", { connectionType: "serial" }],
    ["an agent session", { connectionType: "remote-session" }],
    ["a background session", { persistent: true }],
  ])("is not %s", (_name, facts) => {
    expect(isCleanShellExit({ ...CLEAN, ...facts })).toBe(false);
  });
});

describe("an exit inside the start window (#8846)", () => {
  it("never closes, whatever the code", () => {
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: 0 })).toBe(false);
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: 300 })).toBe(false);
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: 2_000 })).toBe(false);
    const atPrompt = { lastStatus: 1, pending: null };
    expect(
      isCleanShellExit({
        ...CLEAN,
        exitCode: 1,
        reason: "dropped",
        shellEnd: atPrompt,
        uptimeMs: 50,
      })
    ).toBe(false);
  });

  it("closes after the window, and when the uptime is unknown", () => {
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: 2_001 })).toBe(true);
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: 5_000 })).toBe(true);
    expect(isCleanShellExit({ ...CLEAN, uptimeMs: undefined })).toBe(true);
  });
});

describe("an exit with the last command's status (#6992)", () => {
  const atPrompt = (lastStatus: number) => ({ lastStatus, pending: null });
  const typed = (lastStatus: number, line: string | null) => ({
    lastStatus,
    pending: { line },
  });

  it.each<[string, number, ShellExitFacts["shellEnd"]]>([
    ["Ctrl+D after Ctrl+C on a command (130)", 130, atPrompt(130)],
    ["Ctrl+D after a grep with no match (1)", 1, atPrompt(1)],
    ["`exit` after Ctrl+C on a command (130)", 130, typed(130, "exit")],
    ["`exit` after a grep with no match (1)", 1, typed(1, "exit")],
    ["`logout` after a failed command", 1, typed(1, "logout")],
    ["`exit;` after a failed command", 2, typed(2, "exit;")],
  ])("closes on %s", (_name, exitCode, shellEnd) => {
    const facts = { ...CLEAN, exitCode, reason: "dropped" as const, shellEnd };
    expect(isCleanShellExit(facts)).toBe(true);
    expect(isCleanShellExit({ ...facts, connectionType: "wsl" })).toBe(true);
  });

  it.each<[string, number | null, ShellExitFacts["shellEnd"]]>([
    ["`exit 3` typed on purpose", 3, typed(0, "exit 3")],
    ["`exit 3` typed after a command that also failed with 3", 3, typed(3, "exit 3")],
    ["a code that is not the last command's status", 139, atPrompt(0)],
    ["a command that took the shell down", 1, typed(1, "exec false")],
    ["a crash while a full-screen program ran", 1, typed(1, "vim notes")],
    ["a running line the shell did not mark (fish, bash 3)", 1, typed(1, null)],
    ["a shell without command marks", 130, null],
    ["a shell without command marks (absent)", 130, undefined],
    ["an unknown status", null, atPrompt(1)],
  ])("keeps the tab on %s", (_name, exitCode, shellEnd) => {
    expect(isCleanShellExit({ ...CLEAN, exitCode, reason: "dropped", shellEnd })).toBe(false);
  });

  it("still keeps a killed, linked-ended, background or non-shell session", () => {
    const facts = { ...CLEAN, exitCode: 130, reason: "dropped" as const, shellEnd: atPrompt(130) };
    expect(isCleanShellExit({ ...facts, reason: "killed" })).toBe(false);
    expect(isCleanShellExit({ ...facts, endCause: "io_error" })).toBe(false);
    expect(isCleanShellExit({ ...facts, persistent: true })).toBe(false);
    expect(isCleanShellExit({ ...facts, connectionType: "ssh" })).toBe(false);
  });

  it("matches only a bare exit or logout line", () => {
    expect(endedAtPromptWithLastStatus(1, typed(1, "exit  "))).toBe(true);
    expect(endedAtPromptWithLastStatus(1, typed(1, "exit 1"))).toBe(false);
    expect(endedAtPromptWithLastStatus(1, typed(1, "exit_handler"))).toBe(false);
    expect(endedAtPromptWithLastStatus(1, typed(1, "echo exit"))).toBe(false);
  });
});

describe("shellExitTabAction", () => {
  it("defaults to closing the tab", () => {
    expect(resolveShellExitTabAction({})).toBe("close");
    expect(resolveShellExitTabAction({ shellExitTabAction: "bogus" as unknown as "keep" })).toBe(
      "close"
    );
    expect(shouldCloseTabOnExit({}, CLEAN)).toBe(true);
  });

  it("'keep' never closes", () => {
    expect(shouldCloseTabOnExit({ shellExitTabAction: "keep" }, CLEAN)).toBe(false);
  });
});

describe("closeTabAfterShellExit", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    toastInfo.mockClear();
  });

  function openShellTab(): string {
    useAppStore.getState().addTab("zsh", "local", { type: "local", config: { shellType: "zsh" } });
    return getAllLeaves(layoutState().rootPanel)[0].tabs[0].id;
  }

  const tabIds = () =>
    getAllLeaves(layoutState().rootPanel).flatMap((l) => l.tabs.map((t) => t.id));

  it("closes the tab and offers Reopen on a clean exit", () => {
    seedSettings({});
    const tabId = openShellTab();
    expect(closeTabAfterShellExit(tabId, CLEAN)).toBe(true);
    expect(tabIds()).not.toContain(tabId);
    const opts = toastInfo.mock.calls[toastInfo.mock.calls.length - 1]?.[1] as
      | { action?: { label: string } }
      | undefined;
    expect(opts?.action?.label).toBe("Reopen");
  });

  it("keeps the tab when the setting says keep", () => {
    seedSettings({ shellExitTabAction: "keep" });
    const tabId = openShellTab();
    expect(closeTabAfterShellExit(tabId, CLEAN)).toBe(false);
    expect(tabIds()).toContain(tabId);
  });

  it("keeps the tab on a failed exit", () => {
    seedSettings({});
    const tabId = openShellTab();
    expect(closeTabAfterShellExit(tabId, { ...CLEAN, exitCode: 2, reason: "dropped" })).toBe(false);
    expect(tabIds()).toContain(tabId);
  });

  it("keeps the tab when the shell exited 0 inside the start window (#8846)", () => {
    seedSettings({});
    const tabId = openShellTab();
    expect(closeTabAfterShellExit(tabId, { ...CLEAN, uptimeMs: 300 })).toBe(false);
    expect(tabIds()).toContain(tabId);
    expect(toastInfo).not.toHaveBeenCalled();
  });

  it("still closes a shell that exited 0 after the start window (#8846)", () => {
    seedSettings({});
    const tabId = openShellTab();
    expect(closeTabAfterShellExit(tabId, { ...CLEAN, uptimeMs: 5_000 })).toBe(true);
    expect(tabIds()).not.toContain(tabId);
  });

  it("leaves a tab that is already gone alone", () => {
    seedSettings({});
    expect(closeTabAfterShellExit("no-such-tab", CLEAN)).toBe(false);
  });
});
