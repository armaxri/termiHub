import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import type { FileEntry } from "@/types/generated/FileEntry";
import { fakeBackend, type FakeBackend } from "@/test/fakeBackend";
import { __emitSessionViewForTest, type ProjectedSessionLifecycle } from "@/store/sessionBridge";
import { save } from "@/services/nativeDialog";
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";

vi.mock("@/services/nativeDialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@/store/layoutSelectors", async () => {
  const actual =
    await vi.importActual<typeof import("@/store/layoutSelectors")>("@/store/layoutSelectors");
  return { ...actual, getLayoutTabGroups: vi.fn(actual.getLayoutTabGroups) };
});

// Remote tabs don't OS-watch, but FileEditor still imports onLocalFileChanged;
// stub it so the module resolves (it is never invoked for remote tabs). Keep the
// real base64 helpers — api.ts's session_read_file decode depends on them.
vi.mock("@/services/events", async () => {
  const actual = await vi.importActual<typeof import("@/services/events")>("@/services/events");
  return { ...actual, onLocalFileChanged: vi.fn(() => Promise.resolve(() => {})) };
});

// Functional Monaco mock: renders a textarea, calls onMount with a small fake
// editor backed by a mutable model string, and reflects model.setValue back
// into the textarea — so the reload path (which drives the model directly) is
// observable end to end. Mirrors the sibling local external-change suite.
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

/**
 * #7097: a remote file's editor never loses the buffer and never writes over a
 * change it did not see. It shows the session's state, offers Retry and a local
 * copy when a save fails, Retry and Close tab when a load fails, and stats the
 * file before every write.
 */

const TAB_ID = "tab-fe-safety-1";
const OWNER_TAB = "term-owner-1";
const META: EditorTabMeta = {
  filePath: "/etc/app.conf",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-1", connectionType: "ssh" },
  sessionKey: `session:${OWNER_TAB}`,
};
const INITIAL = "key = 1\n";

let diskContent = INITIAL;
let statValue = { modified: "t0", size: INITIAL.length };
let writeError: Error | null = null;
let readError: Error | null = null;
let remoteGone = false;
let backend: FakeBackend;
let viewVersion = 1_000_000;

function statEntry(): FileEntry {
  return {
    name: "app.conf",
    path: META.filePath,
    isDirectory: false,
    permissions: null,
    writable: null,
    ...statValue,
  };
}

function toB64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

function fromB64(b64: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

function installInvoke() {
  backend = fakeBackend({
    session_read_file: () => {
      if (readError) throw readError;
      return toB64(diskContent);
    },
    session_write_file: ({ data }) => {
      if (writeError) throw writeError;
      diskContent = fromB64(data as unknown as string);
      statValue = { modified: `w${Date.now()}`, size: diskContent.length };
    },
    session_stat: () => {
      if (remoteGone) throw { code: "not_found", message: "File not found: /etc/app.conf" };
      return statEntry();
    },
    session_check_writable: () => "unknown",
    session_has_exec_capability: () => false,
    session_realpath: () => "/home/user",
    local_write_file: () => undefined,
  });
}

let container: HTMLDivElement;
let root: Root;

function render(meta: EditorTabMeta = META) {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={meta} isVisible />));
  });
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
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

async function click(testId: string): Promise<void> {
  await act(async () => {
    (query(testId) as HTMLButtonElement).click();
  });
  await flush();
}

function writes(): string[] {
  return backend.callsTo("session_write_file").map((a) => fromB64(a.data as unknown as string));
}

