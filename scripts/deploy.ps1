# 将 FieldNotes 中性运行时部署到 %LOCALAPPDATA%\Programs\FieldNotes，并以 --launch 注入托管宿主。
param(
    [string]$TargetHost = 'NeteaseCloudMusic.exe',
    [string]$HostPath = '',
    [string]$DeployDir = "$env:LOCALAPPDATA\Programs\FieldNotes",
    [int]$Port = 18731,
    [string]$PackageZip = '',
    [string]$Rcedit = '',
    [switch]$SkipDeployCopy,
    [switch]$SkipPeNeutralize,
    [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

function Resolve-HostPath([string]$name) {
    if ($HostPath) { return (Resolve-Path -LiteralPath $HostPath).Path }
    $candidates = @(
        "$env:ProgramFiles\Netease\Cloud Music\$name",
        "${env:ProgramFiles(x86)}\Netease\Cloud Music\$name",
        "$env:LOCALAPPDATA\Netease\Cloud Music\$name"
    )
    foreach ($key in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Netease Cloud Music',
                       'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\Netease Cloud Music')) {
        if (Test-Path $key) {
            $item = Get-ItemProperty -Path $key
            if ($item.DisplayIcon) { $candidates = @($item.DisplayIcon.Trim('"')) + $candidates }
            if ($item.InstallLocation) { $candidates += (Join-Path $item.InstallLocation $name) }
        }
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return (Resolve-Path -LiteralPath $candidate).Path }
    }
    throw "Host executable not found: $name. Pass -HostPath explicitly."
}

function Stop-OwnedProcesses([string]$deploy) {
    $names = @('fncore', 'fnagentd', 'fnagent')
    foreach ($name in $names) {
        Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object {
            try {
                $exe = $_.Path
                if (-not $exe -or $exe.StartsWith($deploy, [StringComparison]::OrdinalIgnoreCase)) {
                    Stop-Process -Id $_.Id -Force -ErrorAction Stop
                    Write-Host "Stopped owned process: $name ($($_.Id))"
                }
            } catch { Write-Warning "Cannot stop $name ($($_.Id)): $_" }
        }
    }
}

$resolvedHost = Resolve-HostPath $TargetHost
$deploy = [System.IO.Path]::GetFullPath($DeployDir)
New-Item -ItemType Directory -Path $deploy -Force | Out-Null
Write-Host "Target host : $resolvedHost"
Write-Host "Deploy dir  : $deploy"

if (-not $SkipDeployCopy) {
    if (-not $PackageZip) {
        $zip = Get-ChildItem -Path (Join-Path $projectRoot 'artifacts') -Filter 'FieldNotes-v*-win-x86_64.zip' -File -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $zip) { throw 'No portable ZIP found in artifacts/. Build first or pass -PackageZip.' }
        $PackageZip = $zip.FullName
    }
    Stop-OwnedProcesses $deploy
    $extract = Join-Path $env:TEMP ("fn-deploy-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $extract -Force | Out-Null
    try {
        Expand-Archive -LiteralPath $PackageZip -DestinationPath $extract -Force
        # release.py writes a flat portable archive (interface.json at the ZIP root);
        # older hand-made archives may wrap everything in one top-level directory.
        if (Test-Path -LiteralPath (Join-Path $extract 'interface.json')) {
            $stage = $extract
        } else {
            $roots = @(Get-ChildItem -LiteralPath $extract -Directory)
            if ($roots.Count -ne 1 -or -not (Test-Path -LiteralPath (Join-Path $roots[0].FullName 'interface.json'))) {
                throw "Expected a flat portable archive or one root directory containing interface.json in $PackageZip"
            }
            $stage = $roots[0].FullName
        }
        $skipTop = @('config', 'cache', 'logs', 'debug', 'debug_exports', 'screenshots', 'assets', 'exports')
        Get-ChildItem -LiteralPath $stage -Force | Where-Object { $skipTop -notcontains $_.Name.ToLowerInvariant() } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $deploy $_.Name) -Recurse -Force
        }
        Write-Host "Deployed portable archive: $PackageZip"
    } finally {
        Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue
    }
}

foreach ($required in @('injector.exe', 'fnhost.dll', 'fncore.dll', 'runtime\bin\fnagent.exe', 'interface.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $deploy $required))) {
        throw "Missing required deployment artifact: $required. Build injector/fnhost/fncore.dll first."
    }
}

if (-not $SkipPeNeutralize) {
    & (Join-Path $PSScriptRoot 'neutralize-pe.ps1') -Directory $deploy -Rcedit $Rcedit
}

$state = [ordered]@{
    deployed_at = (Get-Date).ToString('o')
    deploy_dir  = $deploy
    host_exe    = $resolvedHost
    web_port    = $Port
    log_path    = Join-Path $deploy 'debug\fncore.log'
    backup_hint = "$env:LOCALAPPDATA\Programs\MaaPetit"
}
$debugDir = Join-Path $deploy 'debug'
New-Item -ItemType Directory -Path $debugDir -Force | Out-Null
$state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $deploy 'deploy-state.json') -Encoding utf8

if (-not $NoLaunch) {
    $runningHost = Get-Process -Name ([System.IO.Path]::GetFileNameWithoutExtension($resolvedHost)) -ErrorAction SilentlyContinue
    if ($runningHost) {
        throw "Host $TargetHost is already running; close it before --launch injection (or use --attach manually)."
    }
    $dll = Join-Path $deploy 'fnhost.dll'
    $oldPort = $env:FN_WEB_PORT
    $env:FN_WEB_PORT = [string]$Port
    & (Join-Path $deploy 'injector.exe') --launch $resolvedHost $dll $resolvedHost
    $injectExit = $LASTEXITCODE
    if ($null -ne $oldPort) { $env:FN_WEB_PORT = $oldPort } else { Remove-Item Env:FN_WEB_PORT -ErrorAction SilentlyContinue }
    if ($injectExit -ne 0) { throw "injector.exe --launch failed with exit $injectExit" }
    $ready = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 1000
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $client.Connect('127.0.0.1', $Port)
            $ready = $true
            break
        } catch {} finally { $client.Dispose() }
    }
    if (-not $ready) {
        Write-Warning "127.0.0.1:$Port did not become reachable within 30s; inspect $($state.log_path)"
    } else {
        Write-Host "Control plane ready: http://127.0.0.1:$Port/"
    }
}

Write-Host "Deploy complete."
