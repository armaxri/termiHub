import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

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
} as const;

/**
 * Files whose toasts still put navigation in the decline slot, each with the
 * issue that moves it out. Nothing new goes here.
 */
const KNOWN_NAVIGATION: Record<string, number> = {
  // "History" / "Edit step N": the failed-run toast's link is taken by Show output.
  "store/slices/automationRunActions.ts": 9123,
  // "History" beside "Show <terminal>".
  "store/slices/stoppedRunToast.ts": 9123,
  // "Run on…" beside the blocked terminal's own action.
  "store/slices/runRefusal.ts": 9123,
};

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
    const offenders = sites
      .filter((s) => !(s.file in KNOWN_NAVIGATION))
      .filter((s) => s.reason === null || !(s.reason in DECLINES))
      .map((s) => `${s.file}:${s.line} ${s.reason ?? "(no toast-decline tag)"}`);
    expect(
      offenders,
      "A toast's cancel slot is for a real decline. Move navigation to `link`, or tag the " +
        `decline with \`// toast-decline: <${Object.keys(DECLINES).join("|")}>\`.`
    ).toEqual([]);
  });

  it("keeps the known-navigation list current", () => {
    const stale = Object.keys(KNOWN_NAVIGATION).filter(
      (file) => !sites.some((s) => s.file === file && s.reason === null)
    );
    expect(stale, "These files no longer need an exception: remove them.").toEqual([]);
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
