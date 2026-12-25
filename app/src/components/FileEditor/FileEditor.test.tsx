import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { useAppStore, deriveEditorHostLabel, getComposedLayout } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta, LeafPanel, TerminalTab } from "@/types/terminal";
import { seedLayoutState } from "@/test/layoutState";
import { onFrontendLog } from "@/utils/frontendLog";
import { toast } from "@/components/ui";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import type { ElevatedWriteResult } from "@/types/generated/ElevatedWriteResult";
import type { Writability } from "@/types/generated/Writability";
import type { Commands } from "@/types/commands.generated";
import { utf8Base64 } from "@/test/fileBytes";

// Render Monaco as a plain textarea so the editor mounts in jsdom and we can
// drive content changes through its onChange.
vi.mock("@monaco-editor/react", () => ({
  default: ({
    defaultValue,
    onChange,
  }: {
    defaultValue?: string;
    onChange?: (value: string | undefined) => void;
  }) =>
    React.createElement("textarea", {
      "data-testid": "mock-monaco",
      defaultValue,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => onChange?.(e.target.value),
    }),
  loader: { config: vi.fn() },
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

/** A small file: under the large-file guard's threshold. */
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

/**
 * What an editor tab asks on mount, unless a test says otherwise: the size
 * probe, the remote path, the file watch, the exec capability and writability.
 */
const MOUNT: CommandHandlers = {
  local_stat: ({ path }) => smallFile(path),
  session_stat: ({ path }) => smallFile(path),
  session_realpath: ({ path }) => path,
  watch_local_file: () => undefined,
  unwatch_local_file: () => undefined,
  session_has_exec_capability: () => false,
  session_check_writable: () => "unknown",
};

/** Install the typed fake backend (#6151) with {@link MOUNT} under `handlers`. */
function installBackend(handlers: CommandHandlers = {}): FakeBackend {
  return fakeBackend({ ...MOUNT, ...handlers });
}

/**
 * Encode text the way `session_read_file` returns it over IPC: base64 of the
 * file's raw bytes (file bytes cross IPC as a compact base64 string,
 * not a JSON number-array).
 */
function toB64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Decode a base64 `session_write_file` `data` payload back to text. Inverse of {@link toB64}. */
function fromB64(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

const TAB_ID = "tab-fe-1";
// A remote editor tab is backed by the session layer (#2422). An SFTP-backed
// session (SSH) reads/writes through the `session_*` commands and, once its
// exec-capability probe resolves, unlocks the SFTP-advanced affordances.
const REMOTE_META: EditorTabMeta = {
  filePath: "/etc/hosts",
  isRemote: true,
  sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
};

let container: HTMLDivElement;
let root: Root;

function render(meta: EditorTabMeta = REMOTE_META) {
  act(() => {
    root.render(<FileEditor tabId={TAB_ID} meta={meta} isVisible={true} />);
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

function query(testId: string): HTMLElement | null {
  return container.querySelector(`[data-testid="${testId}"]`);
}

/** Type into the mock Monaco textarea the way React expects (native setter + input event). */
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

describe("FileEditor — save error handling (#969)", () => {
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

  it("surfaces a permission-denied save failure and keeps the buffer dirty", async () => {
    installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      session_write_file: () => {
        throw new Error("create remote file: permission denied");
      },
    });

    render();
    await flush();

    // Make an edit so the buffer is dirty and Save is enabled.
    editContent("127.0.0.1 localhost\n10.0.0.1 edited\n");
    await flush();

    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);

    // No error before the save attempt.
    expect(query("file-editor-save-error")).toBeNull();

    await act(async () => {
      saveBtn.click();
    });
    await flush();

    // The failure is surfaced with a clear, permission-specific message...
    const banner = query("file-editor-save-error");
    expect(banner).not.toBeNull();
    expect(banner?.textContent ?? "").toMatch(/permission denied/i);

    // ...and the buffer stays dirty/unsaved so the user can retry.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);
  });

  // Saving the file the editor opened writes over it (#7743): the session
  // write refuses an existing file unless told it may replace one.
  it("saves over the opened file with the replace flag set", async () => {
    let overwrite: unknown;
    installBackend({
      session_read_file: () => toB64("data\n"),
      session_write_file: (args) => {
        overwrite = (args as { overwrite?: unknown }).overwrite;
      },
    });

    render();
    await flush();
    editContent("data\nmore\n");
    await flush();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    expect(overwrite).toBe(true);
  });

  it("shows a generic save-failed message for non-permission errors", async () => {
    installBackend({
      session_read_file: () => toB64("data\n"),
      session_write_file: () => {
        throw new Error("disk quota exceeded");
      },
    });

    render();
    await flush();
    editContent("data\nmore\n");
    await flush();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    const banner = query("file-editor-save-error");
    expect(banner?.textContent ?? "").toMatch(/disk quota exceeded/i);
  });

  it("clears a prior save error when a later save succeeds", async () => {
    let failNext = true;
    installBackend({
      session_read_file: () => toB64("v1\n"),
      session_write_file: () => {
        if (failNext) throw new Error("permission denied");
      },
    });

    render();
    await flush();
    editContent("v1\nv2\n");
    await flush();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();
    expect(query("file-editor-save-error")).not.toBeNull();

    // Second save succeeds → banner clears and the buffer is clean.
    failNext = false;
    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    expect(query("file-editor-save-error")).toBeNull();
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });
});

describe("FileEditor — close while in error state (#971)", () => {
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

  it("clears the dirty flag when the file fails to load, so the tab is closable", async () => {
    installBackend({
      session_read_file: () => {
        throw new Error("ssh session closed");
      },
    });
    // Simulate a tab that was dirty before the connection dropped.
    useAppStore.setState({ editorDirtyTabs: { [TAB_ID]: true } });

    render();
    await flush();

    // The error view is shown...
    expect(query("file-editor-error")).not.toBeNull();
    // ...and the dirty flag is cleared so TabBar won't raise a stuck close prompt.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
  });

  it("resolves an already-pending close request by closing the failed tab", async () => {
    installBackend({
      session_read_file: () => {
        throw new Error("ssh session closed");
      },
    });
    const closeTabSpy = vi.fn();
    useAppStore.setState({
      closeTab: closeTabSpy,
      pendingCloseRequest: { tabId: TAB_ID, panelId: "panel-1" },
    });

    render();
    await flush();

    expect(closeTabSpy).toHaveBeenCalledWith(TAB_ID, "panel-1");
    expect(useAppStore.getState().pendingCloseRequest).toBeNull();
  });
});

describe("FileEditor — read-only badge + banner (#1325)", () => {
  const REMOTE_RO_META: EditorTabMeta = {
    filePath: "/etc/hosts",
    isRemote: true,
    sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
    permissions: "-rw-r--r--",
  };
  const LOCAL_META: EditorTabMeta = {
    filePath: "/tmp/local.txt",
    isRemote: false,
  };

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

  function mockWritability(result: Writability): FakeBackend {
    return installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      local_read_file_bytes: () => utf8Base64("local body\n"),
      // A resolved exec-capability probe marks the session SFTP-backed, unlocking
      // the writability probe (#2420). Detection only here — no exec channel.
      session_has_exec_capability: () => false,
      session_check_writable: () => result,
    });
  }

  it("renders the badge + banner and shows the parsed permissions in the tooltip", async () => {
    mockWritability("readOnly");
    render(REMOTE_RO_META);
    await flush();

    const badge = query("file-editor-readonly-badge");
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute("title") ?? "").toContain("rw-r--r--");
    expect(query("file-editor-readonly-banner")).not.toBeNull();
  });

  it("dismisses the banner while keeping the badge", async () => {
    mockWritability("readOnly");
    render(REMOTE_RO_META);
    await flush();

    expect(query("file-editor-readonly-banner")).not.toBeNull();
    await act(async () => {
      (query("file-editor-readonly-banner-dismiss") as HTMLButtonElement).click();
    });
    await flush();

    expect(query("file-editor-readonly-banner")).toBeNull();
    // The badge is a persistent state indicator and stays after dismissal.
    expect(query("file-editor-readonly-badge")).not.toBeNull();
  });

  it("shows neither badge nor banner for a writable remote file", async () => {
    mockWritability("writable");
    render(REMOTE_RO_META);
    await flush();

    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
  });

  it("shows neither badge nor banner when writability is unknown", async () => {
    mockWritability("unknown");
    render(REMOTE_RO_META);
    await flush();

    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
  });

  it("does not probe writability for a local file and renders no badge/banner", async () => {
    const backend = mockWritability("readOnly");
    render(LOCAL_META);
    await flush();

    expect(backend.callsTo("session_check_writable")).toEqual([]);
    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
  });
});

describe("FileEditor — elevated (sudo) edit mode (#1329)", () => {
  const REMOTE_RO_META: EditorTabMeta = {
    filePath: "/etc/hosts",
    isRemote: true,
    sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
    permissions: "-rw-r--r--",
  };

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

  /** Query portalled (Radix) dialog content from the whole document. */
  function docQuery(testId: string): HTMLElement | null {
    return document.querySelector(`[data-testid="${testId}"]`);
  }

  function typeInto(el: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  /**
   * Mock the backend for elevated flows. `elevatedResults` is consumed one entry
   * per `session_write_file_elevated` call so a test can script
   * incorrect→incorrect→success sequences.
   */
  function mockBackend(opts: {
    readOnly?: boolean;
    execCapable?: boolean;
    elevatedResults?: ElevatedWriteResult[];
    storeStatus?: "unlocked" | "locked" | "unavailable";
  }): { elevatedCalls: Array<{ sudoPassword: string }> } {
    const { readOnly = true, execCapable = true, elevatedResults = [] } = opts;
    const elevatedCalls: Array<{ sudoPassword: string }> = [];
    const queue = [...elevatedResults];
    installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      session_has_exec_capability: () => execCapable,
      session_check_writable: () => (readOnly ? "readOnly" : "writable"),
      session_write_file_elevated: (args) => {
        elevatedCalls.push(args);
        return queue.shift() ?? { kind: "success" };
      },
      store_credential: () => undefined,
      resolve_credential: () => null,
    });
    return { elevatedCalls };
  }

  it("offers 'Edit with sudo' only when the file is read-only and exec-capable", async () => {
    mockBackend({ readOnly: true, execCapable: true });
    render(REMOTE_RO_META);
    await flush();

    expect(query("file-editor-edit-with-sudo")).not.toBeNull();
    // The plain Save button is replaced by the sudo entry point.
    expect(query("file-editor-save")).toBeNull();
  });

  it("does not offer 'Edit with sudo' when the connection is not exec-capable", async () => {
    mockBackend({ readOnly: true, execCapable: false });
    render(REMOTE_RO_META);
    await flush();

    expect(query("file-editor-edit-with-sudo")).toBeNull();
    expect(query("file-editor-save")).not.toBeNull();
  });

  it("routes an authorized save through the elevated command and shows the sudo marker", async () => {
    const { elevatedCalls } = mockBackend({
      readOnly: true,
      execCapable: true,
      elevatedResults: [{ kind: "success" }],
    });
    render(REMOTE_RO_META);
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();

    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    // The sudo prompt appears; authorize it.
    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "sudo-pw");
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();

    expect(elevatedCalls).toHaveLength(1);
    expect(elevatedCalls[0].sudoPassword).toBe("sudo-pw");
    // Success: buffer is clean and the persistent sudo marker is shown.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
    expect(query("file-editor-sudo-badge")).not.toBeNull();
  });

  it("re-prompts on an incorrect password up to 3 times, then falls to the #969 banner", async () => {
    const { elevatedCalls } = mockBackend({
      readOnly: true,
      execCapable: true,
      elevatedResults: [
        { kind: "incorrectPassword" },
        { kind: "incorrectPassword" },
        { kind: "incorrectPassword" },
      ],
    });
    render(REMOTE_RO_META);
    await flush();
    editContent("127.0.0.1 localhost\nedited\n");
    await flush();

    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    // Three wrong attempts.
    for (let i = 0; i < 3; i++) {
      typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, `wrong-${i}`);
      await act(async () => {
        (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
      });
      await flush();
    }

    expect(elevatedCalls).toHaveLength(3);
    // Dialog is dismissed and the #969 save-error banner is shown with the buffer intact.
    expect(docQuery("sudo-prompt-dialog")).toBeNull();
    expect(query("file-editor-save-error")).not.toBeNull();
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("starts one sudo try for two submits before the first settles; the count never skips (#8651)", async () => {
    const { elevatedCalls } = mockBackend({
      readOnly: true,
      execCapable: true,
      elevatedResults: [{ kind: "incorrectPassword" }, { kind: "incorrectPassword" }],
    });
    render(REMOTE_RO_META);
    await flush();
    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "wrong");
    // Both clicks land before React re-renders the busy state.
    await act(async () => {
      const submit = docQuery("sudo-prompt-submit") as HTMLButtonElement;
      submit.click();
      submit.click();
    });
    await flush();

    expect(elevatedCalls).toHaveLength(1);
    expect(docQuery("sudo-prompt-error")?.textContent).toMatch(/attempt 2 of 3/i);
  });

  it("surfaces a non-password failure ('other') in the #969 banner with the buffer intact", async () => {
    mockBackend({
      readOnly: true,
      execCapable: true,
      elevatedResults: [{ kind: "other", message: "sudo: command not found" }],
    });
    render(REMOTE_RO_META);
    await flush();
    editContent("127.0.0.1 localhost\nedited\n");
    await flush();

    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();
    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "pw");
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();

    const banner = query("file-editor-save-error");
    expect(banner?.textContent ?? "").toMatch(/command not found/i);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("caches the session password so a second elevated save does not re-prompt", async () => {
    const { elevatedCalls } = mockBackend({
      readOnly: true,
      execCapable: true,
      elevatedResults: [{ kind: "success" }, { kind: "success" }],
    });
    render(REMOTE_RO_META);
    await flush();
    editContent("127.0.0.1 localhost\nedit1\n");
    await flush();

    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();
    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "cached-pw");
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();
    expect(elevatedCalls).toHaveLength(1);

    // Edit again and save via the (now elevated) Save button — no dialog.
    editContent("127.0.0.1 localhost\nedit2\n");
    await flush();
    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    expect(docQuery("sudo-prompt-dialog")).toBeNull();
    expect(elevatedCalls).toHaveLength(2);
    expect(elevatedCalls[1].sudoPassword).toBe("cached-pw");
  });

  it("adds a 'Retry with sudo' action to the #969 banner after a failed direct save", async () => {
    // Writability unknown → direct save attempted → permission denied → banner.
    installBackend({
      session_read_file: () => toB64("body\n"),
      session_has_exec_capability: () => true,
      session_check_writable: () => "unknown",
      session_write_file: () => {
        throw new Error("permission denied");
      },
    });
    render(REMOTE_RO_META);
    await flush();
    editContent("body\nmore\n");
    await flush();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    expect(query("file-editor-save-error")).not.toBeNull();
    expect(query("file-editor-save-error-retry-sudo")).not.toBeNull();
  });
});

