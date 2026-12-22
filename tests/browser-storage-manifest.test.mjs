// H3.8 part A — the browser storage manifest is the single declarative inventory
// of the keys, prefixes, database, object stores and caches the PWA writes.
//
// Two directions are checked here:
//  * the manifest is internally consistent and every declared code/test path exists;
//  * every literal storage key used by `app/` (and the privacy source) is declared,
//    and a synthetic undeclared key is reported.
//
// The static scan is deliberately narrow: it reads the argument of real storage
// API calls (localStorage, sessionStorage, IndexedDB, the Cache API and
// document.cookie) and resolves file-level `const` declarations. Filenames, CSV
// headers and download labels are not storage keys and are never reported. An
// argument that cannot be resolved statically (a function call) is recorded as
// unresolved instead of being guessed; the manifest's `code` list and the
// DB_STORES check keep that hole closed for the current code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LEGACY_STORAGE_KEYS, NOTICE_ACK_PREFIX, QUEUED_ATTACHMENT_MAX_BYTES, STORAGE_DATA_CLASSES,
  STORAGE_MANIFEST, STORAGE_MANIFEST_VERSION, STORAGE_SCOPES, STORAGE_SURFACES,
  storageManifestAddress, validateStorageManifest,
} from '../app/storage-manifest.mjs';
import { DB_NAME, DB_STORES } from '../app/offline.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifestFile = 'app/storage-manifest.mjs';
const read = path => readFileSync(join(root, path), 'utf8');

function sourceFiles(directory) {
  return readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:mjs|js)$/.test(entry.name))
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort();
}

const appFiles = sourceFiles('app');
const scannedFiles = [
  ...appFiles.filter(path => path !== manifestFile),
  'server/privacy.mjs', 'server/invitations.mjs', 'server/signup.mjs',
];

// ---------------------------------------------------------------------------
// A small, dependency-free reader for storage call arguments.
// ---------------------------------------------------------------------------

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lineOf = (source, index) => source.slice(0, index).split('\n').length;

// A concrete cache name against a manifest pattern such as
// `siteassistant-v<version>-shell`. `partial` allows an unresolvable tail: the
// static prefix of a template literal is matched against the pattern prefix.
function matchesPattern(value, pattern, { partial = false } = {}) {
  const parts = pattern.split(/<[^>]+>/).map(escapeRegExp);
  return new RegExp(`^${parts.join('.*')}${partial ? '.*' : ''}$`).test(value);
}

function readArgument(source, openIndex) {
  let index = openIndex + 1, depth = 0, quote = null;
  const start = index;
  while (index < source.length) {
    const character = source[index];
    if (quote) {
      if (character === '\\') { index += 2; continue; }
      if (character === quote) quote = null;
      index += 1;
      continue;
    }
    if (character === "'" || character === '"' || character === '`') { quote = character; index += 1; continue; }
    if (character === '(' || character === '[' || character === '{') { depth += 1; index += 1; continue; }
    if (character === ')' || character === ']' || character === '}') {
      if (depth === 0) break;
      depth -= 1; index += 1; continue;
    }
    if (character === ',' && depth === 0) break;
    index += 1;
  }
  return source.slice(start, index).trim();
}

