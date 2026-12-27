/**
 * A shell that exits right after it starts never started (#8753): an early
 * "not found / not executable" exit reads "Couldn't start the shell"; a late
 * one keeps "Process exited (code N)". An early clean exit never started either
 * (#8846).
 */
import { describe, it, expect } from "vitest";
import { sessionEndNoticeFor } from "./dropCopy";
import {
  isShellStartFailure,
  isStartedShell,
  SHELL_START_WINDOW_MS,
  shellStartEditFields,
  shellStartFailureHint,
  shellStartFixInSettings,
} from "./shellStartFailure";

describe("isShellStartFailure (#8753)", () => {
  it("counts an early 127 or 126 as a start failure", () => {
    expect(isShellStartFailure({ code: 127, uptimeMs: 150 })).toBe(true);
    expect(isShellStartFailure({ code: 126, uptimeMs: 0 })).toBe(true);
    expect(isShellStartFailure({ code: 127, uptimeMs: SHELL_START_WINDOW_MS })).toBe(true);
  });

  it("counts Windows' not-recognised and missing-DLL codes", () => {
    expect(isShellStartFailure({ code: 9009, uptimeMs: 100 })).toBe(true);
    expect(isShellStartFailure({ code: 0xc0000135, uptimeMs: 100 })).toBe(true);
    expect(isShellStartFailure({ code: -1073741515, uptimeMs: 100 })).toBe(true);
  });

  it("keeps a late 127 a normal exit", () => {
    expect(isShellStartFailure({ code: 127, uptimeMs: SHELL_START_WINDOW_MS + 1 })).toBe(false);
    expect(isShellStartFailure({ code: 127, uptimeMs: 60_000 })).toBe(false);
  });

  it("counts an early clean exit as a start failure (#8846)", () => {
    expect(isShellStartFailure({ code: 0, uptimeMs: 300 })).toBe(true);
    expect(isShellStartFailure({ code: 0, uptimeMs: SHELL_START_WINDOW_MS + 1 })).toBe(false);
  });

  it("keeps an early ordinary exit a normal exit", () => {
    expect(isShellStartFailure({ code: 1, uptimeMs: 100 })).toBe(false);
  });

  it("keeps an unknown uptime or code a normal exit", () => {
    expect(isShellStartFailure({ code: 127, uptimeMs: undefined })).toBe(false);
    expect(isShellStartFailure({ code: null, uptimeMs: 100 })).toBe(false);
  });
});

describe("sessionEndNoticeFor a shell that exits at once (#8753)", () => {
  const shell = { transport: "other" as const, startsShell: true };

  it("reads Couldn't start the shell for an early 127", () => {
    const notice = sessionEndNoticeFor("exited", { ...shell, code: 127, uptimeMs: 300 });
    expect(notice.startFailed).toBe(true);
    expect(notice.heading).toBe("Couldn't start the shell");
    expect(notice.causeLine).toBe("The process exited with code 127.");
    expect(notice.action).toBe("restart");
  });

  it("keeps Process exited for a late 127", () => {
    const notice = sessionEndNoticeFor("exited", { ...shell, code: 127, uptimeMs: 5_000 });
    expect(notice.startFailed).toBeUndefined();
    expect(notice.heading).toBe("Process exited (code 127)");
  });

  it("reads Couldn't start the shell for an early 0 (#8846)", () => {
    const notice = sessionEndNoticeFor("ended", { ...shell, code: 0, uptimeMs: 300 });
    expect(notice.startFailed).toBe(true);
    expect(notice.startEndedClean).toBe(true);
    expect(notice.heading).toBe("Couldn't start the shell");
    expect(notice.causeLine).toBe("The process exited with code 0.");
  });

  it("keeps Process exited for a late 0", () => {
    const notice = sessionEndNoticeFor("ended", { ...shell, code: 0, uptimeMs: 5_000 });
    expect(notice.startFailed).toBeUndefined();
    expect(notice.heading).toBe("Process exited (code 0)");
  });

  it("reads Couldn't start the shell for an agent-hosted shell (#9506)", () => {
    const agent = { transport: "agent" as const, startsShell: true };
    const failed = sessionEndNoticeFor("exited", { ...agent, code: 127, uptimeMs: 300 });
    expect(failed.startFailed).toBe(true);
    expect(failed.heading).toBe("Couldn't start the shell");
    expect(failed.causeLine).toBe("The process exited with code 127.");
    expect(failed.action).toBe("restart");
    const clean = sessionEndNoticeFor("ended", { ...agent, code: 0, uptimeMs: 300 });
    expect(clean.startFailed).toBe(true);
    expect(clean.startEndedClean).toBe(true);
    // A late exit is an ordinary one, and a dropped agent link still reconnects.
    const late = sessionEndNoticeFor("exited", { ...agent, code: 127, uptimeMs: 5_000 });
    expect(late.startFailed).toBeUndefined();
    expect(late.action).toBe("reconnect");
    const dropped = sessionEndNoticeFor("network", { transport: "agent", startsShell: false });
    expect(dropped.startFailed).toBeUndefined();
    expect(dropped.action).toBe("reconnect");
  });

  it("leaves a remote transport and a session that is no started shell unaffected", () => {
    expect(
      sessionEndNoticeFor("exited", { transport: "ssh", code: 127, uptimeMs: 100 }).startFailed
    ).toBeUndefined();
    expect(
      sessionEndNoticeFor("exited", { transport: "other", code: 127, uptimeMs: 100 }).startFailed
    ).toBeUndefined();
  });
});

