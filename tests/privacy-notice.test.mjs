import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';
import { createServer } from '../server/http.mjs';
import { loadPrivacyConfig, onboardingNotice, renderCookiePage, renderPrivacyPage, validatePrivacyNotice } from '../server/privacy.mjs';
import { requestListener } from './helpers/auth.mjs';

const fixture = {
  // The base fixture is a self-hosted installation notice: its scope is explicit
  // so no test depends on the default. Demo-specific assertions opt in with
  // `notice.scope: 'demo'` instead.
  notice: { state: 'approved', scope: 'instance', version: '1.2-test', changeClass: 'editorial', approvedBy: 'Synthetic reviewer', approvedAt: '2026-11-24', reviewRef: 'TEST-12' },
  updatedAt: '2026-11-25',
  operator: { name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test' },
  purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
  legalBases: ['Synthetic contract basis'],
  services: [{ name: 'Synthetic hosting', purpose: 'Host fictional records', role: 'Synthetic processor', location: 'Fictional EEA region', transfer: 'None declared' }],
  retention: { activeSessions: { period: '7 days', basis: 'Synthetic session lifetime' } },
  rights: 'Synthetic rights description',
  complaintAuthority: 'Fictional supervisory authority',
};

const routes = ['/privacy', '/cookie-policy'];
const requestWith = privacyConfig => requestListener(createServer({}, { privacyConfig, authBypassUser: '' }));

// A self-hosted installation notice: installation scope, generic text, no demo
// narrative. Operator, providers and review values are synthetic and carry no
// demo or synthetic-data wording that could leak into the rendered page.
function instanceFixture() {
  return {
    notice: {
      state: 'approved', scope: 'instance', version: '3.0-instance', changeClass: 'editorial', approvedBy: 'Synthetic reviewer',
      approvedAt: '2026-11-24', reviewRef: 'TEST-H3-3A',
    },
    updatedAt: '2026-11-25',
    operator: { name: 'Harbour Works Controller', address: '1 Harbour Road, Fictional City', privacyEmail: 'privacy@controller.test' },
    purposes: [{ purpose: 'Manage installation accounts', legalBasis: 'Contract or pre-contractual steps' }],
    legalBases: ['Art. 6(1)(b) GDPR'],
    services: [
      { name: 'Example Hosting Co', purpose: 'Host the installation', role: 'Processor', location: 'Declared EEA region', transfer: 'None declared' },
      { name: 'Example AI Inference', purpose: 'AI assistant when enabled', role: 'Processor', location: 'To be verified by the controller', transfer: 'To be verified before activation' },
    ],
    retention: {
      activeSessions: { period: '7 days', basis: 'Session lifetime' },
      authEvents: { period: 'Configured by the controller', basis: 'Security' },
    },
    rights: 'Write to the privacy contact to exercise your rights.',
    complaintAuthority: 'The supervisory authority of your Member State.',
  };
}

test('notice state defaults to example, fails closed on unknown values, and downgrades incomplete approval', async () => {
  for (const state of [undefined, 'Example', 'unexpected', null]) {
    const config = { ...fixture, notice: { ...fixture.notice, state } };
    const result = validatePrivacyNotice(config);
    assert.equal(result.state, 'example');
    assert.equal(result.complete, true);
    const response = await requestWith(config)('/privacy?state=approved&approved=true', {
      headers: { 'x-privacy-notice-state': 'approved' },
    });
    assert.equal(response.status, 503);
    assert.match(response.body, /Notices not configured/);
    assert.ok(!response.body.includes(fixture.operator.name));
  }
  for (const [field, value] of [['approvedBy', undefined], ['approvedAt', ' '], ['reviewRef', 12]]) {
    const config = { ...fixture, notice: { ...fixture.notice, [field]: value } };
    assert.deepEqual(validatePrivacyNotice(config), {
      state: 'pending-legal-review', complete: true, missing: [], reason: 'missing-approval',
    });
    const response = await requestWith(config)('/privacy?state=approved');
    assert.equal(response.status, 200);
    assert.equal(response.headers['x-robots-tag'], 'noindex');
    assert.match(response.body, /pending legal review/);
  }
});

test('incomplete configuration renders a neutral page without field keys or contacts', async () => {
  const config = {
    ...fixture,
    configured: true,
    operator: { ...fixture.operator, address: '...', privacyEmail: 'not-an-email' },
    updatedAt: '2026-02-30',
    purposes: [{ purpose: fixture.purposes[0].purpose, legalBasis: [] }],
    legalBases: [' '],
    services: [{ ...fixture.services[0], role: '', transfer: null }],
    retention: { 'synthetic-private-category': { period: 7, basis: '' } },
    rights: '',
    complaintAuthority: { name: fixture.complaintAuthority },
    notice: { ...fixture.notice, version: 1.2 },
  };
  const missing = [
    'operator.address', 'operator.privacyEmail', 'purposes[].legalBasis', 'legalBases', 'services[].role',
    'services[].transfer', 'retention[].period', 'retention[].basis', 'rights', 'complaintAuthority', 'notice.version', 'updatedAt',
  ];
  // The validator still records the field names for operators; they are just never rendered.
  assert.deepEqual(validatePrivacyNotice(config), { state: 'example', complete: false, missing, reason: 'incomplete-config' });
  const request = requestWith(config);
  for (const route of routes) {
    for (const language of ['it', 'en']) {
      const response = await request(`${route}?lang=${language}`);
      assert.equal(response.status, 503);
      assert.equal(response.headers['x-robots-tag'], 'noindex');
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.ok(!response.body.includes('<code>'), `${route} ${language}: no field list`);
      for (const leaked of [
        'operator.name', 'operator.address', 'operator.privacyEmail', 'legalBases', 'services[]', 'retention[]',
        'not-an-email', fixture.operator.privacyEmail, fixture.operator.name, config.updatedAt,
        fixture.notice.reviewRef, 'synthetic-private-category',
      ]) {
        assert.ok(!response.body.includes(leaked), `${route} ${language}: leaked ${leaked}`);
      }
      assert.match(response.body, language === 'it'
        ? /non sono ancora disponibili per questa installazione/
        : /not available yet for this installation/);
    }
  }
});

test('notice status endpoint reports availability without authentication', async () => {
  const incomplete = requestWith({ ...fixture, operator: { ...fixture.operator, name: '' } });
  let response = await incomplete('/api/notice-status');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { privacy: false, cookie: false, contact: null });

  for (const state of ['pending-legal-review', 'approved']) {
    response = await requestWith({ ...fixture, notice: { ...fixture.notice, state } })('/api/notice-status');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { privacy: true, cookie: true, contact: fixture.operator.privacyEmail }, state);
  }

  // A complete configuration that is not publishable stays unavailable.
  response = await requestWith({ ...fixture, notice: { ...fixture.notice, state: 'example' } })('/api/notice-status');
  assert.deepEqual(response.body, { privacy: false, cookie: false, contact: null });
});

