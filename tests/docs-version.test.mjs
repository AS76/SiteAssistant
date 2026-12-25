// Anti-drift guard for the manual's version page and for the demo wording.
//
// The version page states which static assets and which database schema the
// installation runs; those two values must be the real ones in the checkout
// (`app/sw.js` and the last migration under `server/migrations/sqlite/`), in both
// languages. The manual must also never claim again that a hosted demo was
// retired: a hosted demo, where an operator runs one, belongs to that operator.
//
// Everything is read from the checkout with readFileSync: no network, no build,
// no fixture and no dependency on the docs-site toolchain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = `${root}docs-site/src/content/docs/`;
const VERSION_PAGES = {
  it: 'riferimento/versione.md',
  en: 'en/riferimento/versione.md',
};
// The verification sections of the two pages.
const VERIFY_HEADINGS = { it: '## Come verificare', en: '## How to verify' };
// Wording that stated a retirement the project cannot assert. Matched after
// normalisation, so case, punctuation and line wrapping do not matter.
const BANNED = [
  'demo ospitata è stata ritirata',
  'hosted demo has been retired',
];

const read = relativePath => readFileSync(`${root}${relativePath}`, 'utf8');

// Lowercase, fold typographic quotes and turn every punctuation run into a
// single space: a phrase survives a re-wrap, a bold marker or a trailing stop.
const normalise = text => text
  .normalize('NFKC')
  .toLowerCase()
  .replace(/[\u2018\u2019\u02BC`]/g, "'")
  .replace(/[\u201C\u201D]/g, '"')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

const swVersion = () => {
  const match = /const VERSION = '([^']+)'/.exec(read('app/sw.js'));
  assert.ok(match, 'app/sw.js does not declare a VERSION constant');
  return match[1];
};

const lastMigration = () => {
  const numbers = readdirSync(`${root}server/migrations/sqlite`)
    .map(name => /^(\d+)_.*\.sql$/.exec(name))
    .filter(Boolean)
    .map(match => Number(match[1]));
  assert.ok(numbers.length, 'server/migrations/sqlite holds no numbered migration');
  return Math.max(...numbers);
};

// The section that tells the reader how to check the two values.
const verifySection = (text, heading) => {
  const start = text.indexOf(heading);
  assert.notEqual(start, -1, `the page has no "${heading}" section`);
  const rest = text.slice(start + heading.length);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
};

const assetVersions = text => [...text.matchAll(/siteassistant-v15-\d+/g)].map(match => match[0]);
const schemaNumbers = text => [...text.matchAll(/^\|\s*(?:Schema database|Database schema)\s*\|\s*`(\d+)`/gm)].map(match => Number(match[1]));

const walk = directory => readdirSync(directory).flatMap(name => {
  const path = join(directory, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
});

const docPages = walk(docs)
  .filter(path => /\.(?:md|mdx)$/.test(path))
  .map(path => relative(docs, path).split(sep).join('/'))
  .sort();

test('the version pages state the static assets and the schema of the checkout', () => {
  const version = swVersion();
  const schema = lastMigration();
  for (const [language, page] of Object.entries(VERSION_PAGES)) {
    const text = read(`docs-site/src/content/docs/${page}`);
    const assets = assetVersions(text);
    assert.ok(assets.length, `${page} (${language}) states no static asset version`);
    for (const asset of assets) {
      assert.equal(asset, version, `${page} (${language}) states ${asset} instead of the ${version} in app/sw.js`);
    }
    const schemas = schemaNumbers(text);
    assert.equal(schemas.length, 1, `${page} (${language}) must have exactly one schema row, found ${schemas.length}`);
    assert.equal(schemas[0], schema, `${page} (${language}) states schema ${schemas[0]} instead of the last migration ${schema}`);
    const verify = verifySection(text, VERIFY_HEADINGS[language]);
    assert.ok(verify.includes(version), `${page} (${language}) does not tell the reader to look for ${version}`);
    assert.ok(verify.includes(`\`${schema}\``), `${page} (${language}) does not tell the reader to compare schema ${schema}`);
  }
});

test('the Italian and English version pages state the same numbers', () => {
  const it = read(`docs-site/src/content/docs/${VERSION_PAGES.it}`);
  const en = read(`docs-site/src/content/docs/${VERSION_PAGES.en}`);
  assert.deepEqual(assetVersions(it), assetVersions(en), 'the asset version differs between IT and EN');
  assert.deepEqual(schemaNumbers(it), schemaNumbers(en), 'the schema number differs between IT and EN');
});

test('no manual page claims that a hosted demo has been retired', () => {
  assert.ok(docPages.length, 'no manual page was found under docs-site/src/content/docs');
  for (const page of docPages) {
    const text = normalise(readFileSync(`${docs}${page}`, 'utf8'));
    for (const phrase of BANNED) {
      assert.equal(text.includes(normalise(phrase)), false,
        `${page} still states "${phrase}": a hosted demo, where an operator runs one, is operated by that operator`);
    }
  }
});
