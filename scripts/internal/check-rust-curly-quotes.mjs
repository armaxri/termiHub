#!/usr/bin/env node
// User-facing Rust messages quote names with curly quotes (#8484).
//
// termiHub's copy style puts a name the user typed or picked in typographic
// quotes: “name”. Backend errors reach the UI verbatim (a failed connect, a
// rejected import, a refused restore), so the Rust side follows the same rule
// through one helper, `termihub_core::util::quote_name::quote_name()`.
//
// The check scans the non-test Rust sources of the desktop app, the core crate
// and the agent, and fails on a string literal that wraps a format
// placeholder in straight quotes: `'{name}'`, `\"{name}\"`, `'{host}:{port}'`.
// Not scanned:
//
//   - test files (`tests.rs`, `*_tests.rs`, `tests/`, ...) and the bodies of
//     inline `#[cfg(test)] mod ... { }` blocks;
//   - the arguments of log, print, assert and panic macros (`tracing::warn!`,
//     `println!`, `assert!`, ...): they are for developers, not the UI;
//   - raw strings (`r"..."`, `r#"..."#`): they hold JSON, scripts and other
//     machine text.
//
// ALLOWED lists the literals that keep straight quotes on purpose — shell,
// PowerShell, JSON, CSS, HTTP and other machine syntax, and internal protocol
// errors that never reach a person — each by file and a fragment of the
// literal, or a whole file. An entry that no longer matches fails too, so the
// list shrinks with the code.
//
// Usage: node scripts/internal/check-rust-curly-quotes.mjs [--root <repo-dir>]
// The pure helpers are exported for unit testing
// (check-rust-curly-quotes.test.mjs), which also runs the check against the
// real repo so CI enforces it.

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import { isMainModule } from "./is-main-module.mjs";
import {
  isTestFile,
  listRustFiles,
  stripCommentsAndStrings,
  testModuleRanges,
} from "./check-no-cfg-test.mjs";

/** Repository root, derived from this file's location (scripts/internal/). */
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Source trees whose messages can reach the UI. */
export const SCANNED_DIRS = ["app/src-tauri/src", "crates/core/src", "crates/agent/src"];

/** Macros whose string arguments are for developers, not the UI. */
const DEVELOPER_MACRO =
  /^(?:trace|debug|info|warn|error|println|print|eprintln|eprint|panic|unreachable|todo|unimplemented|assert\w*|debug_assert\w*)$/;

/**
 * Documented exceptions. `match` is a fragment of the literal's source text;
 * without it the whole file is exempt.
 */
