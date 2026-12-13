#!/bin/sh
# Content scan: secrets and personal data that must not enter the public repository.
#
# Fail-closed by design: a missing tool, a failing `git` command or a `grep` error
# exits non-zero, so a broken or disabled control cannot look like a clean
# repository. Findings are reported by file name (and commit, for --history); the
# matching value and the matching line are never printed.
#
# Dependencies: git, grep, mktemp and POSIX shell tools only.

set -eu

usage() {
  cat <<'USAGE'
Usage: sh scripts/content-scan.sh [MODE]

Modes:
  (default)   scan every tracked file for secrets, personal data and data files
  --staged    scan only the files staged for commit (used by the pre-commit hook)
  --history   scan the commit history for secret patterns only
  --help      print this message and exit 0

Reports name files and commits, never the matching values.
USAGE
}

mode=tracked
case $# in
  0) ;;
  1)
    case $1 in
      --help | -h) usage; exit 0 ;;
      --staged) mode=staged ;;
      --history) mode=history ;;
      *)
        printf 'Content scan: unknown argument: %s\n' "$1" >&2
        usage >&2
        exit 2
        ;;
    esac
    ;;
  *)
    echo 'Content scan: at most one argument is accepted.' >&2
    usage >&2
    exit 2
    ;;
esac

# A control that cannot run must not pass.
for tool in git grep mktemp; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Content scan: required tool not found: %s\n' "$tool" >&2
    exit 2
  fi
done

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo 'Content scan: not inside a Git work tree; refusing to report clean.' >&2
  exit 2
fi

# Secret patterns. Each one targets a recognisable shape; there is deliberately
# no broad `password=`/`secret=` rule, which would flag documentation examples.
pem='-----BEGIN [A-Z ]*PRIVATE KEY-----'
aws='AKIA[0-9A-Z]{16}'
github_classic='ghp_[A-Za-z0-9]{36}'
github_fine_grained='github_pat_[A-Za-z0-9_]{20,}'
gitlab='glpat-[A-Za-z0-9_-]{20,}'
slack='xox[baprs]-[A-Za-z0-9-]{10,}'
google_api='AIza[0-9A-Za-z_-]{35}'
openai='sk-[A-Za-z0-9]{20,}'
stripe='sk_live_[A-Za-z0-9]{16,}|sk_test_[A-Za-z0-9]{16,}'
# JWT: three base64url segments, the header starting with eyJ, at least 10 chars each.
jwt='eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}'
secret_pattern="$pem|$aws|$github_classic|$github_fine_grained|$gitlab|$slack|$google_api|$openai|$stripe|$jwt"

# URL that carries a user name and a password before the host. The host part ends
# at the hostname, not at a source delimiter: in `'postgres://user:pass@localhost'`
# the trailing quote and semicolon must not become part of the host, otherwise the
# loopback exception below cannot match.
credential_url='[A-Za-z][A-Za-z0-9+.-]*://[^/[:space:]@]+:[^/[:space:]@]+@(\[[0-9A-Fa-f:]+\]|[A-Za-z0-9._-]+)'
# Loopback hosts hold throwaway local test credentials, not secrets: the CI
# connection string for the throwaway test database is an example.
loopback_host='@(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])([:/]|$)'
# History mode matches the whole secret surface in one regex: `git log -G` takes
# a single pattern, and the loopback exception cannot be applied per line there.
history_pattern="$secret_pattern|$credential_url"

tax_code='\b[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]\b'
iban='\bIT[0-9]{2}[A-Z][0-9]{10}[0-9A-Z]{12}\b'

fail=0

report() {
  printf 'CONTENT SCAN: %s\n' "$1" >&2
  fail=1
}

scan_error() {
  printf 'CONTENT SCAN: scan error on %s (%s); treating it as a finding.\n' "$1" "$2" >&2
  fail=1
}

# grep_check PATTERN FILE -> 0 match, 1 no match, 2 error (reported by the caller).
grep_check() {
  grep_status=0
  grep -qIE -I -e "$1" -- "$2" 2>/dev/null || grep_status=$?
  return "$grep_status"
}

scan_text_file() {
  file=$1

  if grep_check "$secret_pattern" "$file"; then
    report "possible secret in $file"
  else
    grep_status=$?
    if [ "$grep_status" -ne 1 ]; then
      scan_error "$file" 'secret pattern check failed'
    fi
  fi

  # Credential URLs are extracted to a scratch file, never printed, so the
  # loopback placeholder can be discarded before reporting.
  grep_status=0
  grep -oIE -I -e "$credential_url" -- "$file" >"$hits" 2>/dev/null || grep_status=$?
  case $grep_status in
    0)
      grep_status=0
      grep -qvIE -e "$loopback_host" -- "$hits" || grep_status=$?
      case $grep_status in
        0) report "possible URL with embedded credentials in $file" ;;
        1) ;;
        *) scan_error "$file" 'credential URL check failed' ;;
      esac
      ;;
    1) ;;
    *) scan_error "$file" 'credential URL check failed' ;;
  esac

  if grep_check "$tax_code" "$file"; then
    report "possible Italian tax code in $file"
  else
    grep_status=$?
    if [ "$grep_status" -ne 1 ]; then
      scan_error "$file" 'tax code check failed'
    fi
  fi

  if grep_check "$iban" "$file"; then
    report "possible IBAN in $file"
  else
    grep_status=$?
    if [ "$grep_status" -ne 1 ]; then
      scan_error "$file" 'IBAN check failed'
    fi
  fi

  return 0
}

