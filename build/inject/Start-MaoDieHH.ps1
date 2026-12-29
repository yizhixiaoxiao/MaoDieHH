[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [string]$HostExe = '',
    [switch]$Attach,
    [string]$ProcessName = '',
    [int]$Port = 18731,
    [int]$TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$deployDir = $scriptDir
$injector = Join-Path $deployDir 'injector.exe'
$hostDll = Join-Path $deployDir 'fnhost.dll'
$agentExe = Join-Path $deployDir 'runtime\bin\fnagent.exe'
$logPath = Join-Path $deployDir 'debug\fncore.log'
$webUrl = "http://127.0.0.1:$Port/"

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

function Set-HighIntegrity {
    param([string]$Path)
    if ($Path -and (Test-Path -LiteralPath $Path)) {
        try {
            & icacls.exe $Path /setintegritylevel High *> $null
        } catch { }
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
        $m = [regex]::Match($lines[$i], 'Web pairing code \(one-time, 10 min\): (\S+)')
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

if ($Attach) {
    if (-not $ProcessName) {
        $ProcessName = Read-Host 'Enter the running host process name (for example PotPlayerMini64.exe)'
    }
    $ProcessName = $ProcessName.Trim().Trim('"', "'")
    if (-not $ProcessName) { throw 'Process name is required in Attach mode.' }
    if (-not $ProcessName.ToLowerInvariant().EndsWith('.exe')) { $ProcessName += '.exe' }
    $proc = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($ProcessName)) -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $proc) { throw "Host process is not running: $ProcessName" }
    try { Set-HighIntegrity $proc.Path } catch { }
} else {
    if (-not $HostExe) {
        $HostExe = Read-Host 'Enter or drag a 64-bit host executable path'
    }
    $HostExe = $HostExe.Trim().Trim('"', "'")
    if (-not $HostExe) { throw 'Host executable path is required.' }
    $HostExe = [IO.Path]::GetFullPath($HostExe)
    if (-not (Test-Path -LiteralPath $HostExe -PathType Leaf)) { throw "Host executable not found: $HostExe" }
    if (-not $HostExe.ToLowerInvariant().EndsWith('.exe')) { throw "Host path is not an .exe file: $HostExe" }
    $machine = Get-PEMachine $HostExe
    if ($machine -ne 0x8664) {
        if ($machine -eq 0x014C) { throw 'Only 64-bit (x64) host processes are supported; this host is 32-bit (x86).' }
        throw ("Unsupported host PE machine: 0x{0:X4} (x64 is required)." -f $machine)
    }
    Set-HighIntegrity $HostExe
}

if (Test-FnPort $Port) {
    $owner = Get-PortOwner $Port
    if ($owner) { Write-Host "Port $Port is already in use by PID $($owner.Id) ($($owner.ProcessName))." -ForegroundColor Yellow }
    else { Write-Host "Port $Port is already in use." -ForegroundColor Yellow }
    if (-not $Attach -and $owner -and $owner.ProcessName -ieq [IO.Path]::GetFileNameWithoutExtension($HostExe)) {
        Write-Host 'It looks like this host is already running with the Web panel.'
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
Write-Host "Starting MaoDieHH 1.0 injection ($(if ($Attach) { 'attach' } else { 'launch' }))..."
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

Show-Pairing
if (-not $code) { Write-Host "Tip: the pairing code appears in $logPath after the panel starts." -ForegroundColor DarkYellow }
exit 0
