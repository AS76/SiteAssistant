import test from 'node:test';
import assert from 'node:assert/strict';
import { privacyNoticeUrl } from '../server/privacy-notice.mjs';
import { invitationEmail } from '../server/auth-mail.mjs';
import { activationPage } from '../server/invitations.mjs';

const IT_DEFAULT = 'https://as76.github.io/SiteAssistant/amministrazione/privacy-responsabilita/';
const EN_DEFAULT = 'https://as76.github.io/SiteAssistant/en/amministrazione/privacy-responsabilita/';

// Tests that read the default location must not inherit a value from the host.
function withoutNoticeEnv(fn) {
  const previous = process.env.PRIVACY_NOTICE_URL;
  delete process.env.PRIVACY_NOTICE_URL;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
}

test('the default public notice is on the documentation site, per locale', () => {
  assert.equal(privacyNoticeUrl('it', {}), IT_DEFAULT);
  assert.equal(privacyNoticeUrl('en', {}), EN_DEFAULT);
  assert.equal(withoutNoticeEnv(() => privacyNoticeUrl('it')), IT_DEFAULT);
});

test('PRIVACY_NOTICE_URL overrides the default for both locales', () => {
  const env = { PRIVACY_NOTICE_URL: ' https://example.invalid/notice ' };
  assert.equal(privacyNoticeUrl('it', env), 'https://example.invalid/notice');
  assert.equal(privacyNoticeUrl('en', env), 'https://example.invalid/notice');
});

test('a blank override means unset and keeps the documented default', () => {
  assert.equal(privacyNoticeUrl('en', { PRIVACY_NOTICE_URL: '' }), EN_DEFAULT);
  assert.equal(privacyNoticeUrl('en', { PRIVACY_NOTICE_URL: '   ' }), EN_DEFAULT);
});

test('an unusable notice location is reported as absent, never returned raw', () => {
  for (const value of ['not a url', 'javascript:alert(1)', 'mailto:privacy@example.invalid', 'ftp://example.invalid/notice']) {
    assert.equal(privacyNoticeUrl('en', { PRIVACY_NOTICE_URL: value }), '', value);
  }
});

test('the invitation email links the notice before activation', () => {
  const privacyUrl = 'https://example.invalid/privacy';
  const it = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'it', privacyUrl });
  assert.match(it.html, new RegExp(`<a href="${privacyUrl}">Informativa privacy: come trattiamo i dati</a>`));
  assert.match(it.text, /Informativa privacy: come trattiamo i dati: https:\/\/example\.invalid\/privacy/);
  const en = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'en', privacyUrl });
  assert.match(en.html, new RegExp(`<a href="${privacyUrl}">Privacy notice: how we handle your data</a>`));
});

test('without a usable notice the email says where to ask instead of inventing a link', () => {
  const it = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x', locale: 'it' });
  assert.doesNotMatch(it.html, /href="https?:\/\/[^"]*privacy/);
  assert.match(it.html, /chiedila all’amministratore/);
  const en = invitationEmail({ activationUrl: 'https://example.invalid/attiva?token=x' });
  assert.doesNotMatch(en.html, /href="https?:\/\/[^"]*privacy/);
  assert.match(en.html, /ask the administrator/);
});

test('the activation page shows the notice link before the password form', () => {
  const html = withoutNoticeEnv(() => activationPage({ locale: 'it', showForm: true }));
  const link = html.indexOf(`href="${IT_DEFAULT}"`);
  const form = html.indexOf('<form method="post"');
  assert.ok(link > 0, 'the notice link is present');
  assert.ok(form > link, 'the link precedes the form');
  assert.match(html, /Informativa privacy: come trattiamo i dati/);
});

test('the activation page follows PRIVACY_NOTICE_URL and drops an unusable value', () => {
  const previous = process.env.PRIVACY_NOTICE_URL;
  try {
    process.env.PRIVACY_NOTICE_URL = 'https://example.invalid/notice';
    assert.match(activationPage({ locale: 'en', showForm: true }), /href="https:\/\/example\.invalid\/notice"/);
    process.env.PRIVACY_NOTICE_URL = 'javascript:alert(1)';
    assert.doesNotMatch(activationPage({ locale: 'en', showForm: true }), /javascript:/);
  } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
});

test('a configured notice with quoting characters cannot break out of the attribute', () => {
  const previous = process.env.PRIVACY_NOTICE_URL;
  try {
    process.env.PRIVACY_NOTICE_URL = 'https://example.invalid/a"onmouseover="alert(1)';
    const html = activationPage({ locale: 'en', showForm: true });
    // The quote is percent-encoded, so the payload stays inside the attribute.
    assert.doesNotMatch(html, /a"onmouseover=/);
    assert.match(html, /%22/);
  } finally {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  }
});
