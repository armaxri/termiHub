import { describe, it, expect } from "vitest";
import type { ConnectionTypeInfo } from "@/services/api";
import {
  fileBrowserPlaceholderActions,
  fileBrowserPlaceholderDescription,
  fileBrowserPlaceholderTitle,
  resolveFileBrowserPlaceholder,
  type FileBrowserPlaceholderInput,
  type FileBrowserStatusPlaceholder,
} from "./fileBrowserPlaceholder";

function type(typeId: string, displayName: string, fileBrowser: boolean): ConnectionTypeInfo {
  return {
    typeId,
    displayName,
    icon: typeId,
    schema: { groups: [] },
    capabilities: { monitoring: false, fileBrowser, resize: true, persistent: false },
  } as ConnectionTypeInfo;
}

const TYPES = [type("serial", "Serial", false), type("ssh", "SSH", true)];

function input(over: Partial<FileBrowserPlaceholderInput>): FileBrowserPlaceholderInput {
  return {
    hasActiveTab: true,
    contentType: "terminal",
    connectionType: null,
    sessionId: "s-1",
    fileBrowserEnabled: true,
    connectionTypes: TYPES,
    ...over,
  };
}

describe("resolveFileBrowserPlaceholder (#5299)", () => {
  it("reports no-tab when nothing is open", () => {
    const p = resolveFileBrowserPlaceholder(input({ hasActiveTab: false }));
    expect(p).toEqual({ kind: "no-tab" });
  });

  it("treats a Settings tab like no connection tab", () => {
    expect(resolveFileBrowserPlaceholder(input({ contentType: "settings" })).kind).toBe("no-tab");
  });

  it("names an unsupported type by its display label", () => {
    const p = resolveFileBrowserPlaceholder(input({ connectionType: "serial" }));
    expect(p).toEqual({ kind: "unsupported", typeLabel: "Serial" });
    expect(fileBrowserPlaceholderTitle({ kind: "unsupported", typeLabel: "Serial" })).toBe(
      "Serial connections have no file system"
    );
  });

  it("falls back to the type id when the type is unregistered", () => {
    const p = resolveFileBrowserPlaceholder(input({ connectionType: "telnet" }));
    expect(p).toEqual({ kind: "unsupported", typeLabel: "telnet" });
  });

  it("reports disabled when a capable type has browsing turned off", () => {
    const p = resolveFileBrowserPlaceholder(
      input({ connectionType: "ssh", fileBrowserEnabled: false })
    );
    expect(p.kind).toBe("disabled");
  });

  it("reports connecting when a capable type has no session yet", () => {
    const p = resolveFileBrowserPlaceholder(input({ connectionType: "ssh", sessionId: null }));
    expect(p.kind).toBe("connecting");
  });

  it("names the agent's session type when the agent cannot browse it", () => {
    const p = resolveFileBrowserPlaceholder(
      input({ connectionType: "remote-session", agentTypeInfo: type("serial", "Serial", false) })
    );
    expect(p).toEqual({ kind: "unsupported", typeLabel: "Serial" });
  });

  it("says the agent turned its file browser off, naming the agent (#9472)", () => {
    const agentInput = {
      connectionType: "remote-session",
      agentTypeInfo: type("ssh", "SSH", true),
      agentId: "agent-1",
    };
    const off = resolveFileBrowserPlaceholder(
      input({ ...agentInput, agentFileBrowserEnabled: false })
    );
    expect(off).toEqual({ kind: "agent-disabled", agentId: "agent-1" });
    expect(fileBrowserPlaceholderTitle(off as FileBrowserStatusPlaceholder)).toBe(
      "File browsing is turned off for this agent"
    );
    expect(fileBrowserPlaceholderDescription(off as FileBrowserStatusPlaceholder)).toBe(
      "Turned off in this agent's settings."
    );
    const on = resolveFileBrowserPlaceholder(
      input({ ...agentInput, agentFileBrowserEnabled: true })
    );
    expect(on.kind).not.toBe("agent-disabled");
  });

  it("reports unavailable for a remote desktop without a side channel", () => {
    const p = resolveFileBrowserPlaceholder(
      input({ contentType: "remote-desktop", connectionType: "vnc" })
    );
    expect(p.kind).toBe("unavailable");
  });

  it("never reports connecting for a session-less transfer view (#9288)", () => {
    // A transfer tab is built with connectionType "local" and no session id.
    const p = resolveFileBrowserPlaceholder(
      input({ contentType: "transfer-view", connectionType: "local", sessionId: null })
    );
    expect(p).toEqual({ kind: "transfer-view" });
    expect(fileBrowserPlaceholderTitle({ kind: "transfer-view" })).toBe(
      "This tab's files are in its two panes"
    );
  });

  it("offers the remote files of a remote desktop whose route is ready (#9288)", () => {
    const p = resolveFileBrowserPlaceholder(
      input({
        contentType: "remote-desktop",
        connectionType: "vnc",
        sessionId: null,
        remoteDesktopRoute: {
          status: "ready",
          channel: { kind: "ssh", host: "tiger-box", user: "arne", sameHost: true },
          agentId: null,
          defaultDir: "/home/arne/Desktop",
        },
      })
    );
    expect(p).toEqual({ kind: "remote-files-ready", host: "tiger-box" });
    expect(fileBrowserPlaceholderTitle({ kind: "remote-files-ready", host: "tiger-box" })).toBe(
      "Remote files on tiger-box are ready to browse"
    );
  });

  it("gives an unavailable route's own reason for a remote desktop (#9288)", () => {
    const p = resolveFileBrowserPlaceholder(
      input({
        contentType: "remote-desktop",
        connectionType: "vnc",
        remoteDesktopRoute: { status: "unavailable", reason: "viewOnly" },
      })
    );
    expect(p).toEqual({ kind: "remote-files-unavailable", reason: "viewOnly" });
    if (p.kind !== "remote-files-unavailable") return;
    expect(fileBrowserPlaceholderTitle(p)).toBe("File transfer isn't available here");
    expect(fileBrowserPlaceholderDescription(p)).toBe(
      "View-only session — files can't be sent to the remote host."
    );
  });

  it("keeps the no-file-system line while a remote desktop's route resolves", () => {
    const p = resolveFileBrowserPlaceholder(
      input({
        contentType: "remote-desktop",
        connectionType: "vnc",
        remoteDesktopRoute: { status: "resolving" },
      })
    );
    expect(p.kind).toBe("unavailable");
  });
});

