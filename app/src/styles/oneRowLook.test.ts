import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * One row look (#7905): hover, selected and focus states for every sidebar and
 * list row are drawn once, by `components/ui/row.css`. Connections rows used
 * the theme's selection set (tint + bar + outline) while Automations painted a
 * flat `--bg-selected`, so one list "popped" on hover and selection and the
 * other did not. This pins the shared rules and fails when a list draws its
 * own selection or focus ring again.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROW_CSS = "components/ui/row.css";

/** Map each selector in `css` to the declarations of the rule it heads. */
function rules(css: string): Map<string, string> {
  const out = new Map<string, string>();
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(",")) out.set(sel.trim().replace(/\s+/g, " "), m[2]);
  }
  return out;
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

/**
 * Stylesheets whose rows still draw their own selection, with the issue that
 * moves them. Only these may paint `--selected-row-shadow` themselves.
 */
const OWN_SELECTION_PENDING: Record<string, string> = {
  // The file lists get one implementation, row states included (#7911).
  "components/Sidebar/FileBrowser.css": "#7911",
  "components/TransferView/TransferView.css": "#7911",
  // The Settings page keeps its own look (out of scope for #7905).
  "components/Settings/SettingsPanel.css": "Settings page",
};

/** A list's own row classes: a selector whose subject is one of these is a row. */
const ROW_SUBJECT =
  /\.(connection-tree__(item|folder)|sidebar-list-item|plugin-row|services-sidebar__(group|agent)|automation-item|automation-history__row|workspace-list-item|file-browser__row|transfer-pane__row|diagnostics__row)(--[\w-]+)?(\[[^\]]*\])?(:[\w-]+)*$/;

describe("one row look (#7905)", () => {
  const row = rules(read(ROW_CSS));

  it("row.css hovers rows with --bg-hover", () => {
    expect(row.get(".ui-row:hover")).toMatch(/background-color:\s*var\(--bg-hover\)/);
  });

  it("row.css selects rows with the theme's selection set", () => {
    const selected = row.get(".ui-row.ui-row--selected") ?? "";
    expect(selected).toMatch(/background-color:\s*var\(--selected-row-bg\)/);
    expect(selected).toMatch(/box-shadow:\s*var\(--selected-row-shadow\)/);
    expect(row.get(".ui-row.ui-row--selected:hover")).toMatch(
      /background-color:\s*var\(--selected-row-hover-bg\)/
    );
  });

  it("row.css draws the one row focus ring from the focus tokens", () => {
    for (const sel of [".ui-row:focus-visible", ".ui-row-focus:focus-visible"]) {
      const body = row.get(sel) ?? "";
      expect(body, sel).toMatch(
        /outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-border\)/
      );
      expect(body, sel).toMatch(/outline-offset:\s*calc\(-1 \* var\(--focus-ring-width\)\)/);
    }
  });

  it("no list paints the selection bar and outline itself", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS && !(f in OWN_SELECTION_PENDING))
      .flatMap((f) =>
        [...rules(read(f))]
          .filter(([, body]) => /box-shadow:\s*var\(--selected-row-shadow\)/.test(body))
          .map(([sel]) => `${f}: ${sel}`)
      );
    expect(offenders).toEqual([]);
  });

  it("no list selects a row with a flat --bg-selected", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS)
      .flatMap((f) =>
        [...rules(read(f))]
          .filter(([sel]) => ROW_SUBJECT.test(sel) && !/drop/.test(sel))
          .filter(([, body]) => /background(-color)?:\s*var\(--bg-selected\)/.test(body))
          .map(([sel]) => `${f}: ${sel}`)
      );
    expect(offenders).toEqual([]);
  });

  it("no list defines its own row hover or focus ring", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS)
      // The Settings page keeps its own look; the file lists take the ring now.
      .filter((f) => f !== "components/Settings/SettingsPanel.css")
      .flatMap((f) =>
        [...rules(read(f))]
          .filter(([sel]) => ROW_SUBJECT.test(sel))
          .filter(
            ([sel, body]) =>
              (/:focus-visible$/.test(sel) && /(^|[\s;])(outline|box-shadow)\s*:/.test(body)) ||
              (/:hover$/.test(sel) &&
                !(f in OWN_SELECTION_PENDING) &&
                /background(-color)?:\s*var\(--bg-hover\)/.test(body))
          )
          .map(([sel]) => `${f}: ${sel}`)
      );
    expect(offenders).toEqual([]);
  });

  it("documents --selected-row-shadow in the design system's token table", () => {
    const doc = readFileSync(join(SRC, "..", "..", "docs", "design-system.md"), "utf8");
    const tokenRows = doc.split("\n").filter((line) => /^\| Selected (rows|shadow)/.test(line));
    expect(tokenRows.join("\n")).toContain("`--selected-row-shadow`");
  });
});
