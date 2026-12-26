/**
 * #8872: a terminal folder link opens the file browser at that folder. The
 * request wins over the browser's cwd auto-navigation while the tab's cwd
 * stays the same; once the shell changes directory, the browser follows it
 * again.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { clearFileBrowserReveal, requestFileBrowserReveal } from "@/store/fileBrowserRevealStore";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { DEFAULT_AGENT_SETTINGS, type FileEntry } from "@/types/connection";

// The Download pickers (#3944, #8801): Save-as for one file, a folder picker
// for a folder or several entries.
const saveMock = vi.fn((): Promise<string | null> => Promise.resolve("/local/app.log"));
const openMock = vi.fn(
  (_options: unknown): Promise<string | null> => Promise.resolve("/local/target")
);
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: () => saveMock(),
  open: (options: unknown) => openMock(options),
}));

// Byte-based downloads are written by the backend (#3115), never the fs plugin.
vi.mock("@tauri-apps/plugin-fs", () => {
  throw new Error("downloads must not use the fs plugin (#3115)");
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
  base64ToBytes: vi.fn(() => new Uint8Array()),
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
  backend = fakeBackend({ ...FILE_BROWSER_MOUNT, ...handlers });
  return backend;
}

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();
setupFileBrowsersRegion();
setupVirtualListSizing();

function entry(name: string, isDirectory = false): FileEntry {
  return {
    name,
    path: `/srv/${name}`,
    isDirectory,
    size: 12,
    modified: "2026-09-01T00:00:00Z",
    permissions: "rw-r--r--",
    writable: true,
  };
}

/** Make an agent-hosted `sessionType` tab active on an agent that can browse it. */
function seedAgentSession(
  sessionType: "ssh" | "docker",
  sessionId: string,
  connectionState: "connected" | "reconnecting" = "connected"
) {
  const tab: TerminalTab = {
    id: "tab-1",
    sessionId,
    title: `${sessionType} on agent`,
    connectionType: "remote-session",
    contentType: "terminal",
    config: {
      type: "remote-session",
      config: { agentId: "agent-1", sessionType },
    },
    panelId: "panel-1",
    isActive: true,
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
  seedAgentsRegion({
    remoteAgents: [
      {
        id: "agent-1",
        name: "Build host",
        config: { host: "build.example.com", port: 22, username: "ci", authMethod: "key" },
        connectionState,
        isExpanded: false,
        capabilities: {
          connectionTypes: [
            {
              typeId: sessionType,
              displayName: sessionType,
              icon: "terminal",
              schema: { groups: [] },
              capabilities: {
                monitoring: true,
                fileBrowser: true,
                resize: true,
                persistent: true,
              },
            },
          ],
          maxSessions: 10,
          availableShells: [],
          availableSerialPorts: [],
          dockerAvailable: true,
          availableDockerImages: [],
        },
        agentSettings: DEFAULT_AGENT_SETTINGS,
      },
    ],
  });
}

async function renderBrowser() {
  useAppStore.setState({ sidebarView: "files" });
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

/** The path of the last session listing the browser asked for. */
function lastListedPath(): unknown {
  const calls = backend.callsTo("session_list_files");
  return calls[calls.length - 1]?.path;
}

async function setCwd(cwd: string) {
  await act(async () => {
    useAppStore.getState().setTabCwd("tab-1", cwd);
  });
  await flushAsync();
  await flushAsync();
}

describe("FileBrowser — terminal folder links (#8872)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    clearFileBrowserReveal();
    installBackend({
      session_list_files: ({ path }) => [entry(`in-${String(path).replace(/\W/g, "_")}`)],
    });
    seedAgentSession("ssh", "ssh-on-agent");
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("opens at the revealed folder instead of the tab's cwd", async () => {
    useAppStore.getState().setTabCwd("tab-1", "/srv");
    requestFileBrowserReveal("tab-1", "/var/log", "/srv");

    await renderBrowser();

    expect(lastListedPath()).toBe("/var/log");
  });

  it("moves an open browser to a folder revealed later", async () => {
    useAppStore.getState().setTabCwd("tab-1", "/srv");
    await renderBrowser();
    expect(lastListedPath()).toBe("/srv");

    await act(async () => {
      requestFileBrowserReveal("tab-1", "/etc/nginx", "/srv");
    });
    await flushAsync();
    await flushAsync();

    expect(lastListedPath()).toBe("/etc/nginx");
  });

  it("follows the shell again once it changes directory", async () => {
    useAppStore.getState().setTabCwd("tab-1", "/srv");
    requestFileBrowserReveal("tab-1", "/var/log", "/srv");
    await renderBrowser();
    expect(lastListedPath()).toBe("/var/log");

    await setCwd("/opt");

    expect(lastListedPath()).toBe("/opt");
  });
});

/** The listing of `path`: a folder and two files, one of them `nginx.conf`. */
function listingOf(path: unknown): FileEntry[] {
  const dir = String(path);
  return ["conf.d", "mime.types", "nginx.conf"].map((name) => ({
    ...entry(name, name === "conf.d"),
    path: `${dir === "/" ? "" : dir}/${name}`,
  }));
}

/** Make a remote editor tab on session `sessionId` the active tab. */
function seedRemoteEditor(sessionId: string) {
  const tab: TerminalTab = {
    id: "editor-1",
    sessionId: null,
    title: "nginx.conf",
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    editorMeta: {
      filePath: "/etc/nginx/nginx.conf",
      isRemote: true,
      sessionBrowser: { sessionId, connectionType: "ssh" },
    },
  };
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

const row = (name: string) =>
  document.querySelector<HTMLElement>(`[data-testid="file-row-${name}"]`);

describe("FileBrowser — a revealed file is selected in its folder (#9234)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    clearFileBrowserReveal();
    installBackend({ session_list_files: ({ path }) => listingOf(path) });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("selects a terminal tab's revealed file", async () => {
    seedAgentSession("ssh", "ssh-on-agent");
    useAppStore.getState().setTabCwd("tab-1", "/srv");
    requestFileBrowserReveal("tab-1", "/etc/nginx", "/srv", "nginx.conf");

    await renderBrowser();

    expect(lastListedPath()).toBe("/etc/nginx");
    expect(row("nginx.conf")!.getAttribute("aria-selected")).toBe("true");
    expect(row("mime.types")!.getAttribute("aria-selected")).toBe("false");
  });

  it("opens a remote editor tab's folder in its session's pane, the file selected", async () => {
    seedAgentSession("ssh", "ssh-on-agent");
    seedRemoteEditor("ssh-on-agent");
    requestFileBrowserReveal("editor-1", "/etc/nginx", null, "nginx.conf");

    await renderBrowser();

    expect(lastListedPath()).toBe("/etc/nginx");
    expect(row("nginx.conf")!.getAttribute("aria-selected")).toBe("true");
  });

  it("selects nothing for a revealed folder", async () => {
    seedAgentSession("ssh", "ssh-on-agent");
    useAppStore.getState().setTabCwd("tab-1", "/srv");
    requestFileBrowserReveal("tab-1", "/etc/nginx", "/srv");

    await renderBrowser();

    expect(lastListedPath()).toBe("/etc/nginx");
    expect(document.querySelector('[data-testid^="file-row-"][aria-selected="true"]')).toBeNull();
  });
});
