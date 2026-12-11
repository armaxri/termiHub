#Requires -Version 7.0
<#
.SYNOPSIS
    Native loopback Win32-OpenSSH fixture for the SSH/SFTP live suites (CI-020, TIN-007).

.DESCRIPTION
    Windows twin of native-sshd-fixture.sh (which forwards here from Git Bash).
    The Docker SSH fixtures only run on Linux; this stands up Windows' own
    OpenSSH server so the sshd-only journeys (core/tests/ssh_native.rs and the
    agent reconnect UI grade) run on the windows runner too.

    Unlike macOS/Linux, Win32-OpenSSH cannot run unprivileged: it must run as
    LocalSystem to log a user on. So `up` (elevated shell required, as on the
    GitHub windows runner):
      * uses the preinstalled %WINDIR%\System32\OpenSSH\sshd.exe, or installs
        the OpenSSH.Server Windows capability when it is absent;
      * creates a dedicated local test user (termihubssh, random password,
        key auth only) -- the system `sshd` service and its config are never
        touched;
      * writes a temporary ed25519 host key, an ed25519 client key and an
        authorized_keys (the repo's tests/fixtures/ssh-keys set + the client
        key) under -Dir with the ACLs Win32-OpenSSH's StrictModes demands;
      * registers a scheduled task (termihub-native-sshd) that runs
        `sshd.exe -D -f <config>` as SYSTEM on 127.0.0.1:<port> -- no Windows
        service, so the SCM's service-start handshake is out of the picture --
        starts it, and proves a real ssh.exe login + sftp subsystem;
      * prints `export NAME='value'` lines (POSIX form, for the Git Bash
        wrapper to eval) and, with -GitHubEnv, appends NAME=value to $GITHUB_ENV:
        TERMIHUB_NATIVE_SSHD=1, _PORT, _USER, _KEY, _HOST_PUBKEY, _DIR and,
        with -AgentBinary, _AGENT_BIN (a copy the test user can execute);
        with -PasswordLogin, _PASSWORD (the test user's password).

    -PasswordLogin (#5176) also turns on password auth for the test user, so
    the system-test SSH suites that log in with a password can target it.

    -DefaultShell cmd|powershell|bash (#5422) sets Win32-OpenSSH's login shell
    (HKLM\SOFTWARE\OpenSSH DefaultShell, as run-windows-ssh-host-suite.sh
    does) before the self-test: `bash` is Git for Windows' bin\bash.exe, so the
    system-test suites that type POSIX commands run here too. The value it
    replaced is kept in the state dir and restored by down. Without it the
    setting is left alone.

    -JumpHost (#5422) starts a second sshd (scheduled task
    termihub-native-sshd-jump) on the next free port with the same user, keys
    and auth: the bastion of the jump-host suite, which forwards to the first
    sshd. It is exported as TERMIHUB_NATIVE_SSHD_JUMP_PORT. jump-stop /
    jump-start drop and restore only the bastion (and every session riding
    it); jump-sessions prints how many connections it is serving.

    sessions / kill-sessions (#5449) let the system tests drop a connection
    server-side, as the Docker and macOS twins do: sessions prints the main
    sshd's master PID and every process below it as JSON (pid, ppid, name,
    command line); kill-sessions -Pids '<pid> ...' ends each named connection
    (a direct child of that master, nothing else) and then its processes,
    skips a PID that is no connection any more (it already ended) and waits
    until the killed connections have exited.

    stop / start take the listener down and bring it back (state kept); stop
    also ends the sessions the fixture's sshd spawned. down removes the
    tasks, the test user and its profile, and the state dir. On any start or
    self-test failure the sshd log, `sshd -t`, the task result and the
    OpenSSH event log are printed so CI shows the real cause.

    client-ports -Pids '<pid> ...' (#6600) prints, as JSON, the client
    (source) port of each named connection of the main sshd it knows exactly
    ("ports": the socket's remote port when the TCP table names the
    connection as its owner, else the last "Connection from ... port N" /
    "Accepted ... port N" line that connection's PID wrote to the sshd log),
    plus every connection and server-side socket with its creation time
    ("connections", "sockets"). On the runner the master owns every accepted
    socket and sshd keeps its log locked (#6709, #6882), so the harness pairs
    connections with sockets in creation order instead. It matches the result
    against its own app's sockets, so a test drops only its own connection
    and never a parallel worker's. A log that cannot be read only leaves
    those connections out of "ports".

    variant-up -Variant NAME -Port N [-Banner] [-SftpOnly] (#7324) starts, or
    restarts with a fresh config, one more sshd for the same test user, keys
    and auth on its own port: a fixture-specific host of the system tests, as
    the .sh twin's variant-up does on macOS. Each variant has its own
    scheduled task (termihub-native-sshd-v-NAME) and its config, log and port
    under <Dir>\variants\NAME.
      -Banner    a pre-auth `Banner` (the text of the ssh-banner image). There
                 is no MOTD here: the variants share the test user's profile,
                 so a login-shell line would reach the main sshd's suites too.
      -SftpOnly  `ForceCommand internal-sftp`: a shell or exec request is
                 refused ("This service allows sftp connections only."), SFTP
                 works. It also writes the file the SFTP-only suite opens
                 read-only, <profile>\termihub-readonly\hostname: owned by
                 Administrators, the test user may only read it.
    It proves the host before it returns (login and SFTP; the banner text;
    the refused exec) and prints the test user's home in SFTP form
    (/C:/Users/termihubssh) as its last line. variant-log prints that sshd's
    log. down stops every variant and removes its task and the read-only file.

    This script cannot be exercised off Windows; it is first verified by the
    nightly native-sshd jobs (integration-fixtures.yml, system-integration.yml).

.EXAMPLE
    pwsh -File scripts/internal/native-sshd-fixture.ps1 -Action up -GitHubEnv
.EXAMPLE
    pwsh -File scripts/internal/native-sshd-fixture.ps1 -Action down
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [ValidateSet('up', 'start', 'stop', 'env', 'down', 'jump-start', 'jump-stop', 'jump-sessions',
        'sessions', 'kill-sessions', 'client-ports', 'variant-up', 'variant-log')]
    [string]$Action,

    [string]$Dir = (Join-Path $env:ProgramData 'termihub-native-sshd'),

    [int]$Port = 0,

    [switch]$GitHubEnv,

    [string]$AgentBinary = '',

    [switch]$PasswordLogin,

    [ValidateSet('cmd', 'powershell', 'bash')]
    [string]$DefaultShell = '',

    [switch]$JumpHost,

    [string]$Pids = '',

    [string]$Variant = '',

    [switch]$Banner,

    [switch]$SftpOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'termihub-native-sshd'
# Earlier revisions ran a service under this name; down still removes one.
$LegacyServiceName = 'termihub-native-sshd'
$TestUser = 'termihubssh'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$OpenSshDir = Join-Path $env:WINDIR 'System32\OpenSSH'

$HostKey = Join-Path $Dir 'host_ed25519_key'
$ClientKey = Join-Path $Dir 'client_ed25519_key'
$AuthKeys = Join-Path $Dir 'authorized_keys'
$Config = Join-Path $Dir 'sshd_config'
$LogFile = Join-Path $Dir 'sshd.log'
$PortFile = Join-Path $Dir 'port'
$AgentCopy = Join-Path $Dir 'agent\termihub-agent.exe'
$PasswordFile = Join-Path $Dir 'password'
# -JumpHost: the bastion's own task, config, log and port (names as in the .sh twin).
$JumpTaskName = 'termihub-native-sshd-jump'
$JumpConfig = Join-Path $Dir 'jump_sshd_config'
$JumpLogFile = Join-Path $Dir 'jump_sshd.log'
$JumpPortFile = Join-Path $Dir 'jump_port'
# -DefaultShell: the DefaultShell value it replaced ('' = unset), for down.
$PreviousShellFile = Join-Path $Dir 'default_shell_previous'
$OpenSshKey = 'HKLM:\SOFTWARE\OpenSSH'

# variant-up (#7324): each variant's task is this prefix plus its name; its
# config, log and port live under variants\<name>.
$VariantsDir = Join-Path $Dir 'variants'
$VariantTaskPrefix = 'termihub-native-sshd-v-'
# -SftpOnly: the file the test user may read and not write, in its profile.
$ReadOnlyDirName = 'termihub-readonly'
$ReadOnlyFileName = 'hostname'
# -Banner: a line of the banner the self-test looks for.
$BannerMarker = 'AUTHORIZED ACCESS ONLY - TEST SYSTEM'

# The two sshd instances the functions below act on (default: the main one).
$MainSshd = @{ Name = 'sshd'; Task = $TaskName; Config = $Config; Log = $LogFile; PortFile = $PortFile }
$JumpSshd = @{ Name = 'bastion sshd'; Task = $JumpTaskName; Config = $JumpConfig; Log = $JumpLogFile; PortFile = $JumpPortFile }

# Well-known SIDs, so the ACLs do not depend on the OS display language.
$SidSystem = '*S-1-5-18'
$SidAdmins = '*S-1-5-32-544'

function Write-FixtureLog([string]$Message) {
    # stdout carries only the eval-able exports; progress goes to stderr.
    [Console]::Error.WriteLine("native-sshd: $Message")
}

function Assert-Admin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'native-sshd-fixture.ps1 needs an elevated (Administrator) shell'
    }
}

function Invoke-Native([string]$Exe, [string[]]$Arguments) {
    # Tool chatter (icacls' "Successfully processed ...") goes to stderr: stdout
    # carries only the exports the Git Bash wrapper evals.
    & $Exe @Arguments | ForEach-Object { [Console]::Error.WriteLine("native-sshd:   $_") }
    if ($LASTEXITCODE -ne 0) {
        throw "$Exe $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
    }
}

function Install-OpenSshServer {
    # Win32-OpenSSH runs its pre-auth worker as the `NT SERVICE\sshd` virtual
    # account, which exists only while the system `sshd` service is registered.
    # So require both the binary and that service (left stopped and untouched:
    # this fixture runs its own sshd with its own config).
    $sshd = Join-Path $OpenSshDir 'sshd.exe'
    if ((Test-Path -LiteralPath $sshd) -and (Get-Service -Name 'sshd' -ErrorAction SilentlyContinue)) {
        Write-FixtureLog "using preinstalled $sshd"
        return
    }
    Write-FixtureLog 'OpenSSH server not (fully) installed; adding the OpenSSH.Server capability'
    $capability = Get-WindowsCapability -Online | Where-Object { $_.Name -like 'OpenSSH.Server*' } |
        Select-Object -First 1
    if ($null -eq $capability) {
        throw 'the OpenSSH.Server Windows capability is not offered on this host'
    }
    if ($capability.State -ne 'Installed') {
        Add-WindowsCapability -Online -Name $capability.Name | Out-Null
    }
    if (-not (Test-Path -LiteralPath $sshd) -or -not (Get-Service -Name 'sshd' -ErrorAction SilentlyContinue)) {
        throw "OpenSSH.Server installed but $sshd or the sshd service is still missing"
    }
}

function Invoke-SshKeygen([string]$Path, [string]$Comment) {
    # Start-Process with one argument string: an empty `-N ""` passphrase
    # survives on every PowerShell version (a bare '' arg is dropped by 5.1).
    $keygen = Join-Path $OpenSshDir 'ssh-keygen.exe'
    $argLine = "-q -t ed25519 -N `"`" -C $Comment -f `"$Path`""
    $proc = Start-Process -FilePath $keygen -ArgumentList $argLine -Wait -NoNewWindow -PassThru
    if ($proc.ExitCode -ne 0) {
        throw "ssh-keygen failed for $Path (exit $($proc.ExitCode))"
    }
}

function Protect-FixtureFile([string]$Path, [string[]]$Grants) {
    # Owner Administrators, inheritance off, exactly the listed grants: what
    # Win32-OpenSSH's permission check accepts for keys and authorized_keys.
    $adminsName = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544').Translate(
        [Security.Principal.NTAccount]).Value
    Invoke-Native 'icacls.exe' @($Path, '/setowner', $adminsName, '/Q')
    Invoke-Native 'icacls.exe' (@($Path, '/inheritance:r', '/Q') + ($Grants | ForEach-Object { @('/grant:r', $_) }))
    # /grant:r leaves other explicit ACEs alone -- notably the one ssh-keygen
    # gives its creator (runneradmin on CI), which sshd running as SYSTEM
    # rejects ("Bad permissions ... host key"). Strip every ACE not granted.
    $allowed = @($Grants | ForEach-Object {
            $who = ($_ -split ':')[0]
            if ($who.StartsWith('*')) {
                $who.Substring(1)
            } else {
                [Security.Principal.NTAccount]::new($who).Translate([Security.Principal.SecurityIdentifier]).Value
            }
        })
    $acl = Get-Acl -LiteralPath $Path
    $extra = @($acl.GetAccessRules($true, $false, [Security.Principal.SecurityIdentifier]) |
            ForEach-Object { $_.IdentityReference.Value } | Where-Object { $allowed -notcontains $_ } |
            Select-Object -Unique)
    foreach ($sid in $extra) {
        Invoke-Native 'icacls.exe' @($Path, '/remove', "*$sid", '/Q')
    }
}

function Get-TestUserSid {
    try {
        $account = [Security.Principal.NTAccount]::new($TestUser)
        return $account.Translate([Security.Principal.SecurityIdentifier]).Value
    } catch {
        return $null
    }
}

function Initialize-TestUser {
    $bytes = [byte[]]::new(16)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    # Hex plus a fixed prefix: meets complexity rules, and holds no `/` that
    # net.exe would read as a switch. Used and exported only with
    # -PasswordLogin. `/y` answers net.exe's ">14 characters" confirmation prompt.
    $password = 'Tn!' + ([BitConverter]::ToString($bytes) -replace '-', '')
    if ($null -ne (Get-TestUserSid)) {
        Invoke-Native 'net.exe' @('user', $TestUser, $password, '/y') | Out-Null
    } else {
        Invoke-Native 'net.exe' @('user', $TestUser, $password, '/add', '/expires:never', '/y') | Out-Null
    }
    Write-FixtureLog "local test user $TestUser ready"
    return $password
}

function Unregister-TestUser {
    $sid = Get-TestUserSid
    if ($null -eq $sid) {
        return
    }
    & net.exe user $TestUser /delete | Out-Null
    Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } |
        Remove-CimInstance -ErrorAction SilentlyContinue
    Write-FixtureLog "local test user $TestUser removed"
}

function Test-Listening([int]$TcpPort) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $task = $client.ConnectAsync('127.0.0.1', $TcpPort)
        return ($task.Wait(500) -and $client.Connected)
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Wait-Listening([int]$TcpPort, [bool]$Up) {
    for ($i = 0; $i -lt 150; $i++) {
        if ((Test-Listening $TcpPort) -eq $Up) {
            return $true
        }
        Start-Sleep -Milliseconds 100
    }
    return $false
}

function Get-FreePort([int]$From = 0) {
    # Below every ephemeral range, offset per checkout like the .sh twin; the
    # bastion takes the first free port from -From (above the main one).
    $base = $From
    if ($base -eq 0) {
        $offset = 0
        if ($env:TERMIHUB_TEST_PORT_OFFSET) {
            $offset = [int]$env:TERMIHUB_TEST_PORT_OFFSET
        }
        $base = 22400 + $offset
    }
    for ($candidate = $base; $candidate -lt $base + 50; $candidate++) {
        if (-not (Test-Listening $candidate)) {
            return $candidate
        }
    }
    throw "no free loopback port in $base..$($base + 49)"
}

function Write-SshdConfig([int]$TcpPort, [string]$Path = $Config, [string[]]$Extra = @()) {
    # Password auth follows the fixture, not the call: a variant is brought up
    # by a later run of this script, without -PasswordLogin.
    $withPassword = $PasswordLogin -or (Test-Path -LiteralPath $PasswordFile)
    $fwd = { param($p) $p -replace '\\', '/' }
    $lines = @(
        '# Generated by scripts/internal/native-sshd-fixture.ps1 -- test-only, loopback.'
        "Port $TcpPort"
        'ListenAddress 127.0.0.1'
        "HostKey $(& $fwd $HostKey)"
        "AuthorizedKeysFile $(& $fwd $AuthKeys)"
        'PubkeyAuthentication yes'
        "PasswordAuthentication $(if ($withPassword) { 'yes' } else { 'no' })"
        'AllowTcpForwarding yes'
        "AllowUsers $TestUser"
        'Subsystem sftp sftp-server.exe'
        'LogLevel VERBOSE'
        '# The suites open many sessions at once; lift the 10-startup default.'
        'MaxStartups 200:30:300'
        'MaxSessions 100'
    ) + @($Extra)
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText($Path, (($lines -join "`n") + "`n"), $utf8NoBom)

    # OpenSSH 9.8+ penalises a source after failed auths, which the rejection
    # tests cause on purpose; older sshd rejects the keyword, so probe it.
    $withPenalties = ($lines + 'PerSourcePenalties no') -join "`n"
    [IO.File]::WriteAllText($Path, $withPenalties + "`n", $utf8NoBom)
    & (Join-Path $OpenSshDir 'sshd.exe') -t -f $Path 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        [IO.File]::WriteAllText($Path, (($lines -join "`n") + "`n"), $utf8NoBom)
    }
}

function Get-FixtureSshdProcess([string]$ConfigPath = $Config) {
    # Every sshd process started with that config (the master and, on
    # Win32-OpenSSH builds that re-exec sshd.exe per connection, its children).
    # The full path: `<dir>\sshd_config` is no substring of the bastion's
    # `<dir>\jump_sshd_config`.
    $needle = $ConfigPath.ToLowerInvariant()
    @(Get-CimInstance -ClassName Win32_Process -Filter "Name='sshd.exe'" |
            Where-Object { $null -ne $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($needle) })
}

function Get-SshdMasterPid([string]$ConfigPath = $Config) {
    # The listener: a fixture sshd whose parent is not itself a fixture sshd.
    $procs = Get-FixtureSshdProcess $ConfigPath
    $pids = @($procs | ForEach-Object { [int]$_.ProcessId })
    $master = $procs | Where-Object { $pids -notcontains [int]$_.ParentProcessId } | Select-Object -First 1
    if ($null -eq $master) {
        return $null
    }
    return [int]$master.ProcessId
}

function Get-SshdDescendantPid([int]$RootPid) {
    # sshd / sshd-session processes below $RootPid, collected by parent PID
    # (never by name alone), so another sshd on the host is never touched.
    $all = @(Get-CimInstance -ClassName Win32_Process | Where-Object { $_.Name -like 'sshd*' })
    $found = [Collections.Generic.List[int]]::new()
    $frontier = @($RootPid)
    while ($frontier.Count -gt 0) {
        $next = @($all | Where-Object { $frontier -contains [int]$_.ParentProcessId } |
                ForEach-Object { [int]$_.ProcessId } | Where-Object { -not $found.Contains($_) })
        foreach ($child in $next) {
            $found.Add($child)
        }
        $frontier = $next
    }
    # Unrolled on return: callers wrap in @(), so none yields an empty array.
    return $found.ToArray()
}

function Show-SshdDiagnostic([hashtable]$Sshd = $MainSshd) {
    # Best effort: never let a diagnostics hiccup mask the original failure.
    try {
        Write-SshdDiagnostic $Sshd
    } catch {
        Write-FixtureLog "diagnostics failed: $($_.Exception.Message)"
    }
}

function Write-SshdDiagnostic([hashtable]$Sshd) {
    Write-FixtureLog "---- diagnostics ($($Sshd.Name)) ----"
    if (Test-Path -LiteralPath $Sshd.Log) {
        $lines = Read-SharedLogLine $Sshd.Log
        if ($null -eq $lines) {
            Write-FixtureLog "sshd log ($($Sshd.Log)) is locked; not shown"
        } else {
            Write-FixtureLog "sshd log ($($Sshd.Log), last 80 lines):"
            $lines | Select-Object -Last 80 | ForEach-Object { Write-FixtureLog "  | $_" }
        }
    } else {
        Write-FixtureLog "no sshd log at $($Sshd.Log)"
    }
    if (Test-Path -LiteralPath $Sshd.Config) {
        Write-FixtureLog "sshd -t -f $($Sshd.Config) (as $([Environment]::UserName)):"
        $out = & (Join-Path $OpenSshDir 'sshd.exe') -t -f $Sshd.Config 2>&1 | Out-String
        Write-FixtureLog "  exit $LASTEXITCODE"
        $out -split "`r?`n" | Where-Object { $_ } | ForEach-Object { Write-FixtureLog "  | $_" }
    }
    $task = Get-ScheduledTask -TaskName $Sshd.Task -ErrorAction SilentlyContinue
    if ($null -ne $task) {
        $info = Get-ScheduledTaskInfo -TaskName $Sshd.Task
        Write-FixtureLog ("task {0}: state {1}, last result 0x{2:X8}, last run {3}" -f
            $Sshd.Task, $task.State, $info.LastTaskResult, $info.LastRunTime)
    }
    Get-FixtureSshdProcess $Sshd.Config | ForEach-Object {
        Write-FixtureLog "  process $($_.ProcessId) (parent $($_.ParentProcessId)): $($_.CommandLine)"
    }
    try {
        Get-WinEvent -LogName 'OpenSSH/Operational' -MaxEvents 15 -ErrorAction Stop |
            Sort-Object TimeCreated | ForEach-Object {
                Write-FixtureLog "  event $($_.TimeCreated.ToString('HH:mm:ss')) [$($_.LevelDisplayName)] $($_.Message)"
            }
    } catch {
        Write-FixtureLog "  (no OpenSSH/Operational events: $($_.Exception.Message))"
    }
    Write-FixtureLog '---- end diagnostics ----'
}

function Register-SshdTask([hashtable]$Sshd = $MainSshd) {
    # A scheduled task, not a service: it runs sshd.exe in plain foreground
    # mode (-D) as SYSTEM -- SYSTEM is what lets Win32-OpenSSH log another
    # user on -- with no service-control handshake to fail.
    $sshdExe = Join-Path $OpenSshDir 'sshd.exe'
    $action = New-ScheduledTaskAction -Execute $sshdExe -Argument "-D -f `"$($Sshd.Config)`" -E `"$($Sshd.Log)`""
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $Sshd.Task -Action $action -Principal $principal -Settings $settings `
        -Description "termiHub native sshd test fixture ($($Sshd.Name))" -Force | Out-Null
}

function Resume-Fixture([hashtable]$Sshd = $MainSshd) {
    $tcpPort = [int](Get-Content -LiteralPath $Sshd.PortFile)
    try {
        Start-ScheduledTask -TaskName $Sshd.Task
    } catch {
        Show-SshdDiagnostic $Sshd
        throw
    }
    $graceEnd = [DateTime]::UtcNow.AddSeconds(3)
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while (-not (Test-Listening $tcpPort)) {
        # sshd exits at once on a config / host key error: fail fast then
        # (after a short grace, while the task may still be spawning it).
        $state = (Get-ScheduledTask -TaskName $Sshd.Task).State
        $gone = [DateTime]::UtcNow -gt $graceEnd -and $state -ne 'Running' -and $null -eq (Get-SshdMasterPid $Sshd.Config)
        if ($gone -or [DateTime]::UtcNow -gt $deadline) {
            Show-SshdDiagnostic $Sshd
            throw "$($Sshd.Name) did not listen on 127.0.0.1:$tcpPort (task state $state)"
        }
        Start-Sleep -Milliseconds 200
    }
    Write-FixtureLog ("{0} listening on 127.0.0.1:{1} (pid {2}, task {3})" -f
        $Sshd.Name, $tcpPort, (Get-SshdMasterPid $Sshd.Config), $Sshd.Task)
}

function Wait-FixtureProcess([object[]]$Processes, [int]$Seconds = 15) {
    # A stopped process keeps its files open until it is really gone.
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    foreach ($proc in $Processes) {
        $left = [int][Math]::Ceiling(($deadline - [DateTime]::UtcNow).TotalSeconds)
        Wait-Process -InputObject $proc -Timeout ([Math]::Max(1, $left)) -ErrorAction SilentlyContinue
    }
}

function Suspend-Fixture([hashtable]$Sshd = $MainSshd) {
    # The master and every sshd it spawned (collected before the master goes),
    # so an established session is severed along with the listener.
    $victims = @()
    $masterPid = Get-SshdMasterPid $Sshd.Config
    if ($null -ne $masterPid) {
        $victims = @(Get-SshdDescendantPid $masterPid) + @($masterPid)
    }
    if (Get-ScheduledTask -TaskName $Sshd.Task -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $Sshd.Task -ErrorAction SilentlyContinue
    }
    $stopped = [Collections.Generic.List[object]]::new()
    foreach ($victim in $victims) {
        $proc = Get-Process -Id $victim -ErrorAction SilentlyContinue
        if ($null -ne $proc -and $proc.ProcessName -like 'sshd*') {
            Stop-Process -InputObject $proc -Force -ErrorAction SilentlyContinue
            $stopped.Add($proc)
        }
    }
    Wait-FixtureProcess $stopped.ToArray()
    if (Test-Path -LiteralPath $Sshd.PortFile) {
        $tcpPort = [int](Get-Content -LiteralPath $Sshd.PortFile)
        if (-not (Wait-Listening $tcpPort $false)) {
            throw "$($Sshd.Name) still listening on 127.0.0.1:$tcpPort after stop"
        }
    }
}

function Get-GatewaySessionCount {
    # The connections the bastion is serving: its master's sshd children (one
    # per connection; a console app's conhost.exe child is not one). 0 while
    # the bastion is down.
    $masterPid = Get-SshdMasterPid $JumpConfig
    if ($null -eq $masterPid) {
        return 0
    }
    return @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=$masterPid" |
            Where-Object { $_.Name -like 'sshd*' }).Count
}

function Get-DescendantProcess([int]$RootPid) {
    # Every process below $RootPid, of any name, collected by parent PID.
    $all = @(Get-CimInstance -ClassName Win32_Process)
    $found = [Collections.Generic.List[object]]::new()
    $seen = [Collections.Generic.HashSet[int]]::new()
    $frontier = @($RootPid)
    while ($frontier.Count -gt 0) {
        $next = @($all | Where-Object {
                $frontier -contains [int]$_.ParentProcessId -and [int]$_.ProcessId -ne $RootPid -and
                -not $seen.Contains([int]$_.ProcessId)
            })
        foreach ($proc in $next) {
            [void]$seen.Add([int]$proc.ProcessId)
            $found.Add($proc)
        }
        $frontier = @($next | ForEach-Object { [int]$_.ProcessId })
    }
    # Unrolled on return: callers wrap in @(), so none yields an empty array.
    return $found.ToArray()
}

function Write-FixtureSession {
    # JSON for the harness (termihub_harness/native_ssh.py), which picks the
    # login user's terminal connections out of it.
    $masterPid = Get-SshdMasterPid
    $procs = @()
    if ($null -ne $masterPid) {
        $procs = @(Get-DescendantProcess $masterPid | ForEach-Object {
                [ordered]@{
                    pid  = [int]$_.ProcessId
                    ppid = [int]$_.ParentProcessId
                    name = [string]$_.Name
                    cmd  = [string]$_.CommandLine
                }
            })
    }
    Write-Output (ConvertTo-Json -InputObject ([ordered]@{ master = $masterPid; processes = $procs }) -Depth 4 -Compress)
}

function Write-FixtureClientPort([string]$PidList) {
    # JSON for the harness, so it can tell its own app's connection from a
    # parallel worker's (#6600):
    #   ports       {"<pid>": <client port>} for the named connections of the
    #               main sshd whose port is known exactly (the TCP table, else
    #               the sshd log). A connection whose port is not known yet,
    #               or that is no direct child of the master, is left out.
    #   connections every connection of the main sshd (the master's direct
    #               sshd* children) with its creation time (Unix ms).
    #   sockets     every server-side socket on the listen port with its
    #               client port, owning PID and creation time (Unix ms).
    # On the runner the master owns every accepted socket and sshd keeps its
    # log locked (#6882), so "ports" often stays empty; the harness then pairs
    # connections with sockets in creation order (termihub_harness/native_ssh.py).
    $ports = [ordered]@{}
    $connections = @()
    $sockets = @()
    $masterPid = Get-SshdMasterPid
    $tokens = @($PidList -split '[\s,]+' | Where-Object { $_ })
    if ($null -ne $masterPid) {
        $children = @(Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId=$masterPid" |
                Where-Object { [string]$_.Name -like 'sshd*' })
        $connectionPids = @($children | ForEach-Object { [int]$_.ProcessId })
        $connections = @($children | ForEach-Object {
                [ordered]@{ pid = [int]$_.ProcessId; created = ConvertTo-UnixMillisecond $_.CreationDate }
            })
        $table = @(Get-FixtureServerSocket)
        $sockets = @($table | ForEach-Object {
                [ordered]@{
                    port    = [int]$_.RemotePort
                    owner   = [int]$_.OwningProcess
                    created = ConvertTo-UnixMillisecond $_.CreationTime
                }
            })
        $wanted = @($tokens | ForEach-Object { [int]$_ } | Where-Object { $connectionPids -contains $_ })
        if ($wanted.Count -gt 0) {
            Add-ClientPortFromTcpTable -Wanted $wanted -Ports $ports -Table $table
            $missing = @($wanted | Where-Object { -not $ports.Contains("$_") })
            if ($missing.Count -gt 0) {
                # The log is only the fallback: a problem reading it leaves
                # those connections out ("port not known yet") rather than
                # failing the action (#6709).
                try {
                    Add-ClientPortFromLog $missing $ports
                } catch {
                    Write-FixtureLog "client-ports: sshd log not read: $($_.Exception.Message)"
                }
            }
        }
    }
    $result = [ordered]@{ ports = $ports; connections = $connections; sockets = $sockets }
    Write-Output (ConvertTo-Json -InputObject $result -Depth 4 -Compress)
}

function ConvertTo-UnixMillisecond($When) {
    # A CIM / TCP-table timestamp as Unix milliseconds, $null when unknown.
    if ($null -eq $When) {
        return $null
    }
    try {
        return [DateTimeOffset]::new(([datetime]$When).ToUniversalTime()).ToUnixTimeMilliseconds()
    } catch {
        return $null
    }
}

function Get-FixtureServerSocket {
    # The main sshd's established server-side sockets (local port = its
    # listen port). A closing socket is left out: it may outlive its
    # connection's process and would shift the creation-order pairing.
    $listenPort = [int]((Get-Content -LiteralPath $PortFile -Raw).Trim())
    @(Get-NetTCPConnection -LocalPort $listenPort -State Established -ErrorAction SilentlyContinue)
}

function Add-ClientPortFromTcpTable([int[]]$Wanted, $Ports, [object[]]$Table) {
    # An inherited socket stays owned by the process that accepted it (the
    # master), so this finds a connection only when it owns its own socket.
    foreach ($socket in $Table) {
        $owner = [int]$socket.OwningProcess
        if ($Wanted -contains $owner) {
            $Ports["$owner"] = [int]$socket.RemotePort
        }
    }
}

function Add-ClientPortFromLog([int[]]$Wanted, $Ports) {
    # Win32-OpenSSH prefixes each line of its -E log with the writing PID.
    # The last match wins, so a reused PID's older line is overridden by the
    # line the live connection wrote.
    if (-not (Test-Path -LiteralPath $LogFile)) {
        return
    }
    $pattern = '^(?<pid>\d+) .*?(?:Connection from \S+ port (?<port>\d+) on |Accepted \S+ for \S+ from \S+ port (?<port>\d+)\b)'
    $lines = Read-SharedLogLine $LogFile
    if ($null -eq $lines) {
        Write-FixtureLog "client-ports: $LogFile is locked; its connections are left out"
        return
    }
    foreach ($line in $lines) {
        $match = [regex]::Match($line, $pattern)
        if ($match.Success -and $Wanted -contains [int]$match.Groups['pid'].Value) {
            $Ports[$match.Groups['pid'].Value] = [int]$match.Groups['port'].Value
        }
    }
}

function Read-SharedLogLine([string]$Path, [int]$Attempts = 5, [int]$DelayMs = 200) {
    # The lines of an sshd log that sshd still has open for writing, or $null
    # when it stays unreadable. It is shared rather than locked, and a sharing
    # violation (a per-connection sshd can hold the log without sharing reads,
    # #6709) is retried briefly before giving up.
    for ($attempt = 1; $attempt -le $Attempts; $attempt++) {
        try {
            $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read,
                [IO.FileShare]'ReadWrite, Delete')
        } catch {
            if ($attempt -lt $Attempts) {
                Start-Sleep -Milliseconds $DelayMs
            }
            continue
        }
        $reader = [IO.StreamReader]::new($stream)
        try {
            $lines = [Collections.Generic.List[string]]::new()
            while ($null -ne ($line = $reader.ReadLine())) {
                $lines.Add($line)
            }
            return , $lines.ToArray()
        } finally {
            $reader.Dispose()
        }
    }
    return $null
}

function Stop-FixtureSession([string]$PidList) {
    # Each PID must name a connection of the main sshd (a direct child of its
    # master), so nothing else on the host is ever touched. The connection's
    # process goes first, so the client sees the link drop rather than a
    # clean shell exit; the processes below it (collected before) follow.
    #
    # A PID that is no longer a connection is skipped, not an error: the
    # harness lists sessions and kills them in two steps, and a connection
    # that ended in between (its client closed it, or a parallel test's
    # session finished) is already gone, which is what was asked (#6353).
    # It is never killed: a reused PID may name something else by now.
    # Then it waits until every killed connection has really exited, so the
    # caller's next look at the sessions no longer sees it.
    $masterPid = Get-SshdMasterPid
    if ($null -eq $masterPid) {
        throw 'the fixture sshd is not running'
    }
    $tokens = @($PidList -split '[\s,]+' | Where-Object { $_ })
    if ($tokens.Count -eq 0) {
        throw 'kill-sessions needs -Pids'
    }
    $below = @(Get-DescendantProcess $masterPid)
    $killed = [Collections.Generic.List[int]]::new()
    foreach ($token in $tokens) {
        $id = [int]$token
        $connection = @($below | Where-Object { [int]$_.ProcessId -eq $id -and [int]$_.ParentProcessId -eq $masterPid })
        if ($connection.Count -eq 0) {
            Write-FixtureLog "pid $id is no connection of the fixture sshd (master $masterPid) any more; already gone, skipped"
            continue
        }
        $victims = @($id) + @(Get-DescendantProcess $id | ForEach-Object { [int]$_.ProcessId })
        foreach ($victim in $victims) {
            try {
                Stop-Process -Id $victim -Force -ErrorAction Stop
            } catch {
                # No such process: it exited on its own (or with its parent).
                # Anything else (access denied) is logged; the wait below
                # then fails if the connection itself survived.
                if ($_.FullyQualifiedErrorId -notlike 'NoProcessFoundForGivenId*') {
                    Write-FixtureLog "could not stop pid $victim of connection ${id}: $($_.Exception.Message)"
                }
            }
        }
        $killed.Add($id)
        Write-FixtureLog "dropping connection $id (pids $($victims -join ' '))"
    }
    if ($killed.Count -eq 0) {
        return
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ($true) {
        $alive = @($killed | Where-Object { $null -ne (Get-Process -Id $_ -ErrorAction SilentlyContinue) })
        if ($alive.Count -eq 0) {
            Write-FixtureLog "dropped connection(s) $($killed -join ' ')"
            return
        }
        if ((Get-Date) -ge $deadline) {
            throw "connection(s) $($alive -join ' ') of the fixture sshd (master $masterPid) still run 15s after the kill"
        }
        Start-Sleep -Milliseconds 200
    }
}

function Test-Fixture([int]$TcpPort, [hashtable]$Sshd = $MainSshd) {
    $ssh = Join-Path $OpenSshDir 'ssh.exe'
    $opts = @('-i', $ClientKey, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL', '-o', 'LogLevel=ERROR',
        '-o', 'ConnectTimeout=15')
    $who = (& $ssh -p $TcpPort @opts "$TestUser@127.0.0.1" whoami | Out-String).Trim()
    # cmd.exe / PowerShell print `HOST\user`; a Git Bash / MSYS2 DefaultShell's
    # `whoami` prints the bare user name (#5015).
    if ($LASTEXITCODE -ne 0 -or ($who -notlike "*\$TestUser" -and $who -ne $TestUser)) {
        Show-SshdDiagnostic $Sshd
        throw "ssh login as $TestUser on 127.0.0.1:$TcpPort failed (exit $LASTEXITCODE, whoami '$who'); log: $($Sshd.Log)"
    }
    $sftp = Join-Path $OpenSshDir 'sftp.exe'
    'pwd' | & $sftp -b - -P $TcpPort @opts "$TestUser@127.0.0.1" | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Show-SshdDiagnostic $Sshd
        throw "sftp subsystem on 127.0.0.1:$TcpPort failed (exit $LASTEXITCODE); log: $($Sshd.Log)"
    }
    Write-FixtureLog "self-test ok: ssh + sftp as $TestUser on 127.0.0.1:$TcpPort ($($Sshd.Name))"
}

function Get-OpenSshDefaultShell {
    # The DefaultShell value, or '' when unset (OpenSSH then uses cmd.exe).
    if (-not (Test-Path -LiteralPath $OpenSshKey)) {
        return ''
    }
    $property = (Get-ItemProperty -LiteralPath $OpenSshKey).PSObject.Properties['DefaultShell']
    if ($null -eq $property) {
        return ''
    }
    return [string]$property.Value
}

function Set-OpenSshDefaultShell([string]$Value) {
    # '' removes the value. The key is created only when missing: New-Item
    # -Force on an existing registry key would wipe its other values.
    if ($Value) {
        if (-not (Test-Path -LiteralPath $OpenSshKey)) {
            New-Item -Path $OpenSshKey | Out-Null
        }
        New-ItemProperty -LiteralPath $OpenSshKey -Name DefaultShell -Value $Value -PropertyType String -Force |
            Out-Null
    } elseif ((Get-OpenSshDefaultShell) -ne '') {
        Remove-ItemProperty -LiteralPath $OpenSshKey -Name DefaultShell
    }
}

function Resolve-DefaultShell([string]$Name) {
    switch ($Name) {
        'cmd' { return '' }
        'powershell' { return (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') }
        'bash' {
            # Git for Windows' bin\bash.exe (it sets MSYSTEM, like the Git Bash
            # launcher): next to the git.exe on PATH (Git\cmd or
            # Git\mingw64\bin), else the default install.
            $roots = [Collections.Generic.List[string]]::new()
            $git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -ne $git) {
                $dir = Split-Path -Parent $git.Source
                for ($i = 0; $i -lt 3 -and $dir; $i++) {
                    $dir = Split-Path -Parent $dir
                    if ($dir) {
                        $roots.Add($dir)
                    }
                }
            }
            $roots.Add((Join-Path $env:ProgramFiles 'Git'))
            foreach ($root in $roots) {
                $bash = Join-Path $root 'bin\bash.exe'
                if (Test-Path -LiteralPath $bash) {
                    return $bash
                }
            }
            throw "Git Bash (Git for Windows' bin\bash.exe) not found under: $($roots -join ', ')"
        }
    }
    throw "unknown -DefaultShell '$Name'"
}

function Set-FixtureDefaultShell([string]$Name) {
    # Record the value it replaces first (once: a second up keeps the oldest),
    # so down restores the host's own setting.
    $value = Resolve-DefaultShell $Name
    if (-not (Test-Path -LiteralPath $PreviousShellFile)) {
        $utf8NoBom = [Text.UTF8Encoding]::new($false)
        [IO.File]::WriteAllText($PreviousShellFile, (Get-OpenSshDefaultShell), $utf8NoBom)
    }
    Set-OpenSshDefaultShell $value
    Write-FixtureLog "OpenSSH DefaultShell: $(if ($value) { $value } else { '<unset> (cmd.exe)' })"
}

function Restore-FixtureDefaultShell {
    if (-not (Test-Path -LiteralPath $PreviousShellFile)) {
        return
    }
    # Not Get-Content -Raw: it returns nothing for an empty file (the value was
    # unset), which even a [string] cast leaves null, so .Trim() threw and down
    # stopped halfway.
    $previous = [IO.File]::ReadAllText($PreviousShellFile)
    Set-OpenSshDefaultShell $previous.Trim()
    Remove-Item -LiteralPath $PreviousShellFile -Force
    Write-FixtureLog "OpenSSH DefaultShell restored to $(if ($previous.Trim()) { $previous.Trim() } else { '<unset>' })"
}

function Write-FixtureEnvironment([bool]$ToGitHubEnv) {
    $vars = [ordered]@{
        TERMIHUB_NATIVE_SSHD             = '1'
        TERMIHUB_NATIVE_SSHD_PORT        = (Get-Content -LiteralPath $PortFile).Trim()
        TERMIHUB_NATIVE_SSHD_USER        = $TestUser
        TERMIHUB_NATIVE_SSHD_KEY         = $ClientKey
        TERMIHUB_NATIVE_SSHD_HOST_PUBKEY = "$HostKey.pub"
        TERMIHUB_NATIVE_SSHD_DIR         = $Dir
    }
    if (Test-Path -LiteralPath $AgentCopy) {
        $vars['TERMIHUB_NATIVE_SSHD_AGENT_BIN'] = $AgentCopy
    }
    if (Test-Path -LiteralPath $PasswordFile) {
        $vars['TERMIHUB_NATIVE_SSHD_PASSWORD'] = (Get-Content -LiteralPath $PasswordFile).Trim()
    }
    if (Test-Path -LiteralPath $JumpPortFile) {
        $vars['TERMIHUB_NATIVE_SSHD_JUMP_PORT'] = (Get-Content -LiteralPath $JumpPortFile).Trim()
    }
    if ($vars.Contains('TERMIHUB_NATIVE_SSHD_PASSWORD') -and $env:GITHUB_ACTIONS) {
        # A throwaway test password, but keep it out of the job log anyway:
        # masked before the export lines below print it.
        [Console]::Error.WriteLine("::add-mask::$($vars['TERMIHUB_NATIVE_SSHD_PASSWORD'])")
    }
    foreach ($name in $vars.Keys) {
        Write-Output "export $name='$($vars[$name])'"
    }
    if ($ToGitHubEnv) {
        if (-not $env:GITHUB_ENV) {
            throw '-GitHubEnv given but GITHUB_ENV is not set'
        }
        $vars.Keys | ForEach-Object { "$_=$($vars[$_])" } |
            Add-Content -LiteralPath $env:GITHUB_ENV -Encoding utf8
    }
}

function Invoke-Up([int]$ListenPort, [string]$AgentSource, [bool]$ToGitHubEnv, [string]$Shell, [bool]$WithJump) {
    Assert-Admin
    if ((Test-Path -LiteralPath $Dir) -or (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) -or
        (Get-ScheduledTask -TaskName $JumpTaskName -ErrorAction SilentlyContinue) -or
        (Get-ScheduledTask -TaskName "$VariantTaskPrefix*" -ErrorAction SilentlyContinue) -or
        (Get-Service -Name $LegacyServiceName -ErrorAction SilentlyContinue)) {
        Write-FixtureLog 'previous fixture found; tearing it down first'
        Invoke-Down
    }
    Install-OpenSshServer
    $userPassword = Initialize-TestUser

    New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    # The test user may read/execute inside (the agent copy); keys are tightened below.
    Invoke-Native 'icacls.exe' @($Dir, '/inheritance:r', '/Q',
        '/grant:r', "${SidSystem}:(OI)(CI)F", '/grant:r', "${SidAdmins}:(OI)(CI)F",
        '/grant:r', "${TestUser}:(OI)(CI)RX")

    Invoke-SshKeygen $HostKey 'termihub-native-sshd-host'
    Invoke-SshKeygen $ClientKey 'termihub-native-sshd-client'
    $fixtureKeys = Get-Content -LiteralPath (Join-Path $RepoRoot 'tests\fixtures\ssh-keys\authorized_keys')
    $clientPub = Get-Content -LiteralPath "$ClientKey.pub"
    $utf8NoBom = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllText($AuthKeys, ((@($fixtureKeys) + @($clientPub)) -join "`n") + "`n", $utf8NoBom)

    Protect-FixtureFile $HostKey @("${SidSystem}:F", "${SidAdmins}:F")
    Protect-FixtureFile $ClientKey @("${SidSystem}:F", "${SidAdmins}:F", "$([Environment]::UserName):F")
    Protect-FixtureFile $AuthKeys @("${SidSystem}:F", "${SidAdmins}:F", "${TestUser}:R")
    if ($PasswordLogin) {
        [IO.File]::WriteAllText($PasswordFile, $userPassword + "`n", $utf8NoBom)
        Protect-FixtureFile $PasswordFile @("${SidSystem}:F", "${SidAdmins}:F", "$([Environment]::UserName):F")
    }

    if ($AgentSource) {
        New-Item -ItemType Directory -Path (Split-Path $AgentCopy) -Force | Out-Null
        Copy-Item -LiteralPath $AgentSource -Destination $AgentCopy -Force
    }

    if ($ListenPort -eq 0) {
        $ListenPort = Get-FreePort
    }
    Set-Content -LiteralPath $PortFile -Value $ListenPort -Encoding ascii
    Write-SshdConfig $ListenPort

    if ($Shell) {
        # Before the self-test, so the login proves the chosen shell too.
        Set-FixtureDefaultShell $Shell
    }

    Register-SshdTask
    Resume-Fixture
    Test-Fixture $ListenPort

    if ($WithJump) {
        # The bastion: the same user, keys and auth on its own port. Its self-
        # test is a direct login; the jump-host suite proves the forwarding.
        $jumpPort = Get-FreePort ($ListenPort + 1)
        Set-Content -LiteralPath $JumpPortFile -Value $jumpPort -Encoding ascii
        Write-SshdConfig $jumpPort $JumpConfig
        Register-SshdTask $JumpSshd
        Resume-Fixture $JumpSshd
        Test-Fixture $jumpPort $JumpSshd
    }
    Write-FixtureEnvironment $ToGitHubEnv
}

# ── Fixture-specific hosts (#7324) ────────────────────────────────────────────
function Get-VariantSshd([string]$Name) {
    # The sshd instance of variant $Name, in the shape of $MainSshd.
    if ($Name -cnotmatch '^[a-z0-9-]+$') {
        throw "-Variant needs a name of [a-z0-9-] (got '$Name')"
    }
    $variantDir = Join-Path $VariantsDir $Name
    return @{
        Name     = "variant $Name sshd"
        Task     = "$VariantTaskPrefix$Name"
        Dir      = $variantDir
        Config   = Join-Path $variantDir 'sshd_config'
        Log      = Join-Path $variantDir 'sshd.log'
        PortFile = Join-Path $variantDir 'port'
    }
}

function Get-VariantSshdList {
    # Every variant that left a task or a directory behind, so down also finds
    # one whose directory is already gone (or whose task never registered).
    $names = [Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
    Get-ScheduledTask -TaskName "$VariantTaskPrefix*" -ErrorAction SilentlyContinue | ForEach-Object {
        [void]$names.Add($_.TaskName.Substring($VariantTaskPrefix.Length))
    }
    if (Test-Path -LiteralPath $VariantsDir) {
        Get-ChildItem -LiteralPath $VariantsDir -Directory | ForEach-Object { [void]$names.Add($_.Name) }
    }
    foreach ($name in $names) {
        if ($name -cmatch '^[a-z0-9-]+$') {
            Get-VariantSshd $name
        }
    }
}

function Get-VariantConfigLine([string]$VariantDir, [bool]$WithBanner, [bool]$WithSftpOnly) {
    # What a variant's sshd_config adds to the base config.
    $lines = [Collections.Generic.List[string]]::new()
    if ($WithBanner) {
        $lines.Add("Banner $((Join-Path $VariantDir 'banner.txt') -replace '\\', '/')")
    }
    if ($WithSftpOnly) {
        # Every session is the SFTP server: a shell or exec request is refused
        # ("This service allows sftp connections only."), as on ssh-sftp-only.
        $lines.Add('ForceCommand internal-sftp')
    }
    # Unrolled on return: callers wrap in @(), so none yields an empty array.
    return $lines.ToArray()
}

function Write-VariantBanner([string]$VariantDir) {
    # The pre-auth banner, as the ssh-banner image shows it.
    $rule = '=' * 56
    $text = @(
        $rule
        "  $BannerMarker"
        '  This is a termiHub test server (native sshd fixture, #7324).'
        $rule
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $VariantDir 'banner.txt'), $text + "`n", [Text.UTF8Encoding]::new($false))
}

function Get-TestUserProfilePath {
    # The test user's profile dir: Win32-OpenSSH creates it at the first login
    # (up's self-test), and every session and SFTP browser starts there.
    $sid = Get-TestUserSid
    if ($null -eq $sid) {
        throw "the test user $TestUser does not exist (run 'up' first)"
    }
    $userProfile = Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } |
        Select-Object -First 1
    if ($null -eq $userProfile -or -not $userProfile.LocalPath -or
        -not (Test-Path -LiteralPath $userProfile.LocalPath)) {
        throw "the test user $TestUser has no profile directory yet (its first login creates it)"
    }
    return [string]$userProfile.LocalPath
}

