# 批量写中性 PE 版本资源，消除官方版本资源特征。
param(
    [Parameter(Mandatory = $true)][string]$Directory,
    [string]$Rcedit = '',
    [string[]]$Targets = @('FieldNotes.exe', 'fnagentd.exe', 'fncore.dll', 'injector.exe', 'fnhost.dll')
)
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $Directory).Path

if (-not $Rcedit) {
    $found = Get-Command 'rcedit-x64.exe' -ErrorAction SilentlyContinue
    if ($found) { $Rcedit = $found.Source }
    else {
        $candidates = @(
            (Join-Path $dir '.build/tools/rcedit-x64.exe'),
            (Join-Path (Split-Path -Parent $PSScriptRoot) 'build/tools/rcedit-x64.exe')
        )
        $Rcedit = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
    }
}
if (-not $Rcedit -or -not (Test-Path -LiteralPath $Rcedit)) {
    throw 'rcedit-x64.exe not found; pass -Rcedit <path>.'
}

$manifest = @()
foreach ($name in $Targets) {
    $path = Join-Path $dir $name
    if (-not (Test-Path -LiteralPath $path)) {
        Write-Host "SKIP (missing): $name"
        continue
    }
    & $Rcedit $path `
        --set-version-string 'ProductName' 'FieldNotes' `
        --set-version-string 'FileDescription' 'Field Notes Runtime' `
        --set-version-string 'CompanyName' 'Field Notes' `
        --set-version-string 'OriginalFilename' $name `
        --set-version-string 'InternalName' 'FieldNotes' `
        --set-file-version '1.0.0.0' `
        --set-product-version '1.0.0.0'
    if ($LASTEXITCODE -ne 0) { throw "rcedit failed for $name (exit $LASTEXITCODE)" }
    $manifest += [ordered]@{
        file = $name
        ProductName = 'FieldNotes'
        FileDescription = 'Field Notes Runtime'
        CompanyName = 'Field Notes'
        OriginalFilename = $name
        InternalName = 'FieldNotes'
        FileVersion = '1.0.0.0'
    }
    Write-Host "NEUTRALIZED: $name"
}

$debugDir = Join-Path $dir 'debug'
New-Item -ItemType Directory -Path $debugDir -Force | Out-Null
$out = Join-Path $debugDir 'pe-resources.json'
$manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $out -Encoding utf8
Write-Host "PE resource manifest: $out"
