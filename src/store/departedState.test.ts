/**
 * State keyed by a session or tab id is dropped once the session or tab left
 * the window (#7329, REL-28): five small add-only maps grew by one entry per
 * session or tab for the life of the window.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  FORGET_DELAY_MS,
  createDepartedWatcher,
  forgetWithSession,
  forgetWithTab,
  shownIds,
  type ShownIds,
} from "./departedState";
import {
  dismissDirectoryFallback,
  requestDirectoryFallback,
  resetDirectoryFallbacks,
  trackedDirectoryFallbacks,
} from "./directoryFallbackStore";
import {
  requestSshAgentForwarding,
  resetSshAgentForwarding,
  trackedSshAgentForwarding,
} from "./sshAgentForwardingStore";
import {
  lastSessionInputAt,
  resetSessionInputGatesForTests,
  whenSessionInputOpen,
} from "@/services/sessionInputGate";
import {
  probeAgentSerialLine,
  probedAgentSerialSessions,
  resetSerialLineProbes,
} from "@/services/serialLine";
import {
  rememberSearchQuery,
  rememberedSearchQueries,
  rememberedSearchQuery,
} from "@/components/Terminal/terminalSearchQueries";
import type { TerminalTab } from "@/types/terminal";

vi.mock("@/services/api", () => ({
  getDirectoryFallback: vi.fn(() => Promise.resolve(null)),
  getSshAgentForwarding: vi.fn(() => Promise.resolve(null)),
  getSerialLineState: vi.fn(() => Promise.resolve(null)),
  serialLineControl: vi.fn(() => Promise.resolve()),
}));

function tab(id: string, sessionId: string | null): { id: string; sessionId: string | null } {
  return { id, sessionId };
}

describe("shownIds", () => {
  it("lists the tabs and the sessions they show", () => {
    const ids = shownIds([tab("t1", "s1"), tab("t2", "s1"), tab("t3", null)]);
    expect([...ids.tabs]).toEqual(["t1", "t2", "t3"]);
    expect([...ids.sessions]).toEqual(["s1"]);
  });
});

describe("createDepartedWatcher", () => {
  let shown: ShownIds;
  let forgottenSessions: string[];
  let forgottenTabs: string[];
  let unregister: (() => void)[];

  beforeEach(() => {
    vi.useFakeTimers();
    forgottenSessions = [];
    forgottenTabs = [];
    unregister = [
      forgetWithSession((id) => forgottenSessions.push(id)),
      forgetWithTab((id) => forgottenTabs.push(id)),
    ];
  });

  afterEach(() => {
    for (const off of unregister) off();
    vi.useRealTimers();
  });

  function watch() {
    return createDepartedWatcher(() => shown);
  }

  it("forgets a closed tab and its session once they stayed away", () => {
    shown = shownIds([tab("t1", "s1"), tab("t2", "s2")]);
    const watcher = watch();
    shown = shownIds([tab("t2", "s2")]);
    watcher.changed();

    expect(forgottenTabs).toEqual([]);
    vi.advanceTimersByTime(FORGET_DELAY_MS);
    expect(forgottenTabs).toEqual(["t1"]);
    expect(forgottenSessions).toEqual(["s1"]);
  });

  it("keeps a session another tab still shows", () => {
    shown = shownIds([tab("t1", "s1"), tab("t2", "s1")]);
    const watcher = watch();
    shown = shownIds([tab("t2", "s1")]);
    watcher.changed();
    vi.advanceTimersByTime(FORGET_DELAY_MS);
    expect(forgottenTabs).toEqual(["t1"]);
    expect(forgottenSessions).toEqual([]);
  });

  it("forgets the session a reconnect replaced", () => {
    shown = shownIds([tab("t1", "s1")]);
    const watcher = watch();
    shown = shownIds([tab("t1", "s2")]);
    watcher.changed();
    vi.advanceTimersByTime(FORGET_DELAY_MS);
    expect(forgottenSessions).toEqual(["s1"]);
    expect(forgottenTabs).toEqual([]);
  });

  it("keeps a tab that only dropped out of the layout for a moment", () => {
    // A rejected layout intent rolls the view back before the tab content
    // follows: the tab is absent from one compose and back in the next.
    shown = shownIds([tab("t1", "s1")]);
    const watcher = watch();
    shown = shownIds([]);
    watcher.changed();
    vi.advanceTimersByTime(FORGET_DELAY_MS / 2);
    shown = shownIds([tab("t1", "s1")]);
    watcher.changed();
    vi.advanceTimersByTime(FORGET_DELAY_MS * 2);
    expect(forgottenTabs).toEqual([]);
    expect(forgottenSessions).toEqual([]);
  });

  it("does nothing while nothing left, and stops when disposed", () => {
    shown = shownIds([tab("t1", "s1")]);
    const watcher = watch();
    watcher.changed();
    expect(vi.getTimerCount()).toBe(0);

    shown = shownIds([]);
    watcher.changed();
    watcher.dispose();
    vi.advanceTimersByTime(FORGET_DELAY_MS * 2);
    expect(forgottenTabs).toEqual([]);
  });

  it("stops calling a forgetter that was unregistered", () => {
    shown = shownIds([tab("t1", "s1")]);
    const watcher = watch();
    for (const off of unregister) off();
    shown = shownIds([]);
    watcher.changed();
    vi.advanceTimersByTime(FORGET_DELAY_MS);
    expect(forgottenTabs).toEqual([]);
    expect(forgottenSessions).toEqual([]);
  });
});

describe("the per-session and per-tab state of a departed session", () => {
  let shown: ShownIds;

  beforeEach(() => {
    vi.useFakeTimers();
    resetDirectoryFallbacks();
    resetSshAgentForwarding();
    resetSessionInputGatesForTests();
    resetSerialLineProbes();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Use every per-session / per-tab module for `sessionId` in `tabId`. */
  async function touch(tabId: string, sessionId: string): Promise<void> {
    requestDirectoryFallback(sessionId);
    requestSshAgentForwarding(sessionId);
    await whenSessionInputOpen(sessionId, () => Promise.resolve());
    probeAgentSerialLine({
      id: tabId,
      sessionId,
      contentType: "terminal",
      connectionType: "remote-session",
      config: { type: "remote-session", config: { sessionType: "serial" } },
    } as unknown as TerminalTab);
    rememberSearchQuery(tabId, "error");
    await vi.advanceTimersByTimeAsync(0);
    dismissDirectoryFallback(sessionId);
  }

  function tracked(): Record<string, number> {
    return {
      directoryFallback: trackedDirectoryFallbacks(),
      sshAgentForwarding: trackedSshAgentForwarding(),
      serialProbes: probedAgentSerialSessions(),
      searchQueries: rememberedSearchQueries(),
    };
  }

  it("is gone after the tab closed, and the other sessions' state stays", async () => {
    shown = shownIds([tab("t1", "s1"), tab("t2", "s2")]);
    const watcher = createDepartedWatcher(() => shown);
    await touch("t1", "s1");
    await touch("t2", "s2");
    expect(tracked()).toEqual({
      directoryFallback: 2,
      sshAgentForwarding: 2,
      serialProbes: 2,
      searchQueries: 2,
    });
    expect(lastSessionInputAt("s1")).toBeDefined();

    shown = shownIds([tab("t2", "s2")]);
    watcher.changed();
    await vi.advanceTimersByTimeAsync(FORGET_DELAY_MS);

    expect(tracked()).toEqual({
      directoryFallback: 1,
      sshAgentForwarding: 1,
      serialProbes: 1,
      searchQueries: 1,
    });
    expect(lastSessionInputAt("s1")).toBeUndefined();
    expect(lastSessionInputAt("s2")).toBeDefined();
    expect(rememberedSearchQuery("t1")).toBe("");
    expect(rememberedSearchQuery("t2")).toBe("error");
    watcher.dispose();
  });

  it("does not grow with every session a window has ever shown", async () => {
    shown = shownIds([]);
    const watcher = createDepartedWatcher(() => shown);
    for (let i = 0; i < 25; i++) {
      shown = shownIds([tab(`t${i}`, `s${i}`)]);
      watcher.changed();
      await touch(`t${i}`, `s${i}`);
    }
    await vi.advanceTimersByTimeAsync(FORGET_DELAY_MS);
    // Only the tab that is still open is tracked.
    expect(tracked()).toEqual({
      directoryFallback: 1,
      sshAgentForwarding: 1,
      serialProbes: 1,
      searchQueries: 1,
    });
    watcher.dispose();
  });
});
