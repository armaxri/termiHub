import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * Row density (#7916): a row's height and its top and bottom padding come from
 * one set of density tokens in `variables.css` (`--row-height-*`,
 * `--row-padding-*`), applied by `components/ui/row.css` through
 * `rowClassName({ density })`. Tree rows were 22px in ConnectionList.css,
 * the old list rows took `--control-height-md` with their own padding and
 * Services rows moved that padding again, so the same kind of row had a
 * different height in each list. This fails when a list sets a row height or
 * vertical padding of its own again.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROW_CSS = "components/ui/row.css";

/** Map each selector in `css` to the declarations of the rule it heads. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(",")) out.push([sel.trim().replace(/\s+/g, " "), m[2]]);
  }
  return out;
}

/** The declarations of a rule body, as `[property, value]` pairs. */
function declarations(body: string): [string, string][] {
  return body
    .split(";")
    .map((d) => d.split(":"))
    .filter((parts) => parts.length > 1)
    .map(([prop, ...value]) => [prop.trim(), value.join(":").trim().replace(/\s+/g, " ")]);
}

function read(file: string): string {
  return readFileSync(join(SRC, file), "utf8");
}

/** Every component stylesheet, relative to app/src/. */
function componentSheets(): string[] {
  return (readdirSync(join(SRC, "components"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".css"))
    .map((f) => join("components", f).split("\\").join("/"));
}

/** A list's own row classes: a selector whose subject is one of these is a row. */
const ROW_SUBJECT =
  /\.(connection-tree__(item|folder)|service-row|plugin-row|services-sidebar__(group|agent)|file-list__(row|option)|automation-item|automation-history__row|workspace-list-item|file-browser__row|transfer-pane__row|diagnostics__row)(--[\w-]+)?(\[[^\]]*\])?(:[\w-]+)*$/;

/** The properties that make a row's density. Inline padding (indent) is the list's. */
const DENSITY_PROPS =
  /^(height|min-height|max-height|padding|padding-top|padding-bottom|padding-block)$/;

/** A density value: a row density token, or none at all. */
const TOKEN_VALUE = /^(auto|0|none)$|var\(--row-(height|padding)-/;

/** Rows that keep their own density, with the reason. Must shrink. */
const OWN_DENSITY: Record<string, string> = {
  // The dense file list: one fixed height the virtualizer sizes from (#7911).
  "components/FileList/FileList.css": "#7911",
  // A dialog's list, not a sidebar row.
  "components/Diagnostics/Diagnostics.css": "dialog list",
};

describe("row density (#7916)", () => {
  it("defines the density tokens once, in variables.css", () => {
    const vars = read("styles/variables.css");
    for (const token of [
      "--row-height-tree",
      "--row-height-list",
      "--row-padding-block-tree",
      "--row-padding-inline-list",
      "--row-padding-block-two-line",
    ]) {
      expect(vars, token).toMatch(new RegExp(`${token}:`));
    }
  });

  it("row.css applies each density from its tokens", () => {
    const row = new Map(rules(read(ROW_CSS)));
    const tree = row.get(".ui-row--tree") ?? "";
    expect(tree).toMatch(/height:\s*var\(--row-height-tree\)/);
    expect(tree).toMatch(/padding-block:\s*var\(--row-padding-block-tree\)/);
    // One density for every sidebar list row: the tree's (#8147).
    expect(row.has(".ui-row--list")).toBe(false);
    const twoLine = row.get(".ui-row--two-line") ?? "";
    expect(twoLine).toMatch(/min-height:[^;]*var\(--row-height-list\)/);
    expect(twoLine).toMatch(/padding-block:\s*var\(--row-padding-block-two-line\)/);
  });

  it("no list sets a row height or vertical padding of its own", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS && !(f in OWN_DENSITY))
      .flatMap((f) =>
        rules(read(f))
          .filter(([sel]) => ROW_SUBJECT.test(sel))
          .flatMap(([sel, body]) =>
            declarations(body)
              .filter(([prop]) => DENSITY_PROPS.test(prop))
              // The shorthand sets top and bottom too: use padding-inline / -left / -right.
              .filter(([prop, value]) => prop === "padding" || !TOKEN_VALUE.test(value))
              .map(([prop, value]) => `${f}: ${sel} { ${prop}: ${value} }`)
          )
      );
    expect(offenders).toEqual([]);
  });

  it("no sidebar row builds its own row markup", () => {
    // The offline agent's line and the plugin and recent rows are the shared
    // tree row (#8147); the Services group lines are the one section header (#7904).
    const services = read("components/ServicesSidebar/ServicesSidebar.tsx");
    expect(services).not.toMatch(/className=\{`\$\{rowClassName\(\)\} services-sidebar__agent`\}/);
    for (const file of [
      "components/Plugins/PluginRow.tsx",
      "components/RecentSessionsSidebar/RecentSessionItem.tsx",
    ]) {
      expect(read(file), file).toMatch(/<TreeListRow\b/);
    }
  });
});