describe("fileBrowserPlaceholderActions (#9875)", () => {
  // Every status placeholder offers a way on, and "this computer" is one of them.
  const cases: [FileBrowserStatusPlaceholder, string[]][] = [
    [{ kind: "unsupported", typeLabel: "Serial" }, ["browse-local"]],
    [{ kind: "disabled", by: "setting" }, ["file-browser-setting", "browse-local"]],
    [{ kind: "disabled", by: "connection" }, ["browse-local"]],
    [{ kind: "agent-disabled", agentId: "a-1" }, ["edit-agent", "browse-local"]],
    [{ kind: "connecting" }, ["browse-local"]],
    [{ kind: "transfer-view" }, ["browse-local"]],
    [{ kind: "remote-files-ready", host: "nas" }, ["browse-remote", "browse-local"]],
    [{ kind: "remote-files-unavailable", reason: "noRoute" }, ["browse-local"]],
    [{ kind: "unavailable" }, ["browse-local"]],
  ];

  it.each(cases)("%j offers %j", (placeholder, actions) => {
    expect(fileBrowserPlaceholderActions(placeholder)).toEqual(actions);
  });

  it("covers every status placeholder kind", () => {
    const kinds = new Set(cases.map(([p]) => p.kind));
    expect(kinds.size).toBe(8);
  });
});

describe("the disabled placeholder's cause (#9875)", () => {
  it("blames the global setting when the connection has no override", () => {
    const p = resolveFileBrowserPlaceholder(
      input({ connectionType: "ssh", fileBrowserEnabled: false })
    );
    expect(p).toEqual({ kind: "disabled", by: "setting" });
  });

  it("blames the connection when its own override turns browsing off", () => {
    const p = resolveFileBrowserPlaceholder(
      input({
        connectionType: "ssh",
        fileBrowserEnabled: false,
        connectionTurnsFileBrowserOff: true,
      })
    );
    expect(p).toEqual({ kind: "disabled", by: "connection" });
  });

  it("blames the global setting for an agent session", () => {
    const p = resolveFileBrowserPlaceholder(
      input({
        connectionType: "remote-session",
        fileBrowserEnabled: false,
        agentTypeInfo: type("shell", "Shell", true),
      })
    );
    expect(p).toEqual({ kind: "disabled", by: "setting" });
  });
});
