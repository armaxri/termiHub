import type { CSSProperties, ReactNode } from "react";
import type { ThemeColors, ThemeDefinition } from "@/themes/types";
import { terminalFontFamily } from "@/components/Terminal/terminalDefaults";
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
}

/** One run of sample text, optionally in an ANSI colour of the theme. */
type Run = [text: string, color?: keyof ThemeColors];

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
  [["│ 日本.txt │ 2 KB  │"]],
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
export function FontPreview({ fontFamily, fontSize, lineHeight, theme }: FontPreviewProps) {
  const { colors } = theme;
  const style: CSSProperties = {
    fontFamily: terminalFontFamily(fontFamily),
    fontSize: `${fontSize}px`,
    lineHeight,
    backgroundColor: colors.terminalBg,
    color: colors.terminalFg,
  };
  return (
    <figure className="font-preview" data-testid="appearance-font-preview">
      <pre className="font-preview__sample" style={style} aria-hidden="true">
        {SAMPLE.map((line, i) => (
          <span key={i} className="font-preview__line">
            {line.map(([text, color], j) => renderRun(text, color ? colors[color] : undefined, j))}
            {"\n"}
          </span>
        ))}
      </pre>
      <figcaption className="font-preview__caption">
        Preview of terminal text with these settings
      </figcaption>
    </figure>
  );
}

/** A sample run, coloured when the theme gives it a colour. */
function renderRun(text: string, color: string | undefined, key: number): ReactNode {
  return color ? (
    <span key={key} style={{ color }}>
      {text}
    </span>
  ) : (
    <span key={key}>{text}</span>
  );
}
