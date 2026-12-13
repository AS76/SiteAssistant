// Tests for the content and secret scanning harness. Pure Node: temporary Git
// repositories, the real scanner invoked through `sh`, no network and no
// dependencies. Every fake secret is assembled at runtime by concatenation, so
// this file itself passes the content scan it tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCAN = join(import.meta.dirname, '..', 'scripts', 'content-scan.sh');

const FAKE_GITHUB_TOKEN = 'ghp_' + 'A'.repeat(36);
const FAKE_PEM_HEADER = '-----BEGIN ' + 'RSA PRIVATE KEY' + '-----';
const FAKE_JWT = 'eyJ' + 'A'.repeat(20) + '.' + 'B'.repeat(20) + '.' + 'C'.repeat(20);
const FAKE_CREDENTIAL_URL = 'https://' + 'user' + ':' + 'pass' + '@example.com';
const FAKE_LOOPBACK_URL = 'postgres' + '://' + 'user' + ':' + 'pass' + '@' + 'localhost';
const FAKE_CSV_NAME = 'fixture' + '.csv';
const ACCENTED_NAME = 'caffè.txt';

// HOME points inside the temporary directory so a developer's global Git
// configuration cannot change the result; the system configuration is skipped.
function testEnv(cwd) {
  return {
    ...process.env,
    HOME: cwd,
    XDG_CONFIG_HOME: join(cwd, '.xdg'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Content Scan Test',
    GIT_AUTHOR_EMAIL: 'content-scan@example.invalid',
    GIT_COMMITTER_NAME: 'Content Scan Test',
    GIT_COMMITTER_EMAIL: 'content-scan@example.invalid',
  };
}

function runGit(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: testEnv(cwd) });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function runScan(cwd, args = []) {
  const result = spawnSync('sh', [SCAN, ...args], { cwd, encoding: 'utf8', env: testEnv(cwd) });
  assert.equal(result.error, undefined, `could not run the scanner: ${result.error}`);
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  return { status: result.status, stdout, stderr, output: stdout + stderr };
}

function commitAll(repo, message) {
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '-qm', message]);
}

function createRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'content-scan-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  runGit(dir, ['init', '-q']);
  runGit(dir, ['config', 'user.name', 'Content Scan Test']);
  runGit(dir, ['config', 'user.email', 'content-scan@example.invalid']);
  return dir;
}

test('default mode reports a clean tracked tree with exit 0', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'README.txt'), 'A repository with no secrets.\n');
  commitAll(repo, 'clean tree');

  const result = runScan(repo);
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /clean/i);
});

test('a GitHub token in a tracked file fails and the report names the file only', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'token.txt'), 'value: ' + FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'add a token');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /token\.txt/);
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('a PEM private key header in a tracked file fails', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'key.txt'), FAKE_PEM_HEADER + '\nMIIB\n');
  commitAll(repo, 'add a private key header');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /key\.txt/);
});

test('a JWT-shaped token in a tracked file fails', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'session.txt'), 'token=' + FAKE_JWT + '\n');
  commitAll(repo, 'add a JWT');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /session\.txt/);
  assert.ok(!result.output.includes(FAKE_JWT), 'the report must not print the token value');
});

test('a URL with embedded credentials fails', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'notes.md'), 'Clone with ' + FAKE_CREDENTIAL_URL + '\n');
  commitAll(repo, 'add a credential URL');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /notes\.md/);
  assert.ok(!result.output.includes(FAKE_CREDENTIAL_URL), 'the report must not print the URL');
});

test('a tracked data file is rejected by extension', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, FAKE_CSV_NAME), 'id,value\n1,2\n');
  commitAll(repo, 'add a data file');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes(FAKE_CSV_NAME), 'the report must name the data file');
});

test('a file name with a space does not break the scan', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'leaked token.txt'), FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'add a file with a space in the name');

  const result = runScan(repo);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('leaked token.txt'), 'the report must name the file with its space');
});

test('a clean tracked file with a non-ASCII name is scanned, not quoted', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'README.txt'), 'A repository with no secrets.\n');
  writeFileSync(join(repo, ACCENTED_NAME), 'A clean note with an accent in its name.\n');
  commitAll(repo, 'add a non-ASCII file name');

  // Without `core.quotepath=false` the path arrives octal-quoted, `grep` cannot
  // open it and a legitimate file blocks the run.
  const result = runScan(repo);
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /clean \(2 files\)/);
});

test('a loopback credential URL in quoted source is a placeholder, not a finding', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'config.js'), "const url = '" + FAKE_LOOPBACK_URL + "';\n");
  commitAll(repo, 'add a local connection string');

  const result = runScan(repo);
  assert.equal(result.status, 0, result.output);
  assert.match(result.stdout, /clean/i);
});

test('staged mode detects a staged secret and fails', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'clean.txt'), 'clean\n');
  commitAll(repo, 'clean tree');
  writeFileSync(join(repo, 'staged-secret.txt'), FAKE_GITHUB_TOKEN + '\n');
  runGit(repo, ['add', 'staged-secret.txt']);

  const result = runScan(repo, ['--staged']);
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /staged-secret\.txt/);
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('staged mode stays clean when the staged file is clean', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'clean.txt'), 'clean\n');
  runGit(repo, ['add', 'clean.txt']);

  const result = runScan(repo, ['--staged']);
  assert.equal(result.status, 0, result.output);
});

