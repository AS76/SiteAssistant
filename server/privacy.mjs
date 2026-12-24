import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { privacyNoticeUrl } from './privacy-notice.mjs';
import { STORAGE_MANIFEST } from '../app/storage-manifest.mjs';

const supported = new Set(['it', 'en']);
export const instanceAssistantDisabled = (env = process.env) => {
  const value = String(env.ASSISTANT_INSTANCE_DISABLED ?? '').trim().toLowerCase();
  return value === '1' || value === 'true';
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

export const DEFAULT_PRIVACY_CONFIG = new URL('../config/privacy.json', import.meta.url);
export const EXAMPLE_PRIVACY_CONFIG = new URL('../config/privacy.example.json', import.meta.url);

function readConfig(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch { return null; }
}

function nonEmpty(value) { return typeof value === 'string' && value.trim().length > 0; }

// A notice field may be a plain string or a pair for the two published languages.
// Both members must be present: an English page with Italian prose is a defect, not a fallback.
const localized = value => (value && typeof value === 'object' && !Array.isArray(value)
  ? { it: value.it, en: value.en }
  : null);
function localizedNonEmpty(value) {
  const pair = localized(value);
  return pair ? nonEmpty(pair.it) && nonEmpty(pair.en) : nonEmpty(value);
}
function localize(value, language) {
  const pair = localized(value);
  if (!pair) return value;
  return language === 'it' ? pair.it : pair.en;
}

// A localised pair must satisfy the same rule in both languages. Validating only the
// Italian member would let an untranslated address or contact reach the English page.
function localizedValid(value, validate) {
  const pair = localized(value);
  return pair ? validate(pair.it) && validate(pair.en) : validate(value);
}

function reservedDomain(domain) {
  return /(?:^|\.)(?:example|invalid|localhost|example\.(?:com|net|org))\.?$/i.test(domain);
}

function validEmail(value, requirePublicDomain) {
  if (!nonEmpty(value)) return false;
  const [local, domain, extra] = value.trim().split('@');
  return extra === undefined && local.length <= 64 && /^[\w.!#$%&'*+/=?^`{|}~-]+$/.test(local) &&
    !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    domain?.length <= 253 && domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) &&
    (!requirePublicDomain || (domain.includes('.') && !reservedDomain(domain)));
}

function validControllerContact(value, requirePublicDomain) {
  if (validEmail(value, requirePublicDomain)) return true;
  if (!nonEmpty(value)) return false;
  const url = URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password &&
    (!requirePublicDomain || (url.hostname.includes('.') && !reservedDomain(url.hostname)));
}

function validControllerAddress(value, requirePublicDomain) {
  if (!nonEmpty(value)) return false;
  if (value.includes('@') || value.includes('://')) return validControllerContact(value, requirePublicDomain);
  return /[\p{L}\p{N}]/u.test(value);
}

function validUpdateDate(value) {
  if (!nonEmpty(value) || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day && Number.isFinite(Date.parse(value));
}

export function validatePrivacyNotice(config) {
  const requested = config?.notice?.state;
  const publishRequested = requested === 'pending-legal-review' || requested === 'approved';
  const missing = [];
  const check = (field, valid) => { if (!valid) missing.push(field); };
  const { operator, purposes, legalBases, services, retention, rights, complaintAuthority, notice, updatedAt } = config ?? {};
  // An email address or HTTPS contact form can replace the postal address.
  const hasAddress = operator?.address != null && operator.address !== '';
  const hasContact = operator?.contact != null && operator.contact !== '';
  check('operator.name', localizedNonEmpty(operator?.name));
  // Address and contact may be localized pairs; an email address itself cannot be.
  check('operator.address', hasAddress ? localizedValid(operator.address, value => validControllerAddress(value, publishRequested)) : hasContact);
  if (hasContact) check('operator.contact', localizedValid(operator.contact, value => validControllerContact(value, publishRequested)));
  check('operator.privacyEmail', validEmail(operator?.privacyEmail, publishRequested));
  if (operator?.dpo != null && operator.dpo !== '') check('operator.dpo', localizedNonEmpty(operator.dpo));

  check('purposes', Array.isArray(purposes) && purposes.length > 0);
  if (Array.isArray(purposes)) {
    check('purposes[].purpose', purposes.every(entry => localizedNonEmpty(entry?.purpose)));
    check('purposes[].legalBasis', purposes.every(entry => localizedNonEmpty(entry?.legalBasis)));
  }
  check('legalBases', Array.isArray(legalBases) && legalBases.length > 0 && legalBases.every(localizedNonEmpty));
  check('services', Array.isArray(services));
  if (Array.isArray(services)) {
    for (const field of ['name', 'purpose', 'role', 'location', 'transfer']) {
      check(`services[].${field}`, services.every(service => localizedNonEmpty(service?.[field])));
    }
  }

  const categories = retention && typeof retention === 'object' && !Array.isArray(retention) ? Object.entries(retention) : [];
  check('retention', categories.length > 0 && categories.every(([category]) => nonEmpty(category)));
  check('retention[].period', categories.every(([, entry]) => localizedNonEmpty(entry?.period)));
  check('retention[].basis', categories.every(([, entry]) => localizedNonEmpty(entry?.basis)));
  check('rights', localizedNonEmpty(rights));
  check('complaintAuthority', localizedNonEmpty(complaintAuthority));
  check('notice.version', nonEmpty(notice?.version));
  check('updatedAt', validUpdateDate(updatedAt));
  // The scope selects which narrative is rendered. Absence means `instance`, so a
  // self-hoster who copies the example never publishes the demo text by accident.
  // Any other value, including a non-string, fails closed just below.
  const scope = notice?.scope;
  const scopeInvalid = scope !== undefined && scope !== 'demo' && scope !== 'instance';

  if (missing.length) return { state: 'example', complete: false, missing, reason: config == null ? 'missing-config' : 'incomplete-config' };
  if (scopeInvalid) return { state: 'example', complete: true, missing, reason: 'unknown-scope' };
  if (!publishRequested) {
    const reason = requested === undefined || requested === 'example' ? null : 'unknown-state';
    return { state: 'example', complete: true, missing, reason };
  }
  if (requested === 'approved' && ![notice.approvedBy, notice.approvedAt, notice.reviewRef].every(nonEmpty)) {
    return { state: 'pending-legal-review', complete: true, missing, reason: 'missing-approval' };
  }
  return { state: requested, complete: true, missing, reason: null };
}

// Which narrative a validated configuration renders. `demo` is the public
// demonstration text; `instance` is the generic installation text a self-hoster
// publishes. Absence means `instance`, and an unknown value never gets here: the
// validator fails it closed before rendering.
export function noticeScope(config) {
  return config?.notice?.scope === 'demo' ? 'demo' : 'instance';
}

// Onboarding gate: access requests, invitation creation, retry and reissue, and
// account activation collect identity data and send mail. They are allowed only
// when the configured notice is complete, explicitly approved, versioned and
// published at an HTTPS address. `pending-legal-review` is publishable for the
// notice page but is not approval, so it never opens onboarding. This is a
// technical precondition, not a legal approval: the controller still owns the
// text and the approval.
export function onboardingNotice(config, env = process.env) {
  const { state, complete } = validatePrivacyNotice(config);
  const version = typeof config?.notice?.version === 'string' ? config.notice.version.trim() : '';
  const candidate = privacyNoticeUrl(env);
  let url = '';
  if (candidate) {
    try {
      const parsed = new URL(candidate);
      // A published notice link must be plain HTTPS: no embedded credentials.
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) url = parsed.href;
    } catch { url = ''; }
  }
  return {
    approved: complete === true && state === 'approved' && version.length > 0 && url !== '',
    url,
    version,
    state,
  };
}

export function loadPrivacyConfig({ env = process.env } = {}) {
  // The real controller configuration must stay outside the public repository. A hosted
  // instance therefore supplies it inline through PRIVACY_CONFIG_JSON; a file path remains
  // supported for local runs.
  const inline = env.PRIVACY_CONFIG_JSON;
  let config;
  if (typeof inline === 'string' && inline.trim().length > 0) {
    try { config = JSON.parse(inline); } catch { config = null; }
  } else {
    const path = env.PRIVACY_CONFIG_FILE
      ? resolve(env.PRIVACY_CONFIG_FILE)
      : DEFAULT_PRIVACY_CONFIG;
    config = readConfig(path);
  }
  const { state, reason } = validatePrivacyNotice(config);
  return { ...config, configured: state !== 'example', reason };
}

export function languageFromRequest(request, url) {
  const query = url.searchParams.get('lang');
  if (supported.has(query)) return query;
  const header = request.headers?.['accept-language'] || '';
  for (const part of header.split(',')) {
    const tag = part.trim().split(';')[0].toLowerCase();
    const base = tag.split('-')[0];
    if (supported.has(base)) return base;
  }
  return 'en';
}

// Exported so the descriptive conditions page renders in the same shell.
export function pageShell({ language, title, body }) {
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} | SiteAssistant</title>
<style>
:root{--paper:#FAF6EC;--ink:#1E1A15;--brick:#8E2E24;--line:#D8CCB5;--muted:#62594C}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 "Source Sans 3",system-ui,sans-serif}
.notice-review{position:sticky;top:0;z-index:1}
main{max-width:860px;margin:auto;padding:32px 20px 64px}h1{font:600 32px/1.15 "Source Serif 4",serif;margin:0 0 8px}h2{font:600 22px/1.2 "Source Serif 4",serif;margin:32px 0 8px}h3{font-size:17px;margin:20px 0 6px}p,li{max-width:72ch}a{color:var(--brick)}.meta{color:var(--muted);font-size:14px;margin-bottom:24px}.rule{height:1px;background:var(--line);margin:24px 0}.back{display:inline-block;margin-bottom:24px;font-weight:600}table{width:100%;border-collapse:collapse;margin:12px 0 20px;font-size:14px}th,td{text-align:left;vertical-align:top;border-bottom:1px solid var(--line);padding:8px 8px 8px 0}th{background:#F2EBDC}.note{padding:12px 14px;border-left:3px solid var(--brick);background:#F6EBDD}.small{font-size:13px;color:var(--muted)}@media(max-width:640px){main{padding:24px 16px 48px}h1{font-size:27px}table{display:block;overflow-x:auto;white-space:normal}th,td{min-width:150px}}
</style>
</head>
<body><main>${body}</main></body></html>`;
}

function noticeUnavailable(language) {
  const it = language === 'it';
  return pageShell({
    language,
    title: it ? 'Informative non configurate' : 'Notices not configured',
    body: `<a class="back" href="/">← SiteAssistant</a>
<h1>${it ? 'Informative non configurate' : 'Notices not configured'}</h1>
<p>${it ? 'L’informativa privacy e la cookie policy non sono ancora disponibili per questa installazione. Riprova più tardi.' : 'The privacy notice and the cookie policy are not available yet for this installation. Please try again later.'}</p>`
  });
}

function noticeHeader(config, language, state) {
  const it = language === 'it';
  const banner = state === 'pending-legal-review'
    ? `<p class="note notice-review" role="note">${it ? 'Informativa in attesa di revisione legale. Il testo non è definitivo.' : 'This notice is pending legal review and is not final.'}</p>`
    : '';
  return `${banner}
<p class="meta">${it ? 'Versione' : 'Version'}: ${escape(config.notice.version)} · ${it ? 'Ultimo aggiornamento' : 'Last updated'}: <time datetime="${escape(config.updatedAt)}">${escape(config.updatedAt)}</time></p>`;
}

function privacyEmailLink(email) {
  const address = email.trim();
  const [local, domain] = address.split('@');
  return `<a href="mailto:${escape(encodeURIComponent(local))}@${escape(domain)}">${escape(address)}</a>`;
}

// Generic installation disclosure for the AI assistant. Unlike the demo
// narrative it never calls the data synthetic, never carries a dated state and
// never says the assistant is off "for the demo": it states the default, the
// per-site toggle and the controller's duty to document provider, transfers and
// safeguards before activation.
function instanceAiProviderDisclosure(it, instanceOff) {
  if (it) {
    const availability = instanceOff
      ? 'L’assistente AI è disattivato a livello di questa installazione.'
      : 'L’assistente AI è disattivato per impostazione predefinita e può essere attivato dai proprietari dei cantieri con un toggle per cantiere.';
    return `${availability} Quando è attivo, può inviare il testo della domanda e i risultati delle query al provider di inferenza configurato dal titolare. Il titolare deve documentare qui provider effettivo, trasferimenti e garanzie prima dell’attivazione. La ricerca indirizzi può interrogare servizi cartografici esterni. Le email transazionali passano dal servizio configurato. Non usiamo questi servizi per finalità diverse da quelle descritte.`;
  }
  const availability = instanceOff
    ? 'The AI assistant is disabled at the level of this installation.'
    : 'The AI assistant is disabled by default and can be enabled by site owners with a per-site toggle.';
  return `${availability} When enabled, it may send the question text and query results to the inference provider configured by the controller. The controller must document the actual provider, transfers and safeguards here before activation. Address search may query external mapping services. Transactional email uses the configured service. We do not use these services for purposes other than those described.`;
}

function instanceAiSectionDisclosure(it, instanceOff) {
  if (it) {
    return instanceOff
      ? 'L’assistente AI è disattivato a livello di questa installazione e non può essere attivato dai proprietari dei cantieri. Se verrà attivato, il titolare dovrà documentare qui provider, trasferimenti e garanzie, inclusa l’assenza di addestramento sui dati ove applicabile. Non vengono inviati allegati binari, credenziali o l’intero database.'
      : 'Quando è attivo per un cantiere, l’assistente può inviare il testo della domanda e i risultati delle query al provider di inferenza configurato. Non vengono inviati allegati binari, credenziali o l’intero database. L’assistente è disattivato per impostazione predefinita; un proprietario di cantiere può attivarlo e, prima dell’attivazione, il titolare deve documentare in questa informativa provider, trasferimenti e garanzie, inclusa l’assenza di addestramento sui dati ove applicabile.';
  }
  return instanceOff
    ? 'The AI assistant is disabled at the level of this installation and cannot be enabled by site owners. If it is enabled later, the controller must document the provider, transfers and safeguards in this notice, including the absence of training on the data where applicable. Binary attachments, credentials and the entire database are not sent.'
    : 'When enabled for a site, the assistant may send the question text and query results to the configured inference provider. Binary attachments, credentials and the entire database are not sent. The assistant is disabled by default; a site owner can enable it and, before activation, the controller must document the provider, transfers and safeguards in this notice, including the absence of training on the data where applicable.';
}

// The cookie policy renders its cookie and browser-storage rows from the browser
// storage manifest (app/storage-manifest.mjs). The page owns presentation and
// wording; the manifest owns what exists, so a new browser key cannot ship
// without appearing in both languages. Nothing here adds a deletion behaviour or
// an expiry that the code does not implement.
const STORAGE_MECHANISMS = new Map([
  ['localStorage-key', 'localStorage'],
  ['sessionStorage-key', 'sessionStorage'],
  ['indexedDB-database', 'IndexedDB'],
  ['indexedDB-store', 'IndexedDB'],
  ['cacheStorage', 'Cache Storage'],
]);

function storageKeyLabel(entry, language) {
  const template = entry.keyTemplate ?? entry.key;
  return template.replace('{site}', language === 'it' ? 'cantiere' : 'site');
}

function cookieRows(manifest, language) {
  const it = language === 'it';
  return manifest.filter(entry => entry.surface === 'cookie').map(entry =>
    `<tr><td><code>${escape(entry.key)}</code></td><td>${escape(localize(entry.purpose, language))}</td><td>${escape(localize(entry.lifetime, language))}</td><td>${entry.necessary ? (it ? 'Sì' : 'Yes') : (it ? 'No' : 'No')}</td></tr>`).join('\n');
}

function browserStorageRows(manifest, language) {
  return manifest.filter(entry => STORAGE_MECHANISMS.has(entry.surface)).map(entry =>
    `<tr><td>${escape(STORAGE_MECHANISMS.get(entry.surface))}</td><td><code>${escape(storageKeyLabel(entry, language))}</code></td><td>${escape(localize(entry.purpose, language))}</td><td>${escape(localize(entry.lifetime, language))}</td></tr>`).join('\n');
}

function privacyPage(config, language, state) {
  const it = language === 'it';
  const demo = noticeScope(config) === 'demo';
  const instanceOff = instanceAssistantDisabled();
  const sessionCookieEntry = STORAGE_MANIFEST.find(entry => entry.surface === 'cookie');
  const sessionCookie = sessionCookieEntry ? `<code>${escape(sessionCookieEntry.key)}</code>` : (it ? 'di sessione' : 'session');
  const demoAiProviderParagraph = it ? (instanceOff ? `L’assistente AI, quando attivo su un’istanza, può inviare prompt e risultati delle query a un provider di inferenza configurato. Su questa istanza è disattivato a livello di istanza. La ricerca indirizzi può interrogare servizi cartografici esterni. Le email transazionali passano dal servizio configurato. Non usiamo questi servizi per finalità diverse da quelle descritte.` : `L’assistente AI, quando attivo su un’istanza, può inviare prompt e risultati delle query a un provider di inferenza configurato. Su questa istanza può essere attivato dai proprietari dei cantieri, nel rispetto del toggle per cantiere. La ricerca indirizzi può interrogare servizi cartografici esterni. Le email transazionali passano dal servizio configurato. Non usiamo questi servizi per finalità diverse da quelle descritte.`) : (instanceOff ? `When enabled on an instance, the AI assistant may send prompts and query results to a configured inference provider. On this instance it is disabled at instance level. Address search may query external mapping services. Transactional email uses the configured service. We do not use these services for purposes other than those described.` : `When enabled on an instance, the AI assistant may send prompts and query results to a configured inference provider. On this instance it can be enabled by site owners under the per-site toggle. Address search may query external mapping services. Transactional email uses the configured service. We do not use these services for purposes other than those described.`);
  const demoAiSection = it ? (instanceOff ? `Quando attivo su un’istanza che lo consente, l’assistente può inviare il testo della domanda e i risultati delle query sugli scenari sintetici al provider di inferenza configurato. Non vengono inviati allegati binari, credenziali o l’intero database. Al 13 dicembre 2026 l’assistente è disattivato a livello dell’intera istanza demo e non può essere attivato dai proprietari dei cantieri. Provider effettivo, trasferimenti, garanzie e assenza di addestramento sui dati non sono dichiarati qui come verificati: vanno confermati nella configurazione dell’istanza e l’informativa va aggiornata prima dell’attivazione. Non inserire dati personali o riservati nella demo.` : `Quando attivo, l’assistente può inviare il testo della domanda e i risultati delle query sugli scenari sintetici al provider di inferenza configurato. Non vengono inviati allegati binari, credenziali o l’intero database. L’assistente è disattivato per impostazione predefinita; un proprietario di cantiere può attivarlo e, prima dell’attivazione, l’informativa deve essere aggiornata con provider, trasferimenti e garanzie. Non inserire dati personali o riservati nella demo.`) : (instanceOff ? `When enabled on an instance that allows it, the assistant may send the question text and query results from synthetic scenarios to the configured inference provider. Binary attachments, credentials and the entire database are not sent. On 13 December 2026 the assistant is disabled at the level of the entire demo instance and cannot be enabled by site owners. The actual provider, transfers, safeguards and absence of training on the data are not stated here as verified: they must be confirmed in the instance configuration and this notice updated before activation. Do not enter personal or confidential data in the demo.` : `When enabled, the assistant may send the question text and query results from synthetic scenarios to the configured inference provider. Binary attachments, credentials and the entire database are not sent. The assistant is disabled by default; a site owner can enable it and, before activation, this notice must be updated with the provider, transfers and safeguards. Do not enter personal or confidential data in the demo.`);
  const aiProviderParagraph = demo ? demoAiProviderParagraph : instanceAiProviderDisclosure(it, instanceOff);
  const aiSection = demo ? demoAiSection : instanceAiSectionDisclosure(it, instanceOff);
  const operator = config.operator;
  const addresses = [localize(operator.address, language), localize(operator.contact, language)].filter(nonEmpty).map(escape).join('<br>');
  const legal = config.legalBases.map(basis => `<li>${escape(localize(basis, language))}</li>`).join('');
  const purposeRows = config.purposes.map(({ purpose, legalBasis }) =>
    `<tr><td>${escape(localize(purpose, language))}</td><td>${escape(localize(legalBasis, language))}</td></tr>`).join('');
  const serviceRows = config.services.map(({ name, purpose, role, location, transfer }) =>
    `<tr><td>${escape(localize(name, language))}</td><td>${escape(localize(purpose, language))}</td><td>${escape(localize(role, language))}</td><td>${escape(localize(location, language))}</td><td>${escape(localize(transfer, language))}</td></tr>`).join('');
  const retentionLabels = new Map([
    ['activeSessions', it ? 'Sessioni attive' : 'Active sessions'],
    ['expiredSessions', it ? 'Sessioni scadute o revocate' : 'Expired or revoked sessions'],
    ['authEvents', it ? 'Eventi di autenticazione' : 'Authentication events'],
    ['signupRequests', it ? 'Richieste di accesso concluse' : 'Closed access requests'],
    ['applicationLogs', it ? 'Log applicativi' : 'Application logs'],
    ['backups', it ? 'Backup' : 'Backups'],
    ['demoAccounts', demo
      ? (it ? 'Account dimostrativi inattivi' : 'Inactive demonstration accounts')
      : (it ? 'Account non più attivi' : 'Inactive accounts')],
    ['evaluatorWork', it ? 'Lavoro dei valutatori' : 'Evaluator work'],
    ['attachments', it ? 'Allegati' : 'Attachments'],
    ['rightsRequests', it ? 'Richieste di esercizio dei diritti' : 'Rights requests'],
    ['invitations', it ? 'Inviti' : 'Invitations'],
  ]);
  const retentionRows = Object.entries(config.retention).map(([category, { period, basis }]) =>
    `<tr><td>${escape(retentionLabels.get(category) ?? category)}</td><td>${escape(localize(period, language))}</td><td>${escape(localize(basis, language))}</td></tr>`).join('');
  const dpo = localize(operator.dpo, language);
  const dpoStatement = nonEmpty(dpo)
    ? `<p><strong>${it ? 'Responsabile della protezione dei dati' : 'Data protection officer'}:</strong> ${escape(dpo)}</p>`
    : '';
  return pageShell({
    language,
    title: it ? 'Informativa privacy' : 'Privacy notice',
    body: `<a class="back" href="/">← SiteAssistant</a>
<h1>${it ? 'Informativa privacy' : 'Privacy notice'}</h1>
${noticeHeader(config, language, state)}
<div class="note"><strong>${it ? 'Ambito' : 'Scope'}.</strong> ${demo ? (it ? 'Questa informativa riguarda la demo pubblica SiteAssistant. Le installazioni self-hosted devono configurare il proprio gestore e le proprie informazioni; non ereditano automaticamente questa informativa.' : 'This notice covers the public SiteAssistant demo. Self-hosted installations must configure their own operator and information; they do not automatically inherit this notice.') : (it ? 'Questa informativa si applica a questa installazione di SiteAssistant. Il titolare indicato qui sotto è responsabile dei trattamenti descritti e deve mantenerla accurata per la propria istanza: chi ospita l’installazione deve aggiornare titolare, fornitori, tempi di conservazione e contatti prima di usarla con dati reali.' : 'This notice applies to this SiteAssistant installation. The data controller named below is responsible for the processing described here and must keep this notice accurate for their instance: whoever operates the installation must update the controller, providers, retention periods and contacts before using it with real data.')}</div>
<h2>${it ? 'Titolare del trattamento' : 'Data controller'}</h2>
${dpoStatement}
<p>${escape(localize(operator.name, language))}<br>${addresses}<br>${it ? 'Contatto privacy' : 'Privacy contact'}: ${privacyEmailLink(operator.privacyEmail)}${dpo ? `<br>DPO: ${escape(dpo)}` : ''}</p>
<h2>${it ? 'Quali dati trattiamo e perché' : 'What data we process and why'}</h2>
<p>${demo ? (it ? 'La demo tratta account e inviti, sessioni e metadati tecnici, dati operativi sintetici, contenuti inseriti volontariamente, allegati e registrazioni di audit. I dati di cantiere della demo sono fittizi; non inserire dati personali, riservati o reali.' : 'The demo processes accounts and invitations, sessions and technical metadata, synthetic operational records, voluntarily entered content, attachments and audit records. Demo site records are fictional; do not enter real, personal or confidential data.') : (it ? 'Questa installazione tratta account e accessi, sessioni e metadati tecnici, dati operativi dei cantieri inseriti dagli utenti, contenuti inseriti volontariamente, allegati e registrazioni di audit. Se abilitato, tratta anche i dati dell’assistente AI. La ricerca indirizzi è una funzione separata, disattivata per impostazione predefinita: richiede la scelta esplicita di un provider e la sola presenza della chiave non la attiva. I dati operativi possono riguardare persone reali: esattezza, qualità e base giuridica dei dati inseriti sono responsabilità del titolare e degli utenti dell’installazione.' : 'This installation processes accounts and access, sessions and technical metadata, operational site records entered by users, voluntarily entered content, attachments and audit records. When enabled, it also processes data of the AI assistant. Address search is a separate capability, disabled by default: it requires an explicitly chosen provider and the presence of a key alone does not enable it. Operational records may concern real people: the accuracy, quality and legal basis of the data entered are the responsibility of the controller and of the installation’s users.')}</p>
<table><thead><tr><th>${it ? 'Categoria' : 'Category'}</th><th>${it ? 'Finalità' : 'Purpose'}</th></tr></thead><tbody>
<tr><td>${it ? 'Account e accesso' : 'Account and access'}</td><td>${it ? 'Creare e gestire l’account, autenticare, inviare email transazionali, prevenire abusi.' : 'Create and manage the account, authenticate, send transactional email, prevent abuse.'}</td></tr>
<tr><td>${it ? 'Sessioni e sicurezza' : 'Sessions and security'}</td><td>${it ? 'Mantenere la sessione, revocarla, applicare limiti e registrare eventi di autenticazione.' : 'Maintain and revoke the session, apply limits and record authentication events.'}</td></tr>
<tr><td>${demo ? (it ? 'Dati di cantiere sintetici' : 'Synthetic site records') : (it ? 'Dati operativi dei cantieri' : 'Operational site records')}</td><td>${demo ? (it ? 'Mostrare le funzionalità della demo con scenari fittizi.' : 'Demonstrate features with fictional scenarios.') : (it ? 'Gestire i record operativi dell’installazione e mostrarli agli utenti autorizzati.' : 'Manage the installation’s operational records and show them to authorised users.')}</td></tr>
<tr><td>${it ? 'Assistente AI' : 'AI assistant'}</td><td>${demo ? (it ? 'Rispondere alle domande usando i dati sintetici del cantiere, quando l’assistente è attivo su un’istanza che lo consente.' : 'Answer questions using synthetic site data when the assistant is enabled on an instance that allows it.') : (it ? 'Rispondere alle domande usando i dati del cantiere solo quando l’assistente è attivo per quel cantiere e il controllo tecnico lato server verifica, prima dell’attivazione e dell’uso del provider, una dichiarazione di trattamento valida, un’informativa approvata corrispondente alla dichiarazione e un’autorizzazione esplicita e corrispondente del proprietario del cantiere. È un controllo tecnico, non una certificazione di adeguatezza giuridica.' : 'Answer questions using site data only when the assistant is enabled for that site and the technical server-side check verifies, before activation and provider use, a valid processing disclosure, a matching approved notice and an explicit matching authorization from the site owner. It is a technical control, not a certification of legal adequacy.')}</td></tr>
<tr><td>${it ? 'Audit e log' : 'Audit and logs'}</td><td>${it ? 'Sicurezza, diagnosi, integrità delle operazioni e prevenzione degli abusi.' : 'Security, diagnostics, operational integrity and abuse prevention.'}</td></tr>
</tbody></table>
<table><thead><tr><th>${it ? 'Finalità' : 'Purpose'}</th><th>${it ? 'Base giuridica' : 'Legal basis'}</th></tr></thead><tbody>${purposeRows}</tbody></table>
<h2>${it ? 'Cookie e memoria del dispositivo' : 'Cookies and device storage'}</h2>
<p>${it ? `Il cookie ${sessionCookie} è necessario per l’autenticazione. Le preferenze e le cache locali sono descritte nell’Informativa sui cookie. Non usiamo analytics, advertising o profilazione.` : `The ${sessionCookie} cookie is necessary for authentication. Preferences and local caches are described in the Cookie Policy. We do not use analytics, advertising or profiling.`} <a href="/cookie-policy${language === 'it' ? '?lang=it' : '?lang=en'}">${it ? 'Informativa sui cookie' : 'Cookie Policy'}</a></p><h2>${it ? 'Fornitori e destinatari' : 'Providers and recipients'}</h2>
${serviceRows ? `<table><thead><tr><th>${it ? 'Servizio' : 'Service'}</th><th>${it ? 'Finalità' : 'Purpose'}</th><th>${it ? 'Ruolo' : 'Role'}</th><th>${it ? 'Localizzazione' : 'Location'}</th><th>${it ? 'Trasferimenti fuori dallo SEE' : 'Transfers outside the EEA'}</th></tr></thead><tbody>${serviceRows}</tbody></table>` : `<p>${it ? 'Nessun fornitore configurato nell’informativa.' : 'No provider configured in the notice.'}</p>`}
<p>${aiProviderParagraph}</p>
<h3>${it ? 'Trasferimenti internazionali' : 'International transfers'}</h3>
<p>${it ? 'Alcuni fornitori possono trattare dati fuori dallo Spazio economico europeo. Prima dell’attivazione in produzione devono essere verificati il contratto, le garanzie di trasferimento applicabili (ad esempio clausole contrattuali standard), i subfornitori e il paese effettivo dell’endpoint. La localizzazione indicata nella tabella è quella dichiarata nella configurazione e non costituisce da sola una garanzia di residenza europea.' : 'Some providers may process data outside the European Economic Area. Before production activation, the contract, applicable transfer safeguards (for example standard contractual clauses), sub-processors and the actual endpoint location must be verified. The location shown in the table is the one declared in the configuration and is not by itself a guarantee of European residency.'}</p>
<h3>${it ? 'Assistente AI' : 'AI assistant'}</h3>
<p>${aiSection}</p>
<h2>${it ? 'Conservazione' : 'Retention'}</h2>
<table><thead><tr><th>${it ? 'Categoria' : 'Category'}</th><th>${it ? 'Periodo' : 'Period'}</th><th>${it ? 'Base' : 'Basis'}</th></tr></thead><tbody>${retentionRows}</tbody></table>
<p class="note">${demo ? (it ? 'Gli eventi di autenticazione sono protetti da un vincolo append-only. La cancellazione oltre i 90 giorni è implementata e può essere eseguita con una procedura di manutenzione privilegiata, ma non è schedulata: oggi non esiste una cancellazione automatica. I record di audit applicativo non hanno ancora un periodo di cancellazione definito. I backup possono contenere copie dei dati oltre il periodo indicato.' : 'Authentication events are protected by an append-only constraint. Deletion beyond 90 days is implemented and can be run through a privileged maintenance procedure, but it is not scheduled: there is no automatic deletion today. Application audit records do not yet have a defined deletion period. Backups may contain copies beyond the stated period.') : (it ? 'I periodi in tabella sono quelli configurati per questa installazione. La cancellazione oltre i periodi indicati per gli eventi di autenticazione e per gli altri registri esiste solo come manutenzione privilegiata manuale e non è schedulata automaticamente. La conservazione dei record di audit e dei backup è una decisione del titolare e dell’operatore dell’installazione e deve essere documentata e verificata.' : 'The periods in the table are the ones configured for this installation. Deletion beyond the stated periods for authentication events and other logs exists only as privileged manual maintenance and is not scheduled automatically. Retention of audit records and backups is a decision of the controller and of the installation operator and must be documented and verified.')}</p>
<p class="small">${it ? 'I tempi effettivi dei fornitori possono differire e sono indicati nella configurazione dell’istanza.' : 'Actual provider periods may differ and are stated in the instance configuration.'}</p>
<h2>${it ? 'Basi giuridiche' : 'Legal bases'}</h2><ul>${legal}</ul>
<h2 id="rights">${it ? 'Diritti e contatti' : 'Rights and contact'}</h2>
<p>${demo ? (it ? 'Puoi chiedere accesso, rettifica, cancellazione, limitazione e portabilità nei limiti applicabili. Puoi opporti in qualsiasi momento, per motivi connessi alla tua situazione particolare, ai trattamenti basati sul legittimo interesse (art. 21, par. 4, GDPR). Scrivi al contatto privacy indicato sopra; specifica la richiesta e l’account interessato. Risponderemo nei termini applicabili. Puoi proporre reclamo al Garante per la protezione dei dati personali o all’autorità di controllo del tuo Stato membro. La demo usa dati sintetici; non inserire dati personali reali.' : 'You may request access, rectification, erasure, restriction and portability within applicable limits. You may object at any time, on grounds relating to your particular situation, to processing based on legitimate interest (Art. 21(4) GDPR). Write to the privacy contact above; state the request and the account concerned. We will respond within the applicable periods. You may lodge a complaint with the Italian data protection authority or the supervisory authority of your Member State. The demo uses synthetic data; do not enter real personal data.') : (it ? 'Puoi chiedere accesso, rettifica, cancellazione, limitazione e portabilità nei limiti applicabili. Puoi opporti in qualsiasi momento, per motivi connessi alla tua situazione particolare, ai trattamenti basati sul legittimo interesse (art. 21, par. 4, GDPR). Scrivi al contatto privacy del titolare indicato sopra; specifica la richiesta e l’account interessato. Risponderemo nei termini applicabili. Le limitazioni ed eccezioni previste dalla legge si applicano alle richieste e sono valutate dal titolare. Puoi proporre reclamo al Garante per la protezione dei dati personali o all’autorità di controllo del tuo Stato membro.' : 'You may request access, rectification, erasure, restriction and portability within applicable limits. You may object at any time, on grounds relating to your particular situation, to processing based on legitimate interest (Art. 21(4) GDPR). Write to the controller’s privacy contact above; state the request and the account concerned. We will respond within the applicable periods. Statutory limitations and exceptions apply to requests and are assessed by the controller. You may lodge a complaint with the Italian data protection authority or the supervisory authority of your Member State.')}</p>
<p>${escape(localize(config.rights, language))}</p>
<p>${it ? 'Autorità di controllo' : 'Supervisory authority'}: ${escape(localize(config.complaintAuthority, language))}</p>
<h2>${it ? 'Modifiche' : 'Changes'}</h2>
<p>${it ? 'La data in alto indica l’ultimo aggiornamento. Le modifiche sostanziali saranno comunicate con un avviso appropriato.' : 'The date above shows the last update. Material changes will be communicated with an appropriate notice.'}</p>
<p class="small">${it ? 'Questa informativa descrive i trattamenti tecnici noti; non è una dichiarazione di conformità GDPR o UK GDPR.' : 'This notice describes known technical processing; it is not a declaration of GDPR or UK GDPR compliance.'}</p>`
  });
}

function cookiePage(config, language, state, { manifest = STORAGE_MANIFEST } = {}) {
  const it = language === 'it';
  return pageShell({
    language,
    title: it ? 'Informativa sui cookie' : 'Cookie Policy',
    body: `<a class="back" href="/">← SiteAssistant</a>
<h1>${it ? 'Informativa sui cookie' : 'Cookie Policy'}</h1>
${noticeHeader(config, language, state)}
${it ? (noticeScope(config) === 'demo' ? `<p>Questa pagina descrive cookie e memorizzazione locale della demo pubblica e della configurazione predefinita. Le installazioni self-hosted devono verificare e aggiornare questa pagina per la propria istanza.</p>` : `<p>Questa pagina descrive cookie e memorizzazione locale di questa installazione. Il titolare e l’operatore devono verificare e aggiornare questa pagina per la propria istanza.</p>`) : (noticeScope(config) === 'demo' ? `<p>This page describes cookies and local storage in the public demo and the default configuration. Self-hosted installations must verify and update this page for their instance.</p>` : `<p>This page describes cookies and local storage in this installation. The controller and operator must verify and update this page for their instance.</p>`)}
<h2>${it ? 'Cookie' : 'Cookies'}</h2>
<table><thead><tr><th>${it ? 'Nome' : 'Name'}</th><th>${it ? 'Finalità' : 'Purpose'}</th><th>${it ? 'Durata' : 'Duration'}</th><th>${it ? 'Necessario' : 'Necessary'}</th></tr></thead><tbody>
${cookieRows(manifest, language)}
</tbody></table>
<p>${it ? 'Non risultano cookie di analytics, advertising, profilazione o tracciamento di terze parti.' : 'No analytics, advertising, profiling or third-party tracking cookies are currently used.'}</p>
<h2>${it ? 'Memoria locale del browser' : 'Browser local storage'}</h2>
<table><thead><tr><th>${it ? 'Meccanismo' : 'Mechanism'}</th><th>${it ? 'Chiave' : 'Key'}</th><th>${it ? 'Contenuto' : 'Content'}</th><th>${it ? 'Durata' : 'Duration'}</th></tr></thead><tbody>
${browserStorageRows(manifest, language)}
</tbody></table>
<h2>${it ? 'Consenso' : 'Consent'}</h2>
<p>${noticeScope(config) === 'demo' ? (it ? 'Il codice esaminato non usa attualmente cookie di analytics, advertising, profilazione o tracciamento di terze parti. La valutazione se il cookie di sessione e le altre voci elencate sopra richiedano un banner di consenso o altri adempimenti spetta al titolare o all’operatore dell’installazione, che deve verificarla per la propria configurazione. Se l’istanza introduce analytics, advertising o altri strumenti non necessari, devono essere valutati e configurati, secondo gli obblighi applicabili, blocco preventivo, scelta granulare e revoca.' : 'The reviewed code does not currently use analytics, advertising, profiling or third-party tracking cookies. The assessment of whether the session cookie and the other entries listed above require a consent banner or other measures is for the controller or operator of the installation, who must verify it for their own configuration. If the instance introduces analytics, advertising or other non-essential tools, prior blocking, granular choice and withdrawal must be assessed and configured in line with applicable obligations.') : (it ? 'Il codice esaminato non usa attualmente cookie di analytics, advertising, profilazione o tracciamento di terze parti. Il titolare e l’operatore di questa installazione devono valutare, per la propria configurazione, se il cookie di sessione e le altre voci elencate sopra richiedano un banner di consenso o altri adempimenti. Se l’installazione introduce analytics, advertising o altri strumenti non necessari, devono essere valutati e configurati, secondo gli obblighi applicabili, blocco preventivo, scelta granulare e revoca.' : 'The reviewed code does not currently use analytics, advertising, profiling or third-party tracking cookies. The controller and operator of this installation must assess, for their own configuration, whether the session cookie and the other entries listed above require a consent banner or other measures. If the installation introduces analytics, advertising or other non-essential tools, prior blocking, granular choice and withdrawal must be assessed and configured in line with applicable obligations.')}</p>
<h2>${it ? 'Contatti' : 'Contact'}</h2>
<p>${escape(localize(config.operator.name, language))} · ${privacyEmailLink(config.operator.privacyEmail)}</p>
<p class="small">${it ? 'Questa pagina descrive la configurazione tecnica; non è una dichiarazione di conformità GDPR o UK GDPR.' : 'This page describes the technical configuration; it is not a declaration of GDPR or UK GDPR compliance.'}</p>`
  });
}

function renderNotice(config, language, page, validation, options) {
  return validation.complete === false || validation.state === 'example'
    ? noticeUnavailable(language)
    : page(config, language, validation.state, options);
}

export function renderPrivacyPage(config, language) {
  return renderNotice(config, language, privacyPage, validatePrivacyNotice(config));
}

// `options.manifest` exists so the tests can prove that a row disappears when a
// manifest entry is removed; production callers use the declared inventory.
export function renderCookiePage(config, language, options = {}) {
  return renderNotice(config, language, cookiePage, validatePrivacyNotice(config), options);
}

export function noticeStatus(config) {
  const { complete, state } = validatePrivacyNotice(config);
  const publishable = complete && (state === 'pending-legal-review' || state === 'approved');
  // The controller contact is published only with a validated, publishable
  // notice; otherwise the link falls back to the notice route itself.
  const contact = publishable && typeof config?.operator?.privacyEmail === 'string' && config.operator.privacyEmail.trim()
    ? config.operator.privacyEmail.trim() : null;
  return { privacy: publishable, cookie: publishable, contact };
}

export function privacyResponse(request, response, url, config) {
  const path = url.pathname;
  const trailingSlash = /^(\/privacy|\/cookie-policy)\/$/.exec(path);
  if (trailingSlash) {
    // Normalise the trailing slash by redirecting to the canonical form; the query string
    // (for example ?lang=it) must survive the redirect.
    response.writeHead(308, { Location: trailingSlash[1] + url.search });
    response.end();
    return true;
  }
  if (!['/privacy', '/cookie-policy'].includes(path)) return false;
  const language = languageFromRequest(request, url);
  const validation = validatePrivacyNotice(config);
  const page = path === '/privacy' ? privacyPage : cookiePage;
  const html = renderNotice(config, language, page, validation);
  const unavailable = validation.complete === false || validation.state === 'example';
  const status = unavailable ? 503 : 200;
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Vary': 'Accept-Language', 'Cache-Control': 'no-store' };
  if (unavailable || validation.state === 'pending-legal-review') headers['X-Robots-Tag'] = 'noindex';
  response.writeHead(status, headers);
  response.end(html);
  return true;
}
