import test from 'node:test';
import { createHttpMailer, MailDeliveryError, MailNotConfiguredError } from '../server/auth-mail.mjs';

const env = { MAIL_API_URL: 'https://relay.example.invalid/send', MAIL_API_TOKEN: 'synthetic-relay-token' };
const message = {
  to: 'recipient@example.invalid',
  subject: 'Synthetic relay message',
  text: 'Plain text',
  html: '<p>HTML text</p>',
};

function sanitized(t, ErrorType, ...values) {
  return error => {
    t.assert.ok(error instanceof ErrorType);
    for (const value of [env.MAIL_API_URL, env.MAIL_API_TOKEN, ...values]) {
      t.assert.ok(!error.message.includes(value), 'The error message must omit relay configuration');
    }
    return true;
  };
}

test('mail relay posts the authenticated message over HTTPS and reads the full success body', async t => {
  let call;
  let completed = false;
  const response = new Response(new ReadableStream({
    start(stream) { stream.enqueue(new Uint8Array([1])); },
    pull(stream) { completed = true; stream.close(); },
  }), { status: 202 });
  const send = createHttpMailer({
    env,
    fetchImpl: async (url, options) => { call = { url, options }; return response; },
  });

  await send({ ...message, extra: 'not forwarded' });

  t.assert.strictEqual(call.url, env.MAIL_API_URL);
  t.assert.strictEqual(call.options.method, 'POST');
  t.assert.strictEqual(call.options.redirect, 'error');
  t.assert.strictEqual(call.options.headers.authorization, `Bearer ${env.MAIL_API_TOKEN}`);
  t.assert.strictEqual(call.options.headers['content-type'], 'application/json');
  t.assert.deepStrictEqual(JSON.parse(call.options.body), message);
  t.assert.ok(response.bodyUsed);
  t.assert.ok(completed);
});

for (const [scenario, config] of [
  ['an HTTP URL', { ...env, MAIL_API_URL: 'http://relay.example.invalid/send' }],
  ['a malformed URL', { ...env, MAIL_API_URL: 'invalid-relay-url' }],
  ['a missing URL', { MAIL_API_TOKEN: env.MAIL_API_TOKEN }],
  ['a missing token', { MAIL_API_URL: env.MAIL_API_URL }],
]) {
  test(`mail relay rejects ${scenario} before calling fetch`, async t => {
    const fetchImpl = t.mock.fn();
    const send = createHttpMailer({ env: config, fetchImpl });
    const checkError = sanitized(t, MailNotConfiguredError, ...(config.MAIL_API_URL ? [config.MAIL_API_URL] : []));

    t.assert.throws(send.assertConfigured, checkError);
    await t.assert.rejects(() => send(message), checkError);
    t.assert.strictEqual(fetchImpl.mock.callCount(), 0);
  });
}

test('mail relay rejects a 302 and makes no request to the redirect target', async t => {
  const location = 'http://redirect.example.invalid/send';
  const response = new Response('Redirecting', { status: 302, headers: { location } });
  const fetchImpl = t.mock.fn(async () => response);
  const send = createHttpMailer({ env, fetchImpl });

  await t.assert.rejects(() => send(message), sanitized(t, MailDeliveryError, location));

  t.assert.strictEqual(fetchImpl.mock.callCount(), 1);
  const [url, options] = fetchImpl.mock.calls[0].arguments;
  t.assert.strictEqual(url, env.MAIL_API_URL);
  t.assert.strictEqual(options.redirect, 'error');
  t.assert.ok(response.bodyUsed);
});

for (const status of [401, 500]) {
  test(`mail relay reads the error body and rejects HTTP ${status}`, async t => {
    const response = new Response(`${env.MAIL_API_URL} ${env.MAIL_API_TOKEN}`, { status });
    const send = createHttpMailer({ env, fetchImpl: async () => response });

    await t.assert.rejects(() => send(message), sanitized(t, MailDeliveryError));
    t.assert.ok(response.bodyUsed);
  });
}

test('mail relay sanitizes errors thrown by fetch', async t => {
  const send = createHttpMailer({
    env,
    fetchImpl: async () => { throw new Error(`${env.MAIL_API_URL} ${env.MAIL_API_TOKEN}`); },
  });

  await t.assert.rejects(() => send(message), sanitized(t, MailDeliveryError));
});

