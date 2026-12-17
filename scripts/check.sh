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
pnpm --filter @phos/tools --silent build >/dev/null

step "mac app: studio-core bundle, tests and signed bundle"
# The Swift parity test replays the Worker's answers (written by the test step above) in JavaScriptCore with this bundle
node packages/studio-core/mac/build.mjs >/dev/null
# Command Line Tools ship swift-testing outside the default search paths, so point the compiler and loader at it
devdir="$(xcode-select -p)/Library/Developer"
(cd apps/mac && swift test --quiet -Xswiftc -F"$devdir/Frameworks" -Xlinker -F"$devdir/Frameworks" \
  -Xlinker -rpath -Xlinker "$devdir/Frameworks" -Xlinker -rpath -Xlinker "$devdir/usr/lib")
scripts/build-mac.sh debug >/dev/null

step "dependency audit"
pnpm audit --audit-level high

step "secrets scan"
gitleaks dir . --config .gitleaks.toml --no-banner --redact
# The scan skips keys/ and .env.mac because they hold real secrets on this Mac; they must never be tracked by git
tracked_secrets="$(git ls-files -- keys apps/mac/.env.mac)"
if [ -n "$tracked_secrets" ]; then
  printf 'Secret files are tracked by git and would be committed:\n%s\n' "$tracked_secrets" >&2
  exit 1
fi

printf '\nAll checks passed\n'
