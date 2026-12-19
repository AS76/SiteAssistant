// H3.8 part A — the single declarative inventory of what this PWA keeps in the
// browser.
//
// The cookie policy page renders its storage rows from this module, and the
// coverage test fails when a storage key appears in `app/` without a declaration
// here. Nothing in this file is executable at import time beyond pure data and
// pure helpers: no browser API, no Node API, no secret.
//
// It describes storage only. Quarantine lifecycle (H2.1 T8b): a quarantined
// scope carries a 30-day lease recorded as a `quarantine:<scope>` row in the
// mirror store; the lease expires only when the application reopens the offline
// store on the device, the expiry and the explicit discard path are visible in
// the device-lock screen, and expiry is never a server action or a remote wipe.

export const STORAGE_MANIFEST_VERSION = 1;

// Storage surfaces, one entry per addressable place. `indexedDB-database` is the
// database itself, `indexedDB-store` an object store inside it.
export const STORAGE_SURFACES = Object.freeze([
  'cookie',
  'localStorage-key',
  'sessionStorage-key',
  'indexedDB-database',
  'indexedDB-store',
  'cacheStorage',
]);

// How far a value reaches: the whole origin, one site, the API path of the
// cookie, one browser session, or one user of one API.
export const STORAGE_SCOPES = Object.freeze(['origin', 'site', 'api-path', 'browser-session', 'user-and-api']);

// Coarse classification used by the inventory; a data class never replaces the
// per-entry purpose and lifetime text.
export const STORAGE_DATA_CLASSES = Object.freeze([
  'session-token',
  'preference',
  'ui-state',
  'device-binding',
  'notice-acknowledgement',
  'session-notice',
  'offline-database',
  'offline-queue',
  'offline-mirror',
  'identifier-mapping',
  'application-cache',
]);

const MiB = 1024 * 1024;
// The queue accepts the same attachment size the server accepts. The number is
// declared once here and cross-checked against the upload guards in app/app.mjs
// and against MAX_ATTACHMENT_BYTES in server/repository.mjs by the test suite.
export const QUEUED_ATTACHMENT_MAX_BYTES = 15 * MiB;

// Neutral replacement for the demo-named acknowledgement key. The prefix is
// followed by the site identifier, so the acknowledgement stays per site.
export const NOTICE_ACK_PREFIX = 'sa-assistant-notice:';

