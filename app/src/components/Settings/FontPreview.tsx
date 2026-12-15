import type { CSSProperties, ReactNode } from "react";
import type { ThemeColors, ThemeDefinition } from "@/themes/types";
import { terminalFontFamily, terminalLineHeight } from "@/components/Terminal/terminalDefaults";
import "./FontPreview.css";

export interface FontPreviewProps {
  /** The font family setting; empty previews the default chain. */
  fontFamily: string | undefined;
  /** Font size in pixels. */
  fontSize: number;
  /** Line height as a multiple of the font size. */
  lineHeight: number;
  /** The resolved current theme, for the terminal background and ANSI colours. */
  theme: ThemeDefinition;
  /**
   * Name of the active workspace, whose theme and font overrides the preview
   * already includes; the caption says so. Omit when no workspace is active.
   */
  workspaceName?: string;
}

/**
 * One run of sample text, optionally in an ANSI colour of the theme, or
 * `"wide"` for two-column characters.
 */
type Run = [text: string, style?: keyof ThemeColors | "wide"];

/**
 * Sample terminal output: a prompt with a Nerd Font branch glyph, a box-drawn
 * table whose second row holds wide (two-column) characters, and an icon line.
 * The table only lines up when the font is monospace and covers wide glyphs.
 */
const SAMPLE: Run[][] = [
  [
    ["user@host", "ansiGreen"],
    [" "],
    ["~/projects", "ansiBlue"],
    [" "],
    [" main", "ansiMagenta"],
    [" $ ls -l"],
  ],
  [["┌──────────┬───────┐"]],
  [["│ name     │ size  │"]],
  [["├──────────┼───────┤"]],
  [["│ "], ["日本", "wide"], [".txt │ 2 KB  │"]],
  [["│ notes.md │ 14 KB │"]],
  [["└──────────┴───────┘"]],
  [[" ", "ansiYellow"], ["src  "], [" done", "ansiGreen"], ["  "], [" 1 error", "ansiRed"]],
];

/**
 * A few lines of sample terminal output drawn with the font, size and line
 * height the terminal will use, in the current theme (#6525), so the effect of
 * the Appearance font settings shows without leaving Settings.
 *
 * Colours come from the theme definition (data, like the theme swatches); the
 * frame around the sample uses design tokens.
 */
export function FontPreview({
  fontFamily,
  fontSize,
  lineHeight,
  theme,
  workspaceName,
}: FontPreviewProps) {
  const { colors } = theme;
  const style: CSSProperties = {
    fontFamily: terminalFontFamily(fontFamily),
    fontSize: `${fontSize}px`,
    // What xterm draws with: a value below 1 is clamped there (#7137).
    lineHeight: terminalLineHeight(lineHeight),
    backgroundColor: colors.terminalBg,
    color: colors.terminalFg,
  };
  return (
    <figure className="font-preview" data-testid="appearance-font-preview">
      <pre className="font-preview__sample" style={style} aria-hidden="true">
        {SAMPLE.map((line, i) => (
          <span key={i} className="font-preview__line">
            {line.map(([text, kind], j) => renderRun(text, kind, colors, j))}
            {"\n"}
          </span>
        ))}
      </pre>
      <figcaption className="font-preview__caption" data-testid="appearance-font-preview-caption">
        {workspaceName
          ? `Preview of terminal text in workspace ${workspaceName}, including its overrides`
          : "Preview of terminal text with these settings. A workspace can override them."}
      </figcaption>
    </figure>
  );
}

/**
 * A sample run. A wide character gets two cells, as the terminal draws it, so
 * the table lines up whatever the fallback CJK face's advance is.
 */
function renderRun(text: string, kind: Run[1], colors: ThemeColors, key: number): ReactNode {
  if (kind === "wide") {
    return (
      <span key={key}>
        {Array.from(text).map((ch, i) => (
          <span key={i} className="font-preview__wide">
            {ch}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span key={key} style={kind ? { color: colors[kind] } : undefined}>
      {text}
    </span>
  );
}
