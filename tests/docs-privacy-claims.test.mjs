// Documentation claims checked against verified behaviour.
//
// The IT and EN manual pages state privacy, authentication and self-host
// behaviour that the code and the scripts decide. A future edit that reintroduces
// a corrected mismatch, or that changes one language only, must fail here rather
// than in production.
//
// Everything is read from the checkout: no network, no build, no fixture. The
// controller's personal data is deliberately absent from this file; only
// placeholder addresses from reserved domains (example.com and any .invalid host) are
// used in the checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = `${root}docs-site/src/content/docs/`;

// Curly quotes are normalised so a phrase survives a typographic apostrophe.
const normalise = text => text
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201C\u201D]/g, '"');
// Manual pages live under `docs-site/src/content/docs/`; repository documents
// such as README.md and .env.example live at the root.
const read = relative => normalise(readFileSync(
  existsSync(`${docs}${relative}`) ? `${docs}${relative}` : `${root}${relative}`, 'utf8'));

// The IT/EN pairs corrected by the H5 documentation pass.
const PAIRS = [
  { name: 'privacy-checklist', it: 'amministrazione/privacy-checklist.md', en: 'en/amministrazione/privacy-checklist.md' },
  { name: 'privacy-responsabilita', it: 'amministrazione/privacy-responsabilita.md', en: 'en/amministrazione/privacy-responsabilita.md' },
  { name: 'privacy-demo-informativa', it: 'amministrazione/privacy-demo-informativa.md', en: 'en/amministrazione/privacy-demo-informativa.md' },
  { name: 'privacy-demo-diritti', it: 'amministrazione/privacy-demo-diritti.md', en: 'en/amministrazione/privacy-demo-diritti.md' },
  { name: 'inventario-trattamenti', it: 'amministrazione/inventario-trattamenti.md', en: 'en/amministrazione/inventario-trattamenti.md' },
  { name: 'accesso', it: 'guida/accesso.mdx', en: 'en/guida/accesso.mdx' },
];

// Wording that stated the opposite of the verified behaviour. Each entry is a
// snippet of the old sentence, kept short enough to survive a line re-wrap.
const BANNED = [
  // M1: sign-out deleted the queued changes instead of quarantining them.
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'Uscire elimina la copia offline, la cache dati del service worker e le modifiche' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'elimina subito i dati locali' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'and queued changes' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'clears local data immediately' },

  // M2: the assistant was described as disableable only by removing the key.
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'mediante un interruttore UI' },
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'né per singolo cantiere o utente' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'through a UI switch or separately by user or site' },

  // M3: address search was described as falling back between providers.
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'può ricorrervi anche dopo un tentativo con Google Maps' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'may fall back to it after a Google Maps lookup' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'può ricorrere a Nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'may fall back to Nominatim' },

  // M7: existing users were described as receiving an acknowledgement request.
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'ricevono una comunicazione con richiesta di' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'will receive a communication asking them to' },
  { id: 'M7', file: 'amministrazione/privacy-demo-diritti.md', phrase: 'con richiesta di **presa visione**' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-diritti.md', phrase: 'receive the notice with a request to' },

  // M12: the 30-day disable was described as automatic.
  { id: 'M12', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'disattivati dopo 30 giorni dall\'ultimo accesso' },
  { id: 'M12', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'deactivated after 30 days from last access' },

  // M15: the session cookie was described as always secure.
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'ricordata dal browser con un cookie sicuro' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'remembered by the browser with a secure cookie' },

  // M16: public registration was described as impossible, not as closed by default.
  { id: 'M16', file: 'guida/accesso.mdx', phrase: 'Non esiste una registrazione pubblica' },
  { id: 'M16', file: 'en/guida/accesso.mdx', phrase: 'There is no public registration' },

  // M4b: quarantine was described as a removal of the queued attachment.
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fino alla sincronizzazione, allo scarto o alla quarantena' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'until it is synchronised, discarded or quarantined' },

  // M25b: an empty endpoint breaks the legacy default only when it is set empty.
  { id: 'M25b', file: '.env.example', phrase: '\nASSISTANT_BASE_URL=' },

  // M9: authentication events were described as never deleted.
  { id: 'M9', file: 'amministrazione/privacy-responsabilita.md', phrase: 'restano append-only e non vengono mai eliminati' },
  { id: 'M9', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'remain append-only and are never deleted' },

  // M8: the 503 page was described as listing the missing fields.
  { id: 'M8', file: 'docs/privacy-notice-states.md', phrase: 'listing which required fields are missing (names only, never values)' },

  // Every stamp must name the release the pages were verified against.
  { id: 'stamp', file: 'amministrazione/privacy-checklist.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/privacy-checklist.md', phrase: '219683a1' },
  { id: 'stamp', file: 'amministrazione/privacy-responsabilita.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/privacy-responsabilita.md', phrase: '219683a1' },
  { id: 'stamp', file: 'amministrazione/inventario-trattamenti.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/inventario-trattamenti.md', phrase: '219683a1' },
];

