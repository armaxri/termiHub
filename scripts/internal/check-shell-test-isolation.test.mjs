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
      'fn f() { Command::new("pwsh").arg("-NoProfile").spawn().unwrap(); }',
    ].join("\n");
    expect(rules(src)).toEqual(["R3:a", "R3:b", "R3:c", "R3:d", "R3:e", "R3:f"]);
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

describe("findUnisolated R5 (PowerShell with only part of the scratch env, #6766)", () => {
  it("flags a PowerShell that gets only the scratch home", () => {
    const src = [
      "async fn home_only() {",
      "    let env = ScratchShellEnv::new();",
      "    let mut c = ShellCommand::default();",
      '    c.program = "pwsh.exe".to_string();',
      '    c.env.insert("HOME".into(), env.home().display().to_string());',
      "    spawn_somehow(c);",
      "}",
      "fn kind(env: &ScratchShellEnv) -> Value {",
      '    json!({ "shell": "powershell", "cwd": env.home() })',
      "}",
      "fn path(env: &ScratchShellEnv) {",
      '    run(r"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", env.home());',
      "}",
    ].join("\n");
    expect(rules(src)).toEqual(["R5:home_only", "R5:kind", "R5:path"]);
  });

  it("accepts the helper's environment, SaveNothing and other shells", () => {
    const src = [
      "async fn whole_env() {",
      "    let env = ScratchShellEnv::new();",
      '    let settings = json!({ "shell": "pwsh", "envVars": env.env_vars_json() });',
      "    let mut shell = env.local_shell();",
      "    shell.connect(settings).await.unwrap();",
      "}",
      "fn vars(env: &ScratchShellEnv) {",
      '    Command::new("pwsh").args(["-NoExit"]).envs(env.vars()).spawn().unwrap();',
      "}",
      "fn completed(env: &ScratchShellEnv, mut c: ShellCommand) {",
      '    c.program = "powershell.exe".into();',
      "    env.complete(&mut c.env);",
      "}",
      "fn save_nothing(env: &ScratchShellEnv) {",
      '    let args = ["-NoExit", "-Command", "Set-PSReadLineOption -HistorySaveStyle SaveNothing"];',
      '    run("pwsh.exe", &args, env.home());',
      "}",
      "fn bash_only(env: &ScratchShellEnv) {",
      '    run("bash", env.home());',
      "}",
      "fn folder_name(env: &ScratchShellEnv) {",
      '    let p = env.home().join("PowerShell").join("Modules");',
      "}",
      'fn no_helper() { let kind = "pwsh"; }',
    ].join("\n");
    expect(rules(src)).toEqual([]);
  });

  it("only looks at test code", () => {
    const src = 'fn f(env: &ScratchShellEnv) { run("pwsh", env.home()); }';
    expect(rules(src, false)).toEqual([]);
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
    expect(isNonInteractive("pwsh", '.args(["-noprofile", "-c", "1"])')).toBe(true);
    expect(isNonInteractive("pwsh", '.args(["-NoProfile", "-NonInteractive"])')).toBe(true);
    // A bare `-NoProfile` is still a prompt: PSReadLine loads and saves history.
    expect(isNonInteractive("pwsh", '.arg("-NoProfile")')).toBe(false);
    expect(isNonInteractive("pwsh", '.args(["-NoProfile", "-NoExit", "-Command", "x"])')).toBe(
      false
    );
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
      { file: "crates/core/src/lib.rs", fn: "nothing", rule: "R1", reason: "test" },
    ]);
    expect(problems).toEqual([
      "stale allow-list entry crates/core/src/lib.rs (fn nothing, R1): no unisolated shell start " +
        "there any more — remove it from ALLOWED",
    ]);
  });
});
