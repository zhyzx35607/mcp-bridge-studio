#!/usr/bin/env bash
set -euo pipefail

project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
smoke_root="$(mktemp -d "${TMPDIR:-/tmp}/tool-result-preview-smoke.XXXXXX")"
checkout_directory="$smoke_root/project"
runtime_directory="$smoke_root/tmp"
cache_directory="$smoke_root/npm-cache"
artifact_directory="$smoke_root/artifacts"
active_pid=""

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$active_pid" ]] && kill -0 "$active_pid" 2>/dev/null; then
    kill -TERM "$active_pid" 2>/dev/null || true
    wait "$active_pid" 2>/dev/null || true
  fi
  rm -rf -- "$checkout_directory" "$runtime_directory" "$cache_directory"
  printf '\nSmoke artifacts saved in %s\n' "$artifact_directory"
  exit "$status"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p -- "$checkout_directory" "$runtime_directory" "$artifact_directory"
export TMPDIR="$runtime_directory"
export npm_config_cache="$cache_directory"
export NODE_COMPILE_CACHE="$runtime_directory/node-compile-cache"
export XDG_CACHE_HOME="$runtime_directory/cache"
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
export PLAYWRIGHT_BROWSERS_PATH=/root/.cache/ms-playwright
export TOOL_RESULT_PREVIEW_SCREENSHOT="$artifact_directory/tool-result-preview.png"

if [[ ! -d "$PLAYWRIGHT_BROWSERS_PATH" ]]; then
  printf 'Preinstalled Playwright browsers are required at %s\n' "$PLAYWRIGHT_BROWSERS_PATH" >&2
  exit 1
fi

# Copy current source, including pending edits, into a dependency-free workspace.
tar -C "$project_root" \
  --exclude=node_modules --exclude=dist --exclude=.tmp --exclude=.cache \
  -cf - -- package.json package-lock.json tsconfig.json src public examples tests scripts bin \
  | tar -C "$checkout_directory" -xf -

run_step() {
  local name="$1"
  shift
  local log_file="$artifact_directory/$name.log"
  local status=0

  printf '\nRunning %s in %s\n' "$name" "$checkout_directory"
  "$@" >"$log_file" 2>&1 &
  active_pid=$!
  wait "$active_pid" || status=$?
  active_pid=""
  cat -- "$log_file"
  return "$status"
}

cd -- "$checkout_directory"
run_step install npm ci --include=dev --no-audit --no-fund
run_step build npm run build
run_step browser node tests/tool-media-results-browser-smoke.mjs

if [[ ! -s "$TOOL_RESULT_PREVIEW_SCREENSHOT" ]]; then
  printf 'Browser smoke did not save its screenshot at %s\n' "$TOOL_RESULT_PREVIEW_SCREENSHOT" >&2
  exit 1
fi

printf '\nTool result preview smoke passed. Screenshot saved at %s\n' "$TOOL_RESULT_PREVIEW_SCREENSHOT"