test('public UI never hides the legal footer links, in any notice state', async () => {
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const shell = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  // Rev2: the footer is permanent; the links stay visible whether the pages are
  // published, pending review or not configured. The Conditions link points at
  // the descriptive /condizioni page, never at an external placeholder.
  assert.match(shell, /<a id="privacy-link"[^>]*href="\/privacy"/);
  assert.match(shell, /<a id="cookie-link"[^>]*href="\/cookie-policy"/);
  assert.match(shell, /<a id="conditions-link"[^>]*href="\/condizioni/);
  assert.match(shell, /<a id="contact-link"[^>]*href="\/privacy/);
  assert.doesNotMatch(source, /privacy\.hidden = noticeAvailability/);
  assert.doesNotMatch(source, /cookie\.hidden = noticeAvailability/);
  assert.doesNotMatch(source, /applyNoticeLinks/);
});

test('client assets contain no committed controller identity, contact or notice version', async () => {
  for (const file of ['../app/i18n.mjs', '../app/app.mjs', '../app/index.html']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    for (const forbidden of ['Andrea Sassi', 'privacy@asassi.cloud', 'Informativa v2026', 'Privacy notice v2026']) {
      assert.equal(text.includes(forbidden), false, `${file} must not hard-code ${forbidden}`);
    }
    // A mailto built at runtime from the validated notice contact is fine; a
    // hard-coded address is not.
    assert.doesNotMatch(text, /mailto:(?!\$\{)/, `${file} must not hard-code a mailto contact`);
  }
  // The footer points to the installation's legal page instead of the identity.
  const shell = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  assert.match(shell, /<span id="controller-name">Controller and contacts in the privacy notice<\/span>/);
  assert.doesNotMatch(shell, /id="privacy-mail"|id="notice-version"/);
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  assert.match(source, /\$\('#controller-name'\)\.textContent = t\('controllerName'\)/);
  assert.match(source, /\$\('#privacy-link'\)\.href = `\/privacy\?lang=\$\{language\}`/);
  assert.match(messages.it.controllerName, /informativa privacy/);
  assert.match(messages.en.controllerName, /privacy notice/);
  for (const language of ['it', 'en']) {
    assert.doesNotMatch(messages[language].privacyControllerNote, /@/);
    assert.doesNotMatch(messages[language].noticeStateNotConfiguredHint, /@/);
  }
});

test('settings derives the three legal page states from the public pages themselves', async () => {
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('const LEGAL_PAGES');
  const end = source.indexOf('let noticeAvailability');
  assert.ok(start >= 0 && end > start);
  const replies = [];
  const context = createContext({
    fetch: async url => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
    language: 'it',
  });
  runInContext(source.slice(start, end), context);

  replies.push({ status: 503, ok: false, headers: { get: () => '' } });
  replies.push({ status: 503, ok: false, headers: { get: () => '' } });
  await runInContext('loadNoticeProbe()', context);
  assert.equal(runInContext('noticeProbe.privacy', context), 'not-configured');
  assert.equal(runInContext('noticeProbe.cookie', context), 'not-configured');

  replies.push({ status: 200, ok: true, headers: { get: () => 'noindex' } });
  replies.push({ status: 200, ok: true, headers: { get: () => 'noindex' } });
  await runInContext('loadNoticeProbe()', context);
  assert.equal(runInContext('noticeProbe.privacy', context), 'in-review');
  assert.equal(runInContext('noticeProbe.cookie', context), 'in-review');

  replies.push({ status: 200, ok: true, headers: { get: () => null } });
  replies.push({ status: 200, ok: true, headers: { get: () => null } });
  await runInContext('loadNoticeProbe()', context);
  assert.equal(runInContext('noticeProbe.privacy', context), 'published');
  assert.equal(runInContext('noticeProbe.cookie', context), 'published');

  replies.push(new Error('offline'), new Error('offline'));
  await runInContext('loadNoticeProbe()', context);
  assert.equal(runInContext('noticeProbe.privacy', context), 'unknown');
  assert.equal(runInContext('noticeProbe.cookie', context), 'unknown');
});

test('footer legal links never hide; the controller contact follows the validated notice contact', async () => {
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('// The footer legal links');
  const end = source.indexOf('function legalLinksHtml');
  assert.ok(start >= 0 && end > start);
  const links = { '#contact-link': { hidden: true, href: '' } };
  let reply = { privacy: true, cookie: true, contact: 'privacy@controller.test' };
  const context = createContext({
    api: { baseUrl: 'https://api.example.invalid' },
    fetch: async () => ({ ok: true, json: async () => reply }),
    $: selector => links[selector],
    language: 'it',
  });
  runInContext(source.slice(start, end), context);

  await runInContext('loadNoticeStatus()', context);
  assert.equal(links['#contact-link'].href, 'mailto:privacy@controller.test');

  reply = { privacy: false, cookie: false, contact: null };
  await runInContext('loadNoticeStatus()', context);
  assert.equal(links['#contact-link'].href, '/privacy?lang=it');

  context.fetch = async () => { throw new Error('offline'); };
  await runInContext('loadNoticeStatus()', context);
  assert.equal(links['#contact-link'].href, '/privacy?lang=it');

  assert.ok(!source.includes('privacy.hidden ='));
  assert.ok(!source.includes('cookie.hidden ='));
});

test('the public access-request UI is absent; the sign-in screen states invite-only access', async () => {
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const html = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  const i18n = await readFile(new URL('../app/i18n.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['request-access', 'requestAccess', 'request-form', 'api.requestAccess']) {
    assert.ok(!source.includes(forbidden), `app.mjs must not reference ${forbidden}`);
  }
  assert.ok(!i18n.includes('requestAccess'));
  for (const [name, page] of [['index.html', html], ['app.mjs', source], ['i18n.mjs', i18n]]) {
    assert.ok(!/richiedi accesso/i.test(page), `${name} must not contain the public request CTA`);
    assert.ok(!/request access/i.test(page), `${name} must not contain the public request CTA`);
  }
  assert.match(source, /data-login-text="loginAccessNote"/);
  assert.match(messages.it.loginAccessNote, /invito/i);
  assert.match(messages.en.loginAccessNote, /invitation/i);
  // The forgot-password flow survives.
  assert.match(source, /button\('forgotPassword', 'forgot-password'/);
  assert.match(source, /<form id="forgot-form">/);
});

test('reserved privacy and controller contacts are rejected above example', () => {
  for (const domain of ['example', 'example.com', 'SUB.EXAMPLE', 'demo.invalid', 'localhost', 'sub.localhost']) {
    const operator = { name: fixture.operator.name, contact: `https://${domain}/privacy`, privacyEmail: `privacy@${domain}` };
    for (const state of ['example', 'pending-legal-review', 'approved']) {
      const result = validatePrivacyNotice({ ...fixture, operator, notice: { ...fixture.notice, state } });
      assert.equal(result.state, 'example');
      assert.equal(result.complete, state === 'example');
      assert.deepEqual(result.missing, state === 'example' ? [] : ['operator.contact', 'operator.privacyEmail']);
    }
  }
  const address = 'controller@demo.invalid';
  assert.deepEqual(validatePrivacyNotice({ ...fixture, operator: { ...fixture.operator, address } }).missing, ['operator.address']);
  const contact = 'https://controller.test/privacy';
  assert.equal(validatePrivacyNotice({ ...fixture, operator: { ...fixture.operator, address: '', contact } }).state, 'approved');
});

test('pending notices show a persistent review banner and noindex on both routes', async () => {
  const request = requestWith({ ...fixture, notice: { state: 'pending-legal-review', version: fixture.notice.version } });
  for (const route of routes) {
    const response = await request(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers['x-robots-tag'], 'noindex');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(response.body, /<p class="note notice-review" role="note">This notice is pending legal review and is not final\.<\/p>/);
    assert.ok(response.body.includes(fixture.operator.name));
  }
});

test('approved notices show version and update date without the review banner', async () => {
  const request = requestWith(fixture);
  for (const route of routes) {
    const response = await request(route);
    assert.equal(response.status, 200);
    assert.equal(response.headers['x-robots-tag'], undefined);
    assert.match(response.body, /Version: 1\.2-test/);
    assert.match(response.body, /<time datetime="2026-11-25">2026-11-25<\/time>/);
    assert.doesNotMatch(response.body, /class="note notice-review"/);
    assert.ok(!response.body.includes(fixture.notice.approvedBy));
    assert.ok(!response.body.includes(fixture.notice.reviewRef));
  }
});

test('Italian and English notices expose the same sections and configured content', async () => {
  const request = requestWith({ ...fixture, notice: { ...fixture.notice, state: 'pending-legal-review' } });
  for (const route of routes) {
    const sections = route === '/privacy' ? [
      ['Data controller', 'Titolare del trattamento'], ['What data we process and why', 'Quali dati trattiamo e perché'],
      ['Cookies and device storage', 'Cookie e memoria del dispositivo'], ['Providers and recipients', 'Fornitori e destinatari'],
      ['Retention', 'Conservazione'], ['Legal bases', 'Basi giuridiche'], ['Rights and contact', 'Diritti e contatti'], ['Changes', 'Modifiche'],
    ] : [
      ['Cookies', 'Cookie'], ['Browser local storage', 'Memoria locale del browser'], ['Consent', 'Consenso'], ['Contact', 'Contatti'],
    ];
    for (const [index, language] of ['en', 'it'].entries()) {
      const response = await request(`${route}?lang=${language}`);
      assert.equal(response.status, 200);
      assert.equal(response.headers['x-robots-tag'], 'noindex');
      assert.ok(response.body.includes(`<html lang="${language}">`));
      assert.deepEqual([...response.body.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map(match => match[1]), sections.map(pair => pair[index]));
      assert.ok(response.body.includes(fixture.operator.name));
      if (language === 'it') assert.match(response.body, /Informativa in attesa di revisione legale\. Il testo non è definitivo\./);
      if (route === '/privacy') {
        for (const value of [fixture.purposes[0].purpose, fixture.purposes[0].legalBasis, fixture.services[0].role, fixture.services[0].transfer,
          fixture.retention.activeSessions.period, fixture.retention.activeSessions.basis, fixture.rights, fixture.complaintAuthority]) {
          assert.ok(response.body.includes(value), value);
        }
      }
    }
  }
});

test('tracked notice configurations stay in the example state and are not publishable', async () => {
  const root = new URL('../', import.meta.url);
  const files = ['config/privacy.demo.json', 'config/privacy.example.json'];
  const { stdout: tracked } = await promisify(execFile)('git', ['ls-files', '-z', '--', 'config/*privacy*.json'], { cwd: root });
  assert.deepEqual(tracked.split('\0').filter(Boolean), files);
  const operators = [
    { name: 'Demo Operator (synthetic)', address: 'Demo site, fictional jurisdiction', privacyEmail: 'privacy@example.invalid', dpo: '' },
    { name: '', address: '', contact: '', privacyEmail: '', dpo: '' },
  ];
  const scopes = ['demo', 'instance'];
  for (const [index, file] of files.entries()) {
    const config = JSON.parse(await readFile(new URL(file, root), 'utf8'));
    assert.deepEqual(config.operator, operators[index]);
    assert.equal(config.notice.state, 'example');
    // The tracked demo config keeps the demo narrative; the example a self-hoster
    // copies is installation-scoped, so absence of configuration never publishes
    // demo text by default.
    assert.equal(config.notice.scope, scopes[index], file);
    for (const field of ['approvedBy', 'approvedAt', 'reviewRef']) assert.equal(config.notice[field], '');
    assert.equal((await requestWith(config)('/privacy')).status, 503);
  }
});

test('trailing slash on notice routes redirects to the canonical form and keeps the query string', async () => {
  const unavailable = requestWith({ ...fixture, operator: { ...fixture.operator, name: '' } });
  for (const route of routes) {
    for (const language of ['it', 'en']) {
      const redirect = await unavailable(`${route}/?lang=${language}`);
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers['location'], `${route}?lang=${language}`);
      // Following the redirect must behave exactly like the canonical route: 503 with the explanation, never the SPA shell.
      const final = await unavailable(redirect.headers['location']);
      assert.equal(final.status, 503);
      assert.equal(final.headers['cache-control'], 'no-store');
      assert.equal(final.headers['x-robots-tag'], 'noindex');
      const explanation = language === 'it'
        ? /Informative non configurate/
        : /Notices not configured/;
      assert.match(final.body, explanation);
      assert.ok(!final.body.includes('app.mjs'), 'not the SPA shell (script tag)');
      assert.ok(!final.body.includes('class="shell"'), 'not the SPA shell (shell div)');
    }
    const plain = await unavailable(`${route}/`);
    assert.equal(plain.status, 308);
    assert.equal(plain.headers['location'], route);
    const plainFinal = await unavailable(plain.headers['location']);
    assert.equal(plainFinal.status, 503);
  }
});

test('trailing slash on publishable notice routes redirects and renders the notice', async () => {
  const publishable = requestWith(fixture);
  for (const route of routes) {
    for (const language of ['it', 'en']) {
      const redirect = await publishable(`${route}/?lang=${language}`);
      assert.equal(redirect.status, 308);
      assert.equal(redirect.headers['location'], `${route}?lang=${language}`);
      const final = await publishable(redirect.headers['location']);
      assert.equal(final.status, 200);
      assert.ok(final.body.includes(`<html lang="${language}">`));
      assert.ok(final.body.includes(fixture.operator.name));
      assert.ok(!final.body.includes('app.mjs'), 'not the SPA shell');
      assert.ok(!final.body.includes('class="shell"'), 'not the SPA shell');
    }
  }
});

test('a bilingual notice renders each language without leaking the other', async () => {
  const pair = value => ({ it: value + ' IT', en: value + ' EN' });
  const config = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: { name: 'Titolare Prova', address: '', contact: 'privacy@controller.test', privacyEmail: 'privacy@controller.test', dpo: '' },
    purposes: [{ purpose: pair('Scopo'), legalBasis: pair('Base') }],
    legalBases: [pair('Base legale')],
    services: [{ name: 'Fornitore', purpose: pair('Servizio'), role: pair('Ruolo'), location: pair('Luogo'), transfer: pair('Trasferimento') }],
    retention: { authEvents: { period: pair('90 giorni'), basis: pair('Sicurezza') } },
    rights: pair('Diritti'),
    complaintAuthority: pair('Autorita'),
  };
  const it = renderPrivacyPage(config, 'it');
  const en = renderPrivacyPage(config, 'en');
  assert.match(it, /Scopo IT/);
  assert.doesNotMatch(it, /Scopo EN/);
  assert.match(en, /Scopo EN/);
  assert.doesNotMatch(en, /Scopo IT/);
  assert.match(it, /90 giorni IT/);
  assert.match(en, /90 giorni EN/);
});

test('an incomplete bilingual pair is not publishable', async () => {
  const config = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: { name: 'Titolare', address: '', contact: 'privacy@controller.test', privacyEmail: 'privacy@controller.test', dpo: '' },
    purposes: [{ purpose: { it: 'Solo italiano' }, legalBasis: 'Base' }],
    legalBases: ['Base'],
    services: [],
    retention: { authEvents: { period: '90 giorni', basis: 'Sicurezza' } },
    rights: 'Diritti',
    complaintAuthority: 'Autorita',
  };
  const validation = validatePrivacyNotice(config);
  assert.equal(validation.state, 'example');
  assert.ok(validation.missing.includes('purposes[].purpose'));
});

test('an inline configuration supplied by the host is loaded from the environment', async () => {
  const config = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: { name: 'Titolare', address: '', contact: 'privacy@controller.test', privacyEmail: 'privacy@controller.test', dpo: '' },
    purposes: [{ purpose: 'Scopo', legalBasis: 'Base' }],
    legalBases: ['Base'],
    services: [],
    retention: { authEvents: { period: '90 giorni', basis: 'Sicurezza' } },
    rights: 'Diritti',
    complaintAuthority: 'Autorita',
  };
  const loaded = loadPrivacyConfig({ env: { PRIVACY_CONFIG_JSON: JSON.stringify(config) } });
  assert.equal(loaded.configured, true);
  assert.equal(validatePrivacyNotice(loaded).state, 'pending-legal-review');
  const broken = loadPrivacyConfig({ env: { PRIVACY_CONFIG_JSON: '{ not json' } });
  assert.equal(broken.configured, false);
});

test('controller fields accept a language pair and the email stays a single address', async () => {
  const config = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: {
      name: { it: 'Titolare Prova', en: 'Test Controller' },
      address: { it: 'Indirizzo IT', en: 'Address EN' },
      contact: 'privacy@controller.test',
      privacyEmail: 'privacy@controller.test',
      dpo: { it: 'Nessun DPO', en: 'No DPO' },
    },
    purposes: [{ purpose: 'Scopo', legalBasis: 'Base' }],
    legalBases: ['Base'],
    services: [],
    retention: { authEvents: { period: '90 giorni', basis: 'Sicurezza' } },
    rights: 'Diritti',
    complaintAuthority: 'Autorita',
  };
  assert.equal(validatePrivacyNotice(config).state, 'pending-legal-review');
  const it = renderPrivacyPage(config, 'it');
  const en = renderPrivacyPage(config, 'en');
  assert.match(it, /Titolare Prova/);
  assert.doesNotMatch(it, /Test Controller/);
  assert.match(en, /Test Controller/);
  assert.match(en, /No DPO/);
});

test('onboarding requires an approved, versioned notice published at an HTTPS URL', () => {
  const https = { PRIVACY_NOTICE_URL: 'https://controller.test/privacy' };
  assert.deepEqual(onboardingNotice(fixture, https), {
    approved: true, url: 'https://controller.test/privacy', version: '1.2-test', state: 'approved',
  });
  // Publishable is not approval.
  assert.equal(onboardingNotice({ ...fixture, notice: { ...fixture.notice, state: 'pending-legal-review' } }, https).approved, false);
  assert.equal(onboardingNotice({ ...fixture, notice: { ...fixture.notice, state: 'example' } }, https).approved, false);
  // An incomplete notice is never approved, even when the state field claims it.
  assert.equal(onboardingNotice({ ...fixture, rights: '' }, https).approved, false);
  // Only HTTPS, without credentials, and only a parseable URL.
  const withCredentials = `https://${['user', 'secret'].join(':')}@controller.test/privacy`;
  for (const value of [undefined, '', '   ', 'http://controller.test/privacy', withCredentials, 'not a url']) {
    const result = onboardingNotice(fixture, { PRIVACY_NOTICE_URL: value });
    assert.equal(result.approved, false, String(value));
    assert.equal(result.url, '', String(value));
  }
  // The version and state are reported even when the gate is closed.
  const noUrl = onboardingNotice(fixture, {});
  assert.deepEqual(noUrl, { approved: false, url: '', version: '1.2-test', state: 'approved' });
});

test('a half-translated controller address or contact is not publishable', () => {
  const base = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: {
      name: 'Titolare Prova',
      address: { it: 'Indirizzo sintetico' },
      contact: 'privacy@controller.test',
      privacyEmail: 'privacy@controller.test',
    },
    purposes: [{ purpose: 'Scopo', legalBasis: 'Base' }],
    legalBases: ['Base'],
    services: [],
    retention: { authEvents: { period: '90 giorni', basis: 'Sicurezza' } },
    rights: 'Diritti',
    complaintAuthority: 'Autorita',
  };
  // Only the Italian address exists: the English page would silently drop it.
  const addressOnly = validatePrivacyNotice(base);
  assert.equal(addressOnly.state, 'example');
  assert.ok(addressOnly.missing.includes('operator.address'));

  // Same for a contact pair that only carries Italian.
  const contactOnly = validatePrivacyNotice({
    ...base,
    operator: { ...base.operator, address: 'Indirizzo sintetico', contact: { it: 'https://example.test/contatti' } },
  });
  assert.equal(contactOnly.state, 'example');
  assert.ok(contactOnly.missing.includes('operator.contact'));
});

