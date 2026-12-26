/**
 * Source scanning for the "off with a reason" guard (#9023): finds JSX opening
 * tags without a full parser, by tracking braces, so an arrow (`=>`) or a
 * comparison inside an attribute does not end the tag early.
 */

/** Source without comments, so a doc comment naming a pattern does not count. */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** One JSX opening tag: where it starts, its attribute text and where it ends. */
export interface OpeningTag {
  start: number;
  end: number;
  attrs: string;
  line: number;
}

/** The end (index after `>`) of the opening tag that starts at `start`. */
function tagEnd(code: string, start: number): number {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    const ch = code[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    else if (ch === ">" && depth === 0) return i + 1;
  }
  return code.length;
}

/** Every opening tag of a component named by `names`, in order. */
export function openingTags(
  code: string,
  names: readonly string[]
): (OpeningTag & { name: string })[] {
  const out: (OpeningTag & { name: string })[] = [];
  const re = new RegExp(`<(${names.join("|")})(?=[\\s/>])`, "g");
  for (const match of code.matchAll(re)) {
    const start = match.index;
    const end = tagEnd(code, start);
    out.push({
      name: match[1],
      start,
      end,
      attrs: code.slice(start + match[0].length, end - 1),
      line: code.slice(0, start).split("\n").length,
    });
  }
  return out;
}

/** Whether an attribute list sets the attribute `name` (bare or with a value). */
export function hasAttr(attrs: string, name: string): boolean {
  return new RegExp(`(^|\\s)${name}(\\s*=|\\s|/?$)`).test(attrs);
}

/**
 * `<Tooltip>`s whose child is a `<span>` wrapping a natively `disabled`
 * `<Button>`: the old way to say why a button is off, which keyboard focus
 * never reaches (the span cannot take focus).
 */
export function spanAnchoredDisabledButtons(code: string): number[] {
  const lines: number[] = [];
  for (const tip of openingTags(code, ["Tooltip"])) {
    const after = code.slice(tip.end).replace(/^\s*(\{\/\*[\s\S]*?\*\/\}\s*)*/, "");
    if (!after.startsWith("<span")) continue;
    const close = code.indexOf("</Tooltip>", tip.end);
    const body = code.slice(tip.end, close === -1 ? undefined : close);
    if (openingTags(body, ["Button"]).some((b) => hasAttr(b.attrs, "disabled"))) {
      lines.push(tip.line);
    }
  }
  return lines;
}

/** The shared menu rows that a keyboard can be kept from. */
export const MENU_ROWS = ["MenuItem", "MenuSubTrigger", "MenuCheckboxItem", "MenuRadioItem"];

/** Menu rows that are Radix-`disabled` (no `disabledReason`), by line. */
export function radixDisabledRows(code: string): { line: number; hint: boolean }[] {
  return openingTags(code, MENU_ROWS)
    .filter((row) => hasAttr(row.attrs, "disabled") && !hasAttr(row.attrs, "disabledReason"))
    .map((row) => ({ line: row.line, hint: hasAttr(row.attrs, "hint") }));
}
