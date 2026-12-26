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
import { hasClosedTab, resetClosedTabs } from "@/utils/closedTabStack";
import { reopenLastClosedTab, resetReopenToastBatch, showReopenToast } from "@/utils/reopenTab";
import { reopenClosedTab, reopenPayloadForTab } from "@/utils/closedTabStack";
import type { TerminalTab } from "@/types/terminal";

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
      expect(info).toHaveBeenCalledWith("“Output” can't be reopened", expect.anything());
      expect(allTabs().some((t) => t.title === "older")).toBe(false);
      // The next Reopen takes the one before.
      CONTEXT_COMMANDS["reopen-closed-tab"].run();
      expect(allTabs().some((t) => t.title === "older")).toBe(true);
      info.mockRestore();
    });
  });
});
