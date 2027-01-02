// Tests for scripts/codex-review-gate.sh, the gate that turns the Codex
// pull-request review into the required `codex-review` status check.
// Pure Node: no network, no dependencies. `gh`, `date` and `sleep` are faked
// through a temporary PATH so the gate's GitHub API calls and its adaptive
// clock are observable and deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_DIR = join(import.meta.dirname, '..');
const SCRIPT = join(REPO_DIR, 'scripts', 'codex-review-gate.sh');

const HEAD = 'c64c36154b9937cf1d5afbd5b1605ad79827ed59';
const SHORT = HEAD.slice(0, 10);
const OTHER_SHA = '007b7fbd167fe8f47a6aae6bc20f265f917a8d80';
const HEAD_DATE = '2027-01-01T22:50:00Z';

const botSummary = ({
  sha = HEAD,
  status = 'completed',
  unresolved = false,
  updated = '2027-01-01T23:00:00Z',
} = {}) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  created_at: updated,
  updated_at: updated,
  body: '<!-- codex-review-state:v1 ' + JSON.stringify({
    code_review: {
      commit_sha: sha,
      has_any_findings: unresolved,
      has_unresolved_findings: unresolved,
      status,
    },
  }) + ' -->',
});

const botReceipt = ({ short = SHORT, created = '2027-01-01T23:00:01Z' } = {}) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  created_at: created,
  updated_at: created,
  body: '<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn\'t find any major issues. Chef\'s kiss.\n\n**Reviewed commit:** `' + short + '`',
});

const userRequest = ({ created = '2027-01-01T22:55:00Z', body = '@codex review' } = {}) => ({
  user: { login: 'some-user' },
  created_at: created,
  updated_at: created,
  body,
});

const botReview = ({ sha = HEAD, submitted = '2027-01-01T23:00:00Z' } = {}) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  commit_id: sha,
  state: 'APPROVED',
  submitted_at: submitted,
});

// The summary comment exactly as the connector posts it for an automatic
// review (observed on PR #454/#455/#457): a hidden state block plus a
// visible completion row naming the reviewed commit short sha.
const autoSummary = ({
  sha = HEAD,
  rowSha,
  securityCompletedForHead = false,
  securityTrigger,
  updated = '2027-01-01T23:00:00Z',
  completedAt = '2027-01-01T22:59:59.449491Z',
  trigger = 'PR opened',
} = {}) => ({
  user: { login: 'chatgpt-codex-connector[bot]' },
  created_at: updated,
  updated_at: updated,
  body: '<!-- codex-pull-request-review-summary -->\n'
    + '<!-- codex-review-state:v1 ' + JSON.stringify({
      code_review: {
        commit_sha: sha,
        has_any_findings: false,
        has_unresolved_findings: false,
        status: 'completed',
      },
      security_review: { commit_sha: null, has_any_findings: null, has_unresolved_findings: null, status: null },
    }) + ' -->\n\n'
    + '<details>\n<summary><strong>Codex Review Summary</strong>: ✅ Completed</summary>\n\n'
    + 'This comment shows the latest Codex review activity on this pull request.\n\n'
    + '| Review | Status | Commit | Review trigger |\n'
    + '| --- | --- | --- | --- |\n'
    + '| 📝 **Code Review** | ✅ **Completed** <relative-time datetime="' + completedAt + '">' + completedAt + '</relative-time> | `' + (rowSha || sha).slice(0, 7) + '` | ' + trigger + ' |\n'
    + (securityCompletedForHead
      ? '| 🛡️ **Security Review** | ✅ **Completed** <relative-time datetime="' + completedAt + '">' + completedAt + '</relative-time> | `' + HEAD.slice(0, 7) + '` | ' + (securityTrigger || trigger) + ' |\n'
      : ''),
});