function ConvertTo-SftpPath([string]$Path) {
    # C:\Users\u as Win32-OpenSSH's SFTP server names it: /C:/Users/u.
    return '/' + ($Path -replace '\\', '/')
}

function Initialize-ReadOnlyFile([string]$ProfilePath) {
    # A file the test user can read and not write, in its own profile: what
    # the root-owned /etc/hostname is on the ssh-sftp-only container.
    $readOnlyDir = Join-Path $ProfilePath $ReadOnlyDirName
    New-Item -ItemType Directory -Path $readOnlyDir -Force | Out-Null
    $file = Join-Path $readOnlyDir $ReadOnlyFileName
    [IO.File]::WriteAllText($file, "termihub-native-sshd-fixture`n", [Text.UTF8Encoding]::new($false))
    Protect-FixtureFile $file @("${SidSystem}:F", "${SidAdmins}:F", "${TestUser}:R")
    Write-FixtureLog "read-only file for $TestUser at $file"
}

function Remove-ReadOnlyFile {
    # Best effort, and only the fixed path under the test user's own profile
    # (which goes with the user anyway).
    $sid = Get-TestUserSid
    if ($null -eq $sid) {
        return
    }
    try {
        $userProfile = Get-CimInstance -ClassName Win32_UserProfile | Where-Object { $_.SID -eq $sid } |
            Select-Object -First 1
        if ($null -eq $userProfile -or -not $userProfile.LocalPath) {
            return
        }
        $readOnlyDir = Join-Path $userProfile.LocalPath $ReadOnlyDirName
        if (Test-Path -LiteralPath $readOnlyDir) {
            Remove-Item -LiteralPath $readOnlyDir -Recurse -Force
        }
    } catch {
        Write-FixtureLog "read-only file not removed: $($_.Exception.Message)"
    }
}

