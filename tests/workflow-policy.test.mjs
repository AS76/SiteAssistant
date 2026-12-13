// Policy test for the GitHub Actions workflow hardening. Pure Node, no
// network, no dependencies: it reads the workflow files from the repository
// and checks the rules that keep the supply-chain controls effective, so a
// future change cannot silently reintroduce an unpinned action, a workflow
// without top-level permissions or the non-reproducible install fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS_DIR = join(import.meta.dirname, '..', '.github', 'workflows');

// A `uses:` reference is pinned when the value ends with `@` followed by
// exactly 40 lowercase hexadecimal characters. Local actions (`./…`) and
// `docker://` images are not references to versioned marketplace actions.
const PINNED_SHA = /@[0-9a-f]{40}$/;

export function usesPinningViolations(text) {
  const violations = [];
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/.exec(line);
    if (!match) continue;
    const value = match[1];
    if (value.startsWith('./') || value.startsWith('../') || value.startsWith('docker://')) {
      continue;
    }
    if (!PINNED_SHA.test(value)) {
      violations.push(`unpinned action reference: ${value}`);
    }
  }
  return violations;
}

export function topLevelPermissionsViolations(text) {
  const hasTopLevel = text.split(/\r?\n/).some((line) => /^permissions:/.test(line));
  return hasTopLevel ? [] : ['missing top-level `permissions:` block'];
}

export function installFallbackViolations(text) {
  const normalized = text.replace(/\s+/g, ' ');
  return normalized.includes('npm ci || npm install')
    ? ['forbidden install fallback `npm ci || npm install`']
    : [];
}

export function validateWorkflow(text) {
  return [
    ...usesPinningViolations(text),
    ...topLevelPermissionsViolations(text),
    ...installFallbackViolations(text),
  ];
}

test('every workflow in .github/workflows passes the policy', () => {
  const files = readdirSync(WORKFLOWS_DIR).filter((name) => name.endsWith('.yml'));
  assert.ok(files.length > 0, 'no workflow files found');
  for (const file of files) {
    const text = readFileSync(join(WORKFLOWS_DIR, file), 'utf8');
    const violations = validateWorkflow(text);
    assert.deepEqual(violations, [], `${file} violates the workflow policy:\n${violations.join('\n')}`);
  }
});

test('a tag reference such as `uses: actions/checkout@v4` is rejected', () => {
  const sample = [
    'name: sample',
    'on: [pull_request]',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  sample:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
  ].join('\n');
  const violations = validateWorkflow(sample);
  assert.ok(
    violations.some((v) => v.includes('actions/checkout@v4')),
    `expected an unpinned-action violation, got: ${violations.join('; ')}`,
  );
});

test('a workflow without a top-level `permissions:` block is rejected', () => {
  const sample = [
    'name: sample',
    'on: [pull_request]',
    'jobs:',
    '  sample:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@' + 'a'.repeat(40),
  ].join('\n');
  const violations = validateWorkflow(sample);
  assert.ok(
    violations.some((v) => v.includes('permissions')),
    `expected a permissions violation, got: ${violations.join('; ')}`,
  );
});

test('the `npm ci || npm install` fallback is rejected', () => {
  const sample = [
    'name: sample',
    'on: [pull_request]',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  sample:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@' + 'a'.repeat(40),
    '      - run: npm ci || npm install --no-audit --no-fund',
  ].join('\n');
  const violations = validateWorkflow(sample);
  assert.ok(
    violations.some((v) => v.includes('npm ci || npm install')),
    `expected an install-fallback violation, got: ${violations.join('; ')}`,
  );
});
