/**
 * Files dragged in from Finder or Explorer land in the folder under the
 * pointer (#8932): over a folder row or a breadcrumb they upload into that
 * folder, which draws the move-into look and is named in the overlay;
 * elsewhere they upload into the current folder. Driven through the real
 * FileBrowser on the local pane with the Tauri IPC and layout mocked.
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

type DragDropHandler = (event: {
  payload: { type: string; paths?: string[]; position?: { x: number; y: number } };
}) => void;
let dragDropHandler: DragDropHandler | null = null;

const toastError = vi.fn();

vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return { ...actual, toast: { ...actual.toast, error: (...a: unknown[]) => toastError(...a) } };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onDragDropEvent: vi.fn((handler: DragDropHandler) => {
      dragDropHandler = handler;
      return Promise.resolve(vi.fn());
    }),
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
  return { ...actual, getHomeDir: vi.fn(() => Promise.resolve("/home/test")) };
});

const mockedInvoke = vi.mocked(invoke);

const entries = [
  { name: "projects", path: "/home/projects", isDirectory: true, size: 0, modified: "" },
  {
    name: "locked",
    path: "/home/locked",
    isDirectory: true,
    size: 0,
    modified: "",
    writable: false,
  },
  { name: "notes.txt", path: "/home/notes.txt", isDirectory: false, size: 4, modified: "" },
];

/** Viewport rects: the browser, and its rows stacked inside it. */
const LAYOUT: Record<string, [number, number, number, number]> = {
  "file-row-projects": [0, 100, 280, 28],
  "file-row-locked": [0, 128, 280, 28],
  "file-row-notes.txt": [0, 156, 280, 28],
};
const ON_PROJECTS = { x: 50, y: 110 };
const ON_LOCKED = { x: 50, y: 140 };
const ON_FILE = { x: 50, y: 170 };
const ON_EMPTY = { x: 50, y: 500 };

function layoutId(el: Element): string | null {
  const own = el.getAttribute("data-testid");
  if (own) return own;
  return el.querySelector(":scope > [data-testid]")?.getAttribute("data-testid") ?? null;
}

let container: HTMLDivElement;
let root: Root;

async function renderLocal() {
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

async function fire(type: string, position: { x: number; y: number }, paths = ["/tmp/new.txt"]) {
  expect(dragDropHandler).not.toBeNull();
  await act(async () => {
    dragDropHandler!({ payload: { type, paths, position } });
  });
  await flushAsync();
}

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const copies = () =>
  mockedInvoke.mock.calls
    .filter(([c]) => c === "local_copy_start")
    .map(([, a]) => (a as { destPath: string }).destPath);

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — an OS drop lands in the folder under the pointer (#8932)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    dragDropHandler = null;
    toastError.mockReset();
    useAppStore.setState(useAppStore.getInitialState());
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element
    ) {
      if (this.classList.contains("file-browser")) return new DOMRect(0, 0, 300, 600);
      const id = layoutId(this);
      const rect = id ? LAYOUT[id] : undefined;
      return rect ? new DOMRect(...rect) : new DOMRect(0, 0, 0, 0);
    });
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(entries);
      if (cmd === "local_stat") return Promise.reject(new Error("not found"));
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("highlights and names a folder row the drag is over, and uploads into it", async () => {
    await renderLocal();
    await fire("enter", ON_PROJECTS);

    expect(byTestId("file-row-projects").getAttribute("data-drop-highlight")).toBe("valid");
    const overlay = byTestId("file-browser-drag-overlay");
    expect(overlay.textContent).toBe("Drop to copy to projects");
    expect(overlay.className).toContain("file-browser__drag-overlay--folder");

    await fire("drop", ON_PROJECTS);
    expect(copies()).toEqual(["/home/projects/new.txt"]);
    expect(byTestId("file-row-projects").hasAttribute("data-drop-highlight")).toBe(false);
  });

  it("follows the pointer: off the folder the current folder takes the drop", async () => {
    await renderLocal();
    await fire("enter", ON_PROJECTS);
    await fire("over", ON_FILE);

    expect(byTestId("file-row-projects").hasAttribute("data-drop-highlight")).toBe(false);
    expect(byTestId("file-browser-drag-overlay").textContent).toBe("Drop to copy to home");

    await fire("drop", ON_EMPTY);
    expect(copies()).toEqual(["/home/new.txt"]);
  });

  it("refuses a read-only folder and copies nothing", async () => {
    await renderLocal();
    await fire("enter", ON_LOCKED);
    expect(byTestId("file-row-locked").getAttribute("data-drop-highlight")).toBe("invalid");

    await fire("drop", ON_LOCKED);
    expect(copies()).toEqual([]);
    expect(toastError).toHaveBeenCalledWith(`Couldn't upload into “locked”: it is read-only`);
  });
});
