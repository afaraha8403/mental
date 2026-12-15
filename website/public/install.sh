#!/bin/sh
# Installs Mental CLI (@balacode/mental) with npm, then runs `mental doctor`.
# The first `mental` command copies the skill and rules into your agents.
#
#   curl -fsSL https://getmental.dev/install.sh | sh
#
# Read this file before you pipe it to a shell. It runs npm and mental only.
# MENTAL_PACKAGE picks another npm spec, for example @balacode/mental@0.15.0.
set -eu

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 ||
  fail "Mental needs Node.js 22.13 or newer with npm. Install Node from https://nodejs.org, then run this again."

version=$(node -p 'process.versions.node')
major=${version%%.*}
rest=${version#*.}
minor=${rest%%.*}
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 13 ]; }; then
  fail "Mental needs Node.js 22.13 or newer. This machine has $version."
fi

package=${MENTAL_PACKAGE:-@balacode/mental}
printf '%s\n' "Installing $package with npm..."
npm i -g "$package" ||
  fail "npm could not install $package. For a permissions error, see https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally"

if command -v mental >/dev/null 2>&1; then
  mental_bin=mental
else
  mental_bin="$(npm prefix -g)/bin/mental"
  printf '%s\n' "npm installed mental into $(npm prefix -g)/bin, which is not on PATH. Add it to PATH so agents can run mental."
fi

# doctor exits 3 when a check fails; the report says what to do, so the script still succeeds.
"$mental_bin" doctor || true