function Get-SelfTestOption([string]$LogLevel = 'ERROR') {
    # -n: no stdin, so a command the server never ends cannot wait on ours.
    @('-n', '-i', $ClientKey, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes',
        '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=NUL', '-o', "LogLevel=$LogLevel",
        '-o', 'ConnectTimeout=15')
}

function Test-ExecAnswersAsUser([string]$Output) {
    # Whether `whoami` ran: cmd.exe / PowerShell print HOST\user, Git Bash the
    # bare user name (as in Test-Fixture).
    $lines = @($Output -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    return @($lines | Where-Object { $_ -like "*\$TestUser" -or $_ -eq $TestUser }).Count -gt 0
}

function Test-Variant([int]$TcpPort, [hashtable]$Sshd, [bool]$WithBanner, [bool]$WithSftpOnly) {
    $ssh = Join-Path $OpenSshDir 'ssh.exe'
    if ($WithSftpOnly) {
        $sftp = Join-Path $OpenSshDir 'sftp.exe'
        $opts = @(Get-SelfTestOption | Where-Object { $_ -ne '-n' })
        'pwd' | & $sftp -b - -P $TcpPort @opts "$TestUser@127.0.0.1" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Show-SshdDiagnostic $Sshd
            throw "sftp on the SFTP-only host 127.0.0.1:$TcpPort failed (exit $LASTEXITCODE); log: $($Sshd.Log)"
        }
        $opts = @(Get-SelfTestOption)
        $refused = (& $ssh -p $TcpPort @opts "$TestUser@127.0.0.1" whoami 2>&1 | ForEach-Object { "$_" } |
                Out-String).Trim()
        if (Test-ExecAnswersAsUser $refused) {
            Show-SshdDiagnostic $Sshd
            throw "the SFTP-only host 127.0.0.1:$TcpPort ran a command ('$refused'): ForceCommand internal-sftp did not take"
        }
        Write-FixtureLog "self-test ok: sftp works and exec is refused ('$refused') on 127.0.0.1:$TcpPort ($($Sshd.Name))"
    } else {
        Test-Fixture $TcpPort $Sshd
    }
    if ($WithBanner) {
        # The client prints the pre-auth banner to stderr from LogLevel INFO on.
        $opts = @(Get-SelfTestOption 'INFO')
        $shown = (& $ssh -p $TcpPort @opts "$TestUser@127.0.0.1" whoami 2>&1 | ForEach-Object { "$_" } |
                Out-String)
        if ($shown.IndexOf($BannerMarker, [StringComparison]::Ordinal) -lt 0) {
            Show-SshdDiagnostic $Sshd
            throw "the banner host 127.0.0.1:$TcpPort showed no pre-auth banner (got '$($shown.Trim())')"
        }
        Write-FixtureLog "self-test ok: pre-auth banner shown on 127.0.0.1:$TcpPort ($($Sshd.Name))"
    }
}

