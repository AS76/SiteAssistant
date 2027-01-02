#!/usr/bin/env bash
# Gate the Codex pull-request review as a required status check.
#
# The Codex bot publishes its verdict as a pull-request comment carrying a
# `codex-review-state:v1 {...}` JSON block bound to a commit, plus proof for
# that verdict: a receipt comment (`codex-review-receipt:v1 ... **Reviewed
# commit:** `<short>``) and/or a PR review object for manual requests, or the
# summary comment's own SHA-bound completion row for automatic reviews. This
# script turns that evidence into a deterministic exit code so GitHub Actions
# can expose it as a required check and let native auto-merge take over.
#
# A clean verdict is accepted only when the state is bound to the exact head
# SHA, is not older than a newer review request, says `completed` with
# `has_unresolved_findings=false`, and is backed by proof for that same SHA:
# a receipt comment or PR review object for manual requests, or the summary's
# own SHA-bound completion row for automatic reviews. Anything else is
# findings, failed, pending or missing, never a false clean.
#
# Modes:
#   check  Evaluate once and exit with the classification below.
#   wait   Poll read-only until an authentic clean receipt for HEAD appears
#          or a deadline passes. First check immediate, then adaptive sleeps:
#          30 s up to 300 s elapsed, 60 s up to 600 s, 120 s afterwards.
#
# This gate never asks for a review: the Codex bot ignores `@codex review`
# posted by the GitHub Actions identity, so an explicit request must come from
# a user or agent account. OpenAI documents automatic reviews when a PR is
# opened or a draft is marked ready, so those actions wait without a request
# comment; `synchronize` and `reopened` have no documented automatic trigger
# and rely on an explicit request.
#
# Environment:
#   REPO                         owner/name (required)
#   PR                           pull request number (required)
#   HEAD                         head commit sha (required; the sha this check is bound to)
#   GATE_PR_ACTION               opened|synchronize|reopened|ready_for_review
#   GATE_TIMEOUT_SECONDS         absolute total budget from job start, default 1200
#   GATE_REVIEW_TIMEOUT_SECONDS  review wait from the first request evidence
#                                (explicit request or automatic trigger), default 900;
#                                the absolute total budget from job start still caps it
#   GATE_REQUEST_GRACE_SECONDS   fail-fast when no request exists, default 0 = disabled
#   GATE_WARN_AFTER_SECONDS      single warning line while no verdict exists, default 60
#
# Exit codes:
#   0  clean       completed review, no unresolved findings, proof for HEAD
#   1  findings    completed review with unresolved findings
#   2  head_moved  the branch head is no longer HEAD (a newer run gates it)
#   3  timeout / timeout_review
#   4  api_error   repeated GitHub API failures
#   5  failed      the Codex review itself failed (for example quota)
#   6  no_request  grace expired without a request (only with GATE_REQUEST_GRACE_SECONDS>0)
#   64 unknown mode
set -uo pipefail

MODE="${1:-check}"

if [ "$MODE" != "check" ] && [ "$MODE" != "wait" ]; then
  echo "unknown mode: $MODE" >&2
  exit 64
fi

: "${REPO:?REPO required}" "${PR:?PR required}" "${HEAD:?HEAD required}"
TIMEOUT="${GATE_TIMEOUT_SECONDS:-1200}"
REVIEW_TIMEOUT="${GATE_REVIEW_TIMEOUT_SECONDS:-900}"
GRACE="${GATE_REQUEST_GRACE_SECONDS:-0}"
WARN_AFTER="${GATE_WARN_AFTER_SECONDS:-60}"
ACTION="${GATE_PR_ACTION:-}"
SHORT="${HEAD:0:10}"

# The review budget can never extend past the absolute one.
if [ "$REVIEW_TIMEOUT" -gt "$TIMEOUT" ]; then
  REVIEW_TIMEOUT="$TIMEOUT"
fi

GH_CALLS=0
POLLS=0
API_ERRS=0
API_ERROR_LIMIT=3
WARNED=0
START="$(date +%s)"
# Epoch of the first poll that saw request evidence (explicit or automatic).
# The review budget runs from here; 0 means no evidence seen yet.
REVIEW_START=0
ELAPSED=0
STATE=missing
UNRESOLVED=unknown
STATE_UPDATED=''
HEAD_DATE=''
RECEIPT_TIME=''
REQUEST_TIME=''
REQUEST_MODE=no
SUMMARY_PROOF=0
VERDICT=missing
RESULT=''

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
COMMENTS_FILE="$WORK/comments.json"
PARSE_FILE="$WORK/parse.txt"
HEADOID_FILE="$WORK/headoid"
HEADDATE_FILE="$WORK/headdate"
REVIEWS_FILE="$WORK/reviews.json"
REVIEWTS_FILE="$WORK/reviewts"

