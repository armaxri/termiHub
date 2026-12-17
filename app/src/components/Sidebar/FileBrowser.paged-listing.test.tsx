/**
 * #7822: a session folder larger than one listing shows only its first pages
 * (#7747). The filter must not claim "No files match" when the match may sit
 * on a page not yet loaded; it says what it searched and offers Load more. The
 * footer counts what was loaded, the hidden entries among them and the
 * filter's matches, and says sort and filter cover only the loaded entries.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { flushAsync } from "@/test/flushAsync";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { setupFileBrowsersRegion, seedFileBrowsers } from "@/test/fileBrowsersRegionTestHarness";
import { FileBrowser } from "./FileBrowser";
import { TooltipProvider } from "@/components/ui";
import type { TerminalTab, LeafPanel } from "@/types/terminal";
import { resolveUiLocale } from "@/utils/locale";
import type { FileEntry } from "@/types/connection";
import { seedLayoutState } from "@/test/layoutState";

vi.mock("@/themes", () => ({ applyTheme: vi.fn(), onThemeChange: vi.fn(() => vi.fn()) }));

vi.mock("@/services/events", () => ({
  onVscodeEditComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onLocalDirChanged: vi.fn(() => Promise.resolve(vi.fn())),
}));

vi.mock("@/services/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/api")>();
  return { ...actual, getHomeDir: vi.fn(() => Promise.resolve("/home/test")) };
});

const mockedInvoke = vi.mocked(invoke);

let container: HTMLDivElement;
let root: Root;

function makeTab(overrides: Partial<TerminalTab>): TerminalTab {
  return {
    id: "tab-1",
    sessionId: "ssh-sess-1",
    title: "Test Tab",
    connectionType: "ssh",
    contentType: "terminal",
    config: { type: "ssh", config: { host: "example.com", port: 22, username: "root" } },
    panelId: "panel-1",
    isActive: true,
    ...overrides,
  };
}

function setActiveTab(tab: TerminalTab) {
  const panel: LeafPanel = { type: "leaf", id: tab.panelId, tabs: [tab], activeTabId: tab.id };
  seedLayoutState({ activePanelId: tab.panelId, rootPanel: panel });
}

function setFileBrowserCapableType(typeId: string, displayName: string) {
  useAppStore.setState({
    connectionTypes: [
      {
        typeId,
        displayName,
        icon: "folder",
        schema: { groups: [] },
        capabilities: { monitoring: false, fileBrowser: true, resize: false, persistent: false },
      },
    ],
  });
}

function entry(name: string): FileEntry {
  return {
    name,
    path: `/huge/${name}`,
    isDirectory: false,
    size: 0,
    modified: "",
    permissions: null,
    writable: null,
    isSymlink: false,
    symlinkTarget: null,
  };
}

const ENTRIES = ["alpha.log", "beta.log", ".hidden", "gamma.txt"].map(entry);
const n = (value: number) => value.toLocaleString(resolveUiLocale());

setupFileBrowsersRegion();

describe("FileBrowser — a partially loaded session folder (#7822)", () => {
  const loadMoreSession = vi.fn(() => Promise.resolve());

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    loadMoreSession.mockClear();
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === "session_has_exec_capability") return Promise.resolve(true);
      if (cmd === "session_list_files") return Promise.resolve(ENTRIES);
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  /** Render the session pane on /huge with more pages behind the loaded ones. */
  async function renderPartial(options: { showHidden?: boolean; error?: string } = {}) {
    setActiveTab(makeTab({}));
    setFileBrowserCapableType("ssh", "SSH");
    useAppStore.setState({ sidebarView: "files" });
    seedFileBrowsers({
      mode: "session",
      session: { path: "/huge", entries: ENTRIES, loading: false, error: null },
    });
    await act(async () => {
      root.render(
        <TooltipProvider delayDuration={0}>
          <FileBrowser />
        </TooltipProvider>
      );
    });
    await flushAsync();
    act(() => {
      useAppStore.getState().updateLayoutConfig({ showHiddenFiles: options.showHidden ?? true });
      useAppStore.setState({
        sessionFileBrowserId: "ssh-sess-1",
        sessionListingMore: {
          sessionId: "ssh-sess-1",
          path: "/huge",
          nextCursor: "4",
          loading: false,
          error: options.error ?? null,
        },
        loadMoreSession,
      });
    });
    await flushAsync();
  }

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  function typeFilter(value: string) {
    const input = byTestId("file-browser-filter") as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("says a filter with no match searched only the loaded entries, and offers Load more", async () => {
    await renderPartial();
    typeFilter("needle");
    const empty = byTestId("file-browser-filter-partial-empty");
    expect(empty?.textContent).toContain(`No match in the first ${n(4)} entries`);
    expect(empty?.textContent).toContain("The rest of this folder isn't loaded yet.");
    expect(container.textContent).not.toContain("No files match the filter");
    act(() => byTestId("file-browser-filter-load-more")?.click());
    expect(loadMoreSession).toHaveBeenCalledTimes(1);
  });

  it("counts the filter's matches within the loaded entries", async () => {
    await renderPartial();
    typeFilter(".log");
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `2 matches in the first ${n(4)} entries. More are available. ` +
        "Sort and filter cover only the loaded entries."
    );
  });

  it("counts the hidden entries when hidden files are hidden", async () => {
    await renderPartial({ showHidden: false });
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `Loaded the first ${n(4)} entries (1 hidden). More are available. ` +
        "Sort and filter cover only the loaded entries."
    );
  });

  it("shows a failed page as an alert with Retry", async () => {
    await renderPartial({ error: "Couldn't list the rest of this folder." });
    const text = byTestId("file-browser-more-text");
    expect(text?.getAttribute("role")).toBe("alert");
    expect(text?.textContent).toBe("Couldn't list the rest of this folder.");
    expect(byTestId("file-browser-load-more")?.textContent).toContain("Retry");
  });
});
