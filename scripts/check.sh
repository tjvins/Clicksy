#!/usr/bin/env bash
# Every quality gate, run by hand before a phase is marked DONE. Exits non-zero on the first failure
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n== %s\n' "$1"; }

step "install (frozen lockfile)"
pnpm install --frozen-lockfile --silent

step "typecheck"
pnpm -r --silent typecheck

step "lint"
pnpm exec eslint .

step "test"
pnpm -r --silent test

step "worker build"
pnpm --filter @clicksy/tools --silent build >/dev/null

step "xcode build"
if compgen -G "apps/mac/*.xcodeproj" >/dev/null; then
  xcodebuild -project apps/mac/*.xcodeproj -scheme Clicksy -configuration Debug build -quiet
else
  echo "no Xcode project yet (created in phase M1): skipped"
fi

step "dependency audit"
pnpm audit --audit-level high

step "secrets scan"
gitleaks dir . --config .gitleaks.toml --no-banner --redact

printf '\nAll checks passed\n'
