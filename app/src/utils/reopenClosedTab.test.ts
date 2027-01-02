import { describe, it, expect, beforeEach, vi } from "vitest";

// #9149: Reopen closed tab brings back every tab kind that can be opened from
// its definition, to the panel and place it closed from (or the active panel
// when that is gone), with its colour and pin. A kind that cannot come back
// is named instead of an older tab being reopened.

vi.mock("@/services/api", () => ({
  sessionForegroundProgram: vi.fn(() => Promise.resolve(null)),
  closeTerminal: vi.fn(() => Promise.resolve()),
  detachPersistentTab: vi.fn(() => Promise.resolve()),
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
}));

import { useAppStore } from "@/store/appStore";
import { layoutState } from "@/test/layoutState";
import { getAllLeaves } from "@/utils/panelTree";
import { CONTEXT_COMMANDS } from "@/services/contextCommands";
import { toast } from "@/components/ui";
import { cannotReopenReason, hasClosedTab, resetClosedTabs } from "@/utils/closedTabStack";
import { reopenLastClosedTab, resetReopenToastBatch, showReopenToast } from "@/utils/reopenTab";
import { reopenClosedTab, reopenPayloadForTab } from "@/utils/closedTabStack";
import type { TerminalTab } from "@/types/terminal";
import { getActionAccelerator } from "@/services/keybindings";

const store = () => useAppStore.getState();
const leaves = () => getAllLeaves(layoutState().rootPanel);
const titlesOf = (panelId: string) =>
  leaves()
    .find((l) => l.id === panelId)!
    .tabs.map((t) => t.title);
const allTabs = (): TerminalTab[] => leaves().flatMap((l) => l.tabs);
const tabTitled = (title: string) => allTabs().find((t) => t.title === title)!;
const panelOf = (tabId: string) => leaves().find((l) => l.tabs.some((t) => t.id === tabId))!.id;

function open(title: string, panelId?: string) {
  return store().addTab(
    title,
    "local",
    { type: "local", config: { shell: "zsh" } },
    { contentType: "terminal", ...(panelId ? { panelId } : {}) }
  );
}

function close(tabId: string) {
  store().closeTab(tabId, panelOf(tabId));
}

/** Split the active panel: `left` keeps a, b, c; `right` holds d, e. */
function twoPanels() {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((t) => open(t));
  const left = leaves()[0].id;
  store().splitPanelWithTab(d, left, left, "right");
  const right = leaves().find((l) => l.id !== left)!.id;
  const e = open("e", right);
  return { left, right, ids: { a, b, c, d, e } };
}

