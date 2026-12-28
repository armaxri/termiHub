/**
 * Regression tests for FileBrowser mutating/clipboard action feedback (#1399).
 *
 * The design-system rule "every action gives feedback" requires that the
 * rename, new-folder, new-file, Copy Name and Copy Path actions each surface a
 * success toast on success (or "Copied …" for the clipboard actions) and a
 * recoverable `toast.error` on failure — never resolving silently or only
 * logging to the console. A failed New file / New folder says why under its
 * name field instead, which stays open on the typed name (#8803).
 *
 * Rename feedback already landed with #1348; these tests lock it in alongside
 * the newly-added feedback so a future edit cannot silently regress any of the
 * five actions.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ToastFailure } from "@/components/ui";
import { failureTo } from "@/test/toastFailure";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { tooltipOf } from "@/test/tooltip";
import { installMemoryStorage } from "@/test/memoryStorage";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT, LOCAL_FILE_ACTIONS_OK } from "@/test/fileBrowserBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction, openCopyAsText } from "@/test/fileBrowserMenu";

const toastSuccess = vi.fn();
const toastError = vi.fn();

// Mock the Toast module itself (not the @/components/ui barrel) so the toast
// calls made from FileBrowser are captured regardless of import path.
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
      progress: vi.fn(),
      dismiss: vi.fn(),
    },
  };
});

const writeClipboardMock = vi.fn((_text: string): Promise<void> => Promise.resolve());
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: (text: string) => writeClipboardMock(text),
}));

// A Save a copy… asks for a folder (#9407); no Save-as dialog may open for it.
const saveMock = vi.fn((): Promise<string | null> => Promise.resolve("/downloads/report.pdf"));
const openMock = vi.fn(
  (_options?: unknown): Promise<string | null> => Promise.resolve("/downloads")
);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: () => saveMock(),
  open: (options?: unknown) => openMock(options),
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

let backend: FakeBackend;

/** Install the typed fake backend (#6151) with the browser's mount calls under `handlers`. */
function installBackend(handlers: CommandHandlers): FakeBackend {
  backend = fakeBackend({ ...FILE_BROWSER_MOUNT, ...LOCAL_FILE_ACTIONS_OK, ...handlers });
  return backend;
}

let container: HTMLDivElement;
let root: Root;

/** The listing of a folder: the picked download folder is empty. */
const listDir = ({ path }: { path: string }): FileEntry[] => (path === "/downloads" ? [] : entries);

