/**
 * Tests for the file-browser local OS-integration actions (#2656).
 *
 * Two local-only toolbar actions act on the currently-browsed folder
 * (`currentPath`):
 *   1. "Open in File Manager" — opens the OS-native file manager through the
 *      backend's validated `local_open_folder` command (#3115; the webview has
 *      no `opener:allow-open-path` capability).
 *   2. "Open Folder in VS Code" — opens the folder as a workspace, reusing the
 *      existing `vscode_open_local` plumbing.
 *
 * Both are gated on `mode === "local"`; the VS Code action additionally requires
 * the `vscodeAvailable` store flag. The same actions are also offered as
 * folder-row context items (gated identically) and routed through
 * `handleContextAction`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT, LOCAL_FILE_ACTIONS_OK } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { FileBrowser, FileMenuItems } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { OpenTestMenu } from "@/test/OpenTestMenu";
import type { FileEntry } from "@/types/connection";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { fileManagerActionLabel } from "@/utils/platform";

vi.mock("@/services/openExternalUrl", () => ({
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
}));

/** The `local_open_folder` invocations so far. */
function openFolderCalls(): unknown[] {
  return backend.callsTo("local_open_folder");
}

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("@/components/ui/Toast", async () => {
  const actual =
    await vi.importActual<typeof import("@/components/ui/Toast")>("@/components/ui/Toast");
  return {
    ...actual,
    toast: {
      success: (...args: unknown[]) => toastSuccess(...args),
      error: (...args: unknown[]) => toastError(...args),
      failure: (f: ToastFailure) => failureTo(toastError, f),
      info: vi.fn(),
      loading: vi.fn(),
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

/** Install the typed fake backend (#6151) with the browser's mount calls under `handlers`. */
function installBackend(handlers: CommandHandlers): FakeBackend {
  backend = fakeBackend({ ...FILE_BROWSER_MOUNT, ...LOCAL_FILE_ACTIONS_OK, ...handlers });
  return backend;
}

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

async function renderLocal({ vscodeAvailable = true } = {}) {
  setActiveTab(makeTab({ connectionType: "local", config: { type: "local", config: {} } }));
  useAppStore.setState({
    sidebarView: "files",
    tabCwds: { "tab-1": "/home" },
    vscodeAvailable,
  });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

async function renderSession() {
  const ftpTab = makeTab({
    connectionType: "ftp",
    sessionId: "ftp-sess-1",
    config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
  });
  setActiveTab(ftpTab);
  useAppStore.setState({
    sidebarView: "files",
    vscodeAvailable: true,
    connectionTypes: [
      {
        typeId: "ftp",
        displayName: "FTP",
        icon: "folder",
        schema: { groups: [] },
        capabilities: { monitoring: false, fileBrowser: true, resize: false, persistent: false },
      },
    ],
  });
  await act(async () => {
    root.render(
      <TooltipProvider delayDuration={0}>
        <FileBrowser />
      </TooltipProvider>
    );
  });
  await flushAsync();
}

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — local OS-integration toolbar actions (#2656)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastSuccess.mockClear();
    toastError.mockClear();
    installBackend({
      local_list_dir: () => [],
      session_list_files: () => [],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("renders both OS-integration actions in local mode", async () => {
    await renderLocal();
    expect(await findFileBrowserAction("file-browser-open-in-explorer")).toBeTruthy();
    expect(await findFileBrowserAction("file-browser-open-folder-vscode")).toBeTruthy();
  });

  it("hides both actions in session mode", async () => {
    await renderSession();
    expect(await findFileBrowserAction("file-browser-open-in-explorer")).toBeNull();
    expect(await findFileBrowserAction("file-browser-open-folder-vscode")).toBeNull();
  });

  it("hides the VS Code action when VS Code is unavailable", async () => {
    await renderLocal({ vscodeAvailable: false });
    // The file-manager action does not depend on VS Code.
    expect(await findFileBrowserAction("file-browser-open-in-explorer")).toBeTruthy();
    expect(await findFileBrowserAction("file-browser-open-folder-vscode")).toBeNull();
  });

  it("opens the OS file manager at the current path", async () => {
    await renderLocal();
    const action = await findFileBrowserAction("file-browser-open-in-explorer");
    await act(async () => {
      action!.click();
    });
    await flushAsync();
    expect(openFolderCalls()).toEqual([{ path: "/home" }]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("opens the current folder as a VS Code workspace", async () => {
    await renderLocal();
    const action = await findFileBrowserAction("file-browser-open-folder-vscode");
    await act(async () => {
      action!.click();
    });
    await flushAsync();
    expect(invoke).toHaveBeenCalledWith("vscode_open_local", { path: "/home" });
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows an error toast when opening the file manager fails", async () => {
    installBackend({
      local_list_dir: () => [],
      local_open_folder: () => {
        throw new Error("no file manager");
      },
    });
    await renderLocal();
    const action = await findFileBrowserAction("file-browser-open-in-explorer");
    await act(async () => {
      action!.click();
    });
    await flushAsync();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("shows an error toast when opening the folder in VS Code fails", async () => {
    installBackend({
      local_list_dir: () => [],
      vscode_open_local: () => {
        throw new Error("code not found");
      },
    });
    await renderLocal();
    const action = await findFileBrowserAction("file-browser-open-folder-vscode");
    await act(async () => {
      action!.click();
    });
    await flushAsync();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

describe("FileBrowser — folder-row OS-integration context items (#2656)", () => {
  const dirEntry: FileEntry = {
    name: "projects",
    path: "/home/user/projects",
    isDirectory: true,
    size: 0,
    modified: "2026-01-01T00:00:00Z",
    permissions: null,
    writable: null,
  };
  const fileEntry: FileEntry = {
    name: "notes.txt",
    path: "/home/user/notes.txt",
    isDirectory: false,
    size: 42,
    modified: "2026-01-01T00:00:00Z",
    permissions: null,
    writable: null,
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  function renderMenu(entry: FileEntry, opts: { vscodeAvailable: boolean; local: boolean }) {
    const onAction = vi.fn();
    act(() => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={entry}
            vscodeAvailable={opts.vscodeAvailable}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            onShareVia={opts.local ? vi.fn() : undefined}
            local={opts.local}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    return onAction;
  }

  it("shows both folder OS-integration items for a local directory", () => {
    renderMenu(dirEntry, { vscodeAvailable: true, local: true });
    expect(container.querySelector('[data-testid="file-menu-open-in-explorer"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-menu-open-folder-vscode"]')).toBeTruthy();
  });

  it("hides the folder VS Code item when VS Code is unavailable", () => {
    renderMenu(dirEntry, { vscodeAvailable: false, local: true });
    expect(container.querySelector('[data-testid="file-menu-open-in-explorer"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-menu-open-folder-vscode"]')).toBeNull();
  });

  it("hides both folder items outside local mode", () => {
    renderMenu(dirEntry, { vscodeAvailable: true, local: false });
    expect(container.querySelector('[data-testid="file-menu-open-in-explorer"]')).toBeNull();
    expect(container.querySelector('[data-testid="file-menu-open-folder-vscode"]')).toBeNull();
  });

  it("does not show the folder's VS Code item for a file entry", () => {
    renderMenu(fileEntry, { vscodeAvailable: true, local: true });
    expect(container.querySelector('[data-testid="file-menu-open-folder-vscode"]')).toBeNull();
  });

  it("shows a local file in its folder with the folders' item and words (#8933)", () => {
    const onAction = renderMenu(fileEntry, { vscodeAvailable: false, local: true });
    const item = container.querySelector<HTMLElement>('[data-testid="file-menu-open-in-explorer"]');
    expect(item?.textContent?.trim()).toBe(fileManagerActionLabel());
    act(() => item!.click());
    expect(onAction).toHaveBeenCalledWith(fileEntry, "openInExplorer");
  });

  it("offers no file manager for a remote file (#8933)", () => {
    renderMenu(fileEntry, { vscodeAvailable: false, local: false });
    expect(container.querySelector('[data-testid="file-menu-open-in-explorer"]')).toBeNull();
  });

  it("dispatches openInExplorer when the file-manager item is clicked", () => {
    const onAction = renderMenu(dirEntry, { vscodeAvailable: true, local: true });
    act(() => {
      (
        container.querySelector('[data-testid="file-menu-open-in-explorer"]') as HTMLElement
      ).click();
    });
    expect(onAction).toHaveBeenCalledWith(dirEntry, "openInExplorer");
  });

  it("dispatches openFolderVscode when the VS Code item is clicked", () => {
    const onAction = renderMenu(dirEntry, { vscodeAvailable: true, local: true });
    act(() => {
      (
        container.querySelector('[data-testid="file-menu-open-folder-vscode"]') as HTMLElement
      ).click();
    });
    expect(onAction).toHaveBeenCalledWith(dirEntry, "openFolderVscode");
  });
  it("shows Open in VS Code for a file only when VS Code is available (MT-FB-16)", () => {
    renderMenu(fileEntry, { vscodeAvailable: true, local: true });
    expect(container.querySelector('[data-testid="file-menu-vscode"]')).toBeTruthy();
    renderMenu(fileEntry, { vscodeAvailable: false, local: true });
    expect(container.querySelector('[data-testid="file-menu-vscode"]')).toBeNull();
  });
});

describe("FileBrowser — a local file row's Show in folder (#8933)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastError.mockClear();
    installBackend({
      local_list_dir: () => [
        {
          name: "report.pdf",
          path: "/home/report.pdf",
          isDirectory: false,
          size: 10,
          modified: "2026-01-01T00:00:00Z",
          permissions: null,
          writable: null,
        },
      ],
      session_list_files: () => [],
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("opens the file's folder, never the file itself", async () => {
    await renderLocal({ vscodeAvailable: false });
    const row = document.querySelector('[data-testid="file-row-report.pdf"]') as HTMLElement;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      (
        document.querySelector('[data-testid="context-file-open-in-explorer"]') as HTMLElement
      ).click();
    });
    await flushAsync();
    expect(openFolderCalls()).toEqual([{ path: "/home" }]);
    expect(toastError).not.toHaveBeenCalled();
  });
});
