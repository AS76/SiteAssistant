# ADR 0001 — Codex review gate: timing, authenticity and fail-fast design

- Status: accepted
- Date: 2027-01-02
- Scope: `.github/workflows/codex-review-gate.yml`, `scripts/codex-review-gate.sh`, `tests/codex-review-gate.test.mjs`

## Context and history

The repo gates merges on the native Codex pull-request review: the required
check `codex-review` is produced by the `Codex review gate` workflow,
introduced in PR #125 on 2026-12-01. The Codex bot publishes its verdict only
as PR evidence — a summary comment with a hidden `codex-review-state:v1` JSON
block bound to a commit — so the workflow exists to turn that evidence into a
deterministic status check. The check stays required through classic branch
protection; native auto-merge lands the PR once every required check is green.

Operational defects accumulated on top of that base:

1. **The bot ignores review requests posted by the GitHub Actions identity.**
   A `@codex review` comment authored by the workflow's `GITHUB_TOKEN` does not
   start a review, so a gate that waits forever for a user/agent request burns
   the full job (observed on PR #127 and #135: 35-minute failed attempts, then
   a manual request answered within about a minute). The gate must therefore
   wait for evidence and never post requests itself.
2. **The wait was long and blind.** A fixed `GATE_TIMEOUT_SECONDS=2100` with a
   fixed 30 s poll held a runner for up to 35 minutes even when no request
   would ever come, and the check could not tell "no request yet" from
   "review running" from "API broken". `gh api --paginate` failures were masked
   with `|| echo '[]'`, making an API error indistinguishable from an empty
   comment list, and a clean-looking state comment for the right SHA was
   accepted without proof.
3. **A state comment alone is not always trustworthy.** On PR #141
   (2026-12-03) the connector updated the state to a freshly pushed SHA while
   keeping the flags of the previous review; no review for the new SHA ever
   ran. A clean verdict therefore needs proof that a review of that exact SHA
   really happened — but measured behavior shows the connector only posts
   receipt comments and review objects for manual requests (see Decision), so
   the proof rule must be path-aware to avoid systematic false blocks.

### 100-run analysis summary

Measured on 2027-01-02 from the workflow's completed runs via the GitHub API
(918 completed `pull_request` runs total: 437 success, 356 failure, 100
cancelled by concurrency, 25 skipped):

| Sample | n | median | p90 | p95 | max | >900 s | >1200 s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| all successful runs | 437 | 106 s | 199 s | 531 s | 2120 s | 15 (3.4 %) | 9 (2.1 %) |
| most recent 100 runs | 68 | 104 s | 140 s | 673 s | 1495 s | 2 (2.9 %) | 1 (1.5 %) |

Wall time includes queueing and checkout, so the receipt-only latency is
strictly lower than these figures. Of the 356 failures, 44 ran past the old
2100 s deadline (true timeout: no verdict arrived); 302 failed in under 600 s
(early verdicts such as findings, plus superseded states). The long tail —
reviews that eventually succeeded beyond 20 minutes — is a real minority
(about 2 %), and those cases need an explicit rerun path rather than an
unbounded runner hold.

## Decision

Keep the native Codex GitHub reviewer with its fixed model, keep the required
check name `codex-review`, keep the workflow's trigger, job name,
concurrency (per PR, cancel-in-progress) and pinned actions, and harden the
gate itself:

- **Explicit classification.** The gate now distinguishes `clean`, `findings`,
  `head_moved`, `timeout`/`timeout_review`, `api_error`, `failed`,
  `no_request` and `pending`/`missing` with documented exit codes (0–6, 64).
  A superseded run exits `head_moved` (2) before any success, so a stale run
  can never authorize an unreviewed SHA.
- **One evidence model.** The gate builds the evidence for HEAD once from
  the comments: the latest bot state bound to the exact SHA, the latest
  matching `@codex review` request, qualifying receipt comments, and (only
  when a completed clean state still lacks comment proof) a lazily fetched
  bot PR review object. All timestamps are parsed and compared as UTC
  instants — `Z`-suffixed GitHub ISO strings with or without fractional
  seconds — so no comparison relies on string ordering. A missing or invalid
  timestamp where one is required fails closed, and a malformed or truncated
  payload is an API failure, never partial evidence.