test('the cookie policy localises the controller name and never prints a raw pair', () => {
  const config = {
    notice: { state: 'pending-legal-review', version: 'test', approvedBy: '', approvedAt: '', reviewRef: '' },
    updatedAt: '2026-12-09',
    operator: {
      name: { it: 'Titolare Prova', en: 'Test Controller' },
      address: { it: 'Indirizzo sintetico', en: 'Synthetic address' },
      contact: 'privacy@controller.test',
      privacyEmail: 'privacy@controller.test',
      dpo: { it: 'Nessun DPO', en: 'No DPO' },
    },
    purposes: [{ purpose: 'Scopo', legalBasis: 'Base' }],
    legalBases: ['Base'],
    services: [],
    retention: { authEvents: { period: '90 giorni', basis: 'Sicurezza' } },
    rights: 'Diritti',
    complaintAuthority: 'Autorita',
  };
  assert.equal(validatePrivacyNotice(config).state, 'pending-legal-review');
  for (const [language, name, dpo] of [['it', 'Titolare Prova', 'Nessun DPO'], ['en', 'Test Controller', 'No DPO']]) {
    for (const page of [renderPrivacyPage(config, language), renderCookiePage(config, language)]) {
      assert.match(page, new RegExp(name));
      assert.doesNotMatch(page, /\[object Object\]/);
    }
    assert.match(renderPrivacyPage(config, language), new RegExp(dpo));
  }
});

