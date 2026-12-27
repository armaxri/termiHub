/**
 * The Upload button uploads several picked files at once (#6165): each one is
 * its own transfer, through the same name-conflict question as a drop (#5157,
 * one question for the batch, #6521). Driven through the real FileBrowser on a
 * session pane with the Tauri IPC mocked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { sessionUpload } from "@/services/api";
import { seedFileBrowsers, setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import type { FileEntry } from "@/types/connection";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";

const picked = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(() => Promise.resolve(picked.paths)),
  save: vi.fn(() => Promise.resolve(null)),
}));

// A queued upload registers and then stays queued or running: it never
// settles here, so the batch only moves on if it does not wait for it.
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  sessionUpload: vi.fn(() => new Promise<number>(() => {})),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onDragDropEvent: vi.fn(() => Promise.resolve(vi.fn())) }),
}));

vi.mock("@/themes", () => ({
  applyTheme: vi.fn(),
  onThemeChange: vi.fn(() => vi.fn()),
}));

vi.mock("@/services/events", () => ({
  onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onLocalDirChanged: vi.fn(() => Promise.resolve(vi.fn())),
}));

let backend: FakeBackend;

const remote: FileEntry[] = [
  {
    name: "notes.txt",
    path: "/srv/notes.txt",
    isDirectory: false,
    size: 4,
    modified: "",
    permissions: null,
    writable: null,
  },
];

let container: HTMLDivElement;
let root: Root;

async function renderSession() {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId: "ssh-1",
    title: "Box",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "box", port: 22, username: "me" } },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
  useAppStore.setState({
    sidebarView: "files",
    sessionFileBrowserId: "ssh-1",
    connectionTypes: [
      {
        typeId: "ssh",
        displayName: "SSH",
        icon: "folder",
        schema: { groups: [] },
        capabilities: { monitoring: false, fileBrowser: true, resize: false, persistent: false },
      },
    ],
  } as never);
  seedFileBrowsers({
    mode: "session",
    session: { path: "/srv", entries: remote, loading: false, error: null },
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

const byTestId = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
const uploads = () => backend.callsTo("session_upload_local_file");

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await flushAsync();
}

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — Upload several files at once (#6165)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    backend = fakeBackend({
      ...FILE_BROWSER_MOUNT,
      session_list_files: () => remote,
      local_stat: () => {
        throw new Error("not found");
      },
      session_upload_local_file: () => undefined,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("uploads every picked file as its own transfer", async () => {
    picked.paths = ["/tmp/a.txt", "/tmp/b.txt"];
    await renderSession();
    await click((await findFileBrowserAction("file-browser-upload"))!);
    await flushAsync();
    expect(uploads()).toEqual([
      { sessionId: "ssh-1", localPath: "/tmp/a.txt", remotePath: "/srv/a.txt", overwrite: false },
      { sessionId: "ssh-1", localPath: "/tmp/b.txt", remotePath: "/srv/b.txt", overwrite: false },
    ]);
  });

  it("offers Upload folder…, whose picker picks folders and copies each tree (#8801)", async () => {
    picked.paths = ["/tmp/photos"];
    backend.handle({
      local_stat: () => ({
        name: "photos",
        path: "/tmp/photos",
        isDirectory: true,
        size: 0,
        modified: "",
        permissions: null,
        writable: null,
      }),
      local_list_dir: () => [],
      session_mkdir: () => undefined,
      folder_paste_begin: () => "paste-1",
      folder_paste_end: () => undefined,
    });
    await renderSession();
    const action = (await findFileBrowserAction("file-browser-upload-folder"))!;
    expect(action.getAttribute("aria-label") ?? action.textContent).toContain("Upload folder…");
    await click(action);
    await flushAsync();

    expect(vi.mocked(open)).toHaveBeenCalledWith(
      expect.objectContaining({ directory: true, multiple: true })
    );
    // The folder is created on the host, never uploaded as one file.
    await vi.waitFor(() =>
      expect(backend.callsTo("session_mkdir")).toEqual([
        expect.objectContaining({ sessionId: "ssh-1", path: "/srv/photos" }),
      ])
    );
    expect(uploads()).toEqual([]);
  });

  it("asks about the one name that exists, then uploads the next", async () => {
    picked.paths = ["/tmp/notes.txt", "/tmp/other.txt"];
    await renderSession();
    await click((await findFileBrowserAction("file-browser-upload"))!);
    // One question at a time: nothing uploads while it waits.
    expect(byTestId("file-move-conflict-dialog").textContent).toContain("Upload and replace?");
    expect(uploads()).toEqual([]);
    await click(byTestId("file-move-conflict-skip"));
    await flushAsync();
    expect(uploads()).toEqual([
      {
        sessionId: "ssh-1",
        localPath: "/tmp/other.txt",
        remotePath: "/srv/other.txt",
        overwrite: false,
      },
    ]);
  });

  // A queue-capable session queues every file at once (#9402): the panel
  // shows, pauses and cancels the whole batch, and a quit keeps the rest.
  it("queues every picked file at once onto a queue-capable session", async () => {
    picked.paths = ["/tmp/a.txt", "/tmp/b.txt", "/tmp/c.txt"];
    backend.handle({ session_supports_transfer_queue: () => true });
    await renderSession();
    await click((await findFileBrowserAction("file-browser-upload"))!);
    await vi.waitFor(() =>
      expect(vi.mocked(sessionUpload).mock.calls.map((c) => c[1])).toEqual([
        "/tmp/a.txt",
        "/tmp/b.txt",
        "/tmp/c.txt",
      ])
    );
  });
});
