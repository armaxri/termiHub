// @vitest-environment node
/**
 * One word per row mark (#8146). A sidebar row's mark is a small icon or one
 * muted word ("Off", "Paused", "Offline"); a state that needs a sentence
 * ("Needs a connection", "Waiting for agent") says it in the mark's tooltip.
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
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { t } from "@/i18n/catalog";
import { pluginDotLabel, pluginStatusLabel } from "@/components/Plugins/pluginPresentation";
import { serviceStateLabel } from "@/utils/serviceState";
import { serviceCountLabel } from "@/utils/serviceModel";
import { TREE_ROW_MARK_WORDS } from "./TreeListRow";
import { startsWithWord, wordMark } from "./wordMark";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
/** The file that defines the mark and draws its word. */
const MARK_PRIMITIVE = path.join("components", "Sidebar", "TreeListRow.tsx");

/** Production `.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (name.endsWith(".tsx") && !/\.test\.tsx$/.test(name)) {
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
    ]) {
      expect(files).toContain(known);
    }
  });

  it.each(TREE_ROW_MARK_WORDS.map((id) => [id, t(id)]))("%s is one word (%s)", (_id, word) => {
    expect(word).toMatch(/^\S+$/);
  });

  it("says the unreachable state with the same word in Services and monitors", () => {
    const offline = USERS.filter(({ text }) => text.includes('"treeRow.mark.offline"')).map(
      ({ file }) => path.basename(file)
    );
    expect(offline).toContain("ServiceListItem.tsx");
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

  it("names an offline agent's services by the word their rows show", () => {
    const offline = t("treeRow.mark.offline");
    expect(serviceStateLabel("notReachable")).toBe(offline);
    const models = [{ health: "notKnown", state: "notReachable" }] as const;
    expect(serviceCountLabel("notKnown", models)).toBe(`1 ${offline.toLowerCase()}`);
    expect(t("service.only.notKnown").toLowerCase()).toContain(offline.toLowerCase());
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