test('AI disclosure follows the per-instance switch instead of being unconditional', () => {
  const previous = process.env.ASSISTANT_INSTANCE_DISABLED;
  // The dated "entire demo instance" wording belongs to the demo narrative only.
  const demoFixture = { ...fixture, notice: { ...fixture.notice, scope: 'demo' } };
  try {
    process.env.ASSISTANT_INSTANCE_DISABLED = '1';
    const disabled = renderPrivacyPage(demoFixture, 'it');
    assert.match(disabled, /disattivato a livello dell’intera istanza demo/);
    assert.doesNotMatch(disabled, /L’assistente è disattivato per impostazione predefinita/);
    process.env.ASSISTANT_INSTANCE_DISABLED = '0';
    const enabled = renderPrivacyPage(demoFixture, 'it');
    assert.match(enabled, /L’assistente è disattivato per impostazione predefinita/);
    assert.doesNotMatch(enabled, /disattivato a livello dell’intera istanza demo/);
  } finally {
    if (previous === undefined) delete process.env.ASSISTANT_INSTANCE_DISABLED;
    else process.env.ASSISTANT_INSTANCE_DISABLED = previous;
  }
});

test('an approved instance notice renders installation text with no demo narrative', async () => {
  const config = instanceFixture();
  const request = requestWith(config);
  for (const language of ['it', 'en']) {
    const response = await request(`/privacy?lang=${language}`);
    assert.equal(response.status, 200, language);
    assert.equal(response.headers['x-robots-tag'], undefined);
    // Generic installation text: the narrative cannot call the records synthetic,
    // carry a dated state or reproduce the public-demo scope note.
    for (const forbidden of ['demo', 'sintetic', 'synthetic', '13 dicembre 2026', '13 December 2026']) {
      assert.ok(!response.body.toLowerCase().includes(forbidden), `${language}: must not contain ${forbidden}`);
    }
    assert.ok(response.body.includes(config.operator.name), `${language}: controller`);
    for (const service of config.services) assert.ok(response.body.includes(service.name), `${language}: ${service.name}`);
  }
  const it = (await request('/privacy?lang=it')).body;
  const en = (await request('/privacy?lang=en')).body;
  assert.match(it, /Questa informativa si applica a questa installazione/);
  assert.match(it, /Il titolare indicato qui sotto è responsabile dei trattamenti descritti/);
  assert.match(it, /provider di inferenza configurato dal titolare/);
  assert.match(it, /disattivato per impostazione predefinita/);
  assert.doesNotMatch(it, /La demo usa dati sintetici/);
  assert.doesNotMatch(it, /I dati di cantiere della demo sono fittizi/);
  assert.match(en, /This notice applies to this SiteAssistant installation/);
  assert.match(en, /data controller named below is responsible for the processing described here/);
  assert.match(en, /inference provider configured by the controller/);
  assert.match(en, /disabled by default/);
  assert.doesNotMatch(en, /The demo uses synthetic data/);
  assert.doesNotMatch(en, /Demo site records are fictional/);
  // Retention refers to the configured rows and to manual privileged maintenance,
  // not to a demo-specific 90-day claim.
  assert.match(it, /I periodi in tabella sono quelli configurati per questa installazione/);
  assert.doesNotMatch(it, /La cancellazione oltre i 90 giorni è implementata/);
  assert.match(en, /The periods in the table are the ones configured for this installation/);
  assert.doesNotMatch(en, /Deletion beyond 90 days is implemented/);
  // The cookie page is installation-scoped too. The storage keys are rendered
  // from the browser storage manifest; the demo-named notice key was renamed in
  // H3.8 and must no longer appear.
  for (const language of ['it', 'en']) {
    const cookie = (await request(`/cookie-policy?lang=${language}`)).body;
    assert.match(cookie, language === 'it' ? /di questa installazione/ : /in this installation/);
    assert.doesNotMatch(cookie, /demo pubblica|public demo/);
    assert.match(cookie, /sa-assistant-notice:/);
    assert.doesNotMatch(cookie, /sa-assistant-demo-notice/);
  }
});

