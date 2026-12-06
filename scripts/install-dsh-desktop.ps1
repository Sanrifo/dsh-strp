<#
.SYNOPSIS
  Links/mounts the local `dsh-sillytavern` plugin into a DSH / DSH NEXT profile (default: desktop).
  IMPORTANT: Quit DSH / DSH NEXT completely before running this script.
#>
param(
  [string]$ProfileName = "desktop",
  [string]$DshHome = $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE ".dsh" }),
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$ProfileDir = Join-Path $DshHome "profiles\$ProfileName"
$PkgJsonPath = Join-Path $ProfileDir "package.json"
$NodeModulesTarget = Join-Path $ProfileDir "node_modules\dsh-sillytavern"

if (-not $Force) {
  $running = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^DSH' }
  if ($running) {
    throw "Detected running DSH / DSH NEXT process ($($running.ProcessName -join ', ')). Please quit DSH NEXT completely before mounting, or pass -Force."
  }
}

if (-not (Test-Path $PkgJsonPath)) {
  throw "DSH profile not found at $ProfileDir"
}

Write-Host "[1/3] Building dsh-sillytavern..." -ForegroundColor Cyan
Push-Location $RepoRoot
try {
  npm run build
  if ($LASTEXITCODE -ne 0) { throw "Build failed" }
} finally {
  Pop-Location
}

Write-Host "[2/3] Linking $RepoRoot -> $NodeModulesTarget ..." -ForegroundColor Cyan
if (Test-Path $NodeModulesTarget) {
  Remove-Item -Force -Recurse $NodeModulesTarget
}
New-Item -ItemType Junction -Path $NodeModulesTarget -Target $RepoRoot | Out-Null

Write-Host "[3/3] Updating $PkgJsonPath (dependencies + dsh.profile.bundles)..." -ForegroundColor Cyan
$pkg = Get-Content $PkgJsonPath -Raw | ConvertFrom-Json

# Record in `dependencies` as a file: spec so later `pnpm install` (e.g. from dshmarket) preserves it
$fileSpec = "file:" + ($RepoRoot -replace '\\', '/')
if ($null -eq $pkg.dependencies) {
  $pkg | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{})
}
if ($pkg.dependencies.PSObject.Properties.Name -contains "dsh-sillytavern") {
  $pkg.dependencies.'dsh-sillytavern' = $fileSpec
} else {
  $pkg.dependencies | Add-Member -NotePropertyName "dsh-sillytavern" -NotePropertyValue $fileSpec
}

# Register in `dsh.profile.bundles`
if (-not ($pkg.dsh.profile.bundles -contains "dsh-sillytavern")) {
  $bundles = [System.Collections.ArrayList]@($pkg.dsh.profile.bundles)
  [void]$bundles.Add("dsh-sillytavern")
  $pkg.dsh.profile.bundles = $bundles.ToArray()
}

$pkg | ConvertTo-Json -Depth 20 | Set-Content -Encoding UTF8 $PkgJsonPath

Write-Host "Done! Start DSH / DSH NEXT and click 'STRP' in the left sidebar." -ForegroundColor Green