export const ALLOWED = [
  // ── Shell, PowerShell, cmd and installer syntax ────────────────────────────
  { file: "app/src-tauri/src/terminal/agent_install.rs", reason: "POSIX shell commands" },
  { file: "app/src-tauri/src/terminal/agent_setup.rs", reason: "POSIX shell script" },
  { file: "app/src-tauri/src/terminal/agent_setup_windows.rs", reason: "cmd `echo` line" },
  { file: "app/src-tauri/src/terminal/agent_deploy_fake_host.rs", reason: "fake coreutils output" },
  { file: "app/src-tauri/src/terminal/backend.rs", match: "cmd /c", reason: "cmd command line" },
  { file: "app/src-tauri/src/utils/installer_identity.rs", reason: "msiexec property syntax" },
  { file: "crates/core/src/backends/ssh/remote_shell.rs", reason: "shell quoting and env lines" },
  { file: "crates/core/src/backends/ssh/sftp_ops.rs", reason: "sudo/sh command lines" },
  // ── JSON, CSS, HTTP, sandbox profiles and other machine text ───────────────
  { file: "app/src-tauri/src/plugin_protocol.rs", reason: "JSON string fallback" },
  {
    file: "app/src-tauri/src/commands/mobaxterm_import/appearance.rs",
    match: "monospace",
    reason: "CSS font-family list",
  },
  {
    file: "app/src-tauri/src/commands/mobaxterm_import/global_appearance.rs",
    match: "monospace",
    reason: "CSS font-family list",
  },
  { file: "crates/core/src/embedded_servers/http_server.rs", reason: "HTTP `realm=` header" },
  { file: "crates/core/src/diagnostics/redact.rs", reason: "regex replacement keeping quotes" },
  { file: "crates/core/src/backends/ftp/mock_server.rs", reason: "FTP protocol reply" },
  { file: "app/src-tauri/src/spawn/registry.rs", reason: "command-line placeholder quoting" },
  {
    file: "crates/core/src/plugin/abi_check.rs",
    reason: "quotes a JSON `apiVersion` value the plugin author types",
  },
  {
    file: "crates/core/src/plugin/pack.rs",
    reason: "quotes a JSON `apiVersion` value the plugin author types",
  },
  // ── Developer tooling and test support compiled into the crate ─────────────
  { file: "crates/core/src/test_fixtures.rs", reason: "dev.local.json diagnostics for tests" },
  {
    file: "app/src-tauri/src/terminal/agent_manager/windows_ssh_host_tests/setup_outcome.rs",
    reason: "test-only PowerShell commands",
  },
  // ── Internal protocol errors that never reach a person ─────────────────────
  {
    file: "app/src-tauri/src/projection/helpers.rs",
    reason: "intent payload key names (bad_payload)",
  },
  { file: "app/src-tauri/src/projection/mod.rs", reason: "intent kinds and RFC 6902 ops" },
  { file: "app/src-tauri/src/projection/identity.rs", reason: "IPC principal ids" },
  { file: "app/src-tauri/src/agents_projection/projection.rs", reason: "payload key names" },
  { file: "app/src-tauri/src/broadcast_projection/projection.rs", reason: "payload key names" },
  { file: "app/src-tauri/src/layout/projection.rs", reason: "payload key names" },
  { file: "app/src-tauri/src/restore_cohort_projection/projection.rs", reason: "payload keys" },
  { file: "app/src-tauri/src/settings_projection/projection.rs", reason: "payload key names" },
  { file: "app/src-tauri/src/system_monitor_projection/projection.rs", reason: "payload keys" },
  { file: "app/src-tauri/src/transfers_projection/projection.rs", reason: "payload key names" },
  { file: "app/src-tauri/src/workflow_projection/projection.rs", reason: "payload and intents" },
  { file: "crates/agent/src/network/streaming.rs", reason: "frontend-generated run ids" },
  {
    file: "app/src-tauri/src/connection/plugin_type_ids.rs",
    match: "connection \\\"",
    reason: "names the record in a log line only",
  },
  {
    file: "app/src-tauri/src/workspace/storage.rs",
    reason: "names the record in a log line only",
  },
  {
    file: "app/src-tauri/src/session_history/storage.rs",
    reason: "names the record in a log line only",
  },
  // ── Pending in another change ──────────────────────────────────────────────
  {
    file: "app/src-tauri/src/session/graphical_manager.rs",
    match: "is not a graphical remote-desktop type",
    reason: "left to the RDP redirect change (#8489); follow-up in #8484",
  },
];

/**
 * Every string literal of `text` with the name of the macro (or attribute)
 * it is an argument of, if any. Raw strings are skipped.
 *
 * @param {string} text - the Rust source.
 * @returns {Array<{start: number, end: number, source: string, macro: string | null}>}
 */