function makeFakeBin({ clockFile, fixturesDir }) {
  const bin = mkdtempSync(join(tmpdir(), 'codex-gate-bin-'));
  const gh = [
    '#!/usr/bin/env bash',
    'set -u',
    '# Optional time-dependent fixture: comments stay empty until the fake',
    '# clock reaches the epoch in $GH_FIXTURES/request_after.',
    'comments_now() {',
    '  if [ -f "$GH_FIXTURES/request_after" ]; then',
    '    if [ "$(cat "$FAKE_CLOCK")" -lt "$(cat "$GH_FIXTURES/request_after")" ]; then',
    "      echo '[]'",
    '      return 0',
    '    fi',
    '  fi',
    '  cat "$GH_FIXTURES/comments"',
    '}',
    '# Optional transient failures: the first N commits/ calls fail while',
    '# the counter in $GH_FIXTURES/commit_date_fail_times is positive.',
    'commit_date_now() {',
    '  if [ -f "$GH_FIXTURES/commit_date_fail_times" ]; then',
    '    n=$(cat "$GH_FIXTURES/commit_date_fail_times")',
    '    if [ "$n" -gt 0 ]; then',
    '      printf \'%s\' "$((n - 1))" > "$GH_FIXTURES/commit_date_fail_times"',
    '      echo "gh: simulated transient failure" >&2',
    '      return 1',
    '    fi',
    '  fi',
    '  cat "$GH_FIXTURES/commit_date"',
    '}',
    'if [ "${1:-}" = "pr" ]; then',
    '  if [ -f "$GH_FIXTURES/api_fail" ]; then echo "gh: simulated API failure" >&2; exit 1; fi',
    '  cat "$GH_FIXTURES/headoid"',
    '  exit $?',
    'fi',
    'if [ "${1:-}" = "api" ]; then',
    '  if [ -f "$GH_FIXTURES/api_fail" ]; then echo "gh: simulated API failure" >&2; exit 1; fi',
    '  case "$*" in',
    '    *"/reviews"*)',
    '      if [ -f "$GH_FIXTURES/reviews_fail" ]; then echo "gh: simulated reviews API failure" >&2; exit 1; fi',
    '      cat "$GH_FIXTURES/reviews"; exit $? ;;',
    '    *"--paginate"*) comments_now; exit $? ;;',
    '    *"commits/"*) commit_date_now; exit $? ;;',
    '  esac',
    'fi',
    'echo "fake gh: unexpected arguments: $*" >&2',
    'exit 1',
  ].join('\n');
  const date = [
    '#!/usr/bin/env bash',
    'set -u',
    'case "$*" in',
    '  *%FT%TZ*) echo "2027-01-02T00:00:00Z" ;;',
    '  *) cat "$FAKE_CLOCK" ;;',
    'esac',
  ].join('\n');
  const sleep = [
    '#!/usr/bin/env bash',
    'set -u',
    'printf \'%s\' "$(( $(cat "$FAKE_CLOCK") + ${1:-0} ))" > "$FAKE_CLOCK"',
  ].join('\n');
  for (const [name, content] of [['gh', gh], ['date', date], ['sleep', sleep]]) {
    writeFileSync(join(bin, name), content);
    chmodSync(join(bin, name), 0o755);
  }
  return { bin, clockFile, fixturesDir };
}

function setup({ comments = [], reviews = [], summary = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'codex-gate-'));
  const fixturesDir = join(dir, 'fixtures');
  mkdirSync(fixturesDir);
  const clockFile = join(dir, 'clock');
  writeFileSync(clockFile, '1000000');
  writeFileSync(join(fixturesDir, 'headoid'), HEAD + '\n');
  writeFileSync(join(fixturesDir, 'commit_date'), HEAD_DATE + '\n');
  writeFileSync(join(fixturesDir, 'comments'), JSON.stringify(comments));
  writeFileSync(join(fixturesDir, 'reviews'), JSON.stringify(reviews));
  const { bin } = makeFakeBin({ clockFile, fixturesDir });
  const stepSummary = join(dir, 'step-summary.md');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    REPO: 'octo-checks/demos',
    PR: '1',
    HEAD,
    GATE_PR_ACTION: 'synchronize',
    GATE_TIMEOUT_SECONDS: '70',
    GATE_REVIEW_TIMEOUT_SECONDS: '6',
    GATE_REQUEST_GRACE_SECONDS: '0',
    GATE_WARN_AFTER_SECONDS: '60',
    FAKE_CLOCK: clockFile,
    GH_FIXTURES: fixturesDir,
  };
  if (summary) env.GITHUB_STEP_SUMMARY = stepSummary;
  const run = (mode = 'wait', overrides = {}) =>
    spawnSync('bash', [SCRIPT, mode], {
      env: { ...env, ...overrides },
      encoding: 'utf8',
      timeout: 30_000,
    });
  return { dir, fixturesDir, bin, env, stepSummary, run };
}

