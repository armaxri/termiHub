/**
 * #8667: what the editor reports to the status bar, and the line-ending
 * action behind its menu. The status carries the probed encoding (#8661),
 * whether a save can keep it, whether the file still mixes line endings and
 * the file name the language menu's "Always open *.ext as …" keys on.
 * Choosing a line ending converts a mixed file and dirties the tab; a
 * read-only (non-UTF-8) file never changes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import type { FileEntry } from "@/types/generated/FileEntry";
import { fakeBackend, type CommandHandlers } from "@/test/fakeBackend";
import { withTooltip } from "@/test/tooltip";

// A Monaco mock that mounts a model shaped like the real one: it normalises a
// mixed text to its dominant line ending at once, and `setEOL` rewrites them.
vi.mock("@monaco-editor/react", () => {
  const MockEditor = ({
    defaultValue,
    onMount,
  }: {
    defaultValue?: string;
    onMount?: (editor: unknown) => void;
  }) => {
    React.useEffect(() => {
      const text = defaultValue ?? "";
      const lines = text.split(/\r?\n/);
      const crlf = (text.match(/\r\n/g) ?? []).length;
      const breaks = (text.match(/\n/g) ?? []).length;
      let eol = crlf > breaks / 2 ? "\r\n" : "\n";
      const model = {
        getValue: () => lines.join(eol),
        getOptions: () => ({ tabSize: 4, insertSpaces: true }),
        getLanguageId: () => "plaintext",
        getEOL: () => eol,
        updateOptions: () => {},
        setEOL: (seq: number) => {
          eol = seq === 1 ? "\r\n" : "\n";
        },
      };
      onMount?.({
        getModel: () => model,
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        getDomNode: () => document.createElement("div"),
        addAction: () => {},
        onDidChangeCursorPosition: () => {},
        saveViewState: () => ({}),
        restoreViewState: () => {},
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("textarea", { "data-testid": "mock-monaco", defaultValue });
  };
  return { default: MockEditor, loader: { config: vi.fn() } };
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

function smallFile(path: string): FileEntry {
  return {
    name: path.split("/").pop() ?? path,
    path,
    isDirectory: false,
    size: 16,
    modified: "",
    permissions: null,
    writable: null,
  };
}

const MOUNT: CommandHandlers = {
  local_stat: ({ path }) => smallFile(path),
  watch_local_file: () => undefined,
  unwatch_local_file: () => undefined,
  local_write_file: () => undefined,
};

function b64(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes));
}

const utf8 = (text: string): number[] => Array.from(new TextEncoder().encode(text));

const TAB_ID = "tab-fe-status";
const localMeta = (filePath: string): EditorTabMeta => ({ filePath, isRemote: false });

let container: HTMLDivElement;
let root: Root;

async function open(path: string, bytes: number[]) {
  const backend = fakeBackend({ ...MOUNT, local_read_file_bytes: () => b64(bytes) });
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={localMeta(path)} isVisible={true} />));
  });
  await flush();
  return backend;
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

const status = () => useAppStore.getState().editorStatus!;
const query = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function setEol(eol: "LF" | "CRLF") {
  await act(async () => {
    useAppStore.getState().editorActions!.setEol!(eol);
  });
  await flush();
}

describe("FileEditor — status bar facts and line endings (#8667)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState() });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it("reports the encoding, its editability and the file name", async () => {
    await open("/tmp/app.ini", [0xef, 0xbb, 0xbf, ...utf8("a=1\n")]);
    expect(status()).toMatchObject({
      encoding: "UTF-8 with BOM",
      encodingEditable: true,
      mixedEol: false,
      fileName: "app.ini",
      eol: "LF",
    });
  });

  it("reports a mixed file as mixed until a line ending is chosen, which dirties the tab", async () => {
    const backend = await open("/tmp/mixed.txt", utf8("one\r\ntwo\nthree\r\n"));
    expect(status().mixedEol).toBe(true);
    expect(status().eol).toBe("CRLF");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBeFalsy();
    expect(query("file-editor-eol-banner")).not.toBeNull();

    // Converting to the dominant ending still converts: the model is already
    // normalised, so nothing but the action changes the buffer.
    await setEol("CRLF");

    expect(status().mixedEol).toBe(false);
    expect(status().eol).toBe("CRLF");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
    // The banner's "saving writes …" no longer applies once the user chose.
    expect(query("file-editor-eol-banner")).toBeNull();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();
    expect(backend.callsTo("local_write_file")[0].content).toBe("one\r\ntwo\r\nthree\r\n");
  });

  it("switches a uniform file's line endings", async () => {
    await open("/tmp/unix.txt", utf8("a\nb\n"));
    await setEol("CRLF");
    expect(status().eol).toBe("CRLF");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("leaves a read-only (non-UTF-8) file untouched", async () => {
    await open("/tmp/legacy.conf", [0x63, 0x61, 0x66, 0xe9, 0x0a]);
    expect(status()).toMatchObject({ encoding: "Windows-1252", encodingEditable: false });

    await setEol("CRLF");
    expect(status().eol).toBe("LF");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBeFalsy();
  });
});
