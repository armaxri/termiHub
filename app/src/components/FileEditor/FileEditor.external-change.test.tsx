import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { utf8Base64 } from "@/test/fileBytes";
import { withTooltip } from "@/test/tooltip";

// Capture the external-change event callback the editor registers so the test
// can fire a simulated `local-file-changed` event at it.
let fileChangeCb: ((watchId: string, path: string) => void) | null = null;
vi.mock("@/services/events", async () => ({
  // The real base64 helpers: the editor's byte reads decode with them.
  base64ToBytes: (await vi.importActual<typeof import("@/services/events")>("@/services/events"))
    .base64ToBytes,
  onLocalFileChanged: vi.fn((cb: (watchId: string, path: string) => void) => {
    fileChangeCb = cb;
    return Promise.resolve(() => {
      fileChangeCb = null;
    });
  }),
}));

// Functional Monaco mock: renders a textarea, calls onMount with a small fake
// editor backed by a mutable model string, and reflects model.setValue back
// into the textarea. This lets the reload path (which drives the Monaco model
// directly, since the real editor is uncontrolled) be observed end to end.
let currentModelValue = "";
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
      currentModelValue = defaultValue ?? "";
      const ta = ref.current;
      const fakeModel = {
        getValue: () => currentModelValue,
        setValue: (v: string) => {
          currentModelValue = v;
          if (ta) ta.value = v;
          onChange?.(v);
        },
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
      const fakeEditor = {
        getModel: () => fakeModel,
        getPosition: () => ({ lineNumber: 1, column: 1 }),
        getDomNode: () => document.createElement("div"),
        addAction: () => {},
        onDidChangeCursorPosition: () => {},
        saveViewState: () => ({}),
        restoreViewState: () => {},
        setValue: (v: string) => fakeModel.setValue(v),
        // The undoable reload (#8663) replaces the text as one edit.
        pushUndoStop: () => true,
        executeEdits: (_source: string, edits: { text: string | null }[]) => {
          fakeModel.setValue(edits[0]?.text ?? "");
          return true;
        },
      };
      onMount?.(fakeEditor);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("textarea", {
      ref,
      "data-testid": "mock-monaco",
      defaultValue,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        currentModelValue = e.target.value;
        onChange?.(e.target.value);
      },
    });
  };
  return { default: MockEditor, loader: { config: vi.fn() } };
});

// This suite mounts the editor (calls onMount), unlike the sibling suite, so the
// monaco mock must carry the keybinding/EOL constants handleEditorMount reads.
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

const TAB_ID = "tab-fe-ext-1";
const LOCAL_META: EditorTabMeta = {
  filePath: "/home/user/notes.txt",
  isRemote: false,
};
const REMOTE_META: EditorTabMeta = {
  filePath: "/etc/hosts",
  isRemote: true,
  sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
};

const INITIAL = "line one\n";

let container: HTMLDivElement;
let root: Root;

function render(meta: EditorTabMeta = LOCAL_META) {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={meta} isVisible={true} />));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

