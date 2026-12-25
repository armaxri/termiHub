/**
 * #8735: a menu row or toolbar entry that shows an action's key carries that
 * action's name. The key comes from `getActionAccelerator(x)`, so the label
 * must come from `actionLabel(x)` (a JSX row) or the entry spreads
 * `actionMenuEntry(x)` (a row built as data). A row that typed its own words
 * drifted from Settings ▸ Keyboard and the palette ("Merge panels" against
 * "Merge panel into its neighbour").
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = "app/src/components";

/** Menu row components whose `shortcut` shows a key. */
const ROW_TAGS = ["MenuItem", "MenuCheckboxItem", "MenuRadioItem", "ContextMenuItem"];

/**
 * Rows allowed to show a key under another name, as `file → actions`:
 * - submenu target rows, whose parent item names the action ("Move to panel ▸
 *   Left", "Move to window ▸ New window");
 * - menus not moved over yet, tracked by #8743.
 */
const EXEMPT: Readonly<Record<string, readonly string[]>> = {
  "Terminal/TabManagementMenu.tsx": ["`move-tab-to-panel-${target.direction}`"],
  "ActivityBar/ActivityBar.tsx": [
    "open-settings",
    "command-palette",
    "show-shortcuts",
    "new-window",
    "quit-app",
  ],
  "FileEditor/EditorContextMenu.tsx": [
    "editor-find",
    "editor-replace",
    "editor-go-to-line",
    "editor-save",
  ],
  "Terminal/SerialLineMenuItems.tsx": [
    "serial-send-break",
    "serial-toggle-dtr",
    "serial-toggle-rts",
    "serial-pulse-dtr",
    "serial-toggle-local-echo",
  ],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Source without comments, so a rationale may still quote an old label. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** The expression after `shortcut=` / `shortcut:` at `start`, braces balanced. */
function attributeValue(src: string, start: number): string {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === "{" || c === "(") depth++;
    else if (c === "}" || c === ")") {
      if (depth === 0) return src.slice(start, i);
      depth--;
      if (depth === 0 && src[start] === "{") return src.slice(start, i + 1);
    } else if (depth === 0 && (c === "," || c === "\n")) return src.slice(start, i);
  }
  return src.slice(start);
}

interface KeyedRow {
  file: string;
  /** The `getActionAccelerator` argument as written. */
  action: string;
  /** Whether the row's label comes from the same action. */
  named: boolean;
  /** A data row: `shortcut: getActionAccelerator(…)` instead of `actionMenuEntry`. */
  dataRow: boolean;
}

/** Every row in `src` whose shortcut is an action's key. */
function scanRows(src: string): Omit<KeyedRow, "file">[] {
  const rows: Omit<KeyedRow, "file">[] = [];
  for (const match of src.matchAll(/\sshortcut(=(?=\{)|\s*:\s*)/g)) {
    const at = match.index + match[0].length;
    const call = /getActionAccelerator\(\s*([^)]+?)\s*\)/.exec(attributeValue(src, at));
    if (!call) continue;
    const action = call[1].replace(/^"(.*)"$/, "$1");
    if (match[1] !== "=") {
      rows.push({ action, named: false, dataRow: true });
      continue;
    }
    const open = Math.max(...ROW_TAGS.map((tag) => src.lastIndexOf(`<${tag}`, at)));
    const tag = ROW_TAGS.find((t) => src.startsWith(`<${t}`, open)) ?? "";
    const close = src.indexOf(`</${tag}>`, at);
    const row = open >= 0 && close > at ? src.slice(open, close) : "";
    rows.push({ action, named: row.includes(`actionLabel("${action}"`), dataRow: false });
  }
  return rows;
}

/** Every keyed row of a source file. */
function keyedRows(path: string): KeyedRow[] {
  const file = path.slice(ROOT.length + 1);
  return scanRows(code(path)).map((row) => ({ file, ...row }));
}

const ROWS = sourceFiles(ROOT).flatMap(keyedRows);

describe("a row that shows an action's key carries its name (#8735)", () => {
  it("finds the keyed rows of the toolbar, context and tab menus", () => {
    const files = new Set(ROWS.map((r) => r.file));
    expect(files).toContain("Terminal/TerminalToolbarMore.tsx");
    expect(files).toContain("SplitView/TerminalContextMenu.tsx");
    expect(files).toContain("Terminal/TabManagementMenu.tsx");
  });

  it("names every keyed JSX row with actionLabel of the same action", () => {
    const unnamed = ROWS.filter((r) => !r.dataRow && !r.named)
      .filter((r) => !EXEMPT[r.file]?.includes(r.action))
      .map((r) => `${r.file}: ${r.action}`);
    expect(unnamed).toEqual([]);
  });

  it("builds keyed data rows with actionMenuEntry, never a bare key", () => {
    const bare = ROWS.filter((r) => r.dataRow).map((r) => `${r.file}: ${r.action}`);
    expect(bare).toEqual([]);
  });

  it("lists no exemption that is named already or gone", () => {
    const stale = Object.entries(EXEMPT).flatMap(([file, actions]) =>
      actions
        .filter((action) => !ROWS.some((r) => r.file === file && r.action === action && !r.named))
        .map((action) => `${file}: ${action}`)
    );
    expect(stale).toEqual([]);
  });

  it("catches a row that types its own label", () => {
    expect(
      scanRows(`<MenuItem shortcut={getActionAccelerator("merge-panel")}>Merge panels</MenuItem>`)
    ).toEqual([{ action: "merge-panel", named: false, dataRow: false }]);
    expect(
      scanRows(
        `<MenuItem shortcut={getActionAccelerator("merge-panel")}>{actionLabel("merge-panel")}</MenuItem>`
      )
    ).toEqual([{ action: "merge-panel", named: true, dataRow: false }]);
    expect(
      scanRows(
        `<MenuItem shortcut={getActionAccelerator("split-down")}>{actionLabel("split-right")}</MenuItem>`
      )
    ).toEqual([{ action: "split-down", named: false, dataRow: false }]);
    expect(
      scanRows(`{ label: "Clear", shortcut: getActionAccelerator("clear-terminal") }`)
    ).toEqual([{ action: "clear-terminal", named: false, dataRow: true }]);
  });
});
