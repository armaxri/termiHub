<#
.SYNOPSIS
    The Windows MSI steps of the in-app update rehearsal (#6298, #6285).

.DESCRIPTION
    scripts/internal/update-rehearsal.sh runs under Git Bash on the windows-latest
    leg of .github/workflows/update-rehearsal.yml and hands the two steps that
    need the Windows Installer to this script:

      -Install  Install the MSI per machine (msiexec /i /qn, the way the release
                smoke installs it; the runner's runneradmin has UAC off), then
                print the full path of the installed termihub.exe. N is installed
                this way; the app installs N+1 itself through the updater.
      -Extract  Administrative-extract the MSI into -Out (msiexec /a, nothing is
                installed) and print the full path of the termihub.exe inside.
                The rehearsal compares the installed executable with N+1's.

    The msiexec log goes to -Log. Always ends with an explicit exit code: 0 on
    success, 1 on a failure (an ::error:: line says why), 2 on bad arguments.

.PARAMETER Msi
    The MSI to install or extract.

.PARAMETER Install
    Install the MSI per machine and print the installed termihub.exe.

.PARAMETER Extract
    Administrative-extract the MSI into -Out and print its termihub.exe.

.PARAMETER Out
    The (new or empty) folder -Extract writes to.

.PARAMETER Log
    The msiexec verbose log file.

.EXAMPLE
    ./scripts/internal/update-rehearsal-msi.ps1 -Install -Msi termiHub-0.0.1-windows-x64.msi -Log install.log
#>
param(
    [Parameter(Mandatory = $true)][string]$Msi,
    [switch]$Install,
    [switch]$Extract,
    [string]$Out = '',
    [Parameter(Mandatory = $true)][string]$Log
)

$ErrorActionPreference = 'Stop'

# 0 = success, 3010 = success with a reboot pending.
$msiexecOk = @(0, 3010)

function Invoke-Msiexec {
    param([string[]]$Arguments)
    # Start-Process does not set $LASTEXITCODE; read the code off the process.
    $p = Start-Process msiexec.exe -Wait -PassThru -ArgumentList $Arguments
    return $p.ExitCode
}

if ($Install -eq $Extract) {
    Write-Output 'update-rehearsal-msi: pass exactly one of -Install or -Extract'
    exit 2
}
if ($Extract -and -not $Out) {
    Write-Output 'update-rehearsal-msi: -Extract needs -Out'
    exit 2
}

try {
    $source = (Resolve-Path -LiteralPath $Msi).Path
    $logPath = [System.IO.Path]::GetFullPath($Log)
    if ($Install) {
        $code = Invoke-Msiexec @('/i', "`"$source`"", '/qn', '/norestart', '/l*v', "`"$logPath`"")
        if ($msiexecOk -notcontains $code) {
            Write-Output "::error::installing $source failed with exit code $code (log: $logPath)"
            exit 1
        }
        # The MSI is per machine: its uninstall entry is under HKLM.
        $entry = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' `
            -ErrorAction SilentlyContinue |
            Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -eq 'termiHub' } |
            Select-Object -First 1
        $dir = ''
        if ($entry -and $entry.PSObject.Properties['InstallLocation']) { $dir = "$($entry.InstallLocation)" }
        if ([string]::IsNullOrWhiteSpace($dir)) { $dir = Join-Path $env:ProgramFiles 'termiHub' }
        $exe = Join-Path $dir 'termihub.exe'
        if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
            Write-Output "::error::no termihub.exe in $dir after installing $source"
            exit 1
        }
    } else {
        $target = [System.IO.Path]::GetFullPath($Out)
        New-Item -ItemType Directory -Force -Path $target | Out-Null
        $code = Invoke-Msiexec @('/a', "`"$source`"", '/qn', "TARGETDIR=`"$target`"", '/l*v', "`"$logPath`"")
        if ($msiexecOk -notcontains $code) {
            Write-Output "::error::extracting $source failed with exit code $code (log: $logPath)"
            exit 1
        }
        $found = Get-ChildItem -LiteralPath $target -Recurse -File -Filter 'termihub.exe' |
            Select-Object -First 1
        if (-not $found) {
            Write-Output "::error::termihub.exe not found in the extracted $source"
            exit 1
        }
        $exe = $found.FullName
    }
    Write-Output $exe
    exit 0
} catch {
    Write-Output "::error::update-rehearsal-msi: $($_.Exception.Message)"
    exit 1
}
