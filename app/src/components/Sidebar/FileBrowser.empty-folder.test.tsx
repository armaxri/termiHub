/**
 * The File browser's empty folder (#8805): a folder holding only hidden
 * entries says so and offers Show hidden files; a truly empty one offers New
 * file and New folder; a search that matches nothing is the shared no-results
 * block with Clear search. The Transfer panes show the same `FileListEmpty`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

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

function row(name: string): HTMLElement | null {
  return container.querySelector(`[data-testid="file-row-${name}"]`);
}

setupFileBrowsersRegion();
setupVirtualListSizing();

let entries: {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modified: string;
}[] = [];

const HIDDEN_ONLY = [
  { name: ".ssh", path: "/home/.ssh", isDirectory: true, size: 0, modified: "" },
  { name: ".bashrc", path: "/home/.bashrc", isDirectory: false, size: 1, modified: "" },
  { name: ".profile", path: "/home/.profile", isDirectory: false, size: 1, modified: "" },
];

const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function click(el: HTMLElement | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    el!.click();
  });
  await flushAsync();
}

async function type(el: HTMLElement | null, value: string) {
  const input = el as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flushAsync();
}

function hideDotfiles(hidden: boolean) {
  useAppStore.setState((s) => ({
    layoutConfig: { ...s.layoutConfig, showHiddenFiles: !hidden },
  }));
}

describe("FileBrowser — empty folder (#8805)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(entries);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("says a folder of dotfiles holds only hidden items, and Show hidden files lists them", async () => {
    entries = HIDDEN_ONLY;
    hideDotfiles(true);
    await renderLocal();
    const empty = q("file-browser-empty");
    expect(empty?.querySelector(".ui-empty__title")?.textContent).toBe("Only hidden items here");
    expect(empty?.textContent).toContain("3 hidden items");
    expect(container.textContent).not.toContain("This folder is empty");

    await click(q("file-browser-empty-show-hidden"));
    expect(useAppStore.getState().layoutConfig.showHiddenFiles).toBe(true);
    expect(row(".ssh")).not.toBeNull();
    expect(q("file-browser-empty")).toBeNull();
  });

  it("says a truly empty folder is empty and offers New file and New folder", async () => {
    entries = [];
    await renderLocal();
    const empty = q("file-browser-empty");
    expect(empty?.querySelector(".ui-empty__title")?.textContent).toBe("This folder is empty");
    expect(q("file-browser-empty-show-hidden")).toBeNull();
    // A local folder has no Upload, and nothing is on the clipboard to paste.
    expect(q("file-browser-empty-upload")).toBeNull();
    expect(q("file-browser-empty-paste")).toBeNull();

    await click(q("file-browser-empty-new-file"));
    expect(q("file-browser-new-file-input")).not.toBeNull();
  });

  it("opens the new-folder field from the empty folder's New folder", async () => {
    entries = [];
    await renderLocal();
    await click(q("file-browser-empty-new-folder"));
    expect(q("file-browser-new-folder-input")).not.toBeNull();
  });

  it("a search left over a folder whose rows all hid says no files match, with Clear search", async () => {
    entries = HIDDEN_ONLY;
    hideDotfiles(false);
    await renderLocal();
    await type(q("file-browser-filter"), ".ss");
    expect(row(".ssh")).not.toBeNull();
    // Hidden files off while searching: every row hides.
    await act(async () => hideDotfiles(true));
    await flushAsync();
    expect(row(".ssh")).toBeNull();
    expect(q("file-browser-empty")).toBeNull();
    expect(q("file-browser-no-results")?.textContent).toContain("No files match");

    await click(q("file-browser-no-results-clear"));
    expect(q("file-browser-empty")?.textContent).toContain("Only hidden items here");
  });
});