test('mail relay aborts a response stalled after the headers without losing documented acceptance', { timeout: 2000 }, async t => {
  let signal;
  let cancelled = false;
  const response = new Response(new ReadableStream({
    cancel() { cancelled = true; },
  }), { status: 202, headers: { 'content-type': 'application/json' } });
  const send = createHttpMailer({
    env,
    timeoutMs: 20,
    fetchImpl: async (url, options) => { signal = options.signal; return response; },
  });

  // The 202 already documents acceptance. A body read failure only means the
  // Message-ID is unknown; it must not be reported as a failed delivery.
  const receipt = await send(message);
  t.assert.deepStrictEqual(receipt, { messageId: null, transport: 'relay' });
  t.assert.ok(signal.aborted);
  t.assert.ok(cancelled);
});

test('mail relay keeps a validated Message-ID receipt from the accepted response', async t => {
  const messageId = '<synthetic-1790000000000@relay.example.invalid>';
  const send = createHttpMailer({
    env,
    fetchImpl: async () => new Response(JSON.stringify({ status: 'accepted', message_id: messageId }),
      { status: 202, headers: { 'content-type': 'application/json' } }),
  });
  t.assert.deepStrictEqual(await send(message), { messageId, transport: 'relay' });
});

test('mail relay accepts a documented 202 without inventing a Message-ID', async t => {
  for (const [label, response] of [
    ['no body', new Response(null, { status: 202 })],
    ['a non-JSON body', new Response('<html>accepted</html>', { status: 202, headers: { 'content-type': 'text/html' } })],
    ['an invalid JSON body', new Response('{not json', { status: 202, headers: { 'content-type': 'application/json' } })],
    ['a malformed identifier', new Response(JSON.stringify({ status: 'accepted', message_id: 'synthetic-not-a-message-id' }),
      { status: 202, headers: { 'content-type': 'application/json' } })],
    ['an oversized body', new Response(JSON.stringify({ status: 'accepted', message_id: '<a@b.example.invalid>', pad: 'x'.repeat(9000) }),
      { status: 202, headers: { 'content-type': 'application/json' } })],
  ]) {
    await t.test(label, async () => {
      const send = createHttpMailer({ env, fetchImpl: async () => response.clone() });
      t.assert.deepStrictEqual(await send(message), { messageId: null, transport: 'relay' });
    });
  }
});

test('mail relay does not claim acceptance when the response body contradicts the protocol', async t => {
  const send = createHttpMailer({
    env,
    fetchImpl: async () => new Response(JSON.stringify({ status: 'queued' }),
      { status: 202, headers: { 'content-type': 'application/json' } }),
  });
  await t.assert.rejects(() => send(message), error => error.code === 'MAIL_OUTCOME_UNKNOWN');
});

test('mail relay classifies a lost response as unknown unless transmission never started', async t => {
  const failure = code => Object.assign(new TypeError('fetch failed'), { cause: { code } });
  for (const code of ['ENOTFOUND', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED']) {
    const send = createHttpMailer({ env, fetchImpl: async () => { throw failure(code); } });
    await t.assert.rejects(() => send(message), error => error.code === 'MAIL_UNAVAILABLE', code);
  }
  // The relay may already have accepted the message before the connection died.
  for (const code of ['ECONNRESET', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT']) {
    const send = createHttpMailer({ env, fetchImpl: async () => { throw failure(code); } });
    await t.assert.rejects(() => send(message), error => error.code === 'MAIL_OUTCOME_UNKNOWN', code);
  }
  const aborted = createHttpMailer({
    env,
    timeoutMs: 10,
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }),
  });
  await t.assert.rejects(() => aborted(message), error => error.code === 'MAIL_OUTCOME_UNKNOWN');
});

test('mail relay classifies transient, definitive and ambiguous outcomes', async t => {
  const forStatus = async status => {
    const send = createHttpMailer({ env, fetchImpl: async () => new Response('{"error":"synthetic"}', { status }) });
    try { return await send(message); } catch (error) { return error; }
  };
  for (const status of [408, 429, 503]) {
    const error = await forStatus(status);
    t.assert.strictEqual(error.code, 'MAIL_UNAVAILABLE', `HTTP ${status}`);
  }
  for (const status of [400, 401, 403, 404, 413, 422]) {
    const error = await forStatus(status);
    t.assert.strictEqual(error.code, 'MAIL_REJECTED', `HTTP ${status}`);
  }
  for (const status of [500, 502, 504]) {
    const error = await forStatus(status);
    t.assert.strictEqual(error.code, 'MAIL_OUTCOME_UNKNOWN', `HTTP ${status}`);
  }
});
