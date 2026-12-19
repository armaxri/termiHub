/**
 * Meaning-tone checks for the rendered visual specs (#8238, #8239, #8240): a
 * failure glyph is red (`--color-error`), a warning glyph and a held-back
 * ("Blocked") mark amber (`--color-warning`), whatever colour the text around
 * them has. {@link meaningTone} runs INSIDE the page (`page.evaluate`), so it
 * stays self-contained: no imports, no references to module scope.
 */

/** Arguments for {@link meaningTone}. */
export interface MeaningToneArgs {
  /** CSS selector of the element whose colour is under test (a glyph's `svg`). */
  selector: string;
  /** CSS selector of the element whose text colour is reported alongside, if any. */
  textOf?: string;
}

/** What {@link meaningTone} measures, all as computed `rgb(...)` strings. */
export interface MeaningTone {
  /** The element's computed `color` (a lucide glyph strokes with currentColor). */
  color: string | null;
  /** The computed `color` of `textOf`, when given. */
  text: string | null;
  /** `--color-error`, `--color-warning` and `--text-primary` resolved in the same place. */
  error: string;
  warning: string;
  textPrimary: string;
}

/** Runs in the browser: the colour of `selector` and the tone tokens it should match. */
export function meaningTone({ selector, textOf }: MeaningToneArgs): MeaningTone {
  const el = document.querySelector(selector);
  const host = el?.parentElement ?? document.body;
  const resolve = (token: string): string => {
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    host.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  };
  const textEl = textOf ? document.querySelector(textOf) : null;
  return {
    color: el ? getComputedStyle(el).color : null,
    text: textEl ? getComputedStyle(textEl).color : null,
    error: resolve("--color-error"),
    warning: resolve("--color-warning"),
    textPrimary: resolve("--text-primary"),
  };
}
