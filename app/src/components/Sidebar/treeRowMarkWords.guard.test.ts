// @vitest-environment node
/**
 * One word per row mark (#8146). A sidebar row's mark is a small icon or one
 * muted word ("Off", "Paused", "Offline"); a state that needs a sentence
 * ("Waiting for agent · until 14:32") says it in the mark's tooltip.
 * Services showed phrases that cut names to "Browse…network" at the minimum
 * width. Every word mark goes through `TreeRowMark`'s `word`, one of
 * `TREE_ROW_MARK_WORDS`; this guard checks each of those is one word and that
 * no row spells its mark's word another way.
 *
 * One word per state (#8163): what a mark says (its tooltip and accessible
 * name) starts with the word it shows, so a row that shows "Off" never says
 * "Disabled". Every word mark takes its `word` and `text` from one
 * `wordMark()` call, and the Services counts name the offline state by the
 * same word as its rows.
 *
 * One mark per state across lists (#8200): a row held back until something
 * changes (an automation that cannot run, a plugin a switch holds back) draws
 * the one `blockedMark()`, and no glyph says two states by its colour alone
 * (WCAG 1.4.1): Plugins drew "waiting for a switch" as the amber twin of its
 * red "Error" triangle.
 *
 * One word for it everywhere (#8205): Schedules draw the same mark, and what
 * says a thing is held back (the editor footer, the run dialog, the palette,
 * a step's badge, the reasons a run is refused, the status bar's count) leads
 * with "Blocked", never "Will not run" or "Cannot run".
 *
 * A warning is not a failure by its colour alone (#8206): a failure draws the
 * one `failureMark()` (the crossed octagon), a warning the one `warningMark()`
 * (the triangle), in every list, and no glyph a row mark draws is drawn in
 * two tones.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as lucide from "lucide-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { t } from "@/i18n/catalog";
import {
  pluginDotLabel,
  pluginGateWaitCopy,
  pluginStatusLabel,
} from "@/components/Plugins/pluginPresentation";
import { pluginStateMark } from "@/components/Plugins/pluginStateMark";
import { serviceStateLabel } from "@/utils/serviceState";
import { serviceCountLabel, serviceOnlyLabel } from "@/utils/serviceModel";
import { TREE_ROW_MARK_WORDS } from "./TreeListRow";
import { runStateMark } from "./runStateMark";
import {
  BLOCKED_TONE,
  BLOCKED_WORD,
  FAILURE_TONE,
  WARNING_TONE,
  blockedMark,
  blockedText,
  failureGlyph,
  failureMark,
  startsWithWord,
  warningGlyph,
  warningMark,
  wordMark,
} from "./wordMark";
import { MEANING_ICONS } from "@/utils/meaningIcons";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The file that defines the mark and draws its word. */
const MARK_PRIMITIVE = path.join("components", "Sidebar", "TreeListRow.tsx");

/** Production `.tsx` (or, with `ts`, also `.ts`) files under app/src, relative to it. */
function productionSources(dir = SRC, ts = false): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full, ts));
    } else if ((ts ? /\.tsx?$/ : /\.tsx$/).test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** Every `<TreeRowMark …>…</TreeRowMark>` (or self-closing) element in `text`. */
function marks(text: string): string[] {
  const found: string[] = [];
  const open = /<TreeRowMark\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const next = text.indexOf("<TreeRowMark", match.index + 1);
    const close = text.indexOf("</TreeRowMark>", match.index);
    const selfClose = text.indexOf("/>", match.index);
    // A self-closing mark ends at its `/>` before any closing tag or next mark.
    const candidates = [close, next].filter((i) => i !== -1);
    const end = candidates.length ? Math.min(...candidates) : text.length;
    found.push(text.slice(match.index, selfClose !== -1 && selfClose < end ? selfClose : end));
  }
  return found;
}

const USERS = productionSources()
  .filter((file) => file !== MARK_PRIMITIVE)
  .map((file) => ({ file, text: readFileSync(path.join(SRC, file), "utf8") }))
  .filter(({ text }) => /<TreeRowMark\b/.test(text));

