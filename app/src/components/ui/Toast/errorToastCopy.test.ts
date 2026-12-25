import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";
import { t, type MessageId } from "@/i18n/catalog";

/**
 * Error toast copy guard (#6903).
 *
 * Every error toast takes one form (`docs/copy-style.md`, "Error toasts"):
 * the title says what did not happen as "Couldn't <verb> <thing>", and the
 * reason goes in the description. `toast.failure({ title, reason, retry })`
 * builds it. This test fails on an error toast title that
 *
 * - starts "Failed to …" or "Could not …" (`phrasing`), or
 * - carries the raw error, as `${errorMessage(e)}`, `${err}` or the error
 *   itself (`raw-error`), or
 * - cannot be read here (`non-literal`, #6972): the title is a variable or a
 *   call whose text this test cannot see. A string or template literal, a
 *   ternary of them, a same-file `const` holding one and an i18n key
 *   (`t("id")`, `tf("id", …)`) are read; anything else is not. A title
 *   computed from a copy table is fine when a unit test checks every entry of
 *   that table against the rule: list it in {@link CHECKED_TITLES}.
 *
 * The toast calls written before the rule are counted in
 * {@link BASELINE_FILE}, per file. The count must match exactly, so the list
 * only shrinks: fixing a toast means lowering (or deleting) its file's entry,
 * and a new violation fails.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BASELINE_FILE = join(dirname(fileURLToPath(import.meta.url)), "errorToastBaseline.json");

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

/** Index just past the string or template literal starting at `i`. */
function skipLiteral(text: string, i: number): number {
  const quote = text[i];
  let j = i + 1;
  while (j < text.length && text[j] !== quote) {
    if (text[j] === "\\") j += 2;
    else if (quote === "`" && text[j] === "$" && text[j + 1] === "{")
      j = skipExpression(text, j + 2, "}") + 1;
    else j++;
  }
  return j + 1;
}

/**
 * Index of the `,` or closing bracket that ends the expression starting at
 * `i` (brackets, strings and templates inside it are skipped).
 */
function skipExpression(text: string, i: number, close: string): number {
  let depth = 0;
  let j = i;
  while (j < text.length) {
    const c = text[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipLiteral(text, j);
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return j;
      depth--;
    } else if (c === "," && depth === 0 && close !== "}") return j;
    j++;
  }
  return j;
}

/**
 * An error-ish name: the error itself (`e`, `err`, `lastError`), its text
 * (`message`, `errMsg`, `errorText`) or its cause (`reason`, `detail`).
 */
const ERRORISH =
  "(?:e|ex|err|errMsg|errText|errorText|\\w*[Ee]rror|\\w*[Mm]essage|msg|\\w*Msg|reason|detail|details|cause)";
/**
 * A raw error in a title: the error itself, or its text interpolated. Any
 * `${…}` that opens with an error-ish value counts, also behind a property
 * chain or a fallback: `${message}`, `${err.message}`, `${error?.message}`,
 * `${message ?? "Transfer failed"}`. So does any `: ${…}` tail that ends
 * the title, whatever its name (`Cannot move “x”: ${refusal}`): after a colon
 * an interpolated value is the reason, and the reason is the description's
 * (#7098).
 */
