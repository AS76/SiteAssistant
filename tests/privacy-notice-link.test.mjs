import test from 'node:test';
import assert from 'node:assert/strict';
import { privacyNoticeUrl } from '../server/privacy-notice.mjs';
import { invitationEmail } from '../server/auth-mail.mjs';
import { activationPage } from '../server/invitations.mjs';

// Runs fn with PRIVACY_NOTICE_URL removed, restoring the host value afterwards.
function withoutNoticeEnv(fn) {
  const previous = process.env.PRIVACY_NOTICE_URL;
  delete process.env.PRIVACY_NOTICE_URL;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
}

function withNoticeEnv(value, fn) {
  const previous = process.env.PRIVACY_NOTICE_URL;
  process.env.PRIVACY_NOTICE_URL = value;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
}

test('without a configured and published notice there is no link at all', () => {
  assert.equal(privacyNoticeUrl({}), '');
  assert.equal(privacyNoticeUrl({ PRIVACY_NOTICE_URL: '' }), '');
  assert.equal(privacyNoticeUrl({ PRIVACY_NOTICE_URL: '   ' }), '');
  assert.equal(withoutNoticeEnv(() => privacyNoticeUrl()), '');
});

test('a configured notice is normalised, per installation', () => {
  assert.equal(privacyNoticeUrl({ PRIVACY_NOTICE_URL: ' https://example.invalid/notice ' }), 'https://example.invalid/notice');
});

test('an unusable notice location is reported as absent, never returned raw', () => {
  for (const value of ['not a url', 'javascript:alert(1)', 'mailto:privacy@example.invalid', 'ftp://example.invalid/notice']) {
    assert.equal(privacyNoticeUrl({ PRIVACY_NOTICE_URL: value }), '', value);
  }
});

test('the invitation email links the notice only when one is configured', () => {
  const privacyUrl = 'https://example.invalid/privacy';
  const it = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'it', privacyUrl });
  assert.match(it.html, new RegExp(`<a href="${privacyUrl}">Informativa privacy: come trattiamo i dati</a>`));
  assert.match(it.text, /Informativa privacy: come trattiamo i dati: https:\/\/example\.invalid\/privacy/);
  const en = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'en', privacyUrl });
  assert.match(en.html, new RegExp(`<a href="${privacyUrl}">Privacy notice: how we handle your data</a>`));
});

test('without a notice the email never pretends there is one', () => {
  const it = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'it' });
  assert.doesNotMatch(it.html, /href="https?:[^"]*privacy/);
  assert.match(it.html, /chiedila all’amministratore/);
  const en = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x' });
  assert.doesNotMatch(en.html, /href="https?:[^"]*privacy/);
  assert.match(en.html, /ask the administrator/);
});

test('the activation page shows no notice link while the notice is unconfigured', () => {
  const html = withoutNoticeEnv(() => activationPage({ locale: 'it', showForm: true }));
  assert.doesNotMatch(html, /privacy-responsabilita|Informativa privacy/);
  assert.match(html, /<form method="post"/);
});

test('a configured notice is shown before the password form', () => {
  const html = withNoticeEnv('https://example.invalid/notice', () => activationPage({ locale: 'it', showForm: true }));
  const link = html.indexOf('href="https://example.invalid/notice"');
  const form = html.indexOf('<form method="post"');
  assert.ok(link > 0, 'the notice link is present');
  assert.ok(form > link, 'the link precedes the form');
  assert.match(html, /Informativa privacy: come trattiamo i dati/);
});

test('an unusable configured value drops the link instead of rendering it', () => {
  const html = withNoticeEnv('javascript:alert(1)', () => activationPage({ locale: 'en', showForm: true }));
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /href="[^"]*alert/);
});

test('a configured notice with quoting characters cannot break out of the attribute', () => {
  const html = withNoticeEnv('https://example.invalid/a"onmouseover="alert(1)', () => activationPage({ locale: 'en', showForm: true }));
  // The quote is percent-encoded, so the payload stays inside the attribute.
  assert.doesNotMatch(html, /a"onmouseover=/);
  assert.match(html, /%22/);
});

test('the acknowledgement checkbox appears only with a published notice, unchecked', () => {
  const without = withoutNoticeEnv(() => activationPage({ locale: 'it', showForm: true }));
  assert.doesNotMatch(without, /notice_acknowledged/);
  const withNotice = withNoticeEnv('https://example.invalid/notice', () => activationPage({ locale: 'it', showForm: true }));
  assert.match(withNotice, /<input type="checkbox" name="notice_acknowledged" value="1">/);
  assert.doesNotMatch(withNotice, /checked/, 'never preselected');
  assert.match(withNotice, /Dichiaro di aver preso visione dell’informativa privacy\./);
  const english = withNoticeEnv('https://example.invalid/notice', () => activationPage({ locale: 'en', showForm: true }));
  assert.match(english, /I confirm I have read the privacy notice\./);
});
