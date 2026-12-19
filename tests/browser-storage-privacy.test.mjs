// H3.8 part A — the cookie policy page and the privacy page derive their storage
// rows from app/storage-manifest.mjs, the neutral acknowledgement key replaces
// the demo-named one without losing the flag, and the queued attachment cap the
// page discloses is the cap the code enforces.
//
// The fixture is synthetic: placeholder controller, reserved-domain contact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderCookiePage, renderPrivacyPage } from '../server/privacy.mjs';
import {
  LEGACY_STORAGE_KEYS, NOTICE_ACK_PREFIX, QUEUED_ATTACHMENT_MAX_BYTES,
  STORAGE_MANIFEST, migrateStorageManifest, noticeAcknowledgementKey,
} from '../app/storage-manifest.mjs';
import { MAX_ATTACHMENT_BYTES } from '../server/repository.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const config = {
  ...JSON.parse(read('config/privacy.demo.json')),
  updatedAt: '2026-12-15',
  notice: { state: 'pending-legal-review', scope: 'instance', version: '1.0-synthetic' },
  operator: {
    name: 'Synthetic Operator', address: 'Fictional postal address',
    privacyEmail: 'privacy@controller.test', dpo: '',
  },
};

const cookiePage = (language, options) => renderCookiePage(config, language, options);
const keyLabel = (entry, language) => (entry.keyTemplate ?? entry.key)
  .replace('{site}', language === 'it' ? 'cantiere' : 'site');

test('the cookie page renders every declared storage surface in both languages', () => {
  for (const language of ['it', 'en']) {
    const page = cookiePage(language);
    for (const entry of STORAGE_MANIFEST) {
      assert.ok(page.includes(`<code>${escape(keyLabel(entry, language))}</code>`), `${language}: ${entry.id} key`);
      assert.ok(page.includes(escape(entry.purpose[language])), `${language}: ${entry.id} purpose`);
      assert.ok(page.includes(escape(entry.lifetime[language])), `${language}: ${entry.id} lifetime`);
    }
    // Mechanism names stay recognisable for a reader comparing with the browser.
    for (const mechanism of ['localStorage', 'sessionStorage', 'IndexedDB', 'Cache Storage']) {
      assert.ok(page.includes(mechanism), `${language}: ${mechanism}`);
    }
  }
});

test('the cookie page lists the two handoff tokens as temporary tab-scoped session keys', () => {
  for (const language of ['it', 'en']) {
    const page = cookiePage(language);
    const lifetime = language === 'it'
      ? /Fine della sessione o della scheda del browser; rimosso al successo o a errore terminale\./
      : /End of the browser session or tab; removed on success or terminal error\./;
    for (const key of ['sa-invitation-token', 'sa-reset-token']) {
      const start = page.indexOf(`<code>${key}</code>`);
      assert.notEqual(start, -1, `${language}: ${key} is listed`);
      const row = page.slice(page.lastIndexOf('<tr>', start), page.indexOf('</tr>', start));
      assert.match(row, /sessionStorage/, `${language}: ${key} mechanism`);
      assert.match(row, lifetime, `${language}: ${key} temporary tab/session lifetime`);
    }
  }
});

test('the privacy page names the session cookie from the manifest', () => {
  const cookie = STORAGE_MANIFEST.find(entry => entry.surface === 'cookie');
  for (const language of ['it', 'en']) {
    const page = renderPrivacyPage(config, language);
    assert.ok(page.includes(`<code>${cookie.key}</code>`), `${language}: session cookie name`);
    assert.match(page, language === 'it' ? /necessario per l’autenticazione/ : /necessary for authentication/);
  }
});

