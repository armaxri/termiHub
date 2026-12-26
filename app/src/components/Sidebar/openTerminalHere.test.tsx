/**
 * "Open a terminal here" in the file browser (#8847): where it is offered,
 * and that it opens a terminal in that folder.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/utils/connectSavedConnection", () => ({
  connectSavedConnection: vi.fn(() => Promise.resolve({ status: "canceled" })),
}));

import { useAppStore } from "@/store/appStore";
import type { SavedConnection } from "@/types/connection";
import type { TerminalTab } from "@/types/terminal";
import { connectSavedConnection } from "@/utils/connectSavedConnection";
import { buildFileBrowserActions } from "./fileBrowserHeaderActions";
import { headerActionsInput } from "@/test/fileBrowserHeaderInput";
import {
  OPEN_TERMINAL_HERE_LABEL,
  openTerminalHere,
  openTerminalHereTarget,
} from "./openTerminalHere";

const sshConnection = {
  id: "conn-1",
  name: "web",
  config: { type: "ssh", config: { host: "web.example", username: "u" } },
} as unknown as SavedConnection;

const tab = (connectionType: string, connectionId?: string): TerminalTab =>
  ({
    id: "tab-1",
    connectionType,
    contentType: "terminal",
    config: { type: connectionType, config: {} },
    ...(connectionId ? { connectionId } : {}),
  }) as unknown as TerminalTab;

describe("openTerminalHereTarget (#8847)", () => {
  it("is always offered for local browsing", () => {
    expect(openTerminalHereTarget("local", null, [])).toEqual({ kind: "local" });
  });

  it("opens the saved SSH connection a remote folder belongs to", () => {
    expect(openTerminalHereTarget("session", tab("ssh", "conn-1"), [sshConnection])).toEqual({
      kind: "ssh",
      connection: sshConnection,
    });
  });

  it("is not offered where no shell can start in the folder", () => {
    expect(openTerminalHereTarget("session", tab("ssh"), [])).toBeNull();
    expect(openTerminalHereTarget("session", tab("ftp", "conn-1"), [sshConnection])).toBeNull();
    expect(openTerminalHereTarget("session", null, [sshConnection])).toBeNull();
    expect(openTerminalHereTarget("none", null, [])).toBeNull();
  });
});

describe("openTerminalHere (#8847)", () => {
  beforeEach(() => {
    vi.mocked(connectSavedConnection).mockClear();
  });

  it("opens New terminal with the local folder as its starting directory", () => {
    const addLocalShellTab = vi.fn(() => "tab-2");
    useAppStore.setState({ addLocalShellTab });
    openTerminalHere({ kind: "local" }, "/data/logs");
    expect(addLocalShellTab).toHaveBeenCalledWith({ startingDirectory: "/data/logs" });
  });

  it("opens the SSH connection and cds into the remote folder", () => {
    openTerminalHere({ kind: "ssh", connection: sshConnection }, "/srv/my site");
    expect(connectSavedConnection).toHaveBeenCalledWith(sshConnection, {
      initialCommand: "cd '/srv/my site'",
    });
  });
});

describe("the file browser header's Open a terminal here (#8847)", () => {
  it("sits right after cd the terminal here, enabled without an active terminal", () => {
    const onOpenTerminalHere = vi.fn();
    const actions = buildFileBrowserActions(
      headerActionsInput({ canCd: false, onOpenTerminalHere })
    );
    const ids = actions.map((a) => a.id);
    expect(ids.indexOf("open-terminal-here")).toBe(ids.indexOf("cd-here") + 1);
    const action = actions.find((a) => a.id === "open-terminal-here");
    expect(action?.label).toBe(OPEN_TERMINAL_HERE_LABEL);
    expect(action?.disabled).toBe(false);
    expect(action?.group).toBe("terminal");
    action?.onClick?.();
    expect(onOpenTerminalHere).toHaveBeenCalledTimes(1);
  });

  it("is not offered without a shell that can start there", () => {
    const actions = buildFileBrowserActions(headerActionsInput());
    expect(actions.some((a) => a.id === "open-terminal-here")).toBe(false);
  });
});