- **Receipt authenticity.** A clean verdict is accepted only when the newest
  state for the exact HEAD says `completed` with `has_unresolved_findings=false`
  **and** proof exists for that same SHA at or after the latest matching
  request. Proof is path-aware, because the connector's artifacts differ by
  trigger (measured on the last ten merged PRs):
  - **Manual requests** always produce a receipt comment
    (`codex-review-receipt:v1` … `**Reviewed commit:** `<short>``) and/or a bot
    PR review object with `commit_id == HEAD` (observed on PR
    #448/#449/#452/#453/#456). Those are required on this path, so a state
    that kept the flags of an older review — the incoherence observed on
    PR #141, where the state was updated to a new SHA while no review for it
    existed — cannot pass as clean.
  - **Automatic reviews** ("PR opened", observed on PR #450/#451/#454/#455/#457)
    publish **only** the summary comment: no receipt, no review object.
    Requiring one there would systematically false-block every auto-reviewed
    PR, which the owner explicitly forbids. On this path the summary's own
    Code Review completion row is the proof: the row must be the Code Review
    row (first table cell; a Security Review row is not proof however its
    other cells read), name the head SHA and carry a valid completion time at
    or after the head commit date, which also rejects the PR #141-style
    carry-over (a flag set inherited from a review completed before the head
    commit existed).
  - A clean-looking state with no proof on its path stays `pending` (logged
    `unverified`), not clean and not a hard block.
- **Staleness.** A state older than a newer `@codex review` request for the
  same SHA is pending for that request: a re-review on the same SHA is
  legitimate and the older verdict must not authorize the newer request. A
  request at the exact state timestamp does not supersede it (the boundary is
  inclusive), while a state whose `updated_at` is missing or invalid can
  never be shown newer and fails closed.
- **Adaptive polling.** First check immediate, then 30 s up to 300 s elapsed,
  60 s up to 600 s, 120 s afterwards. Every `gh` call is counted and reported
  in a final `GATE_STATS polls=… gh_calls=… elapsed=… request=yes|no|auto
  result=…` line plus a `$GITHUB_STEP_SUMMARY` block. This is a measured
  proxy, not a claim of API-call savings; production values will be aggregated
  over 7 days before any savings statement.
- **API errors are visible.** `gh` failures are counted per consecutive
  attempt and exit `api_error` (4) after 3; an API failure is never masked as
  an empty comment list. Malformed or truncated comments/reviews payloads are
  API failures too, and `check` mode exits `api_error` (4) when the lazily
  needed review proof cannot be read, like `wait` mode.
- **Fail-fast stays disabled.** `GATE_REQUEST_GRACE_SECONDS: '0'` (default,
  disabled) keeps a guarded `no_request` (6) mechanism in the script for
  `synchronize`/`reopened`; it will be enabled in a later PR only after
  trigger reliability is validated over 7 days.
- **Trigger evidence.** OpenAI documents automatic reviews on PR open and on
  marking a draft ready (observed in this repo: the summaries of PR #454 and
  #455 show review trigger "PR opened"). `reopened` has no documented or
  observed automatic trigger and is treated as request-required, like
  `synchronize`. No assumption beyond that.

### Parameters and rationale

| Parameter | Default | Rationale |
| --- | --- | --- |
| `GATE_TIMEOUT_SECONDS` | 1200 | Absolute budget from job start. Covers the observed p95 (531 s all-time, 673 s recent-100) with margin; the ~2 % historical tail beyond 20 minutes exits `timeout` instead of holding a runner to 35 minutes. The job hard cap stays 25 min. |
| `GATE_REVIEW_TIMEOUT_SECONDS` | 900 | Window from the first poll that sees request evidence (explicit request, or auto-triggered `opened`/`ready_for_review`), not from job start, so a late request keeps its full window. The absolute total budget from job start still caps it (checked first each poll). A 900 s window covers 96.6 % of historically successful runs when the request is prompt. |
| `GATE_REQUEST_GRACE_SECONDS` | 0 | Disabled. When >0, `synchronize`/`reopened` without any request evidence exit `no_request` after the grace period instead of holding the budget. Kept off until trigger reliability is measured for 7 days. |
| `GATE_WARN_AFTER_SECONDS` | 60 | Single warning line while no verdict exists, matching the observed success median (~106 s). |
| `GATE_PR_ACTION` | event action | Passed as `${{ github.event.action }}`; selects auto-trigger evidence (`opened`, `ready_for_review`) versus request-required (`synchronize`, `reopened`). |

## Sources

- GitHub Actions documentation: default job execution timeout is 360 minutes;
  `GITHUB_TOKEN` is limited to 1,000 requests/hour/repository — both argue
  against a blind 35-minute fixed hold with fixed 30 s polls.
- OpenAI Codex documentation (developers.openai.com/codex/cloud/code-review):
  reviews are triggered when a PR is opened, when a draft is marked ready, or
  on a `@codex review` comment; automatic reviews are documented for those
  triggers only.
- OpenAI Help Center: "Code review uses GPT-5.3-Codex". The native GitHub
  reviewer's model is fixed and not selectable.
- Owner note (2027-01-02): GPT-5.3-Codex is API-deprecated on 2027-04-01 and
  OpenAI recommends GPT-6.2 Sol for API integrations. This date is **not**
  assumed to apply to the managed GitHub reviewer; re-evaluate at the next
  relevant official OpenAI update.

## Alternatives considered

- **Leave the fixed 35-minute wait.** Rejected: it burns runner minutes on
  every no-request push, cannot distinguish outcomes and cannot detect a
  false clean receipt.
- **Have the gate call for a review itself.** Rejected: the bot ignores
  requests posted by the GitHub Actions identity (observed), and an automatic
  request call would spend Codex usage on every push, including superseded
  heads.
- **Switch reviewer model or integrate the API directly.** Rejected: the
  managed GitHub reviewer's model is fixed; a direct API integration is a
  different product with its own credentials, costs and limitations, out of
  scope for hardening this gate.

## Tradeoffs

- About 2 % of historically successful reviews (9/437; 1/68 in the most
  recent 100) needed more than 20 minutes wall time. With the 1200 s budget
  those runs now exit `timeout` and require an explicit rerun instead of
  silently holding a runner. The rerun path is the documented recovery
  (`gh run rerun --failed` after the verdict exists), already exercised
  operationally.
- Adaptive polling lengthens the worst-case detection gap from 30 s to
  120 s in the long tail. A verdict that lands just after a poll is picked up
  at the next one; the deadlines are checked at each poll, so no budget is
  exceeded.

## Known limitations

- The native GitHub reviewer model is fixed (GPT-5.3-Codex per the OpenAI Help
  Center), not selectable; re-evaluate at the next relevant official OpenAI
  update (owner note above).
- The gate reads the summary's `has_unresolved_findings` flag, not individual
  review threads; proof is checked at the receipt/review-object level, not
  thread by thread.
- **The gate is currently bypassable by a pull request that edits the gate
  workflow or script itself.** Verified: `pull_request` workflows run from the
  PR head, so the required check executes the PR's own gate code; the required
  `codex-review` check is reported by GitHub Actions (app_id 15368) through
  classic branch protection, and the `main-protection` ruleset sets
  `require_code_owner_review: false` with no CODEOWNERS file in the repo.
  A trusted-workflow configuration or a CODEOWNERS rule would close this; that
  is an owner decision on branch protection and intentionally out of scope
  here.
- `reopened` auto-review is undocumented and unobserved; it is treated as
  request-required. `opened` and `ready_for_review` auto-triggers are
  documented and observed (PR #454/#455 summaries show "PR opened").
- Fail-fast on a missing request stays disabled (`GATE_REQUEST_GRACE_SECONDS:
  '0'`) until trigger reliability is validated over 7 days; enabling it is a
  later, separate PR.

## Rollout, rollback and monitoring

- **Rollout:** merge of this change; the next PR events run the new gate.
- **Rollback:** revert the commit; pre-change copies of both files are kept in
  `/root/vps-ops/backups/codex-review-gate-20270102/` (SHA-256 verified
  against `SHA256SUMS`) and restore the previous behavior verbatim.
- **7-day monitoring** (before enabling fail-fast or claiming any savings):
  push→request latency, duplicate request percentage, false blocks (timeout or
  unverified on runs whose verdict later arrives clean), `GATE_STATS`
  `gh_calls` aggregated across runs, and Codex usage where observable.
- The operational watcher and the review-request skill are updated separately
  from this repository change.
