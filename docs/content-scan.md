# Content and secret scanning harness

`scripts/content-scan.sh` is the repository's content control. It blocks secrets,
personal data and data files before they enter a public tree, and it fails closed:
a control that cannot run never reports a clean repository.

Dependencies are `git`, `grep`, `mktemp` and POSIX `sh`. There are no npm packages.

## Modes

| Mode | What it scans | Used by |
| --- | --- | --- |
| default | every tracked file (`git ls-files`) | `content-scan.yml` on push and pull request |
| `--staged` | files staged for commit (`git diff --cached`) | `.githooks/pre-commit` |
| `--history` | commit history, secret patterns only | run manually on a synthetic repository, see below |
| `--help` | prints the usage and exits 0 | humans |

Only one mode per invocation. An unknown argument exits non-zero.

## What is detected

Secrets, matched by shape and case-sensitive:

- PEM private key header lines;
- AWS access key identifiers beginning with `AKIA`;
- GitHub tokens: classic `ghp_` and fine-grained `github_pat_`;
- GitLab tokens beginning with `glpat-`;
- Slack tokens beginning with `xox` followed by `b`, `a`, `p`, `r` or `s`;
- Google API keys beginning with `AIza`;
- OpenAI-style keys beginning with `sk-`;
- Stripe secret and test keys beginning with `sk_live_` and `sk_test_`;
- JWT-shaped tokens: three base64url segments, the first beginning with `eyJ`,
  each at least ten characters;
- URLs that carry a user name and a password before the host. The host is matched
  up to the hostname only, so a URL inside a quoted string (`'postgres://…@localhost'`)
  is still recognised and a trailing quote or semicolon never joins the host.
  Credentials pointing at a loopback host (`localhost`, `127.0.0.1`, `0.0.0.0`,
  `::1`) are treated as local test placeholders and are not reported.

Personal data, matched only for tracked and staged files:

- Italian tax code (codice fiscale) shape;
- IBAN shape with the `IT` country prefix.

Data files are rejected by extension: `.xlsx`, `.xls`, `.xlsm`, `.csv`, `.tsv`,
`.dbf`, `.db`, `.sqlite`, `.sqlite3`, `.dump`, `.sql.gz`, `.parquet`.

Binary files are skipped through `grep -I`; text SVG and source files are scanned.
There is deliberately no broad `password=` or `secret=` rule: it would flag every
documentation page that explains a configuration example.

## What is not detected

- secrets without a recognisable shape, or with a shape that was altered;
- content inside images, PDFs, archives or other binary files (no OCR, no
  decompression);
- personal data other than the Italian tax code and IBAN shapes above;
- history, unless `--history` is requested, and only for secret patterns.

## Reports never contain values

A finding names the file. History mode names the commit and the files the commit
touched. The matching line, the matching value and the surrounding context are
never printed: the report is safe to paste into an issue or a log.

Example of a blocked run:

```text
CONTENT SCAN: possible secret in docs/example.txt
Content scan: blocked. Remove the reported content, not just from the commit message.
```

## Fail-closed behaviour

| Situation | Result |
| --- | --- |
| required tool missing (`git`, `grep`, `mktemp`) | exit 2 with the tool name |
| not inside a Git work tree | exit 2 |
| `git ls-files` or `git diff --cached` fails | exit 2 |
| `grep` exits 2 on a file | treated as a finding, exit 1 |
| `git rev-list --all --count` fails or is not a number | exit 2 |
| `git log` history scan fails | exit 2 |
| finding | exit 1 |

The file list is written to a temporary file and read line by line with
`while IFS= read -r f; do … done < "$tmp"`, so a file name with a space cannot
split into two names or hide a finding. Both listing commands run with
`core.quotepath=false`: Git otherwise quotes a non-ASCII name with octal escapes,
and `grep` would receive a path that does not exist, turning a legitimate file into
a finding. A `trap` removes the temporary files.

