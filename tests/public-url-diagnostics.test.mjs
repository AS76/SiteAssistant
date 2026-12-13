import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer, resolvePublicUrl } from '../server/http.mjs';
import { tokenHash } from '../server/auth.mjs';
import { createUser } from '../server/create-user.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';

const publicUrl = 'https://invite.example.invalid';
const legacyOrigins = ['https://siteassistant.asassi.cloud', 'https://api.siteassistant.asassi.cloud'];

test('resolvePublicUrl validates configured HTTPS origins and accepts a trailing slash', t => {
  t.assert.deepStrictEqual(resolvePublicUrl(`  ${publicUrl}  `), { url: publicUrl, state: 'configured' });
  t.assert.deepStrictEqual(resolvePublicUrl(`${publicUrl}/`), { url: `${publicUrl}/`, state: 'configured' });
  for (const value of [`${publicUrl}/invitations`, `http://invite.example.invalid`]) {
    t.assert.deepStrictEqual(resolvePublicUrl(value), { url: null, state: 'invalid' });
  }
});

test('resolvePublicUrl never falls back to a legacy host when the value is missing', t => {
  for (const value of ['', '   ', undefined, null]) {
    t.assert.deepStrictEqual(resolvePublicUrl(value), { url: null, state: 'missing' });
  }
});

test('createServer rejects an invalid PUBLIC_URL at construction time', t => {
  t.assert.throws(() => createServer({}, { publicUrl: 'http://invite.example.invalid', storage: {} }), /PUBLIC_URL/);
});

test('createServer accepts a missing PUBLIC_URL, keeps login working and emits no CORS origin', async t => {
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  await createUser(db, {
    email: 'owner@example.invalid', name: 'Synthetic owner', password: 'Synthetic-test-password!',
  });
  const request = requestListener(createServer(db, { publicUrl: '', storage: {}, privacyConfig: approvedPrivacyConfig() }));
  for (const origin of legacyOrigins) {
    const preflight = await request('/api/tasks', { method: 'OPTIONS', headers: { origin } });
    t.assert.strictEqual(preflight.status, 204);
    t.assert.strictEqual(preflight.headers['access-control-allow-origin'], undefined);
    t.assert.strictEqual(preflight.headers['access-control-allow-credentials'], undefined);
    const health = await request('/api/health', { headers: { origin } });
    t.assert.strictEqual(health.headers['access-control-allow-origin'], undefined);
  }
  // Login and sessions do not depend on the public origin.
  const login = await request('/api/auth/login', {
    method: 'POST', body: { email: 'owner@example.invalid', password: 'Synthetic-test-password!' },
  });
  t.assert.strictEqual(login.status, 200);
  const cookie = login.headers['set-cookie'].split(';')[0];
  t.assert.strictEqual((await request('/api/auth/me', { cookie })).status, 200);
});

test('no server module falls back to the legacy public hosts', t => {
  const directory = fileURLToPath(new URL('../server/', import.meta.url));
  const files = readdirSync(directory).filter(name => name.endsWith('.mjs'));
  t.assert.ok(files.includes('http.mjs') && files.includes('invitations.mjs') && files.includes('signup.mjs'));
  for (const file of files) {
    const source = readFileSync(new URL(`../server/${file}`, import.meta.url), 'utf8');
    for (const origin of legacyOrigins) t.assert.ok(!source.includes(origin), `${file} still references ${origin}`);
    t.assert.ok(!source.includes('defaultPublicUrl'), `${file} still declares a default public URL`);
  }
});

