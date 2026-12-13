import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { approvedPrivacyConfig, privacyConfigIn, useNoticeUrl } from './helpers/privacy.mjs';

const email = 'applicant@example.invalid';
const ownerEmail = 'owner@example.invalid';
const httpsNotice = 'https://app.example.invalid/privacy';

async function fixture(t, { config, noticeUrl = null } = {}) {
  const database = await openTestDb();
  t.after(database.close);
  const mail = [];
  const mailer = async message => { mail.push(message); };
  const previous = process.env.ACCESS_REQUESTS_OPEN;
  process.env.ACCESS_REQUESTS_OPEN = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
    else process.env.ACCESS_REQUESTS_OPEN = previous;
  });
  useNoticeUrl(t, noticeUrl);
  const request = requestListener(createServer(database.db, {
    mailer, ownerEmail, publicUrl: 'https://app.example.invalid', privacyConfig: config,
  }));
  return { db: database.db, mail, mailer, request };
}

test('non-publishable notice rejects localized signup requests before rows and every mailer call', async t => {
  const f = await fixture(t, { config: privacyConfigIn('example') });
  let preflightCalls = 0;
  f.mailer.assertConfigured = () => { preflightCalls++; };
  const post = language => f.request('/api/auth/request', {
    method: 'POST', body: { email, language }, headers: { 'accept-language': language },
  });

  const italian = await post('it');
  t.assert.strictEqual(italian.status, 503);
  t.assert.deepStrictEqual(italian.body, {
    error: "Il modulo per aprire un account è temporaneamente sospeso: l'informativa privacy non è ancora pubblicata su questa installazione.",
    code: 'PRIVACY_NOTICE_UNAVAILABLE',
  });
  const english = await post('en');
  t.assert.strictEqual(english.status, 503);
  t.assert.deepStrictEqual(english.body, {
    error: 'The form to open an account is temporarily suspended: the privacy notice is not published yet on this installation.',
    code: 'PRIVACY_NOTICE_UNAVAILABLE',
  });
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.strictEqual(preflightCalls, 0);
});

test('only an approved notice published over HTTPS opens new access requests', async t => {
  const blocked = [
    ['pending-legal-review', 'pending-legal-review is publishable, not approval', httpsNotice],
    ['approved without PRIVACY_NOTICE_URL', 'approved', null],
    ['approved with a non-HTTPS URL', 'approved', 'http://app.example.invalid/privacy'],
    ['approved with an unparsable URL', 'approved', 'not a url'],
  ];
  for (const [label, state, noticeUrl] of blocked) {
    const f = await fixture(t, { config: privacyConfigIn(state), noticeUrl });
    let preflightCalls = 0;
    f.mailer.assertConfigured = () => { preflightCalls++; };
    const response = await f.request('/api/auth/request', { method: 'POST', body: { email, language: 'it' } });
    t.assert.strictEqual(response.status, 503, label);
    t.assert.strictEqual(response.body.code, 'PRIVACY_NOTICE_UNAVAILABLE', label);
    t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), [], label);
    t.assert.strictEqual(f.mail.length, 0, label);
    t.assert.strictEqual(preflightCalls, 0, label);
  }
});

test('an approved notice with an HTTPS URL preserves access request creation and one mail delivery', async t => {
  const f = await fixture(t, { config: approvedPrivacyConfig(), noticeUrl: httpsNotice });
  const response = await f.request('/api/auth/request', {
    method: 'POST', body: { email: ' APPLICANT@EXAMPLE.INVALID ', language: 'it' },
  });
  t.assert.strictEqual(response.status, 202);
  t.assert.deepStrictEqual(response.body, { status: 'accepted' });
  const rows = await f.db.all('SELECT email, status, language FROM signup_requests');
  t.assert.strictEqual(rows.length, 1);
  t.assert.strictEqual(rows[0].email, email);
  t.assert.strictEqual(rows[0].status, 'pending');
  t.assert.strictEqual(rows[0].language, 'it');
  t.assert.strictEqual(f.mail.length, 1);
  t.assert.strictEqual(f.mail[0].to, ownerEmail);
});
