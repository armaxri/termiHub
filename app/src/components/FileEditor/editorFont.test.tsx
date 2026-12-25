import { describe, it, expect, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  __emitSettingsViewForTest,
  DEFAULT_SETTINGS_VIEW,
  stopSettingsSubscription,
} from "@/store/settingsBridge";
import {
  __resetActiveWorkspaceForTest,
  setActiveWorkspaceLocal,
} from "@/services/workspaceSettings";
import { DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE } from "@/components/Terminal/terminalDefaults";
import type { AppSettings } from "@/types/connection";

import { editorFontOptions, useEditorFontOptions, type EditorFontOptions } from "./editorFont";

vi.mock("monaco-editor", () => ({ editor: { remeasureFonts: vi.fn() } }));

const BASE: AppSettings = DEFAULT_SETTINGS_VIEW;

let version = 1000;
function emitSettings(patch: Partial<AppSettings>): void {
  act(() => __emitSettingsViewForTest({ ...BASE, ...patch }, ++version));
}

describe("editorFontOptions (#8719)", () => {
  it("uses the terminal's defaults when nothing is set", () => {
    expect(editorFontOptions({}, false)).toEqual({
      fontFamily: DEFAULT_FONT_FAMILY,
      fontSize: DEFAULT_FONT_SIZE,
      lineHeight: 0,
    });
  });

  it("follows the chosen family with the terminal's fallback chain, and the size", () => {
    const opts = editorFontOptions({ fontFamily: "Iosevka", fontSize: 18 }, false);
    expect(opts.fontFamily).toBe(`Iosevka, ${DEFAULT_FONT_FAMILY}`);
    expect(opts.fontSize).toBe(18);
  });

  it("scales Monaco's natural line spacing by the line height setting", () => {
    // Monaco's own spacing is 1.35x off macOS and 1.5x on macOS.
    expect(editorFontOptions({ fontSize: 20, lineHeight: 1.5 }, false).lineHeight).toBe(41);
    expect(editorFontOptions({ fontSize: 20, lineHeight: 1.5 }, true).lineHeight).toBe(45);
    // The default keeps Monaco's spacing.
    expect(editorFontOptions({ fontSize: 20, lineHeight: 1 }, false).lineHeight).toBe(0);
  });

  it("clamps an out-of-range line height the way the terminal does", () => {
    expect(editorFontOptions({ fontSize: 10, lineHeight: 9 }, false).lineHeight).toBe(27);
    expect(editorFontOptions({ fontSize: 10, lineHeight: 0.5 }, false).lineHeight).toBe(0);
  });
});

describe("useEditorFontOptions (#8719)", () => {
  let container: HTMLDivElement;
  let root: Root;
  const seen: EditorFontOptions[] = [];

  const latest = (): EditorFontOptions | undefined => seen[seen.length - 1];

  function Probe() {
    seen.push(useEditorFontOptions());
    return null;
  }

  function mount() {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root.render(<Probe />));
  }

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    seen.length = 0;
    __resetActiveWorkspaceForTest();
    stopSettingsSubscription();
  });

  it("follows a live settings change", () => {
    emitSettings({ fontSize: 14 });
    mount();
    expect(latest()?.fontSize).toBe(14);
    emitSettings({ fontSize: 22, fontFamily: "Iosevka", lineHeight: 1.2 });
    expect(latest()).toMatchObject({
      fontSize: 22,
      fontFamily: `Iosevka, ${DEFAULT_FONT_FAMILY}`,
    });
    expect(latest()?.lineHeight).toBeGreaterThan(0);
  });

  it("takes the active workspace's font overrides", () => {
    emitSettings({ fontSize: 14 });
    mount();
    act(() => setActiveWorkspaceLocal({ id: "ws", name: "ws", settings: { fontSize: 20 } }));
    expect(latest()?.fontSize).toBe(20);
  });

  it("keeps the same object while the font does not change", () => {
    emitSettings({ fontSize: 16 });
    mount();
    const first = latest();
    emitSettings({ fontSize: 16, cursorBlink: false });
    expect(latest()).toBe(first);
  });
});