function lifecycle(status: ProjectedSessionLifecycle["status"], extra = {}) {
  act(() => {
    __emitSessionViewForTest(
      {
        sessions: {
          [OWNER_TAB]: {
            status,
            reconnect: { phase: "idle", attempt: 0, delayMs: 0 },
            ...extra,
          } as ProjectedSessionLifecycle,
        },
      },
      ++viewVersion
    );
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  useAppStore.setState({ ...useAppStore.getInitialState() });
  currentModelValue = "";
  diskContent = INITIAL;
  statValue = { modified: "t0", size: INITIAL.length };
  writeError = null;
  readError = null;
  remoteGone = false;
  // The window is NOT focused, so the 4-second poll never runs: only the
  // pre-save check can see a remote change (#7097).
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  vi.spyOn(console, "error").mockImplementation(() => {});
  installInvoke();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  lifecycle("connected");
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("FileEditor — pre-save remote check (#7097)", () => {
  it("shows the conflict banner instead of writing when the remote file changed", async () => {
    render();
    await flush();
    editContent("key = 1\nmine\n");
    await flush();

    // Someone else saved inside the poll gap.
    diskContent = "key = 1\ntheirs\n";
    statValue = { modified: "t1", size: diskContent.length };

    await click("file-editor-save");

    expect(writes()).toEqual([]);
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();
    expect(diskContent).toBe("key = 1\ntheirs\n");
    // The buffer is kept and still unsaved.
    expect(currentModelValue).toBe("key = 1\nmine\n");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);

    // A second Save while the conflict is open still does not write.
    await click("file-editor-save");
    expect(writes()).toEqual([]);
  });

  it("writes over the remote change only after Keep my changes", async () => {
    render();
    await flush();
    editContent("key = 1\nmine\n");
    await flush();
    diskContent = "key = 1\ntheirs\n";
    statValue = { modified: "t1", size: diskContent.length };
    await click("file-editor-save");
    expect(writes()).toEqual([]);

    await click("file-editor-disk-changed-keep");
    await click("file-editor-save");

    expect(writes()).toEqual(["key = 1\nmine\n"]);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("writes when only the mtime moved and the text is the same", async () => {
    render();
    await flush();
    editContent("key = 1\nmine\n");
    await flush();
    statValue = { modified: "t-touched", size: INITIAL.length };

    await click("file-editor-save");

    expect(writes()).toEqual(["key = 1\nmine\n"]);
    expect(query("file-editor-disk-changed-banner")).toBeNull();
  });

  it("compares against the last save, so saving twice does not raise a conflict", async () => {
    render();
    await flush();
    editContent("a\n");
    await flush();
    await click("file-editor-save");
    editContent("a\nb\n");
    await flush();
    await click("file-editor-save");

    expect(writes()).toEqual(["a\n", "a\nb\n"]);
    expect(query("file-editor-disk-changed-banner")).toBeNull();
  });
});

describe("FileEditor — save-error banner (#7097)", () => {
  it("says Couldn't save with the plain cause and keeps the buffer", async () => {
    writeError = new Error("channel closed");
    render();
    await flush();
    editContent("key = 1\nunsaved work\n");
    await flush();

    await click("file-editor-save");

    expect(query("file-editor-save-error-title")?.textContent).toBe("Couldn't save app.conf");
    expect(query("file-editor-save-error-reason")?.textContent).toBe(
      "The connection to the server was lost."
    );
    expect(query("file-editor-save-error")?.textContent).not.toMatch(/Save failed/);
    expect(currentModelValue).toBe("key = 1\nunsaved work\n");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("writes the buffer to a local file from Save a copy on this computer", async () => {
    writeError = new Error("channel closed");
    vi.mocked(save).mockResolvedValue("/Users/me/Desktop/app.conf");
    render();
    await flush();
    editContent("key = 1\nunsaved work\n");
    await flush();
    await click("file-editor-save");

    await click("file-editor-save-error-save-local");

    expect(backend.callsTo("local_write_file")).toEqual([
      expect.objectContaining({
        path: "/Users/me/Desktop/app.conf",
        content: "key = 1\nunsaved work\n",
      }),
    ]);
    // A copy is not a save: the tab still holds unsaved edits.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
    expect(currentModelValue).toBe("key = 1\nunsaved work\n");
  });

  it("writes nothing when the local save dialog is cancelled", async () => {
    writeError = new Error("disk quota exceeded");
    vi.mocked(save).mockResolvedValue(null);
    render();
    await flush();
    editContent("x\n");
    await flush();
    await click("file-editor-save");

    expect(query("file-editor-save-error-reason")?.textContent).toBe("disk quota exceeded");
    await click("file-editor-save-error-save-local");
    expect(backend.callsTo("local_write_file")).toEqual([]);
  });

  it("Retry saves again and clears the banner once the write lands", async () => {
    writeError = new Error("connection reset by peer");
    render();
    await flush();
    editContent("x\n");
    await flush();
    await click("file-editor-save");
    expect(query("file-editor-save-error")).not.toBeNull();

    writeError = null;
    await click("file-editor-save-error-retry");

    // The failed attempt, then the retry that landed.
    expect(writes()).toEqual(["x\n", "x\n"]);
    expect(query("file-editor-save-error")).toBeNull();
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });
});

describe("FileEditor — load error (#7097)", () => {
  it("says Couldn't open with the reason, and Retry loads the file", async () => {
    readError = new Error("no such file");
    render();
    await flush();

    expect(query("file-editor-error-title")?.textContent).toBe("Couldn't open app.conf");
    expect(query("file-editor-error-reason")?.textContent).toBe("no such file");
    expect(container.textContent).not.toMatch(/Failed to load/);

    readError = null;
    await click("file-editor-error-retry");

    expect(query("file-editor-error")).toBeNull();
    expect(currentModelValue).toBe(INITIAL);
  });

  it("Close tab closes the tab from its panel", async () => {
    readError = new Error("session not found");
    const closeTab = vi.fn();
    useAppStore.setState({ closeTab } as never);
    vi.mocked(getLayoutTabGroups).mockReturnValue([
      {
        id: "group-1",
        rootPanel: { type: "leaf", id: "panel-7", tabs: [{ id: TAB_ID }] },
      },
    ] as never);
    render();
    await flush();

    expect(query("file-editor-error-reason")?.textContent).toBe(
      "The connection to the server was lost."
    );
    await click("file-editor-error-close");
    expect(closeTab).toHaveBeenCalledWith(TAB_ID, "panel-7");
  });
});

describe("FileEditor — connection state (#7097)", () => {
  it("shows Reconnecting…, holds Save and offers a local copy", async () => {
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();

    lifecycle("reconnecting");
    await flush();

    expect(query("file-editor-link-badge")?.textContent).toBe("Reconnecting…");
    expect(query("file-editor-link-banner")?.textContent).toMatch(/Your changes are kept/);
    // Off with a reason (#9873): focusable, saying why in the shared tooltip.
    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.hasAttribute("title")).toBe(false);
    expect(offReasonOf(saveBtn)).toMatch(/connection is back/);
    expect(tooltipOf(saveBtn)).toMatch(/connection is back/);
    expect(query("file-editor-link-save-local")).not.toBeNull();
  });

  it("says why Save is off once the connection is lost (#9873)", async () => {
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();

    lifecycle("sessionLost");
    await flush();

    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn.getAttribute("aria-disabled")).toBe("true");
    expect(saveBtn.getAttribute("aria-describedby")).toBeTruthy();
    expect(offReasonOf(saveBtn)).toBe("Save is unavailable: the connection was lost");
    expect(tooltipOf(saveBtn)).toBe("Save is unavailable: the connection was lost");
  });

  it("says why Save and close did not save while the link is down (#8663)", async () => {
    const closeTab = vi.fn();
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    lifecycle("reconnecting");
    await flush();
    act(() => {
      useAppStore.setState({
        closeTab,
        pendingCloseRequest: { tabId: TAB_ID, panelId: "panel-7" },
      });
    });
    await flush();

    // The dialog renders in a portal, outside the container.
    const saveAndClose = document.querySelector<HTMLButtonElement>(
      '[data-testid="unsaved-changes-save-and-close"]'
    );
    await act(async () => saveAndClose!.click());
    await flush();

    expect(writes()).toEqual([]);
    expect(closeTab).not.toHaveBeenCalled();
    // The link banner says it, not a second banner repeating it (#10112).
    expect(query("file-editor-save-error")).toBeNull();
    expect(query("file-editor-link-banner")?.textContent).toContain(
      "Couldn't save app.conf: the connection was lost. Your changes are kept here."
    );
  });

  it("says up front that Save and close can't run while the link is down (#9231)", async () => {
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    lifecycle("failed", { error: "timed out" });
    await flush();
    act(() => {
      useAppStore.setState({ pendingCloseRequest: { tabId: TAB_ID, panelId: "panel-7" } });
    });
    await flush();

    const saveAndClose = document.querySelector<HTMLButtonElement>(
      '[data-testid="unsaved-changes-save-and-close"]'
    );
    // Shown as unavailable, described by why.
    expect(saveAndClose?.getAttribute("aria-disabled")).toBe("true");
    const blocked = document.querySelector('[data-testid="unsaved-changes-save-blocked"]');
    expect(blocked?.textContent).toMatch(
      /The connection to the server was lost\. Reconnect first, or save a copy/
    );
    expect(saveAndClose?.getAttribute("aria-describedby")).toBe(blocked?.id);
  });

  it("offers Save and close plainly while the link is up (#9231)", async () => {
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    act(() => {
      useAppStore.setState({ pendingCloseRequest: { tabId: TAB_ID, panelId: "panel-7" } });
    });
    await flush();

    expect(
      document
        .querySelector('[data-testid="unsaved-changes-save-and-close"]')
        ?.getAttribute("aria-disabled")
    ).toBeNull();
    expect(document.querySelector('[data-testid="unsaved-changes-save-blocked"]')).toBeNull();
  });

  it("shows Connection failed and Session ended in the error tone", async () => {
    render();
    await flush();

    lifecycle("failed", { error: "timed out" });
    await flush();
    expect(query("file-editor-link-badge")?.textContent).toBe("Connection failed");
    expect(query("file-editor-link-badge")?.className).toMatch(/ui-badge--danger/);

    lifecycle("sessionLost");
    await flush();
    expect(query("file-editor-link-badge")?.textContent).toBe("Session ended");
    // Lost for good, it says so rather than "the connection was lost" (#9004).
    expect(query("file-editor-link-banner")?.textContent).toMatch(
      /The session on the server can't be resumed\./
    );

    lifecycle("connected");
    await flush();
    expect(query("file-editor-link-badge")).toBeNull();
    expect(query("file-editor-link-banner")).toBeNull();
  });

  it("shows nothing for a session with no lifecycle record", async () => {
    render();
    await flush();
    expect(query("file-editor-link-badge")).toBeNull();
    expect(query("file-editor-link-banner")).toBeNull();
  });
});

describe("FileEditor — Reconnect (#8314)", () => {
  it("offers Retry in the failed banner, wired to the owning session (#9601)", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    render();
    await flush();

    lifecycle("reconnecting");
    await flush();
    // Nothing to press while a reconnect already runs.
    expect(query("file-editor-link-reconnect")).toBeNull();

    lifecycle("failed", { error: "timed out" });
    await flush();
    // The terminal's verb for a failed connection, not Reconnect (#9601).
    expect(query("file-editor-link-reconnect")?.textContent).toBe("Retry");
    expect(query("file-editor-link-banner")?.textContent).toContain("Connection failed");
    await click("file-editor-link-reconnect");
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);
  });

  it("offers no Reconnect once the live session is lost for good", async () => {
    render();
    await flush();
    lifecycle("sessionLost");
    await flush();
    expect(query("file-editor-link-banner")).not.toBeNull();
    expect(query("file-editor-link-reconnect")).toBeNull();
  });

  it("names a lost-for-good session and offers Start new shell, keeping the edits (#9004)", async () => {
    const startFreshShellForTab = vi.fn();
    useAppStore.setState({ startFreshShellForTab } as never);
    render();
    await flush();
    editContent("key = 1\nunsaved work\n");
    await flush();

    lifecycle("sessionLost");
    await flush();

    const banner = query("file-editor-link-banner");
    expect(banner?.textContent).toMatch(/The session on the server can't be resumed\./);
    expect(banner?.textContent).toMatch(/Your changes are kept here\./);
    expect(banner?.textContent).toMatch(/Start a new shell to save\./);
    // No copy asks for a Reconnect that is not offered.
    expect(banner?.textContent).not.toMatch(/Reconnect/);
    expect(query("file-editor-link-new-shell")?.textContent).toBe("Start new shell");
    // The unsaved text stays, and a local copy is still on offer.
    expect(currentModelValue).toBe("key = 1\nunsaved work\n");
    expect((query("mock-monaco") as HTMLTextAreaElement).value).toBe("key = 1\nunsaved work\n");
    expect(query("file-editor-link-save-local")).not.toBeNull();
    expect(query("file-editor-save")?.getAttribute("aria-disabled")).toBe("true");

    await click("file-editor-link-new-shell");
    expect(startFreshShellForTab).toHaveBeenCalledWith(OWNER_TAB);
    expect(currentModelValue).toBe("key = 1\nunsaved work\n");
    expect(writes()).toEqual([]);
  });

  it("a load error on a lost link reconnects, then reads the file again", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    readError = new Error("session not found");
    render();
    await flush();
    lifecycle("failed", { error: "timed out" });
    await flush();

    expect(query("file-editor-error-reason")?.textContent).toBe(
      "The connection to the server was lost."
    );
    // Retry alone would fail again while the link is down.
    expect(query("file-editor-error-retry")).toBeNull();
    await click("file-editor-error-reconnect");
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);

    readError = null;
    lifecycle("connected");
    await flush();
    expect(query("file-editor-error")).toBeNull();
    expect(currentModelValue).toBe(INITIAL);
  });
});

describe("FileEditor — save error on a lost link (#8391, #10112)", () => {
  /** The primary buttons in the notices above the buffer. */
  function primaries(): HTMLElement[] {
    return [
      ...container.querySelectorAll<HTMLElement>(
        "[data-testid='file-editor-link-banner'] .ui-btn--primary, [data-testid='file-editor-save-error'] .ui-btn--primary"
      ),
    ];
  }

  /** Save through the close dialog's Save and close, which reaches the save while the link is down. */
  async function saveAndClose(): Promise<void> {
    act(() => {
      useAppStore.setState({ pendingCloseRequest: { tabId: TAB_ID, panelId: "panel-7" } });
    });
    await flush();
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="unsaved-changes-save-and-close"]'
    );
    await act(async () => button!.click());
    await flush();
  }

  it("a save that failed on the lost link shows one banner, Reconnect and save, then saves once", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    writeError = new Error("channel closed");
    render();
    await flush();
    editContent("key = 1\nunsaved work\n");
    await flush();
    await click("file-editor-save");
    lifecycle("disconnected");
    await flush();

    // One banner for one lost connection, with one primary and one local copy.
    expect(query("file-editor-save-error")).toBeNull();
    const banner = query("file-editor-link-banner");
    expect(banner?.textContent).toContain(
      "Couldn't save app.conf: the connection was lost. Your changes are kept here."
    );
    expect(primaries().map((b) => b.textContent)).toEqual(["Reconnect and save"]);
    expect(container.querySelectorAll("[data-testid$='save-local']")).toHaveLength(1);

    await click("file-editor-link-reconnect");
    expect(reconnectTerminal).toHaveBeenCalledWith(OWNER_TAB);
    // Nothing is written while the link is still down, and the buffer stays.
    expect(writes()).toEqual(["key = 1\nunsaved work\n"]);
    expect(currentModelValue).toBe("key = 1\nunsaved work\n");

    writeError = null;
    lifecycle("reconnecting");
    await flush();
    lifecycle("connected");
    await flush();

    expect(writes()).toEqual(["key = 1\nunsaved work\n", "key = 1\nunsaved work\n"]);
    expect(diskContent).toBe("key = 1\nunsaved work\n");
    expect(query("file-editor-save-error")).toBeNull();
    expect(query("file-editor-link-banner")).toBeNull();
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("a save while the session ended shows one banner whose primary reconnects, then saves once", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    lifecycle("disconnected");
    await flush();
    await saveAndClose();

    expect(writes()).toEqual([]);
    expect(query("file-editor-save-error")).toBeNull();
    expect(primaries().map((b) => b.textContent)).toEqual(["Reconnect and save"]);
    expect(container.querySelectorAll("[data-testid$='save-local']")).toHaveLength(1);

    await click("file-editor-link-reconnect");
    expect(reconnectTerminal).toHaveBeenCalledTimes(1);
    lifecycle("connected");
    await flush();
    expect(writes()).toEqual(["key = 1\nwork\n"]);
    // A later drop and return does not save it again.
    lifecycle("disconnected");
    await flush();
    lifecycle("connected");
    await flush();
    expect(writes()).toEqual(["key = 1\nwork\n"]);
  });

  it("a save while the session reconnects waits in the one banner and runs once it is back", async () => {
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    lifecycle("reconnecting");
    await flush();
    await saveAndClose();

    expect(writes()).toEqual([]);
    expect(query("file-editor-save-error")).toBeNull();
    const banner = query("file-editor-link-banner");
    expect(banner?.textContent).toContain("Couldn't save app.conf: the connection was lost.");
    expect(banner?.textContent).toContain("It saves once the connection is back.");
    expect(primaries()).toEqual([]);
    expect(container.querySelectorAll("[data-testid$='save-local']")).toHaveLength(1);

    lifecycle("connected");
    await flush();
    expect(writes()).toEqual(["key = 1\nwork\n"]);
    expect(query("file-editor-save-error")).toBeNull();
    lifecycle("reconnecting");
    await flush();
    lifecycle("connected");
    await flush();
    expect(writes()).toEqual(["key = 1\nwork\n"]);
  });

  it("keeps the banner and the buffer when the save after reconnect fails again", async () => {
    const reconnectTerminal = vi.fn();
    useAppStore.setState({ reconnectTerminal } as never);
    writeError = new Error("channel closed");
    render();
    await flush();
    editContent("work\n");
    await flush();
    await click("file-editor-save");
    lifecycle("failed", { error: "timed out" });
    await flush();
    // The failed connection's verb, with the save (#9601, #10112).
    expect(query("file-editor-link-reconnect")?.textContent).toBe("Retry and save");
    await click("file-editor-link-reconnect");
    lifecycle("connected");
    await flush();

    expect(writes()).toEqual(["work\n", "work\n"]);
    expect(query("file-editor-save-error")).not.toBeNull();
    expect(currentModelValue).toBe("work\n");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("does not save when the link comes back by another way, and drops the stale error", async () => {
    writeError = new Error("channel closed");
    render();
    await flush();
    editContent("work\n");
    await flush();
    await click("file-editor-save");
    lifecycle("disconnected");
    await flush();
    writeError = null;
    // Reconnected from the terminal, not from Reconnect and save.
    lifecycle("connected");
    await flush();

    expect(writes()).toEqual(["work\n"]);
    expect(query("file-editor-save-error")).toBeNull();
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("shows the won't-help hint and no Retry for a permanent cause (#8664)", async () => {
    writeError = new Error("Permission denied");
    render();
    await flush();
    editContent("x\n");
    await flush();
    lifecycle("failed", { error: "timed out" });
    await flush();
    lifecycle("connected");
    await flush();
    await click("file-editor-save");

    expect(query("file-editor-save-error-hint")?.textContent).toBe(
      "Retry won't help until the permissions allow it."
    );
    expect(query("file-editor-save-error-reconnect")).toBeNull();
    expect(query("file-editor-save-error-retry")).toBeNull();
  });
});

describe("FileEditor — permission load error (#8313)", () => {
  it("says read access, shows the won't-help hint and makes Close tab primary", async () => {
    readError = new Error("Permission denied");
    render();
    await flush();

    expect(query("file-editor-error-reason")?.textContent).toBe(
      "Permission denied: you don't have read access to this file."
    );
    expect(query("file-editor-error-hint")?.textContent).toBe(
      "Retry won't help until the permissions allow it."
    );
    expect(query("file-editor-error-close")?.className).toMatch(/primary/);
    expect(query("file-editor-error-retry")?.className).not.toMatch(/primary/);
  });
});

describe("FileEditor — Save with sudo… while the link is down (#10119)", () => {
  function installSudoRoute(): void {
    backend.handle({
      session_check_writable: () => "readOnly",
      session_has_exec_capability: () => true,
    });
  }

  const sudoPrompt = () => document.querySelector('[data-testid="sudo-prompt-dialog"]');

  it.each([
    ["reconnecting", "Save waits until the connection is back"],
    ["sessionLost", "Save is unavailable: the connection was lost"],
  ] as const)("greys Save with sudo… and opens no sudo prompt while %s", async (status, reason) => {
    installSudoRoute();
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    expect(query("file-editor-save-with-sudo")?.getAttribute("aria-disabled")).not.toBe("true");

    lifecycle(status);
    await flush();

    const sudo = query("file-editor-save-with-sudo") as HTMLButtonElement;
    expect(sudo.getAttribute("aria-disabled")).toBe("true");
    expect(offReasonOf(sudo)).toBe(reason);
    expect(tooltipOf(sudo)).toBe(reason);
    await click("file-editor-save-with-sudo");

    expect(sudoPrompt()).toBeNull();
    expect(writes()).toEqual([]);
    expect(currentModelValue).toBe("key = 1\nwork\n");
  });

  it("offers no Retry with sudo on a save error once the link drops", async () => {
    backend.handle({ session_has_exec_capability: () => true });
    writeError = new Error("Permission denied");
    render();
    await flush();
    editContent("key = 1\nwork\n");
    await flush();
    await click("file-editor-save");
    expect(query("file-editor-save-error-retry-sudo")).not.toBeNull();

    lifecycle("sessionLost");
    await flush();

    expect(query("file-editor-save-error-retry-sudo")).toBeNull();
    expect(sudoPrompt()).toBeNull();
  });
});

describe("FileEditor — file banners while the link is down (#10302)", () => {
  /** Every primary button in the notices above the buffer. */
  function noticePrimaries(): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(".ui-pane-notice .ui-btn--primary")];
  }

  async function raiseGone(): Promise<void> {
    render();
    await flush();
    editContent("key = 1\nmine\n");
    await flush();
    remoteGone = true;
    await click("file-editor-save");
    expect(query("file-editor-gone-banner")).not.toBeNull();
  }

  async function raiseConflict(): Promise<void> {
    render();
    await flush();
    editContent("key = 1\nmine\n");
    await flush();
    diskContent = "key = 1\ntheirs\n";
    statValue = { modified: "t1", size: diskContent.length };
    await click("file-editor-save");
    expect(query("file-editor-disk-changed-banner")).not.toBeNull();
  }

  it.each([
    ["reconnecting", "Save waits until the connection is back"],
    ["sessionLost", "Save is unavailable: the connection was lost"],
  ] as const)(
    "turns Save to recreate it off with the toolbar's reason and drops it to secondary while %s",
    async (status, reason) => {
      await raiseGone();
      const recreate = query("file-editor-gone-recreate") as HTMLButtonElement;
      expect(recreate.className).toMatch(/primary/);
      expect(recreate.getAttribute("aria-disabled")).not.toBe("true");

      lifecycle(status);
      await flush();

      const off = query("file-editor-gone-recreate") as HTMLButtonElement;
      expect(off.getAttribute("aria-disabled")).toBe("true");
      expect(offReasonOf(off)).toBe(reason);
      expect(offReasonOf(off)).toBe(offReasonOf(query("file-editor-save")));
      expect(off.className).not.toMatch(/primary/);
      // The link banner keeps the only primary action.
      expect(noticePrimaries().length).toBeLessThanOrEqual(1);
      for (const p of noticePrimaries()) {
        expect(p.closest("[data-testid='file-editor-link-banner']")).not.toBeNull();
      }
      // Save a copy… and Close tab need no server and stay on.
      expect(query("file-editor-gone-save-copy")?.getAttribute("aria-disabled")).not.toBe("true");
      expect(query("file-editor-gone-close")?.getAttribute("aria-disabled")).not.toBe("true");

      const before = writes().length;
      await click("file-editor-gone-recreate");
      expect(writes().length).toBe(before);
    }
  );

  it("shows one primary, Reconnect and save, when a save is pending on a gone file", async () => {
    useAppStore.setState({ reconnectTerminal: vi.fn() } as never);
    await raiseGone();
    lifecycle("disconnected");
    await flush();
    await click("file-editor-save");

    const primaries = noticePrimaries();
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toMatch(/Reconnect/);
  });

  it.each([
    ["reconnecting", "Save waits until the connection is back"],
    ["sessionLost", "Save is unavailable: the connection was lost"],
  ] as const)(
    "turns Compare and Reload off with the toolbar's reason while %s",
    async (status, reason) => {
      await raiseConflict();
      const reads = backend.callsTo("session_read_file").length;

      lifecycle(status);
      await flush();

      for (const testId of [
        "file-editor-disk-changed-compare",
        "file-editor-disk-changed-reload",
      ]) {
        const button = query(testId) as HTMLButtonElement;
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect(offReasonOf(button)).toBe(reason);
        await click(testId);
      }
      expect(backend.callsTo("session_read_file").length).toBe(reads);
      expect(currentModelValue).toBe("key = 1\nmine\n");
      // Keep my changes touches nothing on the server and stays on.
      expect(query("file-editor-disk-changed-keep")?.getAttribute("aria-disabled")).not.toBe(
        "true"
      );
    }
  );

  it("turns the banner actions back on once the link is up", async () => {
    await raiseConflict();
    lifecycle("reconnecting");
    await flush();
    lifecycle("connected");
    await flush();
    expect(query("file-editor-disk-changed-reload")?.getAttribute("aria-disabled")).not.toBe(
      "true"
    );
  });

  it("points the read-only notice at the local copy while the link is down", async () => {
    backend.handle({
      session_check_writable: () => "readOnly",
      session_has_exec_capability: () => true,
    });
    render();
    await flush();
    const notice = () => query("file-editor-readonly-banner")?.textContent ?? "";
    expect(notice()).toContain("Save with sudo…");

    lifecycle("sessionLost");
    await flush();

    expect(notice()).not.toContain("Save with sudo");
    expect(notice()).toContain("Save a copy on this computer to keep your changes.");
  });
});
