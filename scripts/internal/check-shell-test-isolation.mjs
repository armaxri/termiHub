#!/usr/bin/env node
// Every test that starts a real shell must start it in a scratch HOME (#6759).
//
// A real bash, zsh, fish, sh or PowerShell started by a test on a developer's
// machine reads that developer's dotfiles and writes to their shell history
// unless HOME, ZDOTDIR, XDG_* and HISTFILE point somewhere else. On 2026-11-10
// a test run wrote 52 lines into a real PowerShell history. The one helper that
// builds the scratch environment is `ScratchShellEnv`
// (crates/core/src/backends/local_shell_scratch_env.rs); this check fails when Rust
// test code starts a real shell without it.
//
// Test code is a test file (`tests.rs`, `*_tests.rs`, `*_test.rs`, anything
// under `tests/`, `test_support/` or `benches/`) or the body of an inline
// `#[cfg(test)]` / `#[cfg(all(test, ...))]` module. In it:
//
//   R1  `LocalShell::new()` / `LocalShell::default()` is not allowed in a
//       function that connects it or returns it (a factory): a real local
//       shell comes from `ScratchShellEnv::local_shell()`, a mock one from
//       `LocalShell::with_spawner(mock)`. A test that only reads the schema
//       or the disconnected state may still build one.
//   R2  A function that uses `NativeLocalShellSpawner` must reference
//       `ScratchShellEnv` / `ScratchShellSpawner` (it completes the
//       `ShellCommand` env with `ScratchShellEnv::complete`).
//   R3  A function that runs `Command::new("<shell>")` (sh, bash, zsh, fish,
//       pwsh, powershell, ...) must reference the helper and pass its
//       `vars()`, unless the call is plainly non-interactive: `sh`/`bash`/
//       `dash`/`ksh` with `"-c"` and no `-i`/`-l`/`--login`/`--rcfile`, a
//       PowerShell with `"-NoProfile"`, a command to run (`-Command`,
//       `-File`, `-EncodedCommand`) or `-NonInteractive`, and no `"-NoExit"`,
//       or `"--version"`. (`zsh -c` still reads `~/.zshenv` and `fish -c`
//       its `config.fish`; a bare `pwsh -NoProfile` is an interactive shell
//       that loads PSReadLine and saves its history.)
//   R4  In a test file that starts local shells through the agent (a
//       `"type": "shell"` / `"type": "local"` session, or a daemon with
//       `TERMIHUB_TYPE_ID` `local`), a function that runs the agent binary
//       must reference the helper: the agent's shells inherit its environment.
//       (`--version` runs start no shell.)
//   R5  A function that references the helper and starts PowerShell (a
//       `"pwsh"` / `"powershell"` / `...\pwsh.exe` literal) must hand the
//       shell the helper's environment (`vars()`, `env_vars_json()`,
//       `complete`, `spawner`, `local_shell`, `ScratchShellSpawner`), or turn
//       history off itself with `-HistorySaveStyle SaveNothing` (#6766). On
//       Windows PSReadLine finds its history through the `AppData` known
//       folder, which a scratch `HOME` alone does not move; only the helper's
//       `PSModulePath` (its PSReadLine shim) does.
//
// ALLOWED lists the documented exceptions by file, function and rule. An
// entry that no longer matches fails too, so the list only shrinks.
//
// Usage: node scripts/internal/check-shell-test-isolation.mjs [--root <repo-dir>]
// The pure helpers are exported for unit testing
// (check-shell-test-isolation.test.mjs), which also runs the check against the
// real repo so CI enforces it.

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { isMainModule } from "./is-main-module.mjs";
import { isTestFile, listRustFiles, stripCommentsAndStrings } from "./check-no-cfg-test.mjs";

/** Repository root, derived from this file's location (scripts/internal/). */
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Identifiers that show a function uses the shared helper. */
const HELPER_RE = /\bScratchShell(?:Env|Spawner)\b/;

