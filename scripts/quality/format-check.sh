#!/usr/bin/env bash
# Prettier on the files a change adds, never the whole repository: the existing code predates
# any formatter, and reformatting it would only make merge conflicts. Files a change only edits
# are left to review. Usage: scripts/quality/format-check.sh [BASE_REF] [--write]
set -euo pipefail
base="${1:-origin/main}"
mode="--check"
[[ "${2:-}" == "--write" ]] && mode="--write"
mapfile -t files < <(git diff --name-only --diff-filter=A "$(git merge-base "$base" HEAD)" HEAD -- '*.ts' '*.tsx' '*.mjs' '*.mts' '*.js' '*.json' '*.yml' '*.yaml' '*.css')
if [[ ${#files[@]} -eq 0 ]]; then
  echo "No new source files since $base."
  exit 0
fi
npx prettier "$mode" --ignore-unknown "${files[@]}"
