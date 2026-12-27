import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

/**
 * One status badge (#9674): a small boxed word beside a name ("plugin",
 * "Security", "Recommended", "Read-only", "Changed", "Default", "View only", a
 * version) is drawn by `ui/Badge.tsx` and the one `.ui-badge` rule in
 * `ui/ui.css`. About 14 per-component rules drew it before, each with its own
 * fill, border, radius and weight (solid amber, solid red, accent outline, grey
 * pill, plain text). This fails when a component draws a badge of its own again.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every file under `dir` (relative to app/src/) whose name ends with one of `exts`. */
function files(dir: string, exts: string[]): string[] {
  return (readdirSync(join(SRC, dir), { recursive: true }) as string[])
    .map((f) => f.split("\\").join("/"))
    .filter((f) => exts.some((e) => f.endsWith(e)) && !f.includes("node_modules"))
    .map((f) => `${dir}/${f}`);
}

function read(file: string): string {
  return readFileSync(join(SRC, file), "utf8");
}

/** Map each selector in `css` to the declarations of the rule it heads. */
function rules(css: string): [string, string][] {
  const out: [string, string][] = [];
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const sel of m[1].split(",")) out.push([sel.trim().replace(/\s+/g, " "), m[2]]);
  }
  return out;
}

/** The per-component badge classes #9674 replaced. None may come back. */
const REPLACED = [
  "settings-panel__badge",
  "settings-panel__section-badge",
  "file-type-settings__badge",
  "update-settings__security-badge",
  "credential-storage-option__badge",
  "file-editor__remote-badge",
  "file-editor__readonly-badge",
  "file-editor__sudo-badge",
  "file-editor__link-badge",
  "connection-editor__preview-badge",
  "connection-editor__plugin-badge",
  "theme-option__plugin-badge",
  "plugin-catalog__badge",
  "rd-toolbar__badge",
  "agent-version-badge__chip",
  "agent-version-badge__state",
  "agent-version-badge__label",
];

/**
 * Hooks kept on a shared badge for its place in a row only. They may set
 * layout (margins, flex, overflow, white-space), never the look.
 */
const LAYOUT_HOOKS = [
  "keyboard-settings__changed-tag",
  "settings-default-marker__tag",
  "automation-history__tag",
  "file-type-settings__mark",
];

/** Properties that make a badge's look: the shared rule owns them. */
const LOOK_PROPS =
  /^(color|background|background-color|border|border-color|border-radius|padding|font-size|font-weight|font-family|line-height)$/;

/**
 * Badge-named rules outside `components/ui/` that stay for now, with the
 * reason. A tab mark or a count is not a text tag; the rest are text tags
 * outside #9674's table, left for a follow-up. Must shrink, never grow.
 */
const OWN_BADGES: Record<string, string> = {
  "activity-bar__badge": "count on an activity-bar icon",
  "activity-bar__badge--notice": "count on an activity-bar icon",
  "activity-bar__badge-mark": "count on an activity-bar icon",
  "agent-version-badge": "layout wrapper of two shared badges",
  "agent-version-badge__icon": "the state glyph's size and spin",
  "broadcast-role-badge": "broadcast role toggle on a tab, a control",
  "broadcast-role-badge__radio": "broadcast role toggle on a tab, a control",
  "broadcast-role-badge--row": "broadcast role toggle on a tab, a control",
  "broadcast-role-badge--target-offline": "broadcast role toggle on a tab, a control",
  "connection-tree__jump-badge": "tree row jump mark",
  "plugin-catalog__badges": "layout of the catalog's badge row",
  "tab__automation-badge": "tab icon mark",
  "terminal-automation-badge": "terminal gutter glyph (xterm decoration)",
  "tab__controlled-badge": "tab icon mark",
  "tab__logging-badge": "tab icon mark",
  "tab__logging-badge--failing": "tab icon mark",
  "tab__persistent-badge": "tab icon mark",
  "tab__recording-badge": "tab icon mark",
  "tab__spawned-badge": "tab icon mark",
  "tab__stop-badge": "tab icon mark",
  "tab__text-size-badge": "tab icon mark",
  "tab__unencrypted-badge": "tab icon mark",
  "unencrypted-badge": "own component with its own contrast grade (#5749)",
  "unencrypted-badge--compact": "own component with its own contrast grade (#5749)",
  "layout-size-badge": "outside #9674's table: follow-up",
  "layout-size-badge--custom": "outside #9674's table: follow-up",
  "monitoring-status__paused-badge": "outside #9674's table: follow-up",
  "monitoring-status__reconnecting-badge": "outside #9674's table: follow-up",
  "monitoring-status__stale-badge": "outside #9674's table: follow-up",
  "oc-row__badge": "outside #9674's table: follow-up",
  "shell-integration__badge": "outside #9674's table: follow-up",
  "shell-integration__badge--always": "outside #9674's table: follow-up",
  "shell-integration__badge--extended": "outside #9674's table: follow-up",
  "update-indicator__develop-badge": "outside #9674's table: follow-up",
};

