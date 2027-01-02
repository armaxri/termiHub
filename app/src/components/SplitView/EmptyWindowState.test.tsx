import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import type { AppSettings, SavedConnection } from "@/types/connection";
import type { SshConfigImportConnection } from "@/types/generated/SshConfigImportConnection";
import { TooltipProvider } from "@/components/ui";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { installResizeObserverMock } from "@/test/resizeObserver";
import { actionTitle } from "@/services/actionLabel";
import { useLocalShellSources } from "@/store/localShellChoices";
import { IMPORT_FROM_TOOL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { PRIVACY_DOC, type DocLink } from "@/services/helpLinks";
import {
  clearOverrides,
  getActionAccelerator,
  setOverride,
  unbindAction,
} from "@/services/keybindings";
import type { LeafPanel, PanelNode, TabGroup } from "@/types/terminal";
import { recordClosedTab, recordTabClose, resetClosedTabs } from "@/utils/closedTabStack";
import {
  DRAG_TAB_HINT,
  EMPTY_GROUP_TITLE,
  EmptyWindowState,
  emptyPanelClose,
  PALETTE_HINT,
  PRIVACY_LINE,
  welcomePurpose,
  WELCOME_TITLE,
} from "./EmptyWindowState";

// Standard mocks required when importing useAppStore.
vi.mock("@/services/storage", () => ({
  loadConnections: vi.fn(() =>
    Promise.resolve({ connections: [], folders: [], agents: [], externalErrors: [] })
  ),
  persistConnection: vi.fn(() => Promise.resolve()),
  removeConnection: vi.fn(() => Promise.resolve()),
  persistFolder: vi.fn(() => Promise.resolve()),
  removeFolder: vi.fn(() => Promise.resolve()),
  getSettings: vi.fn(() =>
    Promise.resolve({
      version: "1",
      externalConnectionFiles: [],
      powerMonitoringEnabled: true,
      fileBrowserEnabled: true,
    })
  ),
  saveSettings: vi.fn(() => Promise.resolve()),
  moveConnectionToFile: vi.fn(() => Promise.resolve()),
  reloadExternalConnections: vi.fn(() => Promise.resolve([])),
  getRecoveryWarnings: vi.fn(() => Promise.resolve([])),
}));

vi.mock("@/services/api", () => ({
  sftpOpen: vi.fn(),
  sftpClose: vi.fn(),
  sftpListDir: vi.fn(),
  localListDir: vi.fn(),
  vscodeAvailable: vi.fn(() => Promise.resolve(false)),
  // What another tool left on this computer (#6578), set per test.
  discoverMobaxtermConfigs: vi.fn(() => Promise.resolve(mockMobaxterm)),
  importSshConfigConnections: vi.fn(() => Promise.resolve(mockSshHosts)),
  discoverPuttySessions: vi.fn(() => Promise.resolve(mockPuttySessions)),
  // The shells New terminal's "▾" offers (#9035).
  listWslDistributions: vi.fn(() => Promise.resolve({ state: "listed", distros: ["Ubuntu"] })),
}));

// "Reopen closed tab" (#9149), checked through its call.
const reopenSpy = vi.fn(() => true);
vi.mock("@/utils/reopenTab", () => ({ reopenLastClosedTab: () => reopenSpy() }));

vi.mock("@/utils/shell-detection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/shell-detection")>()),
  detectAvailableShells: vi.fn(() => Promise.resolve(["zsh", "fish"])),
}));

// The welcome's privacy line follows Settings ▸ Updates (#7198): patch the
// projected settings per test, on top of the real (default) document.
let mockSettingsPatch: Partial<AppSettings> = {};
vi.mock("@/store/useProjectedSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/useProjectedSettings")>();
  return {
    useProjectedSettings: (): AppSettings => ({
      ...actual.useProjectedSettings(),
      ...mockSettingsPatch,
    }),
  };
});

const openDocSpy = vi.fn((_doc: DocLink) => Promise.resolve());
vi.mock("@/services/helpActions", () => ({
  openDoc: (doc: DocLink) => openDocSpy(doc),
}));

let mockMobaxterm: { path: string }[] = [];
let mockPuttySessions = 0;
let mockSshHosts: SshConfigImportConnection[] = [];

/** One `Host` of a `~/.ssh/config`, as the backend resolves it. */
function sshHost(name: string): SshConfigImportConnection {
  return {
    name,
    host: `${name}.example`,
    port: 22,
    username: "me",
    authMethod: "agent",
    proxyJump: [],
  };
}

// The empty-window CTA branches on the live saved-connection count and the
// number of open native windows; drive both through configurable hook mocks so
// each test controls the first-run vs. returning-user and single- vs. multi-
// window cases without a real bridge or window registry.
let mockConnections: SavedConnection[] = [];
let mockWindowCount = 1;

vi.mock("@/store/useProjectedConnections", () => ({
  useProjectedConnections: () => ({ connections: mockConnections, folders: [] }),
}));

vi.mock("@/hooks/useWindowInfo", () => ({
  useWindowInfo: () => ({ label: "main", name: "Main window", count: mockWindowCount }),
}));