describe("FileEditor — sudo host label from the session (#2424 / #2426)", () => {
  // A session-backed SSH editor tab (no legacy `sftpSessionId`). Read-only +
  // exec-capable so it reaches the sudo path.
  const SSH_META: EditorTabMeta = {
    filePath: "/etc/hosts",
    isRemote: true,
    sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
    sessionKey: "session:term-owner",
    permissions: "-rw-r--r--",
  };

  /**
   * Seed the owning terminal tab whose connection config supplies the host
   * label. `sessionId` defaults to the editor tab's live session id; pass a
   * different one to simulate a reconnect (the tab id / `sessionKey` stays put).
   */
  function seedOwningTab(
    opts: {
      tabId?: string;
      sessionId?: string;
      config?: Record<string, unknown>;
      type?: string;
    } = {}
  ): void {
    const {
      tabId = "term-owner",
      sessionId = "sftp-sess-1",
      config = { username: "pi", host: "raspberrypi", port: 22 },
      type = "ssh",
    } = opts;
    const tab = {
      id: tabId,
      sessionId,
      title: "owner",
      connectionType: type,
      contentType: "terminal",
      config: { type, config },
      panelId: "leaf-1",
      isActive: true,
    } as unknown as TerminalTab;
    const leaf: LeafPanel = { type: "leaf", id: "leaf-1", tabs: [tab], activeTabId: tabId };
    seedLayoutState({ rootPanel: leaf, activePanelId: "leaf-1" });
  }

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

  function docQuery(testId: string): HTMLElement | null {
    return document.querySelector(`[data-testid="${testId}"]`);
  }

  function typeInto(el: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  /**
   * Mock the elevated backend and capture credential-store calls. `resolvePw`
   * seeds a stored sudo password returned by `resolve_credential`.
   */
  function mockBackend(
    opts: {
      resolvePw?: string | null;
      unlocked?: boolean;
      elevatedResults?: ElevatedWriteResult[];
    } = {}
  ): {
    backend: FakeBackend;
    elevatedCalls: Array<{ sudoPassword: string }>;
    credentialCalls: Array<{ cmd: string; args: Record<string, unknown> }>;
  } {
    const { resolvePw = null } = opts;
    const elevatedQueue = [...(opts.elevatedResults ?? [])];
    const elevatedCalls: Array<{ sudoPassword: string }> = [];
    const credentialCalls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    const backend = installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      session_has_exec_capability: () => true,
      session_check_writable: () => "readOnly",
      session_write_file_elevated: (args) => {
        elevatedCalls.push(args);
        return elevatedQueue.shift() ?? { kind: "success" };
      },
      store_credential: (args) => {
        credentialCalls.push({ cmd: "store_credential", args: { ...args } });
      },
      resolve_credential: (args) => {
        credentialCalls.push({ cmd: "resolve_credential", args: { ...args } });
        return resolvePw;
      },
    });
    return { backend, elevatedCalls, credentialCalls };
  }

  function unlockCredentialStore(): void {
    act(() => {
      useAppStore.setState({
        credentialStoreStatus: { status: "unlocked", mode: "master_password" },
      });
    });
  }

  it("derives the legacy `user@host:port` label from the owning tab config", () => {
    seedOwningTab();
    const label = deriveEditorHostLabel(useAppStore.getState(), SSH_META);
    expect(label).toBe("pi@raspberrypi:22");
  });

  it("stays reconnect-stable: resolves via the owning tab id after the session id changes", () => {
    // A reconnect swapped the live session id, but the owning tab id (and its
    // config) is unchanged — the stale `sessionBrowser.sessionId` no longer
    // matches any tab, yet the label must still resolve via `sessionKey`.
    seedOwningTab({ sessionId: "sftp-sess-RECONNECTED" });
    const label = deriveEditorHostLabel(useAppStore.getState(), SSH_META);
    expect(label).toBe("pi@raspberrypi:22");
  });

  it("returns null for a byte-based backend (no host) → path fallback", () => {
    // A Docker/agent-style session has no user@host:port in its config.
    seedOwningTab({ type: "docker", config: { image: "alpine" } });
    const label = deriveEditorHostLabel(useAppStore.getState(), {
      ...SSH_META,
      sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "docker" },
    });
    expect(label).toBeNull();
  });

  it("returns null when the owning terminal tab is gone", () => {
    // No tab seeded → nothing to source the label from.
    expect(deriveEditorHostLabel(useAppStore.getState(), SSH_META)).toBeNull();
  });

  it("names the host in the sudo prompt for a session-backed SSH tab", async () => {
    mockBackend();
    seedOwningTab();
    render(SSH_META);
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    // Prompt shows the host, not the file path.
    expect(docQuery("sudo-prompt-host")?.textContent).toBe("raspberrypi:22");
    expect(docQuery("sudo-prompt-user")?.textContent).toBe("pi");
  });

  it("falls back to the file path in the sudo prompt when no host label resolves", async () => {
    mockBackend();
    // No owning tab seeded → hostLabel null → file-path fallback.
    render(SSH_META);
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    expect(docQuery("sudo-prompt-host")?.textContent).toBe("/etc/hosts");
  });

  it("namespaces the persisted sudo password under the host label", async () => {
    const { credentialCalls } = mockBackend();
    seedOwningTab();
    render(SSH_META);
    await flush();
    unlockCredentialStore();
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "sudo-pw");
    // Opt into persisting to the credential store.
    await act(async () => {
      (docQuery("sudo-prompt-save-checkbox") as HTMLElement).click();
    });
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();

    const store = credentialCalls.find((c) => c.cmd === "store_credential");
    expect(store).toBeDefined();
    // The credential is keyed by the host label, not the file path.
    expect(store?.args.connectionId).toBe("pi@raspberrypi:22");
    expect(store?.args.credentialType).toBe("sudo_password");
  });

  it("asks to unlock a locked store before saving the sudo password (#8651)", async () => {
    const { credentialCalls } = mockBackend();
    seedOwningTab();
    render(SSH_META);
    await flush();
    const requestUnlock = vi.fn(async () => {
      useAppStore.setState({
        credentialStoreStatus: { status: "unlocked", mode: "master_password" },
      });
      return true;
    });
    act(() => {
      useAppStore.setState({
        credentialStoreStatus: { status: "locked", mode: "master_password" },
        requestUnlock,
      });
    });
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "sudo-pw");
    await act(async () => {
      (docQuery("sudo-prompt-save-checkbox") as HTMLElement).click();
    });
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();

    expect(requestUnlock).toHaveBeenCalledTimes(1);
    const store = credentialCalls.find((c) => c.cmd === "store_credential");
    expect(store?.args.credentialType).toBe("sudo_password");
  });

  it("keeps the sudo password out of persisted tab and workspace state (#1329)", async () => {
    // A distinctive password so any leak is unambiguous.
    const SUDO_PW = "Persist-Secrecy-Sudo-Pw-8e41d7";
    const { backend, elevatedCalls } = mockBackend();
    const persisted: Array<{ cmd: string; args: unknown }> = [];
    backend.handle({
      restore_resolve_mode: () => "always",
      report_window_layout: () => undefined,
      get_workspaces: () => [],
      set_active_workspace: () => undefined,
      get_active_workspace: () => null,
      collect_window_layouts: () => [],
      save_last_session: (args) => {
        persisted.push({ cmd: "save_last_session", args });
      },
      save_workspace: (args) => {
        persisted.push({ cmd: "save_workspace", args });
      },
    });

    // Every frontend log line (the LogViewer and the durable log's source).
    const logLines: string[] = [];
    const unsubscribe = onFrontendLog((e) => logLines.push(`${e.target} ${e.message}`));

    // The owning SSH terminal tab plus this editor tab, as a restorable layout.
    seedOwningTab();
    const editorTab = {
      id: TAB_ID,
      sessionId: null,
      title: "hosts",
      connectionType: "local",
      contentType: "editor",
      editorMeta: SSH_META,
      config: { type: "local", config: {} },
      panelId: "leaf-1",
      isActive: false,
    } as unknown as TerminalTab;
    const owner = getComposedLayout(useAppStore.getState()).rootPanel as LeafPanel;
    seedLayoutState({
      rootPanel: { ...owner, tabs: [...owner.tabs, editorTab] },
      activePanelId: "leaf-1",
    });

    render(SSH_META);
    await flush();
    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();
    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, SUDO_PW);
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();
    // The save went through elevated and the tab is now in sudo mode.
    expect(elevatedCalls).toHaveLength(1);
    expect(elevatedCalls[0].sudoPassword).toBe(SUDO_PW);
    expect(query("file-editor-sudo-badge")).not.toBeNull();

    // Persist the layout both ways the app does: last-session auto-save and an
    // explicit "save as workspace".
    await act(async () => {
      await useAppStore.getState().saveLastSession();
      await useAppStore.getState().saveCurrentAsWorkspace("ws", "all");
    });

    // Positive control: both payloads captured the layout (the owning SSH tab;
    // editor tabs themselves are not part of the persisted shape).
    expect(persisted.map((p) => p.cmd).sort()).toEqual(["save_last_session", "save_workspace"]);
    for (const p of persisted) {
      expect(JSON.stringify(p.args)).toContain("raspberrypi");
      expect(JSON.stringify(p.args)).not.toContain(SUDO_PW);
    }
    // Nor does the in-memory store (what every persisted shape is captured from)
    // carry it.
    expect(JSON.stringify(useAppStore.getState())).not.toContain(SUDO_PW);
    // The only IPC that ever carried the password is the elevated write itself:
    // not a log line, a credential call or any other persisted state.
    const carriers = backend.calls
      .filter(({ args }) => JSON.stringify(args ?? null).includes(SUDO_PW))
      .map(({ command }) => command);
    expect(carriers).toEqual(["session_write_file_elevated"]);
    unsubscribe();
    // Positive control: the elevated save did log.
    expect(logLines.some((l) => l.includes("elevated save succeeded"))).toBe(true);
    expect(logLines.filter((l) => l.includes(SUDO_PW))).toEqual([]);
  });

  it("resolves a saved sudo password under the host label without prompting", async () => {
    const { elevatedCalls, credentialCalls } = mockBackend({ resolvePw: "stored-pw" });
    seedOwningTab();
    render(SSH_META);
    await flush();
    unlockCredentialStore();
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    // The stored password satisfied the save; no prompt was shown.
    expect(docQuery("sudo-prompt-dialog")).toBeNull();
    expect(elevatedCalls).toHaveLength(1);
    expect(elevatedCalls[0].sudoPassword).toBe("stored-pw");
    const resolve = credentialCalls.find((c) => c.cmd === "resolve_credential");
    expect(resolve?.args.connectionId).toBe("pi@raspberrypi:22");
  });

  it("keeps a rejected saved sudo password and prompts instead (#5156)", async () => {
    const { backend, elevatedCalls } = mockBackend({
      resolvePw: "stored-pw",
      elevatedResults: [{ kind: "incorrectPassword" }],
    });
    seedOwningTab();
    render(SSH_META);
    await flush();
    unlockCredentialStore();
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    // The stored password was tried and rejected: the prompt opens, and the
    // saved password is never deleted.
    expect(elevatedCalls).toHaveLength(1);
    expect(docQuery("sudo-prompt-dialog")).not.toBeNull();
    expect(backend.calls.map((c) => c.command)).not.toContain("remove_credential");
  });
});