function stats(stdout) {
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith('GATE_STATS '));
  assert.ok(line, `no GATE_STATS line in output:\n${stdout}`);
  const fields = {};
  for (const part of line.slice('GATE_STATS '.length).split(' ')) {
    const [key, value] = part.split('=');
    if (key) fields[key] = value === undefined ? true : value;
  }
  return fields;
}

// 1. clean state + clean receipt comment -> exit 0, counted gh calls, summary.
test('wait: a clean state with a receipt comment for HEAD exits 0', () => {
  const { run, stepSummary } = setup({
    comments: [botSummary(), botReceipt()],
    summary: true,
  });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.polls, '1');
  // commit date + head check + comments; no reviews call (receipt proves it).
  assert.equal(s.gh_calls, '3');
  assert.equal(s.result, 'clean');
  assert.equal(s.request, 'no');
  const summaryText = readFileSync(stepSummary, 'utf8');
  assert.match(summaryText, /### Codex review gate/);
  assert.match(summaryText, new RegExp('head: `' + HEAD + '`'));
  assert.match(summaryText, /- action: synchronize/);
  assert.match(summaryText, /- result: clean/);
  assert.match(summaryText, /- first receipt: 2027-01-01T23:00:01Z/);
});

// 2. findings state -> exit 1.
test('wait: unresolved findings exit 1', () => {
  const { run } = setup({ comments: [botSummary({ unresolved: true })] });
  const res = run();
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=findings/);
  assert.equal(stats(res.stdout).result, 'findings');
});

// 3. failed state -> exit 5.
test('wait: a failed review exits 5', () => {
  const { run } = setup({ comments: [botSummary({ status: 'failed' })] });
  const res = run();
  assert.equal(res.status, 5, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=failed/);
});

// 4. no state and no request, grace disabled -> total timeout exit 3.
test('wait: no state and no request with grace disabled times out (exit 3)', () => {
  const { run } = setup({ comments: [], reviews: [] });
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '5', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout/);
  assert.doesNotMatch(res.stdout, /RESULT=no_request/);
  assert.equal(stats(res.stdout).polls, '2');
});

// 4b. grace enabled, action=synchronize, no request -> no_request exit 6.
test('wait: grace enabled and synchronize without a request exits 6 (no_request)', () => {
  const { run } = setup({ comments: [] });
  const res = run('wait', { GATE_REQUEST_GRACE_SECONDS: '5' });
  assert.equal(res.status, 6, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=no_request/);
  assert.equal(stats(res.stdout).result, 'no_request');
});

// 5. request present + no state -> timeout_review exit 3 under small limits.
test('wait: a request without a state waits for the review deadline (timeout_review)', () => {
  const { run } = setup({ comments: [userRequest()] });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout_review/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'yes');
  assert.equal(s.result, 'timeout_review');
});

// 5b. a late request gets its own review window: the review budget runs from
// the first poll that sees the request, not from job start. The request only
// appears at elapsed 950 s; an elapsed-since-start budget would time out the
// moment it appears (elapsed 960 s), the anchored budget lets it run to
// 960+90=1050 s, reached at the next poll (1080 s).
test('wait: the review timeout starts when request evidence first appears, not at job start', () => {
  const { fixturesDir, run } = setup({ comments: [userRequest()] });
  writeFileSync(join(fixturesDir, 'request_after'), '1000950\n');
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '1500', GATE_REVIEW_TIMEOUT_SECONDS: '90' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout_review/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'yes');
  // Polls at 0,30,...,300 (11), 360,...,600 (5), 720,840,960 (request), 1080.
  assert.equal(s.polls, '20');
  assert.equal(s.elapsed, '1080');
});

