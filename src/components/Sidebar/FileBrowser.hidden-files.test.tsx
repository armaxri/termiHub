/**
 * Tests for the file browser show/hide hidden-files toggle (PROD-008).
 *
 * Dot-prefixed entries are shown, dimmed, by default (#7145: termiHub is an
 * expert tool). The "Show hidden files" toggle hides them, and its state is
 * persisted on the layout config so it survives restarts alongside the other
 * view prefs; an explicitly saved `false` keeps them hidden.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";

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

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

const entries = [
  { name: ".bashrc", path: "/home/.bashrc", isDirectory: false, size: 1, modified: "" },
  { name: "visible.txt", path: "/home/visible.txt", isDirectory: false, size: 1, modified: "" },
  { name: ".config", path: "/home/.config", isDirectory: true, size: 0, modified: "" },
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

function row(name: string): HTMLElement | null {
  return container.querySelector(`[data-testid="file-row-${name}"]`);
}

setupFileBrowsersRegion();
setupVirtualListSizing();

describe("FileBrowser — hidden-files toggle (PROD-008)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState(useAppStore.getInitialState());
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(entries);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("shows dot-prefixed entries, dimmed, by default and hides them on toggle (#7145)", async () => {
    expect(useAppStore.getState().layoutConfig.showHiddenFiles).toBeUndefined();
    await renderLocal();

    // Default (unset): dotfiles listed alongside the rest.
    expect(row("visible.txt")).not.toBeNull();
    expect(row(".bashrc")).not.toBeNull();
    expect(row(".config")).not.toBeNull();

    // Hidden entries read apart by a dimmed name; plain ones do not.
    const nameOf = (n: string) => row(n)!.querySelector(".file-browser__name")!;
    expect(nameOf(".bashrc").classList.contains("file-browser__name--hidden")).toBe(true);
    expect(nameOf(".config").classList.contains("file-browser__name--hidden")).toBe(true);
    expect(nameOf("visible.txt").classList.contains("file-browser__name--hidden")).toBe(false);

    // Toggle off.
    const toggle = await findFileBrowserAction("file-browser-toggle-hidden");
    await act(async () => {
      toggle!.click();
    });
    await flushAsync();

    expect(row(".bashrc")).toBeNull();
    expect(row(".config")).toBeNull();
    expect(row("visible.txt")).not.toBeNull();
  });

  it("dims and hides entries flagged with the Windows hidden attribute (#7185)", async () => {
    const profile = [
      { name: "AppData", path: "/home/AppData", isDirectory: true, size: 0, modified: "" },
      { name: "Documents", path: "/home/Documents", isDirectory: true, size: 0, modified: "" },
      { name: "NTUSER.DAT", path: "/home/NTUSER.DAT", isDirectory: false, size: 1, modified: "" },
    ].map((e) => (e.name === "Documents" ? e : { ...e, hidden: true }));
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "local_list_dir") return Promise.resolve(profile);
      return Promise.resolve(undefined);
    });
    await renderLocal();

    const nameOf = (n: string) => row(n)!.querySelector(".file-browser__name")!;
    expect(nameOf("AppData").classList.contains("file-browser__name--hidden")).toBe(true);
    expect(nameOf("NTUSER.DAT").classList.contains("file-browser__name--hidden")).toBe(true);
    expect(nameOf("Documents").classList.contains("file-browser__name--hidden")).toBe(false);

    const toggle = await findFileBrowserAction("file-browser-toggle-hidden");
    await act(async () => {
      toggle!.click();
    });
    await flushAsync();

    expect(row("AppData")).toBeNull();
    expect(row("NTUSER.DAT")).toBeNull();
    expect(row("Documents")).not.toBeNull();
  });

  it("persists the toggle state on the layout config", async () => {
    await renderLocal();

    const toggle = await findFileBrowserAction("file-browser-toggle-hidden");
    await act(async () => {
      toggle!.click();
    });
    await flushAsync();

    // The persisted view-pref field flips on the shared layout config, which is
    // what carries it across restarts. From the unset (shown) default the
    // first click saves an explicit `false`.
    expect(useAppStore.getState().layoutConfig.showHiddenFiles).toBe(false);
  });

  it("keeps dot-prefixed entries hidden when false was saved", async () => {
    useAppStore.setState((s) => ({
      layoutConfig: { ...s.layoutConfig, showHiddenFiles: false },
    }));

    await renderLocal();

    expect(row("visible.txt")).not.toBeNull();
    expect(row(".bashrc")).toBeNull();
    expect(row(".config")).toBeNull();

    const toggle = await findFileBrowserAction("file-browser-toggle-hidden");
    await act(async () => {
      toggle!.click();
    });
    await flushAsync();

    expect(row(".bashrc")).not.toBeNull();
    expect(useAppStore.getState().layoutConfig.showHiddenFiles).toBe(true);
  });

  it("honours a persisted show-hidden preference on first render", async () => {
    useAppStore.setState((s) => ({
      layoutConfig: { ...s.layoutConfig, showHiddenFiles: true },
    }));

    await renderLocal();

    expect(row(".bashrc")).not.toBeNull();
    expect(row(".config")).not.toBeNull();
  });
});