describe("shell start-failure wording and fields (#8753)", () => {
  it("knows which sessions are shells termiHub starts", () => {
    expect(isStartedShell({ sessionType: "local", viaAgent: false })).toBe(true);
    expect(isStartedShell({ sessionType: "wsl", viaAgent: false })).toBe(true);
    expect(isStartedShell({ sessionType: "docker", viaAgent: false })).toBe(true);
    expect(isStartedShell({ sessionType: "local", viaAgent: true })).toBe(false);
    // On an agent whose link is up (#9506).
    expect(isStartedShell({ sessionType: "local", viaAgent: true }, true)).toBe(true);
    expect(isStartedShell({ sessionType: "wsl", viaAgent: true }, true)).toBe(true);
    expect(isStartedShell({ sessionType: "docker", viaAgent: true }, true)).toBe(true);
    expect(isStartedShell({ sessionType: "ssh", viaAgent: true }, true)).toBe(false);
    expect(isStartedShell({ sessionType: "serial", viaAgent: true }, true)).toBe(false);
    expect(isStartedShell({ sessionType: "ssh", viaAgent: false })).toBe(false);
  });

  it("names the program or distribution in the hint", () => {
    expect(shellStartFailureHint({ sessionType: "docker", containerShell: "zsh" }, true)).toBe(
      "“zsh” is not in this container, or cannot run there. Leave Shell empty for Auto (bash, else sh), or choose another."
    );
    expect(shellStartFailureHint({ sessionType: "wsl", distribution: "Ubuntu" }, true)).toContain(
      "“Ubuntu”"
    );
    expect(shellStartFailureHint({ sessionType: "local", shellProgram: "/opt/x.sh" }, true)).toBe(
      "“/opt/x.sh” stopped as soon as it started: it is missing, cannot run or is not a shell. Check the Shell setting of this connection."
    );
    expect(shellStartFailureHint({ sessionType: "local" }, false)).toContain("Settings ▸ General");
  });

  it("says a shell that ended with code 0 may not be interactive (#8846)", () => {
    expect(
      shellStartFailureHint({ sessionType: "local", shellProgram: "/bin/true" }, false, true)
    ).toBe("“/bin/true” ended as soon as it started (code 0). It may not be an interactive shell.");
    expect(shellStartFailureHint({ sessionType: "local" }, false, true)).toContain(
      "The default shell ended as soon as it started (code 0)"
    );
    expect(shellStartFailureHint({ sessionType: "wsl", distribution: "Ubuntu" }, true, true)).toBe(
      "The shell ended as soon as it started (code 0). It may not be an interactive shell."
    );
  });

  it("fixes an unsaved or default local shell in Settings (#8846)", () => {
    const local = { sessionType: "local", viaAgent: false };
    expect(shellStartFixInSettings(local, false)).toBe(true);
    expect(shellStartFixInSettings({ ...local, shellProgram: "/opt/x.sh" }, false)).toBe(true);
    expect(shellStartFixInSettings(local, true)).toBe(true);
    expect(shellStartFixInSettings({ ...local, shellProgram: "/opt/x.sh" }, true)).toBe(false);
    expect(shellStartFixInSettings({ ...local, viaAgent: true }, false)).toBe(false);
    expect(shellStartFixInSettings({ sessionType: "docker", viaAgent: false }, false)).toBe(false);
    expect(shellStartFixInSettings({ sessionType: "wsl", viaAgent: false }, false)).toBe(false);
  });

  it("names a Docker shell's user and focuses the User setting (#9507)", () => {
    expect(
      shellStartFailureHint(
        { sessionType: "docker", containerShell: "zsh", shellUser: "bob" },
        true
      )
    ).toBe(
      "The shell couldn't start as “bob”: the container may have no such user. Fix the User setting, or leave it blank for the image's default user."
    );
    expect(shellStartEditFields("docker", "bob")).toEqual(["user", "shell"]);
  });

  it("focuses the Shell setting the connection has", () => {
    expect(shellStartEditFields("docker")).toEqual(["shell"]);
    expect(shellStartEditFields("wsl")).toEqual(["distribution"]);
    expect(shellStartEditFields("local")).toEqual(["customShellPath", "shell"]);
  });
});