test('removing a manifest entry removes its row: the page cannot drift from the inventory', () => {
  const withoutQueue = structuredClone(STORAGE_MANIFEST).filter(entry => entry.id !== 'offline-queue');
  for (const language of ['it', 'en']) {
    const page = cookiePage(language, { manifest: withoutQueue });
    assert.ok(!page.includes('pending_ops'), `${language}: no queued store row`);
    assert.ok(page.includes('<code>mirror</code>'), `${language}: the other stores remain`);
    assert.ok(!page.includes('MiB'), `${language}: the withdrawn attachment disclosure is gone`);
  }
  const withoutCookie = structuredClone(STORAGE_MANIFEST).filter(entry => entry.surface !== 'cookie');
  const page = cookiePage('en', { manifest: withoutCookie });
  assert.ok(!page.includes('sa_session'), 'the cookie row follows the manifest');
});

test('the page keeps the truthful quarantine, lease, encryption and discard statements', () => {
  const it = cookiePage('it'), en = cookiePage('en');
  // Quarantine after expiry/sign-out, no local encryption, bounded 30-day lease.
  assert.match(it, /restano in quarantena dopo la scadenza della sessione o il logout/);
  assert.match(en, /remain quarantined after session expiry or sign-out/);
  assert.match(it, /non sono cifrati dall’applicazione/);
  assert.match(en, /not encrypted by the application/);
  assert.match(it, /scadono dopo 30 giorni se l’identità originale non rientra/);
  assert.match(en, /expire after 30 days unless the original identity signs back in/);
  assert.match(it, /fino alla sincronizzazione o allo scarto esplicito/i);
  assert.match(en, /until synchronisation or explicit discard/i);
  // The quarantine marker row and its lease are disclosed (angle brackets are
  // escaped by the page renderer).
  assert.match(it, /quarantine:&lt;ambito&gt;/);
  assert.match(en, /quarantine:&lt;scope&gt;/);
  // No invented remote deletion: the lease is device-local, the page never
  // promises that a server wipes a disconnected device.
  assert.doesNotMatch(it, /cancellazione remota|il server (?:elimina|cancella) (?:un )?dispositivo/i);
  assert.doesNotMatch(en, /remote (?:wipe|deletion)|the server (?:wipes|deletes) a device/i);
  // The renamed key appears, the demo-named one does not.
  assert.ok(it.includes('sa-assistant-notice:cantiere'));
  assert.ok(en.includes('sa-assistant-notice:site'));
  for (const page of [it, en]) assert.ok(!page.includes('sa-assistant-demo-notice'));
});