export const STORAGE_MANIFEST = [
  {
    id: 'session-cookie',
    surface: 'cookie',
    key: 'sa_session',
    match: 'exact',
    scope: 'api-path',
    purpose: {
      it: 'Autenticazione e sessione; Path=/api, HttpOnly, SameSite=Lax, Secure in produzione.',
      en: 'Authentication and session; Path=/api, HttpOnly, SameSite=Lax, Secure in production.',
    },
    lifetime: { it: '7 giorni', en: '7 days' },
    dataClass: 'session-token',
    containsPersonal: true,
    // Authentication material: the opaque session token. No password is ever
    // written to browser storage by this application.
    credential: true,
    necessary: true,
    code: ['server/auth.mjs'],
    tests: ['tests/secure-cookie.test.mjs'],
  },
  {
    id: 'display-preferences',
    surface: 'localStorage-key',
    key: 'siteassistant-prefs',
    match: 'exact',
    scope: 'origin',
    purpose: {
      it: 'Preferenze di visualizzazione del dispositivo: valuta e separatori numerici.',
      en: 'Device display preferences: currency and number separators.',
    },
    lifetime: { it: 'Fino alla cancellazione del browser o dell’utente.', en: 'Until cleared by the browser or user.' },
    dataClass: 'preference',
    containsPersonal: false,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/view-settings.test.mjs'],
  },
  {
    id: 'interface-language',
    surface: 'localStorage-key',
    key: 'sa-language',
    match: 'exact',
    scope: 'origin',
    purpose: {
      it: 'Lingua dell’interfaccia scelta sul dispositivo, quando l’account non ne impone una.',
      en: 'Interface language chosen on the device, when the account does not impose one.',
    },
    lifetime: { it: 'Fino alla cancellazione del browser o dell’utente.', en: 'Until cleared by the browser or user.' },
    dataClass: 'preference',
    containsPersonal: false,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/public-cover.test.mjs'],
  },
  {
    id: 'navigation-state',
    surface: 'localStorage-key',
    key: 'sa-nav-open',
    match: 'exact',
    scope: 'origin',
    purpose: {
      it: 'Gruppi della navigazione laterale aperti o chiusi sul dispositivo.',
      en: 'Side-navigation groups expanded or collapsed on the device.',
    },
    lifetime: { it: 'Fino alla cancellazione del browser o dell’utente.', en: 'Until cleared by the browser or user.' },
    dataClass: 'ui-state',
    containsPersonal: false,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/desktop-navigation.test.mjs'],
  },
  {
    id: 'device-binding',
    surface: 'localStorage-key',
    key: 'sa-device-locked',
    match: 'exact',
    scope: 'origin',
    purpose: {
      it: 'Identificativo pseudonimo dello spazio dati offline rimasto bloccato sul dispositivo dopo un logout con operazioni in coda.',
      en: 'Pseudonymous identifier of the offline data scope left locked on the device after signing out with queued operations.',
    },
    lifetime: {
      it: 'Fino allo sblocco dopo la sincronizzazione o alla cancellazione da parte dell’utente.',
      en: 'Until released after synchronisation or cleared by the user.',
    },
    dataClass: 'device-binding',
    containsPersonal: true,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/browser-c03.cjs'],
  },
  {
    id: 'assistant-notice-acknowledgement',
    surface: 'localStorage-key',
    key: NOTICE_ACK_PREFIX,
    keyTemplate: `${NOTICE_ACK_PREFIX}{site}`,
    match: 'prefix',
    scope: 'site',
    purpose: {
      it: 'Ricorda, per cantiere, che l’avviso una tantum dell’assistente è già stato mostrato e non va ripetuto.',
      en: 'Remembers, per site, that the one-time assistant notice has already been shown and need not be repeated.',
    },
    lifetime: { it: 'Fino alla cancellazione del browser o dell’utente.', en: 'Until cleared by the browser or user.' },
    dataClass: 'notice-acknowledgement',
    containsPersonal: false,
    credential: false,
    // The literal lives here; the application calls this helper by name.
    symbol: 'noticeAcknowledgementKey',
    code: ['app/app.mjs'],
    tests: ['tests/browser-storage-privacy.test.mjs'],
  },
  {
    id: 'activation-notice',
    surface: 'sessionStorage-key',
    key: 'sa-activated',
    match: 'exact',
    scope: 'browser-session',
    purpose: {
      it: 'Segnala che l’attivazione dell’account è appena stata completata, per mostrare un solo avviso nella sessione corrente.',
      en: 'Marks that account activation has just completed, so a single notice is shown in the current session.',
    },
    lifetime: { it: 'Fine della sessione del browser.', en: 'End of browser session.' },
    dataClass: 'session-notice',
    containsPersonal: false,
    credential: false,
    code: ['server/invitations.mjs', 'app/app.mjs'],
    tests: ['tests/invitations.test.mjs'],
  },
  {
    id: 'logistics-view',
    surface: 'sessionStorage-key',
    key: 'sa-logistics-view',
    match: 'exact',
    scope: 'browser-session',
    purpose: {
      it: 'Scheda logistica (ordini, colli o spedizioni) selezionata nella sessione corrente.',
      en: 'Selected logistics tab (orders, packages or shipments) for the current session.',
    },
    lifetime: { it: 'Fine della sessione del browser.', en: 'End of browser session.' },
    dataClass: 'ui-state',
    containsPersonal: false,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/purchase-orders-ui.test.mjs'],
  },
  {
    id: 'hse-view',
    surface: 'sessionStorage-key',
    key: 'siteassistant-hse-view',
    match: 'exact',
    scope: 'browser-session',
    purpose: {
      it: 'Vista HSE (registro o ispezioni) selezionata nella sessione corrente.',
      en: 'Selected HSE view (register or inspections) for the current session.',
    },
    lifetime: { it: 'Fine della sessione del browser.', en: 'End of browser session.' },
    dataClass: 'ui-state',
    containsPersonal: false,
    credential: false,
    code: ['app/app.mjs'],
    tests: ['tests/increment-42-ui.test.mjs'],
  },
  {
    id: 'invitation-handoff-token',
    surface: 'sessionStorage-key',
    key: 'sa-invitation-token',
    match: 'exact',
    scope: 'browser-session',
    purpose: {
      it: 'Token bearer del link di invito, spostato dal fragment URL allo sessionStorage della scheda; non salvato in localStorage, cookie o cache del service worker.',
      en: 'Bearer token of the invitation link, moved from the URL fragment to the tab’s sessionStorage; not stored in localStorage, cookies or the service worker cache.',
    },
    lifetime: {
      it: 'Fine della sessione o della scheda del browser; rimosso al successo o a errore terminale.',
      en: 'End of the browser session or tab; removed on success or terminal error.',
    },
    dataClass: 'session-token',
    containsPersonal: true,
    credential: true,
    necessary: true,
    code: ['server/invitations.mjs'],
    tests: ['tests/token-fragment-handoff.test.mjs', 'tests/browser-storage-manifest.test.mjs'],
  },
  {
    id: 'reset-handoff-token',
    surface: 'sessionStorage-key',
    key: 'sa-reset-token',
    match: 'exact',
    scope: 'browser-session',
    purpose: {
      it: 'Token bearer del link di reset password, con lo stesso ambito di sessione della scheda; non salvato in localStorage, cookie o cache del service worker.',
      en: 'Bearer token of the password reset link, with the same tab-session scope; not stored in localStorage, cookies or the service worker cache.',
    },
    lifetime: {
      it: 'Fine della sessione o della scheda del browser; rimosso al successo o a errore terminale.',
      en: 'End of the browser session or tab; removed on success or terminal error.',
    },
    dataClass: 'session-token',
    containsPersonal: true,
    credential: true,
    necessary: true,
    code: ['server/signup.mjs'],
    tests: ['tests/token-fragment-handoff.test.mjs', 'tests/browser-storage-manifest.test.mjs'],
  },
  {
    id: 'offline-database',
    surface: 'indexedDB-database',
    key: 'siteassistant-offline-v1',
    match: 'exact',
    scope: 'user-and-api',
    purpose: {
      it: 'Database offline del browser, separato per utente e API: coda delle operazioni, copia dei dati letti e corrispondenze degli identificativi. I contenuti non sono cifrati dall’applicazione.',
      en: 'Browser offline database, isolated per user and API: operation queue, copy of read data and identifier mappings. The contents are not encrypted by the application.',
    },
    lifetime: {
      it: 'Rimane dopo la scadenza o la revoca della sessione; viene rimosso al logout senza operazioni pendenti. Uno spazio in quarantena scade dopo 30 giorni se l’identità originale non rientra.',
      en: 'Survives session expiry or revocation; removed at sign-out when there are no pending operations. A quarantined scope expires after 30 days unless the original identity signs back in.',
    },
    dataClass: 'offline-database',
    containsPersonal: true,
    credential: false,
    code: ['app/offline.mjs'],
    tests: ['tests/offline.test.mjs'],
  },
  {
    id: 'offline-queue',
    surface: 'indexedDB-store',
    key: 'pending_ops',
    match: 'exact',
    scope: 'user-and-api',
    purpose: {
      it: `Operazioni non ancora sincronizzate con i dati inseriti e, per un allegato accodato offline, il file binario stesso (massimo ${QUEUED_ATTACHMENT_MAX_BYTES / MiB} MiB per file). Le operazioni non sincronizzate restano in quarantena dopo la scadenza della sessione o il logout.`,
      en: `Operations not yet synchronised, with the data entered and, for an attachment queued offline, the binary file itself (up to ${QUEUED_ATTACHMENT_MAX_BYTES / MiB} MiB per file). Unsynchronised operations remain quarantined after session expiry or sign-out.`,
    },
    lifetime: {
      it: 'Fino alla sincronizzazione o allo scarto esplicito; le operazioni in quarantena scadono dopo 30 giorni se l’identità originale non rientra.',
      en: 'Until synchronisation or explicit discard; quarantined operations expire after 30 days unless the original identity signs back in.',
    },
    dataClass: 'offline-queue',
    containsPersonal: true,
    credential: false,
    containsAttachments: true,
    maxBytes: QUEUED_ATTACHMENT_MAX_BYTES,
    code: ['app/offline.mjs', 'app/app.mjs'],
    tests: ['tests/offline.test.mjs', 'tests/browser-storage-privacy.test.mjs'],
  },
  {
    id: 'offline-mirror',
    surface: 'indexedDB-store',
    key: 'mirror',
    match: 'exact',
    scope: 'user-and-api',
    purpose: {
      it: 'Copia locale dei dati letti dal server: elenchi e metadati degli allegati, non i file binari. Contiene anche il marcatore di quarantena (riga `quarantine:<ambito>`) con la scadenza del contratto di conservazione di 30 giorni.',
      en: 'Local copy of data read from the server: lists and attachment metadata, not binary files. It also holds the quarantine marker (row `quarantine:<scope>`) with the 30-day lease expiry.',
    },
    lifetime: {
      it: 'Rimossa al logout; la scadenza o la revoca della sessione non la rimuovono. Alla scadenza della quarantena viene rimossa con lo spazio a cui appartiene.',
      en: 'Removed at sign-out; session expiry or revocation does not remove it. When the quarantine lease expires it is removed with the scope it belongs to.',
    },
    dataClass: 'offline-mirror',
    containsPersonal: true,
    credential: false,
    code: ['app/offline.mjs'],
    tests: ['tests/offline.test.mjs'],
  },
  {
    id: 'offline-mappings',
    surface: 'indexedDB-store',
    key: 'mappings',
    match: 'exact',
    scope: 'user-and-api',
    purpose: {
      it: 'Corrispondenze tra identificativi creati sul dispositivo e identificativi assegnati dal server, per non duplicare le operazioni.',
      en: 'Mapping between identifiers created on the device and identifiers assigned by the server, so operations are not duplicated.',
    },
    lifetime: {
      it: 'Rimossa al logout insieme allo spazio dati a cui appartiene solo quando non ci sono operazioni pendenti; se resta del lavoro non sincronizzato in quarantena, rimane con lo spazio in coda e viene rimossa al primo logout dopo la sincronizzazione, allo scarto esplicito o alla scadenza della quarantena di 30 giorni.',
      en: 'Removed at sign-out together with the data scope it belongs to only when there are no pending operations; if unsynchronised work stays quarantined, it remains with the queued scope and is removed at the first sign-out after synchronisation, explicit discard or the 30-day quarantine expiry.',
    },
    dataClass: 'identifier-mapping',
    containsPersonal: false,
    credential: false,
    code: ['app/offline.mjs'],
    tests: ['tests/offline.test.mjs'],
  },
  {
    id: 'application-cache',
    surface: 'cacheStorage',
    key: 'siteassistant-v',
    match: 'prefix',
    patterns: ['siteassistant-v<version>-shell', 'siteassistant-v<version>-data-<encoded scope>'],
    scope: 'origin',
    purpose: {
      it: 'Shell dell’applicazione (siteassistant-v<versione>-shell) e risposte API selezionate (siteassistant-v<versione>-data-<ambito>); allegati binari esclusi. Al logout viene rimossa la cache dei dati, non la shell.',
      en: 'Application shell (siteassistant-v<version>-shell) and selected API responses (siteassistant-v<version>-data-<scope>); binary attachments excluded. Sign-out removes the data cache, not the shell.',
    },
    lifetime: {
      it: 'La shell resta fino al cambio di versione o alla pulizia del browser.',
      en: 'The shell remains until a version change or browser cleanup.',
    },
    dataClass: 'application-cache',
    containsPersonal: true,
    credential: false,
    code: ['app/sw.js', 'app/app.mjs'],
    tests: ['tests/service-worker-upgrade.test.mjs'],
  },
];

