/**
 * Tests for downloading a folder or several entries (#8801).
 *
 * "Download… (N items)" and a folder's own "Download…" ask once for a target
 * folder, then copy each entry into it as its own transfer (here the local
 * `local_copy_start`, which copies a folder recursively). Names already there
 * are asked about in one batch question, as for an upload (#6521). A single
 * file keeps its Save-as dialog.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import type { InvokeArgs } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

// The Save-as dialog of a single file, and the folder picker of a folder or
// several entries.
const saveMock = vi.fn((): Promise<string | null> => Promise.resolve("/downloads/out"));
const openMock = vi.fn(
  (_options: unknown): Promise<string | null> => Promise.resolve("/downloads")
);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: () => saveMock(),
  open: (options: unknown) => openMock(options),
}));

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

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

const entries = [
  { name: "a.txt", path: "/home/a.txt", isDirectory: false, size: 1, modified: "" },
  { name: "sub", path: "/home/sub", isDirectory: true, size: 0, modified: "" },
  { name: "b.txt", path: "/home/b.txt", isDirectory: false, size: 1, modified: "" },
];

function makeTab(overrides: Partial<TerminalTab>): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Test Tab",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

function setActiveTab(tab: TerminalTab) {
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

async function renderLocal() {
  setActiveTab(makeTab({ connectionType: "local", config: { type: "local", config: {} } }));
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

function row(name: string): HTMLElement {
  return container.querySelector(`[data-testid="file-row-${name}"]`) as HTMLElement;
}

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;

/** The `srcPath → destPath` of an invoke args payload, tolerating its union type. */
function copyOf(args?: InvokeArgs): string {
  const a = (args ?? {}) as Record<string, unknown>;
  return `${String(a.srcPath)} -> ${String(a.destPath)}`;
}

const copies = () =>
  mockedInvoke.mock.calls
    .filter(([cmd]) => cmd === "local_copy_start")
    .map(([, args]) => copyOf(args))
    .sort();

/** Answer the listing of the browsed folder and of the picked target folder. */
function listings(target: typeof entries = []) {
  mockedInvoke.mockImplementation((cmd: string, args?: InvokeArgs) => {
    if (cmd === "local_list_dir") {
      const path = (args as Record<string, unknown> | undefined)?.path;
      return Promise.resolve(path === "/downloads" ? target : entries);
    }
    return Promise.resolve(undefined);
  });
}

async function selectAndDownload(names: string[]) {
  await act(async () => {
    row(names[0]).click();
  });
  for (const name of names.slice(1)) {
    await act(async () => {
      row(name).dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
  }
  await act(async () => {
    row(names[names.length - 1]).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await act(async () => {
    q("multi-select-download").click();
  });
  await flushAsync();
  await flushAsync();
}

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser — multi-download", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    saveMock.mockClear();
    saveMock.mockImplementation(() => Promise.resolve("/downloads/out"));
    openMock.mockClear();
    openMock.mockImplementation(() => Promise.resolve("/downloads"));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("asks once for a target folder and copies every selected entry into it", async () => {
    listings();
    await renderLocal();
    await selectAndDownload(["a.txt", "sub", "b.txt"]);

    // One folder picker for all three, never a Save-as per item.
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Save a copy of 3 items to…", directory: true })
    );
    expect(saveMock).not.toHaveBeenCalled();
    // The backend copies the folder recursively (#3567).
    await vi.waitFor(() =>
      expect(copies()).toEqual([
        "/home/a.txt -> /downloads/a.txt",
        "/home/b.txt -> /downloads/b.txt",
        "/home/sub -> /downloads/sub",
      ])
    );
  });

  it("downloads nothing when the folder picker is cancelled", async () => {
    openMock.mockImplementation(() => Promise.resolve(null));
    listings();
    await renderLocal();
    await selectAndDownload(["a.txt", "b.txt"]);

    expect(openMock).toHaveBeenCalledTimes(1);
    expect(mockedInvoke).not.toHaveBeenCalledWith("local_copy_start", expect.anything());
  });

  it("asks one question for the names the target folder already holds", async () => {
    listings([entries[0], entries[2]]);
    await renderLocal();
    await selectAndDownload(["a.txt", "sub", "b.txt"]);

    // One batch question, nothing copied while it waits.
    const dialog = q("file-move-conflict-dialog");
    expect(dialog.textContent).toContain("2 of 3 items already exist in /downloads");
    expect(copies()).toEqual([]);
    expect(saveMock).not.toHaveBeenCalled();

    // Skipping them copies only the new name; the local question is a copy (#8945).
    await act(async () => {
      q("file-batch-conflict-skip").click();
    });
    expect(q("file-move-conflict-confirm").textContent).toBe("Copy");
    await act(async () => {
      q("file-move-conflict-confirm").click();
    });
    await flushAsync();
    await flushAsync();
    await vi.waitFor(() => expect(copies()).toEqual(["/home/sub -> /downloads/sub"]));
  });

  it("offers Save a copy… on a local folder's own menu, through the same folder picker", async () => {
    listings();
    await renderLocal();
    await act(async () => {
      row("sub").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    const item = q("context-file-download");
    // A local folder is saved as a copy (#8933).
    expect(item.textContent).toContain("Save a copy…");
    await act(async () => {
      item.click();
    });
    await flushAsync();
    await flushAsync();

    expect(openMock).toHaveBeenCalledWith(
      // The local menu offers "Save a copy…" (#8933); its picker says so (#8945).
      expect.objectContaining({ title: "Save a copy of \u201csub\u201d to…", directory: true })
    );
    expect(saveMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(copies()).toEqual(["/home/sub -> /downloads/sub"]));
  });

  it("asks for a folder for a single file too, never Save as (#9407)", async () => {
    listings();
    await renderLocal();
    await act(async () => {
      row("a.txt").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      q("context-file-download").click();
    });
    await flushAsync();

    expect(saveMock).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Save a copy of \u201ca.txt\u201d to\u2026",
        directory: true,
      })
    );
    await vi.waitFor(() => expect(copies()).toEqual(["/home/a.txt -> /downloads/a.txt"]));
  });
});