function Invoke-VariantUp([string]$Name, [int]$WantPort, [bool]$WithBanner, [bool]$WithSftpOnly) {
    Assert-Admin
    Assert-State
    $sshd = Get-VariantSshd $Name
    # One caller at a time: parallel test workers may bring the same variant up.
    $mutex = [Threading.Mutex]::new($false, "Global\termihub-native-sshd-variant-$Name")
    $held = $false
    try {
        try {
            $held = $mutex.WaitOne([TimeSpan]::FromSeconds(90))
        } catch [Threading.AbandonedMutexException] {
            # The previous holder died mid-way: the lock is ours, start over.
            $held = $true
        }
        if (-not $held) {
            throw "timed out waiting for another variant-up of $Name"
        }
        New-Item -ItemType Directory -Path $sshd.Dir -Force | Out-Null
        $tcpPort = $WantPort
        if (Test-Path -LiteralPath $sshd.PortFile) {
            $tcpPort = [int](Get-Content -LiteralPath $sshd.PortFile)
            if ($WantPort -ne 0 -and $WantPort -ne $tcpPort) {
                throw "variant $Name already runs on port $tcpPort, not $WantPort"
            }
        } elseif ($tcpPort -eq 0) {
            throw 'variant-up of a new variant needs -Port'
        }
        Suspend-Fixture $sshd
        # Our own variant is down now: anything still listening is someone else.
        if (Test-Listening $tcpPort) {
            throw "variant ${Name}: port $tcpPort is already taken"
        }
        $profilePath = Get-TestUserProfilePath
        if ($WithBanner) {
            Write-VariantBanner $sshd.Dir
        }
        if ($WithSftpOnly) {
            Initialize-ReadOnlyFile $profilePath
        }
        Set-Content -LiteralPath $sshd.PortFile -Value $tcpPort -Encoding ascii
        Write-SshdConfig $tcpPort $sshd.Config @(Get-VariantConfigLine $sshd.Dir $WithBanner $WithSftpOnly)
        & (Join-Path $OpenSshDir 'sshd.exe') -t -f $sshd.Config 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Show-SshdDiagnostic $sshd
            throw "variant ${Name}: sshd rejects its config $($sshd.Config)"
        }
        Register-SshdTask $sshd
        Resume-Fixture $sshd
        Test-Variant $tcpPort $sshd $WithBanner $WithSftpOnly
        $sftpHome = ConvertTo-SftpPath $profilePath
        [IO.File]::WriteAllText((Join-Path $sshd.Dir 'home_path'), $sftpHome + "`n", [Text.UTF8Encoding]::new($false))
        Write-FixtureLog "variant $Name sshd listening on 127.0.0.1:$tcpPort (home $sftpHome)"
        Write-Output $sftpHome
    } finally {
        if ($held) {
            try {
                $mutex.ReleaseMutex()
            } catch {
                # Released with the process if this is not the thread that took it.
                Write-FixtureLog "variant $Name lock not released here: $($_.Exception.Message)"
            }
        }
        $mutex.Dispose()
    }
}