const RAW_ERROR = new RegExp(
  [
    "\\b(errorMessage|backendErrorMessage)\\(",
    `\\$\\{\\s*(?:[\\w$]+\\??\\.)*${ERRORISH}\\s*(?:\\}|\\?\\?|\\|\\||\\?\\.|\\.)`,
    "\\bString\\(\\s*(e|err|error)\\s*\\)",
    "^(e|err|error|ex)$",
    "\\+\\s*(e|err|error)\\b",
    ":\\s*\\$\\{[^{}`]*\\}`$",
  ].join("|")
);
/** The phrasings the rule replaces with "Couldn't …". */
const OLD_PHRASING = /^["'`](Failed to|Could not)\b/;

/**
 * Non-literal titles whose text a unit test checks against the rule (#6972),
 * by file, then by the title expression as written. Each entry names its test.
 * An entry no longer found in its file fails, so the list cannot go stale.
 */
export const CHECKED_TITLES: Record<string, Record<string, string>> = {
  "utils/undoableDelete.ts": {
    "opts.failureTitle": "deleteWording.test.ts checks every deleteFailedTitle",
    "opts.alreadyDeleted": "deleteWording.test.ts checks every alreadyDeletedMessage",
  },
  "components/ServicesSidebar/useFileServerActions.ts": {
    'deleteFailedTitle("fileServer", name)': "deleteWording.test.ts checks every deleteFailedTitle",
  },
  "components/UpdateNotification/appUpdateActions.ts": {
    "copy.title": "appUpdateError.test.ts checks every describeAppUpdateError title",
  },
  "components/AgentUpdateBanner/agentUpdateError.ts": {
    "copy.title": "agentUpdateError.test.ts checks every describeAgentUpdateFailure title",
  },
  "components/Settings/ImportMigrationSettings.tsx": {
    "readFailureTitle(selected)": "importFileMessages.test.ts checks readFailureTitle",
    "readFailureTitle(filePath)": "importFileMessages.test.ts checks readFailureTitle",
  },
  "components/Sidebar/FileBrowser.tsx": {
    "failure.title": "fileOpError.test.ts checks every describeFileOpFailure title",
  },
  "hooks/useFileMoveTransfer.ts": {
    "plan.message": "fileDragMove.test.ts checks every planFileDrop refusal message",
  },
  "store/slices/macrosSlice.ts": {
    "summary.message": "macroFanout.test.ts checks every describeMacroFanoutOutcome error title",
  },
  // The one connect / reconnect failure title (#8558).
  "components/ConnectionEditor/ConnectionEditor.tsx": {
    "connectFailureTitle(name)": "failureTitles.test.ts checks connectFailureTitle",
  },
  "components/Sidebar/AgentNode/useAgentConnection.ts": {
    "connectFailureTitle(agent.name)": "failureTitles.test.ts checks connectFailureTitle",
  },
  "hooks/useConnectAgent.ts": {
    "connectFailureTitle(agent.name)": "failureTitles.test.ts checks connectFailureTitle",
  },
  "store/slices/agentsSlice.ts": {
    "reconnectFailureTitle(agentDisplayName(agentId))":
      "failureTitles.test.ts checks reconnectFailureTitle",
  },
  "utils/connectSavedConnection.ts": {
    "connectFailureTitle(connection.name)": "failureTitles.test.ts checks connectFailureTitle",
  },
  "components/ui/Toast/toast.ts": {
    // `toast.failure` hands its own title on; the guard reads it at each call.
    title: "toast.failure's title, read at every toast.failure call",
  },
};

/** Index of the top-level `?` of a ternary in `expr`, or -1. */
function ternaryAt(expr: string, from: number): { q: number; colon: number } | null {
  let depth = 0;
  let q = -1;
  let nested = 0;
  for (let j = from; j < expr.length; j++) {
    const c = expr[j];
    if (c === '"' || c === "'" || c === "`") {
      j = skipLiteral(expr, j) - 1;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (depth === 0 && c === "?") {
      // `?.` and `??` are not a ternary.
      if (expr[j + 1] === "." || expr[j + 1] === "?" || expr[j - 1] === "?") {
        if (expr[j + 1] === "?") j++;
        continue;
      }
      if (q < 0) q = j;
      else nested++;
    } else if (depth === 0 && c === ":" && q >= 0) {
      if (nested === 0) return { q, colon: j };
      nested--;
    }
  }
  return null;
}

/**
 * The literal texts `expr` can take, quoted as written (`"…"`, `` `…` ``), or
 * `null` when it is not something this test can read: see `non-literal` above.
 */
export function titleTexts(expr: string, source: string): string[] | null {
  let e = expr.trim();
  while (e.startsWith("(") && skipExpression(e, 1, ")") === e.length - 1) e = e.slice(1, -1).trim();
  if (e === "") return null;
  if (e[0] === '"' || e[0] === "'" || e[0] === "`") return [e];
  const ternary = ternaryAt(e, 0);
  if (ternary) {
    const yes = titleTexts(e.slice(ternary.q + 1, ternary.colon), source);
    const no = titleTexts(e.slice(ternary.colon + 1), source);
    return yes && no ? [...yes, ...no] : null;
  }
  const key = /^tf?\(\s*["']([\w.-]+)["']\s*[,)]/.exec(e);
  if (key) {
    const text = t(key[1] as MessageId) as string | undefined;
    return text === undefined ? null : [JSON.stringify(text)];
  }
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    const name = e.replace(/\$/g, "\\$");
    const decl = new RegExp(`\\bconst\\s+${name}\\s*(?::[^=]+)?=\\s*`).exec(source);
    if (!decl) return null;
    const start = decl.index + decl[0].length;
    const c = source[start];
    if (c !== '"' && c !== "'" && c !== "`") return null;
    return [source.slice(start, skipLiteral(source, start))];
  }
  return null;
}

/** One error toast title that breaks the rule. */
export interface Violation {
  file: string;
  line: number;
  /** What is wrong with it: the old phrasing, a raw error, an unreadable title. */
  checks: ("phrasing" | "raw-error" | "non-literal")[];
  title: string;
}

/** The title expression of the `toast.failure({ … })` object at `arg`. */
function failureTitle(arg: string): string | null {
  const at = /\btitle\s*:\s*/.exec(arg);
  if (!at) return null;
  const start = at.index + at[0].length;
  return arg.slice(start, skipExpression(arg, start, ")")).trim();
}

/** The error toast titles of `text` that break the rule. */
export function errorToastViolations(
  file: string,
  text: string,
  checked: Record<string, Record<string, string>> = CHECKED_TITLES
): Violation[] {
  const out: Violation[] = [];
  const call = /\btoast\.(error|failure)\(/g;
  for (let m = call.exec(text); m; m = call.exec(text)) {
    const lineStart = text.lastIndexOf("\n", m.index) + 1;
    // A call inside a comment is prose, not a toast.
    if (/^\s*(\*|\/\/)/.test(text.slice(lineStart, m.index))) continue;
    let start = m.index + m[0].length;
    while (/\s/.test(text[start] ?? "")) start++;
    const arg = text.slice(start, skipExpression(text, start, ")")).trim();
    const title = m[1] === "failure" ? failureTitle(arg) : arg;
    if (title === null) continue;
    const line = text.slice(0, m.index).split("\n").length;
    const checks: Violation["checks"] = [];
    const texts = titleTexts(title, text);
    if (texts?.some((literal) => OLD_PHRASING.test(literal))) checks.push("phrasing");
    if (RAW_ERROR.test(title)) checks.push("raw-error");
    if (texts === null && !RAW_ERROR.test(title) && !checked[file]?.[title])
      checks.push("non-literal");
    if (checks.length > 0) out.push({ file, line, checks, title });
  }
  return out;
}

const violations = sourceFiles(SRC_DIR).flatMap((f) =>
  errorToastViolations(relative(SRC_DIR, f).split(sep).join("/"), readFileSync(f, "utf8"))
);

/** Violations per file, sorted by file. */
function countByFile(list: Violation[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of list) counts[v.file] = (counts[v.file] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

describe("error toast copy (#6903)", () => {
  it("finds no new error toast titles that break the rule, and the baseline only shrinks", () => {
    const baseline = JSON.parse(readFileSync(BASELINE_FILE, "utf8")) as Record<string, number>;
    const actual = countByFile(violations);
    const grown = Object.entries(actual)
      .filter(([file, n]) => n > (baseline[file] ?? 0))
      .flatMap(([file]) =>
        violations
          .filter((v) => v.file === file)
          .map((v) => `${v.file}:${v.line} ${v.checks.join("+")}: ${v.title}`)
      );
    expect(
      grown,
      'Use toast.failure({ title: "Couldn\'t <verb> <thing>", reason: err, retry }) — ' +
        "the title names what did not happen, the error goes in `reason` (docs/copy-style.md)"
    ).toEqual([]);
    const shrunk = Object.entries(baseline)
      .filter(([file, n]) => (actual[file] ?? 0) < n)
      .map(([file, n]) => `${file}: ${n} → ${actual[file] ?? 0}`);
    expect(
      shrunk,
      `Fixed error toasts: lower these counts in ${relative(SRC_DIR, BASELINE_FILE)}`
    ).toEqual([]);
  });

  it("flags the old phrasings and raw errors in titles", () => {
    const text = [
      "toast.error(`Failed to stop ${name}: ${errorMessage(err)}`);",
      'toast.error("Could not save");',
      "toast.error(errorMessage(e));",
      "toast.error(`Stop failed: ${err}`, { description: x });",
      'toast.error("Connection failed", { description: errorMessage(err) });',
      "toast.failure({ title: `Couldn't stop ${name}`, reason: err });",
      "toast.failure({ title: `Couldn't stop: ${errorMessage(err)}` });",
      " * toast.error(`Failed to x`)",
    ].join("\n");
    expect(
      errorToastViolations("x.ts", text).map((v) => `${v.line} ${v.checks.join("+")}`)
    ).toEqual(["1 phrasing+raw-error", "2 phrasing", "3 raw-error", "4 raw-error", "7 raw-error"]);
  });

  it("flags any interpolated error-ish value or `: ${…}` tail in a title (#7098)", () => {
    const text = [
      "toast.error(`Download of ${fileName} failed: ${message}`);",
      'toast.error(`${verb} failed: ${message ?? "Transfer failed"}`, { id });',
      "toast.error(`${name} was not trusted: ${err.message}`);",
      "toast.error(`Cannot open: ${gateway.error}`);",
      "toast.failure({ title: `Couldn't save: ${lastError}` });",
      "toast.error(`Couldn't load ${n}: ${errMsg} (try again)`);",
      "toast.error(`Cannot move \u201c${folder.name}\u201d: ${refusal}`);",
      "toast.failure({ title: `Couldn't download \u201c${fileName}\u201d`, reason: message });",
      "toast.failure({ title: `Couldn't ${failedAction(label)}`, reason: error });",
      "toast.error(`Couldn't open ${messages.length} files`);",
    ].join("\n");
    expect(
      errorToastViolations("x.ts", text).map((v) => `${v.line} ${v.checks.join("+")}`)
    ).toEqual([
      "1 raw-error",
      "2 raw-error",
      "3 raw-error",
      "4 raw-error",
      "5 raw-error",
      "6 raw-error",
      "7 raw-error",
    ]);
  });

  it("reads a title that starts on the next line", () => {
    const text = ["toast.error(", "  `Failed to load ${f}`,", "  { description: d }", ");"].join(
      "\n"
    );
    expect(errorToastViolations("x.ts", text)).toEqual([
      { file: "x.ts", line: 1, checks: ["phrasing"], title: "`Failed to load ${f}`" },
    ]);
  });
});

describe("non-literal error toast titles (#6972)", () => {
  it("reads literals, ternaries of them, same-file constants and i18n keys", () => {
    const text = [
      'const SAVE_FAILED = "Could not save";',
      "const OK_TITLE = `Couldn't save`;",
      "toast.error(SAVE_FAILED);",
      "toast.error(OK_TITLE);",
      'toast.error(multi ? "Failed to stop all" : `Couldn\'t stop ${n}`);',
      'toast.error(t("server.editor.saveFailed"));',
      'toast.error(t("credentialReentry.saveFailed"));',
      "toast.error(copy.title, { description: d });",
      "toast.failure({ title: failure.title, reason: err });",
      "toast.error(msg);",
      "toast.error(errorMessage(e));",
      'toast.error(a?.b ?? "x");',
    ].join("\n");
    expect(
      errorToastViolations("x.ts", text).map((v) => `${v.line} ${v.checks.join("+")}`)
    ).toEqual([
      "3 phrasing",
      "5 phrasing",
      "6 phrasing",
      "8 non-literal",
      "9 non-literal",
      "10 non-literal",
      "11 raw-error",
      "12 non-literal",
    ]);
  });

  it("accepts a title a unit test checks, by file and expression", () => {
    const text = "toast.failure({ title: copy.title, reason: r });";
    const checked = { "a.ts": { "copy.title": "a.test.ts" } };
    expect(errorToastViolations("a.ts", text, checked)).toEqual([]);
    expect(errorToastViolations("b.ts", text, checked).map((v) => v.checks)).toEqual([
      ["non-literal"],
    ]);
  });

  it.each(Object.entries(CHECKED_TITLES))(
    "still finds each checked title in %s (no stale entries)",
    (file, titles) => {
      const found = errorToastViolations(file, readFileSync(join(SRC_DIR, file), "utf8"), {})
        .filter((v) => v.checks.includes("non-literal"))
        .map((v) => v.title);
      for (const title of Object.keys(titles)) expect(found).toContain(title);
    }
  );
});

/** With `PRINT_ERROR_TOAST_BASELINE=1`, print the current counts (to lower the baseline). */
if (process.env.PRINT_ERROR_TOAST_BASELINE) {
  console.log(JSON.stringify(countByFile(violations), null, 2));
}