const entries: FileEntry[] = [
  {
    name: "report.pdf",
    path: "/home/report.pdf",
    isDirectory: false,
    size: 10,
    modified: "",
    permissions: null,
    writable: null,
  },
  {
    name: "mydir",
    path: "/home/mydir",
    isDirectory: true,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
  },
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

/** Type a value into an uncontrolled/controlled input and dispatch `input`. */
async function setInputValue(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Focus the report.pdf file row then press F2 to start an inline rename. */
async function startRenameOnReport() {
  await act(async () => {
    row("report.pdf").click();
  });
  const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
  await act(async () => {
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  await flushAsync();
}

async function commitRenameTo(newName: string) {
  const input = container.querySelector(
    '[data-testid="file-row-rename-input"]'
  ) as HTMLInputElement;
  await setInputValue(input, newName);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await flushAsync();
}

setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser — mutating/clipboard action feedback (#1399)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    toastSuccess.mockClear();
    toastError.mockClear();
    writeClipboardMock.mockClear();
    writeClipboardMock.mockImplementation(() => Promise.resolve());
    saveMock.mockClear();
    saveMock.mockImplementation(() => Promise.resolve("/downloads/report.pdf"));
    openMock.mockClear();
    openMock.mockImplementation(() => Promise.resolve("/downloads"));
    installMemoryStorage();
    installBackend({
      local_list_dir: listDir,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  // --- Rename (feedback landed with #1348; locked in here) ---

  it("raises no success toast when a rename succeeds: the row shows it (#5859)", async () => {
    await renderLocal();
    await startRenameOnReport();
    await commitRenameTo("renamed.pdf");

    expect(invoke).toHaveBeenCalledWith("local_rename", {
      oldPath: "/home/report.pdf",
      newPath: "/home/renamed.pdf",
      overwrite: false,
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows an error toast when a rename fails", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_rename: () => {
        throw new Error("permission denied");
      },
    });
    await renderLocal();
    await startRenameOnReport();
    await commitRenameTo("renamed.pdf");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0][0])).toContain("permission denied");
  });

  // --- New folder ---

  async function createFolderNamed(name: string) {
    const trigger = (await findFileBrowserAction("file-browser-new-folder"))!;
    await act(async () => {
      trigger.click();
    });
    const input = q("file-browser-new-folder-input") as HTMLInputElement;
    await setInputValue(input, name);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
  }

  it("raises no success toast when a new folder is created (#5859)", async () => {
    await renderLocal();
    await createFolderNamed("newdir");

    expect(invoke).toHaveBeenCalledWith("local_mkdir", { path: "/home/newdir" });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps the field and the typed name when new folder creation fails (#8803)", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_mkdir: () => {
        throw new Error("exists");
      },
    });
    await renderLocal();
    await createFolderNamed("newdir");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect((q("file-browser-new-folder-input") as HTMLInputElement).value).toBe("newdir");
    expect(q("inline-rename-error").textContent).toContain("newdir");
  });

  // --- New file ---

  async function createFileNamed(name: string) {
    const trigger = (await findFileBrowserAction("file-browser-new-file"))!;
    await act(async () => {
      trigger.click();
    });
    const input = q("file-browser-new-file-input") as HTMLInputElement;
    await setInputValue(input, name);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
  }

  it("raises no success toast when a new file is created (#5859)", async () => {
    await renderLocal();
    await createFileNamed("notes.txt");

    expect(invoke).toHaveBeenCalledWith("local_write_file", {
      path: "/home/notes.txt",
      content: "",
      exclusive: true,
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it("keeps the field and the typed name when new file creation fails (#8803)", async () => {
    installBackend({
      local_list_dir: () => entries,
      local_write_file: () => {
        throw new Error("no space");
      },
    });
    await renderLocal();
    await createFileNamed("notes.txt");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect((q("file-browser-new-file-input") as HTMLInputElement).value).toBe("notes.txt");
    expect(q("inline-rename-error").textContent).toContain("no space");
  });

  // --- Copy Name / Copy Path ---

  async function invokeContextAction(name: string, actionTestId: string) {
    await act(async () => {
      row(name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    // Copy name and Copy path sit in the "Copy as text" submenu (#8933).
    if (/-copy-(name|path)$/.test(actionTestId)) await openCopyAsText("context-file");
    await act(async () => {
      q(actionTestId).click();
    });
    await flushAsync();
  }

  it("copies the name and shows a 'Copied name' toast", async () => {
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-copy-name");

    expect(writeClipboardMock).toHaveBeenCalledWith("report.pdf");
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(String(toastSuccess.mock.calls[0][0]).toLowerCase()).toContain("name");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows an error toast when copying the name fails", async () => {
    writeClipboardMock.mockImplementation(() => Promise.reject(new Error("clipboard blocked")));
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-copy-name");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  it("copies the path and shows a 'Copied path' toast", async () => {
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-copy-path");

    expect(writeClipboardMock).toHaveBeenCalledWith("/home/report.pdf");
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(String(toastSuccess.mock.calls[0][0]).toLowerCase()).toContain("path");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("shows an error toast when copying the path fails", async () => {
    writeClipboardMock.mockImplementation(() => Promise.reject(new Error("clipboard blocked")));
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-copy-path");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  // --- Native Windows paths at the copy / tooltip edges (#7186) ---

  describe("on a Windows client (#7186)", () => {
    const winEntries: FileEntry[] = [
      { ...entries[0], name: "report.txt", path: "C:/Users/me/report.txt" },
    ];

    beforeEach(() => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      );
      installBackend({ local_list_dir: () => winEntries });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function renderLocalAt(cwd: string) {
      setActiveTab(makeTab({ connectionType: "local", config: { type: "local", config: {} } }));
      useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-1": cwd } });
      await act(async () => {
        root.render(
          <TooltipProvider delayDuration={0}>
            <FileBrowser />
          </TooltipProvider>
        );
      });
      await flushAsync();
    }

    it("copies a row's local path with native backslashes", async () => {
      await renderLocalAt("C:/Users/me");
      await invokeContextAction("report.txt", "context-file-copy-path");

      expect(writeClipboardMock).toHaveBeenCalledWith("C:\\Users\\me\\report.txt");
    });

    it("copies the current folder and shows its tooltip with native backslashes", async () => {
      await renderLocalAt("C:/Users/me");
      // "Copy path" names the folder natively; the bar has no native title (#9874).
      expect(q("file-browser-current-path").hasAttribute("title")).toBe(false);
      expect(tooltipOf(q("file-browser-path-copy"))).toBe("Copy path\nC:\\Users\\me");

      await act(async () => {
        q("file-browser-path-copy").click();
      });
      await flushAsync();
      expect(writeClipboardMock).toHaveBeenCalledWith("C:\\Users\\me");
    });

    it("copies a WSL share path as a native UNC path", async () => {
      installBackend({
        local_list_dir: () => [
          { ...entries[1], name: "home", path: "//wsl$/Ubuntu/home", isDirectory: true },
        ],
      });
      await renderLocalAt("//wsl$/Ubuntu");
      await invokeContextAction("home", "context-file-copy-path");

      expect(writeClipboardMock).toHaveBeenCalledWith("\\\\wsl$\\Ubuntu\\home");
    });
  });

  // --- Local "Save a copy…" feedback ---
  //
  // One file takes the same path as a folder or several items (#9407): a
  // folder picker, then a copy that never writes over an existing file unasked.
  // The copy is a blocking round-trip with no transfer-progress event, so it
  // surfaces its own success/error toast.

  it("asks for a folder, not a Save-as path, and copies the file into it (#9407)", async () => {
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-download");

    expect(saveMock).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Save a copy of “report.pdf” to…", directory: true })
    );
    expect(invoke).toHaveBeenCalledWith("local_copy_start", {
      srcPath: "/home/report.pdf",
      destPath: "/downloads/report.pdf",
      overwrite: false,
    });
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(String(toastSuccess.mock.calls[0][0])).toContain("report.pdf");
    expect(toastError).not.toHaveBeenCalled();
  });

  it("asks termiHub's question, with Keep both, when the name is taken (#9407)", async () => {
    // The picked folder already holds a report.pdf.
    installBackend({ local_list_dir: () => entries });
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-download");
    await flushAsync();

    expect(q("file-move-conflict-dialog")).not.toBeNull();
    expect(q("file-move-conflict-alternate")?.textContent).toBe("Keep both");
    expect(invoke).not.toHaveBeenCalledWith("local_copy_start", expect.anything());
  });

  it("opens the picker in the folder the last copy went to (#9407)", async () => {
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-download");
    await invokeContextAction("report.pdf", "context-file-download");

    expect(openMock.mock.calls[0][0]).toEqual(expect.objectContaining({ defaultPath: undefined }));
    expect(openMock.mock.calls[1][0]).toEqual(
      expect.objectContaining({ defaultPath: "/downloads" })
    );
  });

  it("shows an error toast when a local copy fails", async () => {
    installBackend({
      local_list_dir: listDir,
      local_copy_start: () => {
        throw new Error("permission denied");
      },
    });
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-download");

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(String(toastError.mock.calls[0][0])).toContain("permission denied");
  });

  it("does not copy or toast when the folder picker is cancelled", async () => {
    openMock.mockImplementation(() => Promise.resolve(null));
    await renderLocal();
    await invokeContextAction("report.pdf", "context-file-download");

    expect(invoke).not.toHaveBeenCalledWith("local_copy_start", expect.anything());
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });
});
