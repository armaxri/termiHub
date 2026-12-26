import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta, TerminalTab } from "@/types/terminal";
import type { FileEntry } from "@/types/generated/FileEntry";
import { fakeBackend } from "@/test/fakeBackend";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";
import { seedSingleTab } from "@/test/formDraftMove";
import { seedLayoutState } from "@/test/layoutState";
import { fakeMonacoRegistry as registry, resetFakeMonaco } from "@/test/fakeMonaco";
import { clearEditorBuffers } from "@/utils/editorBufferRegistry";

/**
 * #9227: splitting a panel, collapsing a split, moving a tab to another panel
 * or tab group and maximizing all mount a new FileEditor for the tab. The new
 * editor must keep the tab's unsaved text and its unsaved mark, not reload the
 * file from disk.
 *
 * Like the #9225 suite, this runs the real `@monaco-editor/react` against a
 * fake `monaco-editor` with a real model registry, so keeping and disposing the
 * tab's model is exercised too.
 */

vi.mock("monaco-editor", async () => (await import("@/test/fakeMonaco")).fakeMonaco);

vi.mock("@/themes", () => ({
  getCurrentTheme: () => ({ id: "dark" }),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const TAB = "tab-ed";
const PATH = "/home/me/notes.txt";
const META: EditorTabMeta = { filePath: PATH, isRemote: false };

let disk: string;

function smallFile(path: string): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory: false,
    size: 16,
    modified: "t0",
    permissions: null,
    writable: null,
  };
}

function toB64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

function editorTab(): TerminalTab {
  return {
    id: TAB,
    sessionId: null,
    title: "notes.txt",
    connectionType: "local",
    contentType: "editor",
    config: { type: "local", config: {} },
    panelId: "panel-1",
    isActive: true,
    editorMeta: META,
  };
}

let container: HTMLDivElement;
let root: Root;

interface Pane {
  /** The parent the editor renders under; a new parent re-mounts it, like a split. */
  parent: string;
  supersededByZoom?: boolean;
}

function render(panes: Pane[]) {
  act(() => {
    root.render(
      withTooltip(
        <>
          {panes.map((p) => (
            <div key={p.parent} data-pane={p.parent}>
              <FileEditor tabId={TAB} meta={META} isVisible supersededByZoom={p.supersededByZoom} />
            </div>
          ))}
        </>
      )
    );
  });
}

async function flush() {
  for (let i = 0; i < 6; i++) await flushAsync();
}

function input(parent: string): HTMLTextAreaElement {
  const ta = container.querySelector<HTMLTextAreaElement>(
    `[data-pane="${parent}"] [data-testid="fake-monaco"]`
  );
  if (!ta) throw new Error(`no editor mounted under ${parent}`);
  return ta;
}

function type(parent: string, value: string): void {
  const ta = input(parent);
  act(() => {
    ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function save(parent: string): Promise<void> {
  const btn = container.querySelector<HTMLButtonElement>(
    `[data-pane="${parent}"] [data-testid="file-editor-save"]`
  )!;
  expect(btn.disabled).toBe(false);
  await act(async () => {
    btn.click();
  });
  await flush();
}

const dirty = () => useAppStore.getState().editorDirtyTabs[TAB];

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  clearEditorBuffers();
  resetFakeMonaco();
  disk = "on disk\n";
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  fakeBackend({
    local_stat: ({ path }) => smallFile(path),
    watch_local_file: () => undefined,
    unwatch_local_file: () => undefined,
    local_read_file_bytes: () => toB64(disk),
    local_write_file: ({ content }) => {
      disk = content as string;
    },
  });
  // The tab is open in the window, so an editor that unmounts is re-mounting.
  seedSingleTab(editorTab());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function openDirty(parent = "panel-1") {
  render([{ parent }]);
  await flush();
  expect(input(parent).value).toBe("on disk\n");
  type(parent, "on disk\nunsaved line\n");
  await flush();
  expect(dirty()).toBe(true);
}

describe("FileEditor — unsaved edits survive a re-mount (#9227)", () => {
  it("keeps the text and the unsaved mark when re-mounted under another parent (split, move)", async () => {
    await openDirty();

    render([{ parent: "split-child-1" }]);
    await flush();

    expect(input("split-child-1").value).toBe("on disk\nunsaved line\n");
    expect(dirty()).toBe(true);
    expect(registry.editors).toHaveLength(1);
    expect(registry.editors[0].model?.disposed).toBe(false);
  });

  it("keeps the text when the editor unmounts first and mounts again later", async () => {
    await openDirty();

    render([]);
    await flush();
    render([{ parent: "other-group" }]);
    await flush();

    expect(input("other-group").value).toBe("on disk\nunsaved line\n");
    expect(dirty()).toBe(true);
  });

  it("still saves the kept text to the file after a re-mount", async () => {
    await openDirty();
    render([{ parent: "panel-2" }]);
    await flush();

    await save("panel-2");

    expect(disk).toBe("on disk\nunsaved line\n");
    expect(dirty()).toBe(false);
  });

  it("shows the unsaved text when maximized and stays marked unsaved after Restore", async () => {
    await openDirty();

    // Maximize: the in-panel editor goes dormant, the overlay mounts.
    render([{ parent: "panel-1", supersededByZoom: true }, { parent: "zoom" }]);
    await flush();
    expect(input("zoom").value).toBe("on disk\nunsaved line\n");
    expect(dirty()).toBe(true);

    type("zoom", "on disk\nunsaved line\nzoomed line\n");
    await flush();
    expect(dirty()).toBe(true);

    // Restore.
    render([{ parent: "panel-1" }]);
    await flush();
    expect(input("panel-1").value).toBe("on disk\nunsaved line\nzoomed line\n");
    expect(dirty()).toBe(true);
  });

  it("is clean after Restore when the edits were saved in the maximized editor", async () => {
    await openDirty();
    render([{ parent: "panel-1", supersededByZoom: true }, { parent: "zoom" }]);
    await flush();

    await save("zoom");
    expect(disk).toBe("on disk\nunsaved line\n");
    expect(dirty()).toBe(false);

    render([{ parent: "panel-1" }]);
    await flush();
    expect(dirty()).toBe(false);
  });

  it("shows the file's new text when a clean editor re-mounts after the file changed", async () => {
    render([{ parent: "panel-1" }]);
    await flush();

    render([]);
    disk = "changed outside\n";
    render([{ parent: "panel-2" }]);
    await flush();

    expect(input("panel-2").value).toBe("changed outside\n");
    expect(dirty()).toBe(false);
  });

  it("disposes the tab's model and forgets its edits once the tab closes", async () => {
    await openDirty();

    // Close: the store drops the tab before React unmounts its editor.
    seedLayoutState({
      rootPanel: { type: "leaf", id: "panel-1", tabs: [], activeTabId: null },
    });
    render([]);
    await flush();
    expect(registry.models.size).toBe(0);

    // A tab with the same id opened again reads the file.
    seedSingleTab(editorTab());
    render([{ parent: "panel-1" }]);
    await flush();
    expect(input("panel-1").value).toBe("on disk\n");
  });
});
