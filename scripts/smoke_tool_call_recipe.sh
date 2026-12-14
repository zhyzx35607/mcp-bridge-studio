#!/usr/bin/env bash
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export SMOKE_ARTIFACT_DIR="${SMOKE_ARTIFACT_DIR:-${repository_root}/.tmp/tool-call-recipe-smoke-artifacts}"
mkdir -p "$SMOKE_ARTIFACT_DIR"

cd "$repository_root"
node tests/tool-call-recipe-restart-browser-smoke.mjs