/**
 * Calls that hand a shell the helper's whole environment, `PSModulePath`
 * included (R5), rather than only reading a path such as `home()`.
 */
const HELPER_ENV_RE =
  /\.\s*(?:vars|env_vars_json|complete|complete_with|spawner|spawner_over|local_shell)\s*\(|\bScratchShellSpawner\b/;

/**
 * A string literal naming PowerShell as a program or a shell kind (R5). Case
 * matters: shell kinds and program names are lowercase, while `"PowerShell"`
 * is a folder name (`Documents\PowerShell\Modules`).
 */
const POWERSHELL_LITERAL_RE = /"(?:[^"\n]*[\\/])?(?:pwsh|powershell)(?:\.exe)?"/;

/** PowerShell arguments that run a command and exit instead of a prompt (R3). */
const POWERSHELL_RUN_ARGS = new Set([
  "-command",
  "-c",
  "-file",
  "-f",
  "-encodedcommand",
  "-ec",
  "-noninteractive",
]);

/** Shell programs R3 recognises (basename, lowercase, without `.exe`). */
export const SHELLS = new Set([
  "sh",
  "bash",
  "dash",
  "ksh",
  "mksh",
  "zsh",
  "fish",
  "tcsh",
  "csh",
  "pwsh",
  "powershell",
  "nu",
  "xonsh",
]);

/** POSIX shells whose `-c` run reads no rc file and keeps no history. */
const POSIX_C_SHELLS = new Set(["sh", "bash", "dash", "ksh", "mksh"]);

/**
 * Documented exceptions: real-shell starts in test code that do not use the
 * helper, each with the reason it cannot reach the user's files.
 */
export const ALLOWED = [
  {
    file: "crates/core/src/backends/docker/transfer.rs",
    fn: "truncate_script_shortens_the_file_with_truncate_or_dd",
    rule: "R3",
    reason:
      "a `/bin/sh -c` script from `truncate_argv`, run with `env_clear()` and its own " +
      "temporary HOME; the docker feature builds without the local-shell helper",
  },
  {
    file: "crates/core/tests/resize_input_repro.rs",
    fn: "measure",
    rule: "R2",
    reason:
      "Windows-only #6078 measurement (an integration test, outside the crate's " +
      "test-support feature): bash --noprofile --norc, pwsh -NoProfile with " +
      "SaveNothing history, its own scratch HOME/XDG_*/HISTFILE in `setup`",
  },
  {
    file: "crates/core/tests/sideloaded_conpty.rs",
    fn: "sideloaded_conpty_passes_sixel_and_answers_startup_queries",
    rule: "R2",
    reason: "runs this test binary itself on the ConPTY, not a shell",
  },
  {
    file: "crates/core/tests/local_shell_ctrl_c.rs",
    fn: "ctrl_c_interrupts_a_conpty_child_when_the_app_ignores_ctrl_c",
    rule: "R2",
    reason: "runs ping.exe on the ConPTY, not a shell",
  },
  {
    file: "crates/core/tests/local_shell_hidden_input.rs",
    fn: "a_program_reading_with_echo_off_is_seen_on_the_pty",
    rule: "R2",
    reason: "runs a `/bin/sh -c` script, which reads no rc file and keeps no history",
  },
];

/**
 * The `[start, end)` offsets of every inline test-only module body.
 *
 * @param {string} code - source with comments and strings blanked.
 * @returns {Array<[number, number]>}
 */
export function testModuleRanges(code) {
  const ranges = [];
  const re =
    /#\[\s*cfg\s*\(([^\]]*)\)\s*\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const predicate = m[1];
    if (!/\btest\b/.test(predicate) || /\bnot\s*\(\s*test\s*\)/.test(predicate)) continue;
    ranges.push([m.index, matchBrace(code, m.index + m[0].length)]);
  }
  return ranges;
}