// 5c. the absolute total budget still caps a late request's review window.
test('wait: the total budget caps the review window of a late request', () => {
  const { fixturesDir, run } = setup({ comments: [userRequest()] });
  writeFileSync(join(fixturesDir, 'request_after'), '1000950\n');
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '1000', GATE_REVIEW_TIMEOUT_SECONDS: '90' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  // Total deadline (1000 s, seen at the 1080 s poll) beats the review window.
  assert.match(res.stdout, /RESULT=timeout /);
  assert.doesNotMatch(res.stdout, /RESULT=timeout_review/);
  assert.equal(stats(res.stdout).elapsed, '1080');
});

// 6. state for a different SHA is ignored -> not clean.
test('wait: a state bound to another SHA is ignored (missing -> timeout)', () => {
  const { run } = setup({
    comments: [
      botSummary({ sha: OTHER_SHA }),
      botReceipt({ short: OTHER_SHA.slice(0, 10) }),
    ],
  });
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '5', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
  assert.match(res.stdout, /RESULT=timeout/);
});

// 7. completed clean state without proof -> unverified, never clean.
test('wait: a clean state without receipt or review proof stays unverified (timeout_review)', () => {
  const { run } = setup({ comments: [botSummary()], reviews: [] });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 7b. completed clean state with a PR review object proof for HEAD -> clean.
test('wait: a clean state proven by a PR review object for HEAD exits 0', () => {
  const { run } = setup({ comments: [botSummary()], reviews: [botReview()] });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  // commit date + head check + comments + reviews.
  assert.equal(stats(res.stdout).gh_calls, '4');
});

// 7b2. the review-object proof is paginated: the bot review for HEAD may sit
// on the second page of a 100+ reviews result.
test('wait: a PR review object on the second reviews page proves a clean state', () => {
  const { fixturesDir, run } = setup({ comments: [botSummary()], reviews: [] });
  const page1 = Array.from({ length: 100 }, () => botReview({ sha: OTHER_SHA }));
  const page2 = [botReview()];
  writeFileSync(
    join(fixturesDir, 'reviews'),
    JSON.stringify(page1) + '\n' + JSON.stringify(page2),
  );
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  // commit date + head check + comments + reviews (one paginated call).
  assert.equal(stats(res.stdout).gh_calls, '4');
});

// 7c. automatic reviews publish only the summary comment (observed on
// PR #454/#455/#457): its SHA-bound completion row is the proof.
test('wait: an automatic review summary with a completion row for HEAD exits 0', () => {
  const { run } = setup({ comments: [autoSummary()], reviews: [] });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'auto');
  assert.equal(s.result, 'clean');
  // No receipt and no review object: only the summary proves it.
  assert.equal(s.gh_calls, '3');
});

// 7c2. summary-only proof fails closed when the head commit date cannot be
// read: without it the completion row cannot be compared against the commit,
// so even a fresh-looking row is not proof. With a valid date it is (7c).
test('wait: an automatic summary is not clean when the head commit date is unavailable', () => {
  const missing = setup({ comments: [autoSummary()], reviews: [] });
  writeFileSync(join(missing.fixturesDir, 'commit_date'), '');
  const res = missing.run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);

  const dated = setup({ comments: [autoSummary()], reviews: [] });
  const ok = dated.run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /RESULT=clean/);
});

// 7c3. a transient head-date failure at job start is retried while polling:
// the first evaluate still fails closed (unverified), and once the retry
// lands the date the same automatic summary becomes clean in the same run.
test('wait: a missing head commit date is retried on polling until it lands', () => {
  const { fixturesDir, run } = setup({ comments: [autoSummary()], reviews: [] });
  // Fail the initial fetch and the first poll's retry; succeed afterwards.
  writeFileSync(join(fixturesDir, 'commit_date_fail_times'), '2');
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  // Poll 1 evaluated with no date: unverified, not clean.
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.polls, '2');
  assert.equal(s.result, 'clean');
  // initial fetch + poll1(head,retry,comments,reviews) + poll2(head,retry,comments).
  assert.equal(s.gh_calls, '8');
});