# Every GitHub API call goes through this wrapper so the final GATE_STATS line
# can report the measured call count.
ghc() {
  GH_CALLS=$((GH_CALLS + 1))
  gh "$@"
}

now_s() { date +%s; }

# Adaptive poll cadence: dense while a verdict is usually close, sparse in the
# long tail. 30 s up to 300 s elapsed, 60 s up to 600 s, 120 s afterwards.
poll_interval() {
  if [ "$1" -lt 300 ]; then echo 30
  elif [ "$1" -lt 600 ]; then echo 60
  else echo 120
  fi
}

# Returns 0 when the branch head is HEAD, 1 on API failure, 2 when it moved.
check_head() {
  if ! ghc pr view "$PR" --repo "$REPO" --json headRefOid --jq .headRefOid >"$HEADOID_FILE" 2>/dev/null; then
    return 1
  fi
  local current
  current="$(cat "$HEADOID_FILE")"
  if [ -z "$current" ]; then
    return 1
  fi
  if [ "$current" = "$HEAD" ]; then
    return 0
  fi
  return 2
}

fetch_head_date() {
  if ! ghc api "repos/$REPO/commits/$HEAD" --jq '.commit.committer.date // .commit.author.date // empty' >"$HEADDATE_FILE" 2>/dev/null; then
    HEAD_DATE=''
  else
    HEAD_DATE="$(cat "$HEADDATE_FILE")"
  fi
}

read_parse() {
  STATE=missing
  UNRESOLVED=unknown
  STATE_UPDATED=''
  RECEIPT_TIME=''
  REQUEST_TIME=''
  SUMMARY_PROOF=0
  local line
  while IFS= read -r line; do
    case "$line" in
      state=*) STATE="${line#state=}" ;;
      unresolved=*) UNRESOLVED="${line#unresolved=}" ;;
      updated=*) STATE_UPDATED="${line#updated=}" ;;
      receipt=*) RECEIPT_TIME="${line#receipt=}" ;;
      request=*) REQUEST_TIME="${line#request=}" ;;
      summary=*) SUMMARY_PROOF="${line#summary=}" ;;
    esac
  done <"$PARSE_FILE"
}

# Sets VERDICT (clean|findings|failed|pending|missing) from the parsed state.
# A state older than a newer review request is stale: the older verdict must
# not authorize the newer request. A completed clean state still needs proof
# for the exact HEAD before it counts. Manual-request reviews prove themselves
# with a receipt comment or a PR review object. Automatic reviews (PR opened,
# draft marked ready) publish only the summary comment: their proof is the
# summary's own completion row, which must name the head SHA and carry a
# completion time at or after the head commit date, so a state that kept the
# flags of an older review cannot pass as clean.
classify() {
  VERDICT=pending
  REQUEST_MODE=no
  if [ -n "$REQUEST_TIME" ]; then
    REQUEST_MODE=yes
  elif [ "$ACTION" = "opened" ] || [ "$ACTION" = "ready_for_review" ]; then
    REQUEST_MODE=auto
  fi
  if [ "$STATE" = "missing" ]; then
    VERDICT=missing
    return
  fi
  if [ -n "$REQUEST_TIME" ] && [ -n "$STATE_UPDATED" ] && [[ "$REQUEST_TIME" > "$STATE_UPDATED" ]]; then
    # A newer `@codex review` request for this same SHA supersedes the state.
    return
  fi
  if [ "$STATE" = "failed" ]; then
    VERDICT=failed
    return
  fi
  if [ "$STATE" != "completed" ]; then
    return
  fi
  if [ "$UNRESOLVED" = "true" ]; then
    VERDICT=findings
    return
  fi
  if [ "$UNRESOLVED" != "false" ]; then
    return
  fi
  if [ -n "$RECEIPT_TIME" ]; then
    VERDICT=clean
    return
  fi
  if [ "$REQUEST_MODE" = "auto" ] && [ "$SUMMARY_PROOF" = "1" ]; then
    VERDICT=clean
    return
  fi
  local rc=0
  review_proof_for_head || rc=$?
  if [ "$rc" -eq 2 ]; then
    API_FAIL=1
    return
  fi
  if [ "$rc" -eq 0 ]; then
    if [ -z "$RECEIPT_TIME" ] && [ -s "$REVIEWTS_FILE" ]; then
      RECEIPT_TIME="$(cat "$REVIEWTS_FILE")"
    fi
    VERDICT=clean
    return
  fi
  echo "unverified: state for $HEAD says completed with no unresolved findings but no receipt comment, PR review object or summary completion row proves it; waiting."
}

