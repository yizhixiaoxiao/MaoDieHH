param(
    [ValidateSet('Check', 'Runtime', 'Build', 'Package')]
    [string]$Action = 'Package',
    [string]$ClientCache = '',
    [string]$SaveClientCache = '',
    [string]$PnpmStore = '',
    [ValidateSet('Auto', 'Required', 'Skip')]
    [string]$InstallerMode = 'Auto'
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot

function Invoke-BuildStep {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Build step failed with exit code ${LASTEXITCODE}: $Program"
    }
}

Push-Location -LiteralPath $projectRoot
try {
    Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'check')
    if ($Action -eq 'Check') { return }
    if ($Action -eq 'Runtime') {
        Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'prepare', '--output', '.build/runtime', '--clean')
        return
    }
    if ($Action -eq 'Package' -and $ClientCache) {
        $cacheCheck = @'
import sys
from pathlib import Path
sys.path.insert(0, 'scripts')
import release
try:
    release.validate_client_cache(Path(sys.argv[1]))
except (OSError, ValueError) as err:
    print(f'Client cache skipped: {err}')
    sys.exit(1)
'@
        & uv run --no-project python -c $cacheCheck $ClientCache
        if ($LASTEXITCODE -eq 0) {
            Invoke-BuildStep 'uv' @('run', '--no-project', 'python', 'scripts/release.py', 'package', '--client-cache', $ClientCache, '--installer', $InstallerMode.ToLowerInvariant())
            return
        }
        Write-Host "Prebuilt client cache unavailable; building desktop client from source."
    }

    # Verify toolchains declared in .node-version, rust-toolchain.toml, and client/package.json.
    $expectedNode = 'v' + (Get-Content -LiteralPath '.node-version' -Raw).Trim()
    $actualNode = "$(cmd /c 'node --version 2>nul')".Trim()
    if ($LASTEXITCODE -ne 0 -or -not $actualNode) {
        throw "Node.js $expectedNode is required (declared in .node-version)."
    }
    if ($actualNode -ne $expectedNode) {
        if ($Action -eq 'Package') {
            throw "Release builds require Node.js $expectedNode (found $actualNode)."
        }
        Write-Warning "Node.js $actualNode differs from pinned $expectedNode (.node-version); continuing local build."
    }

    # rustup reads rust-toolchain.toml and pnpm reads client/package.json `packageManager`.
    Invoke-BuildStep 'cargo' @('--version')
    if (-not (Get-Command 'pnpm' -ErrorAction SilentlyContinue)) {
        throw "pnpm is required (declared in client/package.json packageManager). Install pnpm or run 'corepack enable pnpm'."
    }
    Push-Location -LiteralPath (Join-Path $projectRoot 'client')
    try {
        $pnpmInstallArgs = @('install', '--frozen-lockfile')
        if ($PnpmStore) {
            $resolvedPnpmStore = if ([System.IO.Path]::IsPathRooted($PnpmStore)) {
                $PnpmStore
            } else {
                Join-Path $projectRoot $PnpmStore
            }
            $pnpmInstallArgs += @('--store-dir', $resolvedPnpmStore)
        }
        Invoke-BuildStep 'pnpm' $pnpmInstallArgs
        Invoke-BuildStep 'pnpm' @('build:app')
        # Do NOT add '-p', 'fncore' here: `pnpm build:app` (tauri build) already produced the
        # release fncore.exe with the `custom-protocol` feature (embedded frontend). A plain
        # `cargo build -p fncore` lacks that feature, rebuilds the binary in dev mode (loads
        # http://localhost:1420) and overwrites the good executable, leaving the window blank.
        Invoke-BuildStep 'cargo' @('build', '--manifest-path', 'src-tauri/Cargo.toml', '--release', '--locked', '-p', 'fnagent-daemon', '-p', 'fncore-lib')
        # Native host launcher: injector.exe + fnhost.dll (MSVC x64). Output is copied to target/Release.
        if ($Action -in @('Build', 'Package')) {
            $nativeScript = Join-Path $projectRoot 'client/src-tauri/crates/fncore-lib/native/build.ps1'
            $vcvars = ''
            $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
            if (Test-Path -LiteralPath $vswhere) {
                $vsPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
                if ($vsPath) {
                    $candidate = Join-Path $vsPath 'VC\Auxiliary\Build\vcvars64.bat'
                    if (Test-Path -LiteralPath $candidate) { $vcvars = $candidate }
                }
            }
            if (-not $vcvars -and $env:VCVARS64) { $vcvars = $env:VCVARS64 }
            if (-not $vcvars) { throw 'vcvars64.bat not found; install MSVC x64 build tools or set VCVARS64.' }
            $nativeLog = Join-Path $projectRoot '.build/native-build.log'
            New-Item -ItemType Directory -Path (Split-Path -Parent $nativeLog) -Force | Out-Null
            $nativeCommand = "call `"$vcvars`" >nul && powershell -NoProfile -ExecutionPolicy Bypass -File `"$nativeScript`" -Configuration Release > `"$nativeLog`" 2>&1"
            Push-Location -LiteralPath (Split-Path -Parent $nativeScript)
            try {
                & cmd.exe /d /s /c $nativeCommand
            } finally {
                Pop-Location
            }
            if ($LASTEXITCODE -ne 0) {
                Get-Content -LiteralPath $nativeLog -Tail 20 | Write-Host
                throw "Build step failed with exit code ${LASTEXITCODE}: native build"
            }
            Write-Host 'Native launcher built: injector.exe, fnhost.dll (copied to target/release).'
        }
    } finally {
        Pop-Location
    }
    if ($Action -eq 'Package') {
        $packageArgs = @('run', '--no-project', 'python', 'scripts/release.py', 'package', '--installer', $InstallerMode.ToLowerInvariant())
        if ($SaveClientCache) {
            $packageArgs += @('--save-client-cache', $SaveClientCache)
        }
        Invoke-BuildStep 'uv' $packageArgs
    }
} finally {
    Pop-Location
}
