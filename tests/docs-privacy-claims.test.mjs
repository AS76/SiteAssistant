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
//
// Material statements also carry a stable `claim:` identifier as an HTML comment in
// both languages. The parity rule is exercised on synthetic pages below, so the
// check that guards the manual is itself tested without reading it.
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

// Stable identifiers for the material privacy statements, written as an HTML
// comment next to the sentence they describe. An HTML comment survives the Astro
// Markdown pipeline without becoming visible text, so the same page can be read
// by a person and checked by a test. The identifier is identical in IT and EN: a
// claim that drifts in one language, or that loses its counterpart, fails below.
const CLAIMS = [
  // Signing out with queued changes quarantines them on the device under a
  // bounded 30-day lease: they are recovered or explicitly discarded after a
  // new sign-in of the same account, and expiry only runs when the app reopens
  // the offline store on the device.
  {
    id: 'claim:storage-quarantine',
    it: 'amministrazione/privacy-checklist.md',
    en: 'en/amministrazione/privacy-checklist.md',
    itText: 'le mette in quarantena sul dispositivo',
    enText: 'it quarantines them on the device',
  },
  // The queued attachment Blob is the one binary file the PWA keeps, during
  // quarantine included, with no local encryption.
  {
    id: 'claim:queued-blobs',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'Fa eccezione un allegato caricato offline e non ancora sincronizzato',
    enText: 'The exception is an attachment uploaded offline and not yet synchronised',
  },
  // Per-site switch (off by default) plus the instance kill switch; no per-user
  // switch, and the key is not the only way to disable the assistant.
  {
    id: 'claim:per-site-ai',
    it: 'amministrazione/privacy-checklist.md',
    en: 'en/amministrazione/privacy-checklist.md',
    itText: 'non esiste un interruttore per singolo utente',
    enText: 'there is no per-user switch',
  },
  // The geocoder has no automatic fallback between providers, in either
  // direction, and an error is not forwarded to another service.
  {
    id: 'claim:geocoding-no-fallback',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'Un errore o un risultato vuoto non viene inoltrato a un altro servizio',
    enText: 'An error or an empty result is not passed to another service',
  },
  // Acknowledgement history is append-only and covers activation and, for a
  // substantial/unclassified change, existing users confirming the current version.
  {
    id: 'claim:notice-ack',
    it: 'amministrazione/privacy-demo-informativa.md',
    en: 'en/amministrazione/privacy-demo-informativa.md',
    itText: 'include versione e canale dell\'informativa mostrata',
    enText: 'records version, date/time, user and channel',
  },
  // Change classification is operator/controller policy, enforced fail-closed on
  // the server; new_consent stays separate from notice acknowledgement.
  {
    id: 'claim:notice-reack',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'La classe è una politica proposta dall\'operatore o dal titolare',
    enText: 'The class is a policy proposed by the operator or controller',
  },
  // Separate, specific, revocable consent for new_consent: operator-declared
  // bounded metadata that fails closed, append-only evidence and an explicit
  // revoke path; not a generic acknowledgement and not a legal approval.
  {
    id: 'claim:notice-consent',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'Richiede un consenso separato, specifico e revocabile',
    enText: 'It needs separate, specific, revocable consent',
  },
  // The 503 page is neutral: missing field names stay in the internal validation.
  {
    id: 'claim:notice-503-neutral',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'I nomi dei campi mancanti restano nella validazione interna e non vengono mostrati ai visitatori',
    enText: 'Missing field names remain in the internal validation and are not shown to visitors',
  },
  // Reversible marker on user accounts only, with real authority effects,
  // preserving data, and explicit non-coverage of non-account people.
  {
    id: 'claim:account-restriction',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'La limitazione dell\'account è un marker reversibile sul singolo account utente',
    enText: 'Account restriction is a reversible marker on a single user account',
  },
  // Inactive demo accounts are disabled by a manual operator procedure; nothing
  // is scheduled and nothing is deleted.
  {
    id: 'claim:demo-retention-manual',
    it: 'amministrazione/privacy-demo-informativa.md',
    en: 'en/amministrazione/privacy-demo-informativa.md',
    itText: 'possono essere disattivati dalla procedura di conservazione',
    enText: 'can be disabled by the retention procedure',
  },
  // M6-D1: publishing only code does not make the maintainer the controller,
  // processor or DPO of independent installations' data.
  {
    id: 'claim:maintainer-not-controller',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'il maintainer che distribuisce soltanto codice non è titolare, responsabile del trattamento né DPO',
    enText: 'the maintainer who distributes only code is not a controller, processor or DPO',
  },
  // M6-D1: the controller's privacy contact is distinct from the technical,
  // product and security contact.
  {
    id: 'claim:privacy-contact-separate',
    it: 'amministrazione/privacy-responsabilita.md',
    en: 'en/amministrazione/privacy-responsabilita.md',
    itText: 'Il contatto privacy del titolare è separato dal contatto tecnico, di prodotto e di sicurezza',
    enText: 'The controller\'s privacy contact is separate from the technical, product and security contact',
  },
];

