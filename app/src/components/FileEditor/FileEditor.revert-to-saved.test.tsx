/**
 * Revert to saved (#9233): the palette and the editor's right-click menu run
 * the "changed on disk" banner's undoable reload, so the saved file comes back
 * in the same tab and one Undo brings the edits back. Off while clean.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { buildCommands } from "@/services/commands";
import { getAllLeaves } from "@/utils/panelTree";
import { layoutState } from "@/test/layoutState";
import { utf8Base64 } from "@/test/fileBytes";
import { withTooltip } from "@/test/tooltip";
import type { EditorTabMeta } from "@/types/terminal";
import { FileEditor } from "./FileEditor";

vi.mock("@/services/events", async () => ({
  base64ToBytes: (await vi.importActual<typeof import("@/services/events")>("@/services/events"))
    .base64ToBytes,
  onLocalFileChanged: vi.fn(() => Promise.resolve(() => {})),
}));

/** The mock Monaco model's text and its undo stack (one entry per edit). */
const model = vi.hoisted(() => ({ value: "", undo: [] as string[], doUndo: () => {} }));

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
    React.useEffect(() => {
      model.value = defaultValue ?? "";
      model.undo = [];
      const set = (v: string) => {
        model.value = v;
        if (ref.current) ref.current.value = v;
        onChange?.(v);
      };
      model.doUndo = () => {
        const prev = model.undo.pop();
        if (prev !== undefined) set(prev);
      };
      const fakeModel = {
        getValue: () => model.value,
        setValue: set,
        getOptions: () => ({ tabSize: 4, insertSpaces: true }),
        getLanguageId: () => "plaintext",
        getEOL: () => "\n",
        pushEOL: () => {},
        getFullModelRange: () => ({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: 1,
          endColumn: 1,
        }),
        updateOptions: () => {},
        setEOL: () => {},
      };
      onMount?.({
        getModel: () => fakeModel,
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        getDomNode: () => document.createElement("div"),
        focus: () => {},
        trigger: () => {},
        onDidChangeCursorPosition: () => {},
        saveViewState: () => ({}),
        restoreViewState: () => {},
        // A plain setValue drops the undo history; an edit keeps it.
        setValue: (v: string) => {
          model.undo = [];
          set(v);
        },
        pushUndoStop: () => true,
        executeEdits: (_source: string, edits: { text: string | null }[]) => {
          model.undo.push(model.value);
          set(edits[0]?.text ?? "");
          return true;
        },
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("textarea", {
      ref,
      "data-testid": "mock-monaco",
      defaultValue,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        model.undo.push(model.value);
        model.value = e.target.value;
        onChange?.(e.target.value);
      },
    });
  };
  return { default: MockEditor, loader: { config: vi.fn() } };
});

vi.mock("monaco-editor", () => ({
  editor: {
    setTheme: vi.fn(),
    setModelLanguage: vi.fn(),
    registerLinkOpener: vi.fn(),
    addKeybindingRules: vi.fn(),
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
const META: EditorTabMeta = { filePath: "/home/user/notes.txt", isRemote: false };
const SAVED = "line one\n";
const EDITED = "line one\nmy edit\n";

let container: HTMLDivElement;
let root: Root;
let tabId: string;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

async function renderEditor() {
  tabId = useAppStore.getState().addTab("notes.txt", "local", undefined, {
    contentType: "editor",
  });
  const panel = getAllLeaves(layoutState().rootPanel).find((p) =>
    p.tabs.some((t) => t.id === tabId)
  )!;
  useAppStore.getState().setActivePanel(panel.id);
  useAppStore.getState().setActiveTab(tabId, panel.id);
  act(() => {
    root.render(withTooltip(<FileEditor tabId={tabId} meta={META} isVisible={true} />));
  });
  await flush();
}

function edit(value: string) {
  const ta = container.querySelector<HTMLTextAreaElement>('[data-testid="mock-monaco"]')!;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(ta, value);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const revertCommand = () => buildCommands().find((c) => c.id === "editor-revert")!;
const saveDisabled = () =>
  container.querySelector<HTMLButtonElement>('[data-testid="file-editor-save"]')!.disabled;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64(SAVED));
    return Promise.resolve(undefined);
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("FileEditor — Revert to saved (#9233)", () => {
  it("is off while the editor has no unsaved edits", async () => {
    await renderEditor();
    expect(model.value).toBe(SAVED);
    const command = revertCommand();
    expect([command.available, command.unavailableReason]).toEqual([false, "No unsaved changes"]);
    mockedInvoke.mockClear();
    command.run();
    await flush();
    expect(mockedInvoke).not.toHaveBeenCalledWith("local_read_file_bytes", expect.anything());
  });

  it("restores the saved text and clears the dirty mark; Undo brings the edits back", async () => {
    await renderEditor();
    edit(EDITED);
    await flush();
    expect(saveDisabled()).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[tabId]).toBe(true);

    const command = revertCommand();
    expect(command.available).toBe(true);
    command.run();
    await flush();

    expect(model.value).toBe(SAVED);
    expect(saveDisabled()).toBe(true);
    expect(useAppStore.getState().editorDirtyTabs[tabId]).toBeFalsy();
    expect(revertCommand().available).toBe(false);

    act(() => model.doUndo());
    await flush();
    expect(model.value).toBe(EDITED);
    expect(saveDisabled()).toBe(false);
    expect(useAppStore.getState().editorDirtyTabs[tabId]).toBe(true);
  });
});