describe("FileEditor — toolbar composes shared UI primitives (#1358)", () => {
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

  it("renders the Save action as a shared Button primitive", async () => {
    installBackend({
      session_read_file: () => toB64("data\n"),
    });
    render();
    await flush();

    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn).not.toBeNull();
    expect(saveBtn.classList.contains("ui-btn")).toBe(true);
  });

  it("renders the save-error dismiss as a shared Button primitive", async () => {
    installBackend({
      session_read_file: () => toB64("data\n"),
      session_write_file: () => {
        throw new Error("permission denied");
      },
    });
    render();
    await flush();
    editContent("data\nmore\n");
    await flush();
    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    const dismiss = query("file-editor-save-error-dismiss") as HTMLButtonElement;
    expect(dismiss).not.toBeNull();
    expect(dismiss.classList.contains("ui-btn")).toBe(true);
  });
});

describe("FileEditor — SFTP-only read-only fallback (#1330)", () => {
  const REMOTE_RO_META: EditorTabMeta = {
    filePath: "/etc/hosts",
    isRemote: true,
    sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
    permissions: "-rw-r--r--",
  };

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

  /** Query portalled (Radix) dialog content from the whole document. */
  function docQuery(testId: string): HTMLElement | null {
    return document.querySelector(`[data-testid="${testId}"]`);
  }

  function typeInto(el: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  /**
   * Mock a read-only remote file on a connection with **no** exec channel
   * (SFTP-only / relayed), recording any Save-a-copy / Download backend calls.
   */
  function mockSftpOnlyReadonly(home?: string): {
    writeCalls: Array<Commands["session_write_file"]["args"]>;
    downloadCalls: Array<Commands["session_download"]["args"]>;
    backend: FakeBackend;
  } {
    const writeCalls: Array<Commands["session_write_file"]["args"]> = [];
    const downloadCalls: Array<Commands["session_download"]["args"]> = [];
    const backend = installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      session_has_exec_capability: () => false,
      session_check_writable: () => "readOnly",
      session_realpath: () => {
        if (home === undefined) throw new Error("no realpath");
        return home;
      },
      session_write_file: (args) => {
        writeCalls.push(args);
      },
      session_download: (args) => {
        downloadCalls.push(args);
        return "transfer-1";
      },
    });
    return { writeCalls, downloadCalls, backend };
  }

  it("shows the fallback banner, disables Save, and offers copy/download without Edit-with-sudo", async () => {
    mockSftpOnlyReadonly();
    render(REMOTE_RO_META);
    await flush();

    // The fallback banner explains that sudo elevation is unavailable.
    const banner = query("file-editor-readonly-banner");
    expect(banner).not.toBeNull();
    expect(banner?.textContent ?? "").toMatch(/sudo elevation isn't available/i);

    // No sudo entry point on an SFTP-only connection.
    expect(query("file-editor-edit-with-sudo")).toBeNull();

    // Save is present but disabled — even after an edit (a direct save can't succeed).
    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn).not.toBeNull();
    expect(saveBtn.disabled).toBe(true);
    editContent("127.0.0.1 localhost\nedited\n");
    await flush();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);

    // The fallback actions are offered instead.
    expect(query("file-editor-save-copy")).not.toBeNull();
    expect(query("file-editor-download")).not.toBeNull();
  });

  it("pre-fills Save a copy with the file's basename under the remote home (#1535)", async () => {
    mockSftpOnlyReadonly("/home/user");
    render(REMOTE_RO_META);
    await flush();

    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();

    // The read-only original is /etc/hosts; the default should point at the
    // writable home, not the original path the save would fail on.
    const input = docQuery("save-copy-input") as HTMLInputElement;
    expect(input.value).toBe("/home/user/hosts");
  });

  it("falls back to a .copy sibling when the remote home can't be resolved (#1535)", async () => {
    mockSftpOnlyReadonly(); // realpath rejects
    render(REMOTE_RO_META);
    await flush();

    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();

    const input = docQuery("save-copy-input") as HTMLInputElement;
    expect(input.value).toBe("/etc/hosts.copy");
  });

  it("writes the buffer to the chosen writable remote path via Save a copy", async () => {
    const { writeCalls } = mockSftpOnlyReadonly();
    render(REMOTE_RO_META);
    await flush();
    editContent("127.0.0.1 localhost\nmy edit\n");
    await flush();

    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();

    // Choose a writable destination and confirm.
    typeInto(docQuery("save-copy-input") as HTMLInputElement, "/home/user/hosts.copy");
    await act(async () => {
      (docQuery("save-copy-submit") as HTMLButtonElement).click();
    });
    await flush();

    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].path).toBe("/home/user/hosts.copy");
    expect(fromB64(writeCalls[0].data)).toBe("127.0.0.1 localhost\nmy edit\n");
  });

  it("downloads the file to a chosen local path via Download", async () => {
    const { downloadCalls } = mockSftpOnlyReadonly();
    vi.mocked(save).mockResolvedValueOnce("/local/hosts.txt");
    render(REMOTE_RO_META);
    await flush();

    await act(async () => {
      (query("file-editor-download") as HTMLButtonElement).click();
    });
    await flush();
    await flush();

    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0].remotePath).toBe("/etc/hosts");
    expect(downloadCalls[0].localPath).toBe("/local/hosts.txt");
  });

  it("a failed Save a copy names the file, gives the reason, and Retry writes again (#7098)", async () => {
    const failure = vi.spyOn(toast, "failure");
    const { writeCalls, backend } = mockSftpOnlyReadonly();
    backend.handle({
      session_write_file: (args) => {
        writeCalls.push(args);
        if (writeCalls.length === 1) throw new Error("permission denied");
      },
    });
    render(REMOTE_RO_META);
    await flush();
    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();
    typeInto(docQuery("save-copy-input") as HTMLInputElement, "/home/user/hosts.copy");
    await act(async () => {
      (docQuery("save-copy-submit") as HTMLButtonElement).click();
    });
    await flush();

    expect(failure).toHaveBeenCalledTimes(1);
    const shown = failure.mock.calls[0][0];
    expect(shown.title).toBe("Couldn't save a copy of \u201chosts\u201d");
    expect(String(shown.reason)).toContain("permission denied");
    await act(async () => {
      shown.retry?.();
    });
    await flush();
    expect(writeCalls.map((c) => c.path)).toEqual([
      "/home/user/hosts.copy",
      "/home/user/hosts.copy",
    ]);
    expect(failure).toHaveBeenCalledTimes(1);
    failure.mockRestore();
  });

  it("a failed Download names the file, gives the reason, and Retry downloads again (#7098)", async () => {
    const failure = vi.spyOn(toast, "failure");
    const { downloadCalls, backend } = mockSftpOnlyReadonly();
    backend.handle({
      session_download: (args) => {
        downloadCalls.push(args);
        if (downloadCalls.length === 1) throw new Error("no space left on device");
        return "transfer-2";
      },
    });
    vi.mocked(save).mockResolvedValueOnce("/local/hosts.txt");
    render(REMOTE_RO_META);
    await flush();
    await act(async () => {
      (query("file-editor-download") as HTMLButtonElement).click();
    });
    await flush();
    await flush();

    expect(failure).toHaveBeenCalledTimes(1);
    const shown = failure.mock.calls[0][0];
    expect(shown.title).toBe("Couldn't download \u201chosts\u201d");
    expect(String(shown.reason)).toContain("no space left on device");
    await act(async () => {
      shown.retry?.();
    });
    await flush();
    expect(downloadCalls.map((c) => c.localPath)).toEqual(["/local/hosts.txt", "/local/hosts.txt"]);
    failure.mockRestore();
  });

  it("keeps the exec-capable Edit-with-sudo path (no fallback) when a shell exists", async () => {
    installBackend({
      session_read_file: () => toB64("body\n"),
      session_has_exec_capability: () => true,
      session_check_writable: () => "readOnly",
    });
    render(REMOTE_RO_META);
    await flush();

    // The #1329 path is intact: the sudo entry point shows, fallback actions do not.
    expect(query("file-editor-edit-with-sudo")).not.toBeNull();
    expect(query("file-editor-save-copy")).toBeNull();
    expect(query("file-editor-download")).toBeNull();
  });
});