# Returns 0 when a bot PR review object exists for the exact HEAD (prints the
# earliest qualifying submitted_at; with a request for HEAD, only reviews at
# or after it qualify), 1 when no proof exists, 2 on API failure.
review_proof_for_head() {
  if ! ghc api --paginate "repos/$REPO/pulls/$PR/reviews?per_page=100" >"$REVIEWS_FILE" 2>/dev/null; then
    return 2
  fi
  [ -s "$REVIEWS_FILE" ] || return 1
  if ! python3 - "$HEAD" "$REVIEWS_FILE" "$REQUEST_TIME" >"$REVIEWTS_FILE" <<'PY'
import sys, json
head, path = sys.argv[1], sys.argv[2]
request = sys.argv[3] if len(sys.argv) > 3 else ''
# `gh api --paginate` concatenates one JSON array per page; decode each in turn.
data = []
dec = json.JSONDecoder()
raw = open(path).read()
idx = 0
while idx < len(raw):
    while idx < len(raw) and raw[idx] in ' \n\r\t':
        idx += 1
    if idx >= len(raw):
        break
    try:
        val, end = dec.raw_decode(raw, idx)
    except Exception:
        sys.exit(1)
    if isinstance(val, list):
        data.extend(val)
    elif isinstance(val, dict):
        data.append(val)
    idx = end
best = ''
for r in data:
    if (r.get('user') or {}).get('login') != 'chatgpt-codex-connector[bot]':
        continue
    if r.get('commit_id') != head:
        continue
    t = r.get('submitted_at') or ''
    if request and t < request:
        continue
    if not best or t < best:
        best = t
if not best:
    sys.exit(1)
print(best)
PY
  then
    return 1
  fi
  return 0
}

# Fetches every issue comment page and parses the state, the receipt proof and
# the request evidence. Returns 1 on API failure (API_FAIL=1); the parser never
# substitutes an empty list on failure, so an API error stays distinguishable
# from "no comments yet".
evaluate_once() {
  API_FAIL=0
  if ! ghc api --paginate "repos/$REPO/issues/$PR/comments?per_page=100" >"$COMMENTS_FILE" 2>/dev/null || [ ! -s "$COMMENTS_FILE" ]; then
    API_FAIL=1
    return 1
  fi
  if ! python3 - "$HEAD" "$SHORT" "$HEAD_DATE" "$COMMENTS_FILE" >"$PARSE_FILE" <<'PY'
import sys, re, json

head, short, head_date, path = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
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

BOT = 'chatgpt-codex-connector[bot]'
state = 'missing'
unresolved = 'unknown'
updated = ''
receipt = ''
request = ''

# Newest `codex-review-state:v1` block bound to the exact HEAD.
best = None
for c in data:
    if (c.get('user') or {}).get('login') != BOT:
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
    cr = obj.get('code_review') or {}
    if cr.get('commit_sha') != head:
        continue
    key = c.get('updated_at') or ''
    if best is None or key > best[0]:
        best = (key, cr, body)

# Automatic reviews publish only this summary comment: its Code Review
# completion row is the proof (a Security Review row is not). The row must
# name the head SHA and carry a completion time at or
# after the head commit date, so a state that kept the flags of an older
# review cannot pass as clean. A missing head commit date fails closed: the
# row is no proof without something to compare it against.
summary_proof = '0'
if best is not None and best[1].get('status') == 'completed' and best[1].get('has_unresolved_findings') is False:
    row_time = ''
    for line in best[2].splitlines():
        if not line.startswith('|') or 'Code Review' not in line or 'Completed' not in line:
            continue
        m = re.search(r'`([0-9a-fA-F]{7,10})`', line)
        if not m or not head.lower().startswith(m.group(1).lower()):
            continue
        t = re.search(r'relative-time datetime="([^"]+)"', line)
        if t:
            row_time = t.group(1)
        break
    if row_time and head_date and row_time >= head_date:
        summary_proof = '1'

if best is not None:
    updated, cr = best[0], best[1]
    state = cr.get('status') or 'unknown'
    val = cr.get('has_unresolved_findings')
    if val is True:
        unresolved = 'true'
    elif val is False:
        unresolved = 'false'

# Request evidence: a non-bot `@codex review` comment for this HEAD. SHA-like
# tokens (7-40 hex) in the body decide: any token matching the HEAD prefix
# (at least 7 chars) means the request targets HEAD; tokens that name only
# other commits mean it does not, whatever the date. Only a body with no
# SHA-like token at all falls back to "posted at or after the head commit
# date".
for c in data:
    login = (c.get('user') or {}).get('login') or ''
    if login == BOT or login.endswith('[bot]'):
        continue
    body = c.get('body') or ''
    if '@codex review' not in body.lower():
        continue
    created = c.get('created_at') or ''
    if not created:
        continue
    tokens = re.findall(r'\b[0-9a-fA-F]{7,40}\b', body)
    if tokens:
        for_head = any(head.lower().startswith(t.lower()) for t in tokens)
    elif head_date and created >= head_date:
        for_head = True
    else:
        for_head = False
    if not for_head:
        continue
    if not request or created > request:
        request = created

# Receipt proof: a bot comment naming the reviewed commit short sha. When a
# re-review was requested for HEAD, only a receipt at or after the latest
# matching request counts: an older receipt answering the previous request
# must not revive the previous verdict merely because the shared summary
# comment was edited afterwards (which moves the whole comment updated_at).
for c in data:
    if (c.get('user') or {}).get('login') != BOT:
        continue
    body = c.get('body') or ''
    if 'codex-review-receipt:v1' not in body:
        continue
    m = re.search(r'\*\*Reviewed commit:\*\*\s*`([0-9a-fA-F]{7,40})`', body)
    if not m:
        continue
    if not head.lower().startswith(m.group(1).lower()):
        continue
    t = c.get('created_at') or ''
    if request and t < request:
        continue
    if not receipt or t < receipt:
        receipt = t

print('state=%s' % state)
print('unresolved=%s' % unresolved)
print('updated=%s' % updated)
print('receipt=%s' % receipt)
print('request=%s' % request)
print('summary=%s' % summary_proof)
PY
  then
    API_FAIL=1
    return 1
  fi
  read_parse
  classify
}

