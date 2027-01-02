/**
 * #8735: a menu row or toolbar entry that shows an action's key carries that
 * action's name. The key comes from `getActionAccelerator(x)`, so the label
 * must come from `actionLabel(x)` (a JSX row) or the entry spreads
 * `actionMenuEntry(x)` (a row built as data). A row that typed its own words
 * drifted from Settings ▸ Keyboard and the palette ("Merge panels" against
 * "Merge panel into its neighbour").
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_COMMAND_BINDINGS,
  PALETTE_AGENT_BINDINGS,
  PALETTE_PICKER_BINDINGS,
} from "./keybindings";

const ROOT = "app/src/components";

/** Menu row components whose `shortcut` shows a key. */
const ROW_TAGS = ["MenuItem", "MenuCheckboxItem", "MenuRadioItem", "ContextMenuItem"];

/**
 * Rows allowed to show a key under another name, as `file → actions`: submenu
 * target rows, whose parent item names the action ("Move to ▸ Right panel",
 * #9916; "Move to window ▸ New window"), and the gear menu's release notes row,
 * which names the version it opens ("Release notes for v0.1.0", #9777), and
 * the tab menu's reopen row, which names the tab it brings back ("Reopen
 * “build”", #10159), as the empty panel's button does.
 * Every other menu is named by its action (#8743).
 */
const EXEMPT: Readonly<Record<string, readonly string[]>> = {
  "Terminal/MoveToSubmenu.tsx": ["`move-tab-to-panel-${target.direction}`"],
  "ActivityBar/ActivityBar.tsx": ["release-notes"],
  "Terminal/TabManagementMenu.tsx": ["reopen-closed-tab"],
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

/** Every keyed row of a source file, named by its `/`-separated path under `ROOT`. */
function keyedRows(path: string): KeyedRow[] {
  // `join` uses `\` on Windows; the file keys above are written with `/`.
  const file = relative(ROOT, path).split(sep).join("/");
  return scanRows(code(path)).map((row) => ({ file, ...row }));
}

const ROWS = sourceFiles(ROOT).flatMap(keyedRows);

describe("a row that shows an action's key carries its name (#8735)", () => {
  it("finds the keyed rows of the toolbar, context and tab menus", () => {
    const files = new Set(ROWS.map((r) => r.file));
    expect(files).toContain("Terminal/TerminalToolbarMore.tsx");
    expect(files).toContain("SplitView/TerminalContextMenu.tsx");
    expect(files).toContain("Terminal/TabManagementMenu.tsx");
    expect(files).toContain("ActivityBar/ActivityBar.tsx");
    expect(files).toContain("FileEditor/EditorContextMenu.tsx");
    expect(files).toContain("Terminal/SerialLineMenuItems.tsx");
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

/**
 * #9777: the palette commands made bindable in #9478 (and New remote agent…)
 * showed a bound key only in the palette. A menu row, data row or tooltip that
 * types one of their names itself shows no key: it must take its name and key
 * from the action (`actionLabel` + `getActionAccelerator`, `actionMenuEntry`,
 * `actionTitle`, `withActionAccelerator`, `ActionKeyTooltip`).
 */
const PALETTE_COMMAND_LABELS: ReadonlyMap<string, string> = new Map(
  [...APP_COMMAND_BINDINGS, ...PALETTE_PICKER_BINDINGS, ...PALETTE_AGENT_BINDINGS].map((b) => [
    b.label,
    b.action,
  ])
);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every place in `src` that types a palette command's name for a row or tooltip. */
function typedPaletteNames(src: string): string[] {
  const hits: string[] = [];
  for (const [label, action] of PALETTE_COMMAND_LABELS) {
    const name = escapeRegExp(label);
    const patterns = [
      new RegExp(`<Tooltip\\s+content="${name}"`),
      new RegExp(`>\\s*${name}\\s*</(?:${ROW_TAGS.join("|")})>`),
      // A menu entry built as data: the label and the `onSelect` of one object.
      new RegExp(`\\blabel:\\s*"${name}"[^{}]*\\bonSelect\\b`),
      // A button built as data (a `SidebarEmptyState` action, #9792).
      new RegExp(`\\blabel:\\s*"${name}"[^{}]*\\bonClick\\b`),
    ];
    if (patterns.some((p) => p.test(src))) hits.push(action);
  }
  return hits;
}

describe("a row or tooltip offering a palette command shows its bound key (#9777)", () => {
  it("never types a bindable palette command's name in a menu row or tooltip", () => {
    const typed = sourceFiles(ROOT).flatMap((path) => {
      const file = relative(ROOT, path).split(sep).join("/");
      return typedPaletteNames(code(path)).map((action) => `${file}: ${action}`);
    });
    expect(typed).toEqual([]);
  });

  it("catches a typed name in each form", () => {
    expect(typedPaletteNames(`<Tooltip content="Log viewer" side="right">`)).toEqual([
      "log-viewer",
    ]);
    expect(
      typedPaletteNames(`<MenuItem onSelect={go}>\n  <Info />\n  About termiHub\n</MenuItem>`)
    ).toEqual(["about"]);
    expect(typedPaletteNames(`{ key, label: "Log viewer", onSelect }`)).toEqual(["log-viewer"]);
    expect(
      typedPaletteNames(`primaryAction={{ label: "Show connections", onClick: show }}`)
    ).toEqual(["show-view-connections"]);
    // A settings section or a dialog title of the same name is no entry point.
    expect(typedPaletteNames(`{ id: "updates", label: "Updates" }`)).toEqual([]);
    expect(typedPaletteNames(`<MenuItem>{actionLabel("about")}</MenuItem>`)).toEqual([]);
  });
});

/**
 * Entry points named like a palette command that run another one, as
 * `file → label → why`, so they show no key of that command (#9792). Each must
 * still exist and must not show the look-alike command's key.
 */
const LOOKALIKES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "Sidebar/fileBrowserHeaderActions.tsx": {
    // Close to "open-transfer-view", which pairs the active tab's session and
    // seeds no folder.
    "Open dual-pane transfer view":
      "opens the view on the browsed connection (the local pane in local mode), " +
      "seeded with the folder shown",
  },
};

describe("a look-alike of a palette command shows no key of it (#9792)", () => {
  it("lists only look-alikes that still exist and show no palette key", () => {
    const problems = Object.entries(LOOKALIKES).flatMap(([file, labels]) => {
      const src = code(join(ROOT, file));
      return Object.keys(labels).flatMap((label) => {
        if (!src.includes(`"${label}"`)) return [`${file}: "${label}" is gone`];
        return typedPaletteNames(src).length > 0 || /getActionAccelerator\(/.test(src)
          ? [`${file}: shows a palette command's key`]
          : [];
      });
    });
    expect(problems).toEqual([]);
  });
});
