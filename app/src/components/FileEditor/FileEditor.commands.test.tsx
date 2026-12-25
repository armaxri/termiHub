import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { utf8Base64 } from "@/test/fileBytes";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { clearOverrides, setOverride } from "@/services/keybindings";
import { handleEditorShortcut } from "@/services/editorCommands";
import { FileEditor } from "./FileEditor";
import { APP_OWNED_MONACO_COMMANDS, MONACO_QUICK_COMMAND } from "./editorCommandTarget";
import type { EditorTabMeta } from "@/types/terminal";
import { withTooltip } from "@/test/tooltip";
import { requestEditorReveal } from "./editorReveal";

// The editor's commands are app actions (#8666): Monaco's F1 palette and its
// context menu are off, and Save runs on the app's (rebindable) key.

vi.mock("@/services/events", async () => ({
  // The real base64 helpers: the editor's byte reads decode with them.
  base64ToBytes: (await vi.importActual<typeof import("@/services/events")>("@/services/events"))
    .base64ToBytes,
  onLocalFileChanged: vi.fn(() => Promise.resolve(() => {})),
}));

/** What the mocked editor received, read by the tests. */
const mounted = vi.hoisted(() => ({
  options: null as Record<string, unknown> | null,
  onChange: null as ((value: string) => void) | null,
  node: null as HTMLElement | null,
  trigger: null as ((...args: unknown[]) => void) | null,
  /** Cursor moves from a terminal path link's line:col (#8834). */
  setPosition: null as ((...args: unknown[]) => void) | null,
  /** Monaco keybinding rules added; once per app run, so kept across tests. */
  rules: [] as unknown[],
}));

vi.mock("@monaco-editor/react", () => {
  const MockEditor = ({
    defaultValue,
    onMount,
    onChange,
    options,
  }: {
    defaultValue?: string;
    onMount?: (editor: unknown) => void;
    onChange?: (value: string) => void;
    options?: Record<string, unknown>;
  }) => {
    mounted.options = options ?? null;
    mounted.onChange = onChange ?? null;
    const nodeRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
      const fakeModel = {
        getValue: () => defaultValue ?? "",
        setValue: () => {},
        getOptions: () => ({ tabSize: 4, insertSpaces: true }),
        getLanguageId: () => "plaintext",
        getEOL: () => "\n",
        updateOptions: () => {},
        setEOL: () => {},
      };
      mounted.node = nodeRef.current;
      mounted.trigger = vi.fn();
      mounted.setPosition = vi.fn();
      const fakeEditor = {
        getModel: () => fakeModel,
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        getDomNode: () => nodeRef.current,
        focus: () => {},
        trigger: mounted.trigger,
        setPosition: mounted.setPosition,
        revealPositionInCenter: vi.fn(),
        onDidChangeCursorPosition: () => {},
        saveViewState: () => ({}),
        restoreViewState: () => {},
        setValue: () => {},
      };
      onMount?.(fakeEditor);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement(
      "div",
      { ref: nodeRef, className: "monaco-editor" },
      React.createElement("textarea", { "data-testid": "mock-monaco", defaultValue })
    );
  };
  return { default: MockEditor, loader: { config: vi.fn() } };
});

vi.mock("monaco-editor", () => ({
  editor: {
    setTheme: vi.fn(),
    setModelLanguage: vi.fn(),
    registerLinkOpener: vi.fn(),
    addKeybindingRules: vi.fn((rules: unknown[]) => {
      mounted.rules.push(...rules);
    }),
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
const TAB_ID = "tab-editor-commands-1";
const LOCAL_META: EditorTabMeta = { filePath: "/home/user/notes.txt", isRemote: false };

let container: HTMLDivElement;
let root: Root;
const capture = (e: KeyboardEvent) => void handleEditorShortcut(e);

async function renderEditor() {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={LOCAL_META} isVisible={true} />));
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Press a key on Monaco's input; returns whether it was consumed. */
function pressInEditor(init: KeyboardEventInit): boolean {
  const input = mounted.node!.querySelector("textarea")!;
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    input.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

function writes() {
  return mockedInvoke.mock.calls.filter(([cmd]) => cmd === "local_write_file");
}

describe("FileEditor — editor commands (#8666)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState() });
    clearOverrides();
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64("line one\n"));
      if (cmd === "local_stat")
        return Promise.resolve({
          name: "notes.txt",
          path: "/tmp/notes.txt",
          isDirectory: false,
          size: 9,
          modified: "",
          permissions: null,
        });
      return Promise.resolve(undefined);
    });
    window.addEventListener("keydown", capture, { capture: true });
  });

  afterEach(() => {
    window.removeEventListener("keydown", capture, { capture: true });
    act(() => root.unmount());
    container.remove();
    clearOverrides();
    vi.clearAllMocks();
  });

  it("puts the cursor on a terminal path link's line:col once the file loads (#8834)", async () => {
    requestEditorReveal(LOCAL_META.filePath, { line: 42, col: 7 });
    await renderEditor();
    expect(mounted.setPosition).toHaveBeenCalledWith({ lineNumber: 42, column: 7 });
  });

  it("moves the cursor of an already-open editor to a new line (#8834)", async () => {
    await renderEditor();
    act(() => requestEditorReveal(LOCAL_META.filePath, { line: 3 }));
    expect(mounted.setPosition).toHaveBeenCalledWith({ lineNumber: 3, column: 1 });
  });

  it("turns off Monaco's context menu", async () => {
    await renderEditor();
    expect(mounted.options?.contextmenu).toBe(false);
  });

  it("removes Monaco's F1 palette key and its Find / Replace / Go to line keys", async () => {
    await renderEditor();
    const rules = mounted.rules;
    expect(rules).toContainEqual({ keybinding: 0, command: `-${MONACO_QUICK_COMMAND}` });
    for (const command of APP_OWNED_MONACO_COMMANDS) {
      expect(rules).toContainEqual({ keybinding: 0, command: `-${command}` });
    }
  });

  it("saves on a rebound Save key, not on the old one", async () => {
    await renderEditor();
    act(() => mounted.onChange?.("line one\nline two\n"));
    setOverride("editor-save", { key: "s", ctrl: true, alt: true });

    expect(pressInEditor({ key: "s", code: "KeyS", ctrlKey: true })).toBe(false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(writes()).toEqual([]);

    expect(pressInEditor({ key: "s", code: "KeyS", ctrlKey: true, altKey: true })).toBe(true);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(writes()).toHaveLength(1);
  });

  it("opens Monaco's Find on the Find key, through its command", async () => {
    await renderEditor();
    expect(pressInEditor({ key: "f", code: "KeyF", ctrlKey: true })).toBe(true);
    expect(mounted.trigger).toHaveBeenCalledWith("termihub", "actions.find", null);
  });
});