// A claim marker is an HTML comment that starts with `claim:`; anything after the
// identifier is a note for the reader of the source and is ignored.
const claimMarkers = text => [...text.matchAll(/<!--\s*(claim:[a-z0-9-]+)\b[^>]*-->/g)].map(match => match[1]);

// Pure over `{ name, it, en }` page objects, so the same rule that guards the
// manual can be exercised on a synthetic pair without touching the checkout.
// Returns a list of human-readable problems; an empty list means the pair holds.
function claimParity(pages) {
  const problems = [];
  const owners = new Map();
  for (const page of pages) {
    for (const [language, text] of [['it', page.it], ['en', page.en]]) {
      const ids = claimMarkers(text);
      const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
      if (duplicates.length) problems.push(`${page.name} (${language}): claim id repeated: ${duplicates.join(', ')}`);
      // A marker must be the only place the identifier is written: prose that
      // names a claim id would render on the public page.
      const written = (text.match(/claim:/g) ?? []).length;
      if (written !== ids.length) {
        problems.push(`${page.name} (${language}): claim id outside a comment (${written} occurrences, ${ids.length} comments)`);
      }
      for (const id of new Set(ids)) {
        const previous = owners.get(id);
        if (previous && previous !== page.name) problems.push(`${id} is used by two pages: ${previous} and ${page.name}`);
        owners.set(id, page.name);
      }
    }
    const it = [...new Set(claimMarkers(page.it))].sort();
    const en = [...new Set(claimMarkers(page.en))].sort();
    if (it.join('|') !== en.join('|')) {
      problems.push(`${page.name}: IT claim ids [${it.join(', ')}] do not match EN claim ids [${en.join(', ')}]`);
    }
  }
  return problems;
}