test('an explicitly demo-scoped notice keeps the demo narrative', () => {
  const demoFixture = { ...fixture, notice: { ...fixture.notice, scope: 'demo' } };
  const it = renderPrivacyPage(demoFixture, 'it');
  const en = renderPrivacyPage(demoFixture, 'en');
  assert.match(it, /Questa informativa riguarda la demo pubblica SiteAssistant/);
  assert.match(it, /La demo usa dati sintetici/);
  assert.match(en, /This notice covers the public SiteAssistant demo/);
  assert.match(en, /The demo uses synthetic data/);
  assert.match(en, /The demo processes accounts and invitations/);
  assert.match(renderCookiePage(demoFixture, 'en'), /in the public demo and the default configuration/);
});

test('an unknown or non-string notice scope fails closed and is not publishable', async () => {
  const https = { PRIVACY_NOTICE_URL: 'https://controller.test/privacy' };
  for (const scope of ['public', 'DEMO', 'demo ', 1, true, null, ['demo'], { value: 'demo' }]) {
    const config = { ...instanceFixture(), notice: { ...instanceFixture().notice, scope } };
    const label = JSON.stringify(scope);
    // A non-string or unknown scope is not publishable, whatever else is present.
    assert.deepEqual(validatePrivacyNotice(config), {
      state: 'example', complete: true, missing: [], reason: 'unknown-scope',
    }, label);
    assert.equal(onboardingNotice(config, https).approved, false, label);
    const response = await requestWith(config)('/privacy');
    assert.equal(response.status, 503, label);
    assert.equal(response.headers['x-robots-tag'], 'noindex', label);
    assert.ok(!response.body.includes(instanceFixture().operator.name), label);
    assert.doesNotMatch(response.body, /This notice applies to this SiteAssistant installation/, label);
  }
});