// A minimal in-memory Storage with the same contract the migration uses.
function fakeStorage(entries = []) {
  const values = new Map(entries);
  return {
    values,
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

test('the legacy notice key is migrated once, preserving the flag and touching nothing else', () => {
  const legacy = LEGACY_STORAGE_KEYS[0];
  assert.equal(legacy.replacedBy, 'assistant-notice-acknowledgement');
  const storage = fakeStorage([
    [`${legacy.key}site-a`, '1'],
    [`${legacy.key}site-b`, '0'],
    ['siteassistant-prefs', '{"version":2}'],
    // Same demo-word shape without the colon: a different key, never migrated.
    [`${legacy.key.slice(0, -1)}-other`, 'untouched'],
  ]);
  const report = migrateStorageManifest(storage);
  assert.deepEqual(report.copied, [
    { from: `${legacy.key}site-a`, to: `${NOTICE_ACK_PREFIX}site-a` },
    { from: `${legacy.key}site-b`, to: `${NOTICE_ACK_PREFIX}site-b` },
  ]);
  assert.deepEqual(report.removed, [`${legacy.key}site-a`, `${legacy.key}site-b`]);
  assert.deepEqual(report.failed, []);
  assert.equal(storage.getItem(`${NOTICE_ACK_PREFIX}site-a`), '1', 'the acknowledgement survives');
  assert.equal(storage.getItem(`${NOTICE_ACK_PREFIX}site-b`), '0', 'a stored false is a value, not an absence');
  assert.ok(!storage.values.has(`${legacy.key}site-a`), 'the legacy key is removed');
  assert.ok(!storage.values.has(`${legacy.key}site-b`), 'the legacy key is removed');
  assert.equal(storage.getItem('siteassistant-prefs'), '{"version":2}', 'unrelated storage is untouched');
  assert.equal(storage.getItem(`${legacy.key.slice(0, -1)}-other`), 'untouched', 'a near-miss key is untouched');
});

test('the migration is idempotent and an existing new key is never overwritten', () => {
  const legacy = LEGACY_STORAGE_KEYS[0];
  const storage = fakeStorage([[`${legacy.key}site-a`, '1']]);
  migrateStorageManifest(storage);
  const again = migrateStorageManifest(storage);
  assert.deepEqual(again.copied, []);
  assert.deepEqual(again.removed, []);
  assert.equal(storage.getItem(`${NOTICE_ACK_PREFIX}site-a`), '1');

  // A device that already acknowledged under the new key keeps its value.
  const both = fakeStorage([
    [`${legacy.key}site-a`, '0'],
    [`${NOTICE_ACK_PREFIX}site-a`, '1'],
  ]);
  const report = migrateStorageManifest(both);
  assert.deepEqual(report.copied, []);
  assert.deepEqual(report.removed, [`${legacy.key}site-a`]);
  assert.equal(both.getItem(`${NOTICE_ACK_PREFIX}site-a`), '1', 'the new value wins');
});

test('the migration treats an unavailable or failing storage as nothing to do', () => {
  assert.deepEqual(migrateStorageManifest(null), { scanned: 0, copied: [], removed: [], failed: [] });
  assert.deepEqual(migrateStorageManifest({}), { scanned: 0, copied: [], removed: [], failed: [] });
  const blocked = {
    get length() { throw new Error('storage disabled'); },
    key() { return null; }, getItem() { return null; }, removeItem() {},
  };
  const report = migrateStorageManifest(blocked);
  assert.equal(report.scanned, 0);
  assert.equal(report.failed.length, 1);
});

test('the application reads only the neutral key and migrates on start-up', () => {
  const source = read('app/app.mjs');
  assert.match(source, /const key = noticeAcknowledgementKey\(siteId\);/);
  assert.match(source, /try \{ migrateStorageManifest\(\); \}/);
  assert.doesNotMatch(source, /sa-assistant-demo-notice/);
  assert.throws(() => noticeAcknowledgementKey(''), /storageManifestInvalidSite/);
  assert.equal(noticeAcknowledgementKey('synthetic-site'), `${NOTICE_ACK_PREFIX}synthetic-site`);
});

test('the disclosed queued attachment cap is the cap the code enforces', () => {
  const queue = STORAGE_MANIFEST.find(entry => entry.containsAttachments);
  assert.equal(queue.maxBytes, QUEUED_ATTACHMENT_MAX_BYTES);
  assert.equal(QUEUED_ATTACHMENT_MAX_BYTES, 15 * 1024 * 1024);
  assert.equal(MAX_ATTACHMENT_BYTES, QUEUED_ATTACHMENT_MAX_BYTES, 'server and browser share one limit');
  // The client guards before queuing an attachment use the same literal, so the
  // disclosure cannot drift from the refusal. tests/increment-46-ui.test.mjs and
  // tests/attachments.test.mjs exercise the refusal above the limit.
  const guards = read('app/app.mjs').match(/(?:file|blob)\.size > 15 \* 1024 \* 1024/g) ?? [];
  assert.equal(guards.length, 3, 'the three upload guards keep the disclosed cap');
  const it = cookiePage('it'), en = cookiePage('en');
  assert.match(it, new RegExp(`file binario stesso \\(massimo ${QUEUED_ATTACHMENT_MAX_BYTES / 1048576} MiB per file\\)`));
  assert.match(en, new RegExp(`binary file itself \\(up to ${QUEUED_ATTACHMENT_MAX_BYTES / 1048576} MiB per file\\)`));
});