// The corrected wording, in both languages. A missing phrase means one language
// drifted, or the correction was reverted.
const REQUIRED = [
  // M1: queued changes are quarantined, the device is locked, no expiry exists.
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'le mette in quarantena sul dispositivo' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'si recuperano o si scartano solo dopo un nuovo accesso con lo stesso account' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'non c\'è una scadenza automatica' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'La revoca della sessione sul server viene inviata al ritorno della connessione' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'it quarantines them on the device' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no automatic expiry' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'Server session revocation is sent when the connection returns' },

  // M2: instance kill switch, per-site default-off switch, no per-user switch.
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'disattivato per impostazione predefinita, che il proprietario può cambiare' },
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'non esiste un interruttore per singolo utente' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'its own assistant switch, off by default, which its owner can change' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no per-user switch' },

  // M3: Nominatim by default, Google Maps with the key, no fallback either way.
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'non c\'è un ripiego automatico da un servizio all\'altro' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no automatic fallback between the two' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'senza ripiego su Nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Un errore o un risultato vuoto non viene inoltrato a un altro servizio' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'with no fallback to Nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'is not passed to another service' },

  // M4: the queued attachment Blob is the one local file the PWA keeps.
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Fa eccezione un allegato caricato offline e non ancora sincronizzato' },
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'IndexedDB' },
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'senza cifratura locale' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'The exception is an attachment uploaded offline and not yet synchronised' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'IndexedDB' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'with no local encryption' },

  // M4b: quarantine keeps the queued operation and its attachment on the
  // device; only synchronisation or an explicit discard removes them.
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'anche durante la quarantena' },
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La quarantena non rimuove l\'operazione accodata né il suo allegato' },
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fino alla sincronizzazione o allo scarto esplicito' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'during quarantine as well' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Quarantine does not remove the queued operation or its attachment' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'until synchronisation or explicit discard' },

  // M7: no acknowledgement path for existing users; the recorded event carries
  // the notice version and channel of the activation.
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'il software non prevede una richiesta di presa visione' },
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'include versione e canale dell\'informativa mostrata' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'the software does not provide an acknowledgement request' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'includes the notice version and channel shown' },
  { id: 'M7', file: 'amministrazione/privacy-demo-diritti.md', phrase: 'il software non richiede una presa visione' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-diritti.md', phrase: 'the software does not require an acknowledgement' },

  // M9: append-only for erasure, removable only by privileged maintenance.
  { id: 'M9', file: 'amministrazione/privacy-responsabilita.md', phrase: 'manutenzione privilegiata di conservazione' },
  { id: 'M9', file: 'amministrazione/privacy-responsabilita.md', phrase: 'minimo 30 giorni' },
  { id: 'M9', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'privileged retention maintenance' },
  { id: 'M9', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'minimum 30 days' },

  // M12: the 30-day disable is manual, not scheduled, and deletes nothing.
  { id: 'M12', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'possono essere disattivati dalla procedura di conservazione' },
  { id: 'M12', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'non è pianificata' },
  { id: 'M12', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'can be disabled by the retention procedure' },
  { id: 'M12', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'it is not scheduled' },

  // M5: the configuration preflight is part of the adoption checklist.
  { id: 'M5', file: 'amministrazione/privacy-checklist.md', phrase: 'npm run privacy:check -- --strict' },
  { id: 'M5', file: 'amministrazione/privacy-checklist.md', phrase: 'non verifica fornitori, contratti, backup né log del proxy' },
  { id: 'M5', file: 'en/amministrazione/privacy-checklist.md', phrase: 'npm run privacy:check -- --strict' },
  { id: 'M5', file: 'en/amministrazione/privacy-checklist.md', phrase: 'does not verify providers, contracts, backups or proxy logs' },

  // M15: 7-day session, Secure only on a production installation.
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'La sessione dura **7 giorni**' },
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'su un\'installazione in produzione (`NODE_ENV=production`) il cookie è marcato `Secure`' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'The session lasts **7 days**' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'on a production installation (`NODE_ENV=production`) the cookie is marked `Secure`' },

  // M16: registration is closed by default, not impossible.
  { id: 'M16', file: 'guida/accesso.mdx', phrase: 'Per impostazione predefinita non esiste una registrazione pubblica' },
  { id: 'M16', file: 'en/guida/accesso.mdx', phrase: 'By default there is no public registration' },

  // M8: the 503 page does not list the missing fields.
  { id: 'M8', file: 'docs/privacy-notice-states.md', phrase: 'It does not list the missing fields' },

  // M22: the self-host variable surface is documented, in README and in the manual.
  { id: 'M22', file: 'README.md', phrase: 'INVITATIONS_OPEN' },
  { id: 'M22', file: 'README.md', phrase: 'ACCESS_REQUESTS_OPEN' },
  { id: 'M22', file: 'README.md', phrase: 'ASSISTANT_INSTANCE_DISABLED' },
  { id: 'M22', file: 'README.md', phrase: 'GEOCODE_PROVIDER' },
  { id: 'M22', file: 'README.md', phrase: 'GOOGLE_MAPS_API_KEY' },
  { id: 'M22', file: 'README.md', phrase: 'NOMINATIM_URL' },
  { id: 'M22', file: 'README.md', phrase: 'PRIVACY_CONFIG_JSON' },
  { id: 'M22', file: 'README.md', phrase: 'PRIVACY_CONFIG_FILE' },
  { id: 'M22', file: 'amministrazione/privacy-responsabilita.md', phrase: 'ASSISTANT_INSTANCE_DISABLED' },
  { id: 'M22', file: 'amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER' },
  { id: 'M22', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'ASSISTANT_INSTANCE_DISABLED' },
  { id: 'M22', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER' },

  // M25: integration variables exist as empty placeholders, and blank means unset.
  { id: 'M25', file: '.env.example', phrase: 'Blank values count as unset' },
  { id: 'M25', file: '.env.example', phrase: 'ASSISTANT_INSTANCE_DISABLED=' },
  { id: 'M25', file: '.env.example', phrase: 'ASSISTANT_API_KEY=' },
  { id: 'M25', file: '.env.example', phrase: 'GEOCODE_PROVIDER=' },
  { id: 'M25', file: '.env.example', phrase: 'GOOGLE_MAPS_API_KEY=' },
  { id: 'M25', file: '.env.example', phrase: 'NOMINATIM_URL=' },
  { id: 'M25', file: '.env.example', phrase: 'S3_ENDPOINT=' },
  { id: 'M25', file: '.env.example', phrase: 'SMTP_HOST=' },

  // M25b: the optional assistant endpoint is a commented example, and the file
  // states that an unset endpoint keeps the default provider.
  { id: 'M25b', file: '.env.example', phrase: '# ASSISTANT_BASE_URL=' },
  { id: 'M25b', file: '.env.example', phrase: 'unset to keep the legacy/default provider' },
];

