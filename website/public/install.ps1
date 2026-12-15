# Installs Mental CLI (@balacode/mental) with npm, then runs `mental doctor`.
# The first `mental` command copies the skill and rules into your agents.
#
#   irm https://getmental.dev/install.ps1 | iex
#
# Read this file before you pipe it to iex. It runs npm and mental only.
# $env:MENTAL_PACKAGE picks another npm spec, for example @balacode/mental@0.15.0.
# It uses `return`, not `exit`, because iex runs in your own PowerShell window.

$node = Get-Command node -ErrorAction SilentlyContinue
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) {
  Write-Host 'Mental needs Node.js 22.13 or newer with npm. Install Node from https://nodejs.org, then run this again.' -ForegroundColor Red
  return
}

$version = [version](& node -p 'process.versions.node')
if ($version -lt [version]'22.13.0') {
  Write-Host "Mental needs Node.js 22.13 or newer. This machine has $version." -ForegroundColor Red
  return
}

$package = if ($env:MENTAL_PACKAGE) { $env:MENTAL_PACKAGE } else { '@balacode/mental' }
Write-Host "Installing $package with npm..."
& npm.cmd i -g $package
if ($LASTEXITCODE -ne 0) {
  Write-Host "npm could not install $package. Read the npm error above." -ForegroundColor Red
  return
}

$prefix = (& npm.cmd prefix -g).Trim()
# Mental 0.8.1 and older wrote launchers that can shadow npm. Repair moves them aside and is safe to repeat.
$repair = Join-Path $prefix 'mental-repair.cmd'
if (Test-Path $repair) { & $repair | Out-Null }

$mental = Get-Command mental.cmd -ErrorAction SilentlyContinue
if ($mental) {
  $mentalPath = $mental.Source
} else {
  $mentalPath = Join-Path $prefix 'mental.cmd'
  Write-Host "npm installed mental into $prefix, which is not on PATH. Add it to PATH so agents can run mental."
}

& $mentalPath doctor
