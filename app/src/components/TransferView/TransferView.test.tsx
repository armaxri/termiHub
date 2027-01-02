/**
 * Dual-pane transfer view (#3558): local and remote listings side by
 * side, copy via buttons / F5 / drag between panes (through the transfer engine),
 * keyboard navigation, and the remote session's transfer queue rows with
 * their controls. Name clashes: TransferView.conflict.test.tsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { tooltipOf } from "@/test/tooltip";
import { act, type ComponentProps } from "react";
import { createRoot, Root } from "react-dom/client";
import type * as DndCore from "@dnd-kit/core";
import type { FileEntry } from "@/types/connection";
import type { TransferEntry } from "@/types/transfer";

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  sessionListFiles: vi.fn(),
  sessionSupportsTransferQueue: vi.fn(),
}));
vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});

const platform = vi.hoisted(() => ({ mac: false }));
vi.mock("@/utils/platform", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/platform")>();
  return { ...actual, isMac: () => platform.mac || actual.isMac() };
});

const engine = vi.hoisted(() => ({
  copyBetweenPanes: vi.fn(),
  probeKeepsRawNames: vi.fn(async () => false),
}));
vi.mock("@/services/paneTransfer", () => engine);

const transfers = vi.hoisted(() => ({ queue: {} as Record<string, TransferEntry> }));
vi.mock("@/store/useProjectedTransfers", () => ({
  useProjectedTransfers: () => ({ queue: transfers.queue }),
}));
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({ remoteAgents: [] }),
}));
const controls = vi.hoisted(() => ({
  handlePause: vi.fn(),
  handleResume: vi.fn(),
  handleCancel: vi.fn(),
  handleRetry: vi.fn(),
}));
vi.mock("@/hooks/useTransferControls", () => ({ useTransferControls: () => controls }));
vi.mock("@/utils/frontendLog", () => ({ frontendLog: vi.fn(), frontendDurableInfo: vi.fn() }));
const bookmarksApi = vi.hoisted(() => ({
  listFileBookmarks: vi.fn(),
  addFileBookmark: vi.fn(),
  renameFileBookmark: vi.fn(),
  removeFileBookmark: vi.fn(),
  onFileBookmarksRekeyed: vi.fn(() => Promise.resolve(() => {})),
}));
vi.mock("@/services/fileBookmarksApi", () => bookmarksApi);

let dndProps: ComponentProps<typeof DndCore.DndContext> | null = null;
vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof DndCore>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: ComponentProps<typeof actual.DndContext>) => {
      dndProps = props;
      return <actual.DndContext {...props} />;
    },
  };
});

import { toast, TooltipProvider, type ToastFailure } from "@/components/ui";
import type { PaneCopyRequest } from "@/services/paneTransfer";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";

// The pane rows are virtualized (#6643): give the list a viewport under jsdom.
setupVirtualListSizing({
  listClass: "transfer-pane__list",
  innerClass: "transfer-pane__list-inner",
  height: 600,
});
import { useAppStore } from "@/store/appStore";
import { useFileBookmarksStore } from "@/store/fileBookmarksStore";
import type { FileBookmark } from "@/types/fileBookmark";
import type { TabContent, TransferViewMeta } from "@/types/terminal";
import { TransferView } from "./TransferView";
import { registerTerminalFileDropTarget } from "@/components/FileList";
import { offReasonOf } from "@/test/offReason";

let container: HTMLDivElement;
let root: Root;

function entry(path: string, isDirectory = false): FileEntry {
  return {
    name: path.split("/").pop()!,
    path,
    isDirectory,
    size: 10,
    modified: "",
    permissions: null,
    writable: null,
  };
}

const LOCAL: Record<string, FileEntry[]> = {
  "/home/me": [entry("/home/me/docs", true), entry("/home/me/a.txt"), entry("/home/me/b.txt")],
  "/home/me/docs": [entry("/home/me/docs/inner.md")],
  "/home": [entry("/home/me", true)],
};
const REMOTE: Record<string, FileEntry[]> = {
  "~": [entry("/srv/app/a.txt"), entry("/srv/app/logs", true)],
  "/srv/app": [entry("/srv/app/a.txt"), entry("/srv/app/logs", true)],
};

function q(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(meta: TransferViewMeta) {
  await act(async () => {
    root.render(
      <TooltipProvider>
        <TransferView meta={meta} isVisible={true} />
      </TooltipProvider>
    );
  });
  await flush();
}

function key(el: HTMLElement, k: string, init: KeyboardEventInit = {}) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, ...init }));
  });
}

async function click(testId: string, init: MouseEventInit = {}) {
  const el = q(testId) as HTMLElement;
  expect(el).not.toBeNull();
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
  await flush();
}

const sshTab = {
  id: "tab-ssh",
  sessionId: "s1",
  title: "prod",
  connectionType: "ssh",
  contentType: "terminal",
  config: { type: "ssh", config: { host: "prod" } },
} as TabContent;

beforeEach(() => {
  vi.clearAllMocks();
  dndProps = null;
  transfers.queue = {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  api.getHomeDir.mockResolvedValue("/home/me");
  api.localListDir.mockImplementation(async (p: string) => LOCAL[p] ?? []);
  api.sessionListFiles.mockImplementation(async (_s: string, p: string) => REMOTE[p] ?? []);
  api.sessionSupportsTransferQueue.mockResolvedValue(true);
  engine.copyBetweenPanes.mockResolvedValue(true);
  bookmarksApi.listFileBookmarks.mockResolvedValue([]);
  useFileBookmarksStore.setState({ bookmarks: [], loaded: true });
  useAppStore.setState({
    tabContent: { [sshTab.id]: sshTab },
    connectionTypes: [
      { typeId: "ssh", capabilities: { fileBrowser: true } },
    ] as unknown as ReturnType<typeof useAppStore.getState>["connectionTypes"],
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

describe("TransferView", () => {
  it("lists the local home and the remote session side by side", async () => {
    await render({ remoteTabId: "tab-ssh" });
    expect(q("transfer-pane-local-row-a.txt")).not.toBeNull();
    expect(api.sessionListFiles).toHaveBeenCalledWith("s1", "~");
    // The remote `~` resolves to the listed directory.
    expect(tooltipOf(q("transfer-pane-remote-path-copy"))).toBe("Copy path\n/srv/app");
    expect(q("transfer-pane-remote-row-logs")).not.toBeNull();
  });

  it("asks for a remote when none is attached", async () => {
    await render({ remoteTabId: null });
    expect(q("transfer-view-no-remote")?.textContent).toContain("Choose a remote");
    expect(api.sessionListFiles).not.toHaveBeenCalled();
    expect(q("transfer-view-copy-to-remote")?.getAttribute("aria-disabled")).toBe("true");
    // The stacked layout's labels name the target pane (transfer-1, #7524).
    expect(q("transfer-view-copy-to-remote")!.textContent).toBe("Copy to remote");
    expect(q("transfer-view-copy-to-local")!.textContent).toBe("Copy to local");
  });

  it("says why each arrow is off, as its description and its tooltip (#7547, #9023)", async () => {
    await render({ remoteTabId: null });
    const toRemote = q("transfer-view-copy-to-remote") as HTMLButtonElement;
    const toLocal = q("transfer-view-copy-to-local") as HTMLButtonElement;
    // Off with a reason: still a focusable button, named for what it does.
    expect(toLocal.disabled).toBe(false);
    expect(toRemote.getAttribute("aria-label")).toBe(
      "Copy selected local items to the remote folder"
    );
    expect(offReasonOf(toRemote)).toBe("Choose a remote connection first");
    expect(offReasonOf(toLocal)).toBe("Choose a remote connection first");
    // Keyboard focus on the button itself opens the reason's tooltip.
    act(() => {
      toRemote.focus();
    });
    expect(document.activeElement).toBe(toRemote);
    expect(document.querySelector(".ui-tooltip__content")?.textContent).toContain(
      "Choose a remote connection first"
    );
  });

  it("asks for a selection once the remote is there, and names the arrow when on", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const toRemote = q("transfer-view-copy-to-remote") as HTMLButtonElement;
    expect(offReasonOf(toRemote)).toBe("Select items in the local pane first");
    expect(offReasonOf(q("transfer-view-copy-to-local"))).toBe(
      "Select items in the remote pane first"
    );
    await click("transfer-pane-local-row-a.txt");
    expect(offReasonOf(toRemote)).toBeNull();
    expect(toRemote.getAttribute("aria-disabled")).toBeNull();
    expect(toRemote.getAttribute("aria-label")).toBe("Copy a.txt to /srv/app");
  });

  it("names the count and the destination folder in the arrow (#9291)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const toRemote = q("transfer-view-copy-to-remote") as HTMLButtonElement;
    const toLocal = q("transfer-view-copy-to-local") as HTMLButtonElement;
    // One item: its name and the remote folder, in the name and the tooltip.
    await click("transfer-pane-local-row-a.txt");
    expect(toRemote.getAttribute("aria-label")).toBe("Copy a.txt to /srv/app");
    act(() => {
      toRemote.focus();
    });
    expect(document.querySelector(".ui-tooltip__content")?.textContent).toContain(
      "Copy a.txt to /srv/app (F5)"
    );
    // The stacked layout's label gives the count and the target pane.
    expect(toRemote.textContent).toBe("Copy 1 to remote");
    // Several items: the count.
    await click("transfer-pane-local-row-b.txt", { ctrlKey: true });
    expect(toRemote.getAttribute("aria-label")).toBe("Copy 2 items to /srv/app");
    expect(toRemote.textContent).toBe("Copy 2 to remote");
    // The other way names the local folder.
    await click("transfer-pane-remote-row-a.txt");
    expect(toLocal.getAttribute("aria-label")).toBe("Copy a.txt to /home/me");
  });

  it("draws a live arrow as the primary and an off one as the flat secondary (#9291)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const toRemote = q("transfer-view-copy-to-remote") as HTMLButtonElement;
    expect(toRemote.classList.contains("ui-btn--secondary")).toBe(true);
    expect(toRemote.classList.contains("ui-btn--primary")).toBe(false);
    await click("transfer-pane-local-row-a.txt");
    expect(toRemote.classList.contains("ui-btn--primary")).toBe(true);
    expect(toRemote.classList.contains("ui-btn--secondary")).toBe(false);
    // The other arrow, with nothing selected in its pane, stays off.
    const toLocal = q("transfer-view-copy-to-local") as HTMLButtonElement;
    expect(toLocal.classList.contains("ui-btn--secondary")).toBe(true);
  });

  it("says why F5 copied nothing, in the arrow's words, without a toast (#9291)", async () => {
    const info = vi.spyOn(toast, "info");
    await render({ remoteTabId: null });
    const list = q("transfer-pane-local-list") as HTMLElement;
    const status = q("transfer-pane-local-copy-refusal") as HTMLElement;
    // Mounted empty, a polite live region, so it is announced as it fills.
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("");
    list.focus();
    key(list, "F5");
    await flush();
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    expect(status.textContent).toBe("Choose a remote connection first");
    expect(status.textContent).toBe(offReasonOf(q("transfer-view-copy-to-remote")));
    expect(info).not.toHaveBeenCalled();
    // A new selection clears it.
    await click("transfer-pane-local-row-b.txt");
    expect(q("transfer-pane-local-copy-refusal")!.textContent).toBe("");
  });

  it("copies the local selection to the remote folder", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await click("transfer-pane-local-row-b.txt");
    await click("transfer-view-copy-to-remote");
    expect(engine.copyBetweenPanes).toHaveBeenCalledWith({
      from: "local",
      entries: [LOCAL["/home/me"][2]],
      destDir: "/srv/app",
      remote: { sessionId: "s1", queueCapable: true, rawNames: false },
      batch: expect.any(Object),
    });
    // The destination is re-listed once the copy finished.
    expect(api.sessionListFiles).toHaveBeenLastCalledWith("s1", "/srv/app");
  });

  it("uploads names that are not valid UTF-8 by their bytes onto an agent host (#7853)", async () => {
    engine.probeKeepsRawNames.mockResolvedValueOnce(true);
    // The virtualized panes' known flushSync warning (#3897) would push this
    // file over its console budget; anything else still reaches the console.
    const error = console.error;
    const quiet = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (!String(args[0]).includes("flushSync was called")) error(...args);
    });
    try {
      await render({ remoteTabId: "tab-ssh" });
      await click("transfer-pane-local-row-b.txt");
      await click("transfer-view-copy-to-remote");
      expect(engine.probeKeepsRawNames).toHaveBeenCalledWith("s1");
      expect(engine.copyBetweenPanes).toHaveBeenCalledWith(
        expect.objectContaining({
          remote: { sessionId: "s1", queueCapable: true, rawNames: true },
        })
      );
    } finally {
      quiet.mockRestore();
    }
  });

  it("navigates and copies from the keyboard", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const list = q("transfer-pane-local-list") as HTMLElement;
    list.focus();
    // Enter on the first row (the docs folder) opens it.
    key(list, "Enter");
    await flush();
    expect(api.localListDir).toHaveBeenLastCalledWith("/home/me/docs");
    expect(q("transfer-pane-local-row-inner.md")).not.toBeNull();
    // Backspace goes back up.
    key(list, "Backspace");
    await flush();
    expect(api.localListDir).toHaveBeenLastCalledWith("/home/me");
    // ArrowDown ×2 selects b.txt; F5 copies it to the remote pane.
    key(list, "ArrowDown");
    key(list, "ArrowDown");
    const option = q("transfer-pane-local-row-b.txt") as HTMLElement;
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(option.getAttribute("tabindex")).toBe("0");
    key(list, "F5");
    await flush();
    expect(engine.copyBetweenPanes).toHaveBeenCalledWith(
      expect.objectContaining({ from: "local", entries: [LOCAL["/home/me"][2]] })
    );
  });

  it("copies a selection as one batch: a failure stops it, Continue copies the rest (#9134)", async () => {
    // The remote folder is empty, so no name asks the conflict question.
    api.sessionListFiles.mockResolvedValue([]);
    const failure = vi.spyOn(toast, "failure").mockReturnValue("t");
    const warning = vi.spyOn(toast, "warning").mockReturnValue("t");
    vi.spyOn(toast, "loading").mockReturnValue("t");
    engine.copyBetweenPanes.mockImplementation(async (request: PaneCopyRequest) => {
      for (const e of request.entries) {
        await request.batch!.run(e.name, async () => {
          if (e.name === "a.txt") throw new Error("permission denied");
          return true;
        });
      }
      return true;
    });
    await render({ remoteTabId: "tab-ssh" });
    const list = q("transfer-pane-local-list") as HTMLElement;
    list.focus();
    key(list, "a", { code: "KeyA", ctrlKey: true });
    await click("transfer-view-copy-to-remote");
    await flush();
    // docs copied, a.txt failed, b.txt not tried: one interruption says so.
    expect(failure).toHaveBeenCalledTimes(1);
    const interruption = failure.mock.calls[0][0] as ToastFailure;
    expect(interruption.title).toBe("Couldn't copy “a.txt”");
    expect(interruption.next).toContain("Not tried yet: “b.txt”.");
    const calls = engine.copyBetweenPanes.mock.calls.length;
    await act(async () => interruption.action!.onClick());
    await flush();
    // Continue copies only b.txt, in the same batch, and counts the failure.
    const continued = engine.copyBetweenPanes.mock.calls.slice(calls);
    expect(continued.map((c) => (c[0] as PaneCopyRequest).entries.map((e) => e.name))).toEqual([
      ["b.txt"],
    ]);
    expect(warning).toHaveBeenCalledWith("Copied 2 of 3 items to ~", {
      description: "1 failed: “a.txt”.",
      action: expect.objectContaining({ label: "Try again" }),
    });
    // Try again (#10182) copies only the failed a.txt, in a new batch.
    const summary = warning.mock.calls[0][1] as { action: { onClick: () => void } };
    const before = engine.copyBetweenPanes.mock.calls.length;
    await act(async () => summary.action.onClick());
    await flush();
    const again = engine.copyBetweenPanes.mock.calls
      .slice(before)
      .map((c) => c[0] as PaneCopyRequest);
    expect(again.map((r) => r.entries.map((e) => e.name))).toEqual([["a.txt"]]);
    expect(again[0].batch).not.toBe((continued[0][0] as PaneCopyRequest).batch);
  });

  it("selects all by the physical A key on a non-QWERTY layout (#4374)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const list = q("transfer-pane-local-list") as HTMLElement;
    list.focus();
    // Russian layout: the physical A key produces "ф", but code stays KeyA.
    key(list, "ф", { code: "KeyA", ctrlKey: true });
    for (const name of ["docs", "a.txt", "b.txt"]) {
      expect(q(`transfer-pane-local-row-${name}`)?.getAttribute("aria-selected")).toBe("true");
    }
  });

  it("does not select all when a layout maps 'a' onto another physical key", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const list = q("transfer-pane-local-list") as HTMLElement;
    list.focus();
    // AZERTY: the physical Q key produces "a" — not the Select All position.
    key(list, "a", { code: "KeyQ", ctrlKey: true });
    expect(q("transfer-pane-local-row-b.txt")?.getAttribute("aria-selected")).not.toBe("true");
  });

  it("copies rows dropped onto the other pane", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const dragged = [REMOTE["/srv/app"][1]];
    await act(async () => {
      dndProps?.onDragEnd?.({
        active: { data: { current: { type: "file-entries", origin: "remote", entries: dragged } } },
        over: { data: { current: { type: "file-dest", origin: "local", destDir: "/home/me" } } },
      } as unknown as DndCore.DragEndEvent);
    });
    await flush();
    expect(engine.copyBetweenPanes).toHaveBeenCalledWith(
      expect.objectContaining({ from: "remote", entries: dragged, destDir: "/home/me" })
    );
  });

  it("copies into a folder row it is dropped on, checking that folder for clashes (#6643)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const dragged = [REMOTE["/srv/app"][0]]; // a.txt — clashes in /home/me, not in docs
    await act(async () => {
      dndProps?.onDragEnd?.({
        active: { data: { current: { type: "file-entries", origin: "remote", entries: dragged } } },
        over: {
          data: { current: { type: "file-dest", origin: "local", destDir: "/home/me/docs" } },
        },
      } as unknown as DndCore.DragEndEvent);
    });
    await flush();
    expect(api.localListDir).toHaveBeenCalledWith("/home/me/docs");
    expect(engine.copyBetweenPanes).toHaveBeenCalledWith(
      expect.objectContaining({ from: "remote", entries: dragged, destDir: "/home/me/docs" })
    );
  });

  it("types a pane row's path into its own host's terminal, and refuses another (#8932)", async () => {
    await render({ remoteTabId: "tab-ssh" });
    const insert = vi.fn(() => Promise.resolve());
    const element = document.createElement("div");
    element.getBoundingClientRect = () => new DOMRect(500, 0, 300, 300);
    const host = { kind: "session", sessionId: "s1" } as const;
    let unregister = registerTerminalFileDropTarget({ element, title: "box", host, insert });
    const dragOnto = async (origin: string, entries: FileEntry[]) => {
      const active = { data: { current: { type: "file-entries", origin, entries } } };
      await act(async () => {
        dndProps?.onDragStart?.({ active } as unknown as DndCore.DragStartEvent);
      });
      await act(async () => {
        window.dispatchEvent(new MouseEvent("pointermove", { clientX: 600, clientY: 100 }));
      });
      await act(async () => {
        dndProps?.onDragEnd?.({ active, over: null } as unknown as DndCore.DragEndEvent);
      });
    };
    try {
      await dragOnto("remote", [REMOTE["/srv/app"][0]]);
      expect(insert).toHaveBeenCalledWith("'/srv/app/a.txt'");
      // This computer's rows are refused on the remote host's terminal.
      insert.mockClear();
      await dragOnto("local", [LOCAL["/home/me"][1]]);
      expect(insert).not.toHaveBeenCalled();
      // And a local shell takes them.
      unregister();
      unregister = registerTerminalFileDropTarget({
        element,
        title: "zsh",
        host: { kind: "local" },
        insert,
      });
      await dragOnto("local", [LOCAL["/home/me"][1]]);
      expect(insert).toHaveBeenCalledWith("'/home/me/a.txt'");
      expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("ignores a drop back onto the pane the rows came from", async () => {
    await render({ remoteTabId: "tab-ssh" });
    await act(async () => {
      dndProps?.onDragEnd?.({
        active: {
          data: {
            current: { type: "file-entries", origin: "local", entries: [LOCAL["/home/me"][1]] },
          },
        },
        over: { data: { current: { type: "file-dest", origin: "local", destDir: "/home/me" } } },
      } as unknown as DndCore.DragEndEvent);
    });
    expect(engine.copyBetweenPanes).not.toHaveBeenCalled();
  });

  it("leaves the session's transfers to the docked Transfers panel (#8806)", async () => {
    transfers.queue = {
      t1: {
        id: "t1",
        sessionId: "s1",
        direction: "upload",
        name: "big.iso",
        state: "active",
        transferred: 5,
        totalBytes: 10,
        percent: 50,
        speedBytesPerSec: null,
        etaSeconds: null,
        updatedAt: 0,
      },
      t2: {
        id: "t2",
        sessionId: "other",
        direction: "upload",
        name: "elsewhere",
        state: "active",
        transferred: 0,
        totalBytes: null,
        percent: null,
        speedBytesPerSec: null,
        etaSeconds: null,
        updatedAt: 0,
      },
    };
    await render({ remoteTabId: "tab-ssh" });
    // #8806: the docked Transfers panel is the one place transfers are
    // listed; the view no longer repeats its rows in a strip of its own.
    expect(q("transfer-view-transfers")).toBeNull();
    expect(q("transfer-view")?.textContent).not.toContain("big.iso");
  });

  describe("bookmarks (#3562)", () => {
    const mark = (id: string, scope: string, path: string): FileBookmark => ({
      id,
      scope,
      path,
      name: id,
      createdAt: "2026-09-26T00:00:00Z",
    });

    // Bookmarks is a sub-menu of the pane's "…" menu, as in the sidebar (#8315).
    async function openBookmarks(side: "local" | "remote") {
      const trigger = (await findFileBrowserAction(
        `transfer-pane-${side}-bookmarks`,
        `transfer-pane-${side}`
      )) as HTMLElement;
      expect(trigger).not.toBeNull();
      await act(async () => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      });
      for (let i = 0; i < 20 && !q("file-bookmarks-menu"); i++) await flush();
      expect(q("file-bookmarks-menu")).not.toBeNull();
    }

    async function pick(testId: string) {
      const el = q(testId) as HTMLElement;
      expect(el).not.toBeNull();
      await act(async () => {
        el.click();
      });
      await flush();
    }

    beforeEach(() => {
      useAppStore.setState({ tabContent: { [sshTab.id]: { ...sshTab, connectionId: "c1" } } });
      useFileBookmarksStore.setState({
        bookmarks: [
          mark("docs", "local", "/home/me/docs"),
          mark("logs", "connection:c1", "/srv/app/logs"),
          mark("other", "connection:c2", "/etc"),
        ],
        loaded: true,
      });
    });

    it("the local pane lists the local bookmarks and jumps to one", async () => {
      await render({ remoteTabId: "tab-ssh" });
      await openBookmarks("local");
      expect(q("file-bookmark-item-logs")).toBeNull();
      await pick("file-bookmark-item-docs");
      expect(api.localListDir).toHaveBeenLastCalledWith("/home/me/docs");
      expect(tooltipOf(q("transfer-pane-local-path-copy"))).toBe("Copy path\n/home/me/docs");
    });

    it("the remote pane lists the remote connection's bookmarks and jumps to one", async () => {
      await render({ remoteTabId: "tab-ssh" });
      await openBookmarks("remote");
      expect(q("file-bookmark-item-docs")).toBeNull();
      expect(q("file-bookmark-item-other")).toBeNull();
      await pick("file-bookmark-item-logs");
      expect(api.sessionListFiles).toHaveBeenLastCalledWith("s1", "/srv/app/logs");
    });

    it("bookmarks the remote folder in the remote connection's scope", async () => {
      bookmarksApi.addFileBookmark.mockResolvedValue(mark("new", "connection:c1", "/srv/app"));
      useFileBookmarksStore.setState({ bookmarks: [], loaded: true });
      await render({ remoteTabId: "tab-ssh" });
      await openBookmarks("remote");
      await pick("file-bookmarks-add");
      expect(bookmarksApi.addFileBookmark).toHaveBeenCalledWith(
        "connection:c1",
        "/srv/app",
        undefined
      );
    });

    it("hides the remote pane's bookmarks until a remote is chosen", async () => {
      await render({ remoteTabId: null });
      expect(
        await findFileBrowserAction("transfer-pane-remote-bookmarks", "transfer-pane-remote")
      ).toBeNull();
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      await flush();
      expect(
        await findFileBrowserAction("transfer-pane-local-bookmarks", "transfer-pane-local")
      ).not.toBeNull();
    });
  });
});
