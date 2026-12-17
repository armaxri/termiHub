// @vitest-environment node
/**
 * A disabled choice looks disabled, label and control together (#8061).
 *
 * The shared Checkbox / radio dims its own box when disabled, but its visible
 * `<label htmlFor>` is a separate element the consumer renders. The backup
 * dialog's "Save without a passphrase" label kept full contrast, so it looked
 * clickable. One shared rule in ui.css dims any `label[data-disabled]` with the
 * `--text-disabled` token; this guard checks that rule exists and that every
 * production `<label htmlFor>` of a `<Checkbox id disabled>` carries the marker.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const UI_CSS = readFileSync(fileURLToPath(new URL("./ui.css", import.meta.url)), "utf8");

/** Production `.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** The opening tags `<Tag …>` in `text` (props included, up to the first `/>` or `>`). */
function openingTags(text: string, tag: string): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${tag}\\b`, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    // Props can hold `=>` arrows; end at the first `/>` or a `>` on its own line.
    const rest = text.slice(match.index);
    const end = rest.search(/\/>|\n\s*>/);
    found.push(rest.slice(0, end === -1 ? undefined : end));
  }
  return found;
}

/** The `id={…}` / `id="…"` expression of a tag, as written. */
function idExpr(tag: string): string | null {
  return /\bid=(\{[^}\n]*\}|"[^"]*")/.exec(tag)?.[1] ?? null;
}

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

describe("a disabled choice's label looks disabled (#8061)", () => {
  it("dims label[data-disabled] with the disabled text token in ui.css", () => {
    const rule = /(^|\})\s*label\[data-disabled\][^{]*\{([^}]*)\}/m.exec(UI_CSS)?.[2] ?? "";
    expect(rule).toMatch(/color:\s*var\(--text-disabled\)/);
    expect(rule).toMatch(/cursor:\s*not-allowed/);
  });

  it("dims the default radio's own label when the option is disabled", () => {
    expect(UI_CSS).toMatch(
      /\.ui-radio\[data-disabled\]\s+\.ui-radio__label\s*\{[^}]*color:\s*var\(--text-disabled\)/
    );
  });

  it("marks every <label htmlFor> of a disabled Checkbox with data-disabled", () => {
    const paired: string[] = [];
    const offenders: string[] = [];
    for (const { file, text } of SOURCES) {
      for (const box of openingTags(text, "Checkbox")) {
        const id = idExpr(box);
        if (!id || !/\bdisabled\b/.test(box)) continue;
        for (const label of openingTags(text, "label")) {
          if (!label.includes(`htmlFor=${id}`)) continue;
          paired.push(`${file} ${id}`);
          if (!/\bdata-disabled=/.test(label)) offenders.push(`${file}: <label htmlFor=${id}>`);
        }
      }
    }
    // Not vacuous: the backup export dialog alone pairs two.
    expect(paired.length).toBeGreaterThanOrEqual(2);
    if (offenders.length > 0) {
      throw new Error(
        "Give the label of a disabled Checkbox `data-disabled={<same condition> || undefined}` " +
          "so the shared ui.css rule dims it:\n" +
          offenders.join("\n")
      );
    }
  });
});
