// Tests for the Windows native sshd fixture's variant hosts (#7324): the banner
// and SFTP-only hosts of the system tests. The functions are taken out of
// native-sshd-fixture.ps1 (its top level needs Windows) and run on a local
// pwsh, with everything that touches Windows (tasks, sshd, ACLs) replaced. What
// only a Windows runner can prove (the real sshd accepting the config, the
// login, the banner, the refused shell) is the fixture's own self-test.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "native-sshd-fixture.ps1");
const HAS_PWSH = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
// The suites that write a config stand a shell script in for sshd.exe (its
// `-t` check), which Windows cannot run; there the real sshd is the judge.
const HAS_FAKE_SSHD = HAS_PWSH && platform() !== "win32";

/** Define the named functions of the fixture, then run `body`. */
function run(functions, body) {
  const script = `
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$tokens = $null; $errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile('${FIXTURE}', [ref]$tokens, [ref]$errors)
if ($errors.Count -gt 0) { throw "parse errors: $($errors -join '; ')" }
foreach ($name in @(${functions.map((f) => `'${f}'`).join(",")})) {
    $fn = $ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
    if ($null -eq $fn) { throw "no function $name in the fixture" }
    Invoke-Expression $fn.Extent.Text
}
function Write-FixtureLog([string]$Message) { Write-Output "LOG $Message" }
${body}
`;
  return spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    timeout: 60_000,
  });
}

const lines = (r) => r.stdout.split(/\r?\n/).filter((l) => l);