test('a missing notice scope defaults to the installation narrative, never the demo one', async () => {
  const notice = { ...instanceFixture().notice };
  delete notice.scope;
  const config = { ...instanceFixture(), notice };
  assert.deepEqual(validatePrivacyNotice(config), { state: 'approved', complete: true, missing: [], reason: null });
  assert.equal(onboardingNotice(config, { PRIVACY_NOTICE_URL: 'https://controller.test/privacy' }).approved, true);
  const request = requestWith(config);
  for (const [language, expected] of [
    ['it', /Questa informativa si applica a questa installazione/],
    ['en', /This notice applies to this SiteAssistant installation/],
  ]) {
    const page = (await request(`/privacy?lang=${language}`)).body;
    assert.match(page, expected, language);
    assert.ok(!page.toLowerCase().includes('demo'), `${language}: no demo narrative without an explicit scope`);
  }
});

test('the installation privacy page separates default-off address search from the server-side AI gate', () => {
  const config = instanceFixture();
  const it = renderPrivacyPage(config, 'it');
  const en = renderPrivacyPage(config, 'en');
  // M17: AI and address search are separate capabilities; address search is
  // off by default, needs an explicit provider choice, and a key alone does
  // not enable it.
  assert.match(it, /Se abilitato, tratta anche i dati dell’assistente AI\./);
  assert.match(it, /La ricerca indirizzi è una funzione separata, disattivata per impostazione predefinita: richiede la scelta esplicita di un provider e la sola presenza della chiave non la attiva\./);
  assert.match(en, /When enabled, it also processes data of the AI assistant\./);
  assert.match(en, /Address search is a separate capability, disabled by default: it requires an explicitly chosen provider and the presence of a key alone does not enable it\./);
  // M18: the non-demo purpose row preserves per-site enablement alongside the
  // implemented technical gate: valid disclosure, matching approved notice,
  // explicit matching authorization before activation/provider use; not a
  // legal certification and not a way to activate a disabled site.
  assert.match(it, /solo quando l’assistente è attivo per quel cantiere e il controllo tecnico lato server verifica/);
  assert.match(en, /only when the assistant is enabled for that site and the technical server-side check verifies/);
  assert.match(it, /dichiarazione di trattamento valida/);
  assert.match(it, /informativa approvata corrispondente alla dichiarazione/);
  assert.match(it, /autorizzazione esplicita e corrispondente del proprietario del cantiere/);
  assert.match(it, /prima dell’attivazione e dell’uso del provider/);
  assert.match(it, /non una certificazione di adeguatezza giuridica/);
  assert.match(en, /valid processing disclosure/);
  assert.match(en, /matching approved notice/);
  assert.match(en, /explicit matching authorization from the site owner/);
  assert.match(en, /before activation and provider use/);
  assert.match(en, /not a certification of legal adequacy/);
  // The old single-condition wording (controller updated the notice) is gone.
  assert.doesNotMatch(it, /solo quando l’assistente è attivo per quel cantiere e il titolare ha aggiornato questa informativa/);
  assert.doesNotMatch(en, /only when the assistant is enabled for that site and the controller has updated this notice/);
  // The demo-scoped purpose row keeps its separate wording.
  const demo = { ...config, notice: { ...config.notice, scope: 'demo' } };
  assert.match(renderPrivacyPage(demo, 'it'), /quando l’assistente è attivo su un’istanza che lo consente/);
  assert.match(renderPrivacyPage(demo, 'en'), /when the assistant is enabled on an instance that allows it/);
  assert.doesNotMatch(renderPrivacyPage(demo, 'it'), /controllo tecnico lato server/);
  assert.doesNotMatch(renderPrivacyPage(demo, 'en'), /technical server-side check/);
});

