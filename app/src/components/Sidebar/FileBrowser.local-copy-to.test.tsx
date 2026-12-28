/**
 * Copying this computer's files to another folder (#9876): a local row or
 * selection has one way to do it, Copy to…, whose dialog picks the folder with
 * the OS picker (Browse…) or takes a typed path. There is no "Save a copy…"
 * row beside it. (The download flow itself is tested in useDownloadEntries.)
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

// The OS dialogs: no Save-as may open; Browse… opens the folder picker.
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

async function openMenuOn(names: string[]) {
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
}

/** Copy to… from the open menu, Browse… to the picked folder, then Copy. */
async function copyToPickedFolder(copyToId: string) {
  await act(async () => {
    q(copyToId).click();
  });
  await flushAsync();
  expect(q("move-to-dialog")).not.toBeNull();
  await act(async () => {
    q("move-to-browse").click();
  });
  await flushAsync();
  expect((q("move-to-destination") as HTMLInputElement).value).toBe("/downloads");
  await act(async () => {
    q("move-to-submit").click();
  });
  await flushAsync();
  await flushAsync();
}

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser — a local copy elsewhere is Copy to… (#9876)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    saveMock.mockClear();
    openMock.mockClear();
    openMock.mockImplementation(() => Promise.resolve("/downloads"));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("copies a local file through Copy to… and Browse…, with no Save a copy row", async () => {
    listings();
    await renderLocal();
    await openMenuOn(["a.txt"]);
    expect(q("context-file-download")).toBeNull();
    await copyToPickedFolder("context-file-copy-to");

    expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    expect(saveMock).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(copies()).toEqual(["/home/a.txt -> /downloads/a.txt"]));
  });

  it("copies a local selection the same way, with no Save a copy row", async () => {
    listings();
    await renderLocal();
    await openMenuOn(["a.txt", "sub", "b.txt"]);
    expect(q("multi-select-download")).toBeNull();
    await copyToPickedFolder("multi-select-copy-to");

    await vi.waitFor(() =>
      expect(copies()).toEqual([
        "/home/a.txt -> /downloads/a.txt",
        "/home/b.txt -> /downloads/b.txt",
        "/home/sub -> /downloads/sub",
      ])
    );
  });
});