test('activation pages distinguish an unavailable token from a public URL mismatch', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const administrator = await createUser(db, {
    email: 'administrator@example.invalid', name: 'Synthetic administrator', password: 'Synthetic-test-password!',
  });
  const validToken = 'V'.repeat(43);
  const now = new Date();
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, 'sent')`, randomUUID(), 'invitee@example.invalid', tokenHash(validToken), administrator.id,
  now.toISOString(), new Date(now.getTime() + 3600000).toISOString());
  const request = requestListener(createServer(db, { publicUrl, storage: {}, privacyConfig: approvedPrivacyConfig() }));
  const headers = { host: new URL(publicUrl).host, 'x-forwarded-proto': 'https' };

  const unavailable = await request(`/attiva?token=${'U'.repeat(43)}`, { headers });
  t.assert.strictEqual(unavailable.status, 410);
  t.assert.match(unavailable.body, /Ask your administrator for a new invitation/);
  t.assert.ok(!unavailable.body.includes('different address'));

  const mismatch = await request(`/attiva?token=${'U'.repeat(43)}`, {
    headers: { ...headers, host: 'different.example.invalid' },
  });
  t.assert.strictEqual(mismatch.status, 410);
  t.assert.match(mismatch.body, /This link was built on a different address than the one configured for this installation/);
  t.assert.match(mismatch.body, /Ask for a new invitation/);
  t.assert.ok(!mismatch.body.includes('Ask your administrator for a new invitation'));

  const valid = await request(`/attiva?token=${validToken}`, { headers });
  t.assert.strictEqual(valid.status, 200);
  t.assert.match(valid.body, /<form method="post" action="\/api\/auth\/activate"/);
  t.assert.ok(!valid.body.includes('different address'));
});

test('activation POST rejects a form when no public origin is configured', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const administrator = await createUser(db, {
    email: 'administrator@example.invalid', name: 'Synthetic administrator', password: 'Synthetic-test-password!',
  });
  const token = 'V'.repeat(43);
  const now = new Date();
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, 'sent')`, randomUUID(), 'invitee@example.invalid', tokenHash(token), administrator.id,
  now.toISOString(), new Date(now.getTime() + 3600000).toISOString());
  const request = requestListener(createServer(db, { publicUrl: '', storage: {}, privacyConfig: approvedPrivacyConfig() }));
  const result = await request('/api/auth/activate', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: legacyOrigins[0] },
    rawBody: new URLSearchParams({
      token, password: 'Synthetic-chosen-password!', confirmation: 'Synthetic-chosen-password!',
    }).toString(),
  });
  t.assert.strictEqual(result.status, 403);
  t.assert.match(result.body.toString('utf8'), /Open the invitation link to activate your account/);
  t.assert.deepStrictEqual(await db.all('SELECT id FROM users WHERE lower(email) = ?', 'invitee@example.invalid'), []);
});

test('activation POST rejects a same-origin form when no public origin is configured', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const administrator = await createUser(db, {
    email: 'administrator@example.invalid', name: 'Synthetic administrator', password: 'Synthetic-test-password!',
  });
  const token = 'V'.repeat(43);
  const now = new Date();
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, 'sent')`, randomUUID(), 'invitee@example.invalid', tokenHash(token), administrator.id,
  now.toISOString(), new Date(now.getTime() + 3600000).toISOString());
  const request = requestListener(createServer(db, { publicUrl: '', storage: {}, privacyConfig: approvedPrivacyConfig() }));
  const result = await request('/api/auth/activate', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
      origin: legacyOrigins[0],
    },
    rawBody: new URLSearchParams({
      token, password: 'Synthetic-chosen-password!', confirmation: 'Synthetic-chosen-password!',
    }).toString(),
  });
  // A missing public origin fails closed even when the browser claims a same-origin request.
  t.assert.strictEqual(result.status, 403);
  t.assert.match(result.body.toString('utf8'), /Open the invitation link to activate your account/);
  t.assert.strictEqual(result.headers['set-cookie'], undefined);
  t.assert.deepStrictEqual(await db.all('SELECT id FROM users WHERE lower(email) = ?', 'invitee@example.invalid'), []);
  t.assert.deepStrictEqual(await db.all('SELECT id FROM sessions'), []);
});

test('activation POST rejects a JSON body when no public origin is configured', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const administrator = await createUser(db, {
    email: 'administrator@example.invalid', name: 'Synthetic administrator', password: 'Synthetic-test-password!',
  });
  const token = 'V'.repeat(43);
  const now = new Date();
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, 'sent')`, randomUUID(), 'invitee@example.invalid', tokenHash(token), administrator.id,
  now.toISOString(), new Date(now.getTime() + 3600000).toISOString());
  const request = requestListener(createServer(db, { publicUrl: '', storage: {}, privacyConfig: approvedPrivacyConfig() }));
  const result = await request('/api/auth/activate', {
    method: 'POST',
    body: { token, password: 'Synthetic-chosen-password!', confirmation: 'Synthetic-chosen-password!' },
  });
  // The JSON path fails closed too: a valid token must not activate without a public origin.
  t.assert.strictEqual(result.status, 503);
  t.assert.strictEqual(result.body.code, 'PUBLIC_URL_MISSING');
  t.assert.match(result.body.error, /no public URL configured/);
  t.assert.strictEqual(result.headers['set-cookie'], undefined);
  t.assert.deepStrictEqual(await db.all('SELECT id FROM users WHERE lower(email) = ?', 'invitee@example.invalid'), []);
  t.assert.deepStrictEqual(await db.all('SELECT id FROM sessions'), []);
  const invitation = await db.get('SELECT used_at FROM invitations WHERE token_hash = ?', tokenHash(token));
  t.assert.strictEqual(invitation.used_at, null);
});
