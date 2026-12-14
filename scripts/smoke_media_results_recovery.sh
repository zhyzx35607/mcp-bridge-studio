#!/usr/bin/env bash
set -Eeuo pipefail

script_directory="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_root="$(cd -- "$script_directory/.." && pwd)"
cd "$project_root"

artifact_parent="${TMPDIR:-${TMP:-${TEMP:-/tmp}}}"
mkdir -p -- "$artifact_parent"
artifact_directory="$(mktemp -d "${artifact_parent%/}/media-results-recovery.XXXXXX")"
log_file="$artifact_directory/run.log"
export TMPDIR="$artifact_directory"
export MEDIA_RESULTS_ARTIFACT_DIR="$artifact_directory"

status=0
if npm run smoke:tool-media-results > "$log_file" 2>&1; then
  status=0
else
  status=$?
fi

cat -- "$log_file"
printf '\nArtifacts: %s\n' "$artifact_directory"
printf 'Browser screenshot: %s/screenshot.png\n' "$artifact_directory"
printf 'Browser result: %s/result.json\n' "$artifact_directory"
exit "$status"