const connectSpy = vi.fn((_c: SavedConnection) => Promise.resolve({ status: "connected" }));
vi.mock("@/utils/connectSavedConnection", () => ({
  connectSavedConnection: (c: SavedConnection) => connectSpy(c),
}));

// Connections saved on remote agents (#9171): the agents and their reported
// definitions, while experimental features (remote agents) are on.
let mockRemoteAgents: unknown[] = [];
let mockAgentDefinitions: Record<string, unknown[]> = {};
let mockExperimental = true;
vi.mock("@/store/useProjectedAgents", () => ({
  useProjectedAgents: () => ({
    remoteAgents: mockRemoteAgents,
    agentDefinitions: mockAgentDefinitions,
    agentSessions: {},
    agentFolders: {},
  }),
}));
vi.mock("@/hooks/useExperimentalFeatures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useExperimentalFeatures")>()),
  useExperimentalFeatures: () => mockExperimental,
}));
const connectAgentStub = vi.fn((_agentId: string) => Promise.resolve(true));
vi.mock("@/hooks/useConnectAgent", () => ({ useConnectAgent: () => connectAgentStub }));
const openAgentConnectionSpy = vi.fn((_ref: unknown, _connect: unknown) => Promise.resolve());
vi.mock("@/utils/openAgentConnection", () => ({
  openAgentConnection: (ref: unknown, connect: unknown) => openAgentConnectionSpy(ref, connect),
}));

/** A remote agent `id` named `name`, offline. */
function fakeAgent(id: string, name: string): unknown {
  return {
    id,
    name,
    config: { host: `${id}.lan` },
    connectionState: "disconnected",
    favoriteConnections: [],
  };
}

/** A shell definition saved on an agent, last used at `lastUsedAt`. */
function fakeDefinition(id: string, name: string, lastUsedAt?: number): unknown {
  return {
    id,
    name,
    sessionType: "shell",
    config: {},
    persistent: false,
    folderId: null,
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
  };
}

const closePanelSpy = vi.fn((_panelId: string) => {});
const closeGroupSpy = vi.fn((_groupId: string) => {});
vi.mock("@/utils/tabGroupCloseGuard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabGroupCloseGuard")>()),
  closePanelGuarded: (panelId: string) => closePanelSpy(panelId),
  closeTabGroupGuarded: (groupId: string) => closeGroupSpy(groupId),
}));

/** An empty leaf panel. */
function leaf(id: string): LeafPanel {
  return { type: "leaf", id, tabs: [], activeTabId: null };
}

/** A horizontal split of `children`. */
function split(id: string, ...children: PanelNode[]): PanelNode {
  return { type: "split", id, direction: "horizontal", children };
}

/** A tab group over `rootPanel`. */
function group(id: string, rootPanel: PanelNode): TabGroup {
  return { id, name: id, rootPanel, activePanelId: null };
}

// The window's layout as the empty panel reads it (#8358): a split of "left"
// and "right" in the one group "g1" unless a test changes it.
let mockTabGroups: TabGroup[] = [];
let mockActiveTree: PanelNode = leaf("left");
let mockActiveGroupId = "g1";
function setLayout(groups: TabGroup[], activeGroupId: string): void {
  mockTabGroups = groups;
  mockActiveGroupId = activeGroupId;
  mockActiveTree = groups.find((g) => g.id === activeGroupId)!.rootPanel;
}
vi.mock("@/store/layoutSelectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/store/layoutSelectors")>()),
  useLayoutTabGroups: () => mockTabGroups,
  useLayoutRenderTree: () => mockActiveTree,
  useActiveTabGroupId: () => mockActiveGroupId,
}));

/** A saved SSH connection to `admin@<host>`. */
function fakeConnection(id = "c1", host = "box"): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host, username: "admin" } },
  } as unknown as SavedConnection;
}

