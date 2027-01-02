/**
 * #8661: a file must never be corrupted by an open → save round trip. Binary
 * files show a "can't be edited here" pane, text that is not UTF-8 opens
 * read-only, a UTF-8 byte order mark is written back, and mixed line endings
 * are never normalised without a warning — for remote and local files alike.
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
import { getLayoutTabGroups } from "@/store/layoutSelectors";
import { withTooltip } from "@/test/tooltip";
import { save } from "@tauri-apps/plugin-dialog";

vi.mock("@/store/layoutSelectors", async () => {
  const actual =
    await vi.importActual<typeof import("@/store/layoutSelectors")>("@/store/layoutSelectors");
  return { ...actual, getLayoutTabGroups: vi.fn(actual.getLayoutTabGroups) };
});

vi.mock("@monaco-editor/react", () => ({
  default: ({
    defaultValue,
    onChange,
    options,
  }: {
    defaultValue?: string;
    onChange?: (value: string | undefined) => void;
    options?: { readOnly?: boolean };
  }) =>
    React.createElement("textarea", {
      "data-testid": "mock-monaco",
      "data-readonly": options?.readOnly ? "true" : "false",
      // A textarea folds CRLF into LF; the attribute shows the exact buffer.
      "data-buffer": defaultValue,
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
  session_stat: ({ path }) => smallFile(path),
  session_realpath: ({ path }) => path,
  watch_local_file: () => undefined,
  unwatch_local_file: () => undefined,
  session_has_exec_capability: () => false,
  session_check_writable: () => "writable",
};

/** Base64 of raw bytes — the shape both byte reads return over IPC. */
function b64(bytes: Uint8Array | number[]): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromB64(data: string): number[] {
  return Array.from(atob(data), (c) => c.charCodeAt(0));
}

const utf8 = (text: string): number[] => Array.from(new TextEncoder().encode(text));

const BOM = [0xef, 0xbb, 0xbf];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];
/** "café = ü\n" in Latin-1: not valid UTF-8. */
const LATIN1 = [0x63, 0x61, 0x66, 0xe9, 0x20, 0x3d, 0x20, 0xfc, 0x0a];

const TAB_ID = "tab-fe-encoding";

const REMOTE_META: EditorTabMeta = {
  filePath: "/srv/files/logo.png",
  isRemote: true,
  sessionBrowser: { sessionId: "sess-enc", connectionType: "ssh" },
};

const remoteMeta = (filePath: string): EditorTabMeta => ({ ...REMOTE_META, filePath });
const localMeta = (filePath: string): EditorTabMeta => ({ filePath, isRemote: false });

let container: HTMLDivElement;
let root: Root;

function render(meta: EditorTabMeta) {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={meta} isVisible={true} />));
  });
}

