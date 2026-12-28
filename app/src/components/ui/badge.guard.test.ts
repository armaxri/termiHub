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

/** The per-component badge classes #9674, #9683 and #9715 replaced. None may come back. */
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
  "oc-row__badge",
  "shell-integration__badge",
  "monitoring-status__paused-badge",
  "monitoring-status__reconnecting-badge",
  "monitoring-status__stale-badge",
  "update-indicator__develop-badge",
  // #9715: status tags not named "badge".
  "close-loss__pill",
  "plugin-detail__status",
  "session-restore__tab-background",
  // #9751: the tab's "Spawned" word.
  "tab__spawned-badge",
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
  "oc-row__state",
  "shell-integration__visibility",
  "update-indicator__channel",
  "tab__spawned",
];

/** Properties that make a badge's look: the shared rule owns them. */
const LOOK_PROPS =
  /^(color|background|background-color|border|border-color|border-radius|padding|font-size|font-weight|font-family|line-height)$/;

/**
 * Badge-named rules outside `components/ui/` that stay for now, with the
 * reason: a tab mark, a count, a control or a layout wrapper, never a text tag
 * (#9683 moved the last text tags onto `Badge`). Must shrink, never grow.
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
  "tab__stop-badge": "tab icon mark",
  "tab__text-size-badge": "tab icon mark",
  "tab__unencrypted-badge": "tab icon mark",
  "unencrypted-badge": "own component with its own contrast grade (#5749)",
  "unencrypted-badge--compact": "own component with its own contrast grade (#5749)",
  "layout-size-badge": "the split's size button (click to edit), a control",
  "layout-size-badge--custom": "the split's size button (click to edit), a control",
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
        // `tab__logging-badge--failing` etc. are states of their base mark.
        const base = m[1] in OWN_BADGES ? m[1] : m[1].replace(/--[\w-]+$/, "");
        out.push([sheet, base]);
      }
    }
  }
  return out;
}

/**
 * A status tint: a fill drawn from a state colour (success, warning, error,
 * info, notice), the look of a toned badge.
 */
const STATUS_TINT =
  /^background(-color)?\s*:.*var\(--(color-(success|warning|error|info|notice)|bg-warning|bg-banner-warning)\b/;

/** An inline word, not a box: an inline display or a pill radius. */
const INLINE_WORD =
  /^(display\s*:\s*inline(-flex|-block)?|border-radius\s*:\s*var\(--radius-full\))$/;

/**
 * Status tags that are not named "badge" and still draw their own look, with
 * the reason (#9715). The close dialogs' loss pills, the quit dialog's
 * "Keeps in background" pill and the plugin detail's state pill hid here
 * (`…__pill`, `…__status`, `…__tab-background`) until they moved onto `Badge`.
 * A badge-named one is listed in `OWN_BADGES`, not here. Must shrink, never grow.
 */
const OWN_STATUS_TAGS: Record<string, string> = {
  "log-viewer__level-filter": "a pressed log-level filter toggle, a control",
};

/** What a class family's rules paint, for the status-tag check. */
interface TagLook {
  tint: boolean;
  radius: boolean;
  inline: boolean;
}

/**
 * Each class family (a class with its `--modifier`s) in `css`, by the class of
 * the element its rules style, with whether they paint a status tint, a radius
 * and an inline word between them.
 */
function tagFamilies(css: string): Map<string, TagLook> {
  const families = new Map<string, TagLook>();
  for (const [selector, body] of rules(css)) {
    // The element the rule styles: the last compound of the selector.
    const subject = selector.split(" ").pop() ?? "";
    const first = subject.match(/\.([\w-]+)/)?.[1];
    if (!first) continue;
    const base = first.replace(/--[\w-]+$/, "");
    const f = families.get(base) ?? { tint: false, radius: false, inline: false };
    for (const decl of body.split(";").map((d) => d.trim().replace(/\s+/g, " "))) {
      if (STATUS_TINT.test(decl)) f.tint = true;
      if (/^border-radius\s*:/.test(decl)) f.radius = true;
      if (INLINE_WORD.test(decl)) f.inline = true;
    }
    families.set(base, f);
  }
  return families;
}

/**
 * Every class family outside `components/ui/` that paints a status tint, a
 * radius and an inline word: a hand-drawn status tag, whatever its class is
 * named. Badge-named families are left to the badge-name checks.
 */
function ownStatusTags(): [string, string][] {
  const out: [string, string][] = [];
  for (const sheet of SHEETS) {
    for (const [base, f] of tagFamilies(read(sheet))) {
      if (f.tint && f.radius && f.inline && !/badge/.test(base)) out.push([sheet, base]);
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

  it("no hand-drawn status tag outside components/ui/, whatever its class is named (#9715)", () => {
    const offenders = ownStatusTags()
      .filter(([, cls]) => !(cls in OWN_STATUS_TAGS))
      .map(([file, cls]) => `${file} :: .${cls}`);
    expect(offenders).toEqual([]);
  });

  it("every allow-listed status tag still exists (the list only shrinks)", () => {
    const present = new Set(ownStatusTags().map(([, cls]) => cls));
    expect(Object.keys(OWN_STATUS_TAGS).filter((cls) => !present.has(cls))).toEqual([]);
  });

  it("the status-tag check catches a pill whatever its class is named", () => {
    const css = `
      .x__pill { display: inline-flex; border-radius: var(--radius-full); }
      .x__pill--lose { background: color-mix(in srgb, var(--color-error) 16%, transparent); }
      .y__box { display: flex; border-radius: var(--radius-md); background: var(--bg-warning); }
    `;
    const fam = tagFamilies(css);
    expect(fam.get("x__pill")).toEqual({ tint: true, radius: true, inline: true });
    // A box (block display, a plain radius) is a Callout's business, not this guard's.
    expect(fam.get("y__box")).toEqual({ tint: true, radius: true, inline: false });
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