describe("FileEditor — session-layer backed tabs (#1557)", () => {
  const SESSION_META: EditorTabMeta = {
    filePath: "/srv/app/config.yml",
    isRemote: true,
    sessionBrowser: { sessionId: "sess-ftp-1", connectionType: "ftp" },
  };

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

  it("reads the file through session_read_file and never touches the SFTP path", async () => {
    const backend = installBackend({
      session_read_file: (args) => {
        expect(args).toMatchObject({ sessionId: "sess-ftp-1", path: "/srv/app/config.yml" });
        return toB64("port: 8080\n");
      },
    });

    render(SESSION_META);
    await flush();

    expect((query("mock-monaco") as HTMLTextAreaElement).value).toBe("port: 8080\n");
    const commands = backend.calls.map((c) => c.command);
    expect(commands).toContain("session_read_file");
    expect(commands.filter((c) => String(c).startsWith("sftp_"))).toEqual([]);
  });

  it("decodes non-ASCII content returned as bytes", async () => {
    installBackend({
      session_read_file: () => toB64("gruß: 🌍\n"),
    });

    render(SESSION_META);
    await flush();

    expect((query("mock-monaco") as HTMLTextAreaElement).value).toBe("gruß: 🌍\n");
  });

  it("saves the buffer back through session_write_file", async () => {
    const writes: Array<Commands["session_write_file"]["args"]> = [];
    installBackend({
      session_read_file: () => toB64("port: 8080\n"),
      session_write_file: (args) => {
        writes.push(args);
      },
    });

    render(SESSION_META);
    await flush();

    editContent("port: 9090\n");
    await flush();

    const saveBtn = query("file-editor-save") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    await act(async () => {
      saveBtn.click();
    });
    await flush();

    expect(writes).toHaveLength(1);
    expect(writes[0].sessionId).toBe("sess-ftp-1");
    expect(writes[0].path).toBe("/srv/app/config.yml");
    expect(fromB64(writes[0].data)).toBe("port: 9090\n");
    // A successful save clears the dirty flag and raises no error banner.
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
    expect(query("file-editor-save-error")).toBeNull();
  });

  it("surfaces a failed session save and keeps the buffer dirty", async () => {
    installBackend({
      session_read_file: () => toB64("port: 8080\n"),
      session_write_file: () => {
        throw new Error("write config.yml: permission denied");
      },
    });

    render(SESSION_META);
    await flush();

    editContent("port: 9090\n");
    await flush();

    await act(async () => {
      (query("file-editor-save") as HTMLButtonElement).click();
    });
    await flush();

    expect(query("file-editor-save-error")?.textContent ?? "").toMatch(/permission denied/i);
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(true);
  });

  it("offers no SFTP-advanced affordances for a byte-based (non-SFTP) backend", async () => {
    // A byte-based session backend (FTP here) rejects the SFTP-advanced probe —
    // exactly how the backend's SessionManager::sftp_transfer_browser behaves for
    // a non-SFTP browser. That reject is the capability signal (#2420): the tab
    // stays on the plain read/write path with none of the advanced affordances,
    // and even a read-only verdict would never be probed for.
    const backend = installBackend({
      session_read_file: () => toB64("body\n"),
      session_has_exec_capability: () => {
        throw new Error("Session file browser does not support SFTP advanced operations");
      },
      // Were these ever reached, they would light up the sudo / fallback UI.
      session_check_writable: () => "readOnly",
    });

    render(SESSION_META);
    await flush();
    await flush();

    // The session layer exposes read/write only: no writability probe, no sudo,
    // no realpath-backed "save a copy", no SFTP download.
    expect(query("file-editor-remote-badge")).not.toBeNull();
    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-edit-with-sudo")).toBeNull();
    expect(query("file-editor-save-copy")).toBeNull();
    expect(query("file-editor-download")).toBeNull();
    // The advanced ops are gated off the failed probe: no writability / realpath
    // round-trip is made once the backend reports it is not SFTP-backed.
    const calls = backend.calls.map((c) => c.command);
    expect(calls).not.toContain("session_check_writable");
    expect(calls).not.toContain("session_realpath");
    // The SFTP-family commands are never used on the session path either.
    expect(calls.filter((c) => c.startsWith("sftp_"))).toEqual([]);
  });

  it("surfaces a session read failure as a load error", async () => {
    installBackend({
      session_read_file: () => {
        throw new Error("no such file");
      },
    });

    render(SESSION_META);
    await flush();

    expect(container.textContent ?? "").toMatch(/no such file/i);
  });
});