check_data_file() {
  file=$1
  case $file in
    *.xlsx | *.xls | *.xlsm | *.csv | *.tsv | *.dbf | *.db | *.sqlite | *.sqlite3 | *.dump | *.sql.gz | *.parquet)
      report "data file tracked in the repository: $file"
      ;;
  esac
  return 0
}

# --history: commits whose diff adds or removes a secret pattern. `git log -G`
# reports commits and touched file names; `--patch` is never used, so the matching
# content stays out of the output. `--diff-merges=on` is required because
# `git log -G` skips merge diffs by default, which would hide a secret introduced
# while resolving a conflict. Tax code, IBAN and data-file rules are not applied to
# history: they are about the current tree.
#
# Commit records carry an explicit marker instead of being recognised by the shape
# of their own value: a tracked file named exactly 40 hexadecimal characters would
# otherwise be read as a commit and never reported. Every non-empty line that does
# not start with the marker is a file name. A file literally named
# `__COMMIT__<40 hex>` remains indistinguishable from a commit record.
history_marker='__COMMIT__'

scan_history() {
  # HEAD alone is not the question: an unborn HEAD (an orphan branch) can coexist
  # with other refs that still carry commits, and a secret there is still a secret.
  grep_status=0
  ref_commits=$(git rev-list --all --count 2>/dev/null) || grep_status=$?
  if [ "$grep_status" -ne 0 ]; then
    echo 'Content scan: cannot read the commit graph; refusing to report clean.' >&2
    exit 2
  fi
  case $ref_commits in
    '' | *[!0-9]*)
      echo 'Content scan: cannot read the commit graph; refusing to report clean.' >&2
      exit 2
      ;;
  esac
  if [ "$ref_commits" -eq 0 ]; then
    return 0
  fi
  grep_status=0
  git log --all --diff-merges=on --format="${history_marker}%H" --name-only -G"$history_pattern" -- >"$tmp" 2>/dev/null || grep_status=$?
  if [ "$grep_status" -ne 0 ]; then
    echo 'Content scan: history scan failed; refusing to report clean.' >&2
    exit 2
  fi
  commit=''
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    case $line in
      "$history_marker"*)
        commit=${line#"$history_marker"}
        ;;
      *)
        report "possible secret in commit ${commit:-unknown}, file: $line"
        ;;
    esac
  done <"$tmp"
  return 0
}

tmp=$(mktemp "${TMPDIR:-/tmp}/content-scan-files.XXXXXX") || {
  echo 'Content scan: cannot create a temporary file.' >&2
  exit 2
}
hits=$(mktemp "${TMPDIR:-/tmp}/content-scan-hits.XXXXXX") || {
  rm -f "$tmp"
  echo 'Content scan: cannot create a temporary file.' >&2
  exit 2
}
cleanup() { rm -f "$tmp" "$hits"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM HUP

if [ "$mode" = history ]; then
  scan_history
  if [ "$fail" -ne 0 ]; then
    echo 'Content scan: blocked. A secret pattern appears in the history; the report above names commits and files only.' >&2
    exit 1
  fi
  echo 'Content scan: history clean (secrets only).'
  exit 0
fi

# The file list goes to a temporary file: iterating it line by line keeps names
# with spaces intact. `core.quotepath=false` keeps non-ASCII names unquoted: the
# default octal quoting would hand `grep` a path that does not exist.
list_status=0
if [ "$mode" = staged ]; then
  git -c core.quotepath=false diff --cached --name-only --diff-filter=ACMR >"$tmp" 2>/dev/null || list_status=$?
  list_failed='git diff --cached failed'
else
  git -c core.quotepath=false ls-files >"$tmp" 2>/dev/null || list_status=$?
  list_failed='git ls-files failed'
fi
if [ "$list_status" -ne 0 ]; then
  printf 'Content scan: %s; refusing to report clean.\n' "$list_failed" >&2
  exit 2
fi

if [ ! -s "$tmp" ]; then
  echo 'Content scan: nothing to check.'
  exit 0
fi

file_count=0
while IFS= read -r f; do
  [ -n "$f" ] || continue
  file_count=$((file_count + 1))
  check_data_file "$f"
  scan_text_file "$f"
done <"$tmp"

if [ "$fail" -ne 0 ]; then
  echo 'Content scan: blocked. Remove the reported content, not just from the commit message.' >&2
  exit 1
fi
printf 'Content scan: clean (%s files).\n' "$file_count"
