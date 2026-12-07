// Tests for the Windows native sshd fixture's `client-ports` action (#6600):
// a sharing violation on sshd.log failed the action and both server-drop tests
// (#6709). The log is only the fallback after the TCP table, so a log it cannot
// read must leave those connections out, never fail. The functions are taken
// out of native-sshd-fixture.ps1 (its top level needs Windows) and run on a
// local pwsh with the Windows cmdlets replaced.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "native-sshd-fixture.ps1");
const HAS_PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;

/** Define the named functions of the fixture, then run `body`. */
function run(functions, body) {
  const script = `
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile('${FIXTURE}', [ref]$tokens, [ref]$errors)
foreach ($name in @(${functions.map((f) => `'${f}'`).join(",")})) {
    $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    Invoke-Expression $fn.Extent.Text
}
function Write-FixtureLog([string]$Message) { [Console]::Error.WriteLine("LOG $Message") }
${body}
`;
  return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 60_000,
  });
}

const CLIENT_PORTS = [
  "Write-FixtureClientPort",
  "Add-ClientPortFromTcpTable",
  "Add-ClientPortFromLog",
  "Read-SharedLogLine",
];

describe.skipIf(!HAS_PWSH)("native sshd fixture client-ports", () => {
  let dir;
  let log;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "native-sshd-ports-"));
    log = path.join(dir, "sshd.log");
    writeFileSync(path.join(dir, "port"), "2299\n");
    writeFileSync(
      log,
      [
        "41 debug1: Connection from 127.0.0.1 port 50001 on 127.0.0.1 port 2299",
        "42 debug1: Connection from 127.0.0.1 port 50002 on 127.0.0.1 port 2299",
        "42 Accepted publickey for tester from 127.0.0.1 port 50003 ssh2",
        "",
      ].join("\n")
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** client-ports for `pids`, with connections 41/42/43 of master 7. */
  const clientPorts = (pids, overrides = "") =>
    run(
      CLIENT_PORTS,
      `
$PortFile = '${path.join(dir, "port")}'
$LogFile = '${log}'
function Get-SshdMasterPid { 7 }
function Get-CimInstance { @(41, 42, 43) | ForEach-Object { [pscustomobject]@{ ProcessId = $_ } } }
function Get-NetTCPConnection { @([pscustomobject]@{ OwningProcess = 43; RemotePort = 50043 }) }
function Start-Sleep { }
${overrides}
Write-FixtureClientPort '${pids}'
`
    );

  it("takes the TCP table first and the last log line for the rest", () => {
    const result = clientPorts("41 42 43 99");
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ 43: 50043, 41: 50001, 42: 50003 });
  });

  it("leaves the log's connections out when the log stays locked (#6709)", () => {
    const result = clientPorts("41 42 43", `function Read-SharedLogLine { $null }`);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ 43: 50043 });
    expect(result.stderr).toMatch(/is locked/);
  });

  it("never fails the action when reading the log throws", () => {
    const result = clientPorts(
      "41 42 43",
      `function Read-SharedLogLine { throw 'The process cannot access the file' }`
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ 43: 50043 });
    expect(result.stderr).toMatch(/sshd log not read/);
  });

  it("retries a sharing violation and reads the log once it is free", () => {
    // [IO.File]::Open cannot be replaced, so the retry is observed through
    // Start-Sleep: the log is unreadable until the second wait.
    const result = run(
      ["Read-SharedLogLine"],
      `
$script:sleeps = 0
function Start-Sleep { $script:sleeps++; if ($script:sleeps -eq 2) { Rename-Item '${log}.held' 'sshd.log' } }
Rename-Item '${log}' 'sshd.log.held'
$lines = Read-SharedLogLine '${log}'
"sleeps=$script:sleeps lines=$($lines.Count)"
`
    );
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe("sleeps=2 lines=3");
  });

  it("gives up with nothing after the last attempt", () => {
    const result = run(
      ["Read-SharedLogLine"],
      `
$script:sleeps = 0
function Start-Sleep { $script:sleeps++ }
$lines = Read-SharedLogLine '${path.join(dir, "missing.log")}' 3
"sleeps=$script:sleeps null=$($null -eq $lines)"
`
    );
    expect(result.stdout.trim()).toBe("sleeps=2 null=True");
  });
});