finish() { # $1 = result token, $2 = exit code
  RESULT="$1"
  ELAPSED=$(( $(now_s) - START ))
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Codex review gate"
      echo ""
      echo "- head: \`$HEAD\`"
      echo "- action: ${ACTION:-unknown}"
      echo "- result: $RESULT"
      echo "- elapsed: ${ELAPSED}s"
      echo "- request evidence: $REQUEST_MODE${REQUEST_TIME:+ ($REQUEST_TIME)}"
      echo "- first receipt: ${RECEIPT_TIME:-none}"
      echo "- polls: $POLLS"
      echo "- gh calls: $GH_CALLS"
      echo ""
    } >>"$GITHUB_STEP_SUMMARY"
  fi
  echo "GATE_STATS polls=$POLLS gh_calls=$GH_CALLS elapsed=$ELAPSED request=$REQUEST_MODE result=$RESULT"
  exit "$2"
}

fetch_head_date

if [ "$MODE" = "check" ]; then
  POLLS=$((POLLS + 1))
  rc=0
  check_head || rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "HEAD_MOVED head=$HEAD is no longer the branch head; a newer run will gate it."
    echo "RESULT=head_moved"
    finish head_moved 2
  fi
  if [ "$rc" -ne 0 ]; then
    echo "RESULT=api_error could not read the pull request head."
    finish api_error 4
  fi
  if ! evaluate_once; then
    echo "RESULT=api_error could not read the review evidence."
    finish api_error 4
  fi
  echo "verdict=$VERDICT head=$HEAD"
  case "$VERDICT" in
    clean)    echo "RESULT=clean"; finish clean 0 ;;
    findings) echo "RESULT=findings Codex reported unresolved findings."; finish findings 1 ;;
    failed)   echo "RESULT=failed Codex review reported a service failure (for example quota)."; finish failed 5 ;;
    missing|pending) echo "RESULT=$VERDICT"; finish "$VERDICT" 1 ;;
    *)        echo "RESULT=$VERDICT"; finish "$VERDICT" 1 ;;
  esac
fi

