# Run from VS2022 x64 Native Tools Command Prompt. Builds injector.exe and fnhost.dll.
# fnhost.dll loads fncore.dll dynamically via SetDllDirectoryW + LoadLibraryW,
# so no static import of fncore.lib is needed and the deploy dir is authoritative.
param(
    [string]$Configuration = 'Release',
    [switch]$PebUnlink
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$targetDir = Join-Path (Resolve-Path (Join-Path $here '..\..\..')).Path "target\$Configuration"
$cflags = @('/std:c++17', '/EHsc', '/O2', '/utf-8', '/DUNICODE', '/D_UNICODE')
if ($PebUnlink) { $cflags += '/DFN_PEB_UNLINK' }

& cl @cflags "$here\injector.cpp" /link /OUT:"$here\injector.exe" user32.lib advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'injector.exe build failed' }

& cl /LD @cflags "$here\loader.cpp" /link /OUT:"$here\fnhost.dll" user32.lib advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'fnhost.dll build failed' }

if (Test-Path -LiteralPath $targetDir) {
    Copy-Item -LiteralPath "$here\injector.exe" -Destination $targetDir -Force
    Copy-Item -LiteralPath "$here\fnhost.dll" -Destination $targetDir -Force
    Write-Host "Copied injector.exe and fnhost.dll to $targetDir"
}
Write-Host "Built: $here\injector.exe, $here\fnhost.dll (PebUnlink=$PebUnlink)"