describe("reopen closed tab (#9149)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    resetClosedTabs();
    resetReopenToastBatch();
  });

  it("returns a tab to its own split panel and place, not the active panel", () => {
    const { left, right, ids } = twoPanels();
    // "d" was first of the right-hand panel; the user then clicks into the left one.
    close(ids.d);
    store().setActivePanel(left);
    expect(reopenLastClosedTab()).toBe(true);
    expect(titlesOf(right)).toEqual(["d", "e"]);
    expect(titlesOf(left)).toEqual(["a", "b", "c"]);
  });

  it("the tab menu's item reopens as the shortcut does", () => {
    const ids = ["a", "b"].map((t) => open(t));
    close(ids[0]);
    reopenClosedTab();
    expect(titlesOf(leaves()[0].id)).toEqual(["a", "b"]);
  });

  it("returns a tab to its place in the middle of the strip", () => {
    const ids = ["a", "b", "c"].map((t) => open(t));
    close(ids[1]);
    reopenLastClosedTab();
    expect(titlesOf(leaves()[0].id)).toEqual(["a", "b", "c"]);
  });

  it("restores the tab's colour and pin", () => {
    const ids = ["a", "b", "c"].map((t) => open(t));
    store().setTabPinned(ids[2], true);
    store().setTabColor(ids[2], "#ff0000");
    close(ids[2]);
    reopenLastClosedTab();
    const back = tabTitled("c");
    expect(back.pinned).toBe(true);
    expect(store().tabColors[back.id]).toBe("#ff0000");
    expect(titlesOf(leaves()[0].id)).toEqual(["c", "a", "b"]);
  });

  it("opens in the active panel when the panel it closed from is gone", () => {
    const { left, right, ids } = twoPanels();
    close(ids.e);
    store().removePanel(right);
    expect(leaves().map((l) => l.id)).toEqual([left]);
    // The panel's own tabs came back last-closed-first; "d" is the newest.
    reopenLastClosedTab();
    expect(titlesOf(left)).toEqual(["a", "b", "c", "d"]);
  });

  it("toast Reopen all restores several tabs to their places, in order", () => {
    const info = vi.spyOn(toast, "info");
    const ids = ["a", "b", "c", "d"].map((t) => open(t));
    for (const id of [ids[1], ids[2]]) {
      const tab = allTabs().find((t) => t.id === id)!;
      close(id);
      // The toast's payload is built without the place; the close recorded it.
      showReopenToast(reopenPayloadForTab(tab));
    }
    const opts = info.mock.calls[info.mock.calls.length - 1][1] as {
      action: { onClick: () => void };
    };
    opts.action.onClick();
    expect(titlesOf(leaves()[0].id)).toEqual(["a", "b", "c", "d"]);
    expect(hasClosedTab()).toBe(false);
    info.mockRestore();
  });

  describe("tab kinds besides terminals", () => {
    it("reopens a file editor from its path, never an unsaved buffer", () => {
      open("a");
      store().openEditorTab("/tmp/notes.txt", false);
      const editor = tabTitled("notes.txt");
      close(editor.id);
      expect(reopenLastClosedTab()).toBe(true);
      const back = tabTitled("notes.txt");
      expect(back.contentType).toBe("editor");
      expect(back.editorMeta).toMatchObject({ filePath: "/tmp/notes.txt", isRemote: false });
      expect(back.id).not.toBe(editor.id);
    });

    it("reopens a network tool with its tool and target", () => {
      open("a");
      store().openNetworkDiagnosticTab("ping", "db1");
      const tool = allTabs().find((t) => t.contentType === "network-diagnostic")!;
      close(tool.id);
      reopenLastClosedTab();
      const back = allTabs().find((t) => t.contentType === "network-diagnostic")!;
      expect(back.networkDiagnosticMeta).toMatchObject({ tool: "ping", prefillHost: "db1" });
    });

    it("reopens a file browser and a remote desktop from their connection", () => {
      open("a");
      for (const contentType of ["file-browser", "remote-desktop"] as const) {
        const id = store().addTab(
          contentType,
          "vnc",
          { type: "vnc", config: { host: "h" } },
          { contentType, connectionId: "c1" }
        );
        close(id);
        reopenLastClosedTab();
        const back = tabTitled(contentType);
        expect(back.contentType).toBe(contentType);
        expect(back.connectionId).toBe("c1");
        expect(back.config).toEqual({ type: "vnc", config: { host: "h" } });
      }
    });

    it("reopens Settings", () => {
      open("a");
      store().openSettingsTab();
      close(allTabs().find((t) => t.contentType === "settings")!.id);
      reopenLastClosedTab();
      expect(allTabs().filter((t) => t.contentType === "settings")).toHaveLength(1);
    });

    it("says a kind that cannot come back cannot, instead of reopening an older tab", () => {
      const info = vi.spyOn(toast, "info");
      const older = open("older");
      close(older);
      store().openScratchEditorTab("Output", "output.txt", "captured");
      close(tabTitled("Output").id);
      expect(reopenLastClosedTab()).toBe(false);
      // It says why, and what the next press brings back (#10178).
      expect(info).toHaveBeenCalledWith(
        "“Output” can't be reopened: it had no file to open again",
        expect.objectContaining({
          testId: "reopen-tab-unavailable",
          description: `Press ${getActionAccelerator("reopen-closed-tab")} again to reopen “older”`,
        })
      );
      expect(allTabs().some((t) => t.title === "older")).toBe(false);
      // The next Reopen takes the one before.
      CONTEXT_COMMANDS["reopen-closed-tab"].run();
      expect(allTabs().some((t) => t.title === "older")).toBe(true);
      info.mockRestore();
    });
  });
});

// #10178: the "can't be reopened" toast says why the tab did not come back,
// and what the next press brings back, so reopen does not look broken.
describe("the can't-reopen toast gives the reason and the next step (#10178)", () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    resetClosedTabs();
    resetReopenToastBatch();
  });

  const unreopenable = (tab: Partial<TerminalTab> & Pick<TerminalTab, "contentType">) => ({
    title: "x",
    connectionType: "local" as const,
    config: { type: "local", config: {} },
    ...tab,
  });

  it("says why per kind: no file, a gone session, or nothing to open again", () => {
    const scratch = unreopenable({
      contentType: "editor",
      editorMeta: { filePath: "", isRemote: false, scratch: true },
    });
    expect(cannotReopenReason(scratch)).toBe("it had no file to open again");
    const orphanRemote = unreopenable({
      contentType: "editor",
      editorMeta: { filePath: "/srv/a.txt", isRemote: true },
    });
    expect(cannotReopenReason(orphanRemote)).toBe("the session its file came from is gone");
    expect(cannotReopenReason(unreopenable({ contentType: "connection-editor" }))).toBe(
      "it holds nothing to open again"
    );
  });

  it("names no next step when no older closed tab is left", () => {
    const info = vi.spyOn(toast, "info");
    store().openScratchEditorTab("Output", "output.txt", "captured");
    close(tabTitled("Output").id);
    reopenLastClosedTab();
    expect(info).toHaveBeenCalledWith(
      "“Output” can't be reopened: it had no file to open again",
      expect.objectContaining({ testId: "reopen-tab-unavailable", description: undefined })
    );
    info.mockRestore();
  });

  it("keeps the toast's id and lifetime: no action, the info default", () => {
    const info = vi.spyOn(toast, "info");
    close(open("older"));
    store().openScratchEditorTab("Output", "output.txt", "captured");
    close(tabTitled("Output").id);
    reopenLastClosedTab();
    const opts = info.mock.lastCall![1]!;
    expect(opts.action).toBeUndefined();
    expect(opts.duration).toBeUndefined();
    expect(opts.id).toBeUndefined();
    info.mockRestore();
  });
});
