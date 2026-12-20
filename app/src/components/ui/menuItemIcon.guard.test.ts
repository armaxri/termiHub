// @vitest-environment node
/**
 * A menu row's glyph goes through the shared item's `icon` prop. With a
 * `description`, `MenuItem` stacks the label and its reason line in a text
 * column after the icon: a glyph passed as a child lands inside that column,
 * squashed against the label, while every other row has it in the icon column
 * (an agent that needs an update, #8273). This guard scans the app's
 * production components for rows with a description that draw a glyph as a
 * child, and keeps the agent header's menu free of child glyphs altogether.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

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

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** The source of every `<Tag …>…</Tag>` element in `text`. */
function blocks(text: string, tag: string): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${tag}\\b`, "g");
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const end = text.indexOf(`</${tag}>`, match.index);
    found.push(text.slice(match.index, end === -1 ? undefined : end));
  }
  return found;
}

/** Glyphs drawn anywhere in `source` (`<Icon size=…`). */
const GLYPH = /<[A-Z]\w*\s+size=/g;
/** Glyphs passed through the `icon` prop (`icon={<Icon size=…`). */
const ICON_PROP_GLYPH = /icon=\{\s*<[A-Z]\w*\s+size=/g;

/** How many glyphs in `source` are not passed through `icon`. */
const childGlyphs = (source: string) =>
  (source.match(GLYPH) ?? []).length - (source.match(ICON_PROP_GLYPH) ?? []).length;

describe("menu row glyphs go through the icon prop (#8273)", () => {
  it("finds rows with a description line", () => {
    const rows = SOURCES.flatMap(({ text }) =>
      ["MenuItem", "MenuCheckboxItem"].flatMap((tag) => blocks(text, tag))
    ).filter((row) => row.includes("description="));
    expect(rows.length).toBeGreaterThan(0);
  });

  it("no row with a description draws its glyph as a child", () => {
    const offenders = SOURCES.flatMap(({ file, text }) =>
      ["MenuItem", "MenuCheckboxItem"]
        .flatMap((tag) => blocks(text, tag))
        .filter((row) => row.includes("description=") && childGlyphs(row) > 0)
        .map((row) => `${file}: ${row.split("\n")[0]}`)
    );
    expect(offenders).toEqual([]);
  });

  it("the agent header's menu draws no glyph as a child", () => {
    const file = path.join("components", "Sidebar", "AgentNode", "AgentHeaderMenuItems.tsx");
    const source = SOURCES.find((s) => s.file === file)?.text ?? "";
    expect(source.match(GLYPH)?.length ?? 0).toBeGreaterThan(0);
    expect(childGlyphs(source)).toBe(0);
  });
});