# wait mode.
while :; do
  POLLS=$((POLLS + 1))
  rc=0
  check_head || rc=$?
  if [ "$rc" -eq 2 ]; then
    echo "HEAD_MOVED head=$HEAD is no longer the branch head; a newer run will gate it."
    echo "RESULT=head_moved"
    finish head_moved 2
  fi
  if [ "$rc" -ne 0 ]; then
    API_ERRS=$((API_ERRS + 1))
    echo "$(date -u +%FT%TZ) head check failed (attempt $API_ERRS/$API_ERROR_LIMIT)"
    if [ "$API_ERRS" -ge "$API_ERROR_LIMIT" ]; then
      echo "RESULT=api_error repeated GitHub API failures while reading the pull request."
      finish api_error 4
    fi
  else
    # Retry a missing head commit date once per poll: summary-only proof
    # fails closed while it is empty, but one transient failure at job
    # start must not block an automatic review for the whole run.
    if [ -z "$HEAD_DATE" ]; then
      fetch_head_date
    fi
    if ! evaluate_once; then
      API_ERRS=$((API_ERRS + 1))
      echo "$(date -u +%FT%TZ) comments fetch failed (attempt $API_ERRS/$API_ERROR_LIMIT)"
      if [ "$API_ERRS" -ge "$API_ERROR_LIMIT" ]; then
        echo "RESULT=api_error repeated GitHub API failures while reading the review evidence."
        finish api_error 4
      fi
    else
      if [ "$API_FAIL" -eq 0 ]; then
        API_ERRS=0
      else
        API_ERRS=$((API_ERRS + 1))
      fi
      if [ "$API_ERRS" -ge "$API_ERROR_LIMIT" ]; then
        echo "RESULT=api_error repeated GitHub API failures while reading the review evidence."
        finish api_error 4
      fi
      # Anchor the review budget to the first appearance of request
      # evidence, not to job start: a late request gets its full window.
      if [ "$REVIEW_START" -eq 0 ] && { [ "$REQUEST_MODE" = "yes" ] || [ "$REQUEST_MODE" = "auto" ]; }; then
        REVIEW_START="$(now_s)"
      fi
      echo "$(date -u +%FT%TZ) verdict=$VERDICT head=$HEAD"
      case "$VERDICT" in
        clean)    echo "RESULT=clean"; finish clean 0 ;;
        findings) echo "RESULT=findings Codex reported unresolved findings."; finish findings 1 ;;
        failed)   echo "RESULT=failed Codex review reported a service failure (for example quota)."; finish failed 5 ;;
      esac
    fi
  fi

  ELAPSED=$(( $(now_s) - START ))

  # A single warning line while there is nothing to act on yet.
  if [ "$WARNED" -eq 0 ] && [ "$ELAPSED" -ge "$WARN_AFTER" ]; then
    if [ "$VERDICT" = "missing" ] || [ "$VERDICT" = "pending" ]; then
      if [ "$REQUEST_MODE" = "yes" ] || [ "$REQUEST_MODE" = "auto" ]; then
        echo "no verdict for $HEAD after ${ELAPSED}s: waiting for the Codex review to finish."
      else
        echo "no receipt for $HEAD after ${ELAPSED}s: the review must be requested by a user/agent identity ('@codex review'), not by this workflow. Waiting until the deadline."
      fi
      WARNED=1
    fi
  fi

  if [ "$ELAPSED" -ge "$TIMEOUT" ]; then
    echo "RESULT=timeout no clean receipt for $HEAD within ${TIMEOUT}s."
    finish timeout 3
  fi
  # The total budget above is checked first and always caps this window.
  if [ "$REVIEW_START" -gt 0 ] && [ $(( $(now_s) - REVIEW_START )) -ge "$REVIEW_TIMEOUT" ]; then
    echo "RESULT=timeout_review no verdict for the requested review of $HEAD within ${REVIEW_TIMEOUT}s of the request."
    finish timeout_review 3
  fi
  # Fail-fast on a missing request: disabled unless GATE_REQUEST_GRACE_SECONDS>0.
  if [ "$GRACE" -gt 0 ] && [ "$REQUEST_MODE" = "no" ] \
     && { [ "$ACTION" = "synchronize" ] || [ "$ACTION" = "reopened" ]; } \
     && { [ "$VERDICT" = "missing" ] || [ "$VERDICT" = "pending" ]; } \
     && [ "$ELAPSED" -ge "$GRACE" ]; then
    echo "RESULT=no_request action=$ACTION has no '@codex review' request for $HEAD after ${ELAPSED}s and the ${GRACE}s grace expired."
    finish no_request 6
  fi

  sleep "$(poll_interval "$ELAPSED")"
done
