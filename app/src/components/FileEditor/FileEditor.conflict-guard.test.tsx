/**
 * A file that changed or vanished outside the editor (#8663): one conflict
 * rule for every file, a Save that asks instead of failing silently or
 * overwriting, a visible failed reload, a deleted file that is reported, an
 * undoable reload and a Compare view.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { handleEditorShortcut } from "@/services/editorCommands";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import { utf8Base64 } from "@/test/fileBytes";
import { withTooltip } from "@/test/tooltip";
import { saveEditorTab, type EditorSaveResult } from "@/utils/editorSave";

let fileChangeCb: ((watchId: string, path: string) => void) | null = null;
vi.mock("@/services/events", async () => ({
  // The real base64 helpers: the editor's byte reads decode with them (#8661).
  base64ToBytes: (await vi.importActual<typeof import("@/services/events")>("@/services/events"))
    .base64ToBytes,
  onLocalFileChanged: vi.fn((cb: (watchId: string, path: string) => void) => {
    fileChangeCb = cb;
    return Promise.resolve(() => {
      fileChangeCb = null;
    });
  }),
}));

// A Monaco mock with an undo stack: `setValue` clears it (as Monaco does), an
// `executeEdits` edit is one undo step that `model.undo()` reverts.
let currentModelValue = "";
let undoStack: string[] = [];
let fakeModelRef: { undo: () => void } | null = null;
vi.mock("@monaco-editor/react", () => {
  const MockEditor = ({
    defaultValue,
    onChange,
    onMount,
  }: {
    defaultValue?: string;
    onChange?: (value: string | undefined) => void;
    onMount?: (editor: unknown) => void;
  }) => {
    const ref = React.useRef<HTMLTextAreaElement | null>(null);
    const nodeRef = React.useRef<HTMLDivElement | null>(null);
    React.useEffect(() => {
      currentModelValue = defaultValue ?? "";
      undoStack = [];
      const ta = ref.current;
      const apply = (v: string) => {
        currentModelValue = v;
        if (ta) ta.value = v;
        onChange?.(v);
      };
      const fakeModel = {
        getValue: () => currentModelValue,
        setValue: (v: string) => {
          undoStack = [];
          apply(v);
        },
        undo: () => {
          const prev = undoStack.pop();
          if (prev !== undefined) apply(prev);
        },
        getFullModelRange: () => ({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        }),
        getOptions: () => ({ tabSize: 4, insertSpaces: true }),
        getLanguageId: () => "plaintext",
        getEOL: () => "\n",
        updateOptions: () => {},
        setEOL: () => {},
        pushEOL: () => {},
      };
      fakeModelRef = fakeModel;
      const fakeEditor = {
        getModel: () => fakeModel,
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        // The wrapper, so a key pressed in the textarea counts as pressed in the editor.
        getDomNode: () => nodeRef.current,
        focus: () => {},
        onDidChangeCursorPosition: () => {},
        saveViewState: () => ({}),
        restoreViewState: () => {},
        pushUndoStop: () => true,
        executeEdits: (_source: string, edits: { text: string | null }[]) => {
          undoStack.push(currentModelValue);
          apply(edits[0]?.text ?? "");
          return true;
        },
      };
      onMount?.(fakeEditor);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement(
      "div",
      { ref: nodeRef },
      React.createElement("textarea", {
        ref,
        "data-testid": "mock-monaco",
        defaultValue,
        onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
          currentModelValue = e.target.value;
          onChange?.(e.target.value);
        },
      })
    );
  };
  const MockDiffEditor = ({ original, modified }: { original?: string; modified?: string }) =>
    React.createElement(
      "div",
      { "data-testid": "mock-diff" },
      React.createElement("pre", { "data-testid": "mock-diff-original" }, original),
      React.createElement("pre", { "data-testid": "mock-diff-modified" }, modified)
    );
  return { default: MockEditor, DiffEditor: MockDiffEditor, loader: { config: vi.fn() } };
});

vi.mock("monaco-editor", () => ({
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49 },
  editor: {
    setTheme: vi.fn(),
    setModelLanguage: vi.fn(),
    EndOfLineSequence: { LF: 0, CRLF: 1 },
  },
  languages: {
    getLanguages: vi.fn(() => [{ id: "plaintext", aliases: ["Plain Text"] }]),
    register: vi.fn(),
    setMonarchTokensProvider: vi.fn(),
    setLanguageConfiguration: vi.fn(),
  },
}));

vi.mock("@/themes", () => ({
  getCurrentTheme: () => ({ id: "dark" }),
  onThemeChange: vi.fn(() => vi.fn()),
}));

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockedInvoke = vi.mocked(invoke);

const TAB_ID = "tab-fe-guard-1";
const PANEL_ID = "panel-guard-1";
const META: EditorTabMeta = { filePath: "/home/user/notes.txt", isRemote: false };
const INITIAL = "line one\n";
const MINE = "line one\nmy local edit\n";
const THEIRS = "line one\nexternal edit\n";

/** What the fake disk holds; `null` = the file is gone. */
let disk: string | null = INITIAL;
/** A read error that is not "gone" (e.g. permission). */
let readError: unknown = null;

