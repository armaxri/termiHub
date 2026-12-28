import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * One inline-action reveal (#7915): every row that has inline actions (the
 * shared list rows, the tree's Connect, star and background-session
 * actions, the Services and tunnel rows, the file lists' "…") shows them the
 * same way: hidden at rest, shown while the row is hovered, holds keyboard
 * focus or is selected, with one fade. `components/ui/row.css` draws that
 * reveal; this fails when a list hides or shows its own actions again, or
 * repaints its action strip with the row-state tokens.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROW_CSS = "components/ui/row.css";

/** Every `selector → declarations` pair in `css`, one entry per selector. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // Split the selector list on top-level commas only (not inside :is()).
    let depth = 0;
    let start = 0;
    const list = m[1];
    for (let i = 0; i <= list.length; i++) {
      const c = list[i];
      if (c === "(") depth++;
      else if (c === ")") depth--;
      else if ((c === "," && depth === 0) || i === list.length) {
        out.push([list.slice(start, i).trim().replace(/\s+/g, " "), m[2]]);
        start = i + 1;
      }
    }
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

/** A row's inline action groups, by the lists' own class names. */
const ACTION_SUBJECT =
  /\.(connection-tree__(connect|favorite-toggle|persistent-actions)|file-list__menu-reveal|automation-item__run|automation-history__more)(--[\w-]+)?(:[\w-]+)*$/;

/**
 * Lists still revealing an action group themselves, with the issue that moves
 * them onto the shared reveal.
 */
const OWN_REVEAL_PENDING: Record<string, string> = {};

/** The declarations that hide or show an element without changing layout. */
const REVEAL_DECL = /(^|[\s;])(opacity|visibility|pointer-events|transition)\s*:/;

describe("one inline-action reveal (#7915)", () => {
  // The first rule per selector: the base rules, not their reduced-motion overrides.
  const row = new Map<string, string>();
  for (const [sel, body] of rules(read(ROW_CSS))) if (!row.has(sel)) row.set(sel, body);

  it("row.css hides a row's actions at rest, with one fade", () => {
    const rest = row.get(".ui-row-actions") ?? "";
    expect(rest).toMatch(/opacity:\s*0;/);
    expect(rest).toMatch(/pointer-events:\s*none/);
    expect(rest).toMatch(/transition:\s*opacity var\(--transition-fast\)/);
  });

  it("row.css shows them on hover, keyboard focus-within and selection", () => {
    const shown = row.get(
      ".ui-row-reveal:is(:hover, :focus-within, .ui-row--selected) .ui-row-actions"
    );
    expect(shown).toMatch(/opacity:\s*1/);
    expect(shown).toMatch(/pointer-events:\s*auto/);
    expect(row.get(".ui-row-actions.ui-row-actions--pinned")).toBe(shown);
  });

  it("row.css stops the fade under reduced motion", () => {
    expect(read(ROW_CSS)).toMatch(
      /prefers-reduced-motion: reduce\)\s*\{[^}]*\.ui-row-actions[^{]*\{\s*transition:\s*none/
    );
  });

  it("no list hides or shows its own row actions", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS && !(f in OWN_REVEAL_PENDING))
      .flatMap((f) =>
        rules(read(f))
          .filter(([sel]) => ACTION_SUBJECT.test(sel))
          .filter(
            ([sel, body]) =>
              REVEAL_DECL.test(body) ||
              // Shown by a row state through `display` (stepping back with
              // `display: none` or aside with `contents` is layout, allowed).
              (/:hover|:focus-within|--selected/.test(sel) &&
                /(^|[\s;])display\s*:\s*(?!\s|none|contents)/.test(body))
          )
          .map(([sel]) => `${f}: ${sel}`)
      );
    expect(offenders).toEqual([]);
  });

  it("no list repaints its action strip with the row-state tokens", () => {
    const offenders = componentSheets()
      .filter((f) => f !== ROW_CSS)
      .flatMap((f) =>
        rules(read(f))
          .filter(([sel]) => ACTION_SUBJECT.test(sel) || /persistent-actions\)/.test(sel))
          .filter(([, body]) =>
            /background(-color)?:\s*var\(--(bg-hover|selected-row-[\w-]+)\)/.test(body)
          )
          .map(([sel]) => `${f}: ${sel}`)
      );
    expect(offenders).toEqual([]);
  });

  it("the automation row's Run and Stop take the shared reveal, as Connect does (#8097)", () => {
    const source = read("components/AutomationSidebar/AutomationRow.tsx");
    expect(source).toMatch(/automation-item__run \$\{rowActionsClassName\(\)\}/);
    const sheet = rules(read("components/AutomationSidebar/AutomationSidebar.css"));
    expect(sheet.filter(([s]) => /automation-item__run/.test(s))).toEqual([]);
  });

  it("every history row is the shared two-line row and reveals only its actions (#9716)", () => {
    const rows = [
      "components/AutomationSidebar/HistoryRunRow.tsx",
      "components/NetworkTools/NetworkToolHistoryRow.tsx",
    ];
    for (const file of rows) {
      const source = read(file);
      expect(source, file).toMatch(/rowClassName\(\{ reveal: true, density: "two-line" \}\)/);
      expect(source, file).toMatch(/automation-history__more \$\{rowActionsClassName\(\)\}/);
      // Remove is the menu's "Remove from history", never an always-shown ×.
      expect(source, file).toMatch(/<DeleteMenuItem\s+kind="historyEntry"/);
      expect(source, file).not.toMatch(/\bX\b[^"]*from "lucide-react"/);
    }
  });

  it("no sheet paints through a per-list alias of the row surface", () => {
    const offenders = componentSheets().filter((f) => /--sidebar-list-item-surface/.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("no row component hides its actions with an inline style", () => {
    const files = [
      "components/Sidebar/TreeListRow.tsx",
      "components/Sidebar/ConnectionList.tsx",
      "components/Sidebar/FavoritesGroup.tsx",
      "components/Sidebar/FavoriteToggleButton.tsx",
      "components/Sidebar/AgentNode/AgentConnectionItem.tsx",
      "components/ServiceListItem/ServiceListItem.tsx",
      "components/ServicesSidebar/TunnelListItem.tsx",
      "components/FileList/FileListRow.tsx",
    ];
    const offenders = files.filter((f) =>
      /style=\{\{[^}]*\b(opacity|visibility|pointerEvents)\s*:/.test(read(f))
    );
    expect(offenders).toEqual([]);
  });
});