// Keys that are still read for one migration and then removed. They are declared
// so the coverage test accepts the removal in the migration and rejects the same
// literal anywhere else.
export const LEGACY_STORAGE_KEYS = [
  {
    surface: 'localStorage-key',
    key: 'sa-assistant-demo-notice:',
    match: 'prefix',
    replacedBy: 'assistant-notice-acknowledgement',
    note: 'Demo-named per-site assistant notice acknowledgement, renamed in H3.8. The migration copies the value to the neutral prefix and removes the legacy key.',
  },
];

const isLocalizedPair = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
  typeof value.it === 'string' && value.it.trim().length > 0 &&
  typeof value.en === 'string' && value.en.trim().length > 0 &&
  Object.keys(value).length === 2;

const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const isStringArray = value => Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);

// Address of a declared surface, used for duplicate detection in the manifest
// and for lookups by the coverage test.
export const storageManifestAddress = entry => `${entry.surface}:${String(entry.key).toLowerCase()}`;

// Schema validation, pure and import-safe. Returns the list of defects: an empty
// array means the inventory is internally consistent. It cannot prove that a key
// exists in the code; the coverage test does that against the real sources.
export function validateStorageManifest(manifest = STORAGE_MANIFEST, legacyKeys = LEGACY_STORAGE_KEYS) {
  const errors = [];
  if (!Array.isArray(manifest) || manifest.length === 0) return ['manifest must be a non-empty array'];
  if (!Array.isArray(legacyKeys)) errors.push('legacy keys must be an array');
  const ids = new Set(), addresses = new Set();
  for (const [index, entry] of manifest.entries()) {
    const label = `entry ${index} (${entry?.id ?? 'missing id'})`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { errors.push(`${label}: must be an object`); continue; }
    if (typeof entry.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.id)) errors.push(`${label}: id must be kebab-case`);
    else if (ids.has(entry.id)) errors.push(`${label}: duplicate id`);
    else ids.add(entry.id);
    if (!STORAGE_SURFACES.includes(entry.surface)) errors.push(`${label}: unknown surface ${JSON.stringify(entry.surface)}`);
    if (typeof entry.key !== 'string' || !/^[a-z0-9][a-z0-9._:-]*$/.test(entry.key)) {
      errors.push(`${label}: key must be a lower-case storage name`);
    }
    if (!['exact', 'prefix'].includes(entry.match)) errors.push(`${label}: match must be exact or prefix`);
    if (typeof entry.key === 'string' && entry.match === 'exact' && entry.key.endsWith(':')) {
      errors.push(`${label}: a trailing colon names a prefix, not an exact key`);
    }
    if (typeof entry.key === 'string' && entry.key.includes('=')) errors.push(`${label}: key must not carry a value`);
    if (typeof entry.key === 'string' && /password|passwd|secret/i.test(entry.key)) {
      errors.push(`${label}: no browser key may name a password or a secret`);
    }
    const address = storageManifestAddress(entry);
    if (addresses.has(address)) errors.push(`${label}: duplicate surface address ${address}`);
    else addresses.add(address);
    if (!isLocalizedPair(entry.purpose)) errors.push(`${label}: purpose must be a non-empty it/en pair`);
    if (!isLocalizedPair(entry.lifetime)) errors.push(`${label}: lifetime must be a non-empty it/en pair`);
    if (!STORAGE_SCOPES.includes(entry.scope)) errors.push(`${label}: unknown scope ${JSON.stringify(entry.scope)}`);
    if (!STORAGE_DATA_CLASSES.includes(entry.dataClass)) errors.push(`${label}: unknown data class ${JSON.stringify(entry.dataClass)}`);
    if (typeof entry.containsPersonal !== 'boolean') errors.push(`${label}: containsPersonal must be a boolean`);
    if (typeof entry.credential !== 'boolean') errors.push(`${label}: credential must be a boolean`);
    if (!isStringArray(entry.code)) errors.push(`${label}: code must list the files that use the surface`);
    if (!isStringArray(entry.tests)) errors.push(`${label}: tests must list the suites that cover the surface`);
    if (entry.surface === 'cookie' && typeof entry.necessary !== 'boolean') errors.push(`${label}: a cookie declares whether it is necessary`);
    if (entry.necessary !== undefined && typeof entry.necessary !== 'boolean') errors.push(`${label}: necessary must be a boolean`);
    if (entry.maxBytes !== undefined) {
      if (!Number.isInteger(entry.maxBytes) || entry.maxBytes <= 0) errors.push(`${label}: maxBytes must be a positive integer`);
      if (entry.containsAttachments !== true) errors.push(`${label}: maxBytes requires containsAttachments`);
      if (entry.surface !== 'indexedDB-store') errors.push(`${label}: maxBytes belongs to a stored attachment`);
    }
    if (entry.containsAttachments !== undefined && typeof entry.containsAttachments !== 'boolean') {
      errors.push(`${label}: containsAttachments must be a boolean`);
    }
    if (entry.symbol !== undefined && !isNonEmptyString(entry.symbol)) errors.push(`${label}: symbol must be a helper name`);
    if (entry.keyTemplate !== undefined) {
      if (!isNonEmptyString(entry.keyTemplate)) errors.push(`${label}: keyTemplate must be a string`);
      else {
        if (!entry.keyTemplate.includes('{site}')) errors.push(`${label}: keyTemplate must carry the {site} placeholder`);
        if (entry.match !== 'prefix') errors.push(`${label}: a keyTemplate describes a prefix`);
        if (typeof entry.key === 'string' && !entry.keyTemplate.startsWith(entry.key)) errors.push(`${label}: keyTemplate must start with the key prefix`);
      }
    }
    if (entry.match === 'prefix' && entry.surface === 'localStorage-key' && entry.keyTemplate === undefined) {
      errors.push(`${label}: a local-storage prefix declares the rendered keyTemplate`);
    }
    if (entry.patterns !== undefined) {
      if (!Array.isArray(entry.patterns) || entry.patterns.length === 0 || !entry.patterns.every(isNonEmptyString)) {
        errors.push(`${label}: patterns must be a non-empty array of strings`);
      } else {
        for (const pattern of entry.patterns) {
          if (typeof entry.key === 'string' && !pattern.startsWith(entry.key)) errors.push(`${label}: pattern ${pattern} must start with the key prefix`);
        }
      }
    }
    if (entry.surface === 'cacheStorage' && entry.patterns === undefined) errors.push(`${label}: a cache prefix declares its concrete cache names`);
  }
  if (!manifest.some(entry => entry?.surface === 'cookie')) errors.push('manifest must declare the session cookie');
  if (Array.isArray(legacyKeys)) {
    for (const [index, legacy] of legacyKeys.entries()) {
      const label = `legacy ${index} (${legacy?.key ?? 'missing key'})`;
      if (!legacy || typeof legacy !== 'object') { errors.push(`${label}: must be an object`); continue; }
      if (!STORAGE_SURFACES.includes(legacy.surface)) errors.push(`${label}: unknown surface`);
      if (typeof legacy.key !== 'string' || !/^[a-z0-9][a-z0-9._:-]*$/.test(legacy.key)) errors.push(`${label}: key must be a lower-case storage name`);
      if (!['exact', 'prefix'].includes(legacy.match)) errors.push(`${label}: match must be exact or prefix`);
      if (!ids.has(legacy.replacedBy)) errors.push(`${label}: replacedBy must name an existing manifest entry`);
      if (!isNonEmptyString(legacy.note)) errors.push(`${label}: a note explains the migration`);
      if (addresses.has(storageManifestAddress(legacy))) errors.push(`${label}: a legacy key cannot also be an active surface`);
    }
  }
  return errors;
}

