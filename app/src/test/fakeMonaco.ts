/**
 * A small fake of `monaco-editor` with a real model registry (#9225, #9227).
 *
 * Suites that run the real `@monaco-editor/react` replace only `monaco-editor`
 * with this fake, so the library's model reuse (`getModel(path) ||
 * createModel(...)`) and its dispose-or-keep on unmount are what they exercise:
 *
 * ```ts
 * vi.mock("monaco-editor", async () => (await import("@/test/fakeMonaco")).fakeMonaco);
 * ```
 *
 * One model per URI, shared by every editor that asks for that URI, the same way
 * Monaco behaves. Each editor renders a `<textarea data-testid="fake-monaco">`;
 * typing into it writes the model, and every editor on that model sees it.
 * FileEditor hands the fake to the library through its module-level
 * `loader.config({ monaco })`.
 */

export interface FakeModel {
  uri: { path: string };
  value: string;
  disposed: boolean;
  listeners: Set<() => void>;
  setValue(v: string): void;
  getValue(): string;
  dispose(): void;
}

export interface FakeEditorEntry {
  model: FakeModel | null;
  input: HTMLTextAreaElement;
}

/** The live models (by URI path) and mounted editors. */
export const fakeMonacoRegistry = {
  models: new Map<string, FakeModel>(),
  editors: [] as FakeEditorEntry[],
};

/** Forget every model and editor. Call in `beforeEach`. */
export function resetFakeMonaco(): void {
  fakeMonacoRegistry.models.clear();
  fakeMonacoRegistry.editors.length = 0;
}

const registry = fakeMonacoRegistry;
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
    uri: { path: key },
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
  } as FakeModel);
  registry.models.set(key, model);
  return model;
}

function create(container: HTMLElement, opts: { model: FakeModel }) {
  const input = document.createElement("textarea");
  input.setAttribute("data-testid", "fake-monaco");
  container.appendChild(input);
  const entry: FakeEditorEntry = { model: null, input };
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

  return lenient({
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
}

/** The module `vi.mock("monaco-editor", ...)` resolves to. */
export const fakeMonaco = {
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49 },
  Uri: { parse: (path: string) => ({ path }) },
  editor: lenient({
    create,
    createModel,
    getModel: (uri: { path: string }) => registry.models.get(uri.path) ?? null,
    getModels: () => [...registry.models.values()],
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
