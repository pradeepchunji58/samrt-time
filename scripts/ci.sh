#!/usr/bin/env bash
set -euo pipefail

echo "==> Checking OpenAPI specification presence"
test -s api/openapi.yaml

echo "==> Running frontend typecheck and production build"
npm run lint
npm run build

echo "==> Running Node server and mobile API test suite"
for test_file in server/tests/*.test.ts; do
  echo "  -> $test_file"
  node --experimental-strip-types --test "$test_file"
done

if command -v go >/dev/null 2>&1; then
  echo "==> Running Go vet and tests"
  go vet ./...
  go test -race -v ./...
else
  echo "==> Go toolchain not installed in current runner; skipping Go tests"
fi

echo "==> CI checks completed"

