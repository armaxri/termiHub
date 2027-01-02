import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";
import { t } from "@/i18n/catalog";
import type { MessageId } from "@/i18n/catalog";

/**
 * Toast decline-slot guard (#9110).
 *
 * A toast's `cancel` option is its decline slot: a ghost button before the
 * action that declines the offer and closes the toast ("Not now" beside
 * "Install", #5753). With it, the action becomes the primary button at the
 * right. A button that leads somewhere ("Show", "Show in folder", "Reveal",
 * "Export diagnostics") does not decline anything: it is the toast's `link`
 * under the description. An Undo is an undo offer, raised by `showUndoToast`.
 *
 * So every toast `cancel:` in `app/src/` must carry a
 * `// toast-decline: <reason>` comment on its own line or up to
 * {@link TAG_WINDOW} lines above it, naming one of {@link DECLINES}. A reviewer
 * can check the reason against the button; navigation has no reason to name.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const TOAST_LAYER = join(SRC_DIR, "components", "ui", "Toast");

/** What a decline-slot button may do, and what each one means. */
export const DECLINES = {
  /** It puts an offer off ("Not now"). */
  "not-now": "puts the offer off; it comes back later or lives elsewhere",
  /** It takes the toast away while what it reports goes on ("Hide"). */
  hide: "takes the toast away; what it reports goes on",
  /** It takes back what the toast reports, beside a Retry that leads. */
  undo: "takes back what the toast reports was done, beside a leading Retry",
  /** It ends a run that stopped part-way ("Stop" beside "Continue", #9134). */
  stop: "ends a run part-way; what was not tried stays untried",
  /** It goes on with a run the toast advises stopping ("Continue" beside "Stop", #10182). */
  continue: "goes on against the toast's advice, beside the Stop that leads",
} as const;

/** How many lines above a `cancel:` its tag may sit. */
const TAG_WINDOW = 3;