describe("one word per row mark (#8146)", () => {
  it("finds the rows that show a mark", () => {
    const files = USERS.map(({ file }) => path.basename(file));
    for (const known of [
      "ServiceListItem.tsx",
      "MonitorListRow.tsx",
      "ScheduleRow.tsx",
      "WorkspaceListItem.tsx",
      // The Remote agents headers in Connections (#8251).
      "AgentHeaderMark.tsx",
    ]) {
      expect(files).toContain(known);
    }
  });

  it.each(TREE_ROW_MARK_WORDS.map((id) => [id, t(id)]))("%s is one word (%s)", (_id, word) => {
    expect(word).toMatch(/^\S+$/);
  });

  it("says the unreachable state with the same word in Services and monitors", () => {
    // A service row and a monitor row draw it through the one run-state mark
    // (#9039): "Offline" for its agent gone, wherever the job is listed.
    expect(runStateMark("offline").word).toBe("treeRow.mark.offline");
    for (const row of ["ServiceListItem/ServiceListItem.tsx", "NetworkTools/monitorRow.ts"]) {
      const text = readFileSync(path.join(SRC, "components", row), "utf8");
      expect({ row, offline: /"offline"/.test(text) }).toEqual({ row, offline: true });
    }
    // A monitor row takes its word from monitorRow.ts (monitorMarkWord, #8199).
    const monitorWords = readFileSync(
      path.join(SRC, "components/NetworkTools/monitorRow.ts"),
      "utf8"
    );
    expect(monitorWords).toMatch(/agentOffline: "treeRow\.mark\.offline"/);
  });

  it("draws every word through the mark's `word`, never its own text", () => {
    const own: string[] = [];
    for (const { file, text } of USERS) {
      for (const mark of marks(text)) {
        if (/<span\b/.test(mark)) own.push(`${file}: ${mark.split("\n", 1)[0]}…`);
      }
    }
    expect(own).toEqual([]);
  });

  it("knows an own word when it sees one", () => {
    const sample = `<TreeRowMark text={x}>\n  <span aria-hidden="true">Needs a connection</span>\n</TreeRowMark>`;
    expect(marks(sample).some((mark) => /<span\b/.test(mark))).toBe(true);
    const fine = `<TreeRowMark text={x} word="schedule.state.off" />\n<span>later</span>`;
    expect(marks(fine).some((mark) => /<span\b/.test(mark))).toBe(false);
  });

  it("gives every word mark its word and its text in one wordMark() call (#8163)", () => {
    const loose: string[] = [];
    for (const { file, text } of USERS) {
      for (const mark of marks(text)) {
        if (/\sword=/.test(mark)) loose.push(`${file}: ${mark.split("\n", 1)[0]}…`);
      }
    }
    expect(loose).toEqual([]);
  });

  it.each(TREE_ROW_MARK_WORDS.map((id) => [id, t(id)]))(
    "%s: what the mark says starts with its word (%s)",
    (id, word) => {
      expect(wordMark(id).text).toBe(word);
      expect(startsWithWord(wordMark(id, "Disabled").text, word)).toBe(true);
      expect(startsWithWord(wordMark(id, undefined, "", "why").text, word)).toBe(true);
      // A detail that starts with the word is not said twice.
      expect(wordMark(id, `${word} · until 14:32`).text).toBe(`${word} · until 14:32`);
    }
  );

  it("knows a word from a longer word", () => {
    expect(startsWithWord("Offline · 3 services", "Offline")).toBe(true);
    expect(startsWithWord("Off until you switch it on", "Off")).toBe(true);
    expect(startsWithWord("Offline", "Off")).toBe(false);
    expect(startsWithWord("Disabled", "Off")).toBe(false);
  });

  it("says an offline agent with the word its line in Services shows (#8251)", () => {
    const header = USERS.find(({ file }) => file.endsWith("AgentHeaderMark.tsx"))!.text;
    expect(header).toContain('wordMark("treeRow.mark.offline"');
  });

  it("names an offline agent's services by the word their rows show", () => {
    const offline = t("treeRow.mark.offline");
    expect(serviceStateLabel("notReachable")).toBe(offline);
    const models = [{ health: "notKnown", state: "notReachable" }] as const;
    expect(serviceCountLabel("notKnown", models)).toBe(`1 ${offline.toLowerCase()}`);
    expect(t("service.only.notKnown").toLowerCase()).toContain(offline.toLowerCase());
  });

  it("names a tunnel whose SSH connection was deleted by the word its row shows (#8430)", () => {
    const unlinked = t("treeRow.mark.unlinked");
    expect(serviceStateLabel("needsConnection")).toBe(unlinked);
    const one = [{ health: "error", state: "needsConnection" }] as const;
    expect(serviceCountLabel("error", one)).toBe(`1 ${unlinked.toLowerCase()}`);
    expect(serviceCountLabel("error", [...one, ...one])).toBe(`2 ${unlinked.toLowerCase()}`);
    expect(serviceOnlyLabel("error", one).toLowerCase()).toContain(unlinked.toLowerCase());
    // A real error among them: the count and its filter say errors again.
    const mixed = [...one, { health: "error", state: "error" }] as const;
    expect(serviceCountLabel("error", mixed)).toBe("2 errors");
    expect(serviceOnlyLabel("error", mixed)).toBe(t("service.only.error"));
  });

  it("says a plugin's state with its row's word in the detail pill (#8176)", () => {
    const off = t("treeRow.mark.off");
    const crashed = t("plugin.mark.crashed");
    expect(TREE_ROW_MARK_WORDS).toEqual(
      expect.arrayContaining(["treeRow.mark.off", "plugin.mark.crashed"])
    );
    for (const state of ["disabled", "installed"] as const) {
      expect(pluginStatusLabel(state)).toBe(off);
      expect(pluginDotLabel(state)).toBe(off);
      expect(pluginStatusLabel(state, true)).toBe(crashed);
      expect(pluginDotLabel(state, true)).toBe(crashed);
    }
    // On is a schedule's word for the same state.
    expect(pluginStatusLabel("active")).toBe(t("schedule.state.on"));
    // No plugin surface spells an on/off state or verb the old way.
    const words: string[] = [];
    for (const file of ["PluginRow.tsx", "PluginDetailPanel.tsx", "usePluginActions.tsx"]) {
      const text = readFileSync(path.join(SRC, "components", "Plugins", file), "utf8")
        // Comments may quote the host's own words ("Disabled after 3 crashes").
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      for (const m of text.matchAll(/(?:>\s*|["'`])(Disabled?|Enabled?)\b/g)) {
        words.push(`${file}: ${m[0].trim()}`);
      }
    }
    expect(words).toEqual([]);
  });
});

/** The end of the JSX opening tag that starts at `start`: its `>`, braces skipped. */
function openingTagEnd(text: string, start: number): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return i;
  }
  return text.length;
}

/** Every `<TreeRowMark>` in `text`: its opening tag and, if it has them, its children. */
function markElements(text: string): { tag: string; children: string }[] {
  const found: { tag: string; children: string }[] = [];
  const open = /<TreeRowMark\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const tagEnd = openingTagEnd(text, match.index);
    const tag = text.slice(match.index, tagEnd + 1);
    const close = tag.endsWith("/>") ? -1 : text.indexOf("</TreeRowMark>", tagEnd);
    found.push({ tag, children: close === -1 ? "" : text.slice(tagEnd + 1, close) });
  }
  return found;
}

