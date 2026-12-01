#!/usr/bin/env bash
# Gate the Codex pull-request review as a required status check.
#
# The Codex bot publishes its verdict only as a PR comment carrying a
# `codex-review-state:v1 {...}` JSON block. This script turns that comment into
# a deterministic exit code so GitHub Actions can expose it as a required check
# and let native auto-merge take over.
#
# Modes:
#   check  Evaluate once and exit 0 (clean) / 1 (findings, failed or missing) / 2 (head moved).
#   wait   Poll read-only until a clean receipt for HEAD appears or the deadline passes.
#          This gate never asks for a review: the Codex bot ignores `@codex review` posted by
#          the GitHub Actions identity, so the request must come from a user/agent account.
#          When no receipt exists yet it warns once and keeps waiting. Exit 0 on clean.
#
# Environment for wait mode:
#   REPO   owner/name            (required)
#   PR     pull request number   (required)
#   HEAD   head commit sha       (required; the exact sha the check is bound to)
#   GATE_TIMEOUT_SECONDS         default 2100 (35 min)
#   GATE_WARN_AFTER_SECONDS      default 60; warn once if no receipt exists by then
#
# Exit codes: 0 clean, 1 not clean / failed / timeout, 2 head moved.
set -uo pipefail

MODE="${1:-check}"

json_get() { python3 -c 'import sys,json;print(json.load(sys.stdin).get(sys.argv[1],""))' "$1" 2>/dev/null; }

# Print "<status>|<has_unresolved_findings>|<updated_at>" for the newest receipt bound to HEAD,
# or "missing||" when none exists.
receipt_for_head() {
  local head="$1" comments_json="$2" tmp
  tmp=$(mktemp)
  printf '%s' "$comments_json" > "$tmp"
  python3 - "$head" "$tmp" <<'PY'
import sys, json
head, path = sys.argv[1], sys.argv[2]
raw = open(path).read()
# `gh api --paginate` concatenates one JSON array per page; decode each in turn.
data = []
dec = json.JSONDecoder()
idx = 0
while idx < len(raw):
    while idx < len(raw) and raw[idx] in ' \n\r\t':
        idx += 1
    if idx >= len(raw):
        break
    try:
        val, end = dec.raw_decode(raw, idx)
    except Exception:
        break
    if isinstance(val, list):
        data.extend(val)
    elif isinstance(val, dict):
        data.append(val)
    idx = end
best = None
for c in data:
    if c.get('user', {}).get('login') != 'chatgpt-codex-connector[bot]':
        continue
    body = c.get('body') or ''
    i = body.find('codex-review-state:v1')
    if i < 0:
        continue
    j = body.find('{', i)
    if j < 0:
        continue
    try:
        obj, _ = json.JSONDecoder().raw_decode(body[j:])
    except Exception:
        continue
    cr = obj.get('code_review', {})
    if cr.get('commit_sha') != head:
        continue
    key = c.get('updated_at') or ''
    if best is None or key > best[0]:
        best = (key, cr)
if best is None:
    print("missing||")
else:
    key, cr = best[0], best[1]
    print("%s|%s|%s" % (cr.get('status'), cr.get('has_unresolved_findings'), key))
PY
  rm -f "$tmp"
}

fetch_comments() {
  # --paginate walks every page; without it a clean receipt past page 1 is invisible.
  gh api --paginate "repos/$REPO/issues/$PR/comments?per_page=100" 2>/dev/null || echo '[]'
}

evaluate() { # echoes "clean" | "findings" | "failed" | "pending" | "missing"
  local rec status unres
  rec=$(receipt_for_head "$HEAD" "$(fetch_comments)")
  status=$(printf '%s' "$rec" | cut -d'|' -f1)
  unres=$(printf '%s' "$rec" | cut -d'|' -f2)
  case "$status" in
    completed)
      if [ "$unres" = "False" ]; then echo clean; else echo findings; fi ;;
    failed) echo failed ;;
    missing|'') echo missing ;;
    *) echo pending ;;
  esac
}

# Refuse to act if the remote branch head is no longer HEAD (stale check).
head_is_current() {
  local current
  current=$(gh pr view "$PR" --repo "$REPO" --json headRefOid --jq .headRefOid 2>/dev/null)
  [ "$current" = "$HEAD" ]
}

if [ "$MODE" = "check" ]; then
  v=$(evaluate); echo "verdict=$v head=$HEAD"
  [ "$v" = "clean" ] && exit 0 || exit 1
fi

if [ "$MODE" != "wait" ]; then
  echo "unknown mode: $MODE" >&2; exit 64
fi

: "${REPO:?REPO required}" "${PR:?PR required}" "${HEAD:?HEAD required}"
TIMEOUT="${GATE_TIMEOUT_SECONDS:-2100}"
WARN_AFTER="${GATE_WARN_AFTER_SECONDS:-60}"
START=$(date +%s)
WARNED=0

while :; do
  if ! head_is_current; then
    echo "HEAD_MOVED head=$HEAD is no longer the branch head; a newer run will gate it."
    exit 2
  fi
  v=$(evaluate)
  echo "$(date -u +%FT%TZ) verdict=$v head=$HEAD"
  case "$v" in
    clean)    echo "RESULT=clean"; exit 0 ;;
    findings) echo "RESULT=findings Codex reported unresolved findings."; exit 1 ;;
    failed)   echo "RESULT=failed Codex review reported a service failure (for example quota)."; exit 1 ;;
  esac
  elapsed=$(( $(date +%s) - START ))
  # The Codex bot ignores review requests posted by the GitHub Actions identity
  # ("create an environment for this repo"), so this gate must never ask for a
  # review itself: it only reads verdicts requested by a user identity. It warns
  # once when no receipt exists yet, then keeps waiting until the deadline.
  if [ "$v" = "missing" ] && [ "$WARNED" = "0" ] && [ "$elapsed" -ge "$WARN_AFTER" ]; then
    echo "no receipt for $HEAD after ${elapsed}s: the review must be requested by a user/agent identity ('@codex review'), not by this workflow. Waiting until the deadline."
    WARNED=1
  fi
  if [ "$elapsed" -ge "$TIMEOUT" ]; then
    echo "RESULT=timeout no clean receipt for $HEAD within ${TIMEOUT}s."
    exit 1
  fi
  sleep 30
done