// Resolve a quoted string, a template literal or a file-level const to the value
// it carries. Returns { resolved: false } for anything the scan cannot know.
function resolveExpression(raw, consts, depth = 0) {
  const expression = raw.trim();
  const quoted = /^(['"])([\s\S]*)\1$/.exec(expression);
  if (quoted) return { resolved: true, value: quoted[2].replace(/\\(.)/g, '$1'), exact: true };
  const template = /^`([\s\S]*)`$/.exec(expression);
  if (template) return resolveTemplate(template[1], consts, depth);
  if (/^[A-Za-z_$][\w$]*$/.test(expression) && depth < 5) {
    const next = consts.get(expression);
    if (next !== undefined) return resolveExpression(next, consts, depth + 1);
  }
  return { resolved: false };
}

function resolveTemplate(body, consts, depth) {
  let value = '';
  let index = 0;
  while (index < body.length) {
    const opening = body.indexOf('${', index);
    if (opening === -1) { value += body.slice(index); return { resolved: true, value, exact: true }; }
    value += body.slice(index, opening);
    let cursor = opening + 2, level = 1;
    while (cursor < body.length && level > 0) {
      if (body[cursor] === '{') level += 1;
      else if (body[cursor] === '}') level -= 1;
      cursor += 1;
    }
    const part = resolveExpression(body.slice(opening + 2, cursor - 1), consts, depth + 1);
    // An unknown substitution ends the resolvable prefix: `${DATA}${f(x)}` keeps
    // the value of DATA and is matched as a prefix.
    if (!part.resolved || !part.exact) return { resolved: true, value, exact: false };
    value += part.value;
    index = cursor;
  }
  return { resolved: true, value, exact: true };
}

const STORAGE_CALLS = [
  ['localStorage-key', /(?:window\.)?localStorage\.(?:getItem|setItem|removeItem|key)\(/g],
  ['sessionStorage-key', /(?:window\.)?sessionStorage\.(?:getItem|setItem|removeItem|key)\(/g],
  ['indexedDB-database', /indexedDB\.open\(/g],
  ['indexedDB-store', /\.createObjectStore\(/g],
  ['cacheStorage', /caches\.(?:open|delete|match|has)\(/g],
];

function isDeclared(surface, value, exact, manifest) {
  return manifest.some(entry => {
    if (entry.surface !== surface) return false;
    if (entry.match === 'exact') return exact && entry.key === value;
    if (value.startsWith(entry.key)) return true;
    return (entry.patterns ?? []).some(pattern => matchesPattern(value, pattern, { partial: !exact }));
  });
}

// Scan one source file. `manifest` is injectable so a negative fixture can prove
// that an undeclared key is reported.
export function scanStorageSource(file, source, { manifest = STORAGE_MANIFEST } = {}) {
  const consts = new Map();
  for (const line of source.split(/\r?\n/)) {
    const declaration = /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*([^;]+?);?\s*$/.exec(line);
    if (declaration) consts.set(declaration[1], declaration[2]);
  }
  const defects = [], calls = [], unresolved = [];
  for (const [surface, pattern] of STORAGE_CALLS) {
    for (const match of source.matchAll(pattern)) {
      const argument = readArgument(source, match.index + match[0].length - 1);
      const resolved = resolveExpression(argument, consts);
      const where = `${file}:${lineOf(source, match.index)}`;
      if (!resolved.resolved) { unresolved.push({ surface, where, argument }); continue; }
      calls.push({ surface, value: resolved.value, exact: resolved.exact, where });
      if (!isDeclared(surface, resolved.value, resolved.exact, manifest)) {
        defects.push(`${where}: ${surface} ${JSON.stringify(resolved.value)} is not declared in ${manifestFile}`);
      }
    }
  }
  // A script that writes a cookie would be a browser cookie the HttpOnly session
  // cookie does not cover. The manifest must then declare the surface in that file.
  for (const match of source.matchAll(/document\.cookie/g)) {
    const where = `${file}:${lineOf(source, match.index)}`;
    const declared = manifest.some(entry => entry.surface === 'cookie' && entry.code.includes(file));
    if (!declared) defects.push(`${where}: document.cookie is not declared in ${manifestFile}`);
  }
  // The object-store names are declared once in an array, not at the call site.
  for (const match of source.matchAll(/export\s+const\s+DB_STORES\s*=\s*\[([^\]]*)\]/g)) {
    for (const literal of match[1].matchAll(/(['"])([^'"]+)\1/g)) {
      const where = `${file}:${lineOf(source, match.index)}`;
      calls.push({ surface: 'indexedDB-store', value: literal[2], exact: true, where });
      if (!manifest.some(entry => entry.surface === 'indexedDB-store' && entry.key === literal[2])) {
        defects.push(`${where}: indexedDB-store ${JSON.stringify(literal[2])} is not declared in ${manifestFile}`);
      }
    }
  }
  return { defects, calls, unresolved };
}

// ---------------------------------------------------------------------------
// Manifest shape
// ---------------------------------------------------------------------------

test('the storage manifest validates and covers every surface with a unique address', () => {
  assert.equal(STORAGE_MANIFEST_VERSION, 1);
  assert.deepEqual(validateStorageManifest(), []);
  for (const surface of STORAGE_SURFACES) {
    assert.ok(STORAGE_MANIFEST.some(entry => entry.surface === surface), `missing surface ${surface}`);
  }
  const addresses = STORAGE_MANIFEST.map(storageManifestAddress);
  assert.equal(new Set(addresses).size, addresses.length, 'addresses must be unique');
  for (const entry of STORAGE_MANIFEST) {
    assert.ok(STORAGE_SCOPES.includes(entry.scope), `${entry.id}: scope`);
    assert.ok(STORAGE_DATA_CLASSES.includes(entry.dataClass), `${entry.id}: data class`);
    assert.equal(typeof entry.containsPersonal, 'boolean', `${entry.id}: containsPersonal`);
    assert.equal(typeof entry.credential, 'boolean', `${entry.id}: credential`);
    assert.ok(entry.purpose.it.trim() && entry.purpose.en.trim(), `${entry.id}: purpose in both languages`);
    assert.ok(entry.lifetime.it.trim() && entry.lifetime.en.trim(), `${entry.id}: lifetime in both languages`);
  }
});

test('the only credentials are the session cookie and the two handoff tokens, and no entry names a password or a secret', () => {
  const credentials = STORAGE_MANIFEST.filter(entry => entry.credential);
  assert.deepEqual(credentials.map(entry => entry.id), ['session-cookie', 'invitation-handoff-token', 'reset-handoff-token']);
  for (const entry of STORAGE_MANIFEST) {
    assert.doesNotMatch(entry.key, /password|passwd|secret/i, entry.id);
    assert.doesNotMatch(entry.key, /=/, entry.id);
  }
});

test('sa-invitation-token and sa-reset-token are declared as tab-scoped credential session tokens', () => {
  for (const [id, key] of [['invitation-handoff-token', 'sa-invitation-token'], ['reset-handoff-token', 'sa-reset-token']]) {
    const entry = STORAGE_MANIFEST.find(item => item.id === id);
    assert.ok(entry, `${id} is declared`);
    assert.equal(entry.key, key);
    assert.equal(entry.surface, 'sessionStorage-key');
    assert.equal(entry.match, 'exact');
    assert.equal(entry.scope, 'browser-session');
    assert.equal(entry.dataClass, 'session-token');
    assert.equal(entry.credential, true);
  }
});

test('duplicate keys, unknown surfaces, bad prefixes and dangling legacy targets are rejected', () => {
  const clone = () => structuredClone(STORAGE_MANIFEST);
  const duplicate = clone();
  duplicate[1] = { ...duplicate[1], surface: duplicate[0].surface, key: duplicate[0].key, necessary: undefined };
  assert.ok(validateStorageManifest(duplicate).some(error => /duplicate surface address/.test(error)), 'duplicate');

  const unknown = clone();
  unknown[0].surface = 'websql';
  assert.ok(validateStorageManifest(unknown).some(error => /unknown surface/.test(error)), 'surface');

  const trailingColon = clone();
  trailingColon[1].key = 'sa-prefix:';
  trailingColon[1].match = 'exact';
  assert.ok(validateStorageManifest(trailingColon).some(error => /trailing colon/.test(error)), 'prefix as exact');

  const badPrefix = clone();
  badPrefix.find(entry => entry.id === 'assistant-notice-acknowledgement').keyTemplate = 'sa-something-else:{site}';
  assert.ok(validateStorageManifest(badPrefix).some(error => /keyTemplate must start/.test(error)), 'prefix template');

  const badCap = clone();
  badCap.find(entry => entry.id === 'offline-queue').containsAttachments = false;
  assert.ok(validateStorageManifest(badCap).some(error => /maxBytes requires containsAttachments/.test(error)), 'cap');

  const dangling = [{ ...LEGACY_STORAGE_KEYS[0], replacedBy: 'no-such-entry' }];
  assert.ok(validateStorageManifest(STORAGE_MANIFEST, dangling).some(error => /replacedBy/.test(error)), 'legacy target');
});

test('necessary is rejected on a non-cookie entry', () => {
  const manifest = structuredClone(STORAGE_MANIFEST);
  const entry = manifest.find(item => item.surface !== 'cookie');
  entry.necessary = true;
  const errors = validateStorageManifest(manifest);
  assert.ok(errors.some(error => error.includes('necessary belongs to cookies only')),
    `expected necessary rejection, got: ${errors.join(' | ')}`);
});

test('every declared code and test path exists, and the key or its helper appears there', () => {
  for (const entry of STORAGE_MANIFEST) {
    for (const path of [...entry.code, ...entry.tests]) {
      assert.ok(existsSync(join(root, path)), `${entry.id}: ${path} does not exist`);
    }
    const sources = entry.code.map(read);
    const helper = entry.symbol ? sources.some(source => source.includes(entry.symbol)) : false;
    assert.ok(sources.some(source => source.includes(entry.key)) || helper,
      `${entry.id}: ${entry.key} (or ${entry.symbol ?? 'its helper'}) must appear in ${entry.code.join(', ')}`);
  }
});

test('the IndexedDB database, object stores and queued blob cap match the offline store', () => {
  const databases = STORAGE_MANIFEST.filter(entry => entry.surface === 'indexedDB-database');
  assert.deepEqual(databases.map(entry => entry.key), [DB_NAME]);
  assert.deepEqual(
    STORAGE_MANIFEST.filter(entry => entry.surface === 'indexedDB-store').map(entry => entry.key).sort(),
    [...DB_STORES].sort(),
  );
  const blob = STORAGE_MANIFEST.find(entry => entry.containsAttachments);
  assert.ok(blob, 'the queued attachment blob is declared');
  assert.equal(blob.key, 'pending_ops');
  assert.equal(blob.maxBytes, QUEUED_ATTACHMENT_MAX_BYTES);
  assert.match(blob.purpose.it, /file binario/);
  assert.match(blob.purpose.en, /binary file/);
  assert.match(blob.lifetime.it, /scadono dopo 30 giorni/);
  assert.match(blob.lifetime.en, /expire after 30 days/);
});

test('the demo-named notice key survives only in the declared migration', () => {
  assert.equal(NOTICE_ACK_PREFIX, 'sa-assistant-notice:');
  const legacy = LEGACY_STORAGE_KEYS.find(entry => entry.replacedBy === 'assistant-notice-acknowledgement');
  assert.ok(legacy, 'the renamed acknowledgement is declared');
  for (const file of [...appFiles, 'server/privacy.mjs']) {
    if (file === manifestFile) continue;
    assert.ok(!read(file).includes(legacy.key), `${file} must not use the legacy key`);
  }
  assert.ok(read(manifestFile).includes(legacy.key), 'the migration source declares the legacy key');
});

// ---------------------------------------------------------------------------
// Static coverage
// ---------------------------------------------------------------------------

test('every literal storage key in app/, in the privacy source and in the handoff server scripts is declared', () => {
  const defects = [], unresolved = [];
  const found = [];
  for (const file of scannedFiles) {
    const scan = scanStorageSource(file, read(file));
    defects.push(...scan.defects);
    found.push(...scan.calls);
    unresolved.push(...scan.unresolved);
  }
  assert.deepEqual(defects, [], defects.join('\n'));
  // The scan must actually see the application's keys, not pass on an empty set.
  const values = new Set(found.filter(call => call.exact).map(call => call.value));
  for (const key of ['siteassistant-prefs', 'sa-language', 'sa-device-locked',
    'sa-activated', 'sa-logistics-view', 'siteassistant-hse-view',
    'sa-invitation-token', 'sa-reset-token']) {
    assert.ok(values.has(key), `the scan must find ${key}`);
  }
  // Cache names are built from constants; the resolved shell and data names must
  // match the declared patterns.
  assert.ok(found.some(call => call.surface === 'cacheStorage' && /^siteassistant-v[\d-]+-shell$/.test(call.value)),
    'the shell cache name is declared');
  assert.ok(found.some(call => call.surface === 'cacheStorage' && /^siteassistant-v[\d-]+-data-$/.test(call.value)),
    'the scoped data cache prefix is declared');
  // Unresolved arguments are known and few: the DB name parameter and the
  // object-store loop variable, both covered by the checks above.
  assert.deepEqual([...new Set(unresolved.map(entry => entry.argument))].sort(), ['key', 'name', 'store']);
});

test('the scanner reports an undeclared literal and resolves constants', () => {
  const cases = [
    ["localStorage.setItem('sa-undeclared-key', '1');", /localStorage-key "sa-undeclared-key"/],
    ['sessionStorage.getItem("sa-other-key");', /sessionStorage-key "sa-other-key"/],
    ["indexedDB.open('other-db', 1);", /indexedDB-database "other-db"/],
    ["db.createObjectStore('other_store', { keyPath: 'id' });", /indexedDB-store "other_store"/],
    ["caches.open('other-cache-v1');", /cacheStorage "other-cache-v1"/],
    ["document.cookie = 'x=1';", /document\.cookie is not declared/],
    ["const ROGUE_KEY = 'sa-rogue';\nlocalStorage.getItem(ROGUE_KEY);", /localStorage-key "sa-rogue"/],
    ["const LEGACY = 'sa-assistant-demo-notice:';\nlocalStorage.setItem(`${LEGACY}site`, '1');", /localStorage-key "sa-assistant-demo-notice:site"/],
  ];
  for (const [source, expected] of cases) {
    const { defects } = scanStorageSource('app/synthetic-fixture.mjs', source);
    assert.ok(defects.some(defect => expected.test(defect)), `${source} → ${defects.join(' | ')}`);
  }
});

test('the scanner ignores filenames, CSV headers and download labels', () => {
  const source = [
    "const fileName = 'siteassistant-export.csv';",
    "const columns = ['localStorage', 'sessionStorage', 'indexedDB', 'caches'];",
    "download('export.csv', 'text/csv');",
    "copyText(JSON.stringify({ storage: 'localStorage' }));",
    "const keys = new Map([['mirror', 'not a storage key']]);",
    "localStorage.setItem('sa-language', 'it');",
    "message('caches.open is not called here');",
  ].join('\n');
  const { defects } = scanStorageSource('app/synthetic-safe.mjs', source);
  assert.deepEqual(defects, []);
});

test('a storage key added to the privacy page from outside the manifest is reported', () => {
  const source = read('server/privacy.mjs');
  assert.match(source, /from '\.\.\/app\/storage-manifest\.mjs'/, 'the page imports the manifest');
  const { defects, calls } = scanStorageSource('server/privacy.mjs', source);
  assert.deepEqual(defects, []);
  assert.deepEqual(calls, [], 'the page renders keys, it does not call storage APIs');
});
