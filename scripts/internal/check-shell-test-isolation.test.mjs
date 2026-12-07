import { describe, it, expect } from "vitest";
import { fileURLToPath } from "url";
import path from "path";
import {
  ALLOWED,
  callStatement,
  checkRepo,
  findUnisolated,
  functionRanges,
  isNonInteractive,
  shellProgram,
  startsAgentShells,
  testModuleRanges,
} from "./check-shell-test-isolation.mjs";
import { stripCommentsAndStrings } from "./check-no-cfg-test.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const rules = (src, wholeFileIsTest = true) =>
  findUnisolated(src, wholeFileIsTest).map((h) => `${h.rule}:${h.fn}`);

describe("findUnisolated R1 (LocalShell::new in a test)", () => {
  it("flags a connected or handed-out LocalShell::new()", () => {
    const src = [
      "async fn starts() {",
      "    let mut shell = LocalShell::new();",
      "    shell.connect(settings).await.unwrap();",
      "}",
      "fn factory() -> Box<dyn ConnectionType> {",
      "    Box::new(termihub_core::backends::local_shell::LocalShell::new())",
      "}",
      "fn defaulted() -> LocalShell { LocalShell::default() }",
    ].join("\n");
    expect(rules(src)).toEqual(["R1:starts", "R1:factory", "R1:defaulted"]);
  });

  it("accepts the helper, a mock spawner and a shell that is never started", () => {
    const src = [
      "async fn starts() {",
      "    let mut shell = ScratchShellEnv::new().local_shell();",
      "    shell.connect(settings).await.unwrap();",
      "}",
      "async fn mocked() {",
      "    let mut shell = LocalShell::with_spawner(MockLocalShellSpawner::new());",
      "    shell.connect(settings).await.unwrap();",
      "}",
      "fn schema() { assert!(LocalShell::new().settings_schema().groups.len() > 0); }",
      "// let s = LocalShell::new(); s.connect(x);",
    ].join("\n");
    expect(rules(src)).toEqual([]);
  });

  it("only looks at test code", () => {
    const src = "fn production() -> LocalShell { LocalShell::new() }";
    expect(rules(src, false)).toEqual([]);
    const inline = [
      "fn production() -> LocalShell { LocalShell::new() }",
      "#[cfg(all(test, unix))]",
      "mod tests {",
      "    fn factory() -> LocalShell { LocalShell::new() }",
      "}",
      "#[cfg(not(test))]",
      "mod real { fn f() -> LocalShell { LocalShell::new() } }",
    ].join("\n");
    expect(rules(inline, false)).toEqual(["R1:factory"]);
  });
});

describe("findUnisolated R2 (NativeLocalShellSpawner)", () => {
  it("needs the helper in the same function", () => {
    const src = [
      "use crate::backends::local_shell::NativeLocalShellSpawner;",
      "fn bare(c: &ShellCommand) { NativeLocalShellSpawner.spawn(c).unwrap(); }",
      "fn completed(env: &ScratchShellEnv, mut c: ShellCommand) {",
      "    env.complete(&mut c.env);",
      "    NativeLocalShellSpawner.spawn(&c).unwrap();",
      "}",
    ].join("\n");
    expect(rules(src)).toEqual(["R2:bare"]);
  });
});

describe("findUnisolated R3 (Command::new of a shell)", () => {
  it("flags interactive shells and login or rc runs", () => {
    const src = [
      'fn a() { Command::new("bash").arg("-i").spawn().unwrap(); }',
      'fn b() { Command::new("/bin/zsh").args(["-c", "true"]).status().unwrap(); }',
      'fn c() { Command::new("bash").args(["-lc", "true"]).status().unwrap(); }',
      'fn d() { Command::new("pwsh.exe").args(["-NoExit"]).spawn().unwrap(); }',
      'fn e() { Command::new("fish").spawn().unwrap(); }',
    ].join("\n");
    expect(rules(src)).toEqual(["R3:a", "R3:b", "R3:c", "R3:d", "R3:e"]);
  });

  it("accepts non-interactive runs and the helper", () => {
    const src = [
      'fn a() { Command::new("sh").args(["-c", "exit 0"]).status().unwrap(); }',
      "fn b() {",
      '    let mut c = std::process::Command::new("/bin/sh");',
      "    #[cfg(unix)]",
      '    c.arg("-c").arg("exit 0");',
      "    c.status().unwrap();",
      "}",
      'fn d() { Command::new("pwsh").args(["-NoProfile", "-Command", "1"]).output(); }',
      'fn e() { Command::new("zsh").arg("--version").output(); }',
      "fn f() {",
      "    let env = ScratchShellEnv::new();",
      '    Command::new("bash").arg("-i").envs(env.vars()).spawn().unwrap();',
      "}",
      'fn g() { Command::new("ping").spawn().unwrap(); }',
    ].join("\n");
    expect(rules(src)).toEqual([]);
  });
});