## History mode

`--history` runs `git log --all --diff-merges=on --format='__COMMIT__%H' --name-only
-G<patterns>`. It prints commits and file names, never the patch, so the matching
content stays out of the output. Commit records carry an explicit marker: a line
starting with `__COMMIT__` is the current commit and every other non-empty line is a
file name. The shape of a name is never used to decide what it is, so a tracked file
named exactly 40 hexadecimal characters — the shape of a commit hash — is reported as
a file, attributed to the commit that touched it. Limits:

- one theoretical collision remains: a file literally named `__COMMIT__<40 hex>` is
  indistinguishable from a commit record and would be consumed as one. No marker can
  rule this out on its own, and the alternative — escaping file names — would break
  the plain-text report; the case is recorded here rather than claimed impossible;
- only secret patterns are checked; tax code, IBAN and data-file rules apply to the
  current tree, not to history;
- `git log` selects commits, not files: the file list is every file the commit
  touched, and the report does not say which of them carried the match;
- `--diff-merges=on` is deliberate: without it `git log -G` skips merge diffs, and a
  secret introduced while resolving a conflict would only be visible in the merge
  commit. A merge diff is compared against each parent, so the same commit and file
  can be reported twice;
- refs, not `HEAD`, decide what is scanned: the guard is `git rev-list --all --count`,
  so an unborn `HEAD` on an orphan branch does not hide commits retained on other
  branches. When no ref holds a commit the mode returns clean;
- the loopback exception for credential URLs is not applied in history mode, so a
  throwaway local connection string committed in the past is reported;
- unreachable objects and reflog entries are not scanned: `--all` covers refs, not
  everything still present in the object database;
- a history scan over this repository has not been performed in the increment that
  introduced this mode. It is exercised only on synthetic temporary repositories.

Never treat a clean history run as proof that the history is free of secrets; it
is proof that the current patterns did not match the commits reachable from refs.

## How CI uses the scanner

`.github/workflows/content-scan.yml` runs `sh scripts/content-scan.sh` on every push
and every pull request; the `scan` job is a required check on `main`. The
`.githooks/pre-commit` hook runs the same script with `--staged`.

The harness itself is covered by `tests/content-scan.test.mjs`, which is imported by
`tests/index.js` and therefore runs in the main `npm test` matrix. It builds
temporary Git repositories, invokes the real scanner through `sh`, and checks both
directions: a clean tree passes, a planted secret fails, and the report names the
file without printing the value. The regression cases cover a file name with a
space, a non-ASCII file name, a loopback credential URL inside quoted source, an
unborn `HEAD` with a secret on a retained ref, a secret introduced in a merge
conflict resolution, and a tracked file whose name is exactly 40 hexadecimal
characters: history mode must report that name as a file, attributed to its commit,
and the default mode must also block. The test source assembles every fake secret at
runtime, so the test file passes the scan it exercises.

Run the checks locally:

```sh
node tests/check-discovery.mjs
node --test --test-concurrency=1 tests/content-scan.test.mjs
node --test --test-concurrency=1 tests/workflow-policy.test.mjs
sh scripts/content-scan.sh
sh scripts/content-scan.sh --help
git diff --check
```

## Known limits

- no entropy or statistical scanner: a random-looking string without a known prefix
  is not reported;
- no OCR or image content analysis;
- no guarantee of detecting every secret: the harness raises the cost of a mistake,
  it does not replace review;
- false positives are possible. The patterns are targeted, but a real token in a
  documentation example is still a token and must be removed rather than allow-listed;
- the loopback exception is a deliberate blind spot for disposable local test
  credentials;
- `--history` needs a `git` that understands `--diff-merges` (2.31 or later). On an
  older `git` the history command fails and the run exits 2 rather than reporting a
  clean history;
- a finding blocks the commit or the pull request; the fix is to remove the content
  from the tree and, when it was committed, rotate the credential.
