[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [string]$HostExe = '',
    [switch]$Attach,
    [string]$ProcessName = '',
    [switch]$UseLastHost,
    [switch]$ChangeHost,
    [int]$Port = 18731,
    [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'

# UIPI drops synthetic input from Medium to High integrity windows. Relaunch this
# launcher elevated so icacls / SetNamedSecurityInfo can label injector, agent
# and host as High before any of them is started.
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $argParts = @()
    foreach ($entry in $PSBoundParameters.GetEnumerator()) {
        if ($entry.Value -is [switch]) {
            if ($entry.Value.IsPresent) { $argParts += "-$($entry.Key)" }
        } else {
            $value = [string]$entry.Value
            $argParts += "-$($entry.Key)"
            if ($value -match '[\s"]') { $argParts += ('"' + ($value -replace '"', '\"') + '"') } else { $argParts += $value }
        }
    }
    $argLine = $argParts -join ' '
    $launchArgs = "-NoProfile -ExecutionPolicy Bypass -NoExit -File `"$PSCommandPath`" $argLine"
    try {
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $launchArgs -Wait
        exit 0
    } catch {
        Write-Warning "Administrator permission is required to start the injector at High integrity: $($_.Exception.Message)"
    }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$deployDir = $scriptDir
$injector = Join-Path $deployDir 'injector.exe'
$hostDll = Join-Path $deployDir 'fnhost.dll'
$agentExe = Join-Path $deployDir 'runtime\bin\fnagent.exe'
$logPath = Join-Path $deployDir 'debug\fncore.log'
$webUrl = "http://127.0.0.1:$Port/"
$stateDir = Join-Path $env:LOCALAPPDATA 'MaoDieHH'
$lastHostFile = Join-Path $stateDir 'last-inject-host.txt'

function Get-LastHostPath {
    if (-not (Test-Path -LiteralPath $lastHostFile -PathType Leaf)) { return '' }
    try {
        $raw = [IO.File]::ReadAllText($lastHostFile, [Text.Encoding]::UTF8)
        $p = $raw.Trim().Trim('"', "'").Trim()
        if (-not $p) { return '' }
        return [IO.Path]::GetFullPath($p)
    } catch { return '' }
}

function Save-LastHostPath {
    param([string]$Path)
    try {
        if (-not $Path) { return }
        $full = [IO.Path]::GetFullPath($Path)
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return }
        if (-not (Test-Path -LiteralPath $stateDir)) {
            New-Item -ItemType Directory -Path $stateDir -Force | Out-Null
        }
        [IO.File]::WriteAllText($lastHostFile, $full, (New-Object Text.UTF8Encoding($false)))
    } catch {
        Write-Warning "Could not save the last host path: $($_.Exception.Message)"
    }
}

function Test-FnPort {
    param([int]$P)
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $ar = $client.BeginConnect('127.0.0.1', $P, $null, $null)
        $ok = $ar.AsyncWaitHandle.WaitOne(300)
        if ($ok) { $client.EndConnect($ar) }
        $client.Close()
        return $ok
    } catch { return $false }
}

if (-not ('FnIntegrityLabel' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FnIntegrityLabel {
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl, uint rev, out IntPtr psd, out uint size);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetSecurityDescriptorSacl(IntPtr psd, out bool present, out IntPtr sacl, out bool defaulted);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint SetNamedSecurityInfoW(string name, int objectType, uint securityInfo, IntPtr sidOwner, IntPtr sidGroup, IntPtr dacl, IntPtr sacl);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr h);
    public static bool SetHigh(string path) {
        IntPtr sd; uint sz;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;;NW;;;HI)", 1, out sd, out sz)) return false;
        try {
            bool present, defaulted; IntPtr sacl;
            if (!GetSecurityDescriptorSacl(sd, out present, out sacl, out defaulted)) return false;
            return SetNamedSecurityInfoW(path, 1, 0x10, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, sacl) == 0;
        } finally { LocalFree(sd); }
    }
}
'@
}

function Set-HighIntegrity {
    param([string]$Path)
    if (-not $Path -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) { return }
    try {
        if (-not [FnIntegrityLabel]::SetHigh($Path)) {
            & icacls.exe $Path /setintegritylevel High *> $null
        }
    } catch {
        try { & icacls.exe $Path /setintegritylevel High *> $null } catch { }
    }
}

function Get-PortOwner {
    param([int]$P)
    try {
        $c = Get-NetTCPConnection -LocalPort $P -State Listen -ErrorAction Stop | Select-Object -First 1
        if ($c) { return (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue) }
    } catch { }
    return $null
}

function Read-LogLines {
    if (-not (Test-Path -LiteralPath $logPath)) { return @() }
    try {
        $fs = [IO.File]::Open($logPath, 'Open', 'Read', 'ReadWrite')
        $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)
        $text = $sr.ReadToEnd()
        $sr.Close(); $fs.Close()
        return @($text -split "`r?`n")
    } catch { return @() }
}

function Get-LatestPairCode {
    $lines = Read-LogLines
    for ($i = $lines.Count - 1; $i -ge 0; $i--) {
        $m = [regex]::Match($lines[$i], 'MaoDieHH pairing code \(one-time, 10 min\): (\S+)')
        if ($m.Success) { return $m.Groups[1].Value }
    }
    return ''
}

function Show-Pairing {
    Write-Host ''
    Write-Host "MaoDieHH Web: $webUrl" -ForegroundColor Green
    $code = Get-LatestPairCode
    if ($code) {
        Write-Host "Pairing code: $code" -ForegroundColor Yellow
        try { Set-Clipboard -Value $code } catch { }
        if (-not $NoBrowser) {
            try { Start-Process $webUrl | Out-Null } catch { }
        }
    } else {
        Write-Host "Pairing code not found yet. Open $webUrl and read it from $logPath." -ForegroundColor DarkYellow
    }
}

function Get-PEMachine {
    param([string]$Path)
    try {
        $fs = [IO.File]::OpenRead($Path)
        $br = New-Object IO.BinaryReader($fs)
        if ($br.ReadUInt16() -ne 0x5A4D) { $br.Close(); $fs.Close(); return -1 }
        $fs.Position = 0x3C
        $pe = $br.ReadInt32()
        if ($pe -le 0 -or ($pe + 6) -gt $fs.Length) { $br.Close(); $fs.Close(); return -1 }
        $fs.Position = $pe
        if ($br.ReadUInt32() -ne 0x00004550) { $br.Close(); $fs.Close(); return -1 }
        $machine = $br.ReadUInt16()
        $br.Close(); $fs.Close()
        return $machine
    } catch { return -1 }
}

if (-not (Test-Path -LiteralPath $injector)) { throw "Missing injector.exe: $injector" }
if (-not (Test-Path -LiteralPath $hostDll)) { throw "Missing fnhost.dll: $hostDll" }

# Prefer elevating file labels so injected fnagent.exe runs at High integrity.
Set-HighIntegrity $injector
Set-HighIntegrity $agentExe

if ($UseLastHost -and $ChangeHost) { throw 'Cannot combine -UseLastHost and -ChangeHost.' }

$resolvedHostPath = ''
if ($Attach) {
    if (-not $ProcessName) {
        $ProcessName = Read-Host 'Enter the running host process name (for example PotPlayerMini64.exe)'
    }
    $ProcessName = $ProcessName.Trim().Trim('"', "'")
    if (-not $ProcessName) { throw 'Process name is required in Attach mode.' }
    if (-not $ProcessName.ToLowerInvariant().EndsWith('.exe')) { $ProcessName += '.exe' }
    $proc = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($ProcessName)) -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { throw "Host process is not running: $ProcessName" }
    try { $resolvedHostPath = $proc.Path } catch { }
    try { Set-HighIntegrity $proc.Path } catch { }
} else {
    $usedSavedHost = $false
    # -UseLastHost (Start-MaoDieHH-Last.bat) 才复用上次宿主；普通启动一律由用户选择，
    # 否则想在别的程序里注入时会被静默塞回上次那个 exe。
    if ($UseLastHost -and -not $HostExe) {
        $savedHost = Get-LastHostPath
        if ($savedHost -and (Test-Path -LiteralPath $savedHost -PathType Leaf)) {
            $HostExe = $savedHost
            $usedSavedHost = $true
        } elseif ($savedHost) {
            throw "Last injected host no longer exists: $savedHost. Run Start-MaoDieHH-Inject.bat to choose a host."
        } else {
            throw 'No remembered host yet. Run Start-MaoDieHH-Inject.bat once and enter the host path; it will be remembered next time.'
        }
    }
    if (-not $HostExe) {
        $savedHost = Get-LastHostPath
        if ($savedHost -and (Test-Path -LiteralPath $savedHost -PathType Leaf)) {
            Write-Host "Last injected host: $savedHost" -ForegroundColor DarkGray
            Write-Host 'Press Enter to reuse it, or type/drag another 64-bit host executable.' -ForegroundColor DarkGray
        }
        $HostExe = Read-Host 'Enter or drag a 64-bit host executable path'
        if (-not $HostExe -and $savedHost -and (Test-Path -LiteralPath $savedHost -PathType Leaf)) {
            $HostExe = $savedHost
            $usedSavedHost = $true
        }
    }
    $HostExe = $HostExe.Trim().Trim('"', "'")
    if (-not $HostExe) { throw 'Host executable path is required.' }
    $HostExe = [IO.Path]::GetFullPath($HostExe)
    if ($usedSavedHost) { Write-Host "Using last injected host: $HostExe" -ForegroundColor Cyan }
    if (-not (Test-Path -LiteralPath $HostExe -PathType Leaf)) { throw "Host executable not found: $HostExe" }
    if (-not $HostExe.ToLowerInvariant().EndsWith('.exe')) { throw "Host path is not an .exe file: $HostExe" }
    $machine = Get-PEMachine $HostExe
    if ($machine -ne 0x8664) {
        if ($machine -eq 0x014C) { throw 'Only 64-bit (x64) host processes are supported; this host is 32-bit (x86).' }
        throw ("Unsupported host PE machine: 0x{0:X4} (x64 is required)." -f $machine)
    }
    Set-HighIntegrity $HostExe
    $resolvedHostPath = $HostExe
}

if (Test-FnPort $Port) {
    $owner = Get-PortOwner $Port
    if ($owner) { Write-Host "Port $Port is already in use by PID $($owner.Id) ($($owner.ProcessName))." -ForegroundColor Yellow }
    else { Write-Host "Port $Port is already in use." -ForegroundColor Yellow }
    if (-not $Attach -and $owner -and $owner.ProcessName -ieq [IO.Path]::GetFileNameWithoutExtension($HostExe)) {
        Write-Host 'It looks like this host is already running with the Web panel.'
        Save-LastHostPath $resolvedHostPath
        Show-Pairing
        exit 0
    }
    throw "Port $Port is in use. Close the existing instance or choose another -Port."
}

if (-not $Attach) {
    $procName = [IO.Path]::GetFileNameWithoutExtension($HostExe)
    $running = Get-Process -Name $procName -ErrorAction SilentlyContinue
    if ($running) {
        $ans = Read-Host "Host process '$procName' is running. Close it and launch a new injected instance? [Y/n]"
        if ($ans -and $ans.Trim().ToLowerInvariant() -ne 'y' -and $ans.Trim().ToLowerInvariant() -ne 'yes') { exit 0 }
        $running | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 500
    }
}

$logLenBefore = 0
if (Test-Path -LiteralPath $logPath) { $logLenBefore = (Get-Item -LiteralPath $logPath).Length }
$startedAt = Get-Date

$env:FN_WEB_PORT = "$Port"
Write-Host "Starting MaoDieHH 1.2.6 injection ($(if ($Attach) { 'attach' } else { 'launch' }))..."
if ($Attach) {
    & $injector --attach $ProcessName $hostDll
} else {
    & $injector --launch $HostExe $hostDll $HostExe
}
$rc = $LASTEXITCODE
if ($rc -ne 0) {
    Write-Host "injector exited with code $rc." -ForegroundColor Red
    exit $rc
}

$code = ''
for ($i = 0; $i -lt ($TimeoutSeconds * 2); $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-FnPort $Port) {
        $candidate = Get-LatestPairCode
        if ($candidate -and $candidate -ne $code) { $code = $candidate; break }
    }
}

if (-not (Test-FnPort $Port)) {
    Write-Host "Timed out waiting for $webUrl after $TimeoutSeconds seconds." -ForegroundColor Red
    Write-Host "Check the log: $logPath"
    exit 1
}

Save-LastHostPath $resolvedHostPath
Show-Pairing
if (-not $code) { Write-Host "Tip: the pairing code appears in $logPath after the panel starts." -ForegroundColor DarkYellow }
exit 0
