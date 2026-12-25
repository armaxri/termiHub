// @vitest-environment node
/**
 * One select-all header for every pick list (#8564). The export picker, the
 * reopen-tabs prompt and the restored-off dialog (#8547) and the import
 * previews (SSH config, inventory, MobaXterm, PuTTY) all draw the shared
 * `PickAllHeader` of ui/PickList: a tri-state box over the rows and
 * "N of M <noun> selected". The import previews each drew their own copy
 * (`bulk-ssh-import__selectall`): same concept, several implementations.
 * The broadcast custom scope ticked its terminals with "Select all" /
 * "Select none" buttons (#8596). This guard scans the app's production
 * components and styles so no list hand-rolls a select-all header — box or
 * button — again.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The one file allowed to draw a select-all box. */
const PICK_LIST = path.join("components", "ui", "PickList.tsx");

/** Production `.tsx` / `.css` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (/\.(tsx|css)$/.test(name) && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

const SOURCES = productionSources().map((file) => ({
  file,
  text: readFileSync(path.join(SRC, file), "utf8"),
}));

/** Every `<Checkbox …/>` element's source, up to its self-close. */
function checkboxes(text: string): string[] {
  const found: string[] = [];
  const open = /<Checkbox\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const end = text.indexOf("/>", match.index);
    found.push(text.slice(match.index, end === -1 ? text.length : end));
  }
  return found;
}

/** Every `<Button …>…</Button>` / `<button …>…</button>` element's source. */
function buttons(text: string): string[] {
  return [...text.matchAll(/<([Bb]utton)\b[\s\S]*?<\/\1>/g)].map((m) => m[0]);
}

/** A button that ticks every row: labelled "Select all" or test-hooked `…-select-all`. */
const SELECT_ALL_BUTTON = />\s*Select all\s*<|select-all[`"]/i;

/** A box that ticks every row: named "Select all …" or test-hooked `…-select-all`. */
const SELECT_ALL_BOX = /aria-label=\{?[`"]Select all|select-all[`"]/;
/** A class for a hand-rolled header: `…__selectall`, `…-select-all`, `…__pick-all`. */
const SELECT_ALL_CLASS = /[_-](selectall|select-all|pick-all)\b/i;

describe("pick-list select-all header (#8564)", () => {
  it("scans the components that draw pick lists", () => {
    const files = SOURCES.map((s) => s.file);
    for (const file of [
      PICK_LIST,
      path.join("components", "Sidebar", "BulkSshImportDialog.tsx"),
      path.join("components", "Sidebar", "FleetOnboardDialog.tsx"),
      path.join("components", "ExportImport", "MobaxtermSessionList.tsx"),
    ]) {
      expect(files).toContain(file);
    }
  });

  it("no component draws its own select-all check box", () => {
    const offenders = SOURCES.filter((s) => s.file.endsWith(".tsx") && s.file !== PICK_LIST)
      .flatMap((s) =>
        checkboxes(s.text)
          .filter((box) => SELECT_ALL_BOX.test(box))
          .map(() => s.file)
      )
      .sort();
    expect(offenders, "use PickAllHeader from ui/PickList").toEqual([]);
  });

  it("no component ticks a pick list with a Select all button (#8596)", () => {
    const offenders = SOURCES.filter((s) => s.file.endsWith(".tsx") && s.file !== PICK_LIST)
      .flatMap((s) =>
        buttons(s.text)
          .filter((button) => SELECT_ALL_BUTTON.test(button))
          .map(() => s.file)
      )
      .sort();
    expect(offenders, "use PickAllHeader from ui/PickList").toEqual([]);
  });

  it("no component or stylesheet keeps a select-all header class", () => {
    const offenders = SOURCES.filter(
      (s) => s.file !== PICK_LIST && s.file !== path.join("components", "ui", "ui.css")
    )
      .filter((s) =>
        s.file.endsWith(".css")
          ? /\.[\w-]*[_-](selectall|select-all|pick-all)\b/i.test(s.text)
          : /className=\{?[`"][^`"]*/.test(s.text) &&
            [...s.text.matchAll(/className=\{?[`"]([^`"]*)/g)].some((m) =>
              SELECT_ALL_CLASS.test(m[1])
            )
      )
      .map((s) => s.file)
      .sort();
    expect(offenders, "use PickAllHeader from ui/PickList").toEqual([]);
  });

  it("flags a hand-rolled header", () => {
    const rolled = `<div className="foo__selectall">
      <Checkbox checked={all} onCheckedChange={toggle} aria-label="Select all hosts" />
    </div>`;
    expect(checkboxes(rolled).some((box) => SELECT_ALL_BOX.test(box))).toBe(true);
    expect(SELECT_ALL_CLASS.test("foo__selectall")).toBe(true);
    const hooked = "<Checkbox checked onCheckedChange={f} data-testid={`${p}-select-all`} />";
    expect(checkboxes(hooked).some((box) => SELECT_ALL_BOX.test(box))).toBe(true);
  });

  it("flags Select all / Select none buttons over a pick list (#8596)", () => {
    const rolled = `<div className="foo__actions">
      <Button variant="ghost" size="sm" onClick={all}>
        Select all
      </Button>
      <Button variant="ghost" size="sm" onClick={none}>Select none</Button>
    </div>`;
    expect(buttons(rolled)).toHaveLength(2);
    expect(buttons(rolled).some((b) => SELECT_ALL_BUTTON.test(b))).toBe(true);
    const hooked = '<button onClick={f} data-testid="foo-select-all">All</button>';
    expect(buttons(hooked).some((b) => SELECT_ALL_BUTTON.test(b))).toBe(true);
    const other = "<Button onClick={save}>Save</Button>";
    expect(buttons(other).some((b) => SELECT_ALL_BUTTON.test(b))).toBe(false);
  });
});
