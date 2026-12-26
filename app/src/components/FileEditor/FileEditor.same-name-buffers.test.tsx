import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import type { FileEntry } from "@/types/generated/FileEntry";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import { withTooltip } from "@/test/tooltip";
import { flushAsync } from "@/test/flushAsync";

/**
 * #9225: two open files with the same name must never share one text buffer.
 *
 * Unlike the other FileEditor suites, this one does NOT mock
 * `@monaco-editor/react`. The real library runs, so its model reuse
 * (`getModel(path) || createModel(...)`) and its dispose-on-unmount are what the
 * test exercises. Only `monaco-editor` itself is replaced, by a small fake with a
 * real model registry: one model per URI, shared by every editor that asks for
 * that URI, the same way Monaco behaves. FileEditor hands this fake to the
 * library through its module-level `loader.config({ monaco })`.
 */

interface FakeModel {
  uri: string;
  value: string;
  disposed: boolean;
  listeners: Set<() => void>;
  setValue(v: string): void;
  getValue(): string;
  dispose(): void;
}

const registry = vi.hoisted(() => ({
  models: new Map<string, FakeModel>(),
  editors: [] as { model: FakeModel | null; input: HTMLTextAreaElement }[],
}));

vi.mock("monaco-editor", () => {
  const noop = () => ({ dispose() {} });
  // Answer any member the editor code reads but this fake does not model.
  const lenient = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(t, key) {
        if (key in t) return (t as Record<PropertyKey, unknown>)[key];
        if (key === "then") return undefined;
        return noop;
      },
    });

  function createModel(value: string, _language?: string, uri?: { path: string }): FakeModel {
    const key = uri?.path ?? `inmemory://model/${registry.models.size + 1}`;
    const model: FakeModel = lenient({
      uri: key,
      value,
      disposed: false,
      listeners: new Set<() => void>(),
      setValue(v: string) {
        model.value = v;
        for (const l of [...model.listeners]) l();
      },
      getValue: () => model.value,
      dispose() {
        model.disposed = true;
        model.listeners.clear();
        if (registry.models.get(key) === model) registry.models.delete(key);
      },
      getOptions: () => ({ tabSize: 4, insertSpaces: true }),
      getLanguageId: () => "plaintext",
      getEOL: () => "\n",
      getLineCount: () => 1,
      getFullModelRange: () => ({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 1,
      }),
      uriObject: { path: key },
    } as FakeModel);
    registry.models.set(key, model);
    return model;
  }

  function create(container: HTMLElement, opts: { model: FakeModel }) {
    const input = document.createElement("textarea");
    input.setAttribute("data-testid", "fake-monaco");
    container.appendChild(input);
    const entry = { model: null as FakeModel | null, input };
    registry.editors.push(entry);
    const contentListeners = new Set<() => void>();
    const relay = () => {
      input.value = entry.model?.value ?? "";
      for (const l of [...contentListeners]) l();
    };
    const attach = (m: FakeModel | null) => {
      entry.model?.listeners.delete(relay);
      entry.model = m;
      m?.listeners.add(relay);
      input.value = m?.value ?? "";
    };
    attach(opts.model);
    // Typing goes into the model, like Monaco: every editor on it sees it.
    input.addEventListener("input", () => entry.model?.setValue(input.value));

    const editor = lenient({
      getModel: () => (entry.model && !entry.model.disposed ? entry.model : null),
      setModel: (m: FakeModel | null) => attach(m),
      getValue: () => entry.model?.value ?? "",
      setValue: (v: string) => entry.model?.setValue(v),
      onDidChangeModelContent(cb: () => void) {
        contentListeners.add(cb);
        return { dispose: () => contentListeners.delete(cb) };
      },
      getDomNode: () => container,
      getPosition: () => ({ lineNumber: 1, column: 1 }),
      getOption: () => false,
      saveViewState: () => ({}),
      restoreViewState: () => {},
      pushUndoStop: () => true,
      executeEdits: (_s: string, edits: { text: string | null }[]) => {
        entry.model?.setValue(edits[0]?.text ?? "");
        return true;
      },
      dispose() {
        attach(null);
        input.remove();
        const i = registry.editors.indexOf(entry);
        if (i >= 0) registry.editors.splice(i, 1);
      },
    });
    return editor;
  }

  return {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { KeyS: 49 },
    Uri: { parse: (path: string) => ({ path }) },
    editor: lenient({
      create,
      createModel,
      getModel: (uri: { path: string }) => registry.models.get(uri.path) ?? null,
      EndOfLineSequence: { LF: 0, CRLF: 1 },
      EditorOption: { readOnly: 91 },
      getModelMarkers: () => [],
    }),
    languages: lenient({
      getLanguages: () => [
        { id: "plaintext", aliases: ["Plain Text"] },
        { id: "yaml", aliases: ["YAML"] },
      ],
    }),
  };
});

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
    modified: "t0",
    permissions: null,
    writable: null,
  };
}

