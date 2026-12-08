import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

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
 *   itself (`raw-error`).
 *
 * The toast calls written before the rule are counted in
 * {@link BASELINE_FILE}, per file. The count must match exactly, so the list
 * only shrinks: fixing a toast means lowering (or deleting) its file's entry,
 * and a new violation fails.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BASELINE_FILE = join(dirname(fileURLToPath(import.meta.url)), "errorToastBaseline.json");

/** Every production `.ts`/`.tsx` file under `src/`, tests excluded. */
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

/** A raw error in a title: the error itself, or its message interpolated. */
const RAW_ERROR =
  /\b(errorMessage|backendErrorMessage)\(|\$\{\s*(e|err|error|ex|reason)\s*\}|\bString\(\s*(e|err|error)\s*\)|^(e|err|error|ex)$|\+\s*(e|err|error)\b/;
/** The phrasings the rule replaces with "Couldn't …". */
const OLD_PHRASING = /^["'`](Failed to|Could not)\b/;

/** One error toast title that breaks the rule. */
export interface Violation {
  file: string;
  line: number;
  /** What is wrong with it: the old phrasing, a raw error, or both. */
  checks: ("phrasing" | "raw-error")[];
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
export function errorToastViolations(file: string, text: string): Violation[] {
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
    if (OLD_PHRASING.test(title)) checks.push("phrasing");
    if (RAW_ERROR.test(title)) checks.push("raw-error");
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

  it("reads a title that starts on the next line", () => {
    const text = ["toast.error(", "  `Failed to load ${f}`,", "  { description: d }", ");"].join(
      "\n"
    );
    expect(errorToastViolations("x.ts", text)).toEqual([
      { file: "x.ts", line: 1, checks: ["phrasing"], title: "`Failed to load ${f}`" },
    ]);
  });
});

/** With `PRINT_ERROR_TOAST_BASELINE=1`, print the current counts (to lower the baseline). */
if (process.env.PRINT_ERROR_TOAST_BASELINE) {
  console.log(JSON.stringify(countByFile(violations), null, 2));
}