// 7d. the summary row is not proof when the completion predates the head
// commit (a state that kept the flags of an older review, as on PR #141).
test('wait: a summary completion row older than the head commit stays unverified', () => {
  const { run } = setup({
    comments: [autoSummary({ completedAt: '2027-01-01T22:49:59Z' })],
    reviews: [],
  });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 7e. the summary row naming another commit is not proof for HEAD.
test('wait: a summary completion row for another SHA stays unverified', () => {
  const { run } = setup({
    comments: [autoSummary({ sha: OTHER_SHA, updated: '2027-01-01T23:00:00Z' })],
    reviews: [],
  });
  const res = run('wait', { GATE_PR_ACTION: 'opened', GATE_TIMEOUT_SECONDS: '5', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 7g. only the Code Review row proves an automatic review: a completed
// Security Review row for HEAD must not certify clean flags that the hidden
// state carried over while the Code Review row still names another commit.
test('wait: a completed Security Review row for HEAD is not proof of the Code Review', () => {
  const { run } = setup({
    comments: [autoSummary({ rowSha: OTHER_SHA, securityCompletedForHead: true })],
    reviews: [],
  });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 7f. the summary row is not proof on the request path (synchronize), where
// the bot posts receipt comments (observed on PR #448/#449/#452/#453/#456).
test('wait: a bare summary without a receipt is not clean on the synchronize path', () => {
  const { run } = setup({ comments: [autoSummary()], reviews: [] });
  const res = run('wait', { GATE_PR_ACTION: 'synchronize' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 8. paginated comments: two concatenated JSON arrays, state on page 2.
test('wait: a state on the second comments page is parsed (concatenated arrays)', () => {
  const { fixturesDir, run } = setup({ comments: [] });
  const pages = JSON.stringify([botReceipt()]) + '\n' + JSON.stringify([botSummary()]);
  writeFileSync(join(fixturesDir, 'comments'), pages);
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
});

// 9. HEAD_MOVED via a different branch head -> exit 2 before any success.
test('wait: a moved head exits 2 even with a clean receipt', () => {
  const { fixturesDir, run } = setup({ comments: [botSummary(), botReceipt()] });
  writeFileSync(join(fixturesDir, 'headoid'), OTHER_SHA + '\n');
  const res = run();
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=head_moved/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
  assert.equal(stats(res.stdout).result, 'head_moved');
});

// 10. opened/ready_for_review without a request wait; synchronize fails fast.
test('wait: opened and ready_for_review without a request wait (no no_request)', () => {
  for (const action of ['opened', 'ready_for_review']) {
    const { run } = setup({ comments: [] });
    const res = run('wait', { GATE_PR_ACTION: action, GATE_REQUEST_GRACE_SECONDS: '5' });
    assert.equal(res.status, 3, res.stdout + res.stderr);
    assert.match(res.stdout, /RESULT=timeout_review/);
    assert.doesNotMatch(res.stdout, /RESULT=no_request/);
    assert.equal(stats(res.stdout).request, 'auto');
  }
});

test('wait: synchronize without a request fails fast when grace is enabled', () => {
  const { run } = setup({ comments: [] });
  const res = run('wait', { GATE_REQUEST_GRACE_SECONDS: '5' });
  assert.equal(res.status, 6, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=no_request/);
});

// 10b. reopened behaves like synchronize: request-required when grace is on.
test('wait: reopened without a request exits no_request when grace is enabled', () => {
  const { run } = setup({ comments: [] });
  const res = run('wait', { GATE_PR_ACTION: 'reopened', GATE_REQUEST_GRACE_SECONDS: '5' });
  assert.equal(res.status, 6, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=no_request/);
});

// 12. a state older than a newer request is stale -> pending, not clean.
test('wait: a newer re-review request makes an older clean state stale', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: '2027-01-01T23:00:00Z' }),
      botReceipt({ created: '2027-01-01T23:00:01Z' }),
      userRequest({ created: '2027-01-01T23:10:00Z' }),
    ],
  });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 12b. a request older than the state does not block the clean verdict.
test('wait: a request older than the state keeps the clean verdict', () => {
  const { run } = setup({
    comments: [
      userRequest({ created: '2027-01-01T22:55:00Z' }),
      botSummary({ updated: '2027-01-01T23:00:00Z' }),
      botReceipt({ created: '2027-01-01T23:00:01Z' }),
    ],
  });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'yes');
  assert.equal(s.result, 'clean');
});

// 12e. Codex P2 (2027-01-02): an older receipt must not revive the previous
// verdict after a newer re-review request, even when the shared summary
// comment is edited afterwards (updated_at 23:15) without changing its clean
// flags. Only a receipt at/after the latest request (23:10) counts; the
// boundary is inclusive, so a receipt exactly at the request qualifies.
test('wait: a receipt older than the latest re-review request does not revive a verdict after a summary edit', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: '2027-01-01T23:15:00Z' }),
      botReceipt({ created: '2027-01-01T23:00:00Z' }),
      userRequest({ created: '2027-01-01T23:10:00Z' }),
    ],
  });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
  assert.equal(stats(res.stdout).request, 'yes');
});

test('wait: a receipt at the latest re-review request proves the new verdict', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: '2027-01-01T23:15:00Z' }),
      botReceipt({ created: '2027-01-01T23:00:00Z' }),
      botReceipt({ created: '2027-01-01T23:10:00Z' }),
      userRequest({ created: '2027-01-01T23:10:00Z' }),
    ],
  });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'yes');
  assert.equal(s.result, 'clean');
});

