import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * One editable list row (#9677): every list of editable entries in Settings
 * and the editors draws its rows with `ListRow` (`components/ui/ListRow.tsx`)
 * and one rule, `.ui-list-row` in `components/ui/row.css`. The lists came in
 * four looks (a framed `--bg-secondary` card with no hover, a raised row with a
 * `--bg-hover` band, a flat row with a `--bg-tertiary` band in Syntax
 * highlighting and its copy in the connection editor, and a table row), each
 * with its own padding, radius and hover. This fails when a list declares its
 * own row again.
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

function read(file: string): string {
  return readFileSync(join(SRC, file), "utf8");
}

/** Files under `dir` (relative to app/src/) whose name passes `match`. */
function filesIn(dir: string, match: (name: string) => boolean): string[] {
  return (readdirSync(join(SRC, dir), { recursive: true }) as string[])
    .filter(match)
    .map((f) => join(dir, f).split("\\").join("/"));
}

/** The stylesheets of the Settings page and the editors. */
function settingsSheets(): string[] {
  return [
    "styles/settings-form.css",
    ...filesIn("components/Settings", (f) => f.endsWith(".css")),
    ...filesIn("components/ConnectionEditor", (f) => f.endsWith(".css")),
  ];
}

/** The row classes each list used to draw itself with. */
const OLD_ROW_CLASSES = [
  "settings-panel__list-item",
  "settings-panel__file-item",
  "syntax-rule",
  "syntax-custom-rule",
  "connection-additional-rule",
  "file-type-settings__row",
];

/** A selector whose subject is one of the old row classes (in any state). */
const OLD_ROW_SUBJECT = new RegExp(
  `\\.(${OLD_ROW_CLASSES.join("|")})(\\.[\\w-]+)*(\\[[^\\]]*\\])?(:[\\w-]+(\\([^)]*\\))?)*$`
);

/** The declarations that make a row's look: its padding, ground, frame and radius. */
const ROW_LOOK = /(^|[\s;{])(padding(-[\w-]+)?|background(-color)?|border(-[\w-]+)?)\s*:/;

/**
 * A row-like subject (`…__item`, `…-row`, `…__rule`): a selector that hovers
 * one is a list drawing its own hover band.
 */
const ROW_LIKE_HOVER = /(__|-)(item|row|rule)(--[\w-]+)?:hover$/;

/** Hover rules on row-like subjects that are not editable list rows, and why. */
const NOT_A_LIST_ROW: Record<string, string> = {
  ".settings-shortcut-results__item:hover": "a search result in the settings finder, a menu option",
  ".settings-nav__item:hover": "a Settings category in the side navigation",
  ".ssh-config-import__row:hover": "a host to pick in the SSH config import dialog",
};

/** The editable lists the issue names, by the component that renders them. */
const LISTS = [
  "components/Settings/AllowedPrograms.tsx",
  "components/Settings/ConfirmedCommands.tsx",
  "components/Settings/ImportedWorkspaceConfirmations.tsx",
  "components/Settings/TrustedIdentityList.tsx",
  "components/Settings/TrustedPublishersSettings.tsx",
  "components/Settings/SerialPortSettings.tsx",
  "components/Settings/LanguagePackagesSettings.tsx",
  "components/Settings/CustomGrammarsSettings.tsx",
  "components/Settings/ExternalFileList.tsx",
  "components/Settings/FileTypeSettings.tsx",
  "components/Settings/KeybindingImportPreview.tsx",
  "components/Settings/NativePluginRow.tsx",
  "components/Settings/SyntaxHighlightingSettings.tsx",
  "components/ConnectionEditor/ConnectionTerminalSettings.tsx",
];

describe("one editable list row (#9677)", () => {
  // The first rule a selector heads (a later @media block only drops motion).
  const row = new Map([...rules(read(ROW_CSS))].reverse());

  it("row.css draws the list row's padding, radius and raised ground from tokens", () => {
    const body = row.get(".ui-list-row") ?? "";
    expect(body).toMatch(/padding:\s*var\(--spacing-[\w-]+\)\s+var\(--spacing-[\w-]+\)/);
    expect(body).toMatch(/border-radius:\s*var\(--radius-md\)/);
    expect(body).toMatch(/background-color:\s*var\(--bg-tertiary\)/);
  });

  it("row.css hovers a list row with the sidebar rows' --bg-hover band", () => {
    expect(row.get(".ui-row:hover")).toMatch(/background-color:\s*var\(--bg-hover\)/);
    for (const sel of [
      ".ui-list-row:hover",
      ".ui-list-row:has(:focus-visible)",
      ".ui-list-row-hover:hover",
      ".ui-list-row-hover:has(:focus-visible)",
    ]) {
      expect(row.get(sel), sel).toMatch(/background-color:\s*var\(--bg-hover\)/);
    }
  });

  it("no settings or editor stylesheet draws an old row class itself", () => {
    const offenders = settingsSheets().flatMap((f) =>
      rules(read(f))
        .filter(([sel]) => OLD_ROW_SUBJECT.test(sel))
        .filter(([sel, body]) => ROW_LOOK.test(body) || /:hover/.test(sel))
        .map(([sel]) => `${f}: ${sel}`)
    );
    expect(offenders).toEqual([]);
  });

  it("no settings or editor list declares its own row hover", () => {
    const offenders = settingsSheets().flatMap((f) =>
      rules(read(f))
        .filter(([sel]) => ROW_LIKE_HOVER.test(sel) && !(sel in NOT_A_LIST_ROW))
        .filter(([sel]) => !/\.ui-list-row/.test(sel))
        .filter(([, body]) => /background(-color)?\s*:/.test(body))
        .map(([sel]) => `${f}: ${sel}`)
    );
    expect(offenders).toEqual([]);
  });

  it("no settings or editor list sets its own row padding, ground or radius on a ListRow", () => {
    const offenders = settingsSheets().flatMap((f) =>
      rules(read(f))
        .filter(([sel]) => /\.ui-list-row(-hover)?(:[\w-]+)*$/.test(sel))
        .filter(([, body]) => ROW_LOOK.test(body) || /border-radius\s*:/.test(body))
        .map(([sel]) => `${f}: ${sel}`)
    );
    expect(offenders).toEqual([]);
  });

  it.each(LISTS)("%s draws its rows with ListRow", (file) => {
    const source = read(file);
    expect(source).toMatch(/<ListRow\b/);
    for (const cls of OLD_ROW_CLASSES) {
      expect(source, cls).not.toMatch(new RegExp(`className="[^"]*\\b${cls}(?![\\w-])`));
    }
  });

  it("the file type table's rows take the list row's hover band", () => {
    expect(read("components/Settings/FileTypeBuiltInTable.tsx")).toMatch(/LIST_ROW_HOVER_CLASS/);
  });
});
