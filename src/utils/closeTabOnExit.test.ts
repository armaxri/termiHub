/**
 * A shell ended on purpose closes its tab (#6751); every other end keeps it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { useAppStore } from "@/store/appStore";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import {
  closeTabAfterShellExit,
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
  it("is a local or Docker shell that exited 0 on its own", () => {
    expect(isCleanShellExit(CLEAN)).toBe(true);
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

  it("leaves a tab that is already gone alone", () => {
    seedSettings({});
    expect(closeTabAfterShellExit("no-such-tab", CLEAN)).toBe(false);
  });
});