describe("findUnisolated R4 (agent binary in a file that opens local shells)", () => {
  const spawns = [
    "fn spawn_agent() -> Child { Command::new(agent_binary()).spawn().unwrap() }",
    'fn version() { Command::new(agent_binary()).arg("--version").output(); }',
    "fn isolated() -> Child {",
    "    Command::new(agent_binary()).envs(ScratchShellEnv::shared().vars()).spawn().unwrap()",
    "}",
  ];

  it("needs the helper once the file opens local shells", () => {
    const src = [...spawns, 'fn t() { call(json!({"type": "shell", "title": "x"})); }'].join("\n");
    expect(rules(src)).toEqual(["R4:spawn_agent"]);
  });

  it("ignores agent spawns in files that open no local shell", () => {
    expect(rules(spawns.join("\n"))).toEqual([]);
  });

  it("recognises the session markers", () => {
    expect(startsAgentShells('json!({"type": "local", "config": {}})')).toBe(true);
    expect(startsAgentShells('.env("TERMIHUB_TYPE_ID", "local")')).toBe(true);
    expect(startsAgentShells('json!({"type": "ssh"})')).toBe(false);
  });
});

describe("helpers", () => {
  it("names the shell of a literal program", () => {
    const text = 'Command::new(r"C:\\Program Files\\Git\\bin\\bash.exe")';
    expect(shellProgram(text, text.indexOf("(") + 1)).toBe("bash");
    const other = 'Command::new("ping.exe")';
    expect(shellProgram(other, other.indexOf("(") + 1)).toBe(null);
    const variable = "Command::new(program)";
    expect(shellProgram(variable, variable.indexOf("(") + 1)).toBe(null);
  });

  it("decides non-interactive runs", () => {
    expect(isNonInteractive("sh", '.args(["-c", "x"])')).toBe(true);
    expect(isNonInteractive("bash", '.args(["--noprofile", "--rcfile", rc, "-c"])')).toBe(false);
    expect(isNonInteractive("bash", '.args(["-ic", "x"])')).toBe(false);
    expect(isNonInteractive("zsh", '.args(["-c", "x"])')).toBe(false);
    expect(isNonInteractive("powershell", '.args(["-NoProfile", "-File", f])')).toBe(true);
    expect(isNonInteractive("fish", '.arg("--version")')).toBe(true);
  });

  it("follows a binding across its configuring statements", () => {
    const text = [
      'let mut c = Command::new("sh");',
      'c.arg("-c");',
      "other.arg(1);",
      'c.arg("-i");',
    ].join("\n");
    const code = stripCommentsAndStrings(text);
    const statement = callStatement(text, code, text.indexOf("Command"));
    expect(statement).toContain('"-c"');
    expect(statement).not.toContain('"-i"');
  });

  it("finds functions and test modules", () => {
    const code = stripCommentsAndStrings(
      "fn a<T>(x: T) -> Vec<u8> where T: Copy { vec![] }\ntrait X { fn b(&self); }\n" +
        "#[cfg(test)]\n#[allow(dead_code)]\nmod tests { fn c() {} }"
    );
    expect(functionRanges(code).map((f) => f.name)).toEqual(["a", "c"]);
    expect(testModuleRanges(code)).toHaveLength(1);
  });
});

describe("checkRepo", () => {
  it("passes on this repository", () => {
    const { problems, scanned } = checkRepo(ROOT);
    expect(problems).toEqual([]);
    expect(scanned).toBeGreaterThan(100);
  });

  it("reports a stale allow-list entry", () => {
    const { problems } = checkRepo(ROOT, [
      ...ALLOWED,
      { file: "core/src/lib.rs", fn: "nothing", rule: "R1", reason: "test" },
    ]);
    expect(problems).toEqual([
      "stale allow-list entry core/src/lib.rs (fn nothing, R1): no unisolated shell start " +
        "there any more — remove it from ALLOWED",
    ]);
  });
});