/** A lucide icon component, by any of its names (`AlertTriangle` is `TriangleAlert`). */
const ICONS = lucide as unknown as Record<string, unknown>;

/** One name for a glyph: the first export of lucide that is the same component. */
function glyphName(name: string): string | null {
  const icon = ICONS[name];
  if (!icon || typeof icon !== "object" || !/^[A-Z]/.test(name)) return null;
  return Object.keys(ICONS).find((key) => ICONS[key] === icon) ?? name;
}

/** The lucide name of a component, by identity. */
function nameOf(icon: unknown): string {
  return Object.keys(ICONS).find((key) => ICONS[key] === icon)!;
}

/**
 * The shared marks and glyphs a row spreads or calls, with the glyph and the
 * tone each draws: `{...blockedMark(…)}`, `{...failureMark(…)}`, `failureGlyph()`.
 */
const SHARED = [
  { call: /\bblockedMark\(|\{\.\.\.(held|blocked)\}/, glyph: "Ban", tone: BLOCKED_TONE },
  { call: /\bfailure(?:Mark|Glyph)\(/, glyph: nameOf(MEANING_ICONS.failure), tone: FAILURE_TONE },
  { call: /\bwarning(?:Mark|Glyph)\(/, glyph: nameOf(MEANING_ICONS.warning), tone: WARNING_TONE },
];

/** Every glyph a row mark draws, with the tone it draws it in: `[file, glyph, tone]`. */
function markGlyphs(): [string, string, string][] {
  const out: [string, string, string][] = [];
  for (const { file, text } of USERS) {
    for (const { tag, children } of markElements(text)) {
      for (const { call, glyph, tone } of SHARED) {
        if (call.test(tag) || call.test(children)) out.push([file, glyphName(glyph)!, tone]);
      }
      const tone = /\stone=(?:"(\w+)"|\{([^}]+)\})/.exec(tag);
      const said = tone ? (tone[1] ?? `{${tone[2]}}`) : "muted";
      for (const icon of children.matchAll(/<([A-Z]\w*)\b/g)) {
        const glyph = glyphName(icon[1]);
        if (glyph) out.push([file, glyph, said]);
      }
    }
  }
  return out;
}

describe("one mark per state across lists (#8200)", () => {
  it("knows a mark's tone and glyphs, a spread blocked mark included", () => {
    const sample = [
      `<TreeRowMark text={x} tone="error" testId="a">`,
      `  {ok ? <AlertTriangle size={1} /> : <StatusDot tone="notice" />}`,
      `</TreeRowMark>`,
      `<TreeRowMark {...blockedMark(why)} testId="b" />`,
    ].join("\n");
    const elements = markElements(sample);
    expect(elements).toHaveLength(2);
    // A conditional spread of the shared marks is read as both.
    const either = markElements(
      `<TreeRowMark {...(bad ? failureMark(x) : warningMark(x))} testId="c" />`
    )[0];
    expect(SHARED.filter(({ call }) => call.test(either.tag)).map(({ tone }) => tone)).toEqual([
      FAILURE_TONE,
      WARNING_TONE,
    ]);
    expect(elements[0].tag).toContain('tone="error"');
    expect(elements[0].children).toContain("<AlertTriangle");
    expect(elements[1].children).toBe("");
    expect(glyphName("AlertTriangle")).toBe(glyphName("TriangleAlert"));
    expect(glyphName("StatusDot")).toBeNull();
  });

  it("says a held-back row with one word, one glyph and one tone", () => {
    const mark = blockedMark("Native plugins are switched off.");
    expect(mark.text).toBe(`${t(BLOCKED_WORD)} · Native plugins are switched off.`);
    expect(blockedMark().text).toBe(t(BLOCKED_WORD));
    expect(mark.tone).toBe(BLOCKED_TONE);
    expect(mark.children.type).toBe(lucide.Ban);
    expect(TREE_ROW_MARK_WORDS).toContain(BLOCKED_WORD);
    // A held-back row is not a failure: neither its glyph nor its colour.
    expect(glyphName("Ban")).not.toBe(glyphName("TriangleAlert"));
    expect(BLOCKED_TONE).not.toBe("error");
  });

  it("draws Automations', Plugins' and Schedules' held-back rows with the one blockedMark()", () => {
    for (const row of [
      path.join("components", "AutomationSidebar", "AutomationRow.tsx"),
      // The plugin row and its page draw the mark pluginStateMark() gives (#8227).
      path.join("components", "Plugins", "pluginStateMark.ts"),
      path.join("components", "Schedules", "ScheduleRow.tsx"),
    ]) {
      const text = readFileSync(path.join(SRC, row), "utf8");
      // Neither draws the glyph itself, nor a word of its own for the state.
      expect({
        row,
        shared: /\bblockedMark\(/.test(text),
        ownGlyph: /<Ban\b/.test(text),
        ownWord: /Cannot run|Not running|Will not run/.test(text),
      }).toEqual({ row, shared: true, ownGlyph: false, ownWord: false });
    }
  });

  it("names a held-back plugin by the row's word in its pill and detail panel", () => {
    const blocked = t(BLOCKED_WORD);
    expect(pluginStatusLabel("waiting")).toBe(blocked);
    expect(pluginDotLabel("waiting")).toBe(blocked);
    for (const wait of ["nativeOff", "nativeUntrusted", "frontendOff"] as const) {
      const copy = pluginGateWaitCopy(wait, "Docker Exec");
      expect(copy.reason).toBe(blockedMark(copy.why).text);
    }
  });

  it("draws the held-back glyph only through blockedMark()", () => {
    const own = USERS.filter(({ text }) => /<Ban\b/.test(text)).map(({ file }) =>
      path.basename(file)
    );
    expect(own).toEqual([]);
  });

  it("leads what a held-back thing says with the mark's word (#8205)", () => {
    const blocked = t(BLOCKED_WORD);
    expect(blockedText("its automation was deleted.")).toBe(
      `${blocked} · its automation was deleted.`
    );
    // A reason that already leads with it is not said twice, on the row's mark too.
    const reason = blockedText("local programs are switched off.");
    expect(blockedText(reason)).toBe(reason);
    expect(blockedMark(reason).text).toBe(reason);
  });

  /**
   * The held-back state's old words. "Will not run on <a processor>" and an
   * import's "will not run or connect until you trust it" say other things.
   */
  const OLD_BLOCKED_WORDS =
    /\b(?:Will not run|Cannot run|Won't run)\b|\bwill not run\b(?! on\b| or connect\b)/g;

  it("knows the old words when it sees them", () => {
    for (const said of ["Cannot run: x", "Will not run: x", "2 schedules will not run · 1 on"]) {
      expect(said.match(OLD_BLOCKED_WORDS)).not.toBeNull();
    }
    expect("A build for another processor will not run on it".match(OLD_BLOCKED_WORDS)).toBeNull();
  });

  it('never says a held-back thing as "Will not run" or "Cannot run" (#8205)', () => {
    const old: string[] = [];
    for (const file of productionSources(SRC, true)) {
      if (file.startsWith(path.join("types", "generated"))) continue;
      const text = readFileSync(path.join(SRC, file), "utf8")
        // Comments may still say a thing "cannot run" in passing.
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      for (const m of text.matchAll(OLD_BLOCKED_WORDS)) {
        old.push(`${file}: ${m[0]}`);
      }
    }
    expect(old).toEqual([]);
  });

  it("never tells two states apart by colour alone", () => {
    const tones = new Map<string, Set<string>>();
    for (const [file, glyph, tone] of markGlyphs()) {
      tones.set(glyph, (tones.get(glyph) ?? new Set()).add(`${tone} (${path.basename(file)})`));
    }
    const colourOnly = [...tones]
      .filter(([, said]) => new Set([...said].map((s) => s.split(" ")[0])).size > 1)
      .map(([glyph, said]) => `${glyph}: ${[...said].join(", ")}`);
    expect(colourOnly).toEqual([]);
  });

  it("draws Plugins' states with no glyph in two colours", () => {
    // The plugin row and its page take their mark from pluginStateMark() (#8227).
    const states = ["error", "incompatible", "waiting", "disabled", "installed"] as const;
    const plugin = states.flatMap((state) =>
      [false, true].flatMap((crashed) => {
        const mark = pluginStateMark(state, { crashed, reason: "x", held: "y" })?.mark;
        const glyph = mark?.children ? nameOf(mark.children.type) : null;
        return glyph && mark ? [[glyph, mark.tone] as const] : [];
      })
    );
    const byGlyph = new Map<string, Set<string>>();
    for (const [glyph, tone] of plugin) {
      byGlyph.set(glyph, (byGlyph.get(glyph) ?? new Set()).add(tone));
    }
    expect([...byGlyph].filter(([, said]) => said.size > 1)).toEqual([]);
    expect(plugin.map(([glyph]) => glyph)).toEqual(
      expect.arrayContaining([nameOf(MEANING_ICONS.failure), glyphName("Ban")])
    );
  });
});

describe("a warning differs from a failure by more than colour (#8206)", () => {
  const ROWS = [
    path.join("components", "ServiceListItem", "ServiceListItem.tsx"),
    path.join("components", "Schedules", "ScheduleRow.tsx"),
    // A monitor's mark, drawn by its row and its page's header (#9093).
    path.join("components", "NetworkTools", "monitorMark.ts"),
    path.join("components", "AutomationSidebar", "AutomationRow.tsx"),
    path.join("components", "Plugins", "pluginStateMark.ts"),
    // The one mark of a long-running job's state: services and monitors (#9039).
    path.join("components", "Sidebar", "runStateMark.ts"),
    path.join("components", "Sidebar", "AgentNode", "BackgroundSessionMark.tsx"),
    // An agent header's failed connect and its update or unverified install (#8251).
    path.join("components", "Sidebar", "AgentNode", "AgentHeaderMark.tsx"),
  ];

  it("gives a failure and a warning their own glyph and tone", () => {
    expect(failureMark("Failed").text).toBe("Failed");
    expect(failureMark("x").tone).toBe(FAILURE_TONE);
    expect(warningMark("x").tone).toBe(WARNING_TONE);
    expect(FAILURE_TONE).toBe("error");
    expect(WARNING_TONE).toBe("warning");
    expect(failureMark("x").children.type).toBe(MEANING_ICONS.failure);
    expect(warningMark("x").children.type).toBe(MEANING_ICONS.warning);
    expect(failureGlyph().type).toBe(MEANING_ICONS.failure);
    expect(warningGlyph().type).toBe(MEANING_ICONS.warning);
    expect(nameOf(MEANING_ICONS.failure)).not.toBe(nameOf(MEANING_ICONS.warning));
    // Neither is the held-back mark's glyph.
    for (const meaning of [MEANING_ICONS.failure, MEANING_ICONS.warning]) {
      expect(meaning).not.toBe(lucide.Ban);
    }
    // A failure is the crossed octagon, a warning the triangle: three outlines
    // with the held-back mark's circle, so none reads as another at a glance.
    expect(MEANING_ICONS.failure).toBe(lucide.OctagonX);
    expect(MEANING_ICONS.warning).toBe(lucide.AlertTriangle);
  });

  it.each(ROWS)("%s draws failures and warnings only through the shared helpers", (row) => {
    const text = readFileSync(path.join(SRC, row), "utf8");
    const own = [MEANING_ICONS.failure, MEANING_ICONS.warning].flatMap((glyph) =>
      Object.keys(ICONS).filter(
        (key) => ICONS[key] === glyph && new RegExp(`<${key}\\b|\\b${key}[,\\s]`).test(text)
      )
    );
    expect({ row, own }).toEqual({ row, own: [] });
    expect(/\b(?:failure|warning)(?:Mark|Glyph)\(/.test(text)).toBe(true);
  });

  it("finds the failure and the warning in the lists that show both", () => {
    const drawn = markGlyphs();
    for (const file of ["ScheduleRow.tsx"]) {
      const glyphs = drawn.filter(([f]) => f.endsWith(file)).map(([, glyph]) => glyph);
      expect({ file, glyphs }).toEqual({
        file,
        glyphs: expect.arrayContaining([
          nameOf(MEANING_ICONS.failure),
          nameOf(MEANING_ICONS.warning),
        ]),
      });
    }
  });

  it("draws a job's failure and warning through the one run-state mark (#9039)", () => {
    // Services and monitors mark a job's state by one rule: runStateMark().
    expect(runStateMark("failed").children?.type).toBe(MEANING_ICONS.failure);
    expect(runStateMark("failed").tone).toBe(FAILURE_TONE);
    expect(runStateMark("failing").children?.type).toBe(MEANING_ICONS.warning);
    expect(runStateMark("failing").tone).toBe(WARNING_TONE);
    for (const row of ["ServiceListItem/ServiceListItem.tsx", "NetworkTools/monitorMark.ts"]) {
      const text = readFileSync(path.join(SRC, "components", row), "utf8");
      expect({ row, shared: /\brunStateMark\(/.test(text) }).toEqual({ row, shared: true });
    }
  });
});

/**
 * The bars mark attention by more than colour too (#9495). The status bar's
 * chips drew a `StatusDot`, red or amber at one size, and the activity bar's
 * count badge was one number pill in red or amber, while the Schedules chip
 * drew the meaning glyphs: two implementations of one meaning, one of them by
 * colour alone (WCAG 1.4.1). Every attention mark in both bars is now the one
 * `AttentionMark`: the failure octagon in red, the warning triangle in amber.
 */
describe("the status bar and the activity bar mark attention by shape too (#9495)", () => {
  const BAR_DIRS = [
    path.join("components", "StatusBar"),
    path.join("components", "ActivityBar"),
    path.join("components", "CredentialStoreIndicator"),
  ];
  const BARS = productionSources()
    .filter((file) => BAR_DIRS.some((dir) => file.startsWith(dir + path.sep)))
    .map((file) => ({ file, text: readFileSync(path.join(SRC, file), "utf8") }));
  /** The classes an attention mark sits in, in either bar. */
  const MARK_CLASSES =
    /className="(?:status-bar__attention-dot|activity-bar__dot|activity-bar__menu-dot|activity-bar__badge-mark)\b/g;

  /** The element name of each attention-mark class in `text` (`AttentionMark`). */
  function markElements(text: string): string[] {
    return [...text.matchAll(MARK_CLASSES)].map((m) => {
      const open = text.lastIndexOf("<", m.index);
      return /^<([\w.]+)/.exec(text.slice(open))?.[1] ?? "?";
    });
  }

  it("knows a hand-placed dot when it sees one", () => {
    const dot = `<StatusDot\n  tone="error"\n  className="status-bar__attention-dot"\n/>`;
    expect(markElements(dot)).toEqual(["StatusDot"]);
    const mark = `<AttentionMark tone="notice" className="activity-bar__dot" />`;
    expect(markElements(mark)).toEqual(["AttentionMark"]);
  });

  it("draws every attention mark in the bars as the one AttentionMark", () => {
    const own = BARS.flatMap(({ file, text }) =>
      markElements(text)
        .filter((name) => name !== "AttentionMark")
        .map((name) => `${file}: <${name}>`)
    );
    expect(own).toEqual([]);
  });

  it("draws no StatusDot and no hand-placed failure or warning mark in the bars", () => {
    const own = BARS.flatMap(({ file, text }) =>
      [...text.matchAll(/<StatusDot\b|\b(?:failure|warning|failing)(?:Glyph|Mark)\(/g)].map(
        (m) => `${file}: ${m[0]}`
      )
    );
    expect(own).toEqual([]);
  });

  it("finds the mark on every chip and badge that marks attention", () => {
    const users = BARS.filter(({ text }) => /<AttentionMark\b/.test(text)).map(({ file }) =>
      path.basename(file)
    );
    expect(users).toEqual(
      expect.arrayContaining([
        // Services, Agents and Plugins chips.
        "StatusBar.tsx",
        "UpdateIndicator.tsx",
        "MonitoringAttentionStatus.tsx",
        "CredentialStoreIndicator.tsx",
        "ScheduleStatus.tsx",
        // The count badge, the gear and "More views".
        "ActivityBarItem.tsx",
        "ActivityBar.tsx",
        "ActivityBarMore.tsx",
      ])
    );
  });

  it("gives the two attention tones two outlines, the failure's and the warning's", () => {
    const mark = readFileSync(path.join(SRC, "components", "ui", "AttentionMark.tsx"), "utf8");
    expect(mark).toMatch(/error:\s*"failure"/);
    expect(mark).toMatch(/notice:\s*"warning"/);
    expect(nameOf(MEANING_ICONS.failure)).not.toBe(nameOf(MEANING_ICONS.warning));
  });
});