function Write-VariantLog([string]$Name) {
    $sshd = Get-VariantSshd $Name
    if (-not (Test-Path -LiteralPath $sshd.Log)) {
        throw "variant $Name has no log (run variant-up first)"
    }
    $lines = Read-SharedLogLine $sshd.Log
    if ($null -eq $lines) {
        throw "variant ${Name}: $($sshd.Log) is locked"
    }
    $lines | ForEach-Object { Write-Output $_ }
}

function Stop-FixtureBinaryProcess {
    # The agent copied under $Dir leaves detached daemons behind (the registry
    # daemon and any persistent session daemon outlive the SSH session by
    # design), and a running image cannot be deleted: stop every process
    # started from a file under $Dir before the directory is removed (#4828).
    $root = (Resolve-Path -LiteralPath $Dir).Path.TrimEnd('\') + '\'
    $procs = @(Get-CimInstance -ClassName Win32_Process | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)
        })
    foreach ($proc in $procs) {
        Write-FixtureLog "stopping leftover $($proc.Name) (pid $($proc.ProcessId))"
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    }
    foreach ($proc in $procs) {
        Wait-Process -Id $proc.ProcessId -Timeout 15 -ErrorAction SilentlyContinue
    }
}

function Stop-FixtureLeftover {
    # What outlives the master and still holds the sshd log (#6074): an sshd of
    # a session whose parent is already gone (its command line names the
    # fixture's config or log), and whatever the sessions left running, which is
    # all the test user's. The system's own sshd matches neither.
    $needles = @($Config, $JumpConfig, $LogFile, $JumpLogFile) +
        @(Get-VariantSshdList | ForEach-Object { $_.Config; $_.Log })
    $sshdPids = @(Get-CimInstance -ClassName Win32_Process | Where-Object {
            $line = $_.CommandLine
            $_.Name -like 'sshd*' -and $null -ne $line -and
            @($needles | Where-Object { $line.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count -gt 0
        } | ForEach-Object { [int]$_.ProcessId })
    $account = "$env:COMPUTERNAME\$TestUser"
    $procs = @(Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object {
            $_.UserName -ieq $account -or ($sshdPids -contains $_.Id -and $_.ProcessName -like 'sshd*')
        })
    foreach ($proc in $procs) {
        Write-FixtureLog "stopping leftover $($proc.ProcessName) (pid $($proc.Id), $($proc.UserName))"
        Stop-Process -InputObject $proc -Force -ErrorAction SilentlyContinue
    }
    Wait-FixtureProcess $procs
}

function Remove-FixtureDir([int]$Seconds = 15) {
    # A log that cannot be deleted yet must not fail a passed lane (#6074);
    # anything else left behind (keys, the password, the agent copy) does.
    $deadline = [DateTime]::UtcNow.AddSeconds($Seconds)
    while ($true) {
        # File by file: one that is in use must not keep the others.
        Get-ChildItem -LiteralPath $Dir -Recurse -Force -File -ErrorAction SilentlyContinue |
            Remove-Item -Force -ErrorAction SilentlyContinue
        $left = @(Get-ChildItem -LiteralPath $Dir -Recurse -Force -File)
        if ($left.Count -eq 0) {
            Remove-Item -LiteralPath $Dir -Recurse -Force
            Write-FixtureLog "fixture torn down ($Dir removed)"
            return
        }
        if ([DateTime]::UtcNow -ge $deadline) {
            break
        }
        Start-Sleep -Milliseconds 500
    }
    $names = @($left | ForEach-Object { $_.FullName }) -join ', '
    $others = @($left | Where-Object { $_.Extension -ne '.log' })
    if ($others.Count -gt 0) {
        throw "could not remove $names after ${Seconds}s"
    }
    Write-FixtureLog "WARNING: fixture torn down, but a log is still in use after ${Seconds}s and stays: $names"
    Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'sshd*' } |
        ForEach-Object {
            Write-FixtureLog "  still running: $($_.Name) $($_.ProcessId) (parent $($_.ParentProcessId)): $($_.CommandLine)"
        }
}

function Invoke-Down {
    Assert-Admin
    $variants = @(Get-VariantSshdList)
    foreach ($variantSshd in $variants) {
        Suspend-Fixture $variantSshd
    }
    Suspend-Fixture $JumpSshd
    Suspend-Fixture
    Restore-FixtureDefaultShell
    if (Test-Path -LiteralPath $Dir) {
        Stop-FixtureBinaryProcess
    }
    Stop-FixtureLeftover
    foreach ($task in @($variants | ForEach-Object { $_.Task }) + @($JumpTaskName, $TaskName)) {
        if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $task -Confirm:$false
        }
    }
    if (Get-Service -Name $LegacyServiceName -ErrorAction SilentlyContinue) {
        Stop-Service -Name $LegacyServiceName -Force -ErrorAction SilentlyContinue
        Invoke-Native 'sc.exe' @('delete', $LegacyServiceName) | Out-Null
    }
    Remove-ReadOnlyFile
    Unregister-TestUser
    if (Test-Path -LiteralPath $Dir) {
        Remove-FixtureDir
    } else {
        Write-FixtureLog 'fixture torn down'
    }
}