function toB64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

function fromB64(b64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

const HOST_A: EditorTabMeta = {
  filePath: "/a/config.yml",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-host-a", connectionType: "ssh" },
};
const HOST_B: EditorTabMeta = {
  filePath: "/b/config.yml",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-host-b", connectionType: "ssh" },
};
const LOCAL_A: EditorTabMeta = { filePath: "/home/me/a/config.yml", isRemote: false };
const LOCAL_B: EditorTabMeta = { filePath: "/home/me/b/config.yml", isRemote: false };

/** What each host (or the local disk) holds, by `sessionId|path`. */
let disk: Record<string, string>;
let backend: FakeBackend;

function installBackend(extra: CommandHandlers = {}) {
  backend = fakeBackend({
    local_stat: ({ path }) => smallFile(path),
    session_stat: ({ path }) => smallFile(path),
    session_realpath: ({ path }) => path,
    watch_local_file: () => undefined,
    unwatch_local_file: () => undefined,
    session_has_exec_capability: () => false,
    session_check_writable: () => "unknown",
    session_read_file: ({ sessionId, path }) => toB64(disk[`${sessionId}|${path}`]),
    session_write_file: ({ sessionId, path, data }) => {
      disk[`${sessionId}|${path}`] = fromB64(data as unknown as string);
    },
    local_read_file_bytes: ({ path }) => toB64(disk[`local|${path}`]),
    local_write_file: ({ path, content }) => {
      disk[`local|${path}`] = content as string;
    },
    ...extra,
  });
}

let container: HTMLDivElement;
let root: Root;

interface Pane {
  tabId: string;
  meta: EditorTabMeta;
  keepModel?: boolean;
  supersededByZoom?: boolean;
}

function render(panes: Pane[]) {
  act(() => {
    root.render(
      withTooltip(
        <>
          {panes.map((p) => (
            <div key={`${p.tabId}${p.keepModel ? "-zoom" : ""}`} data-pane={p.tabId}>
              <FileEditor
                tabId={p.tabId}
                meta={p.meta}
                isVisible
                keepModel={p.keepModel}
                supersededByZoom={p.supersededByZoom}
              />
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

function paneEl(tabId: string, nth = 0): HTMLElement {
  return container.querySelectorAll<HTMLElement>(`[data-pane="${tabId}"]`)[nth];
}

function editorText(tabId: string, nth = 0): string {
  const ta = paneEl(tabId, nth).querySelector<HTMLTextAreaElement>('[data-testid="fake-monaco"]');
  if (!ta) throw new Error(`no editor mounted for ${tabId}`);
  return ta.value;
}

function type(tabId: string, value: string): void {
  const ta = paneEl(tabId).querySelector<HTMLTextAreaElement>('[data-testid="fake-monaco"]')!;
  act(() => {
    ta.value = value;
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function save(tabId: string): Promise<void> {
  const btn = paneEl(tabId).querySelector<HTMLButtonElement>('[data-testid="file-editor-save"]')!;
  expect(btn.disabled).toBe(false);
  await act(async () => {
    btn.click();
  });
  await flush();
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  registry.models.clear();
  registry.editors.length = 0;
  disk = {
    "sess-host-a|/a/config.yml": "host: a\n",
    "sess-host-b|/b/config.yml": "host: b\n",
    "local|/home/me/a/config.yml": "local: a\n",
    "local|/home/me/b/config.yml": "local: b\n",
  };
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  installBackend();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("FileEditor — same-name files keep their own buffers (#9225)", () => {
  it("shows each remote file's own text in its own tab", async () => {
    render([
      { tabId: "tab-a", meta: HOST_A },
      { tabId: "tab-b", meta: HOST_B },
    ]);
    await flush();

    expect(editorText("tab-a")).toBe("host: a\n");
    expect(editorText("tab-b")).toBe("host: b\n");
  });

  it("keeps an edit in one tab out of the other", async () => {
    render([
      { tabId: "tab-a", meta: HOST_A },
      { tabId: "tab-b", meta: HOST_B },
    ]);
    await flush();

    type("tab-a", "host: a\nedited: yes\n");
    await flush();

    expect(editorText("tab-a")).toBe("host: a\nedited: yes\n");
    expect(editorText("tab-b")).toBe("host: b\n");
    const dirty = useAppStore.getState().editorDirtyTabs;
    expect(dirty["tab-a"]).toBe(true);
    expect(dirty["tab-b"]).toBeFalsy();
  });

  it("saves tab B's text to host B's file only (remote)", async () => {
    render([
      { tabId: "tab-a", meta: HOST_A },
      { tabId: "tab-b", meta: HOST_B },
    ]);
    await flush();

    // The user edits what tab B shows: appends a line and saves.
    type("tab-b", `${editorText("tab-b")}port: 2\n`);
    await flush();
    await save("tab-b");

    const writes = backend.callsTo("session_write_file");
    expect(writes).toHaveLength(1);
    expect(writes[0].sessionId).toBe("sess-host-b");
    expect(writes[0].path).toBe("/b/config.yml");
    expect(disk["sess-host-b|/b/config.yml"]).toBe("host: b\nport: 2\n");
    expect(disk["sess-host-a|/a/config.yml"]).toBe("host: a\n");
  });

  it("saves tab B's text to B's path only (local)", async () => {
    render([
      { tabId: "tab-a", meta: LOCAL_A },
      { tabId: "tab-b", meta: LOCAL_B },
    ]);
    await flush();

    type("tab-b", `${editorText("tab-b")}more: 1\n`);
    await flush();
    await save("tab-b");

    const writes = backend.callsTo("local_write_file");
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("/home/me/b/config.yml");
    expect(disk["local|/home/me/b/config.yml"]).toBe("local: b\nmore: 1\n");
    expect(disk["local|/home/me/a/config.yml"]).toBe("local: a\n");
  });

  it("closing tab A leaves tab B's editor working", async () => {
    render([
      { tabId: "tab-a", meta: HOST_A },
      { tabId: "tab-b", meta: HOST_B },
    ]);
    await flush();

    // Close tab A: its editor unmounts and disposes its own model.
    render([{ tabId: "tab-b", meta: HOST_B }]);
    await flush();

    const bModels = registry.editors.map((e) => e.model);
    expect(bModels).toHaveLength(1);
    expect(bModels[0]?.disposed).toBe(false);
    expect(editorText("tab-b")).toBe("host: b\n");

    type("tab-b", "host: b\nafter-close: 1\n");
    await flush();
    await save("tab-b");
    expect(disk["sess-host-b|/b/config.yml"]).toBe("host: b\nafter-close: 1\n");
    expect(disk["sess-host-a|/a/config.yml"]).toBe("host: a\n");
  });

  it("still shares one model between a tab and its own zoom overlay", async () => {
    render([
      { tabId: "tab-a", meta: HOST_A, supersededByZoom: true },
      { tabId: "tab-a", meta: HOST_A, keepModel: true },
    ]);
    await flush();

    expect(registry.editors).toHaveLength(2);
    expect(registry.editors[0].model).toBe(registry.editors[1].model);

    // Closing the overlay (keepModel) keeps the in-panel editor's model alive.
    render([{ tabId: "tab-a", meta: HOST_A, supersededByZoom: false }]);
    await flush();
    expect(registry.editors).toHaveLength(1);
    expect(registry.editors[0].model?.disposed).toBe(false);
    expect(editorText("tab-a")).toBe("host: a\n");
  });
});