/** The offset just past the `}` closing the block whose `{` ends before `start`. */
function matchBrace(code, start) {
  let depth = 1;
  let j = start;
  while (j < code.length && depth > 0) {
    if (code[j] === "{") depth++;
    else if (code[j] === "}") depth--;
    j++;
  }
  return j;
}

/**
 * Every function with a body: its name and `[start, end)` from `fn` to the
 * closing brace (the signature counts, so a parameter typed with the helper
 * does too).
 *
 * @param {string} code - source with comments and strings blanked.
 * @returns {Array<{name: string, start: number, end: number}>}
 */
export function functionRanges(code) {
  const fns = [];
  const re = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    let j = m.index + m[0].length;
    let depth = 0;
    while (j < code.length) {
      const c = code[j];
      if (c === "(" || c === "<" || c === "[") depth++;
      else if (c === ")" || c === ">" || c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === "{" || c === ";")) break;
      j++;
    }
    if (code[j] !== "{") continue;
    fns.push({ name: m[1], start: m.index, end: matchBrace(code, j + 1) });
  }
  return fns;
}

/** The innermost function containing `offset`, or null. */
function enclosing(fns, offset) {
  let best = null;
  for (const f of fns) {
    if (f.start <= offset && offset < f.end && (!best || f.start > best.start)) best = f;
  }
  return best;
}

/** The offset of the `;` (or block end) that ends the statement at `start`. */
function statementEnd(code, start) {
  let depth = 0;
  for (let j = start; j < code.length; j++) {
    const c = code[j];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return j;
      depth--;
    } else if (c === ";" && depth === 0) return j;
  }
  return code.length;
}

/**
 * The original text of the statement holding the call at `start`, plus the
 * statements right after it that go on configuring the same binding
 * (`let mut c = Command::new("sh"); c.arg("-c");`).
 *
 * @param {string} text - the original source.
 * @param {string} code - the same source, comments and strings blanked.
 * @param {number} start
 * @returns {string}
 */
export function callStatement(text, code, start) {
  let end = statementEnd(code, start);
  const lineStart = code.lastIndexOf("\n", start) + 1;
  const binding = /\blet\s+(?:mut\s+)?([A-Za-z_][A-Za-z0-9_]*)\b[^;]*$/.exec(
    code.slice(lineStart, start)
  );
  if (binding) {
    const next = new RegExp(`^\\s*(?:#\\[[^\\]]*\\]\\s*)*${binding[1]}\\s*\\.`);
    while (end < code.length && code[end] === ";" && next.test(code.slice(end + 1, end + 200))) {
      end = statementEnd(code, end + 1);
    }
  }
  return text.slice(start, end);
}

/**
 * The shell a `Command::new(` call at `open` (offset just past the paren)
 * starts, when its program is a string literal naming one.
 *
 * @param {string} text - the original source.
 * @param {number} open
 * @returns {string | null}
 */
export function shellProgram(text, open) {
  const m = /^\s*&?r?#*"([^"]*)"/.exec(text.slice(open, open + 300));
  if (!m) return null;
  const base = m[1]
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.exe$/, "");
  return SHELLS.has(base) ? base : null;
}

/**
 * Whether a shell call's statement is plainly non-interactive (see R3).
 *
 * @param {string} shell
 * @param {string} statement - the original statement text.
 * @returns {boolean}
 */
export function isNonInteractive(shell, statement) {
  const args = [...statement.matchAll(/"([^"\n]*)"/g)].map((a) => a[1]);
  if (args.includes("--version") || args.includes("-Version")) return true;
  if (POSIX_C_SHELLS.has(shell)) {
    const interactive = args.some(
      (a) =>
        a === "-i" ||
        a === "-l" ||
        a === "--login" ||
        a === "--rcfile" ||
        /^-[a-z]*[il][a-z]*c$/.test(a)
    );
    return args.includes("-c") && !interactive;
  }
  if (shell === "pwsh" || shell === "powershell") {
    const lower = args.map((a) => a.toLowerCase());
    return (
      lower.includes("-noprofile") &&
      lower.some((a) => POWERSHELL_RUN_ARGS.has(a)) &&
      !lower.includes("-noexit")
    );
  }
  return false;
}