const CANCEL = /(?:^|[^\w.$'"`])cancel:\s*(.*)$/;
/** A `cancel:` whose value is a function or a handle's cancel, not a toast button. */
const NOT_A_BUTTON = /^(?:\(|async\b|function\b|[\w.]*[cC]ancel\b|settle\b)/;
const TAG = /toast-decline:\s*([a-z-]+)/;

/** Every production `.ts`/`.tsx` file under `app/src/`, tests excluded. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "test" || entry === "__mocks__") continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(entry) && !/\.(test|spec)\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** One toast `cancel:` and the reason tag it carries. */
interface DeclineSite {
  file: string;
  line: number;
  reason: string | null;
}

/** Whether `index` of `line` sits inside a string (an odd number of quotes before it). */
function inString(line: string, index: number): boolean {
  const before = line.slice(0, index);
  return ["`", '"', "'"].some((q) => before.split(q).length % 2 === 0);
}

/** Find the toast `cancel:` buttons of `text` and the reason tag each one carries. */
export function declineSites(file: string, text: string): DeclineSite[] {
  const lines = text.split("\n");
  const sites: DeclineSite[] = [];
  lines.forEach((line, i) => {
    if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
    const match = CANCEL.exec(line);
    if (!match || inString(line, match.index)) return;
    // A value that starts on the next line (`cancel:` then `again && …`).
    const value = match[1].trim() || (lines[i + 1] ?? "").trim();
    if (NOT_A_BUTTON.test(value)) return;
    let reason: string | null = null;
    for (let j = i; j >= Math.max(0, i - TAG_WINDOW); j--) {
      const tag = TAG.exec(lines[j]);
      if (tag) {
        reason = tag[1];
        break;
      }
    }
    sites.push({ file, line: i + 1, reason });
  });
  return sites;
}

/**
 * Toast action-slot guard (#9226).
 *
 * A toast's `action` is the one thing to do: Retry, Undo, Install, Open (the
 * file itself). A button that only takes the user somewhere ("Show", "Show in
 * Finder", "Reveal", "Show in Trash") is the toast's `link`, so one kind of
 * button always has one look. Every `action` object in `app/src/` is read for
 * its label: a literal, a same-file constant, a `t("…")` message or a label
 * helper named for navigation (`showTrashLabel()`, `fileManagerActionLabel()`).
 */

/** A label that leads somewhere: Show…, Reveal…, Go to…, "Open … in …". */
const NAVIGATION_LABEL = /^(?:Show\b|Reveal\b|Go to\b|Open\b.*\bin\b)/;
/** A label expression named for navigation: a helper or a constant. */
const NAVIGATION_HELPER = /^(?:show\w*|reveal\w*|fileManager\w*|SHOW_\w*)(?:\(\))?$/;

/**
 * Actions allowed to lead somewhere, by `file` and label, each with why. An
 * "Open" that opens the file itself (the session log's) is an action and
 * needs no entry: it does not match {@link NAVIGATION_LABEL}.
 */
export const NAVIGATION_ACTION_ALLOWED: Record<string, string> = {};

/** One toast `action` button and its label, resolved where it can be. */
interface ActionSite {
  file: string;
  line: number;
  label: string;
}

/**
 * The expression that starts at `start` in `text`: up to the `,` or `;` that
 * ends it, or the bracket that closes around it, brackets counted.
 */
function expressionAt(text: string, start: number): string {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if ("{([".includes(c)) depth++;
    else if ("})]".includes(c) && --depth < 0) return text.slice(start, i);
    else if (depth === 0 && (c === "," || c === ";")) return text.slice(start, i);
  }
  return text.slice(start);
}

/** The label `expr` reads as: a literal, a same-file constant, a `t()` message, or `expr`. */
function resolveLabel(expr: string, text: string): string {
  const literal = /^(["'`])(.*)\1$/s.exec(expr);
  if (literal) return literal[2];
  const message = /^t\(\s*["']([\w.]+)["']\s*\)$/.exec(expr);
  if (message) {
    try {
      return t(message[1] as MessageId);
    } catch {
      return expr;
    }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
    const constant = new RegExp(`\\bconst\\s+${expr}\\s*(?::[^=]+)?=\\s*(["'\`])(.*?)\\1`).exec(
      text
    );
    if (constant) return constant[2];
  }
  return expr;
}

/**
 * Find the toast `action` buttons of `text`: every `label:` in the value of an
 * `action:` or `const action =` (`{ … }`, or either side of a `? :`).
 */
export function actionSites(file: string, text: string): ActionSite[] {
  const sites: ActionSite[] = [];
  const open = /(?:^|[^\w.$])action\s*(?::|=(?!=))\s*/gm;
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const lineStart = text.lastIndexOf("\n", match.index) + 1;
    const lineText = text.slice(lineStart, text.indexOf("\n", match.index));
    if (/^\s*(\*|\/\/|\/\*)/.test(lineText)) continue;
    if (inString(lineText, match.index - lineStart + match[0].indexOf("action"))) continue;
    const start = match.index + match[0].length;
    const value = expressionAt(text, start);
    const labels = /\blabel:\s*((["'`])(?:(?!\2).)*\2|[^,}\n]+)/gs;
    for (let label = labels.exec(value); label; label = labels.exec(value)) {
      sites.push({
        file,
        line: text.slice(0, start + label.index).split("\n").length,
        label: resolveLabel(label[1].trim(), text),
      });
    }
  }
  return sites;
}

/** Whether `label` (resolved by {@link actionSites}) leads somewhere. */
export function isNavigationLabel(label: string): boolean {
  return NAVIGATION_LABEL.test(label) || NAVIGATION_HELPER.test(label);
}

const files = sourceFiles(SRC_DIR)
  .filter((f) => !f.startsWith(TOAST_LAYER))
  .map((f) => ({ file: relative(SRC_DIR, f).split(sep).join("/"), text: readFileSync(f, "utf8") }));
const sites = files.flatMap(({ file, text }) => declineSites(file, text));

describe("toast decline slot (#9110)", () => {
  it("finds the decline slots it guards", () => {
    expect(sites.length).toBeGreaterThanOrEqual(3);
  });

  it("flags navigation in the decline slot, and passes a tagged decline", () => {
    const navigation = [
      "toast.success(`Saved`, {",
      '  action: { label: "Open", onClick },',
      '  cancel: { label: "Show in folder", onClick },',
      "});",
    ].join("\n");
    expect(declineSites("x.ts", navigation)).toEqual([{ file: "x.ts", line: 3, reason: null }]);
    expect(declineSites("x.ts", "toast.failure({ title, action: undo, cancel: show });")).toEqual([
      { file: "x.ts", line: 1, reason: null },
    ]);
    const decline = [
      "toast.info(`Add to Finder?`, {",
      "  // toast-decline: not-now — puts the offer off",
      '  cancel: { label: "Not now", onClick },',
      "});",
    ].join("\n");
    expect(declineSites("x.ts", decline)).toEqual([{ file: "x.ts", line: 3, reason: "not-now" }]);
  });

  it("does not take a cancel function for a toast button", () => {
    const text = [
      "  cancel: networkPortScanCancel,",
      "  cancel: (index) => stop(index),",
      "  cancel: pending.cancel,",
      "  cancel: settle,",
      "  // cancel: a comment",
      "  log(`cancel: active=${id}`);",
    ].join("\n");
    expect(declineSites("x.ts", text)).toEqual([]);
  });

  it("every toast decline slot names a decline (no navigation in cancel)", () => {
    // No exceptions: the automation run toasts moved out in #9123.
    const offenders = sites
      .filter((s) => s.reason === null || !(s.reason in DECLINES))
      .map((s) => `${s.file}:${s.line} ${s.reason ?? "(no toast-decline tag)"}`);
    expect(
      offenders,
      "A toast's cancel slot is for a real decline. Move navigation to `link`, or tag the " +
        `decline with \`// toast-decline: <${Object.keys(DECLINES).join("|")}>\`.`
    ).toEqual([]);
  });

  it("guards the automation run toasts that once put navigation there (#9123)", () => {
    const guarded = [
      "store/slices/automationRunActions.ts",
      "store/slices/stoppedRunToast.ts",
      "store/slices/runRefusal.ts",
    ];
    expect(
      files
        .filter(({ file }) => guarded.includes(file))
        .map(({ file }) => file)
        .sort()
    ).toEqual([...guarded].sort());
  });

  it("raises Undo only through showUndoToast, the one undo look", () => {
    const own = /label:\s*(?:"Undo"|'Undo'|`Undo`)/;
    const offenders = files
      .filter(({ file }) => file !== "utils/undoableDelete.ts")
      // The partial import's Undo beside its leading Retry (a tagged decline).
      .filter(({ file }) => file !== "store/slices/connectionImportResult.ts")
      .filter(({ text }) => own.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});

describe("toast action slot (#9226)", () => {
  const actions = files.flatMap(({ file, text }) => actionSites(file, text));

  it("finds the action slots it guards", () => {
    expect(actions.length).toBeGreaterThanOrEqual(20);
  });

  it("flags navigation in the action slot, and passes a real action", () => {
    const show = [
      'const SHOW_LABEL = "Show in Keyboard";',
      "toast.success(`Saved`, {",
      '  action: { label: "Show", onClick },',
      "});",
      "toast.info(m, { action: { label: SHOW_LABEL, onClick } });",
      "toast.info(m, { action: { label: revealDownloadLabel(), onClick } });",
      "const action = { label: showTrashLabel(), onClick: showTrash };",
      "toast.info(m, { action: { label: fileManagerActionLabel(), onClick } });",
      "toast.info(m, { action: { label: `Open in ${app}`, onClick } });",
    ].join("\n");
    const flagged = actionSites("x.ts", show).filter((s) => isNavigationLabel(s.label));
    expect(flagged.map((s) => s.line)).toEqual([3, 5, 6, 7, 8, 9]);
    const real = [
      'toast.info(m, { action: { label: "Retry", onClick } });',
      'toast.info(m, { action: { label: "Open", onClick } });',
      'toast.info(m, { action: { label: t("monitor.alert.noResponse"), onClick } });',
      'toast.info(m, { link: { label: "Show", onClick } });',
      '// action: { label: "Show" } in a comment',
    ].join("\n");
    expect(actionSites("x.ts", real).filter((s) => isNavigationLabel(s.label))).toEqual([]);
  });

  it("resolves a t() message to its words", () => {
    const sites = actionSites("x.ts", 'x({ action: { label: t("monitor.alert.down"), onClick } })');
    expect(sites[0].label).toBe(t("monitor.alert.down"));
  });

  it("no toast action leads somewhere (navigation goes in the link)", () => {
    const offenders = actions
      .filter((s) => isNavigationLabel(s.label))
      .filter((s) => !(`${s.file}:${s.label}` in NAVIGATION_ACTION_ALLOWED))
      .map((s) => `${s.file}:${s.line} ${s.label}`);
    expect(
      offenders,
      "A toast's action is the one thing to do (Retry, Undo, Open). A button that leads " +
        "somewhere (Show, Show in Finder, Reveal) is its `link`."
    ).toEqual([]);
  });
});
