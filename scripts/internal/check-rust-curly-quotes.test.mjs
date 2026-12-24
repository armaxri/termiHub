import { afterEach, describe, it, expect } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import path from "path";
import { checkRepo, findStraightQuoted, stringLiterals } from "./check-rust-curly-quotes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("stringLiterals", () => {
  it("names the enclosing macro and skips raw strings and chars", () => {
    const src = [
      'let a = format!("x {y}");',
      'tracing::warn!("w");',
      'let c = \'"\';',
      'let r = r#"{"k": "{v}"}"#;',
      '#[error("e {0}")]',
      'let p = "plain";',
    ].join("\n");
    expect(stringLiterals(src).map((l) => [l.source, l.macro])).toEqual([
      ['"x {y}"', "format"],
      ['"w"', "warn"],
      ['"e {0}"', "#[error]"],
      ['"plain"', null],
    ]);
  });
});

describe("findStraightQuoted", () => {
  it("finds straight-quoted placeholders in messages", () => {
    const src = [
      "fn a(port: &str) -> String {",
      "    format!(\"Serial port '{port}' not found\")",
      "}",
      'fn b(n: &str) -> String { format!("Workspace \\"{n}\\" is gone") }',
      "fn c(h: &str, p: u16) -> String { format!(\"bad address '{h}:{p}'\") }",
      "#[derive(Error)]",
      "enum E { #[error(\"Tool '{0}' was cancelled\")] Cancelled(String) }",
    ].join("\n");
    expect(findStraightQuoted(src).map((h) => [h.line, h.quoted])).toEqual([
      [2, "'{port}'"],
      [4, '\\"{n}\\"'],
      [5, "'{h}:{p}'"],
      [7, "'{0}'"],
    ]);
  });

  it("ignores curly quotes, log and assert macros, comments and test modules", () => {
    const src = [
      'fn a(p: &str) -> String { format!("Serial port “{p}” not found") }',
      "fn b(p: &str) { tracing::warn!(\"port '{p}' gone\"); }",
      "fn c(p: &str) { assert!(p.is_empty(), \"port '{p}'\"); }",
      "// format!(\"port '{p}'\")",
      "fn d() -> String { format!(\"literal '{{x}}' braces\") }",
      "#[cfg(test)]",
      "mod tests {",
      "    fn t(p: &str) -> String { format!(\"port '{p}'\") }",
      "}",
    ].join("\n");
    expect(findStraightQuoted(src)).toEqual([]);
  });
});

describe("checkRepo", () => {
  let dir;
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  const repo = (files) => {
    dir = mkdtempSync(path.join(tmpdir(), "rust-curly-quotes-"));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const allowed = [
    { file: "crates/core/src/shell.rs", match: "cd ", reason: "shell" },
    { file: "crates/core/src/json.rs", reason: "JSON" },
  ];

  it("passes allow-listed literals, test files and unscanned trees", () => {
    const root = repo({
      "crates/core/src/shell.rs": "fn a(p: &str) -> String { format!(\"cd '{p}'\") }",
      "crates/core/src/json.rs": 'fn b(v: &str) -> String { format!("\\"{v}\\"") }',
      "crates/core/src/shell_tests.rs": "fn c(p: &str) -> String { format!(\"x '{p}'\") }",
      "examples/plugins/x/src/lib.rs": "fn d(p: &str) -> String { format!(\"x '{p}'\") }",
    });
    expect(checkRepo(root, allowed).problems).toEqual([]);
  });

  it("fails on a new straight-quoted name and on a stale allow-list entry", () => {
    const root = repo({
      "crates/core/src/shell.rs": "fn a(p: &str) -> String {\n    format!(\"open '{p}'\")\n}",
      "crates/core/src/json.rs": "fn b() {}",
    });
    const { problems } = checkRepo(root, allowed);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/^crates\/core\/src\/shell\.rs:2: '\{p\}' straight-quotes a name/);
    expect(problems[1]).toMatch(/stale allow-list entry crates\/core\/src\/shell\.rs \(cd \)/);
    expect(problems[2]).toMatch(/stale allow-list entry crates\/core\/src\/json\.rs/);
  });

  it("the real repo quotes names in user-facing Rust strings with curly quotes", () => {
    expect(checkRepo(ROOT).problems).toEqual([]);
  });
});
