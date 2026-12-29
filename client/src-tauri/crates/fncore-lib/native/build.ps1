# 在 VS2022 x64 Native Tools Command Prompt 中运行，生成注入器与 LoaderDLL。
param(
    [string]$Configuration = 'Release',
    [switch]$PebUnlink
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$cflags = @('/std:c++17', '/EHsc', '/O2', '/DUNICODE', '/D_UNICODE')
if ($PebUnlink) { $cflags += '/DFN_PEB_UNLINK' }

& cl @cflags "$here\injector.cpp" /link /OUT:"$here\injector.exe" user32.lib advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'injector.exe build failed' }

& cl /LD @cflags "$here\loader.cpp" /link /OUT:"$here\fnhost.dll" fncore.lib user32.lib advapi32.lib
if ($LASTEXITCODE -ne 0) { throw 'fnhost.dll build failed' }

Write-Host "Built: $here\injector.exe, $here\fnhost.dll (PebUnlink=$PebUnlink)"
