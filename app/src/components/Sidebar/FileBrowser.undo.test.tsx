/**
 * Undo of a rename in the sidebar File browser (#9600): the result toast
 * offers Undo, Ctrl/Cmd+Z in the focused list does the same, and an Undo
 * whose old name was taken meanwhile refuses.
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
import { resetFileUndo } from "@/utils/fileMoveUndo";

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

const info = vi.fn();
vi.mock("@/components/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui")>();
  return { ...actual, toast: { ...actual.toast, info: (...a: unknown[]) => info(...a) } };
});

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

// The folder's names; a rename changes them, so an Undo's check sees it.
let names: string[] = [];
const listing = () =>
  names.map((name) => ({
    name,
    path: `/home/${name}`,
    isDirectory: name === "mydir",
    size: 10,
    modified: "",
  }));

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

/** Focus the report.pdf file row (setting it active) then press F2 on the list. */
async function startRenameOnReport() {
  const fileRow = container.querySelector('[data-testid="file-row-report.pdf"]') as HTMLElement;
  await act(async () => {
    fileRow.click();
  });
  const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  await flushAsync();
}

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

/** Type `name` into the open rename field and press Enter. */
async function commitRename(name: string) {
  const input = container.querySelector(
    '[data-testid="file-row-rename-input"]'
  ) as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushAsync();
}

/** The undo toast's message and Undo button, from the last info toast. */
function lastUndoToast(): { message: string; onUndo: () => void } {
  const call = info.mock.calls.find(
    (c) => (c[1] as { testId?: string })?.testId === "file-move-undo"
  );
  expect(call).toBeTruthy();
  const [message, options] = call as [string, { action: { onClick: () => void } }];
  return { message, onUndo: options.action.onClick };
}

describe("FileBrowser — Undo a rename (#9600)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    resetFileUndo();
    names = ["report.pdf", "mydir"];
    mockedInvoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === "local_list_dir") return Promise.resolve(listing());
      if (cmd === "local_rename") {
        const { oldPath, newPath } = args as { oldPath: string; newPath: string };
        const from = oldPath.split("/").pop()!;
        names = names.map((n) => (n === from ? newPath.split("/").pop()! : n));
      }
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("offers Undo after a rename, which renames it back", async () => {
    await renderLocal();
    await startRenameOnReport();
    await commitRename("renamed.pdf");

    const { message, onUndo } = lastUndoToast();
    expect(message).toBe("Renamed “report.pdf” to “renamed.pdf”");
    await act(async () => onUndo());
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/renamed.pdf",
      newPath: "/home/report.pdf",
      overwrite: false,
    });
    expect(names).toContain("report.pdf");
  });

  it("Ctrl+Z in the focused list undoes the last rename", async () => {
    await renderLocal();
    await startRenameOnReport();
    await commitRename("renamed.pdf");

    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(
        new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true, bubbles: true })
      );
    });
    await flushAsync();

    expect(mockedInvoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/renamed.pdf",
      newPath: "/home/report.pdf",
      overwrite: false,
    });
  });

  it("refuses an Undo when the old name was taken meanwhile", async () => {
    await renderLocal();
    await startRenameOnReport();
    await commitRename("renamed.pdf");
    names = [...names, "report.pdf"];
    mockedInvoke.mockClear();

    await act(async () => lastUndoToast().onUndo());
    await flushAsync();

    expect(mockedInvoke).not.toHaveBeenCalledWith("local_rename", expect.anything());
  });
});
