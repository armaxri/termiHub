/**
 * #9227 through SplitView: splitting a panel, moving a tab to another panel,
 * collapsing the split and maximizing all re-mount the tab's FileEditor. A
 * dirty editor keeps its text and the tab keeps its unsaved mark.
 *
 * The store, SplitView, TabBar and FileEditor are real; the real
 * `@monaco-editor/react` runs against the fake `monaco-editor` of
 * `@/test/fakeMonaco`.
 */
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { seedLayoutState, layoutState } from "@/test/layoutState";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import { fakeBackend } from "@/test/fakeBackend";
import { resetFakeMonaco } from "@/test/fakeMonaco";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";
import { getAllLeaves } from "@/utils/panelTree";
import type { FileEntry } from "@/types/generated/FileEntry";
import type { LeafPanel, TerminalTab } from "@/types/terminal";

vi.mock("monaco-editor", async () => (await import("@/test/fakeMonaco")).fakeMonaco);
vi.mock("@/themes", () => ({
  getCurrentTheme: () => ({ id: "dark" }),
  onThemeChange: vi.fn(() => vi.fn()),
}));
vi.mock("@/components/Terminal/LatestOutputPill", () => ({ LatestOutputPill: () => null }));
const terminalRegistry = vi.hoisted(() => ({
  getElement: () => null,
  onRegister: () => () => {},
  focusTerminal: () => {},
  fitTerminal: () => {},
  clearTerminal: () => {},
  resetTerminal: () => {},
  saveTerminalToFile: () => {},
  copyTerminalToClipboard: () => {},
  openTerminalInEditor: () => {},
  getTerminalSelection: () => undefined,
  clearTerminalSelection: () => {},
  copySelectionToClipboard: () => Promise.resolve(),
  pasteToTerminal: () => Promise.resolve(),
  isMouseReportingActive: () => false,
  findNext: () => false,
  findPrevious: () => false,
  clearSearchDecorations: () => {},
  onSearchResults: () => () => {},
  parkingRef: { current: null as HTMLElement | null },
}));
vi.mock("@/components/Terminal/TerminalRegistry", () => ({
  useTerminalRegistry: () => terminalRegistry,
}));
vi.mock("@/services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/api")>()),
  listSessionOwners: vi.fn(() => Promise.resolve({})),
  windowAtDropPoint: vi.fn(() => Promise.resolve(null)),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const { SplitView } = await import("./SplitView");

const TAB = "tab-ed";
const PATH = "/home/me/notes.txt";
const EDITED = "on disk\nunsaved line\n";

let container: HTMLDivElement;
let root: Root;

function smallFile(path: string): FileEntry {
  return {
    name: "notes.txt",
    path,
    isDirectory: false,
    size: 8,
    modified: "t0",
    permissions: null,
    writable: null,
  };
}

function editorTab(): TerminalTab {
  return {
    id: TAB,
    sessionId: null,
    title: "notes.txt",
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "left",
    isActive: true,
    editorMeta: { filePath: PATH, isRemote: false },
  };
}

function terminalTab(id: string, panelId: string): TerminalTab {
  return {
    id,
    sessionId: null,
    title: id,
    connectionType: "local",
    contentType: "terminal",
    config: { type: "local", config: { shell: "zsh" } },
    panelId,
    isActive: true,
  };
}

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await flushAsync();
    });
  }
}

/**
 * Wait until `ready()` holds, with every wait inside `act()` (`flushAsync`).
 *
 * The lazy FileEditor chunk and its file read resolve on real time. Waiting for
 * them between `act()` calls (as `vi.waitFor` does with its retry timer) lets a
 * slow, loaded runner resolve them outside `act()`: the whole editor subtree then
 * mounts unwrapped and logs ~120 KiB of "not wrapped in act(...)" warnings,
 * over the console budget (#3356). Inside `act()` those updates are wrapped.
 */
async function settleUntil(ready: () => boolean, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (!ready() && Date.now() < deadline) {
    await flushAsync();
  }
  await settle();
}