test('history mode finds a secret removed from the tree and prints commit and file only', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'leaked.txt'), FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'add a leaked file');
  const leakedCommit = runGit(repo, ['rev-parse', 'HEAD']).trim();
  runGit(repo, ['rm', '-q', 'leaked.txt']);
  commitAll(repo, 'remove the leaked file');

  // The current tree is clean, so only history mode can see the secret.
  assert.equal(runScan(repo).status, 0, 'the tracked tree must be clean before the history check');

  const result = runScan(repo, ['--history']);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes(leakedCommit), 'the report must name the commit');
  assert.ok(result.output.includes('leaked.txt'), 'the report must name the file');
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('history mode scans retained refs when HEAD is unborn', (t) => {
  const repo = createRepo(t);
  writeFileSync(join(repo, 'leaked.txt'), FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'add a leaked file');
  const leakedCommit = runGit(repo, ['rev-parse', 'HEAD']).trim();

  // An orphan branch leaves HEAD unborn while the previous branch keeps its
  // commit: the secret is still reachable from a ref and must not be missed.
  runGit(repo, ['checkout', '-q', '--orphan', 'unrelated-start']);
  runGit(repo, ['rm', '-q', '-rf', '--', '.']);
  assert.equal(runGit(repo, ['rev-list', '--all', '--count']).trim(), '1');
  const unborn = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
    cwd: repo,
    encoding: 'utf8',
    env: testEnv(repo),
  });
  assert.notEqual(unborn.status, 0, 'HEAD must be unborn before the history run');

  const result = runScan(repo, ['--history']);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes(leakedCommit), 'the report must name the commit on the retained ref');
  assert.ok(result.output.includes('leaked.txt'), 'the report must name the file');
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('history mode inspects merge diffs and names the merge commit', (t) => {
  const repo = createRepo(t);
  const mainBranch = runGit(repo, ['symbolic-ref', '--short', 'HEAD']).trim();
  writeFileSync(join(repo, 'f.txt'), 'base\n');
  commitAll(repo, 'base');

  runGit(repo, ['checkout', '-q', '-b', 'side']);
  writeFileSync(join(repo, 'f.txt'), 'side\n');
  commitAll(repo, 'side change');

  runGit(repo, ['checkout', '-q', mainBranch]);
  writeFileSync(join(repo, 'f.txt'), 'main\n');
  commitAll(repo, 'main change');

  // The merge must conflict, so the resolution is a real merge diff.
  const merge = spawnSync('git', ['merge', 'side'], { cwd: repo, encoding: 'utf8', env: testEnv(repo) });
  assert.notEqual(merge.status, 0, 'the merge is expected to conflict');

  writeFileSync(join(repo, 'f.txt'), 'resolved\nvalue: ' + FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'resolve the conflict');
  const mergeCommit = runGit(repo, ['rev-parse', 'HEAD']).trim();
  const parents = runGit(repo, ['rev-list', '--parents', '-n', '1', mergeCommit]).trim().split(/\s+/);
  assert.equal(parents.length, 3, 'the commit must be a merge with two parents');

  // Without `--diff-merges=on` the secret exists only in the merge diff and
  // `git log -G` reports nothing.
  const result = runScan(repo, ['--history']);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes(mergeCommit), 'the report must name the merge commit');
  assert.ok(result.output.includes('f.txt'), 'the report must name the file');
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('history mode reports a hash-shaped file name as a file, not as a commit', (t) => {
  const repo = createRepo(t);
  // Exactly 40 lowercase hexadecimal characters: the shape of a commit hash.
  const hashShapedName = 'a'.repeat(40);
  writeFileSync(join(repo, hashShapedName), 'value: ' + FAKE_GITHUB_TOKEN + '\n');
  commitAll(repo, 'add a hash-shaped file name');
  const commit = runGit(repo, ['rev-parse', 'HEAD']).trim();

  // Control: the file is tracked, so the default mode must also block.
  const current = runScan(repo);
  assert.equal(current.status, 1, current.output);
  assert.ok(current.output.includes(hashShapedName), 'the report must name the hash-shaped file');

  // A name that looks like a commit must be reported as a file, attributed to the
  // commit that touched it, never consumed as the current commit.
  const result = runScan(repo, ['--history']);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes(hashShapedName), 'the report must name the hash-shaped file');
  assert.ok(result.output.includes(commit), 'the report must name the commit');
  assert.ok(
    result.output.includes('possible secret in commit ' + commit + ', file: ' + hashShapedName),
    'the report must attribute the hash-shaped file to the commit: ' + result.output,
  );
  assert.ok(!result.output.includes(FAKE_GITHUB_TOKEN), 'the report must not print the token value');
});

test('running outside a Git work tree fails closed', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'content-scan-nogit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // The ceiling stops Git from discovering a repository above the temporary
  // directory when the host's temporary directory happens to live inside one.
  const result = spawnSync('sh', [SCAN], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...testEnv(dir), GIT_CEILING_DIRECTORIES: dirname(dir) },
  });
  assert.equal(result.error, undefined, `could not run the scanner: ${result.error}`);
  assert.notEqual(result.status, 0, 'a non-Git directory must not be reported as clean');
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  assert.match(output, /not inside a Git work tree/);
  assert.doesNotMatch(output, /^Content scan: clean/m);
});

test('--help prints the usage and exits 0', () => {
  const result = spawnSync('sh', [SCAN, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--history/);
  assert.match(result.stdout, /--staged/);
});
