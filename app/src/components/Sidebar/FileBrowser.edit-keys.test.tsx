/**
 * Delete and Ctrl/Cmd+C, X, V in the file list (#6642).
 *
 * The keys run the same actions as the row menus: copy / cut fill the shared
 * file clipboard, paste goes into the current folder, delete opens the same
 * confirmation. Single and multi-selection both work, and the inline rename
 * keeps its own keys.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT, LOCAL_FILE_ACTIONS_OK } from "@/test/fileBrowserBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { fileListShortcut } from "./fileListShortcut";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { fileListEditKey } from "@/utils/fileBrowserNav";

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      loading: vi.fn(() => "toast-id"),
      progress: vi.fn(() => "toast-id"),
      dismiss: vi.fn(),
    },
  };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn(() => Promise.resolve(vi.fn())),
  }),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/events", () => ({
  onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onLocalDirChanged: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return {
    ...actual,
    getHomeDir: vi.fn(() => Promise.resolve("/home/test")),
  };
});

let backend: FakeBackend;
let container: HTMLDivElement;
let root: Root;

const file = (name: string): FileEntry => ({
  name,
  path: `/home/${name}`,
  isDirectory: false,
  size: 1,
  modified: "",
  permissions: null,
  writable: null,
});

const entries = [file("a.txt"), file("b.txt"), file("c.txt")];

function makeTab(): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Test Tab",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
  };
}

async function renderLocal(listing: FileEntry[] = entries) {
  backend = fakeBackend({
    ...FILE_BROWSER_MOUNT,
    ...LOCAL_FILE_ACTIONS_OK,
    local_list_dir: () => listing,
  });
  const tab = makeTab();
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
  useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-1": "/home" } });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

const row = (name: string) =>
  container.querySelector(`[data-testid="file-row-${name}"]`) as HTMLElement;
const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

async function select(...names: string[]) {
  const [first, ...rest] = names;
  await act(async () => {
    row(first).click();
  });
  for (const name of rest) {
    await act(async () => {
      row(name).dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
  }
}

/** Press `key` on `target`; returns whether the list claimed it (preventDefault). */
async function press(target: HTMLElement, key: string, mods: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  await act(async () => {
    target.dispatchEvent(event);
  });
  await flushAsync();
  return event.defaultPrevented;
}

const clipboardNames = () => currentFileBrowsersView().clipboard?.entries.map((e) => e.name);

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("fileListEditKey (#6642)", () => {
  const ev = (
    key: string,
    mods: Partial<Record<"ctrl" | "meta" | "shift" | "alt", boolean>> = {}
  ) =>
    fileListEditKey({
      key,
      ctrlKey: !!mods.ctrl,
      metaKey: !!mods.meta,
      shiftKey: !!mods.shift,
      altKey: !!mods.alt,
    });

  it("maps Ctrl/Cmd+C, X, V and both delete keys", () => {
    expect(ev("c", { ctrl: true })).toBe("copy");
    expect(ev("C", { meta: true })).toBe("copy");
    expect(ev("x", { meta: true })).toBe("cut");
    expect(ev("v", { ctrl: true })).toBe("paste");
    expect(ev("Delete")).toBe("delete");
    expect(ev("Backspace", { meta: true })).toBe("delete");
  });

  it("maps Shift+Delete and Ctrl/Cmd+Alt+Backspace to a permanent delete (#8802)", () => {
    expect(ev("Delete", { shift: true })).toBe("deletePermanently");
    expect(ev("Backspace", { meta: true, alt: true })).toBe("deletePermanently");
    expect(ev("Backspace", { ctrl: true, alt: true })).toBe("deletePermanently");
    expect(ev("Backspace", { alt: true })).toBeNull();
    expect(ev("Delete", { alt: true })).toBeNull();
  });

  it("leaves plain Backspace, letters and Shift/Alt variants alone", () => {
    expect(ev("Backspace")).toBeNull();
    expect(ev("c")).toBeNull();
    expect(ev("c", { ctrl: true, shift: true })).toBeNull();
    expect(ev("v", { meta: true, alt: true })).toBeNull();
    expect(ev("Delete", { ctrl: true })).toBeNull();
    expect(ev("a", { ctrl: true })).toBeNull();
  });
});