for (const entry of BANNED) {
  test(`docs claims: ${entry.id} wording is gone from ${entry.file}`, () => {
    const text = read(entry.file);
    assert.equal(text.includes(entry.phrase), false,
      `${entry.file} still states the corrected ${entry.id} claim: "${entry.phrase}"`);
  });
}

for (const entry of REQUIRED) {
  test(`docs claims: ${entry.id} wording is present in ${entry.file}`, () => {
    const text = read(entry.file);
    assert.equal(text.includes(entry.phrase), true,
      `${entry.file} does not state the corrected ${entry.id} claim: "${entry.phrase}"`);
  });
}

test('docs claims: the optional assistant endpoint stays commented out', () => {
  // `assistantProviderConfig()` distinguishes absent from explicitly empty: an
  // empty endpoint clears the provider key and drops the legacy default, while an
  // omitted variable keeps it. The template must not ship an active empty line.
  const active = read('.env.example').split('\n')
    .filter(line => /^\s*ASSISTANT_BASE_URL=/.test(line));
  assert.deepEqual(active, [], `.env.example sets an active ASSISTANT_BASE_URL line: ${active.join(', ')}`);
});

test('docs claims: the M4 paragraph keeps the exception instead of ending on the exclusion', () => {
  // The sentence "offline copies include metadata, not the binary files" is true
  // only with its queued-attachment exception. Ending the paragraph on the
  // exclusion was the mismatch; the exclusion alone is not banned, the missing
  // exception is.
  const endings = [
    { file: 'amministrazione/privacy-responsabilita.md', pattern: /\*\*non\*\* i relativi file binari\.\s*\n/ },
    { file: 'en/amministrazione/privacy-responsabilita.md', pattern: /\*\*not\*\* the attached binary files\.\s*\n/ },
  ];
  for (const { file, pattern } of endings) {
    assert.equal(pattern.test(read(file)), false,
      `${file} ends the M4 sentence on the exclusion, without the queued-attachment exception`);
  }
});

