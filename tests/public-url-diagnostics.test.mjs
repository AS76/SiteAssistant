import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer, resolvePublicUrl } from '../server/http.mjs';
import { tokenHash } from '../server/auth.mjs';
import { createUser } from '../server/create-user.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';

const publicUrl = 'https://invite.example.invalid';
const defaultPublicUrl = 'https://api.siteassistant.asassi.cloud';

test('resolvePublicUrl validates configured HTTPS origins and accepts a trailing slash', t => {
  t.assert.deepStrictEqual(resolvePublicUrl(`  ${publicUrl}  `), { url: publicUrl, state: 'configured' });
  t.assert.deepStrictEqual(resolvePublicUrl(`${publicUrl}/`), { url: `${publicUrl}/`, state: 'configured' });
  for (const value of [`${publicUrl}/invitations`, `http://invite.example.invalid`]) {
    t.assert.deepStrictEqual(resolvePublicUrl(value), { url: null, state: 'invalid' });
  }
});

test('resolvePublicUrl uses the legacy default only when the value is missing', t => {
  for (const value of ['', '   ', undefined]) {
    t.assert.deepStrictEqual(resolvePublicUrl(value), { url: defaultPublicUrl, state: 'missing' });
  }
});

test('createServer rejects an invalid PUBLIC_URL at construction time', t => {
  t.assert.throws(() => createServer({}, { publicUrl: 'http://invite.example.invalid', storage: {} }), /PUBLIC_URL/);
});

test('activation pages distinguish an unavailable token from a public URL mismatch', async t => {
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
  const request = requestListener(createServer(db, { publicUrl, storage: {} }));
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