export function stringLiterals(text) {
  const literals = [];
  const stack = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
    } else if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < text.length && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
    } else if (
      c === "r" &&
      /^r#*"/.test(text.slice(i, i + 258)) &&
      (!/\w/.test(text[i - 1] ?? "") || (text[i - 1] === "b" && !/\w/.test(text[i - 2] ?? "")))
    ) {
      const hashes = /^r(#*)"/.exec(text.slice(i))[1];
      const close = `"${hashes}`;
      const end = text.indexOf(close, i + 2 + hashes.length);
      i = end === -1 ? text.length : end + close.length;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      literals.push({
        start: i,
        end: j + 1,
        source: text.slice(i, j + 1),
        macro: stack.length > 0 ? stack[stack.length - 1] : null,
      });
      i = j + 1;
    } else if (c === "'" && /^'(?:\\u\{[0-9a-fA-F]+\}|\\.|[^\\'\n])'/.test(text.slice(i, i + 12))) {
      i += /^'(?:\\u\{[0-9a-fA-F]+\}|\\.|[^\\'\n])'/.exec(text.slice(i))[0].length;
    } else if (c === "(" || c === "[" || c === "{") {
      const head = /([A-Za-z_][\w:]*)(!?)\s*$/.exec(text.slice(Math.max(0, i - 80), i));
      let name = null;
      if (c === "(" && head && head[2] === "!") name = head[1].split("::").pop();
      else if (c === "(" && head && head[1] === "error" && /#\[\s*$/.test(text.slice(0, i - 5)))
        name = "#[error]";
      stack.push(name);
      i++;
    } else if (c === ")" || c === "]" || c === "}") {
      stack.pop();
      i++;
    } else {
      i++;
    }
  }
  return literals;
}

/** A format placeholder wrapped in straight quotes, inside one literal's source. */
const STRAIGHT_QUOTED =
  /\\"[^"\\\s]*(?<!\{)\{[\w.:?#]*\}[^"\\\s]*\\"|'[^'\s]*(?<!\{)\{[\w.:?#]*\}[^'\s]*'/;

/**
 * Every literal of `text` that straight-quotes a placeholder, outside test
 * modules and developer macros.
 *
 * @param {string} text - the Rust source.
 * @returns {Array<{line: number, source: string, quoted: string}>}
 */
export function findStraightQuoted(text) {
  const ranges = testModuleRanges(stripCommentsAndStrings(text));
  const hits = [];
  for (const lit of stringLiterals(text)) {
    if (lit.macro && DEVELOPER_MACRO.test(lit.macro)) continue;
    const m = STRAIGHT_QUOTED.exec(lit.source);
    if (!m) continue;
    if (ranges.some(([s, e]) => lit.start >= s && lit.start < e)) continue;
    const offset = lit.start + m.index;
    hits.push({
      line: text.slice(0, offset).split("\n").length,
      source: lit.source,
      quoted: m[0],
    });
  }
  return hits;
}

/**
 * Check the scanned trees of the repo at `root`.
 *
 * @param {string} root
 * @param {typeof ALLOWED} [allowed]
 * @returns {{problems: string[], scanned: number}}
 */
export function checkRepo(root, allowed = ALLOWED) {
  const problems = [];
  const used = new Set();
  const files = listRustFiles(root).filter(
    (rel) => SCANNED_DIRS.some((d) => rel.startsWith(`${d}/`)) && !isTestFile(rel)
  );
  for (const rel of files) {
    for (const hit of findStraightQuoted(readFileSync(path.join(root, rel), "utf8"))) {
      const entry = allowed.findIndex(
        (a) => a.file === rel && (a.match === undefined || hit.source.includes(a.match))
      );
      if (entry !== -1) {
        used.add(entry);
        continue;
      }
      problems.push(
        `${rel}:${hit.line}: ${hit.quoted} straight-quotes a name — use ` +
          "termihub_core::util::quote_name::quote_name() (#8484)"
      );
    }
  }
  allowed.forEach((a, i) => {
    if (!used.has(i)) {
      problems.push(
        `stale allow-list entry ${a.file}` +
          (a.match === undefined ? "" : ` (${a.match})`) +
          ": nothing there straight-quotes a placeholder any more — remove it from ALLOWED"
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
      "Straight-quoted names in user-facing Rust strings " +
        "(see scripts/internal/check-rust-curly-quotes.mjs):"
    );
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `No straight-quoted names in ${scanned} non-test Rust file(s) outside the ` +
      `${ALLOWED.length} documented exception(s).`
  );
}