/** A badge-named class: `…badge`, `…-badge…`, `…__badge…`. */
const BADGE_CLASS = /\.([\w-]*badge[\w-]*)/g;

const SHEETS = [...files("components", [".css"]), ...files("styles", [".css"])].filter(
  (f) => !f.startsWith("components/ui/")
);
const SOURCES = files("components", [".tsx", ".ts"]).filter(
  (f) => !/\.(test|guard\.test)\.tsx?$/.test(f)
);

/** Every badge-named class a rule outside `components/ui/` declares, with its file. */
function ownBadgeClasses(): [string, string][] {
  const out: [string, string][] = [];
  for (const sheet of SHEETS) {
    for (const [selector] of rules(read(sheet))) {
      for (const m of selector.matchAll(BADGE_CLASS)) {
        // The shared badge itself, compounded with a layout hook.
        if (m[1].startsWith("ui-badge")) continue;
        // `oc-row__badge--up` etc. are tones of `oc-row__badge`.
        const base = m[1] in OWN_BADGES ? m[1] : m[1].replace(/--[\w-]+$/, "");
        out.push([sheet, base]);
      }
    }
  }
  return out;
}

describe("one status badge (#9674)", () => {
  it("the shared badge rule and its tones live in ui.css", () => {
    const ui = rules(read("components/ui/ui.css")).map(([s]) => s);
    for (const tone of ["neutral", "info", "accent", "success", "warning", "danger"]) {
      // Neutral is the base rule's own look; the others are modifiers.
      const selector = tone === "neutral" ? ".ui-badge" : `.ui-badge--${tone}`;
      expect(ui, selector).toContain(selector);
    }
  });

  it("no replaced badge class comes back, in a stylesheet or in markup", () => {
    const pattern = new RegExp(`\\b(${REPLACED.join("|")})(?!\\w)`);
    const hits = [...SHEETS, ...SOURCES].filter((f) => pattern.test(read(f)));
    expect(hits).toEqual([]);
  });

  it("no new badge-named rule outside components/ui/", () => {
    const offenders = ownBadgeClasses()
      .filter(([, cls]) => !(cls in OWN_BADGES))
      .map(([file, cls]) => `${file} :: .${cls}`);
    expect([...new Set(offenders)]).toEqual([]);
  });

  it("every allow-listed badge rule still exists (the list only shrinks)", () => {
    const present = new Set(ownBadgeClasses().map(([, cls]) => cls));
    expect(Object.keys(OWN_BADGES).filter((cls) => !present.has(cls))).toEqual([]);
  });

  it("a layout hook on a shared badge sets layout only, never the look", () => {
    const offenders: string[] = [];
    for (const sheet of SHEETS) {
      for (const [selector, body] of rules(read(sheet))) {
        if (!LAYOUT_HOOKS.some((hook) => selector.includes(`.${hook}`))) continue;
        // A descendant (`.automation-history__tag .automation-history__tag-name`)
        // styles what sits inside the badge, not the badge.
        if (!LAYOUT_HOOKS.some((hook) => new RegExp(`\\.${hook}(?![\\w-])[^ ]*$`).test(selector)))
          continue;
        for (const decl of body.split(";")) {
          const prop = decl.split(":")[0].trim();
          if (LOOK_PROPS.test(prop)) offenders.push(`${sheet} :: ${selector} { ${prop} }`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
