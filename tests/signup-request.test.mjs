import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { messages } from '../app/i18n.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { approvedPrivacyConfig, privacyConfigIn, useNoticeUrl } from './helpers/privacy.mjs';

const email = 'applicant@example.invalid';
const ownerEmail = 'owner@example.invalid';
const httpsNotice = 'https://app.example.invalid/privacy';

async function fixture(t, { config = approvedPrivacyConfig(), noticeUrl = httpsNotice, flag = '1' } = {}) {
  const database = await openTestDb();
  t.after(database.close);
  const mail = [];
  let preflightCalls = 0;
  const mailer = async message => { mail.push(message); };
  mailer.assertConfigured = () => { preflightCalls++; };
  const previous = process.env.ACCESS_REQUESTS_OPEN;
  process.env.ACCESS_REQUESTS_OPEN = flag;
  t.after(() => {
    if (previous === undefined) delete process.env.ACCESS_REQUESTS_OPEN;
    else process.env.ACCESS_REQUESTS_OPEN = previous;
  });
  useNoticeUrl(t, noticeUrl);
  const request = requestListener(createServer(database.db, {
    mailer, ownerEmail, publicUrl: 'https://app.example.invalid', privacyConfig: config,
  }));
  return {
    db: database.db, mail, mailer, request,
    preflight: () => preflightCalls,
  };
}

test('legacy access requests are always 403 under a hostile flag, before notice, body, rows or mail', async t => {
  const blocked = [
    ['example', privacyConfigIn('example'), httpsNotice],
    ['pending-legal-review', privacyConfigIn('pending-legal-review'), httpsNotice],
    ['approved without PRIVACY_NOTICE_URL', approvedPrivacyConfig(), null],
    ['approved with a non-HTTPS URL', approvedPrivacyConfig(), 'http://app.example.invalid/privacy'],
    ['approved with an unparsable URL', approvedPrivacyConfig(), 'not a url'],
    ['approved with HTTPS URL', approvedPrivacyConfig(), httpsNotice],
  ];
  for (const [label, config, noticeUrl] of blocked) {
    for (const flag of ['1', 'true', 'TRUE', ' true ']) {
      const f = await fixture(t, { config, noticeUrl, flag });
      const response = await f.request('/api/auth/request', {
        method: 'POST', body: { email, language: 'it' },
      });
      t.assert.strictEqual(response.status, 403, `${label}/${flag}`);
      t.assert.deepStrictEqual(response.body, {
        error: messages.en.accessRequestsClosed,
        code: 'ACCESS_REQUESTS_CLOSED',
      }, `${label}/${flag}`);
      t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), [], `${label}/${flag}`);
      t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), [], `${label}/${flag}`);
      t.assert.strictEqual(f.mail.length, 0, `${label}/${flag}`);
      t.assert.strictEqual(f.preflight(), 0, `${label}/${flag}`);
    }
  }
});

test('the closed request gate runs before body, language, method and header validation', async t => {
  const f = await fixture(t, { flag: '1' });
  const cases = [
    { method: 'POST', body: { email, language: 'de' } },
    { method: 'POST', rawBody: '{broken json', headers: { 'content-type': 'application/json' } },
    { method: 'POST', rawBody: 'not json', headers: { 'content-type': 'text/plain' } },
    { method: 'POST', rawBody: JSON.stringify({ email }), headers: {
      'content-type': 'application/json', origin: 'https://hostile.example', 'sec-fetch-site': 'cross-site',
      'accept-language': 'en',
    } },
    { method: 'GET' },
    { method: 'PUT', body: { email } },
    { method: 'DELETE' },
    { method: 'OPTIONS' },
  ];
  for (const options of cases) {
    const response = await f.request('/api/auth/request', options);
    t.assert.strictEqual(response.status, 403, `${options.method}/${options.headers ?? ''}`);
    t.assert.strictEqual(response.body.code, 'ACCESS_REQUESTS_CLOSED', `${options.method}`);
  }
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM signup_requests'), []);
  t.assert.deepStrictEqual(await f.db.all('SELECT * FROM users'), []);
  t.assert.strictEqual(f.mail.length, 0);
  t.assert.strictEqual(f.preflight(), 0);
});
