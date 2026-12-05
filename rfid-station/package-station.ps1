<#!
.SYNOPSIS
Creates the files used by the RacePulse Timing Station Windows installer.

.DESCRIPTION
Run this on the Windows timing laptop after installing Node.js, Visual Studio
Build Tools/.NET Framework 4.8 Developer Pack, and Inno Setup. It builds the
web console plus the desktop RFID utility, then stages everything under
release\RacePulseTimingStation. The resulting installer works without a
separate npm command on race day.
#>
[CmdletBinding()]
param(
    [string]$NodeRuntime,
    [switch]$UseInstalledDependencies
)

$ErrorActionPreference = "Stop"
$repository = Split-Path -Parent $PSScriptRoot
$stage = Join-Path $repository "release\RacePulseTimingStation"
$stationProject = Join-Path $PSScriptRoot "RacePulseTimingStation.csproj"
$bridgeProject = Join-Path $repository "rfid-bridge\RacePulseRfidBridge.csproj"

if (-not (Test-Path (Join-Path $repository "rfid-bridge\vendor\Vup.dll"))) {
    throw "Missing rfid-bridge\vendor\Vup.dll. Copy the three VF-787P SDK DLLs there first."
}
if (-not (Test-Path (Join-Path $repository "rfid-bridge\vendor\rfid.dll"))) {
    throw "Missing rfid-bridge\vendor\rfid.dll. Copy the three VF-787P SDK DLLs there first."
}
if (-not (Test-Path (Join-Path $repository "rfid-bridge\vendor\rfid_core.dll"))) {
    throw "Missing rfid-bridge\vendor\rfid_core.dll. Copy the three VF-787P SDK DLLs there first."
}

if ([string]::IsNullOrWhiteSpace($NodeRuntime)) {
    $nodeCommand = Get-Command node -ErrorAction Stop
    $NodeRuntime = $nodeCommand.Source
}
if (-not (Test-Path $NodeRuntime)) { throw "node.exe was not found. Install Node.js LTS or pass -NodeRuntime C:\path\node.exe." }

Push-Location $repository
try {
    if (-not $UseInstalledDependencies) {
        npm ci
        if ($LASTEXITCODE -ne 0) { throw "npm ci failed (exit code $LASTEXITCODE)." }
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "RacePulse web build failed (exit code $LASTEXITCODE)." }
    dotnet build $stationProject -c Release
    if ($LASTEXITCODE -ne 0) { throw "Timing Station build failed (exit code $LASTEXITCODE)." }
    dotnet build $bridgeProject -c Release
    if ($LASTEXITCODE -ne 0) { throw "RFID Bridge build failed (exit code $LASTEXITCODE)." }

    if (Test-Path -LiteralPath $stage) {
        $target = Get-Item -LiteralPath $stage
        $releaseDirectory = $target.Parent
        if ($target.FullName -ne $stage -or (($target.Attributes -bor $releaseDirectory.Attributes) -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Cannot replace an unexpected staging directory: $($target.FullName)"
        }
        Remove-Item -LiteralPath $target.FullName -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage "runtime"), (Join-Path $stage "app"), (Join-Path $stage "tools") | Out-Null

    Copy-Item (Join-Path $PSScriptRoot "bin\Release\net48\*") $stage -Recurse -Force
    Copy-Item $NodeRuntime (Join-Path $stage "runtime\node.exe") -Force
    $esbuildBin = Join-Path $repository "node_modules\.bin\esbuild.cmd"
    if (-not (Test-Path -LiteralPath $esbuildBin)) { throw "esbuild was not found under node_modules\.bin." }
    $standaloneServerPath = Join-Path $stage "app\server.cjs"
    & $esbuildBin server.ts --bundle --platform=node --format=cjs --external:vite "--outfile=$standaloneServerPath"
    if ($LASTEXITCODE -ne 0) { throw "Standalone Timing Station server bundle failed (exit code $LASTEXITCODE)." }
    Copy-Item (Join-Path $repository "dist") (Join-Path $stage "app\dist") -Recurse -Force
    foreach ($distServerFile in @("server.cjs", "server.cjs.map")) {
        $distServerPath = Join-Path $stage "app\dist\$distServerFile"
        if (Test-Path -LiteralPath $distServerPath) {
            Remove-Item -LiteralPath $distServerPath -Force
        }
    }
    Copy-Item (Join-Path $repository "rfid-bridge\bin\Release\net48\*") (Join-Path $stage "tools") -Recurse -Force

    foreach ($requiredFile in @("RacePulseTimingStation.exe", "Vup.dll", "rfid.dll", "rfid_core.dll", "runtime\node.exe", "app\server.cjs", "app\dist\index.html", "tools\RacePulseRfidBridge.exe")) {
        if (-not (Test-Path -LiteralPath (Join-Path $stage $requiredFile) -PathType Leaf)) {
            throw "Timing Station staging is incomplete. Missing $requiredFile."
        }
    }

    Write-Host "Launch RacePulseTimingStation.exe from $stage. Keep the entire folder together." -ForegroundColor Green
    Write-Host "To make an installer, open rfid-station\RacePulseTimingStation.iss in Inno Setup and click Build." -ForegroundColor Yellow
}
finally {
    Pop-Location
}
