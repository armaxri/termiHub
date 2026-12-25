// Monaco reads its worker environment on first import; set it up first.
import "@/utils/monacoEnvironment";
import * as monaco from "monaco-editor";
import { useEffect, useMemo } from "react";

import {
  DEFAULT_FONT_SIZE,
  DEFAULT_LINE_HEIGHT,
  terminalFontFamily,
  terminalLineHeight,
} from "@/components/Terminal/terminalDefaults";
import { useEffectiveSettings } from "@/services/workspaceSettings";
import type { AppSettings } from "@/types/connection";
import { frontendLog } from "@/utils/frontendLog";
import { isMac } from "@/utils/platform";
import { errorMessage } from "@/utils/errorMessage";

/** The Monaco options the Appearance font settings drive (#8719). */
export interface EditorFontOptions {
  fontFamily: string;
  fontSize: number;
  /** Pixels; `0` is Monaco's own spacing for the font size. */
  lineHeight: number;
}

/**
 * Monaco's own line spacing for a font size when `lineHeight` is `0`
 * (`GOLDEN_LINE_HEIGHT_RATIO` in monaco-editor's `fontInfo.js`).
 */
export function monacoNaturalLineRatio(mac: boolean = isMac()): number {
  return mac ? 1.5 : 1.35;
}

/**
 * The editor's font for a settings document, resolved the way the terminal
 * resolves its own (#8719): the same family list with the bundled fallback
 * chain, the same size and its default, and the same line height setting.
 *
 * The line height setting scales the editor's natural spacing: the default
 * (1.0) keeps Monaco's spacing, 1.5 makes lines half as tall again. A terminal
 * cell at 1.0 already includes the font's leading, so passing the setting to
 * Monaco as a plain multiplier of the font size would squeeze lines together.
 */
export function editorFontOptions(
  settings: Pick<AppSettings, "fontFamily" | "fontSize" | "lineHeight">,
  mac: boolean = isMac()
): EditorFontOptions {
  const fontSize = settings.fontSize ?? DEFAULT_FONT_SIZE;
  const spacing = terminalLineHeight(settings.lineHeight);
  return {
    fontFamily: terminalFontFamily(settings.fontFamily),
    fontSize,
    lineHeight:
      spacing === DEFAULT_LINE_HEIGHT
        ? 0
        : Math.round(fontSize * monacoNaturalLineRatio(mac) * spacing),
  };
}

/**
 * The file editor's and the compare view's font options, from the same
 * effective settings (global document plus the active workspace's overrides)
 * the terminal reads. Spread into the `options` prop of `@monaco-editor/react`,
 * which hands changed options to `editor.updateOptions`, so open editors follow
 * Appearance live. The object only changes when a value does.
 *
 * When the font changes, Monaco re-measures once the face has loaded at that
 * size, so the cursor and selection do not keep the widths of a fallback face
 * it measured before the chosen one arrived.
 */
export function useEditorFontOptions(): EditorFontOptions {
  const settings = useEffectiveSettings();
  const { fontFamily, fontSize, lineHeight } = editorFontOptions(settings);

  useEffect(() => {
    if (typeof document === "undefined" || !document.fonts) return;
    let cancelled = false;
    void document.fonts
      .load(`${fontSize}px ${fontFamily}`)
      .catch((err: unknown) =>
        frontendLog("file_editor", `editor font failed to load: ${errorMessage(err)}`)
      )
      .then(() => document.fonts.ready)
      .then(() => {
        if (!cancelled) monaco.editor.remeasureFonts();
      });
    return () => {
      cancelled = true;
    };
  }, [fontFamily, fontSize]);

  return useMemo(() => ({ fontFamily, fontSize, lineHeight }), [fontFamily, fontSize, lineHeight]);
}
