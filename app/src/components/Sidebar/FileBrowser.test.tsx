import { setupSettingsRegion, seedSettings } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion, seedAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion, seedFileBrowsers } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { flushAsync } from "@/test/flushAsync";
import { pressEnterOn } from "@/test/keyboardActivate";
import { getHomeDir } from "@/services/api";
import { FileBrowser, FileMenuItems, MultiSelectMenuItems } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import { OpenTestMenu } from "@/test/OpenTestMenu";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { DEFAULT_AGENT_SETTINGS, type FileEntry } from "@/types/connection";
import { layoutState, seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction, isActionDisabled, openCopyAsText } from "@/test/fileBrowserMenu";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";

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
    getHomeDir: vi.fn(() => Promise.resolve("C:\\Users\\test")),
  };
});

let backend: FakeBackend;

/** A FileEntry with nothing set, for fixtures that name only a few fields. */
const BLANK_ENTRY: FileEntry = {
  name: "",
  path: "",
  isDirectory: false,
  size: 0,
  modified: "",
  permissions: null,
  writable: null,
};

/** Install the typed fake backend (#6151) with the browser's mount calls under `handlers`. */
function installBackend(handlers: CommandHandlers): FakeBackend {
  backend = fakeBackend({ ...FILE_BROWSER_MOUNT, ...handlers });
  return backend;
}

let container: HTMLDivElement;
let root: Root;

/** Create a minimal TerminalTab for testing. */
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

/** Set up the store so `getActiveTab` returns the given tab. */
function setActiveTab(tab: TerminalTab) {
  const panel: LeafPanel = {
    type: "leaf",
    id: tab.panelId,
    tabs: [tab],
    activeTabId: tab.id,
  };
  seedLayoutState({
    activePanelId: tab.panelId,
    rootPanel: panel,
  });
}

setupSettingsRegion();
setupAgentsRegion();
setupFileBrowsersRegion();
// Size the virtualized list so its rows mount under jsdom.
setupVirtualListSizing();