// 12f. Same filter for PR review-object proof: a review submitted before the
// latest request does not count; the reported first receipt is the earliest
// review at/after the request (boundary inclusive).
test('wait: a PR review object older than the latest re-review request is not proof', () => {
  const comments = [
    botSummary({ updated: '2027-01-01T23:15:00Z' }),
    userRequest({ created: '2027-01-01T23:10:00Z' }),
  ];
  const oldOnly = setup({ comments, reviews: [botReview({ submitted: '2027-01-01T23:00:00Z' })] });
  const resOld = oldOnly.run();
  assert.equal(resOld.status, 3, resOld.stdout + resOld.stderr);
  assert.match(resOld.stdout, /unverified/);
  assert.match(resOld.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(resOld.stdout, /RESULT=clean/);

  const fresh = setup({
    comments,
    reviews: [
      botReview({ submitted: '2027-01-01T23:00:00Z' }),
      botReview({ submitted: '2027-01-01T23:10:00Z' }),
    ],
    summary: true,
  });
  const resFresh = fresh.run();
  assert.equal(resFresh.status, 0, resFresh.stdout + resFresh.stderr);
  assert.match(resFresh.stdout, /RESULT=clean/);
  assert.match(readFileSync(fresh.stepSummary, 'utf8'), /- first receipt: 2027-01-01T23:10:00Z/);
});

// 12c. a request comment that explicitly names another commit is not a
// request for HEAD, even when posted after the head commit date: the
// automatic review's clean summary must stay clean (mode auto), not be
// superseded by a phantom request for this SHA (mode yes -> timeout_review).
test('wait: a request naming another SHA does not supersede an automatic clean summary', () => {
  const { run } = setup({
    comments: [
      autoSummary(),
      userRequest({
        created: '2027-01-01T23:05:00Z',
        body: '@codex review for `' + OTHER_SHA + '`',
      }),
    ],
    reviews: [],
  });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
  const s = stats(res.stdout);
  assert.equal(s.request, 'auto');
  assert.equal(s.result, 'clean');
});

// 12d. a 7-char SHA token naming HEAD is a request for HEAD even when the
// comment predates the head commit date (no date fallback involved): the
// watcher writes 7-char short SHAs, which a 10-char prefix check never hits.
test('wait: a 7-char SHA token naming HEAD counts as a request for HEAD', () => {
  const { run } = setup({
    comments: [userRequest({
      created: '2027-01-01T22:45:00Z',
      body: '@codex review ' + HEAD.slice(0, 7),
    })],
  });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.equal(stats(res.stdout).request, 'yes');
});

// 12g. timestamps are compared as UTC instants, not strings: a fractional
// receipt in the same second as a whole-second request is older than it
// (string comparison would call it newer and accept a stale receipt).
test('wait: a fractional-second request beats a whole-second receipt in the same second', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: '2027-01-01T23:00:01Z' }),
      botReceipt({ created: '2027-01-01T23:00:00Z' }),
      userRequest({ created: '2027-01-01T23:00:00.500Z' }),
    ],
    reviews: [],
  });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 12h. the state/request boundary is inclusive on equal instants, with mixed
