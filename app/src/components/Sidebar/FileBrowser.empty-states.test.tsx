/**
 * The File Browser's placeholder separates "no tab open" from "this connection
 * type has no file system" (#5299).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { flushAsync } from "@/test/flushAsync";
import { seedLayoutState } from "@/test/layoutState";
import { seedSettings, setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { settingAnchor } from "@/components/Settings/settingsAnchors";
import { FileBrowser } from "./FileBrowser";
import { FILE_BROWSER_PURPOSE } from "./fileBrowserPlaceholder";
import { TooltipProvider } from "@/components/ui";
import type { ConnectionTypeInfo } from "@/services/api";
import type { TerminalTab, LeafPanel } from "@/types/terminal";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: vi.fn(() => Promise.resolve(null)),
  open: vi.fn(() => Promise.resolve(null)),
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
  onTransferProgress: vi.fn(() => Promise.resolve(vi.fn())),
  base64ToBytes: vi.fn(() => new Uint8Array()),
}));

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

setupAgentsRegion();
setupFileBrowsersRegion();
setupSettingsRegion();

const SERIAL: ConnectionTypeInfo = {
  typeId: "serial",
  displayName: "Serial",
  icon: "serial",
  schema: { groups: [] },
  capabilities: { monitoring: false, fileBrowser: false, resize: false, persistent: false },
} as ConnectionTypeInfo;

const SSH: ConnectionTypeInfo = {
  typeId: "ssh",
  displayName: "SSH",
  icon: "ssh",
  schema: { groups: [] },
  capabilities: { monitoring: true, fileBrowser: true, resize: true, persistent: false },
} as ConnectionTypeInfo;

/** Make `tab` the one active tab. */
function seedTab(tab: TerminalTab) {
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

/** Make a serial terminal tab active. */
function seedSerialTab() {
  seedTab({
    id: "serial-tab",
    sessionId: "serial-1",
    title: "Serial /dev/ttyUSB0",
    connectionType: "serial",
    contentType: "terminal",
    config: { type: "serial", config: { port: "/dev/ttyUSB0" } },
    panelId: "panel-1",
    isActive: true,
  });
}

/** Make an SSH tab active: `sessionId` null while it connects. */
function seedSshTab(sessionId: string | null, config: Record<string, unknown> = {}) {
  seedTab({
    id: "ssh-tab",
    sessionId,
    title: "build-host",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "build-host", ...config } },
    panelId: "panel-1",
    isActive: true,
  });
}

async function renderBrowser() {
  useAppStore.setState({ sidebarView: "files", connectionTypes: [SERIAL, SSH] });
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

const q = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

describe("FileBrowser — empty states (#5299)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockImplementation(() => Promise.resolve(undefined));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("tells the user to open a tab when none is open, and offers New Terminal", async () => {
    await renderBrowser();
    const placeholder = q("file-browser-placeholder");
    // The shared sidebar first-use shape (#8539): a title, then the purpose.
    expect(placeholder?.querySelector(".ui-empty__title")?.textContent).toBe(
      "No files to browse yet"
    );
    expect(placeholder?.textContent).toContain(FILE_BROWSER_PURPOSE);
    expect(placeholder?.textContent).not.toContain("connection type");
    expect(q("file-browser-placeholder-new-terminal")).not.toBeNull();
  });

  it("opens a local terminal from the New Terminal action", async () => {
    const addLocalShellTab = vi.fn(() => "tab-1");
    useAppStore.setState({ addLocalShellTab });
    await renderBrowser();
    await act(async () => {
      q("file-browser-placeholder-new-terminal")?.click();
    });
    expect(addLocalShellTab).toHaveBeenCalledWith();
  });

  it("names an unsupported connection type and offers Browse this computer (#9875)", async () => {
    seedSerialTab();
    await renderBrowser();
    const placeholder = q("file-browser-placeholder");
    expect(placeholder?.textContent).toContain("Serial connections have no file system");
    expect(q("file-browser-placeholder-new-terminal")).toBeNull();
    expect(q("file-browser-placeholder-browse-local")?.textContent).toBe("Browse this computer");
  });

  it("browses this computer from a status placeholder (#9875)", async () => {
    const setFileBrowserMode = vi.fn();
    seedSerialTab();
    await renderBrowser();
    act(() => useAppStore.setState({ setFileBrowserMode }));
    await act(async () => {
      q("file-browser-placeholder-browse-local")?.click();
    });
    expect(setFileBrowserMode).toHaveBeenCalledWith("local");
  });

  it("offers Browse this computer while the connection opens (#9875)", async () => {
    seedSshTab(null);
    await renderBrowser();
    expect(q("file-browser-placeholder")?.textContent).toContain(
      "Waiting for the connection to open"
    );
    expect(q("file-browser-placeholder-browse-local")).not.toBeNull();
  });

  it("opens the File browser setting when the setting turned browsing off (#9875)", async () => {
    const openSettingsTab = vi.fn();
    seedSettings({ fileBrowserEnabled: false });
    seedSshTab("ssh-1");
    useAppStore.setState({ openSettingsTab });
    await renderBrowser();
    expect(q("file-browser-placeholder")?.textContent).toContain(
      "File browsing is turned off for this connection"
    );
    expect(q("file-browser-placeholder-browse-local")).not.toBeNull();
    await act(async () => {
      q("file-browser-placeholder-file-browser-setting")?.click();
    });
    expect(openSettingsTab).toHaveBeenCalledWith({
      category: "connection-defaults",
      section: settingAnchor("fileBrowser"),
    });
  });

  it("offers no setting when the connection itself turns browsing off (#9875)", async () => {
    seedSshTab("ssh-1", { enableFileBrowser: false });
    await renderBrowser();
    expect(q("file-browser-placeholder")?.textContent).toContain(
      "File browsing is turned off for this connection"
    );
    expect(q("file-browser-placeholder-file-browser-setting")).toBeNull();
    expect(q("file-browser-placeholder-browse-local")).not.toBeNull();
  });
});
