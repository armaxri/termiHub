/**
 * The file browser of an agent-hosted SSH / Docker session (#3242): it lists
 * the session's own files through the session layer, and when the remote agent
 * is too old to browse such a session it says to update the agent instead of
 * showing a raw error.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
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
  connectionState: "connected" | "reconnecting" = "connected",
  agentSettings = DEFAULT_AGENT_SETTINGS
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
        agentSettings,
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

describe("FileBrowser — agent-hosted sessions (#3242)", () => {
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

  it.each(["ssh", "docker"] as const)(
    "lists an agent-hosted %s session's own files through its session",
    async (sessionType) => {
      const sessionId = `${sessionType}-on-agent`;
      installBackend({
        session_list_files: ({ sessionId: asked }) => {
          if (asked !== sessionId) throw new Error(`unexpected session ${asked}`);
          return [entry("app.log"), entry("data", true)];
        },
      });
      seedAgentSession(sessionType, sessionId);

      await renderBrowser();

      expect(currentFileBrowsersView().mode).toBe("session");
      expect(useAppStore.getState().sessionFileBrowserId).toBe(sessionId);
      const listCalls = backend.callsTo("session_list_files");
      expect(listCalls.length).toBeGreaterThan(0);
      expect(listCalls.every((args) => args.sessionId === sessionId)).toBe(true);
      expect(container.textContent).toContain("app.log");
      expect(container.textContent).toContain("data");
    }
  );

  it("stays closed, says why and offers Edit agent while the agent turned its file browser off (#9472)", async () => {
    installBackend({ session_list_files: () => [entry("app.log")] });
    const openConnectionEditorTab = vi.fn();
    useAppStore.setState({ openConnectionEditorTab });
    seedAgentSession("ssh", "ssh-on-agent", "connected", {
      ...DEFAULT_AGENT_SETTINGS,
      enableFileBrowser: false,
    });

    await renderBrowser();

    expect(currentFileBrowsersView().mode).toBe("none");
    expect(backend.callsTo("session_list_files")).toHaveLength(0);
    const placeholder = container.querySelector('[data-testid="file-browser-placeholder"]');
    expect(placeholder?.textContent).toContain("File browsing is turned off for this agent");
    expect(placeholder?.textContent).toContain("Turned off in this agent's settings.");
    const edit = container.querySelector(
      '[data-testid="file-browser-placeholder-edit-agent"]'
    ) as HTMLButtonElement;
    expect(edit.textContent).toBe("Edit agent");
    act(() => edit.click());
    expect(openConnectionEditorTab).toHaveBeenCalledWith("agent-1");
  });

  it("says to update the agent when the remote agent is too old to browse the session", async () => {
    installBackend({
      session_list_files: () => {
        throw {
          code: "agent_outdated",
          message:
            "Remote agent error: Operation failed: the remote agent is too old to browse files in this session; update the agent",
        };
      },
    });
    seedAgentSession("docker", "docker-on-old-agent");

    await renderBrowser();

    expect(currentFileBrowsersView().mode).toBe("session");
    const text = container.textContent ?? "";
    expect(text).toContain("too old to browse its files");
    expect(text).toContain("Update the agent");
    expect(text).not.toContain("thub-code");
    expect(text).not.toContain("Operation failed");
  });

  it("keeps any other listing error's own message", async () => {
    installBackend({
      session_list_files: () => {
        throw { code: "remote_error", message: "Permission denied: /root" };
      },
    });
    seedAgentSession("ssh", "ssh-on-agent");

    await renderBrowser();

    expect(container.textContent).toContain("Permission denied: /root");
    expect(container.textContent).not.toContain("Update the agent");
  });

  it("downloads a folder in a multi-select Download by its files, never as one file (#3944)", async () => {
    const sessionId = "docker-on-agent";
    installBackend({
      session_list_files: ({ path }) =>
        path === "/srv/data"
          ? [{ ...entry("inner.txt"), path: "/srv/data/inner.txt" }]
          : [entry("app.log"), entry("data", true)],
      session_download_to_local_file: () => undefined,
      // The folder's download is one tracked paste into a new local folder.
      folder_paste_begin: () => "paste-1",
      folder_paste_link_transfer: () => undefined,
      folder_paste_end: () => undefined,
      local_mkdir: () => undefined,
      local_list_dir: () => [],
    });
    seedAgentSession("docker", sessionId);
    await renderBrowser();

    const row = (name: string) =>
      container.querySelector(`[data-testid="file-row-${name}"]`) as HTMLElement;
    await act(async () => {
      row("app.log").click();
    });
    await act(async () => {
      row("data").dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    await act(async () => {
      row("data").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    });
    await act(async () => {
      (document.querySelector('[data-testid="multi-select-download"]') as HTMLElement).click();
    });
    await flushAsync();
    await flushAsync();
    await flushAsync();

    const downloads = () => backend.callsTo("session_download_to_local_file");
    // One folder picker for both (#8801), never a Save-as per file.
    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
    expect(saveMock).not.toHaveBeenCalled();
    // Folders list first; the folder itself is never copied as one file.
    await vi.waitFor(() =>
      expect(
        downloads()
          .map((d) => `${d.remotePath} -> ${d.localPath}`)
          .sort()
      ).toEqual([
        "/srv/app.log -> /local/target/app.log",
        "/srv/data/inner.txt -> /local/target/data/inner.txt",
      ])
    );
  });

  describe("while the session's agent reconnects (#7346)", () => {
    const REASON = "The agent is reconnecting. Changes are available again once it is connected.";
    const CHANGES = ["cut", "move-to", "copy-to", "rename", "delete"];
    const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const disabled = (id: string) => byId(id)?.getAttribute("aria-disabled") === "true";

    async function browse(connectionState: "connected" | "reconnecting") {
      installBackend({
        session_list_files: () => [entry("app.log"), entry("data", true)],
        session_delete_file: () => undefined,
      });
      seedAgentSession("ssh", "ssh-on-agent", connectionState);
      await renderBrowser();
    }

    async function openRowMenu(name: string) {
      await act(async () => {
        (byId(`file-row-${name}`) as HTMLElement).dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true })
        );
      });
      await flushAsync();
    }

    it("says why changes are unavailable and disables them in the row menu", async () => {
      await browse("reconnecting");

      expect(byId("file-browser-agent-reconnecting")?.textContent).toBe(REASON);
      await openRowMenu("app.log");
      expect(byId("agent-reconnecting-menu-note")?.textContent).toBe(REASON);
      for (const action of CHANGES) {
        expect(disabled(`context-file-${action}`), action).toBe(true);
      }
      // Reading stays: the agent queues it until the link is back.
      expect(disabled("context-file-download")).toBe(false);
      expect(disabled("context-file-copy")).toBe(false);
    });

    it("offers every change, with no status line, once the agent is connected", async () => {
      await browse("connected");

      expect(byId("file-browser-agent-reconnecting")).toBeNull();
      await openRowMenu("app.log");
      expect(byId("agent-reconnecting-menu-note")).toBeNull();
      for (const action of CHANGES) {
        expect(disabled(`context-file-${action}`), action).toBe(false);
      }
    });

    it("stops the Delete key before its confirmation", async () => {
      await browse("reconnecting");
      const row = byId("file-row-app.log") as HTMLElement;
      await act(async () => row.click());
      await act(async () => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      });
      await flushAsync();

      expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
      expect(backend.callsTo("session_delete_file")).toHaveLength(0);
    });

    it("asks to confirm the Delete key once the agent is connected", async () => {
      await browse("connected");
      const row = byId("file-row-app.log") as HTMLElement;
      await act(async () => row.click());
      await act(async () => {
        row.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
      });
      await flushAsync();

      expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).not.toBeNull();
    });
  });
});