describe("FileBrowser – useFileBrowserSync", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    // Mock file listing commands to return empty entries so navigation doesn't throw.
    installBackend({
      local_list_dir: () => [],
      session_list_files: () => [],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  // --- Mode selection ---

  it("sets fileBrowserMode to 'local' for a WSL tab", async () => {
    const wslTab = makeTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu" } },
    });
    setActiveTab(wslTab);

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("local");
  });

  it("sets fileBrowserMode to 'local' for a local tab with WSL shell type", async () => {
    const localWslTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "wsl:Ubuntu" } },
    });
    setActiveTab(localWslTab);

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("local");
  });

  it("sets fileBrowserMode to 'local' for a plain local tab", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("local");
  });

  it("does not set fileBrowserMode to 'sftp' for a WSL tab even when capability claims true", async () => {
    const wslTab = makeTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Debian" } },
    });
    setActiveTab(wslTab);
    useAppStore.setState({
      connectionTypes: [
        {
          typeId: "wsl",
          displayName: "WSL",
          icon: "penguin",
          schema: { groups: [] },
          capabilities: {
            monitoring: false,
            fileBrowser: true,
            resize: true,
            persistent: true,
          },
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

    expect(currentFileBrowsersView().mode).toBe("local");
  });

  it("sets fileBrowserMode to 'none' for a settings tab", async () => {
    const settingsTab = makeTab({
      contentType: "settings",
      config: { type: "local", config: {} },
    });
    setActiveTab(settingsTab);

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  it("sets fileBrowserMode to 'none' for unsupported connection types", async () => {
    const telnetTab = makeTab({
      connectionType: "telnet",
      config: { type: "telnet", config: { host: "example.com" } },
    });
    setActiveTab(telnetTab);

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  // --- Protocol-agnostic (session-layer) browsing for non-SSH types (#1335) ---

  /** Register a desktop connection type that advertises the file-browser capability. */
  function setFileBrowserCapableType(typeId: string, displayName: string) {
    useAppStore.setState({
      connectionTypes: [
        {
          typeId,
          displayName,
          icon: "folder",
          schema: { groups: [] },
          capabilities: {
            monitoring: false,
            fileBrowser: true,
            resize: false,
            persistent: false,
          },
        },
      ],
    });
  }

  it("sets fileBrowserMode to 'session' for an FTP tab and targets the tab's session", async () => {
    const ftpTab = makeTab({
      connectionType: "ftp",
      sessionId: "ftp-sess-1",
      config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
    });
    setActiveTab(ftpTab);
    setFileBrowserCapableType("ftp", "FTP");

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    // FTP must browse through the shared session layer, not the SSH-only
    // SftpManager path — an `sftp_open` with an FTP config could never connect.
    expect(currentFileBrowsersView().mode).toBe("session");
    expect(useAppStore.getState().sessionFileBrowserId).toBe("ftp-sess-1");
  });

  it("puts an SSH tab in 'session' mode via the tab session id (#2421 convergence)", async () => {
    // Post-convergence, SSH browses through the shared session layer like FTP /
    // Docker — no `sftp_open` / SftpManager auto-connect. Its SFTP-backed session
    // still drives the dedicated transfer channel, resolved by session id.
    installBackend({
      session_has_exec_capability: () => true,
      session_list_files: () => [],
    });

    const sshTab = makeTab({
      connectionType: "ssh",
      sessionId: "ssh-sess-1",
      config: { type: "ssh", config: { host: "example.com", port: 22, username: "root" } },
    });
    setActiveTab(sshTab);
    setFileBrowserCapableType("ssh", "SSH");

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("session");
    expect(useAppStore.getState().sessionFileBrowserId).toBe("ssh-sess-1");
    // No legacy SftpManager connect was attempted.
    expect(invoke).not.toHaveBeenCalledWith("sftp_open", expect.anything());
  });

  it("sets fileBrowserMode to 'none' for an FTP tab that has no session yet", async () => {
    const ftpTab = makeTab({
      connectionType: "ftp",
      sessionId: null,
      config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
    });
    setActiveTab(ftpTab);
    setFileBrowserCapableType("ftp", "FTP");

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  it("sets fileBrowserMode to 'none' for an FTP tab when the file browser is disabled", async () => {
    const ftpTab = makeTab({
      connectionType: "ftp",
      sessionId: "ftp-sess-1",
      config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
    });
    setActiveTab(ftpTab);
    setFileBrowserCapableType("ftp", "FTP");
    seedSettings({ fileBrowserEnabled: false });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  it("sets fileBrowserMode to 'session' for a Docker tab (shared session layer)", async () => {
    const dockerTab = makeTab({
      connectionType: "docker",
      sessionId: "docker-sess-1",
      config: { type: "docker", config: { container: "web" } },
    });
    setActiveTab(dockerTab);
    setFileBrowserCapableType("docker", "Docker");

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("session");
    expect(useAppStore.getState().sessionFileBrowserId).toBe("docker-sess-1");
  });

  it("sets fileBrowserMode to 'session' for remote-session tab when agent supports file browser", async () => {
    const remoteTab = makeTab({
      connectionType: "remote-session",
      sessionId: "terminal-sess-1",
      config: {
        type: "remote-session",
        config: { agentId: "agent-1", sessionType: "local" },
      },
    });
    setActiveTab(remoteTab);
    seedAgentsRegion({
      remoteAgents: [
        {
          id: "agent-1",
          name: "Test Agent",
          config: { host: "example.com", port: 22, username: "user", authMethod: "key" },
          connectionState: "connected",
          isExpanded: false,
          capabilities: {
            connectionTypes: [
              {
                typeId: "local",
                displayName: "Local shell",
                icon: "terminal",
                schema: { groups: [] },
                capabilities: {
                  monitoring: false,
                  fileBrowser: true,
                  resize: true,
                  persistent: false,
                },
              },
            ],
            maxSessions: 10,
            availableShells: ["/bin/bash"],
            availableSerialPorts: [],
            dockerAvailable: false,
            availableDockerImages: [],
          },
          agentSettings: DEFAULT_AGENT_SETTINGS,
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

    expect(currentFileBrowsersView().mode).toBe("session");
    expect(useAppStore.getState().sessionFileBrowserId).toBe("terminal-sess-1");
  });

  it("sets fileBrowserMode to 'none' for remote-session tab when agent does not support file browser", async () => {
    const remoteTab = makeTab({
      connectionType: "remote-session",
      sessionId: "terminal-sess-2",
      config: {
        type: "remote-session",
        config: { agentId: "agent-2", sessionType: "serial" },
      },
    });
    setActiveTab(remoteTab);
    seedAgentsRegion({
      remoteAgents: [
        {
          id: "agent-2",
          name: "Test Agent 2",
          config: { host: "example.com", port: 22, username: "user", authMethod: "key" },
          connectionState: "connected",
          isExpanded: false,
          capabilities: {
            connectionTypes: [
              {
                typeId: "serial",
                displayName: "Serial",
                icon: "serial",
                schema: { groups: [] },
                capabilities: {
                  monitoring: false,
                  fileBrowser: false,
                  resize: false,
                  persistent: false,
                },
              },
            ],
            maxSessions: 10,
            availableShells: [],
            availableSerialPorts: ["/dev/ttyUSB0"],
            dockerAvailable: false,
            availableDockerImages: [],
          },
          agentSettings: DEFAULT_AGENT_SETTINGS,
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

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  it("sets fileBrowserMode to 'none' for remote-session tab when no agent found", async () => {
    const remoteTab = makeTab({
      connectionType: "remote-session",
      sessionId: "terminal-sess-3",
      config: {
        type: "remote-session",
        config: { agentId: "nonexistent-agent", sessionType: "local" },
      },
    });
    setActiveTab(remoteTab);
    seedAgentsRegion({ remoteAgents: [] });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().mode).toBe("none");
  });

  // --- Navigation path conversion ---

  it("navigates to WSL UNC root when WSL tab has no CWD", async () => {
    const wslTab = makeTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "FedoraLinux-43" } },
    });
    setActiveTab(wslTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("//wsl$/FedoraLinux-43/");
  });

  it("converts WSL /mnt/c CWD to Windows drive path for file browser", async () => {
    const wslTab = makeTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu" } },
    });
    setActiveTab(wslTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "/mnt/c/Users/richtera" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/Users/richtera");
  });

  it("converts native WSL Linux path to UNC path for file browser", async () => {
    const wslTab = makeTab({
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu" } },
    });
    setActiveTab(wslTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "/home/user/projects" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("//wsl$/Ubuntu/home/user/projects");
  });

  it("converts CWD for local tab with WSL shell type", async () => {
    const localWslTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "wsl:Debian" } },
    });
    setActiveTab(localWslTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "/mnt/d/work" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("D:/work");
  });

  it("does not apply WSL path conversion for plain local tabs", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "C:/Users/richtera" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/Users/richtera");
  });

  // Regression test for #555: PowerShell reports CWD via OSC 9;9 with backslashes.
  // navigateLocal must normalize them so navigateUp and path display work correctly.
  it("normalizes Windows backslash CWD to forward slashes for local tab (#555)", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "C:\\Users\\testuser" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/Users/testuser");
  });

  // --- CWD follow across tab switches (MT-FB-08/09/10, #3694) ---

  /** Seed one leaf panel holding `tabs`, with `activeId` as the active tab. */
  function seedTabs(tabs: TerminalTab[], activeId: string) {
    const panel: LeafPanel = {
      type: "leaf",
      id: "panel-1",
      tabs: tabs.map((t) => ({ ...t, isActive: t.id === activeId })),
      activeTabId: activeId,
    };
    seedLayoutState({ activePanelId: "panel-1", rootPanel: panel });
  }

  async function renderBrowser() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  async function activate(tabs: TerminalTab[], activeId: string) {
    await act(async () => {
      seedTabs(tabs, activeId);
    });
    await flushAsync();
  }

  it("shows the Windows home for a PowerShell tab without CWD, then returns to WSL (MT-FB-08/09)", async () => {
    const wslTab = makeTab({
      id: "tab-wsl",
      sessionId: "sess-wsl",
      connectionType: "wsl",
      config: { type: "wsl", config: { distribution: "Ubuntu" } },
    });
    const psTab = makeTab({
      id: "tab-ps",
      sessionId: "sess-ps",
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    const tabs = [wslTab, psTab];
    seedTabs(tabs, "tab-wsl");
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-wsl": "/home/user/projects" },
    });

    await renderBrowser();
    expect(currentFileBrowsersView().local.path).toBe("//wsl$/Ubuntu/home/user/projects");

    // MT-FB-08: PowerShell tab has no reported CWD → the (mocked) Windows home.
    await activate(tabs, "tab-ps");
    expect(currentFileBrowsersView().mode).toBe("local");
    expect(currentFileBrowsersView().local.path).toBe("C:/Users/test");

    // MT-FB-09: switching back to the WSL tab restores its WSL path.
    await activate(tabs, "tab-wsl");
    expect(currentFileBrowsersView().local.path).toBe("//wsl$/Ubuntu/home/user/projects");
  });

  it("shows home, not the previous tab's path, for a tab without OSC 7 CWD (MT-FB-10)", async () => {
    vi.mocked(getHomeDir).mockResolvedValue("/home/tester");
    const first = makeTab({
      id: "tab-a",
      sessionId: "sess-a",
      config: { type: "local", config: { shell: "zsh" } },
    });
    const second = makeTab({
      id: "tab-b",
      sessionId: "sess-b",
      config: { type: "local", config: { shell: "bash" } },
    });
    const tabs = [first, second];
    seedTabs(tabs, "tab-a");
    useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-a": "/tmp/x" } });

    await renderBrowser();
    expect(currentFileBrowsersView().local.path).toBe("/tmp/x");

    await activate(tabs, "tab-b");
    expect(currentFileBrowsersView().local.path).toBe("/home/tester");
    expect(currentFileBrowsersView().local.path).not.toBe("/tmp/x");
    // Restore the module-level default (clearAllMocks keeps implementations).
    vi.mocked(getHomeDir).mockResolvedValue("C:\\Users\\test");
  });
});

describe("FileBrowser – Copy/Cut/Paste UI", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    installBackend({
      local_list_dir: () => [
        { ...BLANK_ENTRY, name: "test.txt", path: "/home/test.txt", size: 10 },
        { ...BLANK_ENTRY, name: "mydir", path: "/home/mydir", isDirectory: true },
      ],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("renders paste button in toolbar when in local mode", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    // An empty clipboard leaves Paste a disabled entry of the "…" menu (#5520).
    expect(container.querySelector('[data-testid="file-browser-paste"]')).toBeNull();
    const pasteItem = await findFileBrowserAction("file-browser-paste");
    expect(pasteItem).toBeTruthy();
    expect(isActionDisabled(pasteItem!)).toBe(true);
  });

  it("enables paste button when clipboard has content", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });
    seedFileBrowsers({
      clipboard: {
        entries: [
          {
            name: "copied.txt",
            path: "/home/copied.txt",
            isDirectory: false,
            size: 5,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        operation: "copy",
        sourceMode: "local",
        sourcePath: "/home",
      },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const pasteBtn = container.querySelector('[data-testid="file-browser-paste"]');
    expect(pasteBtn).toBeTruthy();
    expect((pasteBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it("sets clipboard state via store setFileClipboard for copy", () => {
    const entry: FileEntry = {
      name: "test.txt",
      path: "/home/test.txt",
      isDirectory: false,
      size: 10,
      modified: "",
      permissions: null,
      writable: null,
    };
    useAppStore.getState().setFileClipboard({
      entries: [entry],
      operation: "copy",
      sourceMode: "local",
      sourcePath: "/home",
    });

    const clipboard = currentFileBrowsersView().clipboard;
    expect(clipboard).not.toBeNull();
    expect(clipboard?.entries[0].name).toBe("test.txt");
    expect(clipboard?.operation).toBe("copy");
    expect(clipboard?.sourceMode).toBe("local");
  });

  it("sets clipboard state via store setFileClipboard for cut", () => {
    const entry: FileEntry = {
      name: "mydir",
      path: "/home/mydir",
      isDirectory: true,
      size: 0,
      modified: "",
      permissions: null,
      writable: null,
    };
    useAppStore.getState().setFileClipboard({
      entries: [entry],
      operation: "cut",
      sourceMode: "local",
      sourcePath: "/home",
    });

    const clipboard = currentFileBrowsersView().clipboard;
    expect(clipboard).not.toBeNull();
    expect(clipboard?.entries[0].name).toBe("mydir");
    expect(clipboard?.operation).toBe("cut");
    expect(clipboard?.sourceMode).toBe("local");
  });

  it("clears clipboard when setFileClipboard is called with null", () => {
    const entry: FileEntry = {
      name: "test.txt",
      path: "/home/test.txt",
      isDirectory: false,
      size: 10,
      modified: "",
      permissions: null,
      writable: null,
    };
    useAppStore.getState().setFileClipboard({
      entries: [entry],
      operation: "copy",
      sourceMode: "local",
      sourcePath: "/home",
    });
    expect(currentFileBrowsersView().clipboard).not.toBeNull();

    useAppStore.getState().setFileClipboard(null);
    expect(currentFileBrowsersView().clipboard).toBeNull();
  });
});

describe("FileBrowser – Copy Name / Copy Path", () => {
  const fileEntry: FileEntry = {
    name: "notes.txt",
    path: "/home/user/notes.txt",
    isDirectory: false,
    size: 42,
    modified: "2026-01-01T00:00:00Z",
    permissions: null,
    writable: null,
  };
  const dirEntry: FileEntry = {
    name: "projects",
    path: "/home/user/projects",
    isDirectory: true,
    size: 0,
    modified: "2026-01-01T00:00:00Z",
    permissions: null,
    writable: null,
  };

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    vi.clearAllMocks();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("shows Copy Name and Copy Path items for a file", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={fileEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    expect(document.querySelector('[data-testid="file-menu-copy-name"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="file-menu-copy-path"]')).toBeTruthy();
  });

  it("shows Copy Name and Copy Path items for a directory", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={dirEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    expect(document.querySelector('[data-testid="file-menu-copy-name"]')).toBeTruthy();
    expect(document.querySelector('[data-testid="file-menu-copy-path"]')).toBeTruthy();
  });

  it("triggers copyName action when Copy Name is clicked", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={fileEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    const item = document.querySelector('[data-testid="file-menu-copy-name"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(onAction).toHaveBeenCalledWith(fileEntry, "copyName");
  });

  it("triggers copyPath action when Copy Path is clicked", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={fileEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    const item = document.querySelector('[data-testid="file-menu-copy-path"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(onAction).toHaveBeenCalledWith(fileEntry, "copyPath");
  });

  it("triggers copyName action for a directory", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={dirEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    const item = document.querySelector('[data-testid="file-menu-copy-name"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(onAction).toHaveBeenCalledWith(dirEntry, "copyName");
  });

  it("triggers copyPath action for a directory", async () => {
    const onAction = vi.fn();
    await act(async () => {
      root.render(
        <OpenTestMenu container={container}>
          <FileMenuItems
            entry={dirEntry}
            vscodeAvailable={false}
            onNavigate={vi.fn()}
            onContextAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
            testIdPrefix="file-menu"
          />
        </OpenTestMenu>
      );
    });
    await flushAsync();
    await openCopyAsText();

    const item = document.querySelector('[data-testid="file-menu-copy-path"]') as HTMLElement;
    act(() => {
      item.click();
    });

    expect(onAction).toHaveBeenCalledWith(dirEntry, "copyPath");
  });
});

describe("FileBrowser – Multi-file selection", () => {
  const entries: FileEntry[] = [
    {
      name: "alpha.txt",
      path: "/home/alpha.txt",
      isDirectory: false,
      size: 10,
      modified: "",
      permissions: null,
      writable: null,
    },
    {
      name: "beta.txt",
      path: "/home/beta.txt",
      isDirectory: false,
      size: 20,
      modified: "",
      permissions: null,
      writable: null,
    },
    {
      name: "gamma.txt",
      path: "/home/gamma.txt",
      isDirectory: false,
      size: 30,
      modified: "",
      permissions: null,
      writable: null,
    },
  ];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    installBackend({
      local_list_dir: () => entries,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("selects a single file on plain click", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const row = container.querySelector('[data-testid="file-row-alpha.txt"]') as HTMLElement;
    act(() => {
      row.click();
    });

    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      1
    );
  });

  it("adds to selection on Ctrl+click", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const alpha = container.querySelector('[data-testid="file-row-alpha.txt"]') as HTMLElement;
    const beta = container.querySelector('[data-testid="file-row-beta.txt"]') as HTMLElement;

    act(() => {
      alpha.click();
    });
    act(() => {
      beta.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });

    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      2
    );
  });

  it("deselects an already-selected file on Ctrl+click", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const alpha = container.querySelector('[data-testid="file-row-alpha.txt"]') as HTMLElement;

    act(() => {
      alpha.click();
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      1
    );

    act(() => {
      alpha.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      0
    );
  });

  it("selects a range on Shift+click", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const alpha = container.querySelector('[data-testid="file-row-alpha.txt"]') as HTMLElement;
    const gamma = container.querySelector('[data-testid="file-row-gamma.txt"]') as HTMLElement;

    act(() => {
      alpha.click();
    });
    act(() => {
      gamma.dispatchEvent(new MouseEvent("click", { shiftKey: true, bubbles: true }));
    });

    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      3
    );
  });

  it("replaces selection on plain click after multi-select", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const alpha = container.querySelector('[data-testid="file-row-alpha.txt"]') as HTMLElement;
    const beta = container.querySelector('[data-testid="file-row-beta.txt"]') as HTMLElement;
    const gamma = container.querySelector('[data-testid="file-row-gamma.txt"]') as HTMLElement;

    // Select alpha and beta
    act(() => {
      alpha.click();
    });
    act(() => {
      beta.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      2
    );

    // Plain click on gamma — should replace selection
    act(() => {
      gamma.click();
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      1
    );
    expect(
      container
        .querySelector('[data-testid="file-row-gamma.txt"]')
        ?.closest(".file-browser__row-wrapper")
        ?.classList.contains("ui-row--selected")
    ).toBe(true);
  });
});

describe("FileBrowser – MultiSelectMenuItems", () => {
  let localContainer: HTMLDivElement;
  let localRoot: Root;

  beforeEach(() => {
    localContainer = document.createElement("div");
    document.body.appendChild(localContainer);
    localRoot = createRoot(localContainer);
  });

  afterEach(() => {
    act(() => {
      localRoot.unmount();
    });
    localContainer.remove();
  });

  it("shows correct item count label", () => {
    act(() => {
      localRoot.render(
        <OpenTestMenu container={localContainer}>
          <MultiSelectMenuItems
            count={3}
            onAction={vi.fn()}
            onPaste={vi.fn()}
            hasClipboard={false}
          />
        </OpenTestMenu>
      );
    });

    expect(
      localContainer.querySelector('[data-testid="multi-select-copy"]')?.textContent
    ).toContain("3");
    expect(
      localContainer.querySelector('[data-testid="multi-select-delete"]')?.textContent
    ).toContain("3");
  });

  it("calls onAction with 'delete' when Delete is clicked", () => {
    const onAction = vi.fn();
    act(() => {
      localRoot.render(
        <OpenTestMenu container={localContainer}>
          <MultiSelectMenuItems
            count={2}
            onAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
          />
        </OpenTestMenu>
      );
    });

    act(() => {
      (localContainer.querySelector('[data-testid="multi-select-delete"]') as HTMLElement).click();
    });

    expect(onAction).toHaveBeenCalledWith("delete");
  });

  it("calls onAction with 'copy' when Copy is clicked", () => {
    const onAction = vi.fn();
    act(() => {
      localRoot.render(
        <OpenTestMenu container={localContainer}>
          <MultiSelectMenuItems
            count={2}
            onAction={onAction}
            onPaste={vi.fn()}
            hasClipboard={false}
          />
        </OpenTestMenu>
      );
    });

    act(() => {
      (localContainer.querySelector('[data-testid="multi-select-copy"]') as HTMLElement).click();
    });

    expect(onAction).toHaveBeenCalledWith("copy");
  });
});

// Regression tests for #555: Windows navigate-up and Up button disable state.
describe("FileBrowser – Windows navigate-up (#555)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    installBackend({
      local_list_dir: () => [],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("navigateLocal normalizes backslash path and Up button navigates to parent", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "C:\\Users\\testuser" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    // Path should be normalized
    expect(currentFileBrowsersView().local.path).toBe("C:/Users/testuser");

    // Click the Up button — should navigate to "C:/Users"
    const upBtn = container.querySelector('[data-testid="file-browser-up"]') as HTMLButtonElement;
    expect(upBtn.disabled).toBe(false);

    await act(async () => {
      upBtn.click();
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/Users");
  });

  it("Up button is disabled at Windows drive root (C:/)", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);
    // Drive CWD through tabCwds so the sync hook navigates there (not to getHomeDir)
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "C:/" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/");
    const upBtn = container.querySelector('[data-testid="file-browser-up"]') as HTMLButtonElement;
    expect(upBtn.disabled).toBe(true);
  });

  it("navigating up from C:/Users stops at drive root C:/", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: { shell: "powershell" } },
    });
    setActiveTab(localTab);
    // Drive CWD through tabCwds so the sync hook navigates there (not to getHomeDir)
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "C:/Users" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const upBtn = container.querySelector('[data-testid="file-browser-up"]') as HTMLButtonElement;
    expect(upBtn.disabled).toBe(false);

    await act(async () => {
      upBtn.click();
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("C:/");
  });
});

describe("FileBrowser – session mode initial path (#630)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    installBackend({
      session_list_files: () => [],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("navigates to ~ when entering session mode with no CWD", async () => {
    useAppStore.setState({ sessionFileBrowserId: "sess-remote" });
    seedFileBrowsers({
      mode: "session",
      session: { path: "/", entries: [], loading: false, error: null },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const calls = backend.callsTo("session_list_files");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0].path).toBe("~");
  });

  it("re-navigates a session whose pane still shows another session's listing (#4017)", async () => {
    // Regression: the pane is one view across sessions. After switching to a
    // session that reports no cwd (an SFTP-only or FTP host), the previous
    // session's entries counted as "already loaded", so the browser stayed on
    // that session's directory — and an upload landed there (`/etc`).
    installBackend({
      session_list_files: () => [
        {
          name: "passwd",
          path: "/etc/passwd",
          isDirectory: false,
          size: 1,
          modified: "",
          permissions: null,
          writable: null,
        },
      ],
    });
    await act(async () => {
      await useAppStore.getState().navigateSession("sess-old", "/etc");
    });
    expect(currentFileBrowsersView().session.entries).toHaveLength(1);
    backend.clearCalls();

    useAppStore.setState({ sessionFileBrowserId: "sess-new" });
    seedFileBrowsers({ mode: "session", session: currentFileBrowsersView().session });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    expect(backend.callsTo("session_list_files")).toContainEqual({
      sessionId: "sess-new",
      path: "~",
    });
  });
});

describe("FileBrowser – Go to Terminal CWD button", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());

    installBackend({
      local_list_dir: () => [],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("button is disabled when no CWD is available", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files" });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const btn = await findFileBrowserAction("file-browser-go-to-cwd");
    expect(btn).toBeTruthy();
    expect(isActionDisabled(btn!)).toBe(true);
  });

  it("button is enabled when a CWD is available", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "/home/user/projects" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    const btn = await findFileBrowserAction("file-browser-go-to-cwd");
    expect(isActionDisabled(btn!)).toBe(false);
  });

  it("clicking the button navigates to the terminal CWD", async () => {
    const localTab = makeTab({
      connectionType: "local",
      config: { type: "local", config: {} },
    });
    setActiveTab(localTab);
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: { "tab-1": "/home/user/projects" },
    });

    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();

    // Manually navigate away
    await act(async () => {
      useAppStore.getState().navigateLocal("/home/user");
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/home/user");

    // Click the Go to CWD button
    const btn = await findFileBrowserAction("file-browser-go-to-cwd");
    await act(async () => {
      btn!.click();
    });
    await flushAsync();

    expect(currentFileBrowsersView().local.path).toBe("/home/user/projects");
  });

  /** An SSH tab (a session browser) whose shell reported `cwd`, rendered. */
  async function renderSshTab(cwd?: string) {
    installBackend({
      session_has_exec_capability: () => true,
      session_list_files: () => [],
    });
    setActiveTab(
      makeTab({
        connectionType: "ssh",
        sessionId: "ssh-sess-1",
        config: { type: "ssh", config: { host: "example.com", port: 22, username: "root" } },
      })
    );
    useAppStore.setState({
      sidebarView: "files",
      tabCwds: cwd ? { "tab-1": cwd } : {},
      connectionTypes: [
        {
          typeId: "ssh",
          displayName: "SSH",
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

  it("navigates a remote (session) browser back to the terminal's folder (#8929)", async () => {
    await renderSshTab("/srv/app");
    expect(currentFileBrowsersView().mode).toBe("session");
    expect(currentFileBrowsersView().session.path).toBe("/srv/app");

    // Browse away from the shell's folder.
    await act(async () => {
      await useAppStore.getState().navigateSession("ssh-sess-1", "/etc");
    });
    await flushAsync();
    expect(currentFileBrowsersView().session.path).toBe("/etc");

    const btn = await findFileBrowserAction("file-browser-go-to-cwd");
    expect(isActionDisabled(btn!)).toBe(false);
    await act(async () => {
      btn!.click();
    });
    await flushAsync();

    expect(currentFileBrowsersView().session.path).toBe("/srv/app");
    expect(backend.callsTo("session_list_files")).toContainEqual(
      expect.objectContaining({ sessionId: "ssh-sess-1", path: "/srv/app" })
    );
  });

  it("disables the entry with its reason when the shell reported no folder (#8929)", async () => {
    await renderSshTab();
    const btn = await findFileBrowserAction("file-browser-go-to-cwd");
    expect(isActionDisabled(btn!)).toBe(true);
    expect(btn!.textContent?.trim()).toBe(
      "Go to the terminal's folder (the terminal hasn't reported its folder)"
    );
  });
});

// (Removed in #2421) The SFTP failed-connect recovery UI (S1) tests covered the
// SSH SFTP auto-connect flow, which the convergence retires: SSH now browses
// through the session layer, so no tab auto-connects an SftpManager session and
// the sftp connect-failure placeholder is unreachable. The placeholder + Retry/
// Dismiss controls are dead code removed with the sftp model in #2422 (B4).

describe("FileBrowser – navigation UX (#1361)", () => {
  const navEntries = [
    {
      name: "adir",
      path: "/home/adir",
      isDirectory: true,
      size: 0,
      modified: "2026-01-05T00:00:00Z",
      permissions: null,
      writable: null,
    },
    {
      name: "bdir",
      path: "/home/bdir",
      isDirectory: true,
      size: 0,
      modified: "2026-01-04T00:00:00Z",
      permissions: null,
      writable: null,
    },
    {
      name: "big.log",
      path: "/home/big.log",
      isDirectory: false,
      size: 900,
      modified: "2026-01-01T00:00:00Z",
      permissions: null,
      writable: null,
    },
    {
      name: "small.txt",
      path: "/home/small.txt",
      isDirectory: false,
      size: 5,
      modified: "2026-01-02T00:00:00Z",
      permissions: null,
      writable: null,
    },
  ];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    installBackend({
      local_list_dir: () => navEntries,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  /** Set a controlled input's value the way React expects (native setter + input event). */
  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function renderLocalAt(path: string) {
    const localTab = makeTab({ connectionType: "local", config: { type: "local", config: {} } });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-1": path } });
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it("renders a clickable breadcrumb for the current path", async () => {
    await renderLocalAt("/home");
    const crumbs = container.querySelectorAll('[data-testid^="file-browser-crumb-"]');
    const labels = Array.from(crumbs).map((c) => c.textContent);
    expect(labels).toEqual(["/", "home"]);
  });

  it("navigates when a breadcrumb segment is clicked", async () => {
    await renderLocalAt("/home");
    const rootCrumb = container.querySelectorAll(
      '[data-testid^="file-browser-crumb-"]'
    )[0] as HTMLElement;
    await act(async () => {
      rootCrumb.click();
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/");
  });

  it("reveals a path input prefilled with the current path when edit is clicked", async () => {
    await renderLocalAt("/home");
    const editBtn = container.querySelector(
      '[data-testid="file-browser-path-edit"]'
    ) as HTMLElement;
    await act(async () => {
      editBtn.click();
    });
    const input = container.querySelector(
      '[data-testid="file-browser-path-input"]'
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.value).toBe("/home");
  });

  it("navigates to a typed path on Enter", async () => {
    await renderLocalAt("/home");
    const editBtn = container.querySelector(
      '[data-testid="file-browser-path-edit"]'
    ) as HTMLElement;
    await act(async () => {
      editBtn.click();
    });
    const input = container.querySelector(
      '[data-testid="file-browser-path-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "/var/log");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/var/log");
  });

  it("cancels path editing on Escape without navigating", async () => {
    await renderLocalAt("/home");
    const editBtn = container.querySelector(
      '[data-testid="file-browser-path-edit"]'
    ) as HTMLElement;
    await act(async () => {
      editBtn.click();
    });
    const input = container.querySelector(
      '[data-testid="file-browser-path-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "/should/not/apply");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="file-browser-path-input"]')).toBeNull();
    expect(currentFileBrowsersView().local.path).toBe("/home");
  });

  it("edits the path on Ctrl+L from the focused list (#5540)", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(
        new KeyboardEvent("keydown", { key: "l", code: "KeyL", ctrlKey: true, bubbles: true })
      );
    });
    const input = container.querySelector(
      '[data-testid="file-browser-path-input"]'
    ) as HTMLInputElement;
    expect(input?.value).toBe("/home");
  });

  it("edits the path when the current folder's segment is clicked (#5540)", async () => {
    await renderLocalAt("/home");
    await act(async () => {
      (container.querySelector('[data-testid="file-browser-crumb-home"]') as HTMLElement).click();
    });
    expect(currentFileBrowsersView().local.path).toBe("/home");
    expect(container.querySelector('[data-testid="file-browser-path-input"]')).toBeTruthy();
  });

  it("filters the list by name", async () => {
    await renderLocalAt("/home");
    const filter = container.querySelector(
      '[data-testid="file-browser-filter"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(filter, "dir");
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="file-row-adir"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-row-bdir"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-row-small.txt"]')).toBeNull();
  });

  it("uses the one sidebar search: Search files, and the shared no-results state (#8572)", async () => {
    await renderLocalAt("/home");
    const filter = container.querySelector(
      '[data-testid="file-browser-filter"]'
    ) as HTMLInputElement;
    expect(filter.placeholder).toBe("Search files");
    expect(filter.getAttribute("aria-label")).toBe("Search files");
    expect(filter.closest(".sidebar-search")).toBeTruthy();
    await act(async () => {
      setInputValue(filter, "zzqx");
    });
    await flushAsync();
    const block = container.querySelector('[data-testid="file-browser-no-results"]');
    expect(block?.textContent).toContain("No files match");
    expect(block?.textContent).toContain("zzqx");
    expect(container.textContent).not.toContain("This folder is empty");
    // The sort headers give way to the block, which sits right under the field.
    expect(container.querySelector(".file-browser__columns")).toBeNull();
    expect(filter.closest(".sidebar-search")?.nextElementSibling).toBe(block);
    await act(async () => {
      (
        container.querySelector('[data-testid="file-browser-no-results-clear"]') as HTMLElement
      ).click();
    });
    await flushAsync();
    expect(filter.value).toBe("");
    expect(container.querySelector('[data-testid="file-browser-no-results"]')).toBeNull();
    expect(container.querySelector('[data-testid="file-row-adir"]')).toBeTruthy();
  });

  it("highlights the search's match in a file row's name (#8603)", async () => {
    await renderLocalAt("/home");
    const filter = container.querySelector(
      '[data-testid="file-browser-filter"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(filter, "DIR");
    });
    await flushAsync();
    const row = container.querySelector('[data-testid="file-row-adir"]');
    expect(row?.querySelector("mark.search-match")?.textContent).toBe("dir");
    await act(async () => {
      setInputValue(filter, "");
    });
    await flushAsync();
    expect(container.querySelector('[data-testid="file-row-adir"] mark')).toBeNull();
  });

  it("opens the focused directory with ArrowDown + Enter", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    // active starts at index 0 (adir); ArrowDown → bdir; Enter opens it.
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/home/bdir");
  });

  it("navigates up a level on Backspace", async () => {
    await renderLocalAt("/home/adir");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/home");
  });

  it("selects all entries with Ctrl+A", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      navEntries.length
    );
  });

  it("shows an 'N selected' indicator when multiple rows are selected", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    const indicator = container.querySelector('[data-testid="file-browser-selected-count"]');
    expect(indicator?.textContent).toContain(String(navEntries.length));
  });

  it("shows the 'N selected' line above the rows, under the column header (#10047)", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    const line = container.querySelector('[data-testid="file-browser-selected-count"]')!;
    const header = container.querySelector(".file-browser__columns")!;
    expect(line.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(header.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a keyboard Clear puts focus back on the list's cursor row (#10019)", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    const cursor = list.querySelector<HTMLElement>('[role="option"][tabindex="0"]')!;
    act(() => cursor.focus());
    await act(async () => {
      cursor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true })
      );
    });
    const clear = container.querySelector<HTMLElement>(
      '[data-testid="file-browser-selected-clear"]'
    )!;
    pressEnterOn(clear);
    expect(container.querySelector('[data-testid="file-browser-selected-count"]')).toBeNull();
    const active = document.activeElement as HTMLElement;
    expect(list.contains(active)).toBe(true);
    expect(active.getAttribute("role")).toBe("option");
    expect(active).toBe(cursor);
  });

  it("clears the selection on Escape", async () => {
    await renderLocalAt("/home");
    const list = container.querySelector('[data-testid="file-browser-list"]') as HTMLElement;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
    });
    expect(
      container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length
    ).toBeGreaterThan(0);
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelectorAll(".file-browser__row-wrapper.ui-row--selected").length).toBe(
      0
    );
  });

  it("shows no permanent 'Drop files here' footer (only the drag overlay, #5624)", async () => {
    await renderLocalAt("/home");
    expect(container.querySelector('[data-testid="file-browser-drop-hint"]')).toBeNull();
    expect(container.textContent).not.toContain("Drop files here");
  });

  it("sorts files by size when the size column header is clicked", async () => {
    await renderLocalAt("/home");
    const sizeHeader = container.querySelector(
      '[data-testid="file-browser-sort-size"]'
    ) as HTMLElement;
    await act(async () => {
      sizeHeader.click();
    });
    const rows = Array.from(
      container.querySelectorAll('[data-testid^="file-row-"]:not([data-testid^="file-row-menu-"])')
    ).map((r) => r.getAttribute("data-testid"));
    // Directories always first; files sorted by size ascending: small.txt (5) before big.log (900).
    expect(rows).toEqual([
      "file-row-adir",
      "file-row-bdir",
      "file-row-small.txt",
      "file-row-big.log",
    ]);
  });

  it("renders a modified-time column for file rows", async () => {
    await renderLocalAt("/home");
    const modifiedCells = container.querySelectorAll(".file-browser__modified");
    expect(modifiedCells.length).toBeGreaterThan(0);
  });
});

describe("FileBrowser – symlinks (#1513)", () => {
  const symlinkEntries: FileEntry[] = [
    {
      name: "mylink",
      path: "/home/mylink",
      isDirectory: false,
      size: 7,
      modified: "2026-01-05T00:00:00Z",
      permissions: "rwxrwxrwx",
      writable: true,
      isSymlink: true,
      symlinkTarget: "/etc/target",
    },
    {
      name: "plain.txt",
      path: "/home/plain.txt",
      isDirectory: false,
      size: 5,
      modified: "2026-01-02T00:00:00Z",
      permissions: "rw-r--r--",
      writable: true,
      isSymlink: false,
      symlinkTarget: null,
    },
  ];

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    installBackend({
      local_list_dir: () => symlinkEntries,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  async function renderAt(path: string) {
    const localTab = makeTab({ connectionType: "local", config: { type: "local", config: {} } });
    setActiveTab(localTab);
    useAppStore.setState({ sidebarView: "files", tabCwds: { "tab-1": path } });
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  it("renders a distinct symlink icon only on the link row", async () => {
    await renderAt("/home");
    const linkRow = container.querySelector('[data-testid="file-row-mylink"]');
    const plainRow = container.querySelector('[data-testid="file-row-plain.txt"]');
    expect(linkRow?.querySelector(".file-browser__icon--symlink")).toBeTruthy();
    expect(plainRow?.querySelector(".file-browser__icon--symlink")).toBeNull();
  });

  it("shows the link target in the row", async () => {
    await renderAt("/home");
    const target = container.querySelector('[data-testid="file-row-target-mylink"]');
    expect(target?.classList.contains("file-browser__symlink-target")).toBe(true);
    expect(target?.textContent).toContain("/etc/target");
    // Cut in its middle at the last segment, named in the shared tooltip (#6661).
    expect(target?.querySelector(".ui-truncate__tail")?.textContent).toBe("target");
    expect(target?.querySelector("[data-full-text-tooltip]")).not.toBeNull();
  });

  it("gives the link's name priority over its target (#6661)", async () => {
    await renderAt("/home");
    const linkName = container.querySelector('[data-testid="file-row-mylink"] .file-browser__name');
    const plainName = container.querySelector(
      '[data-testid="file-row-plain.txt"] .file-browser__name'
    );
    expect(linkName?.classList.contains("file-browser__name--link")).toBe(true);
    expect(plainName?.classList.contains("file-browser__name--link")).toBe(false);
  });

  it("follows the symlink to its resolved target on double-click", async () => {
    await renderAt("/home");
    const linkRow = container.querySelector('[data-testid="file-row-mylink"]') as HTMLButtonElement;
    await act(async () => {
      linkRow.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flushAsync();
    expect(currentFileBrowsersView().local.path).toBe("/etc/target");
  });
});

// --- Editor tabs backed by the session layer (#1557) ---
describe("FileBrowser – session-layer editor tabs (#1557)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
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

  async function renderBrowser() {
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
  }

  /** An editor tab carries a dummy local config; only its editorMeta matters here. */
  function makeEditorTab(editorMeta: TerminalTab["editorMeta"]): TerminalTab {
    return makeTab({
      id: "tab-editor-1",
      connectionType: "local",
      contentType: "editor",
      config: { type: "local", config: {} },
      editorMeta,
    });
  }

  it("puts a session-backed editor tab in 'session' mode, not 'sftp'", async () => {
    setActiveTab(
      makeEditorTab({
        filePath: "/srv/app/config.yml",
        isRemote: true,
        sessionBrowser: { sessionId: "ftp-sess-1", connectionType: "ftp" },
      })
    );

    await renderBrowser();

    // Falling into "sftp" here would point the browser at an SftpManager
    // session that does not exist for an FTP/Docker/agent-backed tab.
    expect(currentFileBrowsersView().mode).toBe("session");
    expect(useAppStore.getState().sessionFileBrowserId).toBe("ftp-sess-1");
  });

  it("keeps a local editor tab in 'local' mode", async () => {
    setActiveTab(makeEditorTab({ filePath: "/home/me/notes.txt", isRemote: false }));

    await renderBrowser();

    expect(currentFileBrowsersView().mode).toBe("local");
  });

  it("opens a session-backed editor tab when a file is activated in session mode", async () => {
    const ftpTab = makeTab({
      connectionType: "ftp",
      sessionId: "ftp-sess-1",
      config: { type: "ftp", config: { host: "ftp.example.com", port: 21 } },
    });
    setActiveTab(ftpTab);
    useAppStore.setState({
      connectionTypes: [
        {
          typeId: "ftp",
          displayName: "FTP",
          icon: "folder",
          schema: { groups: [] },
          capabilities: {
            monitoring: false,
            fileBrowser: true,
            resize: false,
            persistent: false,
          },
        },
      ],
    });

    await renderBrowser();
    await flushAsync();
    expect(currentFileBrowsersView().mode).toBe("session");

    const entry: FileEntry = {
      name: "config.yml",
      path: "/srv/app/config.yml",
      isDirectory: false,
      size: 12,
      modified: "2026-07-17T00:00:00Z",
      permissions: "-rw-r--r--",
      writable: true,
    };
    act(() => {
      seedFileBrowsers({
        session: { path: "/srv/app", entries: [entry], loading: false, error: null },
      });
    });

    // Double-clicking a file is the same code path as the "Edit" context item.
    const row = container.querySelector('[data-testid="file-row-config.yml"]') as HTMLElement;
    expect(row).not.toBeNull();
    act(() => {
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flushAsync();

    const editorTab = (layoutState().rootPanel as LeafPanel).tabs.find(
      (t) => t.contentType === "editor"
    );
    expect(editorTab).toBeDefined();
    expect(editorTab?.editorMeta).toMatchObject({
      filePath: "/srv/app/config.yml",
      isRemote: true,
      permissions: "-rw-r--r--",
      sessionBrowser: { sessionId: "ftp-sess-1", connectionType: "ftp" },
    });
  });

  it("shows a double-clicked local binary file in its folder instead of opening the editor (#8661)", async () => {
    installBackend({
      local_list_dir: () => [],
      session_list_files: () => [],
      local_open_folder: () => undefined,
    });
    setActiveTab(makeTab({}));
    await renderBrowser();
    expect(currentFileBrowsersView().mode).toBe("local");

    const entry: FileEntry = {
      ...BLANK_ENTRY,
      name: "logo.png",
      path: "/home/me/pics/logo.png",
      size: 2048,
    };
    act(() => {
      seedFileBrowsers({
        local: { path: "/home/me/pics", entries: [entry], loading: false, error: null },
      });
    });

    const row = container.querySelector('[data-testid="file-row-logo.png"]') as HTMLElement;
    expect(row).not.toBeNull();
    act(() => {
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    await flushAsync();

    expect(backend.callsTo("local_open_folder")).toEqual([{ path: "/home/me/pics" }]);
    const editorTab = (layoutState().rootPanel as LeafPanel).tabs.find(
      (t) => t.contentType === "editor"
    );
    expect(editorTab).toBeUndefined();
  });
});

describe("FileBrowser – failed-listing recovery controls", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    useAppStore.setState({ sidebarView: "files" });

    installBackend({
      session_has_exec_capability: () => true,
      session_list_files: () => [],
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  /** Render a connected SSH session browser whose last directory listing failed. */
  async function renderFailedSessionBrowser() {
    const sshTab = makeTab({
      connectionType: "ssh",
      sessionId: "ssh-sess-1",
      config: { type: "ssh", config: { host: "example.com", port: 22, username: "root" } },
    });
    setActiveTab(sshTab);
    useAppStore.setState({
      sessionFileBrowserId: "ssh-sess-1",
      connectionTypes: [
        {
          typeId: "ssh",
          displayName: "SSH",
          icon: "folder",
          schema: { groups: [] },
          capabilities: {
            monitoring: false,
            fileBrowser: true,
            resize: false,
            persistent: false,
          },
        },
      ],
    });
    // Keep a last-good listing so the auto-navigate effect stays idle and the
    // seeded failure survives to render (mirrors a failed refresh/cd in place).
    seedFileBrowsers({
      mode: "session",
      session: {
        path: "/home/root",
        entries: [
          {
            name: "readme.txt",
            path: "/home/root/readme.txt",
            isDirectory: false,
            size: 10,
            modified: "",
            permissions: null,
            writable: null,
          },
        ],
        loading: false,
        error: "Permission denied",
      },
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

  it("shows Retry and Dismiss controls when a directory listing fails", async () => {
    await renderFailedSessionBrowser();

    expect(container.textContent).toContain("Permission denied");
    expect(container.querySelector('[data-testid="file-browser-error-retry"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-browser-error-dismiss"]')).toBeTruthy();
  });

  it("draws the error's failure octagon red while its text keeps the body colour (#8238)", async () => {
    await renderFailedSessionBrowser();

    const glyph = container.querySelector('.file-browser__error [data-icon="failure"]');
    expect(glyph).not.toBeNull();
    expect(glyph!.classList.contains(MEANING_TONE_CLASS.failure)).toBe(true);
  });

  it("Retry re-invokes the directory listing", async () => {
    await renderFailedSessionBrowser();
    backend.clearCalls();

    const retry = container.querySelector(
      '[data-testid="file-browser-error-retry"]'
    ) as HTMLElement;
    await act(async () => {
      retry.click();
    });
    await flushAsync();

    const relisted = backend.callsTo("session_list_files");
    expect(relisted.length).toBeGreaterThan(0);
  });

  it("Dismiss clears the listing error", async () => {
    await renderFailedSessionBrowser();
    expect(currentFileBrowsersView().session.error).toBe("Permission denied");

    const dismiss = container.querySelector(
      '[data-testid="file-browser-error-dismiss"]'
    ) as HTMLElement;
    await act(async () => {
      dismiss.click();
    });
    await flushAsync();

    expect(currentFileBrowsersView().session.error).toBeNull();
  });
});
