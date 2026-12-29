# 回滚：结束宿主与 fncore，恢复官方原版目录与火绒原规则。
param(
    [string]$TargetHost = 'NeteaseCloudMusic.exe',
    [string]$DeployDir = "$env:LOCALAPPDATA\Programs\FieldNotes",
    [string]$OfficialDir = "$env:LOCALAPPDATA\Programs\MaaPetit",
    [string]$RestoreOfficialFrom = '',
    [string]$HuorongBackup = '',
    [int]$Port = 18731,
    [switch]$RemoveDeployDir
)
$ErrorActionPreference = 'Stop'
$deploy = [System.IO.Path]::GetFullPath($DeployDir)

Write-Host '== 1. Stopping injected host and FieldNotes core =='
foreach ($name in @([System.IO.Path]::GetFileNameWithoutExtension($TargetHost), 'fncore', 'fnagentd', 'fnagent')) {
    Get-Process -Name $name -ErrorAction SilentlyContinue | ForEach-Object {
        try {
            if ($_.MainWindowHandle -ne 0) { $null = $_.CloseMainWindow() }
            Stop-Process -Id $_.Id -Force -ErrorAction Stop
            Write-Host "Stopped: $name ($($_.Id))"
        } catch { Write-Warning "Cannot stop $name ($($_.Id)): $_" }
    }
}

Write-Host '== 2. Checking residual port and mouse-guard children =='
$listener = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($listener) { Write-Warning "Port $Port still held by PID $($listener.OwningProcess)" }
else { Write-Host "Port $Port released" }

Write-Host '== 3. Restoring official installation =='
if ($RestoreOfficialFrom -and (Test-Path -LiteralPath $RestoreOfficialFrom)) {
    New-Item -ItemType Directory -Path $OfficialDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $RestoreOfficialFrom '*') -Destination $OfficialDir -Recurse -Force
    Write-Host "Restored official files from $RestoreOfficialFrom -> $OfficialDir"
} elseif (Test-Path -LiteralPath $OfficialDir) {
    Write-Host "Official directory intact: $OfficialDir"
} else {
    Write-Warning "Official directory missing ($OfficialDir). Reinstall the official MaaPetit package or pass -RestoreOfficialFrom."
}

Write-Host '== 4. Restoring Huorong rules =='
if ($HuorongBackup -and (Test-Path -LiteralPath $HuorongBackup)) {
    Copy-Item -LiteralPath $HuorongBackup -Destination "$env:USERPROFILE\Desktop\huorong-rules-restored.bak" -Force
    Write-Host "Huorong backup staged for manual import: $env:USERPROFILE\Desktop\huorong-rules-restored.bak"
} else {
    Write-Host 'No -HuorongBackup provided; original Huorong rules were never modified by deploy.ps1.'
}

if ($RemoveDeployDir -and (Test-Path -LiteralPath $deploy)) {
    Remove-Item -LiteralPath $deploy -Recurse -Force
    Write-Host "Removed deploy directory: $deploy"
}

Write-Host '== 5. Rollback checklist =='
Write-Host '- Launch official MaaPetit.exe and confirm single-instance and web panel on original port.'
Write-Host '- Confirm PetitPlanet.exe no longer kicks you offline.'
Write-Host '- If Huorong rules were edited manually, re-import the original backup.'
Write-Host 'Rollback complete.'
