// @vitest-environment node
/**
 * One size for a row's action glyph (#8177). The action slot of a sidebar row
 * (Connect, a background session's Start or Attach, Run, Pause, Stop, a
 * schedule's Switch on/off) drew Play at `ICON_SIZE.sm` on most rows but at
 * `xs` on a background session's Start and Attach and on a running monitor's
 * Pause and Stop, so hovering from a stopped row to a running one changed the
 * glyph's size in the same spot. Every action-slot button now takes
 * `ROW_ACTION_BUTTON_SIZE` and draws its glyph at `ROW_ACTION_ICON_SIZE`.
 *
 * The guard reads each `<Button …>` in the production sources. A row action
 * (it carries `connection-tree__connect` or `ROW_ACTION_BUTTON_SIZE`) must use
 * the shared button size and must not size its glyph with any other tier.
 * The row's "…" keeps the shared `RowMenu` glyph and is not an action glyph.
 * Glyphs built outside the button (a monitor's run control picks its icon
 * first) are caught by the second check: no run-control glyph in a row file
 * is drawn at another tier.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ICON_SIZE } from "./iconSize";
import { ROW_ACTION_ICON_SIZE } from "./rowState";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (/\.tsx$/.test(name) && !/\.(test|spec)\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** Every `<Button …>` opening tag in `text`, braces balanced. */
function buttonTags(text: string): string[] {
  const tags: string[] = [];
  const opener = /<Button\s/g;
  for (let match = opener.exec(text); match; match = opener.exec(text)) {
    let depth = 0;
    let end = match.index + match[0].length;
    for (; end < text.length; end++) {
      const ch = text[end];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      else if (ch === ">" && depth === 0) break;
    }
    tags.push(text.slice(match.index, end + 1));
  }
  return tags;
}

const FILES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** A row action-slot button: the tree's action class or the shared size. */
function isRowAction(tag: string): boolean {
  return /connection-tree__connect\b/.test(tag) || tag.includes("ROW_ACTION_BUTTON_SIZE");
}

/** The row's "…": its glyph is the shared RowMenu one, not an action glyph. */
function isMoreButton(tag: string): boolean {
  return /<(MoreHorizontal|Ellipsis)\b/.test(tag);
}

const ROW_ACTIONS = FILES.flatMap(({ file, text }) =>
  buttonTags(text)
    .filter((tag) => isRowAction(tag) && !isMoreButton(tag))
    .map((tag) => ({ file, tag }))
);

describe("one size for a row's action glyph (#8177)", () => {
  it("draws the action glyph at the menu tier", () => {
    expect(ROW_ACTION_ICON_SIZE).toBe(ICON_SIZE.sm);
  });

  it("finds the row action buttons", () => {
    // Connections, Favorites, agents, Workspaces, Recent, Services,
    // monitors, schedules and automations all have one.
    expect(new Set(ROW_ACTIONS.map(({ file }) => file)).size).toBeGreaterThanOrEqual(9);
  });

  it("gives every row action the shared button size", () => {
    const offenders = ROW_ACTIONS.filter(
      ({ tag }) => !tag.includes("size={ROW_ACTION_BUTTON_SIZE}")
    ).map(({ file, tag }) => `${file}: ${tag.slice(0, 80)}`);
    expect(offenders).toEqual([]);
  });

  it("sizes every row action glyph with ROW_ACTION_ICON_SIZE", () => {
    const offenders = ROW_ACTIONS.filter(({ tag }) => /\bICON_SIZE\.\w+/.test(tag)).map(
      ({ file, tag }) => `${file}: ${tag.match(/<\w+[^<]*ICON_SIZE\.\w+[^>]*>/)?.[0] ?? tag}`
    );
    expect(offenders).toEqual([]);
  });

  it("draws no run-control glyph of a row file at another tier", () => {
    const rowFiles = new Set(ROW_ACTIONS.map(({ file }) => file));
    const RUN_GLYPH = /<(Play|Pause|StopIcon|Link|Power|PowerOff)\s+size=\{ICON_SIZE\.(\w+)\}/g;
    const offenders = FILES.filter(({ file }) => rowFiles.has(file)).flatMap(({ file, text }) =>
      Array.from(text.matchAll(RUN_GLYPH))
        .filter((m) => m[2] !== "sm")
        .map((m) => `${file}: ${m[0]}`)
    );
    expect(offenders).toEqual([]);
  });
});
