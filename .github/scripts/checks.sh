#!/usr/bin/env bash
# Runs the checks this change needs; the pipeline runs it in the sandbox, since it is the packages' own code that checks.
set -euo pipefail

# Only a plain "false" skips a check: a missing answer runs it.
needed() { [ "${1:-}" != false ]; }

# The modules were installed with scripts off, so the one binary a script fetches is fetched here, by this user.
[ -f node_modules/better-sqlite3/build/Release/better_sqlite3.node ] || npm rebuild better-sqlite3

npm run format:check
if needed "${CODE:-}"; then npm run lint; fi
# The routes' types are written first: the image build no longer checks them, and tsc reads them here.
if needed "${APP:-}"; then
  npm run typegen
  npm run typecheck
fi
if needed "${CODE:-}"; then npm run typecheck:tests; fi
npm run test