describe("FileBrowser — Delete and Ctrl/Cmd+C, X, V (#6642)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("Ctrl+C copies the single selected row", async () => {
    await renderLocal();
    await select("a.txt");
    expect(await press(row("a.txt"), "c", { ctrlKey: true })).toBe(true);
    expect(clipboardNames()).toEqual(["a.txt"]);
    expect(currentFileBrowsersView().clipboard?.operation).toBe("copy");
  });

  it("Cmd+C copies every selected row", async () => {
    await renderLocal();
    await select("a.txt", "c.txt");
    await press(row("c.txt"), "c", { metaKey: true });
    expect(clipboardNames()).toEqual(["a.txt", "c.txt"]);
    expect(currentFileBrowsersView().clipboard?.operation).toBe("copy");
  });

  it("Ctrl/Cmd+X cuts the single or multi-selection", async () => {
    await renderLocal();
    await select("b.txt");
    await press(row("b.txt"), "x", { ctrlKey: true });
    expect(clipboardNames()).toEqual(["b.txt"]);
    expect(currentFileBrowsersView().clipboard?.operation).toBe("cut");

    await select("a.txt", "b.txt");
    await press(row("b.txt"), "x", { metaKey: true });
    expect(clipboardNames()).toEqual(["a.txt", "b.txt"]);
    expect(currentFileBrowsersView().clipboard?.operation).toBe("cut");
  });

  it("Ctrl/Cmd+V pastes into the current folder", async () => {
    await renderLocal([file("a.txt"), { ...file("docs"), isDirectory: true }]);
    useAppStore.getState().setFileClipboard({
      entries: [{ ...file("x.txt"), path: "/src/x.txt" }],
      operation: "copy",
      sourceMode: "local",
      sourcePath: "/src",
    });
    await flushAsync();
    await select("a.txt");
    expect(await press(row("a.txt"), "v", { metaKey: true })).toBe(true);
    expect(backend.callsTo("local_copy_start")).toEqual([
      { srcPath: "/src/x.txt", destPath: "/home/x.txt", overwrite: false },
    ]);
  });

  it("Ctrl+V with an empty clipboard does nothing", async () => {
    await renderLocal();
    await select("a.txt");
    expect(await press(row("a.txt"), "v", { ctrlKey: true })).toBe(false);
    expect(backend.callsTo("local_copy_start")).toEqual([]);
  });

  it("Delete moves the local row to the Trash without asking (#8802)", async () => {
    await renderLocal();
    await select("b.txt");
    expect(await press(row("b.txt"), "Delete")).toBe(true);
    await flushAsync();
    expect(q("confirm-delete-dialog")).toBeNull();
    expect(backend.callsTo("local_move_to_trash")).toEqual([{ path: "/home/b.txt" }]);
    expect(backend.callsTo("local_delete")).toEqual([]);
  });

  it("Shift+Delete asks for the single row's permanent delete and deletes on confirm", async () => {
    await renderLocal();
    await select("b.txt");
    expect(await press(row("b.txt"), "Delete", { shiftKey: true })).toBe(true);
    expect(q("confirm-delete-dialog")?.textContent).toContain("Permanently delete “b.txt”?");
    expect(q("confirm-delete-dialog")?.textContent).toContain(
      "It skips the Trash, so this cannot be undone."
    );
    expect(backend.callsTo("local_delete")).toEqual([]);
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();
    expect(backend.callsTo("local_delete")).toHaveLength(1);
    expect(backend.callsTo("local_delete")[0]).toMatchObject({ path: "/home/b.txt" });
    expect(backend.callsTo("local_move_to_trash")).toEqual([]);
  });

  it("Cmd+Backspace moves the multi-selection to the Trash", async () => {
    await renderLocal();
    await select("a.txt", "c.txt");
    expect(await press(row("c.txt"), "Backspace", { metaKey: true })).toBe(true);
    await flushAsync();
    const paths = backend.callsTo("local_move_to_trash").map((c) => c.path);
    expect(paths.sort()).toEqual(["/home/a.txt", "/home/c.txt"]);
  });

  it("Cmd+Alt+Backspace deletes the multi-selection permanently after one confirmation", async () => {
    await renderLocal();
    await select("a.txt", "c.txt");
    expect(await press(row("c.txt"), "Backspace", { metaKey: true, altKey: true })).toBe(true);
    expect(document.body.textContent).toContain("Permanently delete 2 items?");
    await act(async () => {
      q("confirm-delete-confirm").click();
    });
    await flushAsync();
    const paths = backend.callsTo("local_delete").map((c) => (c as { path: string }).path);
    expect(paths.sort()).toEqual(["/home/a.txt", "/home/c.txt"]);
  });

  it("plain Backspace still goes up a folder, not delete", async () => {
    await renderLocal();
    await select("a.txt");
    await press(row("a.txt"), "Backspace");
    expect(document.body.textContent).not.toContain('Delete file "a.txt"?');
    expect(backend.callsTo("local_delete")).toEqual([]);
  });

  it("acts on the cursor's row without a selection, like the Transfer panes (#7911)", async () => {
    await renderLocal();
    // Nothing selected: the cursor sits on the first row.
    expect(await press(row("a.txt"), "Delete", { shiftKey: true })).toBe(true);
    expect(document.body.textContent).toContain("Permanently delete “a.txt”");
  });

  it("hides Paste from the row menu while there is nothing to paste (#8933)", async () => {
    await renderLocal();
    await select("a.txt");
    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(q("context-file-copy")).toBeTruthy();
    expect(document.querySelector('[data-testid="context-file-paste"]')).toBeNull();
  });

  it("leaves the keys to the inline rename input", async () => {
    await renderLocal();
    await select("a.txt");
    await press(row("a.txt"), "F2");
    const input = q("file-row-rename-input");
    expect(input).toBeTruthy();
    await press(input, "Delete");
    await press(input, "c", { ctrlKey: true });
    await press(input, "x", { metaKey: true });
    expect(document.body.textContent).not.toContain("Delete file");
    expect(currentFileBrowsersView().clipboard).toBeNull();
  });

  it("shows the keys in the row menu", async () => {
    await renderLocal();
    await select("a.txt");
    // Paste shows only with something to paste (#8933).
    await press(row("a.txt"), "c", { ctrlKey: true });
    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    expect(q("context-file-copy").textContent).toContain(fileListShortcut("copy"));
    expect(q("context-file-cut").textContent).toContain(fileListShortcut("cut"));
    expect(q("context-file-paste").textContent).toContain(fileListShortcut("paste"));
    expect(q("context-file-delete").textContent).toContain(fileListShortcut("delete"));
    expect(q("context-file-delete").textContent).toContain("Move to Trash");
    expect(q("context-file-delete-permanently").textContent).toContain(
      fileListShortcut("deletePermanently")
    );
  });

  it("announces the keys on the row", async () => {
    await renderLocal();
    const shortcuts = row("a.txt").getAttribute("aria-keyshortcuts") ?? "";
    expect(shortcuts).toContain("Delete");
    expect(shortcuts).toMatch(/(Control|Meta)\+C/);
    expect(shortcuts).toMatch(/(Control|Meta)\+V/);
  });
});