// fractional forms: a whole-second request does not supersede a state whose
// updated_at carries the same instant in fractional form (string comparison
// would call the state stale because 'Z' > '.').
test('wait: a request equal to the state timestamp does not supersede it', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: '2027-01-01T23:00:00.000000Z' }),
      botReceipt({ created: '2027-01-01T23:00:01Z' }),
      userRequest({ created: '2027-01-01T23:00:00Z' }),
    ],
    reviews: [],
  });
  const res = run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
});

// 12i. a request newer than a state whose updated_at is missing or invalid
// fails closed: an undatable state can never be shown newer than the
// request, so its clean flags cannot authorize it.
test('wait: a request after an undatable state stays not clean', () => {
  const { run } = setup({
    comments: [
      botSummary({ updated: 'not-a-timestamp' }),
      botReceipt({ created: '2027-01-01T23:15:00Z' }),
      userRequest({ created: '2027-01-01T23:10:00Z' }),
    ],
    reviews: [],
  });
  const res = run();
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout_review/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
  assert.equal(stats(res.stdout).request, 'yes');
});

// 7h. fractional summary rows: a completion row in the same second as a
// whole-second head date is at or after it and proves the review.
test('wait: a fractional completion row at a whole-second head date proves clean', () => {
  const { fixturesDir, run } = setup({ comments: [autoSummary({
    updated: '2027-01-01T23:00:00Z',
    completedAt: '2027-01-01T22:59:59.449491Z',
  })], reviews: [] });
  writeFileSync(join(fixturesDir, 'commit_date'), '2027-01-01T22:59:59Z\n');
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=clean/);
});

// 7i. the Code Review label check reads the first table cell only: a
// Security Review row whose trigger cell mentions "Code Review" is still not
// the Code Review row (a whole-line substring check would accept it).
test('wait: a Security Review row mentioning Code Review in the trigger cell is not proof', () => {
  const { run } = setup({
    comments: [autoSummary({
      rowSha: OTHER_SHA,
      securityCompletedForHead: true,
      securityTrigger: 'Code Review follow-up',
    })],
    reviews: [],
  });
  const res = run('wait', { GATE_PR_ACTION: 'opened' });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /unverified/);
  assert.doesNotMatch(res.stdout, /RESULT=clean/);
});