function Assert-State {
    if (-not (Test-Path -LiteralPath $PortFile)) {
        throw "no fixture state in $Dir (run 'up' first)"
    }
}

function Assert-Jump {
    if (-not (Test-Path -LiteralPath $JumpPortFile)) {
        throw "no jump-host bastion in $Dir (run 'up -JumpHost' first)"
    }
}

switch ($Action) {
    'up' {
        Invoke-Up -ListenPort $Port -AgentSource $AgentBinary -ToGitHubEnv $GitHubEnv.IsPresent `
            -Shell $DefaultShell -WithJump $JumpHost.IsPresent
    }
    'start' { Assert-State; Resume-Fixture }
    'stop' { Assert-State; Suspend-Fixture; Write-FixtureLog "sshd stopped (state kept in $Dir)" }
    'jump-start' { Assert-Jump; Resume-Fixture $JumpSshd }
    'jump-stop' { Assert-Jump; Suspend-Fixture $JumpSshd; Write-FixtureLog "bastion sshd stopped (state kept in $Dir)" }
    'jump-sessions' { Assert-Jump; Write-Output (Get-GatewaySessionCount) }
    'sessions' { Assert-State; Write-FixtureSession }
    'kill-sessions' { Assert-State; Stop-FixtureSession $Pids }
    'client-ports' { Assert-State; Write-FixtureClientPort $Pids }
    'variant-up' {
        Invoke-VariantUp -Name $Variant -WantPort $Port -WithBanner $Banner.IsPresent -WithSftpOnly $SftpOnly.IsPresent
    }
    'variant-log' { Assert-State; Write-VariantLog $Variant }
    'env' { Assert-State; Write-FixtureEnvironment $GitHubEnv.IsPresent }
    'down' { Invoke-Down }
}
