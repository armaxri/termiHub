import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import React from "react";
import { createRoot, Root } from "react-dom/client";
import { withTooltip } from "@/test/tooltip";
import { invoke } from "@tauri-apps/api/core";

import { useAppStore } from "@/store/appStore";
import {
  __emitSettingsViewForTest,
  DEFAULT_SETTINGS_VIEW,
  stopSettingsSubscription,
} from "@/store/settingsBridge";
import { DEFAULT_FONT_FAMILY } from "@/components/Terminal/terminalDefaults";
import type { AppSettings } from "@/types/connection";
import type { EditorTabMeta } from "@/types/terminal";
import { utf8Base64 } from "@/test/fileBytes";

import { FileEditor } from "./FileEditor";
import { CompareDialog } from "./CompareDialog";

// The file editor and the compare view take the Appearance font (#8719): the
// family, size and line height reach Monaco's options, and a change in
// Settings reaches an open editor without reopening it.

/** The options each Monaco mock was last rendered with. */
const lastOptions: { editor?: Record<string, unknown>; diff?: Record<string, unknown> } = {};

vi.mock("@/services/events", async () => ({
  // The real base64 helpers: the editor's byte reads decode with them.
  base64ToBytes: (await vi.importActual<typeof import("@/services/events")>("@/services/events"))
    .base64ToBytes,
  onLocalFileChanged: vi.fn(() => Promise.resolve(() => {})),
}));

vi.mock("@monaco-editor/react", () => ({
  default: ({
    defaultValue,
    options,
  }: {
    defaultValue?: string;
    options?: Record<string, unknown>;
  }) => {
    lastOptions.editor = options;
    return React.createElement("textarea", { "data-testid": "mock-monaco", defaultValue });
  },
  DiffEditor: ({ options }: { options?: Record<string, unknown> }) => {
    lastOptions.diff = options;
    return React.createElement("div", { "data-testid": "mock-diff" });
  },
  loader: { config: vi.fn() },
}));

vi.mock("monaco-editor", () => ({
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49 },
  editor: {
    setTheme: vi.fn(),
    setModelLanguage: vi.fn(),
    remeasureFonts: vi.fn(),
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

const BASE: AppSettings = DEFAULT_SETTINGS_VIEW;
const LOCAL_META: EditorTabMeta = { filePath: "/home/user/notes.txt", isRemote: false };

let container: HTMLDivElement;
let root: Root;
let version = 2000;

function emitSettings(patch: Partial<AppSettings>): void {
  act(() => __emitSettingsViewForTest({ ...BASE, ...patch }, ++version));
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("FileEditor and CompareDialog follow the Appearance font (#8719)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({ ...useAppStore.getInitialState() });
    vi.mocked(invoke).mockImplementation((cmd) => {
      if (cmd === "local_read_file_bytes") return Promise.resolve(utf8Base64("hello\n"));
      return Promise.resolve(undefined);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete lastOptions.editor;
    delete lastOptions.diff;
    stopSettingsSubscription();
    vi.clearAllMocks();
  });

  it("gives the editor the family, size and line height", async () => {
    emitSettings({ fontFamily: "Iosevka", fontSize: 18, lineHeight: 1.5 });
    act(() =>
      root.render(withTooltip(<FileEditor tabId="tab-font" meta={LOCAL_META} isVisible={true} />))
    );
    await flush();
    expect(lastOptions.editor).toMatchObject({
      fontFamily: `Iosevka, ${DEFAULT_FONT_FAMILY}`,
      fontSize: 18,
    });
    expect(lastOptions.editor?.lineHeight).toBeGreaterThan(18);
  });

  it("updates an open editor when Appearance changes", async () => {
    emitSettings({ fontSize: 14 });
    act(() =>
      root.render(withTooltip(<FileEditor tabId="tab-font" meta={LOCAL_META} isVisible={true} />))
    );
    await flush();
    expect(lastOptions.editor?.fontSize).toBe(14);

    emitSettings({ fontSize: 24, fontFamily: "Iosevka" });
    expect(lastOptions.editor).toMatchObject({
      fontSize: 24,
      fontFamily: `Iosevka, ${DEFAULT_FONT_FAMILY}`,
    });
  });

  it("gives the compare view the same font", () => {
    emitSettings({ fontFamily: "Iosevka", fontSize: 20, lineHeight: 1.2 });
    act(() =>
      root.render(
        withTooltip(
          <CompareDialog
            open
            fileName="notes.txt"
            location={{ on: "on disk", from: "disk" }}
            theirs="a"
            yours="b"
            theme="vs-dark"
            onReload={vi.fn()}
            onKeep={vi.fn()}
            onClose={vi.fn()}
          />
        )
      )
    );
    expect(lastOptions.diff).toMatchObject({
      fontFamily: `Iosevka, ${DEFAULT_FONT_FAMILY}`,
      fontSize: 20,
      readOnly: true,
    });
    expect(lastOptions.diff?.lineHeight).toBeGreaterThan(20);
  });
});
