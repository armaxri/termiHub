/**
 * #9436: the editor's binary-file pane downloads exactly as the file browser's
 * Download does (#9407): termiHub's folder picker, opening in the last
 * download folder, then the shared conflict question — with Keep both — when
 * the name is already taken there. Never the OS Save dialog.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { open, save } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import type { FileEntry } from "@/types/generated/FileEntry";
import { fakeBackend, type CommandHandlers } from "@/test/fakeBackend";
import { installMemoryStorage } from "@/test/memoryStorage";
import { withTooltip } from "@/test/tooltip";
import { lastDownloadFolder, rememberDownloadFolder } from "@/hooks/lastDownloadFolder";

vi.mock("@monaco-editor/react", () => ({
  default: () => React.createElement("textarea", { "data-testid": "mock-monaco" }),
  loader: { config: vi.fn() },
}));

vi.mock("@/themes", () => ({
  getCurrentTheme: () => ({ id: "dark" }),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];

function fileEntry(path: string, size: number, modified = ""): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory: false,
    size,
    modified,
    permissions: null,
    writable: null,
  };
}

const REMOTE_META: EditorTabMeta = {
  filePath: "/srv/files/logo.png",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-dl", connectionType: "ssh" },
};

/** A remote binary file, a byte-based session, and `existing` in `/home/me/Downloads`. */
function backend(existing: FileEntry[]) {
  const handlers: CommandHandlers = {
    session_stat: ({ path }) => fileEntry(path, PNG.length, "2026-12-01T10:00:00Z"),
    session_realpath: ({ path }) => path,
    session_check_writable: () => "writable",
    session_has_exec_capability: () => false,
    session_read_file: () => btoa(String.fromCharCode(...PNG)),
    session_supports_transfer_queue: () => false,
    session_keeps_raw_names: () => false,
    local_list_dir: () => existing,
    session_download_to_local_file: () => undefined,
  };
  return fakeBackend(handlers, { strict: false });
}

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function byTestId(testId: string): HTMLElement | null {
  return document.body.querySelector(`[data-testid="${testId}"]`);
}

function buttonNamed(label: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === label);
}

async function openAndDownload() {
  act(() => {
    root.render(withTooltip(<FileEditor tabId="tab-dl" meta={REMOTE_META} isVisible={true} />));
  });
  await flush();
  expect(byTestId("file-editor-binary")).not.toBeNull();
  await act(async () => {
    (byTestId("file-editor-binary-download") as HTMLButtonElement).click();
  });
  await flush();
}

describe("FileEditor — the binary pane's Download is the file browser's (#9436)", () => {
  beforeEach(() => {
    installMemoryStorage();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState() });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("opens termiHub's folder picker in the last download folder, never the Save dialog", async () => {
    rememberDownloadFolder("/home/me/Downloads");
    vi.mocked(open).mockResolvedValueOnce("/home/me/Pictures");
    const fake = backend([]);

    await openAndDownload();

    expect(vi.mocked(save)).not.toHaveBeenCalled();
    expect(vi.mocked(open)).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Download “logo.png” to…",
        directory: true,
        defaultPath: "/home/me/Downloads",
      })
    );
    expect(lastDownloadFolder()).toBe("/home/me/Pictures");
    // A free name downloads at once, without replacing anything.
    expect(fake.callsTo("session_download_to_local_file")).toEqual([
      {
        sessionId: "sess-dl",
        remotePath: "/srv/files/logo.png",
        localPath: "/home/me/Pictures/logo.png",
        overwrite: false,
      },
    ]);
  });

  it("a cancelled folder picker does nothing", async () => {
    rememberDownloadFolder("/home/me/Downloads");
    vi.mocked(open).mockResolvedValueOnce(null);
    const fake = backend([]);

    await openAndDownload();

    expect(vi.mocked(save)).not.toHaveBeenCalled();
    expect(fake.callsTo("session_download_to_local_file")).toEqual([]);
    expect(lastDownloadFolder()).toBe("/home/me/Downloads");
  });

  it("asks the shared conflict question with Keep both when the name is taken", async () => {
    vi.mocked(open).mockResolvedValueOnce("/home/me/Downloads");
    const fake = backend([fileEntry("/home/me/Downloads/logo.png", 99)]);

    await openAndDownload();

    expect(byTestId("file-move-conflict-dialog")).not.toBeNull();
    expect(fake.callsTo("session_download_to_local_file")).toEqual([]);
    const keepBoth = buttonNamed("Keep both");
    expect(keepBoth).toBeDefined();

    await act(async () => {
      keepBoth!.click();
    });
    await flush();

    const localPaths = fake.callsTo("session_download_to_local_file").map((args) => args.localPath);
    expect(localPaths).toHaveLength(1);
    expect(localPaths[0]).not.toBe("/home/me/Downloads/logo.png");
    expect(localPaths[0]).toMatch(/^\/home\/me\/Downloads\/logo.*\.png$/);
  });
});