test('the cookie policy leaves the banner assessment to the controller or operator in all four branches', () => {
  const demoConfig = { ...fixture, notice: { ...fixture.notice, scope: 'demo' } };
  const cases = [
    ['demo', 'it', demoConfig, 'spetta al titolare o all’operatore dell’installazione, che deve verificarla per la propria configurazione'],
    ['demo', 'en', demoConfig, 'is for the controller or operator of the installation, who must verify it for their own configuration'],
    ['instance', 'it', fixture, 'Il titolare e l’operatore di questa installazione devono valutare, per la propria configurazione'],
    ['instance', 'en', fixture, 'The controller and operator of this installation must assess, for their own configuration'],
  ];
  for (const [scope, language, config, assessment] of cases) {
    const page = renderCookiePage(config, language);
    const label = `${scope} ${language}`;
    const reviewed = language === 'it'
      ? 'Il codice esaminato non usa attualmente cookie di analytics, advertising, profilazione o tracciamento di terze parti.'
      : 'The reviewed code does not currently use analytics, advertising, profiling or third-party tracking cookies.';
    const noAnalytics = language === 'it'
      ? 'Non risultano cookie di analytics, advertising, profilazione o tracciamento di terze parti.'
      : 'No analytics, advertising, profiling or third-party tracking cookies are currently used.';
    const nonCompliance = language === 'it'
      ? 'Questa pagina descrive la configurazione tecnica; non è una dichiarazione di conformità GDPR o UK GDPR.'
      : 'This page describes the technical configuration; it is not a declaration of GDPR or UK GDPR compliance.';
    assert.ok(page.includes(reviewed), `${label}: reviewed-code observation`);
    assert.ok(page.includes(assessment), `${label}: neutral controller/operator assessment`);
    assert.ok(page.includes(noAnalytics), `${label}: no-analytics observation retained`);
    assert.doesNotMatch(page, /non richiedono un banner di consenso|do not require a consent banner/i,
      `${label}: old banner conclusion removed`);
    assert.ok(page.includes(nonCompliance), `${label}: non-compliance statement retained`);
  }
});