test('docs claims: every IT page has an EN counterpart with the same structure', () => {
  const headings = text => text.split('\n').filter(line => /^#{2,4} \S/.test(line)).length;
  const tableRows = text => text.split('\n').filter(line => /^\|/.test(line)).length;
  for (const pair of PAIRS) {
    const it = read(pair.it);
    const en = read(pair.en);
    assert.equal(headings(it), headings(en),
      `${pair.name}: IT and EN have a different number of headings (${headings(it)} vs ${headings(en)})`);
    assert.equal(tableRows(it), tableRows(en),
      `${pair.name}: IT and EN have a different number of table rows (${tableRows(it)} vs ${tableRows(en)})`);
  }
});

test('docs claims: the corrected pages carry no address outside a reserved domain', () => {
  // The notice pages legitimately carry the demo contact published by the
  // controller; these pages must not gain one. Reserved domains cannot receive
  // mail, so a placeholder there is not personal data.
  const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  for (const file of [
    'amministrazione/privacy-checklist.md',
    'en/amministrazione/privacy-checklist.md',
    'amministrazione/privacy-responsabilita.md',
    'en/amministrazione/privacy-responsabilita.md',
    'amministrazione/inventario-trattamenti.md',
    'en/amministrazione/inventario-trattamenti.md',
    'guida/accesso.mdx',
    'en/guida/accesso.mdx',
    'README.md',
    '.env.example',
  ]) {
    for (const address of read(file).match(mail) ?? []) {
      assert.match(address, /@(?:(?:[A-Za-z0-9-]+\.)*invalid|example\.(?:com|net|org))$/,
        `${file} contains a non-placeholder address`);
    }
  }
});

test('docs claims: the demo notice pages keep only the addresses they already published', () => {
  // Baseline recorded at the H5 documentation pass. The controller's address is
  // intentionally not written here: the count is the control, so adding or
  // removing one address fails without this file holding personal data.
  const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const baseline = {
    'amministrazione/privacy-demo-informativa.md': 4,
    'en/amministrazione/privacy-demo-informativa.md': 4,
    'amministrazione/privacy-demo-diritti.md': 1,
    'en/amministrazione/privacy-demo-diritti.md': 1,
  };
  for (const [file, count] of Object.entries(baseline)) {
    assert.equal((read(file).match(mail) ?? []).length, count,
      `${file} publishes a different number of email addresses than the recorded baseline`);
  }
});

test('docs claims: this test file itself holds no personal data', () => {
  // A guard on the guard: the fixture strings must stay synthetic.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  for (const address of source.match(mail) ?? []) {
    assert.match(address, /@example\.(?:com|invalid)$/,
      'docs-privacy-claims.test.mjs must use reserved-domain placeholders only');
  }
});