/** Click the button carrying the given test id. */
function clickTestId(container: HTMLElement, testid: string): void {
  const btn = container.querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement;
  act(() => {
    btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

describe("EmptyWindowState (#1902)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    connectSpy.mockClear();
    closePanelSpy.mockClear();
    closeGroupSpy.mockClear();
    reopenSpy.mockClear();
    resetClosedTabs();
    setLayout([group("g1", split("s1", leaf("left"), leaf("right")))], "g1");
    mockConnections = [];
    mockRemoteAgents = [];
    mockAgentDefinitions = {};
    mockExperimental = true;
    openAgentConnectionSpy.mockClear();
    mockWindowCount = 1;
    mockMobaxterm = [];
    mockSshHosts = [];
    mockPuttySessions = 0;
    mockSettingsPatch = {};
    openDocSpy.mockClear();
    useAppStore.setState({ ...useAppStore.getInitialState(), defaultShell: "zsh" });
    // Already read, so a render starts no detection outside act().
    useLocalShellSources.setState({
      shells: ["zsh", "fish"],
      wsl: { state: "listed", distros: ["Ubuntu"] },
      failed: false,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const buttonLabels = () =>
    // The palette hint's key cap (#7199) and New terminal's shell "▾" (#9035)
    // are buttons too; their own tests cover them.
    Array.from(
      container.querySelectorAll(
        "button:not([data-testid='empty-window-palette-key']):not([data-testid='empty-window-new-terminal-menu'])"
      )
    ).map((b) => b.textContent?.trim());

  it("renders the empty-window call-to-action", () => {
    mockConnections = [fakeConnection("web")];
    act(() => root.render(withTooltip(<EmptyWindowState />)));
    expect(q("empty-window-state")).not.toBeNull();
    expect(container.textContent).toContain("This window is empty");
    expect(q("empty-window-new-terminal")).not.toBeNull();
    // A persistent call to action, not a live region (#8591).
    expect(container.querySelectorAll("[role='status'], [role='alert'], [aria-live]")).toHaveLength(
      0
    );
  });

  it("launches a local shell into this window via New terminal", () => {
    const addLocalShellTab = vi.fn();
    useAppStore.setState({ addLocalShellTab });
    act(() => root.render(withTooltip(<EmptyWindowState />)));

    clickTestId(container, "empty-window-new-terminal");

    expect(addLocalShellTab).toHaveBeenCalledWith();
  });

  describe("New terminal's shell choices (#9035)", () => {
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    /** Open New terminal's "▾" and wait for its menu. */
    async function openShellMenu(): Promise<Element | null> {
      const trigger = q("empty-window-new-terminal-menu");
      await act(async () => {
        trigger?.focus();
        trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      for (let i = 0; i < 20; i++) {
        const menu = document.querySelector(
          '[data-testid="empty-window-new-terminal-menu-content"]'
        );
        if (menu?.querySelector('[data-testid="empty-window-shell-zsh"]')) return menu;
        await act(async () => {
          await Promise.resolve();
          await nextFrame();
        });
      }
      return document.querySelector('[data-testid="empty-window-new-terminal-menu-content"]');
    }

    const rowsOf = (menu: Element | null) =>
      Array.from(menu?.querySelectorAll('[role="menuitem"]') ?? [], (el) => [
        el.getAttribute("data-testid"),
        el.textContent,
      ]);

    /** Choose the row `testId` of the open menu. */
    async function choose(testId: string): Promise<void> {
      const row = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      await act(async () => {
        row?.focus();
        row?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    }

    const SHELL_ROWS = [
      ["empty-window-shell-zsh", "Zsh (default)"],
      ["empty-window-shell-fish", "Fish"],
      ["empty-window-shell-wsl:Ubuntu", "WSL: Ubuntu"],
      ["empty-window-shell-choose-default", "Choose default shell…"],
    ];

    it("an empty window offers the tab bar's shell rows and opens the chosen one", async () => {
      mockConnections = [fakeConnection("web")];
      const addLocalShellTab = vi.fn(() => "tab");
      useAppStore.setState({ addLocalShellTab });
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      const trigger = q("empty-window-new-terminal-menu");
      expect(trigger?.getAttribute("aria-label")).toBe("New terminal with another shell");
      // The same primary look as the labelled half beside it.
      expect(trigger?.classList.contains("ui-btn--primary")).toBe(true);
      expect(rowsOf(await openShellMenu())).toEqual(SHELL_ROWS);
      await choose("empty-window-shell-fish");
      expect(addLocalShellTab).toHaveBeenCalledWith({ shell: { shell: "fish" } });
    });

    it("the first-run welcome offers them too, on its secondary New terminal", async () => {
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await act(async () => {});
      const trigger = q("empty-window-new-terminal-menu");
      expect(trigger?.classList.contains("ui-btn--secondary")).toBe(true);
      expect(rowsOf(await openShellMenu())).toEqual(SHELL_ROWS);
    });

    it("an empty panel opens the chosen shell in that panel", async () => {
      const addLocalShellTab = vi.fn(() => "tab");
      useAppStore.setState({ addLocalShellTab });
      await act(async () => root.render(withTooltip(<EmptyWindowState panelId="right" />)));
      expect(rowsOf(await openShellMenu())).toEqual(SHELL_ROWS);
      await choose("empty-window-shell-wsl:Ubuntu");
      expect(addLocalShellTab).toHaveBeenCalledWith({
        shell: { shell: "wsl:Ubuntu" },
        panelId: "right",
      });
    });

    it("its last row opens the Default shell setting", async () => {
      mockConnections = [fakeConnection("web")];
      const openSettingsTab = vi.fn();
      useAppStore.setState({ openSettingsTab });
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await openShellMenu();
      await choose("empty-window-shell-choose-default");
      for (let i = 0; i < 20 && openSettingsTab.mock.calls.length === 0; i++) {
        await act(async () => {
          await Promise.resolve();
          await nextFrame();
        });
      }
      expect(openSettingsTab).toHaveBeenCalledWith({
        category: "general",
        section: "default-shell",
      });
    });
  });

  describe("fresh profile (no saved connections)", () => {
    /** Render, then let the import-source lookups settle. */
    const renderSettled = async () => {
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await act(async () => {});
    };
    const primaries = () =>
      Array.from(container.querySelectorAll("button.ui-btn--primary")).map((b) =>
        b.textContent?.trim()
      );

    it("welcomes with what termiHub is for and one primary, New connection (#6578)", async () => {
      await renderSettled();
      expect(container.textContent).toContain(WELCOME_TITLE);
      expect(container.textContent).not.toContain("This window is empty");
      expect(container.textContent).toContain(welcomePurpose(""));
      expect(primaries()).toEqual(["New connection"]);
      expect(buttonLabels().slice(0, 2)).toEqual(["New connection", "New terminal"]);
      expect(q("empty-window-recent")).toBeNull();
    });

    it("shows a key bound to New connection, Import or Restore in its tooltip (#9777)", async () => {
      const combo = { key: "k", ctrl: true, alt: true, shift: true };
      try {
        for (const action of ["new-connection", "import-from-tool", "restore-backup"]) {
          setOverride(action, combo);
        }
        await renderSettled();
        for (const [testId, action] of [
          ["empty-window-new-connection", "new-connection"],
          ["empty-window-import-other", "import-from-tool"],
          ["empty-window-restore", "restore-backup"],
        ]) {
          expect(tooltipOf(q(testId)), testId).toBe(actionTitle(action));
          expect(actionTitle(action)).toContain(getActionAccelerator(action)!);
        }
      } finally {
        clearOverrides();
      }
    });

    it("adds no tooltip to those buttons while no key is bound (#9777)", async () => {
      await renderSettled();
      for (const testId of [
        "empty-window-new-connection",
        "empty-window-import-other",
        "empty-window-restore",
      ]) {
        expect(tooltipOf(q(testId)), testId).toBeNull();
      }
    });

    it("links to Import & migration when no other tool was found", async () => {
      const openSettingsTab = vi.fn();
      useAppStore.setState({ openSettingsTab });
      await renderSettled();
      expect(q("empty-window-import-mobaxterm")).toBeNull();
      expect(q("empty-window-import-ssh-config")).toBeNull();
      expect(q("empty-window-import-other")!.textContent).toBe("Import from another tool…");
      clickTestId(container, "empty-window-import-other");
      expect(openSettingsTab).toHaveBeenCalledWith({
        category: "import",
        section: IMPORT_FROM_TOOL_ANCHOR,
      });
    });

    it("offers the hosts found in ~/.ssh/config, and opens the bulk import", async () => {
      mockSshHosts = Array.from({ length: 12 }, (_, i) => sshHost(`h${i}`));
      await renderSettled();
      expect(q("empty-window-import-ssh-config")!.textContent).toBe(
        "Import 12 hosts from ~/.ssh/config…"
      );
      expect(q("empty-window-import-mobaxterm")).toBeNull();
      // The general route stays beside what was found (#7198).
      expect(q("empty-window-import-other")).not.toBeNull();
      expect(primaries()).toEqual(["New connection"]);
      expect(document.querySelector('[data-testid="bulk-ssh-cancel"]')).toBeNull();
      await act(async () => {
        q("empty-window-import-ssh-config")!.click();
      });
      expect(document.querySelector('[data-testid="bulk-ssh-cancel"]')).not.toBeNull();
    });

    it("offers a MobaXterm configuration found on this computer", async () => {
      const setMobaxtermImportOpen = vi.fn();
      useAppStore.setState({ setMobaxtermImportOpen });
      mockMobaxterm = [{ path: "C:\\Users\\me\\MobaXterm.ini" }];
      await renderSettled();
      expect(q("empty-window-import-mobaxterm")!.textContent).toBe("Import from MobaXterm…");
      expect(q("empty-window-import-ssh-config")).toBeNull();
      expect(q("empty-window-import-other")).not.toBeNull();
      clickTestId(container, "empty-window-import-mobaxterm");
      expect(setMobaxtermImportOpen).toHaveBeenCalledWith(true);
    });

    it("offers both when both are found", async () => {
      mockMobaxterm = [{ path: "/tmp/MobaXterm.ini" }];
      mockSshHosts = [sshHost("only")];
      await renderSettled();
      expect(q("empty-window-import-mobaxterm")).not.toBeNull();
      expect(q("empty-window-import-ssh-config")!.textContent).toBe(
        "Import 1 host from ~/.ssh/config…"
      );
      expect(q("empty-window-import-other")).not.toBeNull();
    });

    it("offers saved PuTTY sessions first, and opens the PuTTY importer (#7198)", async () => {
      const setPuttyImportOpen = vi.fn();
      useAppStore.setState({ setPuttyImportOpen });
      mockPuttySessions = 3;
      mockMobaxterm = [{ path: "/tmp/MobaXterm.ini" }];
      mockSshHosts = [sshHost("only")];
      await renderSettled();
      expect(q("empty-window-import-putty")!.textContent).toBe("Import 3 PuTTY sessions…");
      const importIds = Array.from(q("empty-window-import")!.querySelectorAll("button")).map((b) =>
        b.getAttribute("data-testid")
      );
      expect(importIds).toEqual([
        "empty-window-import-putty",
        "empty-window-import-mobaxterm",
        "empty-window-import-ssh-config",
        "empty-window-import-other",
        "empty-window-restore",
      ]);
      expect(primaries()).toEqual(["New connection"]);
      clickTestId(container, "empty-window-import-putty");
      expect(setPuttyImportOpen).toHaveBeenCalledWith(true);
    });

    it("keeps every found source in one row or one column, never one alone (#10104)", async () => {
      const ro = installResizeObserverMock();
      try {
        mockPuttySessions = 4;
        mockMobaxterm = [{ path: "/tmp/MobaXterm.ini" }];
        mockSshHosts = [sshHost("a"), sshHost("b")];
        await renderSettled();
        const found = q("empty-window-import-found")!;
        expect(found.querySelectorAll("button")).toHaveLength(3);
        for (const button of Array.from(found.querySelectorAll("button"))) {
          Object.defineProperty(button, "offsetWidth", { configurable: true, value: 180 });
        }
        // Three 180 px buttons need 540 px and more: in the 420 px card they stack as one.
        ro.resize(388);
        expect(found.hasAttribute("data-stacked")).toBe(true);
        ro.resize(700);
        expect(found.hasAttribute("data-stacked")).toBe(false);
      } finally {
        ro.restore();
      }
    });

    it("names one PuTTY session in the singular, and none when none is saved", async () => {
      mockPuttySessions = 1;
      await renderSettled();
      expect(q("empty-window-import-putty")!.textContent).toBe("Import 1 PuTTY session…");
      act(() => root.unmount());
      root = createRoot(container);
      mockPuttySessions = 0;
      await renderSettled();
      expect(q("empty-window-import-putty")).toBeNull();
    });

    it("says termiHub checks GitHub for updates, with Privacy and Change (#7198)", async () => {
      const openSettingsTab = vi.fn();
      useAppStore.setState({ openSettingsTab });
      await renderSettled();
      expect(q("empty-window-privacy")!.textContent).toContain(PRIVACY_LINE);
      await act(async () => {
        q("empty-window-privacy-link")!.click();
      });
      // Through the one docs-link builder, so it opens the build's own version (#9475).
      expect(openDocSpy).toHaveBeenCalledWith(PRIVACY_DOC);
      clickTestId(container, "empty-window-privacy-change");
      expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
      expect(q("empty-window-privacy-change")!.getAttribute("aria-label")).toBe(
        "Change update checks"
      );
    });

    it("leaves the privacy line out when automatic update checks are off", async () => {
      mockSettingsPatch = { updates: { autoCheck: false } } as Partial<AppSettings>;
      await renderSettled();
      expect(q("empty-window-privacy")).toBeNull();
    });

    it("routes New connection to the new-connection editor", () => {
      const openConnectionEditorTab = vi.fn();
      useAppStore.setState({ openConnectionEditorTab });
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      clickTestId(container, "empty-window-new-connection");

      expect(openConnectionEditorTab).toHaveBeenCalledWith("new");
    });

    // #9106: few first-run users have a backup, so it is a quiet link, not a row.
    it("offers Restore from backup… as a ghost link right after the import link", async () => {
      await renderSettled();
      const restore = q("empty-window-restore")!;
      const importLink = q("empty-window-import-other")!;
      expect(restore.parentElement).toBe(q("empty-window-import-links"));
      expect(importLink.parentElement).toBe(q("empty-window-import-links"));
      expect(importLink.nextElementSibling).toBe(restore);
      expect(restore.className).toContain("ui-btn--ghost");
      expect(restore.className).toBe(importLink.className);
      expect(restore.textContent).toBe("Restore from backup…");
      expect(q("empty-window-import")!.contains(q("empty-window-new-terminal"))).toBe(false);
    });

    it("opens the restore dialog from Restore from backup…", () => {
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(document.querySelector('[data-testid="backup-restore-title"]')).toBeNull();

      clickTestId(container, "empty-window-restore");

      expect(document.querySelector('[data-testid="backup-restore-title"]')).not.toBeNull();
    });
  });

  describe("with saved connections", () => {
    it("shows the connections as one-click buttons, without Open connection… or New connection", () => {
      mockConnections = [fakeConnection("web"), fakeConnection("db", "db-host")];
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      expect(buttonLabels()).toEqual(["New terminal", "web", "db"]);
      expect(container.textContent).not.toContain("Open connection…");
      expect(q("empty-window-new-connection")).toBeNull();
      expect(q("empty-window-restore")).toBeNull();
      // The privacy line belongs to the first-run welcome only (#7198).
      expect(q("empty-window-privacy")).toBeNull();
      expect(container.textContent).toContain("open one of your connections");
      expect(q("empty-window-recent")!.getAttribute("role")).toBe("group");
    });

    it("connects a connection with one click, through the sidebar's connect flow", () => {
      const web = fakeConnection("web");
      mockConnections = [web];
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      clickTestId(container, "empty-window-recent-web");

      expect(connectSpy).toHaveBeenCalledWith(web);
    });

    it("lists the most recently opened first under 'Recent connections'", () => {
      mockConnections = [fakeConnection("web"), fakeConnection("db", "db-host")];
      useAppStore.setState({
        sessionHistory: [
          {
            dedupKey: "ssh:admin@db-host:22",
            title: "admin@db-host",
            connectionType: "ssh",
            config: { type: "ssh", config: {} },
            firstUsed: 1,
            lastUsed: 2,
            useCount: 1,
            pinned: false,
            promoted: false,
          },
        ] as never,
      });
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      expect(buttonLabels()).toEqual(["New terminal", "db", "web"]);
      expect(container.textContent).toContain("Recent connections");
    });

    it("says 'Your connections' when none was opened yet", () => {
      mockConnections = [fakeConnection("web")];
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(container.textContent).toContain("Your connections");
      expect(container.textContent).not.toContain("Recent connections");
    });

    it("offers at most five connections", () => {
      mockConnections = Array.from({ length: 7 }, (_, i) => fakeConnection(`c${i}`, `h${i}`));
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(q("empty-window-recent")!.querySelectorAll("button")).toHaveLength(5);
    });
  });

  describe("with connections saved on remote agents (#9171)", () => {
    it("an agent-only user is a returning user, not shown the first-run welcome", () => {
      mockRemoteAgents = [fakeAgent("pi", "Raspberry Pi")];
      mockAgentDefinitions = { pi: [fakeDefinition("lab", "Lab shell")] };
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      expect(container.textContent).not.toContain(WELCOME_TITLE);
      expect(container.textContent).toContain("This window is empty");
      expect(q("empty-window-new-connection")).toBeNull();
      expect(q("empty-window-privacy")).toBeNull();
      expect(container.textContent).toContain("Your connections");
    });

    it("lists an agent connection with its agent, and opens it as its Favorites row does", () => {
      mockRemoteAgents = [fakeAgent("pi", "Raspberry Pi")];
      mockAgentDefinitions = { pi: [fakeDefinition("lab", "Lab shell")] };
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      const row = q("empty-window-recent-agent-pi-lab")!;
      expect(row).not.toBeNull();
      expect(row.textContent).toContain("Lab shell");
      expect(row.textContent).toContain("On Raspberry Pi");

      clickTestId(container, "empty-window-recent-agent-pi-lab");
      expect(openAgentConnectionSpy).toHaveBeenCalledTimes(1);
      const [ref, connect] = openAgentConnectionSpy.mock.calls[0];
      expect(ref).toMatchObject({
        agent: { id: "pi", name: "Raspberry Pi" },
        definitionId: "lab",
        details: { name: "Lab shell" },
      });
      // Connecting the agent first when needed, as every "Connect agent" does.
      expect(connect).toBe(connectAgentStub);
    });

    it("ranks local and agent connections together by their last use", () => {
      mockConnections = [
        { ...fakeConnection("web"), lastUsedAt: 100 },
        fakeConnection("db", "db-host"),
      ];
      mockRemoteAgents = [fakeAgent("pi", "Raspberry Pi")];
      mockAgentDefinitions = {
        pi: [fakeDefinition("bench", "Bench board"), fakeDefinition("lab", "Lab shell", 500)],
      };
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      // Used most recently first, then the rest in sidebar order: local first.
      expect(buttonLabels()).toEqual([
        "New terminal",
        "Lab shellOn Raspberry Pi",
        "web",
        "db",
        "Bench boardOn Raspberry Pi",
      ]);
      expect(container.textContent).toContain("Recent connections");
    });

    it("leaves agent connections out while remote agents (experimental) are off", () => {
      mockExperimental = false;
      mockRemoteAgents = [fakeAgent("pi", "Raspberry Pi")];
      mockAgentDefinitions = { pi: [fakeDefinition("lab", "Lab shell")] };
      act(() => root.render(withTooltip(<EmptyWindowState />)));

      expect(container.textContent).toContain(WELCOME_TITLE);
      expect(q("empty-window-recent-agent-pi-lab")).toBeNull();
    });
  });

  it("does not show the multi-window hint for a single empty window", () => {
    act(() => root.render(withTooltip(<EmptyWindowState />)));
    expect(container.textContent).not.toContain("Move tab to window");
  });

  it("surfaces the multi-window hint only when more than one window is open", () => {
    mockWindowCount = 2;
    act(() => root.render(withTooltip(<EmptyWindowState />)));

    expect(container.textContent).toContain("Move tab to window");
  });

  describe("compact, in an empty panel of a split (#6162)", () => {
    const render = () =>
      act(() =>
        root.render(
          <TooltipProvider>
            <EmptyWindowState panelId="right" />
          </TooltipProvider>
        )
      );

    it("says the panel is empty, without the window's restore, editor or move hints", () => {
      mockWindowCount = 2;
      render();
      expect(q("empty-panel-state")).not.toBeNull();
      expect(q("empty-window-state")).toBeNull();
      expect(container.textContent).toContain("This panel is empty");
      expect(container.textContent).not.toContain("Move tab to window");
      expect(q("empty-window-restore")).toBeNull();
      expect(q("empty-window-new-connection")).toBeNull();
      // The palette hint is the window's, not the panel's (#7199).
      expect(q("empty-window-palette-hint")).toBeNull();
      // After a split the empty panel stays silent (#8591).
      expect(
        container.querySelectorAll("[role='status'], [role='alert'], [aria-live]")
      ).toHaveLength(0);
    });

    it("opens a new terminal in this panel", () => {
      const addLocalShellTab = vi.fn();
      useAppStore.setState({ addLocalShellTab });
      render();
      clickTestId(container, "empty-window-new-terminal");
      expect(addLocalShellTab).toHaveBeenCalledWith({ panelId: "right" });
    });

    it("opens a recent connection in this panel, and lists at most three", () => {
      const setActivePanel = vi.fn();
      useAppStore.setState({ setActivePanel });
      mockConnections = ["a", "b", "c", "d", "e"].map((id) => fakeConnection(id));
      render();
      const recent = container.querySelectorAll("[data-testid^='empty-window-recent-']");
      expect(recent).toHaveLength(3);
      clickTestId(container, "empty-window-recent-a");
      expect(setActivePanel).toHaveBeenCalledWith("right");
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(setActivePanel.mock.invocationCallOrder[0]).toBeLessThan(
        connectSpy.mock.invocationCallOrder[0]
      );
    });

    it("closes the panel from inside, through the toolbar's guarded close (#7058)", () => {
      render();
      expect(q("empty-panel-close")?.textContent).toContain("Close panel");
      clickTestId(container, "empty-panel-close");
      expect(closePanelSpy).toHaveBeenCalledWith("right");
    });

    it("says a tab can be dragged into the panel (#7058)", () => {
      render();
      expect(q("empty-panel-drag-hint")?.textContent).toBe(DRAG_TAB_HINT);
    });

    it("cuts a long connection name with a tooltip-backed truncation (#7058)", () => {
      const long = "production database replica in the Frankfurt datacenter";
      mockConnections = [{ ...fakeConnection("a"), name: long } as SavedConnection];
      render();
      const name = q("empty-window-recent-a")?.querySelector(".empty-window__recent-name");
      expect(name).not.toBeNull();
      expect(name?.classList.contains("ui-truncate")).toBe(true);
      expect(name?.textContent).toBe(long);
    });
  });

  describe("Reopen closed tab (#9149)", () => {
    const closed = (title: string) =>
      recordClosedTab({ title, connectionType: "local", config: { type: "local", config: {} } });

    it("is left out while no tab was closed", () => {
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(q("empty-window-reopen-closed")).toBeNull();
    });

    it("names the newest closed tab in an empty window, and reopens it", () => {
      closed("older");
      closed("build");
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(q("empty-window-reopen-closed")!.textContent).toBe("Reopen “build”");
      clickTestId(container, "empty-window-reopen-closed");
      expect(reopenSpy).toHaveBeenCalledTimes(1);
    });

    it("appears as soon as a tab closes while the window is empty", () => {
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      act(() => closed("late"));
      expect(q("empty-window-reopen-closed")!.textContent).toBe("Reopen “late”");
    });

    it("in an empty panel, reopens with that panel as the fallback", () => {
      closed("build");
      act(() => root.render(withTooltip(<EmptyWindowState panelId="right" />)));
      const setActivePanel = vi.spyOn(useAppStore.getState(), "setActivePanel");
      useAppStore.setState({ setActivePanel });
      act(() => root.render(withTooltip(<EmptyWindowState panelId="right" />)));
      clickTestId(container, "empty-window-reopen-closed");
      expect(setActivePanel).toHaveBeenCalledWith("right");
      expect(reopenSpy).toHaveBeenCalledTimes(1);
    });

    it("is left out when the newest closed tab cannot come back", () => {
      closed("build");
      recordTabClose({
        title: "Output",
        connectionType: "local",
        config: { type: "local", config: {} },
        contentType: "editor",
        editorMeta: { filePath: "", isRemote: false, scratch: true },
      });
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(q("empty-window-reopen-closed")).toBeNull();
    });
  });

  describe("compact, as the only panel of a tab group (#8358)", () => {
    const render = () =>
      act(() =>
        root.render(
          <TooltipProvider>
            <EmptyWindowState panelId="right" />
          </TooltipProvider>
        )
      );

    it("says the group is empty and closes the group, never a dead Close panel", () => {
      setLayout([group("g1", leaf("left")), group("g2", leaf("right"))], "g2");
      const addLocalShellTab = vi.fn();
      useAppStore.setState({ addLocalShellTab });
      render();
      expect(container.textContent).toContain(EMPTY_GROUP_TITLE);
      expect(container.textContent).not.toContain("This panel is empty");
      expect(q("empty-panel-close")).toBeNull();
      expect(q("empty-group-close")?.textContent).toContain("Close group");
      clickTestId(container, "empty-group-close");
      expect(closeGroupSpy).toHaveBeenCalledWith("g2");
      expect(closePanelSpy).not.toHaveBeenCalled();
      // The next steps stay: a new terminal here and the drag hint.
      clickTestId(container, "empty-window-new-terminal");
      expect(addLocalShellTab).toHaveBeenCalledWith({ panelId: "right" });
      expect(q("empty-panel-drag-hint")?.textContent).toBe(DRAG_TAB_HINT);
    });

    it("offers no close at all in the only panel of the only group", () => {
      setLayout([group("g1", leaf("right"))], "g1");
      render();
      expect(q("empty-panel-close")).toBeNull();
      expect(q("empty-group-close")).toBeNull();
      expect(q("empty-window-new-terminal")).not.toBeNull();
    });
  });

  describe("emptyPanelClose (#8358)", () => {
    it("closes the panel when it shares its group with another panel", () => {
      const tree = split("s1", leaf("a"), leaf("b"));
      expect(emptyPanelClose("b", [group("g1", tree)], tree, "g1")).toEqual({ kind: "panel" });
    });

    it("closes the group when the panel is its group's only one and other groups exist", () => {
      const groups = [group("g1", split("s1", leaf("a"), leaf("b"))), group("g2", leaf("c"))];
      expect(emptyPanelClose("c", groups, leaf("c"), "g2")).toEqual({
        kind: "group",
        groupId: "g2",
      });
    });

    it("reads the active group's live tree, not its saved one", () => {
      // The saved tree still has one leaf; the live tree was split since.
      const groups = [group("g1", leaf("a")), group("g2", leaf("x"))];
      const live = split("s1", leaf("a"), leaf("b"));
      expect(emptyPanelClose("b", groups, live, "g1")).toEqual({ kind: "panel" });
    });

    it("closes nothing in the only panel of the only group", () => {
      expect(emptyPanelClose("a", [group("g1", leaf("a"))], leaf("a"), "g1")).toBeNull();
    });
  });

  it("offers neither Close panel nor the drag hint in an empty window (#7058)", () => {
    act(() => root.render(withTooltip(<EmptyWindowState />)));
    expect(q("empty-panel-close")).toBeNull();
    expect(q("empty-panel-drag-hint")).toBeNull();
  });

  describe("command palette hint (#7199)", () => {
    afterEach(() => clearOverrides());

    it("names the palette's key on the 'This window is empty' variant", () => {
      mockConnections = [fakeConnection("web")];
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      const hint = q("empty-window-palette-hint");
      expect(hint).not.toBeNull();
      expect(hint!.textContent).toBe(`${PALETTE_HINT} ${getActionAccelerator("command-palette")}`);
    });

    it("names the palette's key on the first-run welcome", async () => {
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await act(async () => {});
      expect(container.textContent).toContain(WELCOME_TITLE);
      expect(q("empty-window-palette-hint")).not.toBeNull();
    });

    it("opens the palette when the key cap is clicked", () => {
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(useAppStore.getState().commandPaletteOpen).toBe(false);
      clickTestId(container, "empty-window-palette-key");
      expect(useAppStore.getState().commandPaletteOpen).toBe(true);
    });

    it("follows the user's rebinding", () => {
      setOverride("command-palette", { key: "k", ctrl: true, alt: true });
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      const key = getActionAccelerator("command-palette")!;
      expect(key).toMatch(/K/);
      expect(q("empty-window-palette-key")!.textContent).toBe(key);
      expect(q("empty-window-palette-key")!.getAttribute("aria-label")).toBe(
        `Open the command palette (${key})`
      );
    });

    it("is left out when the palette is unbound", () => {
      unbindAction("command-palette");
      expect(getActionAccelerator("command-palette")).toBeFalsy();
      act(() => root.render(withTooltip(<EmptyWindowState />)));
      expect(q("empty-window-palette-hint")).toBeNull();
    });
  });

  describe("connections saved by a newer termiHub (#9368)", () => {
    const newerConnections = {
      fileName: "connections.json",
      message: "Saved by a newer termiHub (format 9).",
      details: null,
      kind: "newerVersion" as const,
    };
    const renderLocked = async () => {
      useAppStore.setState({ recoveryWarnings: [newerConnections], recoveryDialogOpen: false });
      mockPuttySessions = 3;
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await act(async () => {});
    };

    it("says why the list is empty instead of the first-run welcome", async () => {
      await renderLocked();
      expect(container.textContent).not.toContain(WELCOME_TITLE);
      expect(q("empty-window-locked")?.textContent).toContain(
        "Your connections were saved by a newer termiHub"
      );
    });

    it("offers no new connection, import or restore, only what this version can do", async () => {
      await renderLocked();
      expect(q("empty-window-new-connection")).toBeNull();
      expect(container.textContent).not.toMatch(/Import|Restore from backup/);
      expect(buttonLabels()).toEqual([
        "Get the latest version",
        expect.stringMatching(/Finder|File Explorer|File Manager/),
        "New terminal",
        "What happened?",
      ]);
    });

    it("reopens the recovery dialog from What happened?", async () => {
      await renderLocked();
      clickTestId(container, "empty-window-locked-details");
      expect(useAppStore.getState().recoveryDialogOpen).toBe(true);
    });

    it("keeps the welcome when only another store is locked", async () => {
      useAppStore.setState({
        recoveryWarnings: [{ ...newerConnections, fileName: "tunnels.json" }],
      });
      await act(async () => root.render(withTooltip(<EmptyWindowState />)));
      await act(async () => {});
      expect(container.textContent).toContain(WELCOME_TITLE);
      expect(q("empty-window-locked")).toBeNull();
    });
  });
});