describe("FileEditor — SFTP-backed session tab reaches SFTP parity (#2420)", () => {
  // A session-layer tab whose backend IS SFTP-backed (SSH). The
  // `session_has_exec_capability` probe resolves for it (rather than rejecting as
  // a byte-based backend would), which is the capability signal that unlocks the
  // SFTP-advanced affordances on the session path.
  const SESSION_SSH_META: EditorTabMeta = {
    filePath: "/etc/hosts",
    isRemote: true,
    sessionBrowser: { sessionId: "sess-ssh-1", connectionType: "ssh" },
    permissions: "-rw-r--r--",
  };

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

  function docQuery(testId: string): HTMLElement | null {
    return document.querySelector(`[data-testid="${testId}"]`);
  }

  function typeInto(el: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    act(() => {
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  /**
   * Mock a session-backed SFTP connection through the `session_*` twins, so the
   * advanced ops resolve exactly as they would for an SSH-backed session.
   */
  function mockSessionSftp(opts: {
    execCapable?: boolean;
    writable?: "writable" | "readOnly" | "unknown";
    home?: string;
    elevatedResults?: ElevatedWriteResult[];
  }): {
    commands: () => string[];
    elevatedCalls: Array<Commands["session_write_file_elevated"]["args"]>;
    writeCalls: Array<Commands["session_write_file"]["args"]>;
    downloadCalls: Array<Commands["session_download"]["args"]>;
  } {
    const { execCapable = true, writable = "readOnly", home, elevatedResults = [] } = opts;
    const elevatedCalls: Array<Commands["session_write_file_elevated"]["args"]> = [];
    const writeCalls: Array<Commands["session_write_file"]["args"]> = [];
    const downloadCalls: Array<Commands["session_download"]["args"]> = [];
    const queue = [...elevatedResults];
    const backend = installBackend({
      session_read_file: () => toB64("127.0.0.1 localhost\n"),
      // The probe resolves (does not reject) → the session is SFTP-backed.
      session_has_exec_capability: () => execCapable,
      session_check_writable: () => writable,
      session_realpath: () => {
        if (home === undefined) throw new Error("no realpath");
        return home;
      },
      session_write_file_elevated: (args) => {
        elevatedCalls.push(args);
        return queue.shift() ?? { kind: "success" };
      },
      session_write_file: (args) => {
        writeCalls.push(args);
      },
      session_download: (args) => {
        downloadCalls.push(args);
        return "transfer-1";
      },
    });
    /** The command names called so far. */
    const commands = () => backend.calls.map((c) => c.command);
    return { commands, elevatedCalls, writeCalls, downloadCalls };
  }

  it("probes writability over the session path and shows the read-only badge", async () => {
    const { commands } = mockSessionSftp({ execCapable: false, writable: "readOnly" });
    render(SESSION_SSH_META);
    await flush();
    await flush();

    // Writability was probed via the session twin, never the SftpManager path.
    expect(commands()).toContain("session_check_writable");
    expect(commands().filter((c) => c.startsWith("sftp_"))).toEqual([]);
    const badge = query("file-editor-readonly-badge");
    expect(badge).not.toBeNull();
    expect(badge?.getAttribute("title") ?? "").toContain("rw-r--r--");
  });

  it("offers 'Edit with sudo' for a read-only file on an exec-capable session", async () => {
    mockSessionSftp({ execCapable: true, writable: "readOnly" });
    render(SESSION_SSH_META);
    await flush();
    await flush();

    expect(query("file-editor-edit-with-sudo")).not.toBeNull();
    expect(query("file-editor-save")).toBeNull();
  });

  it("routes an authorized elevated save through session_write_file_elevated", async () => {
    const { elevatedCalls } = mockSessionSftp({
      execCapable: true,
      writable: "readOnly",
      elevatedResults: [{ kind: "success" }],
    });
    render(SESSION_SSH_META);
    await flush();
    await flush();

    editContent("127.0.0.1 localhost\nedited\n");
    await flush();

    await act(async () => {
      (query("file-editor-edit-with-sudo") as HTMLButtonElement).click();
    });
    await flush();

    typeInto(docQuery("sudo-prompt-input") as HTMLInputElement, "sudo-pw");
    await act(async () => {
      (docQuery("sudo-prompt-submit") as HTMLButtonElement).click();
    });
    await flush();

    expect(elevatedCalls).toHaveLength(1);
    expect(elevatedCalls[0].sessionId).toBe("sess-ssh-1");
    expect(elevatedCalls[0].remotePath).toBe("/etc/hosts");
    expect(elevatedCalls[0].sudoPassword).toBe("sudo-pw");
    expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBe(false);
    expect(query("file-editor-sudo-badge")).not.toBeNull();
  });

  it("offers the SFTP-only copy/download fallback when the session has no shell", async () => {
    mockSessionSftp({ execCapable: false, writable: "readOnly" });
    render(SESSION_SSH_META);
    await flush();
    await flush();

    const banner = query("file-editor-readonly-banner");
    expect(banner?.textContent ?? "").toMatch(/sudo elevation isn't available/i);
    expect(query("file-editor-edit-with-sudo")).toBeNull();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
    expect(query("file-editor-save-copy")).not.toBeNull();
    expect(query("file-editor-download")).not.toBeNull();
  });

  it("writes a copy to a writable path via the session layer", async () => {
    const { writeCalls } = mockSessionSftp({ execCapable: false, writable: "readOnly" });
    render(SESSION_SSH_META);
    await flush();
    await flush();
    editContent("127.0.0.1 localhost\nmy edit\n");
    await flush();

    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();

    typeInto(docQuery("save-copy-input") as HTMLInputElement, "/home/user/hosts.copy");
    await act(async () => {
      (docQuery("save-copy-submit") as HTMLButtonElement).click();
    });
    await flush();

    // Save-a-copy on the session path writes bytes through session_write_file.
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].sessionId).toBe("sess-ssh-1");
    expect(writeCalls[0].path).toBe("/home/user/hosts.copy");
    expect(fromB64(writeCalls[0].data)).toBe("127.0.0.1 localhost\nmy edit\n");
  });

  it("pre-fills Save a copy under the session realpath home", async () => {
    mockSessionSftp({ execCapable: false, writable: "readOnly", home: "/home/user" });
    render(SESSION_SSH_META);
    await flush();
    await flush();

    await act(async () => {
      (query("file-editor-save-copy") as HTMLButtonElement).click();
    });
    await flush();

    expect((docQuery("save-copy-input") as HTMLInputElement).value).toBe("/home/user/hosts");
  });

  it("downloads the file via session_download", async () => {
    const { downloadCalls } = mockSessionSftp({ execCapable: false, writable: "readOnly" });
    vi.mocked(save).mockResolvedValueOnce("/local/hosts.txt");
    render(SESSION_SSH_META);
    await flush();
    await flush();

    await act(async () => {
      (query("file-editor-download") as HTMLButtonElement).click();
    });
    await flush();
    await flush();

    expect(downloadCalls).toHaveLength(1);
    expect(downloadCalls[0].sessionId).toBe("sess-ssh-1");
    expect(downloadCalls[0].remotePath).toBe("/etc/hosts");
    expect(downloadCalls[0].localPath).toBe("/local/hosts.txt");
  });
});

describe("FileEditor — FTP writability hint + editing limits", () => {
  const FTP_META: EditorTabMeta = {
    filePath: "/pub/readme.txt",
    isRemote: true,
    sessionBrowser: { sessionId: "sess-ftp-2", connectionType: "ftp" },
  };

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

  /** Mock a byte-based (non-SFTP) FTP session whose stat reports `writable`. */
  function mockFtpSession(writable: boolean | null | "reject") {
    installBackend({
      session_read_file: () => toB64("hello\n"),
      session_has_exec_capability: () => {
        throw new Error("session is not SFTP-backed");
      },
      session_stat: () => {
        if (writable === "reject") throw new Error("stat failed");
        return {
          name: "readme.txt",
          path: "/pub/readme.txt",
          isDirectory: false,
          size: 6,
          modified: "",
          permissions: null,
          writable,
        };
      },
    });
  }

  it("disables Save and shows the read-only notice when the listing reports read-only", async () => {
    mockFtpSession(false);
    render(FTP_META);
    await flush();
    await flush();

    editContent("hello\nedited\n");
    await flush();

    expect(query("file-editor-readonly-badge")).not.toBeNull();
    const banner = query("file-editor-readonly-banner");
    expect(banner?.textContent).toContain("read-only for your login");
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
    // No SFTP-only affordances on a byte-based backend.
    expect(query("file-editor-save-copy")).toBeNull();
    expect(query("file-editor-edit-with-sudo")).toBeNull();
    // The unknown-writability note is not shown once the answer is known.
    expect(query("file-editor-ftp-note")).toBeNull();
    expect(query("file-editor-ftp-badge")).not.toBeNull();
  });

  it("shows a dismissible FTP limits note when writability is unknown", async () => {
    mockFtpSession(null);
    render(FTP_META);
    await flush();
    await flush();

    const note = query("file-editor-ftp-note");
    expect(note?.textContent).toContain("didn't report whether you can write");
    expect(note?.textContent).toContain("not atomic");
    expect(query("file-editor-readonly-badge")).toBeNull();

    editContent("hello\nedited\n");
    await flush();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);

    act(() => {
      (query("file-editor-ftp-note-dismiss") as HTMLButtonElement).click();
    });
    expect(query("file-editor-ftp-note")).toBeNull();
  });

  it("treats a failed stat as unknown and keeps Save available", async () => {
    mockFtpSession("reject");
    render(FTP_META);
    await flush();
    await flush();

    expect(query("file-editor-ftp-note")).not.toBeNull();
    editContent("changed\n");
    await flush();
    expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows only the FTP badge (limits in its tooltip) when the file is writable", async () => {
    mockFtpSession(true);
    render(FTP_META);
    await flush();
    await flush();

    const badge = query("file-editor-ftp-badge");
    expect(badge?.getAttribute("title")).toContain("re-upload the whole file");
    expect(query("file-editor-ftp-note")).toBeNull();
    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
  });

  it("does not show the FTP badge or note on a non-FTP byte-based session", async () => {
    mockFtpSession(null);
    render({
      ...FTP_META,
      sessionBrowser: { sessionId: "sess-docker-1", connectionType: "docker" },
    });
    await flush();
    await flush();

    expect(query("file-editor-ftp-badge")).toBeNull();
    expect(query("file-editor-ftp-note")).toBeNull();
  });
});