// The IT/EN pairs corrected by the H5 documentation pass.
const PAIRS = [
  { name: 'privacy-checklist', it: 'amministrazione/privacy-checklist.md', en: 'en/amministrazione/privacy-checklist.md' },
  { name: 'privacy-responsabilita', it: 'amministrazione/privacy-responsabilita.md', en: 'en/amministrazione/privacy-responsabilita.md' },
  { name: 'privacy-demo-informativa', it: 'amministrazione/privacy-demo-informativa.md', en: 'en/amministrazione/privacy-demo-informativa.md' },
  { name: 'privacy-demo-diritti', it: 'amministrazione/privacy-demo-diritti.md', en: 'en/amministrazione/privacy-demo-diritti.md' },
  { name: 'inventario-trattamenti', it: 'amministrazione/inventario-trattamenti.md', en: 'en/amministrazione/inventario-trattamenti.md' },
  { name: 'accesso', it: 'guida/accesso.mdx', en: 'en/guida/accesso.mdx' },
  { name: 'titolare-privacy-templates', it: 'docs-site/templates/titolare-privacy.md', en: 'docs-site/templates/titolare-privacy.en.md' },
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

  // M3: address search was described as falling back between providers, or as
  // active by default / activated by the Google key alone.
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'può ricorrervi anche dopo un tentativo con Google Maps' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'may fall back to it after a Google Maps lookup' },
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'usa per impostazione predefinita **Nominatim**' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'address search uses **Nominatim** by default' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'può ricorrere a Nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'may fall back to Nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non offre un interruttore applicativo dedicato' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'no dedicated application switch' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'interroga per impostazione predefinita il servizio pubblico' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'usa Google solo con la chiave, altrimenti resta Nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Google se `GOOGLE_MAPS_API_KEY` è impostata, altrimenti Nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'queries the public **Nominatim** service (OpenStreetMap data) by default' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'uses Google only with the key, otherwise Nominatim is used' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Google when `GOOGLE_MAPS_API_KEY` is set, otherwise Nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'with no fallback to Nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'senza ripiego su Nominatim' },
  { id: 'M3', file: 'README.md', phrase: 'Google if `GOOGLE_MAPS_API_KEY` is set, otherwise Nominatim' },
  { id: 'M3', file: 'README.md', phrase: 'Address search keeps its current default' },
  { id: 'M3', file: '.env.example', phrase: 'unset keeps the current default' },
  { id: 'M3', file: 'docs/privacy-preflight.md', phrase: 'Address search is configured by default' },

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

  // M13: passkey enrollment and deletion were described without the password
  // confirmation, and deletion did not distinguish passkey sessions from
  // password sessions.
  { id: 'M13', file: 'guida/accesso.mdx', phrase: 'Premi **Aggiungi passkey** e conferma la finestra che apre il browser.' },
  { id: 'M13', file: 'guida/accesso.mdx', phrase: 'toglie la passkey dopo una conferma, e con lei le sessioni aperte con quella passkey' },
  { id: 'M13', file: 'en/guida/accesso.mdx', phrase: 'Press **Add passkey** and confirm the window the browser opens.' },
  { id: 'M13', file: 'en/guida/accesso.mdx', phrase: 'removes the passkey after a confirmation, and with it the sessions opened with that passkey' },

  // M4b: quarantine was described as a removal of the queued attachment.
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fino alla sincronizzazione, allo scarto o alla quarantena' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'until it is synchronised, discarded or quarantined' },

  // T8b: the bounded quarantine lease replaced the statement that quarantined
  // work never expires. Both wordings would now contradict the code.
  { id: 'T8b', file: 'amministrazione/privacy-checklist.md', phrase: 'non c\'è una scadenza automatica' },
  { id: 'T8b', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no automatic expiry' },
  { id: 'T8b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Nessuna scadenza automatica' },
  { id: 'T8b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'No automatic expiry' },

  // M25b: an empty endpoint breaks the legacy default only when it is set empty.
  { id: 'M25b', file: '.env.example', phrase: '\nASSISTANT_BASE_URL=' },

  // M9: authentication events were described as never deleted.
  { id: 'M9', file: 'amministrazione/privacy-responsabilita.md', phrase: 'restano append-only e non vengono mai eliminati' },
  { id: 'M9', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'remain append-only and are never deleted' },

  // M8: the 503 page was described as listing the missing fields.
  { id: 'M8', file: 'docs/privacy-notice-states.md', phrase: 'listing which required fields are missing (names only, never values)' },

  // Stale baseline stamps: the pages used to pin a commit SHA that goes stale on
  // the next code change. They now point at the test that re-verifies them.
  { id: 'stamp', file: 'amministrazione/privacy-checklist.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/privacy-checklist.md', phrase: '219683a1' },
  { id: 'stamp', file: 'amministrazione/privacy-responsabilita.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/privacy-responsabilita.md', phrase: '219683a1' },
  { id: 'stamp', file: 'amministrazione/inventario-trattamenti.md', phrase: '219683a1' },
  { id: 'stamp', file: 'en/amministrazione/inventario-trattamenti.md', phrase: '219683a1' },

  // A commit stamp is stale by construction: the pages point at the test that
  // re-verifies the statements instead. `95f5debf` was the H5 baseline and must
  // not come back as a "technical reference" in any of the three pages.
  { id: 'stamp', file: 'amministrazione/privacy-checklist.md', phrase: '95f5debf' },
  { id: 'stamp', file: 'en/amministrazione/privacy-checklist.md', phrase: '95f5debf' },
  { id: 'stamp', file: 'amministrazione/privacy-responsabilita.md', phrase: '95f5debf' },
  { id: 'stamp', file: 'en/amministrazione/privacy-responsabilita.md', phrase: '95f5debf' },
  { id: 'stamp', file: 'amministrazione/inventario-trattamenti.md', phrase: '95f5debf' },
  { id: 'stamp', file: 'en/amministrazione/inventario-trattamenti.md', phrase: '95f5debf' },

  // M7b: re-acknowledgement is enforced only for substantial or unclassified
  // changes, not on every change (editorial and non_substantial do not block).
  { id: 'M7b', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'richiede una nuova presa visione a ogni modifica' },
  { id: 'M7b', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'requires a new acknowledgement on every change' },

  // M8b: the 503 page does not enumerate the missing fields in either language.
  { id: 'M8b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'elenca i campi mancanti' },
  { id: 'M8b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'lists the missing fields' },

  // M12b: nothing is deleted when the 30-day rule disables an inactive demo
  // account; the retention procedure only counts deletion candidates.
  { id: 'M12b', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'vengono cancellati dopo 30 giorni' },
  { id: 'M12b', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'are deleted after 30 days' },

  // M6-D1: the manual pages and the README must not describe a public evaluation
  // service or a public demo as if the project operated one, and must not claim
  // that a hosted demo was retired: a hosted demo, where an operator runs one,
  // belongs to that operator.
  { id: 'M6', file: 'README.md', phrase: 'Public promotion of the hosted evaluation environment is paused' },
  { id: 'M6', file: 'README.md', phrase: 'The hosted demo has been retired' },
  { id: 'M6', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La demo pubblica deve essere utilizzata soltanto con dati sintetici' },
  { id: 'M6', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Use the public demo only with synthetic, non-confidential data.' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'Non caricare dati personali o contrattuali reali nella demo pubblica.' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'Do not upload real personal or confidential information to the public demo.' },
  { id: 'M6', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La demo ospitata è stata ritirata' },
  { id: 'M6', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'The hosted demo has been retired' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'La demo ospitata è stata ritirata' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'The hosted demo has been retired' },

  // M6-D1: storage on the controller's behalf is processing; human access is
  // not the condition for the processor role or the Art. 28 agreement.
  { id: 'M6-D1', file: 'amministrazione/privacy-responsabilita.md', phrase: 'solo se accede davvero ai dati' },
  { id: 'M6-D1', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'only if it actually accesses data' },
];

// The corrected wording, in both languages. A missing phrase means one language
// drifted, or the correction was reverted.
const REQUIRED = [
  // M1: queued changes are quarantined, the device is locked, and the
  // quarantine is bounded by the T8b 30-day lease with an explicit discard.
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'le mette in quarantena sul dispositivo' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'si recuperano o si scartano solo dopo un nuovo accesso con lo stesso account' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'La quarantena dura al massimo 30 giorni' },
  { id: 'M1', file: 'amministrazione/privacy-checklist.md', phrase: 'La revoca della sessione sul server viene inviata al ritorno della connessione' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'it quarantines them on the device' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'The quarantine lasts at most 30 days' },
  { id: 'M1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'Server session revocation is sent when the connection returns' },

  // M2: instance kill switch, per-site default-off switch, no per-user switch.
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'disattivato per impostazione predefinita, che l\'amministratore del cantiere può cambiare' },
  { id: 'M2', file: 'amministrazione/privacy-checklist.md', phrase: 'non esiste un interruttore per singolo utente' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'its own assistant switch, off by default, which its owner can change' },
  { id: 'M2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no per-user switch' },

  // M3: address search is off by default, a key alone never activates it,
  // explicit google without a key fails closed, and there is no fallback.
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'disattivata per impostazione predefinita' },
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'la sola `GOOGLE_MAPS_API_KEY` non attiva nulla' },
  { id: 'M3', file: 'amministrazione/privacy-checklist.md', phrase: 'non c\'è un ripiego automatico da un servizio all\'altro' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'address search is disabled by default' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: '`GOOGLE_MAPS_API_KEY` alone does not activate anything' },
  { id: 'M3', file: 'en/amministrazione/privacy-checklist.md', phrase: 'there is no automatic fallback between the two' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'disattivata per impostazione predefinita' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'la sola chiave `GOOGLE_MAPS_API_KEY` non attiva nulla' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=nominatim' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Un errore o un risultato vuoto non viene inoltrato a un altro servizio' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non c\'è ripiego automatico tra Nominatim e Google Maps' },
  { id: 'M3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fallisce chiuso come `off`' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'disabled by default' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: '`GOOGLE_MAPS_API_KEY` alone does not activate anything' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=nominatim' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'there is no automatic fallback between Nominatim and Google Maps' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'fails closed as `off`' },
  { id: 'M3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'is not passed to another service' },
  { id: 'M3', file: 'README.md', phrase: 'Address search is off by default' },
  { id: 'M3', file: '.env.example', phrase: 'Address search is off by default' },
  { id: 'M3', file: 'docs/privacy-preflight.md', phrase: 'Address search is off by default' },

  // M4: the queued attachment Blob is the one local file the PWA keeps.
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Fa eccezione un allegato caricato offline e non ancora sincronizzato' },
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'IndexedDB' },
  { id: 'M4', file: 'amministrazione/privacy-responsabilita.md', phrase: 'senza cifratura locale' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'The exception is an attachment uploaded offline and not yet synchronised' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'IndexedDB' },
  { id: 'M4', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'with no local encryption' },

  // M4b: quarantine keeps the queued operation and its attachment on the
  // device; only synchronisation, an explicit discard or the 30-day lease
  // expiry removes them.
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'anche durante la quarantena' },
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La quarantena non rimuove l\'operazione accodata né il suo allegato' },
  { id: 'M4b', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fino alla sincronizzazione, allo scarto esplicito o alla scadenza della quarantena' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'during quarantine as well' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Quarantine does not remove the queued operation or its attachment' },
  { id: 'M4b', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'until synchronisation, explicit discard or quarantine expiry' },

  // M7: existing users can re-acknowledge a substantial/unclassified version;
  // editorial and non-substantial changes do not block, new_consent is separate.
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'Anche per gli account già esistenti il software registra la presa visione' },
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'include versione e canale dell\'informativa mostrata' },
  { id: 'M7', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'new_consent' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'Existing accounts too can acknowledge a new version of the notice' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'records version, date/time, user and channel' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'new_consent' },
  { id: 'M7', file: 'amministrazione/privacy-demo-diritti.md', phrase: 'quando la classe dichiarata dal gestore è `substantial`' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-diritti.md', phrase: 'when the operator-declared class is `substantial`' },
  { id: 'M7', file: 'amministrazione/privacy-demo-diritti.md', phrase: 'new_consent' },
  { id: 'M7', file: 'en/amministrazione/privacy-demo-diritti.md', phrase: 'new_consent' },

  // M7c: classification is operator policy, fails closed, blocks domain APIs on
  // substantial changes, keeps security continuity and keeps consent separate.
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La classe è una politica proposta dall\'operatore o dal titolare' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non un\'approvazione legale né una dichiarazione di conformità' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'fallisce chiuso' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'PRIVACY_CONSENT_REQUIRED' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non è aggirabile offline' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Restano disponibili login, logout, sessione' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'tabelle append-only' },
  { id: 'M7c', file: 'amministrazione/privacy-responsabilita.md', phrase: 'La presa visione non cambia ruoli, cantieri o dati' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'The class is a policy proposed by the operator or controller' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'not a legal approval or a declaration of compliance' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'fails closed' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'PRIVACY_CONSENT_REQUIRED' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'cannot be bypassed offline' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Sign-in, sign-out, session' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'append-only tables' },
  { id: 'M7c', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'Acknowledging changes no roles, sites or data' },
  { id: 'M7c', file: 'amministrazione/privacy-checklist.md', phrase: 'Informativa versionata e prese visione' },
  { id: 'M7c', file: 'en/amministrazione/privacy-checklist.md', phrase: 'Versioned notice and acknowledgements' },
  { id: 'M7c', file: 'guida/assistente-ai.mdx', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },
  { id: 'M7c', file: 'en/guida/assistente-ai.mdx', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },
  { id: 'M7c', file: 'docs/privacy-preflight.md', phrase: 'Notice change classification and re-acknowledgement' },
  { id: 'M7c', file: 'README.md', phrase: 'notice.changeClass' },
  { id: 'M7c', file: 'riferimento/api.md', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },
  { id: 'M7c', file: 'en/riferimento/api.md', phrase: 'PRIVACY_NOTICE_REACK_REQUIRED' },

  // M7d/H3-3c: separate, specific, revocable consent for new_consent, bounded
  // operator metadata, append-only evidence and no legal or compliance claim.
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Richiede un consenso separato, specifico e revocabile' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'notice.consent' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: '503 PRIVACY_CONSENT_UNAVAILABLE' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non un\'approvazione legale' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non inventa testo legale' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'amministrazione/privacy-responsabilita.md', phrase: 'privacy_consent_events' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'It needs separate, specific, revocable consent' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'notice.consent' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: '503 PRIVACY_CONSENT_UNAVAILABLE' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'not a legal approval' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'does not invent legal wording or claim compliance' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'privacy_consent_events' },
  { id: 'M7d', file: 'amministrazione/privacy-checklist.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'amministrazione/privacy-checklist.md', phrase: 'notice.consent' },
  { id: 'M7d', file: 'en/amministrazione/privacy-checklist.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'en/amministrazione/privacy-checklist.md', phrase: 'notice.consent' },
  { id: 'M7d', file: 'README.md', phrase: 'notice.consent: { version, purpose, summary? }' },
  { id: 'M7d', file: 'README.md', phrase: 'operator/controller policy, not legal approval or a compliance claim' },
  { id: 'M7d', file: 'README.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'README.md', phrase: 'privacy_consent_events' },
  { id: 'M7d', file: 'docs/privacy-preflight.md', phrase: 'It uses a separate, specific and' },
  { id: 'M7d', file: 'docs/privacy-preflight.md', phrase: 'notice.consent' },
  { id: 'M7d', file: 'docs/privacy-preflight.md', phrase: 'privacy_consent_events' },
  { id: 'M7d', file: 'riferimento/api.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'riferimento/api.md', phrase: 'privacy_consent_events' },
  { id: 'M7d', file: 'en/riferimento/api.md', phrase: 'POST /api/privacy/consent' },
  { id: 'M7d', file: 'en/riferimento/api.md', phrase: 'privacy_consent_events' },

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

  // M15: 7-day absolute session, 12-hour server-side idle timeout and Secure
  // only on a production installation.
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'La sessione dura al massimo **7 giorni**' },
  { id: 'M15', file: 'guida/accesso.mdx', phrase: '**12 ore senza attività autenticata**' },
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'Il controllo di inattività avviene sul server' },
  { id: 'M15', file: 'guida/accesso.mdx', phrase: 'Su un\'installazione in produzione (`NODE_ENV=production`) il cookie è marcato `Secure`' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'A session lasts at most **7 days**' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: '**12 hours without authenticated activity**' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'The inactivity check runs on the server' },
  { id: 'M15', file: 'en/guida/accesso.mdx', phrase: 'On a production installation (`NODE_ENV=production`) the cookie is marked `Secure`' },

  // M16: registration is closed by default, not impossible.
  { id: 'M16', file: 'guida/accesso.mdx', phrase: 'Per impostazione predefinita non esiste una registrazione pubblica' },
  { id: 'M16', file: 'en/guida/accesso.mdx', phrase: 'By default there is no public registration' },

  // M13: passkey enrollment and deletion need password confirmation valid for
  // five minutes; deletion closes only sessions opened with that passkey.
  { id: 'M13', file: 'guida/accesso.mdx', phrase: 'Per registrare la passkey devi confermare la password; la conferma vale **5 minuti**. Conferma anche la finestra che apre il browser.' },
  { id: 'M13', file: 'guida/accesso.mdx', phrase: 'richiede di confermare la password (la conferma vale **5 minuti**) e toglie la passkey. Chiude le sessioni aperte con quella passkey; le sessioni aperte con la password restano attive.' },
  { id: 'M13', file: 'en/guida/accesso.mdx', phrase: 'To register the passkey you must confirm your password; the confirmation is valid for **5 minutes**. Also confirm the window the browser opens.' },
  { id: 'M13', file: 'en/guida/accesso.mdx', phrase: 'requires you to confirm your password (the confirmation is valid for **5 minutes**) and removes the passkey. It closes the sessions opened with that passkey; sessions opened with the password stay active.' },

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
  { id: 'M22', file: 'amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=off' },
  { id: 'M22', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'GEOCODE_PROVIDER=off' },
  { id: 'M22', file: 'amministrazione/privacy-checklist.md', phrase: 'GEOCODE_PROVIDER=off' },
  { id: 'M22', file: 'en/amministrazione/privacy-checklist.md', phrase: 'GEOCODE_PROVIDER=off' },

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

  // T6-D1/D2/D3: reset delivery is post-commit and explicitly not guaranteed,
  // outcome detail stays bounded, cooldown is configurable, and limits are local.
  { id: 'T6-D1', file: '.env.example', phrase: 'PASSWORD_RESET_COOLDOWN_SECONDS=60' },
  { id: 'T6-D1', file: 'README.md', phrase: 'password_reset.delivery_unknown' },
  { id: 'T6-D1', file: 'README.md', phrase: 'there is no retry daemon or durable outbox' },
  { id: 'T6-D1', file: 'riferimento/api.md', phrase: 'password_reset.delivery_failed' },
  { id: 'T6-D1', file: 'riferimento/api.md', phrase: 'non esistono retry automatici o outbox durevole' },
  { id: 'T6-D1', file: 'en/riferimento/api.md', phrase: 'password_reset.delivery_unknown' },
  { id: 'T6-D1', file: 'en/riferimento/api.md', phrase: 'there is no automatic retry or durable outbox' },
  { id: 'T6-D3', file: 'amministrazione/privacy-responsabilita.md', phrase: 'PASSWORD_RESET_COOLDOWN_SECONDS' },
  { id: 'T6-D3', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'PASSWORD_RESET_COOLDOWN_SECONDS' },
  { id: 'T6-D2', file: 'amministrazione/privacy-responsabilita.md', phrase: 'per processo Node' },
  { id: 'T6-D2', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'per Node process' },
  { id: 'T6-D2', file: 'amministrazione/privacy-checklist.md', phrase: 'reverse proxy esterno' },
  { id: 'T6-D2', file: 'en/amministrazione/privacy-checklist.md', phrase: 'external reverse-proxy limits' },

  // stamp: the verification anchor is the docs claims test, not a commit SHA.
  { id: 'stamp', file: 'amministrazione/privacy-checklist.md', phrase: 'tests/docs-privacy-claims.test.mjs' },
  { id: 'stamp', file: 'en/amministrazione/privacy-checklist.md', phrase: 'tests/docs-privacy-claims.test.mjs' },
  { id: 'stamp', file: 'amministrazione/privacy-responsabilita.md', phrase: 'tests/docs-privacy-claims.test.mjs' },
  { id: 'stamp', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'tests/docs-privacy-claims.test.mjs' },
  { id: 'stamp', file: 'amministrazione/inventario-trattamenti.md', phrase: 'tests/docs-privacy-claims.test.mjs' },
  { id: 'stamp', file: 'en/amministrazione/inventario-trattamenti.md', phrase: 'tests/docs-privacy-claims.test.mjs' },

  // Hosting, mail and AI facts (Lex §7 item 9) are operator statements, not
  // repository facts; the label stays until H5.1 supplies confirmed wording.
  { id: 'M9b', file: 'amministrazione/privacy-demo-informativa.md', phrase: 'Dichiarazioni del gestore (sezioni 4 e 5)' },
  { id: 'M9b', file: 'en/amministrazione/privacy-demo-informativa.md', phrase: 'Operator statements (sections 4 and 5)' },

  // M2 (responsabilita): the section names both switches and the per-user absence.
  { id: 'M2', file: 'amministrazione/privacy-responsabilita.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'ASSISTANT_INSTANCE_DISABLED=1' },
  { id: 'M2', file: 'amministrazione/privacy-responsabilita.md', phrase: 'non esiste un interruttore per singolo utente' },
  { id: 'M2', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'there is no per-user switch' },

  // M6-D1: no public environment by default and no retirement claim in the
  // manual pages and the README, separated maintainer/controller roles and a
  // privacy contact distinct from the technical/product/security contact.
  { id: 'M6', file: 'README.md', phrase: 'The project neither promises nor operates a public evaluation environment by default' },
  { id: 'M6', file: 'README.md', phrase: 'is operated by whoever makes it available and accepts only synthetic data' },
  { id: 'M6', file: 'README.md', phrase: 'not a controller, processor or DPO' },
  { id: 'M6', file: 'README.md', phrase: 'docs-site/templates/titolare-privacy.md' },
  { id: 'M6', file: 'README.md', phrase: 'docs-site/templates/titolare-privacy.en.md' },
  { id: 'M6', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Il progetto non promette né gestisce un ambiente pubblico per impostazione predefinita' },
  { id: 'M6', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'The project neither promises nor operates a public environment by default' },
  { id: 'M6', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Il DPO si indica solo se realmente nominato' },
  { id: 'M6', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'A DPO is named only if genuinely appointed' },
  { id: 'M6', file: 'amministrazione/privacy-responsabilita.md', phrase: 'Nessun modello va pubblicato finché contiene celle `controller_to_confirm`' },
  { id: 'M6', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'No template may be published while unresolved `controller_to_confirm` cells remain' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'Il progetto non promette né gestisce un ambiente pubblico per impostazione predefinita' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'The project neither promises nor operates a public environment by default' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'assenza di celle `controller_to_confirm` nel testo pubblicato' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'absence of `controller_to_confirm` cells in the published text' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'separazione tra contatto privacy del titolare e contatto tecnico/prodotto/sicurezza' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'separation between the controller\'s privacy contact and the technical/product/security contact' },
  { id: 'M6', file: 'amministrazione/privacy-checklist.md', phrase: 'docs-site/templates/titolare-privacy.md' },
  { id: 'M6', file: 'en/amministrazione/privacy-checklist.md', phrase: 'docs-site/templates/titolare-privacy.en.md' },

  // M6-D1: storage on the controller's behalf counts as processing, in IT and EN.
  { id: 'M6-D1', file: 'amministrazione/privacy-responsabilita.md', phrase: 'anche soltanto conservandoli' },
  { id: 'M6-D1', file: 'en/amministrazione/privacy-responsabilita.md', phrase: 'including merely storing it' },
  { id: 'M6-D1', file: 'amministrazione/privacy-checklist.md', phrase: 'anche soltanto conservandoli' },
  { id: 'M6-D1', file: 'en/amministrazione/privacy-checklist.md', phrase: 'including merely storing it' },
  { id: 'M6-D1', file: 'docs-site/templates/titolare-privacy.md', phrase: 'anche soltanto conservandoli' },
  { id: 'M6-D1', file: 'docs-site/templates/titolare-privacy.en.md', phrase: 'including merely storing it' },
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

// Only the pages that carry at least one claim marker are checked for parity; the
// remaining pairs are covered by the structure and wording tests above.
const CLAIM_PAGES = (() => {
  const pages = new Map();
  for (const claim of CLAIMS) {
    for (const file of [claim.it, claim.en]) {
      const name = file.replace(/^en\//, '');
      const page = pages.get(name) ?? { name };
      page[file.startsWith('en/') ? 'en' : 'it'] = read(file);
      pages.set(name, page);
    }
  }
  return [...pages.values()];
})();

test('docs claims: every claim id appears in both languages of its page', () => {
  for (const claim of CLAIMS) {
    for (const [language, file] of [['it', claim.it], ['en', claim.en]]) {
      assert.equal(claimMarkers(read(file)).includes(claim.id), true,
        `${file} (${language}) does not carry the marker ${claim.id}`);
    }
  }
  assert.deepEqual(claimParity(CLAIM_PAGES), [],
    'the claim ids of the manual are not paired between IT and EN');
});

test('docs claims: every claim id sits next to the statement it describes', () => {
  // A marker separated from its sentence by other paragraphs would survive a
  // rewrite that changes the meaning, so the two must stay within a few lines.
  const WINDOW = 12;
  for (const claim of CLAIMS) {
    for (const [language, file, statement] of [['it', claim.it, claim.itText], ['en', claim.en, claim.enText]]) {
      const lines = read(file).split('\n');
      const marker = lines.findIndex(line => claimMarkers(line).includes(claim.id));
      const sentence = lines.findIndex(line => line.includes(statement));
      assert.notEqual(marker, -1, `${file} (${language}) has no ${claim.id} marker`);
      assert.notEqual(sentence, -1, `${file} (${language}) does not state "${statement}"`);
      assert.ok(Math.abs(marker - sentence) <= WINDOW,
        `${file} (${language}): ${claim.id} is ${Math.abs(marker - sentence)} lines from its statement`);
    }
  }
});

test('docs claims: the claim-id rule rejects a mismatched or duplicate id', () => {
  // Synthetic pages, so the rule itself is tested: an id that exists in IT only,
  // the same id twice in one language, an id spread over two pages, and an id
  // written in prose instead of inside a comment. None of these pages is read
  // from the checkout.
  const paired = [{ name: 'synthetic', it: '<!-- claim:synthetic -->\nTesto.', en: '<!-- claim:synthetic -->\nText.' }];
  assert.deepEqual(claimParity(paired), [], 'a correctly paired synthetic page must pass');

  const unpaired = [{ name: 'synthetic', it: '<!-- claim:synthetic -->\nTesto.', en: 'Text.' }];
  assert.notDeepEqual(claimParity(unpaired), [], 'an IT-only claim id must fail');

  const reversed = [{ name: 'synthetic', it: 'Testo.', en: '<!-- claim:synthetic -->\nText.' }];
  assert.notDeepEqual(claimParity(reversed), [], 'an EN-only claim id must fail');

  const duplicated = [{
    name: 'synthetic',
    it: '<!-- claim:synthetic -->\n<!-- claim:synthetic -->\nTesto.',
    en: '<!-- claim:synthetic -->\nText.',
  }];
  assert.notDeepEqual(claimParity(duplicated), [], 'a repeated claim id must fail');

  const shared = [
    { name: 'first', it: '<!-- claim:synthetic -->\nTesto.', en: '<!-- claim:synthetic -->\nText.' },
    { name: 'second', it: '<!-- claim:synthetic -->\nTesto.', en: '<!-- claim:synthetic -->\nText.' },
  ];
  assert.notDeepEqual(claimParity(shared), [], 'one claim id over two pages must fail');

  const inProse = [{ name: 'synthetic', it: 'claim:synthetic\nTesto.', en: '<!-- claim:synthetic -->\nText.' }];
  assert.notDeepEqual(claimParity(inProse), [], 'a claim id written in prose must fail');
});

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

test('docs claims: the M6 controller templates stay unpublished placeholders', () => {
  const files = {
    it: 'docs-site/templates/titolare-privacy.md',
    en: 'docs-site/templates/titolare-privacy.en.md',
  };
  const sidebar = readFileSync(`${root}docs-site/astro.config.mjs`, 'utf8');
  assert.equal(sidebar.includes('titolare-privacy'), false,
    'the controller privacy templates must stay outside the published sidebar');
  const mail = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const demoNotice = read('amministrazione/privacy-demo-informativa.md');
  const demoDomains = new Set((demoNotice.match(mail) ?? [])
    .map(address => address.split('@')[1].toLowerCase()));
  assert.ok(demoDomains.size > 0,
    'the demo notice should still hold the old demo contact used as a negative check');
  for (const [language, file] of Object.entries(files)) {
    const publishedName = file.split('/').pop();
    assert.equal(existsSync(`${docs}${publishedName}`), false,
      `${file} must stay outside the published Italian content`);
    assert.equal(existsSync(`${docs}en/${publishedName}`), false,
      `${file} must stay outside the published English content`);
    const text = read(file);
    assert.match(text, /\[controller_to_confirm: [^\]\n]+\]/,
      `${file} has no controller_to_confirm placeholder cell`);
    assert.match(text, language === 'it' ? /modello non pubblicabile/i : /not publishable/i,
      `${file} is not clearly marked as not publishable`);
    assert.match(text, language === 'it' ? /non è consulenza legale/i : /not legal advice/i,
      `${file} does not state that it is not legal advice`);
    assert.match(text, /art\. 28/i,
      `${file} lacks the conditional Art. 28 DPA section`);
    for (const address of text.match(mail) ?? []) {
      const domain = address.split('@')[1].toLowerCase();
      assert.equal(demoDomains.has(domain), false,
        `${file} contains an address from the old demo contact domain`);
      assert.match(address, /@(?:(?:[A-Za-z0-9-]+\.)*invalid|example\.(?:com|net|org))$/i,
        `${file} contains a non-placeholder email address`);
    }
    for (const domain of demoDomains) {
      assert.equal(text.toLowerCase().includes(domain), false,
        `${file} mentions the old demo contact domain`);
    }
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