describe.skipIf(!HAS_PWSH)("the fixture script", () => {
  it("parses, and offers the variant actions and switches", () => {
    const r = run(
      [],
      `
$param = $ast.ParamBlock.Parameters
$action = $param | Where-Object { $_.Name.VariablePath.UserPath -eq 'Action' }
$set = $action.Attributes | Where-Object { $_.TypeName.Name -eq 'ValidateSet' }
Write-Output "ACTIONS $(($set.PositionalArguments | ForEach-Object { $_.Value }) -join ' ')"
Write-Output "PARAMS $(($param | ForEach-Object { $_.Name.VariablePath.UserPath }) -join ' ')"
`
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const out = lines(r);
    const actions = out.find((l) => l.startsWith("ACTIONS")).split(" ");
    expect(actions).toEqual(expect.arrayContaining(["variant-up", "variant-log", "down"]));
    const params = out.find((l) => l.startsWith("PARAMS")).split(" ");
    expect(params).toEqual(
      expect.arrayContaining(["Variant", "Port", "Banner", "SftpOnly", "Dir"])
    );
  });
});

describe.skipIf(!HAS_PWSH)("Get-VariantSshd", () => {
  it("keeps each variant's task, config, log and port apart from the main sshd's", () => {
    const r = run(
      ["Get-VariantSshd"],
      `
$VariantsDir = Join-Path 'fx' 'variants'; $VariantTaskPrefix = 'termihub-native-sshd-v-'
$v = Get-VariantSshd 'sftponly'
Write-Output "TASK $($v.Task)"
Write-Output "CONFIG $($v.Config -replace '\\\\', '/')"
Write-Output "LOG $($v.Log -replace '\\\\', '/')"
Write-Output "PORT $($v.PortFile -replace '\\\\', '/')"
`
    );
    expect(r.stderr).toBe("");
    expect(lines(r)).toEqual([
      "TASK termihub-native-sshd-v-sftponly",
      "CONFIG fx/variants/sftponly/sshd_config",
      "LOG fx/variants/sftponly/sshd.log",
      "PORT fx/variants/sftponly/port",
    ]);
  });

  it.each(["", "Banner", "a b", "..", "x/y", "x\\y"])("refuses the name %j", (name) => {
    const r = run(
      ["Get-VariantSshd"],
      `$VariantsDir = 'fx'; $VariantTaskPrefix = 'p-'; Get-VariantSshd '${name}' | Out-Null`
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("-Variant needs a name");
  });
});

describe.skipIf(!HAS_PWSH)("Get-VariantSshdList", () => {
  it("finds variants by task and by directory, each once", () => {
    const root = mkdtempSync(path.join(tmpdir(), "native-sshd-variants-"));
    try {
      const r = run(
        ["Get-VariantSshdList", "Get-VariantSshd"],
        `
$VariantsDir = '${root}'; $VariantTaskPrefix = 'termihub-native-sshd-v-'
New-Item -ItemType Directory -Path (Join-Path $VariantsDir 'banner') | Out-Null
New-Item -ItemType Directory -Path (Join-Path $VariantsDir 'Not A Variant') | Out-Null
function Get-ScheduledTask {
    [pscustomobject]@{ TaskName = 'termihub-native-sshd-v-sftponly' }
    [pscustomobject]@{ TaskName = 'termihub-native-sshd-v-banner' }
}
@(Get-VariantSshdList) | ForEach-Object { Write-Output "VARIANT $($_.Task)" }
`
      );
      expect(r.stderr).toBe("");
      expect(lines(r)).toEqual([
        "VARIANT termihub-native-sshd-v-banner",
        "VARIANT termihub-native-sshd-v-sftponly",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is empty when no variant was ever brought up", () => {
    const r = run(
      ["Get-VariantSshdList", "Get-VariantSshd"],
      `
$VariantsDir = Join-Path '${tmpdir()}' 'native-sshd-no-such-dir'; $VariantTaskPrefix = 'p-'
function Get-ScheduledTask { }
Write-Output "COUNT $(@(Get-VariantSshdList).Count)"
`
    );
    expect(r.stderr).toBe("");
    expect(lines(r)).toEqual(["COUNT 0"]);
  });
});

describe.skipIf(!HAS_FAKE_SSHD)("the variant's sshd_config", () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "native-sshd-config-"));
    // Stands in for sshd.exe -t: it accepts no config, so the keyword probe
    // (PerSourcePenalties) falls back to the plain lines.
    writeFileSync(path.join(root, "sshd.exe"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Write-SshdConfig for a variant with the given switches; the config's lines. */
  const config = (banner, sftpOnly, passwordFile) => {
    const r = run(
      ["Write-SshdConfig", "Get-VariantConfigLine", "Write-VariantBanner"],
      `
$OpenSshDir = '${root}'; $Dir = '${root}'
$HostKey = Join-Path $Dir 'host_ed25519_key'; $AuthKeys = Join-Path $Dir 'authorized_keys'
$Config = Join-Path $Dir 'sshd_config'; $PasswordFile = Join-Path $Dir 'password'
$TestUser = 'termihubssh'; $PasswordLogin = $false
$BannerMarker = 'AUTHORIZED ACCESS ONLY - TEST SYSTEM'
${passwordFile ? "Set-Content -LiteralPath $PasswordFile -Value 'pw'" : "Remove-Item -LiteralPath $PasswordFile -ErrorAction SilentlyContinue"}
$variantDir = Join-Path $Dir 'v'
New-Item -ItemType Directory -Path $variantDir -Force | Out-Null
if ($${banner}) { Write-VariantBanner $variantDir }
Write-SshdConfig 22415 (Join-Path $variantDir 'sshd_config') @(Get-VariantConfigLine $variantDir $${banner} $${sftpOnly})
`
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return readFileSync(path.join(root, "v", "sshd_config"), "utf8").split("\n");
  };

  it("adds a Banner file with the ssh-banner text for the banner host", () => {
    const out = config(true, false, true);
    expect(out).toContain("Port 22415");
    expect(out).toContain(`Banner ${path.join(root, "v", "banner.txt")}`);
    expect(out).not.toContain("ForceCommand internal-sftp");
    expect(out).toContain("Subsystem sftp sftp-server.exe");
    const banner = readFileSync(path.join(root, "v", "banner.txt"), "utf8");
    expect(banner).toContain("AUTHORIZED ACCESS ONLY - TEST SYSTEM");
    expect(banner.endsWith("\n")).toBe(true);
    expect(banner).not.toContain("\r");
  });

  it("forces internal-sftp for the SFTP-only host, with no banner", () => {
    const out = config(false, true, true);
    expect(out).toContain("ForceCommand internal-sftp");
    expect(out.some((l) => l.startsWith("Banner "))).toBe(false);
    expect(existsSync(path.join(root, "v", "banner.txt"))).toBe(false);
    // No Match block follows: the forced command holds for every login.
    expect(out.some((l) => l.startsWith("Match "))).toBe(false);
  });

  it("takes password auth from the fixture's state, not from the variant-up call", () => {
    expect(config(true, false, true)).toContain("PasswordAuthentication yes");
    expect(config(true, false, false)).toContain("PasswordAuthentication no");
  });
});

describe.skipIf(!HAS_PWSH)("ConvertTo-SftpPath", () => {
  it("names a profile dir as Win32-OpenSSH's SFTP server does", () => {
    const r = run(
      ["ConvertTo-SftpPath"],
      String.raw`Write-Output (ConvertTo-SftpPath 'C:\Users\termihubssh')`
    );
    expect(lines(r)).toEqual(["/C:/Users/termihubssh"]);
  });
});

describe.skipIf(!HAS_PWSH)("Test-ExecAnswersAsUser", () => {
  const answers = (output) =>
    lines(
      run(
        ["Test-ExecAnswersAsUser"],
        `$TestUser = 'termihubssh'; Write-Output (Test-ExecAnswersAsUser "${output}")`
      )
    );

  it("reads a whoami answer of cmd, PowerShell or Git Bash as a command that ran", () => {
    expect(answers("HOST\\termihubssh")).toEqual(["True"]);
    expect(answers("termihubssh")).toEqual(["True"]);
    expect(answers("warning`r`n  termihubssh  ")).toEqual(["True"]);
  });

  it("reads the refusal, or nothing, as no command", () => {
    expect(answers("This service allows sftp connections only.")).toEqual(["False"]);
    expect(answers("")).toEqual(["False"]);
    expect(answers("termihubssh2")).toEqual(["False"]);
  });
});

describe.skipIf(!HAS_FAKE_SSHD)("Invoke-VariantUp", () => {
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "native-sshd-up-"));
    writeFileSync(path.join(root, "sshd.exe"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** variant-up with the Windows-only steps recorded instead of run. */
  const up = (call, setup = "") =>
    run(
      [
        "Invoke-VariantUp",
        "Get-VariantSshd",
        "Get-VariantConfigLine",
        "Write-VariantBanner",
        "Write-SshdConfig",
        "ConvertTo-SftpPath",
      ],
      String.raw`
$OpenSshDir = '${root}'; $Dir = '${root}'
$HostKey = Join-Path $Dir 'host_ed25519_key'; $AuthKeys = Join-Path $Dir 'authorized_keys'
$Config = Join-Path $Dir 'sshd_config'; $PasswordFile = Join-Path $Dir 'password'
$VariantsDir = Join-Path $Dir 'variants'; $VariantTaskPrefix = 'termihub-native-sshd-v-'
$TestUser = 'termihubssh'; $PasswordLogin = $false
$BannerMarker = 'AUTHORIZED ACCESS ONLY - TEST SYSTEM'
$script:listening = $false
function Assert-Admin { }
function Assert-State { }
function Suspend-Fixture($Sshd) { Write-Output "SUSPEND $($Sshd.Task)" }
function Test-Listening($TcpPort) { $script:listening }
function Get-TestUserProfilePath { 'C:\Users\termihubssh' }
function Initialize-ReadOnlyFile($ProfilePath) { Write-Output "READONLY $ProfilePath" }
function Show-SshdDiagnostic($Sshd) { Write-Output "DIAG $($Sshd.Task)" }
function Register-SshdTask($Sshd) { Write-Output "REGISTER $($Sshd.Task)" }
function Resume-Fixture($Sshd) { Write-Output "RESUME $($Sshd.Task)" }
function Test-Variant($TcpPort, $Sshd, $WithBanner, $WithSftpOnly) { Write-Output "TEST $TcpPort banner=$WithBanner sftponly=$WithSftpOnly" }
${setup}
${call}
`
    );

  it("starts the banner host on its port and prints the home last", () => {
    const r = up(
      "Invoke-VariantUp -Name banner -WantPort 22415 -WithBanner $true -WithSftpOnly $false"
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const out = lines(r);
    expect(out.filter((l) => !l.startsWith("LOG"))).toEqual([
      "SUSPEND termihub-native-sshd-v-banner",
      "REGISTER termihub-native-sshd-v-banner",
      "RESUME termihub-native-sshd-v-banner",
      "TEST 22415 banner=True sftponly=False",
      "/C:/Users/termihubssh",
    ]);
    const dir = path.join(root, "variants", "banner");
    expect(readFileSync(path.join(dir, "port"), "utf8").trim()).toBe("22415");
    expect(readFileSync(path.join(dir, "home_path"), "utf8")).toBe("/C:/Users/termihubssh\n");
    expect(readFileSync(path.join(dir, "sshd_config"), "utf8")).toContain("Banner ");
  });

  it("writes the read-only file for the SFTP-only host", () => {
    const r = up(
      "Invoke-VariantUp -Name sftponly -WantPort 22416 -WithBanner $false -WithSftpOnly $true"
    );
    expect(r.status).toBe(0);
    expect(lines(r)).toContain(String.raw`READONLY C:\Users\termihubssh`);
    expect(lines(r)).toContain("TEST 22416 banner=False sftponly=True");
    const config = readFileSync(path.join(root, "variants", "sftponly", "sshd_config"), "utf8");
    expect(config).toContain("ForceCommand internal-sftp");
  });

  it("restarts a known variant on its recorded port, and refuses another", () => {
    const first =
      "Invoke-VariantUp -Name banner -WantPort 22415 -WithBanner $true -WithSftpOnly $false";
    const again = up(
      `${first} | Out-Null; Invoke-VariantUp -Name banner -WantPort 0 -WithBanner $true -WithSftpOnly $false`
    );
    expect(again.status).toBe(0);
    expect(lines(again)).toContain("TEST 22415 banner=True sftponly=False");
    const moved = up(
      `${first} | Out-Null; Invoke-VariantUp -Name banner -WantPort 22499 -WithBanner $true -WithSftpOnly $false`
    );
    expect(moved.status).not.toBe(0);
    expect(moved.stderr).toContain("already runs on port 22415, not 22499");
  });

  it("refuses a new variant without a port, and a port someone else holds", () => {
    const noPort = up(
      "Invoke-VariantUp -Name banner -WantPort 0 -WithBanner $true -WithSftpOnly $false"
    );
    expect(noPort.status).not.toBe(0);
    expect(noPort.stderr).toContain("needs -Port");
    const taken = up(
      "Invoke-VariantUp -Name banner -WantPort 22415 -WithBanner $true -WithSftpOnly $false",
      "$script:listening = $true"
    );
    expect(taken.status).not.toBe(0);
    expect(taken.stderr).toContain("port 22415 is already taken");
    expect(lines(taken).some((l) => l.startsWith("REGISTER"))).toBe(false);
  });

  it("fails, with diagnostics, on a config sshd rejects", () => {
    writeFileSync(path.join(root, "sshd.exe"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = up(
      "Invoke-VariantUp -Name banner -WantPort 22415 -WithBanner $true -WithSftpOnly $false"
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("sshd rejects its config");
    expect(lines(r)).toContain("DIAG termihub-native-sshd-v-banner");
    expect(lines(r).some((l) => l.startsWith("REGISTER"))).toBe(false);
  });
});
