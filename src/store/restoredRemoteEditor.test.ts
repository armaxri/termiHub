import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  getSettings: vi.fn(() => Promise.resolve({ version: "1", externalConnectionFiles: [] })),
  saveSettings: vi.fn(() => Promise.resolve()),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sessionStat: vi.fn(),
}));

vi.mock("./restoredLayout", () => ({
  announceSkippedRestoreTabs: vi.fn(),
}));

import { sessionStat } from "@/services/api";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import type { ProjectedSessionLifecycle } from "./sessionBridge";
import { useAppStore } from "./appStore";
import { announceSkippedRestoreTabs } from "./restoredLayout";
import {
  bindRestoredRemoteEditor,
  connectedSessionTab,
  isWaitingRemoteEditor,
} from "./restoredRemoteEditor";
import { layoutState, seedLayoutState } from "@/test/layoutState";

function tab(id: string, rest: Partial<TerminalTab>): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "prod" } },
    panelId: "p",
    isActive: false,
    ...rest,
  };
}

const life = (status: ProjectedSessionLifecycle["status"]): ProjectedSessionLifecycle => ({
  status,
  reconnect: { phase: "idle", attempt: 0, delayMs: 0 } as ProjectedSessionLifecycle["reconnect"],
});

const waitingEditor = tab("ed", {
  title: "app.conf",
  connectionType: "local",
  contentType: "editor",
  config: { type: "local", config: {} },
  editorMeta: { filePath: "/etc/app.conf", isRemote: true, connectionId: "ssh-1" },
});

describe("isWaitingRemoteEditor (#7070)", () => {
  it("is true only for a remote file with a connection and no session", () => {
    expect(isWaitingRemoteEditor(waitingEditor.editorMeta)).toBe(true);
    expect(
      isWaitingRemoteEditor({
        ...waitingEditor.editorMeta!,
        sessionBrowser: { sessionId: "s", connectionType: "ssh" },
      })
    ).toBe(false);
    expect(isWaitingRemoteEditor({ filePath: "/a", isRemote: false })).toBe(false);
    expect(isWaitingRemoteEditor({ filePath: "/a", isRemote: true })).toBe(false);
  });
});

describe("connectedSessionTab (#7070)", () => {
  const shell = tab("sh", { connectionId: "ssh-1", sessionId: "s-1" });

  it("finds a terminal of the connection once it is connected", () => {
    expect(connectedSessionTab("ssh-1", [shell], { sh: life("connecting") })).toBeNull();
    expect(connectedSessionTab("ssh-1", [shell], { sh: life("connected") })?.id).toBe("sh");
  });

  it("ignores other connections and tabs without a session", () => {
    const other = tab("o", { connectionId: "ssh-2", sessionId: "s-2" });
    const idle = tab("i", { connectionId: "ssh-1" });
    expect(
      connectedSessionTab("ssh-1", [other, idle], { o: life("connected"), i: life("connected") })
    ).toBeNull();
  });

  it("takes a connected file-browser tab, which has no lifecycle record", () => {
    const fb = tab("fb", { contentType: "file-browser", connectionId: "ssh-1", sessionId: "s-9" });
    expect(connectedSessionTab("ssh-1", [fb], {})?.sessionId).toBe("s-9");
  });
});

describe("bindRestoredRemoteEditor (#7070)", () => {
  const browser = tab("fb", {
    contentType: "file-browser",
    connectionId: "ssh-1",
    sessionId: "s-9",
  });

  function seed(tabs: TerminalTab[]): void {
    const leaf: LeafPanel = { type: "leaf", id: "p", tabs, activeTabId: tabs[0].id };
    seedLayoutState({
      rootPanel: leaf,
      activePanelId: "p",
      tabGroups: [{ id: "g", name: "G", rootPanel: leaf, activePanelId: "p" }],
      activeTabGroupId: "g",
    });
  }

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    vi.mocked(sessionStat).mockReset();
    vi.mocked(announceSkippedRestoreTabs).mockReset();
  });

  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
  });

  it("keeps waiting while no session of the connection is connected", async () => {
    seed([waitingEditor]);
    expect(await bindRestoredRemoteEditor("ed")).toBe("waiting");
    expect(sessionStat).not.toHaveBeenCalled();
  });

  it("binds the tab to the connected session so the editor loads the file", async () => {
    vi.mocked(sessionStat).mockResolvedValue({} as never);
    seed([waitingEditor, browser]);
    expect(await bindRestoredRemoteEditor("ed")).toBe("bound");
    expect(sessionStat).toHaveBeenCalledWith("s-9", "/etc/app.conf");
    expect(useAppStore.getState().tabContent.ed.editorMeta).toEqual({
      filePath: "/etc/app.conf",
      isRemote: true,
      connectionId: "ssh-1",
      sessionBrowser: { sessionId: "s-9", connectionType: "ssh" },
      sessionKey: "session:fb",
    });
  });

  it("names a file that no longer exists and closes its tab", async () => {
    vi.mocked(sessionStat).mockRejectedValue({ code: "not_found", message: "No such file" });
    seed([waitingEditor, browser]);
    expect(await bindRestoredRemoteEditor("ed")).toBe("missing");
    expect(announceSkippedRestoreTabs).toHaveBeenCalledWith([
      { title: "app.conf", reason: "the file no longer exists" },
    ]);
    const tabs = layoutState().tabGroups.flatMap((g) =>
      g.rootPanel.type === "leaf" ? g.rootPanel.tabs : []
    );
    expect(tabs.map((t) => t.id)).toEqual(["fb"]);
    expect(useAppStore.getState().tabContent.ed?.editorMeta?.sessionBrowser).toBeUndefined();
  });

  it("still binds on another stat failure, leaving the error to the editor", async () => {
    vi.mocked(sessionStat).mockRejectedValue({ code: "permission_denied", message: "denied" });
    seed([waitingEditor, browser]);
    expect(await bindRestoredRemoteEditor("ed")).toBe("bound");
    expect(announceSkippedRestoreTabs).not.toHaveBeenCalled();
  });
});
