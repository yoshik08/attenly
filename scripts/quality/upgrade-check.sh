#!/usr/bin/env bash
# Upgrade and rollback between two git refs, with each ref's own code:
#   the base's state read by the head (upgrade), the head's state read by the base (rollback).
# Disposable MongoDB per side, synthetic secrets, nothing leaves localhost.
# Usage: scripts/quality/upgrade-check.sh [BASE_REF] [HEAD_DIR]
# HEAD_DIR (default: this checkout) is the code under test; the harness always comes from the
# checkout this script is in, so any branch can be checked, with or without these tools.
set -euo pipefail
tools="$(cd "$(dirname "$0")/../.." && pwd)"
base="${1:-origin/main}"
head="$(cd "${2:-$tools}" && pwd)"
run="$tools/tests/quality/upgrade/run.mts"
tmp="$(mktemp -d)"
trap 'git -C "$tools" worktree remove --force "$tmp/base" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
git -C "$tools" worktree add --detach "$tmp/base" "$base" >/dev/null
# tsx only (no Next build), so the head's installed packages serve both trees.
ln -s "$tools/node_modules" "$tmp/base/node_modules"
export NODE_OPTIONS="--import $tools/tests/quality/isolation.mjs"
(cd "$tmp/base" && npx tsx "$run" produce "$tmp/base.json")
(cd "$head" && npx tsx "$run" consume "$tmp/base.json")
(cd "$head" && npx tsx "$run" produce "$tmp/head.json")
(cd "$tmp/base" && npx tsx "$run" consume "$tmp/head.json")
echo "upgrade ($base → head) and rollback (head → $base): compatible"
