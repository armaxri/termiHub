/**
 * Read-only files in the editor (#8664): a local read-only file is marked
 * before Save fails, and the toolbar button and the banner name the same way
 * to save.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { FileEditor } from "./FileEditor";
import type { EditorTabMeta } from "@/types/terminal";
import { fakeBackend, type CommandHandlers, type FakeBackend } from "@/test/fakeBackend";
import type { FileEntry } from "@/types/generated/FileEntry";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { offReasonOf } from "@/test/offReason";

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

const TAB_ID = "tab-ro-1";
const LOCAL_META: EditorTabMeta = { filePath: "/etc/hosts", isRemote: false };
const REMOTE_META: EditorTabMeta = {
  filePath: "/etc/hosts",
  isRemote: true,
  sessionBrowser: { sessionId: "sftp-sess-1", connectionType: "ssh" },
};

/** A small file whose stat says `writable`. */
function entry(path: string, writable: boolean | null): FileEntry {
  return {
    name: "hosts",
    path,
    isDirectory: false,
    size: 16,
    modified: "",
    permissions: null,
    writable,
  };
}

let container: HTMLDivElement;
let root: Root;

function install(handlers: CommandHandlers): FakeBackend {
  return fakeBackend({
    session_realpath: ({ path }) => path,
    watch_local_file: () => undefined,
    unwatch_local_file: () => undefined,
    local_read_file_bytes: () => btoa("127.0.0.1 localhost\n"),
    session_read_file: () => btoa("127.0.0.1 localhost\n"),
    session_stat: ({ path }) => entry(path, null),
    session_has_exec_capability: () => false,
    session_check_writable: () => "unknown",
    ...handlers,
  });
}

async function renderEditor(meta: EditorTabMeta): Promise<void> {
  act(() => {
    root.render(withTooltip(<FileEditor tabId={TAB_ID} meta={meta} isVisible={true} />));
  });
  for (let i = 0; i < 3; i++) {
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
  vi.restoreAllMocks();
});

describe("FileEditor — local read-only file (#8664)", () => {
  it("shows the badge and a banner that points to Save a copy, with Save off", async () => {
    install({ local_stat: ({ path }) => entry(path, false) });
    await renderEditor(LOCAL_META);

    expect(query("file-editor-readonly-badge")).not.toBeNull();
    const banner = query("file-editor-readonly-banner");
    // The shared pane notice (#8665): what is true, then how to keep the changes.
    expect(banner?.querySelector(".ui-pane-notice__heading")?.textContent).toBe(
      "This file is read-only for you."
    );
    expect(banner?.querySelector(".ui-pane-notice__subheading")?.textContent).toBe(
      "Use Save a copy… to keep your changes."
    );
    expect(query("file-editor-save-copy")).not.toBeNull();

    editContent("127.0.0.1 localhost\n10.0.0.1 edited\n");
    const save = query("file-editor-save") as HTMLButtonElement;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.hasAttribute("title")).toBe(false);
    expect(offReasonOf(save)).toContain("Save a copy…");
    expect(tooltipOf(save)).toContain("Save a copy…");
  });

  it("shows no badge for a writable local file", async () => {
    install({ local_stat: ({ path }) => entry(path, true) });
    await renderEditor(LOCAL_META);

    expect(query("file-editor-readonly-badge")).toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
  });
});

describe("FileEditor — Save with sudo… (#8664)", () => {
  function installSudo(): void {
    install({
      local_stat: ({ path }) => entry(path, null),
      session_has_exec_capability: () => true,
      session_check_writable: () => "readOnly",
    });
  }

  it("names the action Save with sudo…, enabled once there are edits", async () => {
    installSudo();
    await renderEditor(REMOTE_META);

    const button = query("file-editor-save-with-sudo") as HTMLButtonElement;
    expect(button.textContent).toBe("Save with sudo…");
    expect(button.hasAttribute("title")).toBe(false);
    // Nothing to save yet: plainly off, no reason to give (#9873).
    expect(button.disabled).toBe(true);
    expect(offReasonOf(button)).toBeNull();

    editContent("127.0.0.1 localhost\n10.0.0.1 edited\n");
    const on = query("file-editor-save-with-sudo") as HTMLButtonElement;
    expect(on.disabled).toBe(false);
    // Its hint is the shared tooltip (#9873).
    expect(tooltipOf(on)).toMatch(/^Saves with root privileges on /);
  });

  it("has a banner that offers the same Save with sudo… route", async () => {
    installSudo();
    await renderEditor(REMOTE_META);

    const text = query("file-editor-readonly-banner")?.textContent ?? "";
    expect(text).toContain("Use Save with sudo… or Save a copy…");
    expect(text).not.toMatch(/will fail/);
  });
});

describe("FileEditor — read-only for its encoding and its permissions", () => {
  it("shows only the encoding notice: no sudo route for bytes it must not rewrite", async () => {
    // "café = ü\n" in Latin-1: not UTF-8, so the editor opens it read-only (#8661).
    const latin1 = String.fromCharCode(0x63, 0x61, 0x66, 0xe9, 0x20, 0x3d, 0x20, 0xfc, 0x0a);
    install({
      session_read_file: () => btoa(latin1),
      session_has_exec_capability: () => true,
      session_check_writable: () => "readOnly",
    });
    await renderEditor(REMOTE_META);

    expect(query("file-editor-encoding-banner")).not.toBeNull();
    expect(query("file-editor-readonly-banner")).toBeNull();
    expect(query("file-editor-save-with-sudo")).toBeNull();
    const save = query("file-editor-save") as HTMLButtonElement;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(save.hasAttribute("title")).toBe(false);
    expect(offReasonOf(save)).toContain("isn't UTF-8");
  });
});

describe("FileEditor — notices on the shared pane notice (#8665)", () => {
  it("shows one advisory at a time: read-only first, line endings once it is dismissed", async () => {
    install({
      local_stat: ({ path }) => entry(path, false),
      local_read_file_bytes: () => btoa("one\r\ntwo\n"),
    });
    await renderEditor(LOCAL_META);

    const readOnly = query("file-editor-readonly-banner")!;
    expect(readOnly.classList.contains("ui-pane-notice")).toBe(true);
    expect(readOnly.classList.contains("ui-pane-notice--stacked")).toBe(true);
    expect(query("file-editor-eol-banner")).toBeNull();

    act(() => (query("file-editor-readonly-banner-dismiss") as HTMLButtonElement).click());
    expect(query("file-editor-readonly-banner")).toBeNull();
    expect(query("file-editor-eol-banner")?.classList.contains("ui-pane-notice")).toBe(true);
  });
});
