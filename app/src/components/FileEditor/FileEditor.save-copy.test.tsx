import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { save } from "@tauri-apps/plugin-dialog";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import type { Writability } from "@/types/generated/Writability";
import type { Commands } from "@/types/commands.generated";
import { withTooltip } from "@/test/tooltip";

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
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={meta} isVisible={true} />));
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

/** Query portalled (Radix) dialog content from the whole document. */
function docQuery(testId: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(el: HTMLElement | null): Promise<void> {
  expect(el).not.toBeNull();
  await act(async () => {
    el?.click();
  });
  await flush();
}

const REMOTE_RO_META: EditorTabMeta = { ...REMOTE_META, permissions: "-r--r--r--" };
const ORIGINAL = "127.0.0.1 localhost\n";
const EDITED = "127.0.0.1 localhost\nmy edit\n";

type WriteArgs = Commands["session_write_file"]["args"];

/**
 * A remote file on an SFTP session. `existing` paths already exist on the
 * host: a write without the replace flag is refused there, as the backend's
 * no-clobber check does (#7734).
 */
function mockRemote(opts: { writable: Writability; existing?: string[] }): {
  writeCalls: WriteArgs[];
  localWrites: Array<Commands["local_write_file"]["args"]>;
  downloadCalls: unknown[];
} {
  const existing = new Set(opts.existing ?? []);
  const writeCalls: WriteArgs[] = [];
  const localWrites: Array<Commands["local_write_file"]["args"]> = [];
  const downloadCalls: unknown[] = [];
  installBackend({
    session_read_file: () => toB64(ORIGINAL),
    session_has_exec_capability: () => false,
    session_check_writable: () => opts.writable,
    session_realpath: () => "/home/user",
    session_write_file: (args) => {
      writeCalls.push(args);
      if (!args.overwrite && existing.has(args.path)) {
        throw new Error(`${args.path}: already exists; it was not replaced`);
      }
    },
    local_write_file: (args) => {
      localWrites.push(args);
    },
    session_download: (args) => {
      downloadCalls.push(args);
      return "transfer-1";
    },
  });
  return { writeCalls, localWrites, downloadCalls };
}

/** Open Save a copy, aim it at `path` on the host and submit. */
async function saveRemoteCopy(path: string): Promise<void> {
  await click(query("file-editor-save-copy"));
  typeInto(docQuery("save-copy-input") as HTMLInputElement, path);
  await click(docQuery("save-copy-submit"));
}

describe("FileEditor — Save a copy never replaces silently (#8662)", () => {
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

  it("writes a new remote copy without the replace flag", async () => {
    const { writeCalls } = mockRemote({ writable: "readOnly" });
    render(REMOTE_RO_META);
    await flush();
    editContent(EDITED);
    await flush();

    await saveRemoteCopy("/home/user/hosts (copy)");

    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].path).toBe("/home/user/hosts (copy)");
    expect(writeCalls[0].overwrite).toBe(false);
    expect(fromB64(writeCalls[0].data)).toBe(EDITED);
    expect(docQuery("save-copy-dialog")).toBeNull();
  });

  it("asks before replacing an existing remote file, and Cancel leaves it alone", async () => {
    const { writeCalls } = mockRemote({ writable: "readOnly", existing: ["/home/user/.bashrc"] });
    render(REMOTE_RO_META);
    await flush();

    await saveRemoteCopy("/home/user/.bashrc");

    // Refused, not replaced: one exclusive attempt, then the shared confirm.
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].overwrite).toBe(false);
    const confirm = docQuery("save-copy-replace-dialog");
    expect(confirm).not.toBeNull();
    expect(confirm?.textContent).toContain("/home/user/.bashrc");

    await click(docQuery("save-copy-replace-cancel"));
    expect(writeCalls).toHaveLength(1);
    expect(docQuery("save-copy-replace-dialog")).toBeNull();
    // Back in the Save a copy dialog, to pick another path.
    expect(docQuery("save-copy-dialog")).not.toBeNull();
  });

  it("replaces an existing remote file only after the user confirms", async () => {
    const { writeCalls } = mockRemote({ writable: "readOnly", existing: ["/home/user/.bashrc"] });
    render(REMOTE_RO_META);
    await flush();
    editContent(EDITED);
    await flush();

    await saveRemoteCopy("/home/user/.bashrc");
    await click(docQuery("save-copy-replace-confirm"));

    expect(writeCalls.map((c) => c.overwrite)).toEqual([false, true]);
    expect(fromB64(writeCalls[1].data)).toBe(EDITED);
    expect(docQuery("save-copy-dialog")).toBeNull();
  });

  it("defaults to a copy name in home, never the user's own file of that name", async () => {
    mockRemote({ writable: "readOnly" });
    render({ ...REMOTE_RO_META, filePath: "/etc/skel/.bashrc" });
    await flush();

    await click(query("file-editor-save-copy"));
    expect((docQuery("save-copy-input") as HTMLInputElement).value).toBe(
      "/home/user/.bashrc (copy)"
    );
  });

  it("shows the explanation as visible text in the dialog", async () => {
    mockRemote({ writable: "readOnly" });
    render(REMOTE_RO_META);
    await flush();

    await click(query("file-editor-save-copy"));
    const text = docQuery("save-copy-explanation");
    expect(text?.textContent).toContain("including unsaved changes");
    expect(text?.closest(".ui-modal__body")).not.toBeNull();
  });

  it("a copy on this computer holds the edits, not the server's file", async () => {
    const { localWrites, downloadCalls } = mockRemote({ writable: "readOnly" });
    vi.mocked(save).mockResolvedValueOnce("/local/hosts.txt");
    render(REMOTE_RO_META);
    await flush();
    editContent(EDITED);
    await flush();

    // No separate Download of the original sits beside Save a copy.
    expect(query("file-editor-download")).toBeNull();
    await click(query("file-editor-save-copy"));
    await click(docQuery("save-copy-dest-local"));
    await click(docQuery("save-copy-submit"));
    await flush();

    expect(downloadCalls).toHaveLength(0);
    expect(localWrites).toHaveLength(1);
    expect(localWrites[0].path).toBe("/local/hosts.txt");
    expect(localWrites[0].content).toBe(EDITED);
    expect(docQuery("save-copy-dialog")).toBeNull();
  });

  it("offers Save a copy for an ordinary writable remote file", async () => {
    const { writeCalls } = mockRemote({ writable: "writable" });
    render(REMOTE_META);
    await flush();
    editContent(EDITED);
    await flush();

    await saveRemoteCopy("/home/user/hosts (copy)");
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0].overwrite).toBe(false);
    expect(fromB64(writeCalls[0].data)).toBe(EDITED);
  });

  it("offers Save a copy for a local file, writing the buffer where the user picks", async () => {
    const localWrites: Array<Commands["local_write_file"]["args"]> = [];
    installBackend({
      local_read_file_bytes: () => toB64(ORIGINAL),
      local_write_file: (args) => {
        localWrites.push(args);
      },
    });
    vi.mocked(save).mockResolvedValueOnce("/tmp/notes (copy).txt");
    render({ filePath: "/tmp/notes.txt", isRemote: false });
    await flush();
    editContent(EDITED);
    await flush();

    await click(query("file-editor-save-copy"));
    await flush();
    expect(localWrites).toEqual([
      expect.objectContaining({ path: "/tmp/notes (copy).txt", content: EDITED }),
    ]);
  });
});
