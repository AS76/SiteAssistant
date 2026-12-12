import test from 'node:test';
import { createServer } from '../server/http.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';

const email = 'applicant@example.invalid';
const ownerEmail = 'owner@example.invalid';

function privacyConfig(state) {
  return {
    notice: {
      state, version: '1.0-test', approvedBy: 'Synthetic reviewer',
      approvedAt: '2026-11-24', reviewRef: 'TEST-SIGNUP-GATE',
    },
    updatedAt: '2026-11-25',
    operator: { name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test' },
    purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
    legalBases: ['Synthetic contract basis'],
    services: [],
    retention: { signupRequests: { period: '30 days', basis: 'Synthetic review window' } },
    rights: 'Synthetic rights description',
    complaintAuthority: 'Fictional supervisory authority',
  };
}

async function fixture(t, state) {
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
  const request = requestListener(createServer(database.db, {
    mailer, ownerEmail, publicUrl: 'https://app.example.invalid', privacyConfig: privacyConfig(state),
  }));
  return { db: database.db, mail, mailer, request };
}

test('non-publishable notice rejects localized signup requests before rows and every mailer call', async t => {
  const f = await fixture(t, 'example');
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

test('pending-review and approved notices preserve signup creation and one mail delivery', async t => {
  for (const state of ['pending-legal-review', 'approved']) {
    const f = await fixture(t, state);
    const response = await f.request('/api/auth/request', {
      method: 'POST', body: { email: ' APPLICANT@EXAMPLE.INVALID ', language: 'it' },
    });
    t.assert.strictEqual(response.status, 202, state);
    t.assert.deepStrictEqual(response.body, { status: 'accepted' }, state);
    const rows = await f.db.all('SELECT email, status, language FROM signup_requests');
    t.assert.strictEqual(rows.length, 1, state);
    t.assert.strictEqual(rows[0].email, email, state);
    t.assert.strictEqual(rows[0].status, 'pending', state);
    t.assert.strictEqual(rows[0].language, 'it', state);
    t.assert.strictEqual(f.mail.length, 1, state);
    t.assert.strictEqual(f.mail[0].to, ownerEmail, state);
  }
});
