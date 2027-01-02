/**
 * The toast after a background session's tab closes (#10158): it names where
 * the session keeps running, Reattach opens a tab on that same session, and
 * Show in sidebar reveals it. Closing loses nothing, so it is the same undo
 * toast every other close gets, with the session's own way back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ReopenTabPayload } from "@/types/terminal";

interface ShownToast {
  message: string;
  opts: {
    id: string;
    duration?: number;
    testId?: string;
    action?: { label: string; onClick: () => void; testId?: string; expires?: true };
    link?: { label: string; onClick: () => void; testId?: string };
  };
}

const shown = new Map<string, ShownToast>();
const info = vi.fn((message: string, opts: ShownToast["opts"]) => {
  if (opts?.id) shown.set(opts.id, { message, opts });
  return opts?.id;
});

vi.mock("@/components/ui", () => ({
  toast: {
    info: (message: string, opts: ShownToast["opts"]) => info(message, opts),
    isActive: (id: string) => shown.has(id),
    dismiss: (id: string) => shown.delete(id),
  },
}));

const attachPersistentSession = vi.fn();
const attachAgentPersistentSession = vi.fn();
const addTab = vi.fn();
let persistentSessions: Record<string, { sessionId: string | null; state: string }> = {};
vi.mock("@/store/appStore", () => ({
  useAppStore: {
    getState: () => ({
      addTab,
      attachPersistentSession,
      attachAgentPersistentSession,
      persistentSessions,
      layoutConfig: { sidebarVisible: true },
      updateLayoutConfig: vi.fn(),
    }),
  },
  getComposedLayout: () => ({ rootPanel: { type: "leaf", id: "p", tabs: [] }, tabGroups: [] }),
}));

const def = { id: "nightly", name: "Nightly build", sessionType: "shell", config: {} };
vi.mock("@/store/agentsBridge", () => ({
  currentAgentsView: () => ({
    remoteAgents: [{ id: "pi", name: "Raspberry Pi" }],
    agentDefinitions: { pi: [def] },
    agentSessions: {},
    agentFolders: {},
  }),
}));

const showRemoteAgent = vi.fn();
vi.mock("@/components/Sidebar/showRemoteAgent", () => ({
  showRemoteAgent: (id: string) => showRemoteAgent(id),
}));
const showConnectionInSidebar = vi.fn();
vi.mock("@/utils/revealConnectionRow", () => ({
  revealConnectionRow: (id: string) => showConnectionInSidebar(id),
  connectionAncestorFolderIds: () => [],
}));
vi.mock("@/services/sidebarFocus", () => ({ revealSidebarView: vi.fn() }));
vi.mock("@/store/connectionsBridge", () => ({
  currentConnectionsView: () => ({ connections: [], folders: [] }),
}));

import { REOPEN_TOAST_ID, resetReopenToastBatch, showReopenToast } from "./reopenTab";
import { reopenPayloadForTab, reopenUnavailableReason } from "./closedTabStack";

function agentTab(): ReopenTabPayload {
  const payload = reopenPayloadForTab({
    id: "t1",
    title: "Nightly build",
    connectionType: "remote-session",
    contentType: "terminal",
    config: { type: "remote-session", config: { agentId: "pi", persistent: true } } as never,
    persistentConnectionId: "pi:nightly",
  });
  if (!payload) throw new Error("a background tab has a payload");
  return payload;
}

function localTab(): ReopenTabPayload {
  const payload = reopenPayloadForTab({
    id: "t2",
    title: "zsh",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} } as never,
    persistentConnectionId: "conn-zsh",
  });
  if (!payload) throw new Error("a background tab has a payload");
  return payload;
}

function theToast(): ShownToast {
  expect(shown.size).toBe(1);
  return [...shown.values()][0];
}

beforeEach(() => {
  shown.clear();
  info.mockClear();
  attachPersistentSession.mockClear();
  attachAgentPersistentSession.mockClear();
  addTab.mockClear();
  showRemoteAgent.mockClear();
  showConnectionInSidebar.mockClear();
  resetReopenToastBatch();
  persistentSessions = {
    "pi:nightly": { sessionId: "s-1", state: "running" },
    "conn-zsh": { sessionId: "s-2", state: "running" },
  };
});

describe("a background tab's close payload (#10158)", () => {
  it("records the session it was attached to", () => {
    expect(agentTab().background).toEqual({
      connectionId: "pi:nightly",
      agentId: "pi",
      definitionId: "nightly",
    });
    expect(localTab().background).toEqual({ connectionId: "conn-zsh" });
  });

  it("can't come back once its session has stopped", () => {
    expect(reopenUnavailableReason(agentTab())).toBeNull();
    persistentSessions = {};
    expect(reopenUnavailableReason(agentTab())).toBe("“Nightly build” is no longer running");
  });
});

describe("the background-close toast (#10158)", () => {
  it("names the agent the session keeps running on", () => {
    showReopenToast(agentTab());
    const t = theToast();
    expect(t.message).toBe("“Nightly build” keeps running on Raspberry Pi");
    // The reopen toast's id and lifetime: a close right after joins it.
    expect(t.opts.id).toBe(REOPEN_TOAST_ID);
    expect(t.opts.duration).toBe(10_000);
    expect(t.opts.testId).toBe("background-tab-closed-toast");
  });

  it("says a local background session keeps running in the background", () => {
    showReopenToast(localTab());
    expect(theToast().message).toBe("“zsh” keeps running in the background");
  });

  it("Reattach opens a tab on the same agent session", () => {
    showReopenToast(agentTab());
    const t = theToast();
    expect(t.opts.action?.label).toBe("Reattach");
    expect(t.opts.action?.expires).toBe(true);
    shown.delete(t.opts.id);
    t.opts.action?.onClick();
    expect(attachAgentPersistentSession).toHaveBeenCalledWith("pi", def, undefined);
    expect(addTab).not.toHaveBeenCalled();
  });

  it("Reattach opens a tab on the same local background session", () => {
    showReopenToast(localTab());
    theToast().opts.action?.onClick();
    expect(attachPersistentSession).toHaveBeenCalledWith("conn-zsh", undefined);
    expect(addTab).not.toHaveBeenCalled();
  });

  it("Reattach says so when the session stopped meanwhile", () => {
    showReopenToast(agentTab());
    const t = theToast();
    shown.delete(t.opts.id);
    persistentSessions = {};
    t.opts.action?.onClick();
    expect(attachAgentPersistentSession).not.toHaveBeenCalled();
    expect(info).toHaveBeenLastCalledWith(
      "“Nightly build” is no longer running",
      expect.objectContaining({ testId: "reopen-tab-unavailable" })
    );
  });

  it("Show in sidebar reveals the agent's row", () => {
    showReopenToast(agentTab());
    const t = theToast();
    expect(t.opts.link?.label).toBe("Show in sidebar");
    t.opts.link?.onClick();
    expect(showRemoteAgent).toHaveBeenCalledWith("pi");
  });

  it("Show in sidebar reveals a local background session's connection row", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    showReopenToast(localTab());
    theToast().opts.link?.onClick();
    expect(showConnectionInSidebar).toHaveBeenCalledWith("conn-zsh");
    vi.unstubAllGlobals();
  });

  it("a later close joins it as one Reopen all toast", () => {
    showReopenToast(agentTab());
    showReopenToast({
      title: "web",
      connectionType: "local",
      config: { type: "local", config: {} } as never,
    });
    const t = theToast();
    expect(t.message).toBe("Closed 2 tabs");
    t.opts.action?.onClick();
    // The background tab reattaches; the plain tab opens a fresh session.
    expect(attachAgentPersistentSession).toHaveBeenCalledWith("pi", def, undefined);
    expect(addTab).toHaveBeenCalledTimes(1);
  });
});
