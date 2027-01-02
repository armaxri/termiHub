/**
 * The file browser keeps its sort (#10180): like "Show hidden files", the
 * column and direction live on the layout config, so they survive leaving the
 * Files view (which unmounts the browser) and a restart.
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

const entries = [
  { name: "a.txt", path: "/home/a.txt", isDirectory: false, size: 10, modified: "" },
  { name: "big.bin", path: "/home/big.bin", isDirectory: false, size: 9000, modified: "" },
  { name: "mid.txt", path: "/home/mid.txt", isDirectory: false, size: 500, modified: "" },
];

function setActiveTab() {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "sess-1",
    title: "Test Tab",
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

async function renderLocal() {
  setActiveTab();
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

/** Leave the Files view: the sidebar unmounts the browser. */
async function leaveFiles() {
  await act(async () => root.render(<></>));
}

function order(): (string | undefined)[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[role="option"][data-testid^="file-row-"]')
  ).map((r) => r.dataset.testid?.replace("file-row-", ""));
}

async function clickHeader(key: "name" | "size" | "modified") {
  const header = container.querySelector<HTMLElement>(`[data-testid="file-browser-sort-${key}"]`);
  expect(header).not.toBeNull();
  await act(async () => {
    header!.click();
  });
  await flushAsync();
}

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — remembered sort (#10180)", () => {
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

  it("saves the chosen sort and keeps it after leaving the Files view", async () => {
    expect(useAppStore.getState().layoutConfig.fileBrowserSort).toBeUndefined();
    await renderLocal();
    expect(order()).toEqual(["a.txt", "big.bin", "mid.txt"]);

    await clickHeader("size");
    await clickHeader("size");
    expect(order()).toEqual(["big.bin", "mid.txt", "a.txt"]);
    expect(useAppStore.getState().layoutConfig.fileBrowserSort).toEqual({
      key: "size",
      dir: "desc",
    });

    await leaveFiles();
    await renderLocal();
    expect(order()).toEqual(["big.bin", "mid.txt", "a.txt"]);
  });

  it("opens with the sort saved in the settings", async () => {
    useAppStore.setState((s) => ({
      layoutConfig: { ...s.layoutConfig, fileBrowserSort: { key: "size", dir: "asc" } },
    }));
    await renderLocal();
    expect(order()).toEqual(["a.txt", "mid.txt", "big.bin"]);
  });
});