// 13b. a malformed or truncated comments payload is an API failure, never
// partial evidence: check mode exits 4 immediately, wait mode after the
// usual consecutive-failure threshold.
test('malformed comments JSON is an API error, not missing evidence', () => {
  const oneShot = setup({ comments: [] });
  writeFileSync(join(oneShot.fixturesDir, 'comments'), '[{"user": {"login":');
  const check = oneShot.run('check');
  assert.equal(check.status, 4, check.stdout + check.stderr);
  assert.match(check.stdout, /RESULT=api_error/);

  const polling = setup({ comments: [] });
  writeFileSync(join(polling.fixturesDir, 'comments'), '[{"user": {"login":');
  const wait = polling.run('wait', { GATE_TIMEOUT_SECONDS: '1300', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(wait.status, 4, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /RESULT=api_error/);
  assert.equal(stats(wait.stdout).polls, '3');
});

// 13c. a malformed reviews payload while the lazy review proof is needed is
// an API error, not "no proof": the run must not drift into unverified.
test('wait: malformed reviews JSON when proof is needed exits 4, not unverified', () => {
  const { fixturesDir, run } = setup({ comments: [botSummary()], reviews: [] });
  writeFileSync(join(fixturesDir, 'reviews'), 'not json at all');
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '1300', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(res.status, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=api_error/);
  assert.doesNotMatch(res.stdout, /unverified/);
  assert.doesNotMatch(res.stdout, /RESULT=timeout_review/);
});

// 13d. check mode fails closed on a reviews API failure while the lazy proof
// is needed, exactly like wait mode.
test('check: a reviews API failure when proof is needed exits 4', () => {
  const { fixturesDir, run } = setup({ comments: [botSummary()], reviews: [] });
  writeFileSync(join(fixturesDir, 'reviews_fail'), '1');
  const res = run('check');
  assert.equal(res.status, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=api_error/);
  assert.doesNotMatch(res.stdout, /RESULT=pending/);
});

// 13. repeated API failures are distinguishable from an empty comment list.
test('wait: three consecutive API failures exit 4 (api_error)', () => {
  const { fixturesDir, run } = setup({ comments: [] });
  writeFileSync(join(fixturesDir, 'api_fail'), '1');
  const res = run('wait', { GATE_TIMEOUT_SECONDS: '1300', GATE_REVIEW_TIMEOUT_SECONDS: '900' });
  assert.equal(res.status, 4, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=api_error/);
  assert.equal(stats(res.stdout).polls, '3');
});

// 11. adaptive cadence: poll count per schedule and measured gh calls.
test('wait: the adaptive cadence polls 30/60/120 s and spends fewer gh calls than a fixed 30 s baseline', () => {
  const { run } = setup({ comments: [] });
  const res = run('wait', {
    GATE_TIMEOUT_SECONDS: '1300',
    GATE_REVIEW_TIMEOUT_SECONDS: '900',
    GATE_WARN_AFTER_SECONDS: '60',
  });
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=timeout/);
  const s = stats(res.stdout);
  // Polls at 0,30,...,300 (11), then 360,...,600 (5), then 720,...,1320 (6).
  assert.equal(s.polls, '22');
  // One commit-date call plus two calls per poll; no review fetch (never clean).
  assert.equal(s.gh_calls, '45');
  // A fixed 30 s cadence over the same 1320 s would need 45 polls = 91 calls.
  assert.ok(Number(s.gh_calls) < 91, `gh_calls ${s.gh_calls} not below the fixed-30s baseline of 91`);
  // The single warning line appears exactly once.
  assert.equal((res.stdout.match(/no receipt for /g) || []).length, 1);
});

// check mode: single evaluation.
test('check: evaluates once and exits 0 on a clean receipt', () => {
  const { run } = setup({ comments: [botSummary(), botReceipt()] });
  const res = run('check');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /verdict=clean/);
  assert.match(res.stdout, /RESULT=clean/);
});

test('check: exits 1 on findings and 5 on failed', () => {
  const findings = setup({ comments: [botSummary({ unresolved: true })] });
  const r1 = findings.run('check');
  assert.equal(r1.status, 1, r1.stdout + r1.stderr);
  assert.match(r1.stdout, /verdict=findings/);
  const failed = setup({ comments: [botSummary({ status: 'failed' })] });
  const r2 = failed.run('check');
  assert.equal(r2.status, 5, r2.stdout + r2.stderr);
  assert.match(r2.stdout, /verdict=failed/);
});

test('check: a moved head exits 2', () => {
  const { fixturesDir, run } = setup({ comments: [botSummary(), botReceipt()] });
  writeFileSync(join(fixturesDir, 'headoid'), OTHER_SHA + '\n');
  const res = run('check');
  assert.equal(res.status, 2, res.stdout + res.stderr);
  assert.match(res.stdout, /RESULT=head_moved/);
});

test('an unknown mode exits 64', () => {
  const { env } = setup({});
  const res = spawnSync('bash', [SCRIPT, 'nonsense'], { env, encoding: 'utf8' });
  assert.equal(res.status, 64);
});