function clickButton(testId: string): void {
  const btn = query(testId) as HTMLButtonElement | null;
  expect(btn, `${testId} should be present`).not.toBeNull();
  act(() => {
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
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

/** Read the watchId the editor registered via the watch_local_file invoke. */
function registeredWatchId(): string {
  const call = mockedInvoke.mock.calls.find((c) => c[0] === "watch_local_file");
  expect(call, "watch_local_file should have been invoked").toBeDefined();
  return (call![1] as { watchId: string }).watchId;
}

async function fireExternalChange(diskContent: string): Promise<void> {
  // The next local_read_file_bytes resolves with the new on-disk content.
  mockedInvoke.mockImplementation((cmd) => {
    if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64(diskContent));
    return Promise.resolve(undefined);
  });
  const watchId = registeredWatchId();
  await act(async () => {
    fileChangeCb?.(watchId, LOCAL_META.filePath);
  });
  // Frontend debounce is 150ms; advance past it, then flush the async reload.
  await act(async () => {
    vi.advanceTimersByTime(200);
  });
  await flush();
}

describe("FileEditor — external on-disk change reload (#1620)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState() });
    fileChangeCb = null;
    currentModelValue = "";
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64(INITIAL));
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("registers a watch for a local file on mount and tears it down on unmount", async () => {
    render();
    await flush();

    const watchCall = mockedInvoke.mock.calls.find((c) => c[0] === "watch_local_file");
    expect(watchCall).toBeDefined();
    expect((watchCall![1] as { path: string }).path).toBe(LOCAL_META.filePath);

    act(() => root.unmount());
    // Re-create a root so afterEach's unmount is a harmless no-op.
    root = createRoot(container);

    const unwatchCall = mockedInvoke.mock.calls.find((c) => c[0] === "unwatch_local_file");
    expect(unwatchCall).toBeDefined();
  });

  it("unwatches a watch that registers only after a fast unmount, so it never leaks", async () => {
    // Make watch_local_file hang so the editor can unmount while the watch-start
    // is still in flight — the exact race that previously leaked the OS watch.
    let resolveWatch: (() => void) | null = null;
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "watch_local_file")
        return new Promise<void>((res) => {
          resolveWatch = () => res();
        });
      if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64(INITIAL));
      return Promise.resolve(undefined);
    });

    render();
    await flush();

    const watchCall = mockedInvoke.mock.calls.find((c) => c[0] === "watch_local_file");
    expect(watchCall, "watch_local_file should have been invoked").toBeDefined();
    const orphanId = (watchCall![1] as { watchId: string }).watchId;
    // Registration is still pending, so nothing has been unwatched.
    expect(mockedInvoke.mock.calls.find((c) => c[0] === "unwatch_local_file")).toBeUndefined();

    // Unmount before the watch finishes registering.
    act(() => root.unmount());
    root = createRoot(container);
    // Cleanup ran, but the watch had not registered yet, so it could not (and
    // must not) unwatch a watch that does not exist.
    expect(mockedInvoke.mock.calls.find((c) => c[0] === "unwatch_local_file")).toBeUndefined();

    // The watch now finishes registering — because the effect is already
    // disposed, it must immediately unwatch its own handle (no leak).
    await act(async () => {
      resolveWatch?.();
      await Promise.resolve();
      await Promise.resolve();
    });
    const unwatchCall = mockedInvoke.mock.calls.find(
      (c) => c[0] === "unwatch_local_file" && (c[1] as { watchId: string }).watchId === orphanId
    );
    expect(unwatchCall, "the orphaned watch must be unwatched").toBeDefined();
  });

  it("does not watch a remote file", async () => {
    render(REMOTE_META);
    await flush();
    const watchCall = mockedInvoke.mock.calls.find((c) => c[0] === "watch_local_file");
    expect(watchCall).toBeUndefined();
  });

  it("reflects the new on-disk content when the buffer has no unsaved edits", async () => {
    render();
    await flush();
    expect(currentModelValue).toBe(INITIAL);

    await fireExternalChange("line one\nline two (external)\n");

    expect(currentModelValue).toBe("line one\nline two (external)\n");
    // Clean reload: no conflict notice, buffer not marked dirty.
    expect(query("file-editor-disk-changed-banner")).toBeNull();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not clobber unsaved edits, and surfaces a conflict notice instead", async () => {
    render();
    await flush();

    // Local edit → buffer dirty.
    editContent("line one\nmy local edit\n");
    await flush();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);

    await fireExternalChange("line one\nexternal edit\n");

    // Edits preserved (not overwritten by disk), and the conflict is surfaced.
    expect(currentModelValue).toBe("line one\nmy local edit\n");
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);
    // The banner's triangle is amber, not the banner's body-text colour (#8238).
    const glyph = query("file-editor-disk-changed-banner")!.querySelector('[data-icon="warning"]');
    expect(glyph?.classList.contains(MEANING_TONE_CLASS.warning)).toBe(true);
  });

  it("'Reload from disk' discards unsaved edits and loads the on-disk version", async () => {
    render();
    await flush();

    editContent("line one\nmy local edit\n");
    await flush();
    await fireExternalChange("line one\nexternal edit\n");
    // Precondition: conflict banner up, buffer dirty, disk version differs.
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);

    clickButton("file-editor-disk-changed-reload");
    await flush();

    // Buffer now holds the disk content, is clean (matches disk), banner gone.
    expect(currentModelValue).toBe("line one\nexternal edit\n");
    expect(query("file-editor-disk-changed-banner")).toBeNull();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("'Keep my changes' dismisses the banner, keeps edits dirty, and a later save still writes", async () => {
    render();
    await flush();

    editContent("line one\nmy local edit\n");
    await flush();
    await fireExternalChange("line one\nexternal edit\n");
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();

    clickButton("file-editor-disk-changed-keep");
    await flush();

    // Banner dismissed, but the buffer keeps the local edits and stays dirty.
    expect(query("file-editor-disk-changed-banner")).toBeNull();
    expect(currentModelValue).toBe("line one\nmy local edit\n");
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);

    // A subsequent save is not blocked and writes the user's version to disk.
    mockedInvoke.mockClear();
    clickButton("file-editor-save");
    await flush();
    const writeCall = mockedInvoke.mock.calls.find((c) => c[0] === "local_write_file");
    expect(writeCall, "save should invoke local_write_file").toBeDefined();
    expect((writeCall![1] as { content: string }).content).toBe("line one\nmy local edit\n");
    // Buffer is now saved/clean.
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("re-surfaces the banner when the file changes on disk again after 'Keep my changes'", async () => {
    render();
    await flush();

    editContent("line one\nmy local edit\n");
    await flush();
    await fireExternalChange("line one\nexternal edit\n");
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();

    clickButton("file-editor-disk-changed-keep");
    await flush();
    expect(query("file-editor-disk-changed-banner")).toBeNull();

    // A *new* on-disk change (not the one already dismissed) surfaces again —
    // dismissing one change does not mute the file.
    await fireExternalChange("line one\nanother external edit\n");
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();
    // Edits still preserved.
    expect(currentModelValue).toBe("line one\nmy local edit\n");
  });
});
