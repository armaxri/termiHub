/**
 * The sidebar File browser offers "Open in VS Code" for a remote file only on
 * an SFTP-backed session (#9647), the rule the transfer panes follow (#9610):
 * only such a session can open the file (#2421), so on an agent, FTP or Docker
 * session the row would do nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type CommandHandlers } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import type { FileEntry } from "@/types/connection";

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

let container: HTMLDivElement;
let root: Root;

setupFileBrowsersRegion();
setupVirtualListSizing();

const FILE: FileEntry = {
  name: "app.log",
  path: "/srv/app.log",
  isDirectory: false,
  size: 12,
  modified: "2026-09-01T00:00:00Z",
  permissions: "rw-r--r--",
  writable: true,
};

function installBackend(handlers: CommandHandlers) {
  return fakeBackend({
    ...FILE_BROWSER_MOUNT,
    session_list_files: () => [FILE],
    ...handlers,
  });
}

/** Make a remote session of `typeId` the active tab and render the browser. */
async function renderSession(typeId: "ftp" | "ssh", sessionId: string) {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId,
    title: `${typeId} session`,
    connectionType: typeId,
    contentType: "terminal",
    config: { type: typeId, config: { host: "files.example.com" } },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
  useAppStore.setState({
    sidebarView: "files",
    vscodeAvailable: true,
    connectionTypes: [
      {
        typeId,
        displayName: typeId.toUpperCase(),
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
  await flushAsync();
}

async function openFileMenu() {
  const row = container.querySelector('[data-testid="file-row-app.log"]') as HTMLElement | null;
  expect(row).not.toBeNull();
  await act(async () => {
    row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  await flushAsync();
  // The menu is open: its always-offered Edit row is there.
  expect(document.querySelector('[data-testid="context-file-edit"]')).not.toBeNull();
}

const vscodeRow = () => document.querySelector('[data-testid="context-file-vscode"]');

describe("FileBrowser — VS Code row only on an SFTP-backed session (#9647)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("offers no VS Code row for a file of a session that is not SFTP-backed", async () => {
    const backend = installBackend({
      // The probe rejects for a byte-based (FTP / agent / Docker) backend.
      session_has_exec_capability: () => {
        throw { code: "unsupported", message: "not an SFTP-backed session" };
      },
    });
    await renderSession("ftp", "ftp-sess");

    expect(backend.callsTo("session_has_exec_capability")).toContainEqual({
      sessionId: "ftp-sess",
    });
    await openFileMenu();
    expect(vscodeRow()).toBeNull();
  });

  it("offers the VS Code row for a file of an SFTP-backed session", async () => {
    installBackend({ session_has_exec_capability: () => true });
    await renderSession("ssh", "ssh-sess");

    await openFileMenu();
    expect(vscodeRow()?.textContent).toContain("Open in VS Code");
  });

  it("offers no VS Code row on an SFTP-backed session while VS Code is not installed", async () => {
    installBackend({ session_has_exec_capability: () => true });
    await renderSession("ssh", "ssh-sess");
    act(() => useAppStore.setState({ vscodeAvailable: false }));
    await flushAsync();

    await openFileMenu();
    expect(vscodeRow()).toBeNull();
  });
});