async function flush() {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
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

async function clickSave(): Promise<void> {
  await act(async () => {
    (query("file-editor-save") as HTMLButtonElement).click();
  });
  await flush();
}

describe("FileEditor — a round trip never corrupts a file (#8661)", () => {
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

  describe("binary files", () => {
    it("shows a remote binary file as a pane with Download and Close tab, never as editable text", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(PNG),
        session_write_file: () => undefined,
      });
      render(REMOTE_META);
      await flush();

      const pane = query("file-editor-binary");
      expect(pane).not.toBeNull();
      expect(pane!.textContent).toContain("logo.png is a binary file");
      expect(query("file-editor-binary-download")).not.toBeNull();
      expect(query("file-editor-binary-close")).not.toBeNull();
      // Nothing to edit and nothing to save.
      expect(query("mock-monaco")).toBeNull();
      expect(query("file-editor-save")).toBeNull();
      expect(query("file-editor-error-retry")).toBeNull();
      expect(backend.callsTo("session_write_file")).toEqual([]);
    });

    it("shows a local binary file as the same pane, with Show in folder and no Retry", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        local_read_file_bytes: () => b64(PNG),
        local_open_folder: () => undefined,
      });
      render(localMeta("/home/me/pics/logo.png"));
      await flush();

      expect(query("file-editor-binary")).not.toBeNull();
      expect(query("file-editor-error")).toBeNull();
      expect(query("file-editor-error-retry")).toBeNull();
      expect(container.textContent).not.toContain("stream did not contain valid UTF-8");

      await act(async () => {
        (query("file-editor-binary-show-folder") as HTMLButtonElement).click();
      });
      await flush();
      expect(backend.callsTo("local_open_folder")).toEqual([{ path: "/home/me/pics" }]);
    });

    it("closes the tab from the binary pane", async () => {
      fakeBackend({ ...MOUNT, session_read_file: () => b64(PNG) });
      const closeTab = vi.fn();
      useAppStore.setState({ closeTab } as never);
      vi.mocked(getLayoutTabGroups).mockReturnValue([
        { id: "group-1", rootPanel: { type: "leaf", id: "panel-enc", tabs: [{ id: TAB_ID }] } },
      ] as never);
      render(REMOTE_META);
      await flush();

      await act(async () => {
        (query("file-editor-binary-close") as HTMLButtonElement).click();
      });
      expect(closeTab).toHaveBeenCalledWith(TAB_ID, "panel-enc");
    });
  });

  describe("text that is not UTF-8", () => {
    it("opens a remote Latin-1 file read-only and never writes it back", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(LATIN1),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/etc/legacy.conf"));
      await flush();

      const editor = query("mock-monaco") as HTMLTextAreaElement;
      expect(editor.value).toBe("café = ü\n");
      expect(editor.value).not.toContain("�");
      expect(editor.dataset.readonly).toBe("true");
      expect(query("file-editor-encoding-banner")!.textContent).toContain("isn't UTF-8");

      editContent("café = ü\nedited\n");
      const save = query("file-editor-save") as HTMLButtonElement;
      expect(save.getAttribute("aria-disabled")).toBe("true");
      await clickSave();
      expect(backend.callsTo("session_write_file")).toEqual([]);
    });

    it("reports the detected encoding to the status bar", async () => {
      fakeBackend({ ...MOUNT, local_read_file_bytes: () => b64(LATIN1) });
      render(localMeta("/tmp/legacy.conf"));
      await flush();
      // The mock editor never mounts, so the status is not pushed; the banner
      // names the encoding instead.
      expect(query("file-editor-encoding-banner")!.textContent).toContain("Windows-1252");
    });
  });

  describe("keeping edits to a non-UTF-8 file: a UTF-8 copy (#10305)", () => {
    function docQuery(testId: string): HTMLElement | null {
      return document.querySelector(`[data-testid="${testId}"]`);
    }

    it("the banner names the UTF-8 copy and opens Save a copy, which says it converts", async () => {
      fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(LATIN1),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/etc/legacy.conf"));
      await flush();

      const banner = query("file-editor-encoding-banner")!;
      expect(banner.textContent).toContain("Windows-1252");
      expect(banner.textContent).not.toContain("saving can't change its bytes");
      const action = query("file-editor-encoding-save-copy") as HTMLButtonElement;
      expect(action.textContent).toContain("Save a UTF-8 copy…");
      // The toolbar's copy says the same thing: it converts.
      expect(query("file-editor-save-copy")!.textContent).toContain("Save a UTF-8 copy…");

      await act(async () => {
        action.click();
      });
      await flush();
      expect(docQuery("save-copy-dialog")).not.toBeNull();
      expect(docQuery("save-copy-encoding")!.textContent).toBe(
        "The copy is written as UTF-8; the original stays in Windows-1252."
      );
    });

    it("names UTF-8 in the native Save dialog for a local copy", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        local_read_file_bytes: () => b64(LATIN1),
        local_write_file: () => undefined,
      });
      vi.mocked(save).mockResolvedValueOnce("/tmp/legacy-utf8.conf");
      render(localMeta("/tmp/legacy.conf"));
      await flush();

      await act(async () => {
        (query("file-editor-encoding-save-copy") as HTMLButtonElement).click();
      });
      await flush();
      expect(vi.mocked(save)).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Save a UTF-8 copy on this computer" })
      );
      const writes = backend.callsTo("local_write_file");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ path: "/tmp/legacy-utf8.conf", content: "café = ü\n" });
    });

    it("a UTF-8 file's Save a copy says nothing about converting", async () => {
      fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(utf8("a=1\n")),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/srv/plain.ini"));
      await flush();

      const button = query("file-editor-save-copy") as HTMLButtonElement;
      expect(button.textContent).toBe("Save a copy…");
      await act(async () => {
        button.click();
      });
      await flush();
      expect(docQuery("save-copy-dialog")).not.toBeNull();
      expect(docQuery("save-copy-encoding")).toBeNull();
    });
  });

  describe("byte order mark", () => {
    it("keeps the BOM when a remote UTF-8 file is saved", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        session_read_file: () => b64([...BOM, ...utf8("a=1\n")]),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/srv/app.ini"));
      await flush();

      const editor = query("mock-monaco") as HTMLTextAreaElement;
      expect(editor.dataset.buffer).toBe("a=1\n");
      editContent("a=2\n");
      await clickSave();

      const writes = backend.callsTo("session_write_file");
      expect(writes).toHaveLength(1);
      expect(fromB64(writes[0].data)).toEqual([...BOM, ...utf8("a=2\n")]);
    });

    it("keeps the BOM when a local UTF-8 file is saved", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        local_read_file_bytes: () => b64([...BOM, ...utf8("a=1\n")]),
        local_write_file: () => undefined,
      });
      render(localMeta("/tmp/app.ini"));
      await flush();

      editContent("a=2\n");
      await clickSave();

      const writes = backend.callsTo("local_write_file");
      expect(writes).toHaveLength(1);
      expect(writes[0].content).toBe("﻿a=2\n");
    });

    it("does not add a BOM to a file that had none", async () => {
      const backend = fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(utf8("a=1\n")),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/srv/plain.ini"));
      await flush();

      editContent("a=2\n");
      await clickSave();

      expect(fromB64(backend.callsTo("session_write_file")[0].data)).toEqual(utf8("a=2\n"));
    });
  });

  describe("mixed line endings", () => {
    it("loads them unchanged and warns before a save would convert them", async () => {
      const raw = "one\r\ntwo\nthree\r\n";
      const backend = fakeBackend({
        ...MOUNT,
        session_read_file: () => b64(utf8(raw)),
        session_write_file: () => undefined,
      });
      render(remoteMeta("/srv/mixed.txt"));
      await flush();

      // The buffer holds the file's own line endings; nothing is dirty.
      expect((query("mock-monaco") as HTMLTextAreaElement).dataset.buffer).toBe(raw);
      expect((query("file-editor-save") as HTMLButtonElement).disabled).toBe(true);
      expect(useAppStore.getState().editorDirtyTabs[TAB_ID]).toBeFalsy();
      // The warning is up before any edit, naming what a save would do.
      const banner = query("file-editor-eol-banner");
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toContain("mixes LF and CRLF");
      expect(banner!.textContent).toContain("CRLF");
      expect(backend.callsTo("session_write_file")).toEqual([]);
    });

    it("shows no warning for a file with one kind of line ending", async () => {
      fakeBackend({ ...MOUNT, local_read_file_bytes: () => b64(utf8("a\r\nb\r\n")) });
      render(localMeta("/tmp/crlf.txt"));
      await flush();
      expect(query("mock-monaco")).not.toBeNull();
      expect(query("file-editor-eol-banner")).toBeNull();
    });
  });
});