/**
 * Whether a function can start the shell it builds: it calls `.connect(` or
 * returns a connection (`-> LocalShell`, `-> Box<dyn ConnectionType>`), or
 * builds it in a top-level statement-less body such as a factory.
 *
 * @param {string} code - source with comments and strings blanked.
 * @param {{start: number, end: number} | null} f
 * @returns {boolean}
 */
function startsOrHandsOut(code, f) {
  if (f === null) return true;
  const body = code.slice(f.start, f.end);
  const signature = body.slice(0, body.indexOf("{"));
  return (
    /\.\s*connect\s*\(/.test(body) || /->[^{]*\b(?:LocalShell|ConnectionType)\b/.test(signature)
  );
}

/** Whether a test file drives local shells through the agent (R4). */
export function startsAgentShells(text) {
  return (
    /"type"\s*:\s*"(?:shell|local)"/.test(text) || /"TERMIHUB_TYPE_ID"\s*,\s*"local"/.test(text)
  );
}

/**
 * Every real-shell start in `text` that does not use the helper.
 *
 * @param {string} text - the Rust source.
 * @param {boolean} wholeFileIsTest - whether the file is a test file.
 * @returns {Array<{line: number, fn: string | null, rule: string, message: string}>}
 */
export function findUnisolated(text, wholeFileIsTest) {
  // Cheap pre-filters: most files start no process and hold no test module.
  if (!/LocalShell|Command::new|ScratchShell/.test(text)) return [];
  if (!wholeFileIsTest && !/cfg\s*\([^\]]*\btest\b/.test(text)) return [];
  const code = stripCommentsAndStrings(text);
  const modules = wholeFileIsTest ? [[0, code.length]] : testModuleRanges(code);
  if (modules.length === 0) return [];
  const inTest = (offset) => modules.some(([s, e]) => offset >= s && offset < e);
  const fns = functionRanges(code);
  const usesHelper = (f) => f !== null && HELPER_RE.test(code.slice(f.start, f.end));
  const lineOf = (offset) => code.slice(0, offset).split("\n").length;
  const hits = [];
  const add = (offset, rule, message) => {
    const f = enclosing(fns, offset);
    hits.push({ line: lineOf(offset), fn: f ? f.name : null, rule, message });
  };

  for (const m of code.matchAll(
    /\bLocalShell\s*(?:::\s*<[^>]*>\s*)?::\s*(new|default)\s*\(|<\s*LocalShell\s*>\s*::\s*default\s*\(/g
  )) {
    if (!inTest(m.index)) continue;
    if (!startsOrHandsOut(code, enclosing(fns, m.index))) continue;
    add(
      m.index,
      "R1",
      "`LocalShell::new()`/`default()` in a test — use `ScratchShellEnv::new().local_shell()` " +
        "(or `LocalShell::with_spawner(mock)`)"
    );
  }

  for (const m of code.matchAll(/\bNativeLocalShellSpawner\b/g)) {
    if (!inTest(m.index)) continue;
    const f = enclosing(fns, m.index);
    if (f === null || usesHelper(f)) continue;
    add(
      m.index,
      "R2",
      "`NativeLocalShellSpawner` without the scratch env — use `ScratchShellEnv::spawner()` " +
        "or `ScratchShellEnv::complete` on the command's env"
    );
  }

  for (const m of code.matchAll(/\bCommand::new\s*\(/g)) {
    if (!inTest(m.index)) continue;
    const open = m.index + m[0].length;
    const shell = shellProgram(text, open);
    if (shell === null) continue;
    const f = enclosing(fns, m.index);
    if (usesHelper(f)) continue;
    const statement = callStatement(text, code, m.index);
    if (isNonInteractive(shell, statement)) continue;
    add(
      m.index,
      "R3",
      `\`Command::new("${shell}")\` without the scratch env — pass \`ScratchShellEnv::vars()\``
    );
  }

  for (const f of fns) {
    if (!inTest(f.start) || !HELPER_RE.test(code.slice(f.start, f.end))) continue;
    if (HELPER_ENV_RE.test(code.slice(f.start, f.end))) continue;
    const original = text.slice(f.start, f.end);
    const literal = POWERSHELL_LITERAL_RE.exec(original);
    if (literal === null || /\bSaveNothing\b/.test(original)) continue;
    // Report the innermost function only: an outer one holds the same text.
    if (fns.some((g) => g !== f && g.start > f.start && g.end <= f.end)) continue;
    add(
      f.start + literal.index,
      "R5",
      "PowerShell started with only part of the scratch env — pass `ScratchShellEnv::vars()` " +
        "(its `PSModulePath` keeps PSReadLine history out of the profile on Windows) or " +
        "`-HistorySaveStyle SaveNothing`"
    );
  }

  if (startsAgentShells(text)) {
    for (const m of code.matchAll(/\bCommand::new\s*\(/g)) {
      if (!inTest(m.index)) continue;
      const open = m.index + m[0].length;
      const arg = text.slice(open, matchParen(code, open));
      if (!/agent/i.test(arg)) continue;
      if (callStatement(text, code, m.index).includes('"--version"')) continue;
      const f = enclosing(fns, m.index);
      if (usesHelper(f)) continue;
      add(
        m.index,
        "R4",
        "agent binary started without the scratch env, in a file that opens local shells " +
          "through it — pass `ScratchShellEnv::vars()`"
      );
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}

/** The offset of the `)` closing the call whose `(` ends before `start`. */
function matchParen(code, start) {
  let depth = 1;
  let j = start;
  while (j < code.length && depth > 0) {
    if (code[j] === "(") depth++;
    else if (code[j] === ")") depth--;
    j++;
  }
  return j - 1;
}

/**
 * Check every Rust file of the repo at `root`.
 *
 * @param {string} root
 * @param {typeof ALLOWED} [allowed]
 * @returns {{problems: string[], scanned: number}}
 */
export function checkRepo(root, allowed = ALLOWED) {
  const problems = [];
  const used = new Set();
  const files = listRustFiles(root);
  for (const rel of files) {
    const hits = findUnisolated(readFileSync(path.join(root, rel), "utf8"), isTestFile(rel));
    for (const hit of hits) {
      const entry = allowed.findIndex(
        (a) => a.file === rel && a.fn === hit.fn && a.rule === hit.rule
      );
      if (entry !== -1) {
        used.add(entry);
        continue;
      }
      problems.push(
        `${rel}:${hit.line}: ${hit.rule} ${hit.message}` + (hit.fn ? ` (fn ${hit.fn})` : "")
      );
    }
  }
  allowed.forEach((a, i) => {
    if (!used.has(i)) {
      problems.push(
        `stale allow-list entry ${a.file} (fn ${a.fn}, ${a.rule}): no unisolated shell start ` +
          "there any more — remove it from ALLOWED"
      );
    }
  });
  if (files.length === 0) problems.push("no Rust source files found");
  return { problems, scanned: files.length };
}

// CLI mode.
if (isMainModule(import.meta.url)) {
  const rootFlag = process.argv.indexOf("--root");
  const root = rootFlag !== -1 ? path.resolve(process.argv[rootFlag + 1]) : DEFAULT_ROOT;
  const { problems, scanned } = checkRepo(root);
  if (problems.length > 0) {
    console.error(
      "A test starts a real shell outside the scratch HOME " +
        "(see scripts/internal/check-shell-test-isolation.mjs, #6759):"
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `Every real-shell test start in ${scanned} Rust file(s) uses ScratchShellEnv, ` +
      `outside the ${ALLOWED.length} documented exception(s).`
  );
}
