// @vitest-environment node
/**
 * One on/off menu row (#8044). Every on/off entry of every menu is the shared
 * `MenuCheckboxItem` of ui/Menu, which draws its own check box. The terminal
 * "…" menu drew a bare tick and the file browser menu a check box: same
 * concept, two looks, two implementations. This guard scans the app's
 * production components so no menu draws its own on/off mark again.
 *
 * The check box stands in the icon column (#8367): an on/off row with an
 * icon as well drew two leading glyphs, so its label started a column to the
 * right of every other row's. No on/off row passes an icon, as a prop or a
 * child, and no row takes an empty check column to make up for one.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The one file allowed to draw the check box and own the menu-row roles. */
const MENU_PRIMITIVE = path.join("components", "ui", "Menu.tsx");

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

/** Files that render rows of the shared menu (they import its row parts). */
const MENU_FILES = SOURCES.filter(
  ({ file, text }) =>
    file !== MENU_PRIMITIVE && /\bMenu(Item|CheckboxItem|RadioItem|SubTrigger)\b/.test(text)
);

/** The bodies of every `<Tag …>…</Tag>` element in `text`. */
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

/** A hand-drawn on/off mark inside a row: a tick, a box or an aria state. */
const OWN_MARK =
  /MenuItemIndicator|MenuTick|<Check\b|<Square|SquareCheck|CheckSquare|✓|ui-menu__(indicator|check)|aria-checked|\{tick\}/;

describe("one on/off menu row (#8044)", () => {
  it("finds the app's menus", () => {
    // Sanity: the scan sees the menus this issue is about.
    const files = MENU_FILES.map((f) => f.file);
    expect(files).toContain(path.join("components", "Terminal", "TerminalToolbarMore.tsx"));
    expect(files).toContain(path.join("components", "Sidebar", "FileBrowserActionMenu.tsx"));
  });

  it("no on/off row draws its own tick or box; the shared row draws it", () => {
    const offenders = MENU_FILES.flatMap(({ file, text }) =>
      blocks(text, "MenuCheckboxItem")
        .filter((body) => OWN_MARK.test(body))
        .map((body) => `${file}: ${body.slice(0, 80).replace(/\s+/g, " ")}…`)
    );
    expect(offenders).toEqual([]);
  });

  it("a tick (MenuItemIndicator) marks only a single-choice radio row", () => {
    const offenders = MENU_FILES.filter(
      ({ text }) => /<MenuItemIndicator\b/.test(text) && !/<MenuRadioItem\b|MenuTick/.test(text)
    ).map((f) => f.file);
    expect(offenders).toEqual([]);
  });

  it("no command row draws a check, and no menu a check box of its own", () => {
    const offenders: string[] = [];
    for (const { file, text } of MENU_FILES) {
      // A check drawn inside a command row (a `MenuItem`) is an on/off mark.
      for (const body of blocks(text, "MenuItem")) {
        if (/<Check\b/.test(body)) offenders.push(`${file}: <Check> in a MenuItem`);
      }
      if (/\b(SquareCheck|CheckSquare)\b|✓/.test(text)) offenders.push(`${file}: check box`);
      if (/ui-menu__(indicator|check)\b/.test(text)) offenders.push(`${file}: tick column`);
      if (/role=["']menuitemcheckbox["']/.test(text)) offenders.push(`${file}: own checkbox role`);
    }
    expect(offenders).toEqual([]);
  });

  it("no on/off row draws an icon besides its check box (#8367)", () => {
    const offenders = MENU_FILES.flatMap(({ file, text }) =>
      blocks(text, "MenuCheckboxItem")
        .filter((body) => /\sicon=|<[A-Z]\w*\s+size=/.test(body))
        .map((body) => `${file}: ${body.slice(0, 80).replace(/\s+/g, " ")}…`)
    );
    expect(offenders).toEqual([]);
  });

  it("no row takes an empty check column, so labels share the icon column (#8367)", () => {
    const offenders = SOURCES.filter(({ text }) => /\bMenuCheckSlot\b/.test(text)).map(
      (f) => f.file
    );
    expect(offenders).toEqual([]);
  });
});