/** The text of the tab's editor in the panels (not the zoom overlay), or null. */
function editorTextOrNull(): string | null {
  const panel = document.getElementById(`session-tabpanel-${TAB}`) ?? null;
  const ta = (panel ?? document).querySelector<HTMLTextAreaElement>('[data-testid="fake-monaco"]');
  return ta ? ta.value : null;
}

/** The text of the tab's editor in the panels (not the zoom overlay). */
function panelEditorText(): string {
  const text = editorTextOrNull();
  if (text === null) throw new Error("no editor mounted");
  return text;
}

function zoomEditor(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>(
    '[data-testid="zoom-overlay"] [data-testid="fake-monaco"]'
  );
}

function type(ta: HTMLTextAreaElement, value: string) {
  act(() => {
    ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const dirty = () => useAppStore.getState().editorDirtyTabs[TAB];

function leaves(): LeafPanel[] {
  return getAllLeaves(layoutState().rootPanel);
}

function leafOf(tabId: string): LeafPanel {
  const leaf = leaves().find((l) => l.tabs.some((t) => t.id === tabId));
  if (!leaf) throw new Error(`${tabId} is in no panel`);
  return leaf;
}

beforeEach(async () => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  clearEditorBuffers();
  resetFakeMonaco();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  fakeBackend(
    {
      local_stat: ({ path }) => smallFile(path),
      watch_local_file: () => undefined,
      unwatch_local_file: () => undefined,
      local_read_file_bytes: () => btoa("on disk\n"),
    },
    { strict: false }
  );
  const left: LeafPanel = {
    type: "leaf",
    id: "left",
    tabs: [editorTab(), terminalTab("t-other", "left")],
    activeTabId: TAB,
  };
  seedLayoutState({
    rootPanel: left,
    activePanelId: "left",
    tabGroups: [{ id: "g1", name: "Main", rootPanel: left, activePanelId: "left" }],
    activeTabGroupId: "g1",
  });
  terminalRegistry.parkingRef.current = document.createElement("div");
  await act(async () => {
    root.render(withTooltip(<SplitView />));
  });
  // FileEditor is lazy-loaded; wait for it and its file load.
  await settleUntil(() => editorTextOrNull() === "on disk\n");
  expect(panelEditorText()).toBe("on disk\n");
  const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="fake-monaco"]')!;
  type(ta, EDITED);
  await settle();
  expect(dirty()).toBe(true);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("SplitView — a dirty editor survives layout changes (#9227)", () => {
  it("keeps the text and the unsaved mark when its panel is split and the split collapses", async () => {
    act(() => useAppStore.getState().splitPanel("horizontal"));
    await settle();
    expect(leaves()).toHaveLength(2);
    expect(panelEditorText()).toBe(EDITED);
    expect(dirty()).toBe(true);

    // Close the new, empty panel: the split collapses back to one leaf.
    const empty = leaves().find((l) => l.tabs.length === 0)!;
    act(() => useAppStore.getState().removePanel(empty.id));
    await settle();
    expect(leaves()).toHaveLength(1);
    expect(panelEditorText()).toBe(EDITED);
    expect(dirty()).toBe(true);
  });

  it("keeps the text and the unsaved mark when the tab moves to another panel", async () => {
    act(() => useAppStore.getState().splitPanel("horizontal"));
    await settle();
    const target = leaves().find((l) => l.id !== "left")!;

    act(() => useAppStore.getState().moveTab(TAB, "left", target.id, 0));
    await settle();

    expect(leafOf(TAB).id).toBe(target.id);
    expect(panelEditorText()).toBe(EDITED);
    expect(dirty()).toBe(true);
  });

  it("shows the unsaved text maximized and stays marked unsaved after Restore", async () => {
    act(() => useAppStore.getState().toggleZoomTab(TAB, "left"));
    await settle();
    const zoomed = zoomEditor();
    expect(zoomed?.value).toBe(EDITED);
    expect(dirty()).toBe(true);

    act(() => useAppStore.getState().toggleZoomTab(TAB, "left"));
    await settle();
    expect(zoomEditor()).toBeNull();
    expect(panelEditorText()).toBe(EDITED);
    expect(dirty()).toBe(true);
  });
});
