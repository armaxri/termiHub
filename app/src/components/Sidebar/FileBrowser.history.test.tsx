/**
 * Back / Forward in the sidebar file browser (#7101): the header buttons, the
 * keys of the focused browser, the mouse's back / forward buttons, and the
 * terminal-follow that must not add history entries.
 */
import { setupSettingsRegion } from "@/test/settingsRegionTestHarness";
import { setupAgentsRegion } from "@/test/agentsRegionTestHarness";
import { setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { setupVirtualListSizing } from "@/test/virtualListSize";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fakeBackend } from "@/test/fakeBackend";
import { FILE_BROWSER_MOUNT } from "@/test/fileBrowserBackend";
import { useAppStore } from "@/store/appStore";
import { currentFileBrowsersView } from "@/store/fileBrowsersBridge";
import { flushAsync } from "@/test/flushAsync";
import { resetSidebarNavHistories } from "@/hooks/sidebarNavHistory";
import { FileBrowser } from "./FileBrowser";
import { findFileBrowserAction } from "@/test/fileBrowserMenu";
import { TooltipProvider } from "@/components/ui";
import type { LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";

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

setupSettingsRegion();
setupAgentsRegion();
setupFileBrowsersRegion();
setupVirtualListSizing();

let container: HTMLDivElement;
let root: Root;

const tab: TerminalTab = {
  id: "tab-1",
  sessionId: "sess-1",
  title: "Test Tab",
  connectionType: "local",
  contentType: "terminal",
  config: { type: "local", config: {} },
  panelId: "panel-1",
  isActive: true,
};

function el<T extends HTMLElement = HTMLElement>(testId: string): T {
  return container.querySelector(`[data-testid="${testId}"]`) as T;
}

const path = () => currentFileBrowsersView().local.path;

async function renderLocalAt(cwd: string) {
  const panel: LeafPanel = { type: "leaf", id: "panel-1", tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: "panel-1", rootPanel: panel });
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

async function run(fn: () => void) {
  await act(async () => fn());
  await flushAsync();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState(useAppStore.getInitialState());
  resetSidebarNavHistories();
  fakeBackend({ ...FILE_BROWSER_MOUNT, local_list_dir: () => [] });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("FileBrowser back / forward (#7101)", () => {
  it("starts with Back and Forward disabled", async () => {
    await renderLocalAt("/home/user");
    expect(el<HTMLButtonElement>("file-browser-back").disabled).toBe(true);
    expect(el<HTMLButtonElement>("file-browser-forward").disabled).toBe(true);
    expect(el("file-browser-back").getAttribute("aria-label")).toBe("Back (no previous folder)");
  });

  it("returns after a breadcrumb jump, and Forward undoes Back", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-crumb-/").click());
    expect(path()).toBe("/");
    expect(el("file-browser-back").getAttribute("aria-label")).toBe("Back to user");

    await run(() => el("file-browser-back").click());
    expect(path()).toBe("/home/user");
    expect(el<HTMLButtonElement>("file-browser-back").disabled).toBe(true);
    expect(el("file-browser-forward").getAttribute("aria-label")).toBe("Forward to /");

    await run(() => el("file-browser-forward").click());
    expect(path()).toBe("/");
  });

  it("returns after Up", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-up").click());
    expect(path()).toBe("/home");
    await run(() => el("file-browser-back").click());
    expect(path()).toBe("/home/user");
  });

  it("steps with Alt+Left / Alt+Right from the focused list", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-up").click());
    const list = el("file-browser-list");
    const key = (k: string) =>
      list.dispatchEvent(
        new KeyboardEvent("keydown", { key: k, code: k, altKey: true, bubbles: true })
      );
    await run(() => key("ArrowLeft"));
    expect(path()).toBe("/home/user");
    await run(() => key("ArrowRight"));
    expect(path()).toBe("/home");
  });

  it("steps with the mouse's back and forward buttons", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-up").click());
    const list = el("file-browser-list");
    await run(() => list.dispatchEvent(new MouseEvent("mouseup", { button: 3, bubbles: true })));
    expect(path()).toBe("/home/user");
    await run(() => list.dispatchEvent(new MouseEvent("mouseup", { button: 4, bubbles: true })));
    expect(path()).toBe("/home");
  });

  it("does not record the terminal's folder changes", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-up").click());
    // The shell cd's: the browser follows (OSC 7) without a history entry.
    await run(() => useAppStore.setState({ tabCwds: { "tab-1": "/tmp/build" } }));
    expect(path()).toBe("/tmp/build");
    expect(el("file-browser-back").getAttribute("aria-label")).toBe("Back to user");
    await run(() => el("file-browser-back").click());
    expect(path()).toBe("/home/user");
  });

  it("adds no Back entry for 'Go to the terminal's folder' when already there (#8929)", async () => {
    await renderLocalAt("/home/user");
    const go = await findFileBrowserAction("file-browser-go-to-cwd");
    await run(() => go!.click());
    expect(path()).toBe("/home/user");
    expect(el<HTMLButtonElement>("file-browser-back").disabled).toBe(true);
  });

  it("returns with Back after 'Go to the terminal's folder' from elsewhere", async () => {
    await renderLocalAt("/home/user");
    await run(() => el("file-browser-crumb-/").click());
    const go = await findFileBrowserAction("file-browser-go-to-cwd");
    await run(() => go!.click());
    expect(path()).toBe("/home/user");
    expect(el("file-browser-back").getAttribute("aria-label")).toBe("Back to /");
  });
});