let container: HTMLDivElement;
let root: Root;

function installInvoke(): void {
  mockedInvoke.mockImplementation((cmd, args) => {
    if (cmd === "local_read_file_bytes") {
      if (readError) return Promise.reject(readError);
      if (disk === null) {
        return Promise.reject({ code: "io", message: "No such file or directory (os error 2)" });
      }
      return Promise.resolve(utf8Base64(disk));
    }
    if (cmd === "local_stat") {
      if (disk === null) {
        return Promise.reject({ code: "not_found", message: `Not found: ${META.filePath}` });
      }
      return Promise.resolve(undefined);
    }
    if (cmd === "local_write_file") {
      disk = (args as { content: string }).content;
      return Promise.resolve(undefined);
    }
    return Promise.resolve(undefined);
  });
}

function render() {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={META} isVisible={true} />));
  });
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

function query(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

async function click(testId: string): Promise<void> {
  const btn = query(testId) as HTMLButtonElement | null;
  expect(btn, `${testId} should be present`).not.toBeNull();
  await act(async () => {
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

function editContent(value: string): void {
  const ta = query("mock-monaco") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(ta, value);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function writes(): string[] {
  return mockedInvoke.mock.calls
    .filter((c) => c[0] === "local_write_file")
    .map((c) => (c[1] as { content: string }).content);
}

/** Fire the OS watcher for the open file and let the debounced reload run. */
async function fireWatcher(): Promise<void> {
  const call = mockedInvoke.mock.calls.find((c) => c[0] === "watch_local_file");
  expect(call, "watch_local_file should have been invoked").toBeDefined();
  const watchId = (call![1] as { watchId: string }).watchId;
  await act(async () => {
    fileChangeCb?.(watchId, META.filePath);
  });
  await act(async () => {
    vi.advanceTimersByTime(200);
  });
  await flush();
}

/** Open the file, edit it, then have someone else change it on disk. */
async function openConflict(): Promise<void> {
  render();
  await flush();
  editContent(MINE);
  await flush();
  disk = THEIRS;
  await fireWatcher();
  expect(query("file-editor-disk-changed-banner")).not.toBeNull();
}

function saveButton(): HTMLButtonElement {
  return query("file-editor-save") as HTMLButtonElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  fileChangeCb = null;
  fakeModelRef = null;
  currentModelValue = "";
  disk = INITIAL;
  readError = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
  installInvoke();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("FileEditor — Save while a local file has an open conflict (#8663)", () => {
  it("never overwrites the other change past the banner; Save asks first", async () => {
    await openConflict();

    await click("file-editor-save");

    expect(writes()).toEqual([]);
    expect(disk).toBe(THEIRS);
    expect(query("file-editor-conflict-save-dialog")).not.toBeNull();
  });

  it("Ctrl+S asks too, instead of doing nothing or overwriting", async () => {
    await openConflict();

    // Save is an app action now (#8666): the key reaches it through the app's
    // capture-phase editor shortcut handler, before Monaco sees it.
    const capture = (e: KeyboardEvent) => void handleEditorShortcut(e);
    window.addEventListener("keydown", capture, { capture: true });
    try {
      const input = query("mock-monaco")!;
      await act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "s",
            code: "KeyS",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          })
        );
      });
    } finally {
      window.removeEventListener("keydown", capture, { capture: true });
    }
    await flush();

    expect(writes()).toEqual([]);
    expect(query("file-editor-conflict-save-dialog")).not.toBeNull();
  });

  it("Overwrite in the question writes your version", async () => {
    await openConflict();
    await click("file-editor-save");

    await click("file-editor-conflict-save-confirm");

    expect(writes()).toEqual([MINE]);
    expect(query("file-editor-disk-changed-banner")).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("Reload in the question loads the other version", async () => {
    await openConflict();
    await click("file-editor-save");

    await click("file-editor-conflict-save-alternate");

    expect(writes()).toEqual([]);
    expect(currentModelValue).toBe(THEIRS);
    expect(query("file-editor-disk-changed-banner")).toBeNull();
  });

  it("Compare in the question shows yours against theirs", async () => {
    await openConflict();
    await click("file-editor-save");

    await click("file-editor-conflict-save-compare");

    expect(query("file-editor-compare-dialog")).not.toBeNull();
    expect(query("mock-diff-original")?.textContent).toBe(THEIRS);
    expect(query("mock-diff-modified")?.textContent).toBe(MINE);
    expect(writes()).toEqual([]);
  });

  it("Save and close asks, then closes only after Overwrite wrote the file", async () => {
    await openConflict();
    const closeTabSpy = vi.fn();
    act(() => {
      useAppStore.setState({
        closeTab: closeTabSpy,
        pendingCloseRequest: { tabId: TAB_ID, panelId: PANEL_ID },
      });
    });
    await flush();

    await click("unsaved-changes-save-and-close");
    expect(writes()).toEqual([]);
    expect(closeTabSpy).not.toHaveBeenCalled();
    expect(query("file-editor-conflict-save-dialog")).not.toBeNull();

    await click("file-editor-conflict-save-confirm");
    expect(writes()).toEqual([MINE]);
    expect(closeTabSpy).toHaveBeenCalledWith(TAB_ID, PANEL_ID);
  });
});

describe("FileEditor — a bulk close's save waits for the question (#9254)", () => {
  /** Start the save a close dialog's row runs, and say it stopped to ask. */
  async function bulkSave(): Promise<{ answered?: Promise<EditorSaveResult> }> {
    let result: EditorSaveResult | undefined;
    await act(async () => {
      result = await saveEditorTab(TAB_ID);
    });
    await flush();
    expect(result?.saved).toBe(false);
    expect(query("file-editor-conflict-save-dialog")).not.toBeNull();
    // Wrapped: an async function returning the promise would wait for it.
    return { answered: result && !result.saved ? result.answered : undefined };
  }

  it("resolves saved once Overwrite wrote the file", async () => {
    await openConflict();
    const { answered } = await bulkSave();
    expect(answered).toBeDefined();

    await click("file-editor-conflict-save-confirm");
    await expect(answered).resolves.toEqual({ saved: true });
    expect(writes()).toEqual([MINE]);
  });

  it("resolves with why nothing was written when the question is answered otherwise", async () => {
    await openConflict();
    const { answered: reload } = await bulkSave();
    await click("file-editor-conflict-save-alternate");
    await expect(reload).resolves.toMatchObject({
      saved: false,
      reason: expect.stringMatching(/reloaded/),
    });

    // Edit again and have the file change once more, then cancel the question.
    editContent(MINE);
    disk = `${THEIRS}again\n`;
    await fireWatcher();
    const { answered: cancel } = await bulkSave();
    await click("file-editor-conflict-save-cancel");
    await expect(cancel).resolves.toMatchObject({
      saved: false,
      reason: expect.stringMatching(/cancelled/),
    });
    expect(writes()).toEqual([]);
  });
});

describe("FileEditor — the conflict banner (#8663)", () => {
  it("says the file changed on disk and has a single dismiss control", async () => {
    await openConflict();
    const banner = query("file-editor-disk-changed-banner")!;
    expect(banner.textContent).toContain("changed on disk");
    expect(query("file-editor-disk-changed-keep")).not.toBeNull();
    expect(query("file-editor-disk-changed-dismiss")).toBeNull();
  });

  it("offers Compare from the banner", async () => {
    await openConflict();
    await click("file-editor-disk-changed-compare");
    expect(query("mock-diff-original")?.textContent).toBe(THEIRS);
    expect(query("mock-diff-modified")?.textContent).toBe(MINE);
  });
});

describe("FileEditor — Reload from disk is undoable (#8663)", () => {
  it("Ctrl+Z after Reload brings your edits back", async () => {
    await openConflict();

    await click("file-editor-disk-changed-reload");
    expect(currentModelValue).toBe(THEIRS);
    expect(saveButton().disabled).toBe(true);

    act(() => fakeModelRef?.undo());
    await flush();

    expect(currentModelValue).toBe(MINE);
    expect(saveButton().disabled).toBe(false);
  });
});

describe("FileEditor — a failed reload says so (#8663)", () => {
  it("Reload from disk that cannot read shows Couldn't reload with Retry", async () => {
    await openConflict();
    // A cause Retry can fix: a permission refusal would hide Retry (#8664).
    readError = { code: "operation_failed", message: "Read interrupted" };

    await click("file-editor-disk-changed-reload");

    expect(query("file-editor-save-error-title")?.textContent).toBe("Couldn't reload notes.txt");
    expect(currentModelValue).toBe(MINE);

    readError = null;
    await click("file-editor-save-error-retry");
    expect(currentModelValue).toBe(THEIRS);
    expect(query("file-editor-save-error")).toBeNull();
  });
});

describe("FileEditor — a deleted or moved file (#8663)", () => {
  it("is reported when the watcher sees it go", async () => {
    render();
    await flush();

    disk = null;
    await fireWatcher();

    const banner = query("file-editor-gone-banner");
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain("notes.txt was deleted or moved");
  });

  it("Save asks before re-creating it", async () => {
    render();
    await flush();
    editContent(MINE);
    await flush();
    disk = null;
    await fireWatcher();

    await click("file-editor-save");
    expect(writes()).toEqual([]);
    expect(query("file-editor-gone-save-dialog")).not.toBeNull();

    await click("file-editor-gone-save-confirm");
    expect(writes()).toEqual([MINE]);
    expect(query("file-editor-gone-banner")).toBeNull();
  });

  it("Save to recreate it in the banner writes the file back", async () => {
    render();
    await flush();
    disk = null;
    await fireWatcher();

    await click("file-editor-gone-recreate");

    expect(writes()).toEqual([INITIAL]);
    expect(query("file-editor-gone-banner")).toBeNull();
  });

  it("clears when the file comes back", async () => {
    render();
    await flush();
    disk = null;
    await fireWatcher();
    expect(query("file-editor-gone-banner")).not.toBeNull();

    disk = INITIAL;
    await fireWatcher();
    expect(query("file-editor-gone-banner")).toBeNull();
  });
});