// The neutral per-site acknowledgement key. The site identifier stays part of
// the key so one acknowledgement never covers another site.
export function noticeAcknowledgementKey(siteId) {
  if (!isNonEmptyString(siteId)) throw new Error('storageManifestInvalidSite');
  return `${NOTICE_ACK_PREFIX}${siteId}`;
}

// Idempotent start-up migration: copy a legacy value to the key that replaced it
// when the new key is still absent, then remove the legacy key. Only names that
// start with the declared legacy prefix are touched, so an unrelated key is left
// alone. Storage errors (private mode, quota, disabled storage) never break the
// application: the report simply records that nothing was migrated.
export function migrateStorageManifest(storage = globalThis.localStorage) {
  const report = { scanned: 0, copied: [], removed: [], failed: [] };
  if (!storage || typeof storage.key !== 'function' || typeof storage.getItem !== 'function' || typeof storage.removeItem !== 'function') {
    return report;
  }
  let names;
  try {
    names = [];
    const length = Number(storage.length) || 0;
    for (let index = 0; index < length; index += 1) {
      const name = storage.key(index);
      if (typeof name === 'string') names.push(name);
    }
  } catch (error) {
    report.failed.push({ key: null, message: String(error?.message || error) });
    return report;
  }
  report.scanned = names.length;
  for (const legacy of LEGACY_STORAGE_KEYS) {
    const replacement = STORAGE_MANIFEST.find(entry => entry.id === legacy.replacedBy);
    if (!replacement) continue;
    for (const name of names) {
      const matches = legacy.match === 'prefix' ? name.startsWith(legacy.key) : name === legacy.key;
      if (!matches) continue;
      const target = replacement.key + name.slice(legacy.key.length);
      try {
        const value = storage.getItem(name);
        if (value !== null && storage.getItem(target) === null && typeof storage.setItem === 'function') {
          storage.setItem(target, value);
          report.copied.push({ from: name, to: target });
        }
        storage.removeItem(name);
        report.removed.push(name);
      } catch (error) {
        report.failed.push({ key: name, message: String(error?.message || error) });
      }
    }
  }
  return report;
}
