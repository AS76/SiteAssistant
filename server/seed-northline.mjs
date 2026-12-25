import { createHash, randomBytes } from 'node:crypto';
import { hashPassword } from './auth.mjs';
import { demoReferenceDay } from './demo-reference-day.mjs';
import { isWorkingDay, shiftFixtureDates, workingDayAt } from './demo-fixture-dates.mjs';
import { stat } from 'node:fs/promises';
import { demoDatabaseIsSqlite, requireDemoAppEnv, requireDemoDatabase } from './demo-seed-environment.mjs';
import { gateDemoSeedApply } from './demo-seed-fingerprint.mjs';
import { clearNorthlineFixtures, compositeKeys, fixtureRecordId, globalTables, groupDemoReferences,
  inboundDemoReferences, northlineLedgerPrefix, recordIdValues, recordNorthlineFixtures } from './demo-seed-registry.mjs';
import { snapshotHash } from './correspondence.mjs';
import { findTemplate } from './checklists.mjs';
import { closeDb, openDb } from './db.mjs';
import { S3Storage } from './s3.mjs';
import { materialiseAttachmentObjects as materialiseObjects } from './demo-media.mjs';
import { weekStart as mondayOf } from './operational-day.mjs';
import { handoverContentHash } from './handover-dossiers.mjs';

// Every seed attachment declares its own bytes (filename + text). With
// --upload-attachments those same bytes are uploaded to storage at the same
// locators: the demo attachment becomes openable, without inventing content and
// without touching the rows already present.
const attachmentObjects = [];
const noteAttachmentObject = (sample, storageLocator, mime) => {
  attachmentObjects.push({ sample, storageLocator, mime });
};

// Northline keeps its own object list but shares the materialisation contract
// with FITT, so the two datasets cannot drift into two upload rules.
export function materialiseAttachmentObjects({ storage, objects = attachmentObjects, persistedSha256 = new Map() }) {
  return materialiseObjects({ storage, objects, persistedSha256 });
}

// Set NORTHLINE_SEED_PASSWORD before the first apply to enable password login.
// Otherwise each account receives a random password that is never printed.
// Exported so the provisioning command can prove the loaded module and the
// recorded manifest agree on one day.
export const REFERENCE_DAY = demoReferenceDay('2026-11-19');
// The anchor resolved at module load, exactly as the generator saw it: the
// provisioning helper sets DEMO_REFERENCE_DAY only for the import and restores
// it afterwards, so a later environment read would lose the requested day.
const FINGERPRINT_ANCHOR = demoReferenceDay(null) ?? 'literal-fixture-defaults';
// Deterministic time table for the record kinds that used to fall back to a
// single default. The times are coherent with the shift windows already
// present in the data (day 06:00-14:00/15:00, night 21:00-05:00, day_cutoff
// 06:00): creations at 07:00Z, declarations at 09:30Z, verifications at
// 15:30Z, day bookings at the end of the day turn (14:30Z) and
// documents/correspondence at 09:00Z.
const RECORD_TIMES = {
  created: '07:00',
  declared: '09:30',
  verified: '15:30',
  booked: '14:30',
  document: '09:00',
  plannedFinish: '15:00',
};
const at = (day, time) => `${day}T${time}:00.000Z`;
const addDays = (day, days) => {
  const date = new Date(at(day, '12:00'));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
// Whole days between two ISO days. Noon UTC keeps a DST change from shifting the count.
const dayDiff = (fromDay, toDay) => {
  const noon = day => new Date(at(day, '12:00')).getTime();
  return Math.round((noon(toDay) - noon(fromDay)) / 86_400_000);
};
const id = (...parts) => {
  const hash = createHash('sha256').update(['siteassistant:northline:v1', ...parts].join(':')).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
};
const number = (prefix, index) => `${prefix}-${String(index + 1).padStart(2, '0')}`;

// A deterministic one-page PDF for a Northline diary attachment. The bytes
// depend only on the filename and the diary text: no clock, metadata dates or
// random /ID, so every rebuild produces the same size and SHA-256. The diary
// register accepts only PDFs and images, never text/plain.
const pdfWinAnsi = value => {
  const normalized = String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ');
  let encoded = '';
  for (const char of normalized) {
    const code = char.codePointAt(0);
    if (code === 10) encoded += '\n';
    else if (code >= 0x20 && code <= 0x7e) encoded += char;
    else if (code >= 0xa0 && code <= 0xff) encoded += String.fromCharCode(code);
    else if (code === 9) encoded += ' ';
    else encoded += '?';
  }
  return encoded;
};
const wrapPdfLines = (text, width = 92) => {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph) { lines.push(''); continue; }
    let current = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (current.length && current.length + 1 + word.length > width) {
        lines.push(current);
        current = '';
      }
      if (!current.length && word.length > width) {
        for (let index = 0; index < word.length; index += width) lines.push(word.slice(index, index + width));
        continue;
      }
      current = current.length ? `${current} ${word}` : word;
    }
    if (current.length) lines.push(current);
  }
  return lines.length ? lines : [''];
};
function diaryPdf(filename, text) {
  const lines = wrapPdfLines(pdfWinAnsi(`${filename}\n${text}`));
  const escape = line => line.replace(/[\\()]/g, '\\$&');
  const stream = ['BT', '/F1 11 Tf', '50 792 Td', '14 TL',
    ...lines.map(line => `(${escape(line)}) Tj\nT*`), 'ET', ''].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`,
  ];
  const chunks = [];
  let offset = 0;
  const push = value => {
    const buffer = Buffer.from(value, 'latin1');
    chunks.push(buffer);
    offset += buffer.length;
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const offsets = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(offset);
    push(`${index + 1} 0 obj\n${body}\nendobj\n`);
  }
  const startxref = offset;
  push(`xref\n0 ${objects.length + 1}\n`);
  push('0000000000 65535 f \n');
  for (const position of offsets) push(`${String(position).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

const SITES = [
  { code: 'NL-IT-01', jurisdiction: 'IT', contentLanguage: 'it', timeZone: 'Europe/Rome', start: '2026-09-07', finish: '2027-02-27',
    diaryStart: '2026-10-12', name: 'Northline Piacenza — Impianto intralogistico', location: 'Zona simulata, Piacenza, Italia' },
  { code: 'NL-UK-01', jurisdiction: 'UK', contentLanguage: 'en', timeZone: 'Europe/London', start: '2026-09-14', finish: '2027-03-06',
    diaryStart: '2026-10-19', name: 'Northline Midlands — Intralogistics installation', location: 'Simulated site, Daventry, United Kingdom' },
];
// Move the whole dataset with the demo reference day: the site window and the diary
// start are written against ORIGINAL_NORTHLINE_ANCHOR, so shifting all three by the
// same delta carries the diary and task dates with REFERENCE_DAY. With the env unset
// the delta is 0 and every day is returned unchanged.
const ORIGINAL_NORTHLINE_ANCHOR = '2026-11-19';
const SITE_DELTA = dayDiff(ORIGINAL_NORTHLINE_ANCHOR, REFERENCE_DAY);
// Reference-relative beats are counted on each site's working calendar from the
// requested reference day itself, not from a diary index replayed on a shifted
// diary start: a weekend or public holiday between the two starts would make
// the index land on another day and push events past the reference day.
function previousWorkingDay(day, jurisdiction) {
  let current = addDays(day, -1);
  while (!isWorkingDay(current, jurisdiction)) current = addDays(current, -1);
  return current;
}
function workingDayOffset(day, offset, jurisdiction) {
  if (offset >= 0) return workingDayAt(day, offset, jurisdiction);
  let current = workingDayAt(day, 0, jurisdiction);
  for (let step = 0; step < -offset; step++) current = previousWorkingDay(current, jurisdiction);
  return current;
}
for (const site of SITES) {
  site.start = addDays(site.start, SITE_DELTA);
  site.finish = addDays(site.finish, SITE_DELTA);
  site.diaryStart = addDays(site.diaryStart, SITE_DELTA);
}
export const northlineSiteCodes = SITES.map(site => site.code);
// The site ids hash the site code, never a day, so a reference-day change keeps
// the scope of the fixture exactly where it was.
const SITE_IDS = SITES.map(site => id(site.code));
const SITE_SCOPE = `site_id IN (${SITE_IDS.map(() => '?').join(', ')})`;

// WBS code, Italian and English description, planned day offsets, planned hours, work area.
const WBS = [
  ['1', 'Allestimento del cantiere', 'Mobilisation and work areas', 0, 14, 96, 'YARD'],
  ['2', 'Fondazioni e opere civili', 'Foundations and civil works', 7, 30, 240, 'YARD'],
  ['3', 'Soppalchi e strutture in acciaio', 'Steelwork and mezzanines', 14, 45, 360, 'L1'],
  ['4', 'Linee di trasporto', 'Conveyor lines', 28, 78, 480, 'L1'],
  ['4.1', 'Telai e rulliere', 'Conveyor frames and rollers', 28, 54, 180, 'L1'],
  ['4.2', 'Azionamenti e trasmissioni', 'Drives and transmissions', 35, 63, 120, 'L2'],
  ['4.3', 'Montaggio e centratura nastri', 'Belt fitting and tracking', 42, 78, 180, 'L2'],
  ['5', 'Magazzino automatico verticale', 'Automated storage and retrieval', 28, 85, 560, 'ASRS'],
  ['5.1', 'Montanti delle scaffalature', 'Rack uprights', 28, 54, 200, 'ASRS'],
  ['5.2', 'Travi e guide del magazzino', 'Storage beams and guide rails', 35, 65, 180, 'ASRS'],
  ['5.3', 'Trasloelevatori', 'Stacker cranes', 42, 85, 180, 'ASRS'],
  ['6', 'Installazioni elettriche', 'Electrical installation', 28, 91, 390, 'Q01'],
  ['6.1', 'Supporti e passerelle portacavi', 'Cable supports and trays', 28, 52, 100, 'L1'],
  ['6.2', 'Posa e identificazione cavi', 'Cable installation and labelling', 35, 78, 180, 'L2'],
  ['6.3', 'Quadri e morsettiere', 'Panels and terminal blocks', 42, 91, 110, 'Q01'],
  ['7', 'Automazione e controllo', 'Controls and software', 35, 112, 300, 'Q01'],
  ['7.1', 'Controllori e moduli di ingresso e uscita', 'PLCs and I/O modules', 35, 68, 90, 'Q01'],
  ['7.2', 'Comunicazioni industriali', 'Industrial communications', 42, 91, 90, 'Q01'],
  ['7.3', 'Parametri e sequenze', 'Parameters and sequences', 49, 112, 120, 'TEST'],
  ['8', 'Prove e collaudi', 'Testing and commissioning', 49, 154, 240, 'TEST'],
  ['8.1', 'Cicli a vuoto', 'No-load cycles', 49, 112, 64, 'TEST'],
  ['8.2', 'Prove a carico e di flusso integrato', 'Load and integrated flow tests', 56, 154, 176, 'TEST'],
  ['9', 'Consegna e addestramento', 'Handover and operator training', 140, 168, 100, 'TEST'],
  ['10', 'Elaborati di fine lavori', 'Closeout and as-built drawings', 140, 173, 96, 'TEST'],
];

const AREAS = {
  YARD: ['Area carico', 'Loading bay'], L1: ['Linea 1', 'Line 1'], L2: ['Linea 2', 'Line 2'],
  ASRS: ['Magazzino automatico', 'Automated store'], Q01: ['Quadro Q01', 'Panel Q01'], TEST: ['Area collaudo', 'Test bay'],
};

// Place codes are stable seed identifiers: the demo places schema carries no code
// column, so the readable code drives the stable row id and the tests. Rows are
// listed parents before children so a single INSERT satisfies immediate foreign
// keys on both drivers. Italian names first, English second.
const PLACES = [
  ['B01', 'building', null, ['Edificio produzione', 'Production building']],
  ['B01-PT', 'floor', 'B01', ['Piano terra — produzione', 'Ground floor — production']],
  ['ZTR', 'zone', 'B01-PT', ['Zona linee di trasporto', 'Conveyor zone']],
  ['L1', 'room', 'ZTR', ['Linea 1', 'Line 1']],
  ['L2', 'room', 'ZTR', ['Linea 2', 'Line 2']],
  ['DRV', 'room', 'ZTR', ['Locale azionamenti nastri', 'Belt drives room']],
  ['ZAS', 'zone', 'B01-PT', ['Zona magazzino automatico', 'Automated store zone']],
  ['RBA', 'room', 'ZAS', ['Campata montanti A', 'Rack bay A']],
  ['RBB', 'room', 'ZAS', ['Campata montanti B', 'Rack bay B']],
  ['SCR', 'room', 'ZAS', ['Locale trasloelevatori', 'Stacker crane room']],
  ['ZSP', 'zone', 'B01-PT', ['Zona spedizioni e carico', 'Shipping and loading zone']],
  ['LB1', 'room', 'ZSP', ['Baia di carico 1', 'Loading bay 1']],
  ['LB2', 'room', 'ZSP', ['Baia di carico 2', 'Loading bay 2']],
  ['MPS', 'room', 'ZSP', ['Magazzino imballi', 'Packaging store']],
  ['B01-SP', 'floor', 'B01', ['Soppalco tecnico', 'Technical mezzanine']],
  ['ZQT', 'zone', 'B01-SP', ['Zona quadri elettrici', 'Electrical panels zone']],
  ['QC1', 'room', 'ZQT', ['Locale quadro Q01', 'Panel room Q01']],
  ['QC2', 'room', 'ZQT', ['Locale quadro Q02', 'Panel room Q02']],
  ['B02', 'building', null, ['Edificio collaudo', 'Commissioning building']],
  ['B02-PT', 'floor', 'B02', ['Piano terra — collaudo', 'Ground floor — commissioning']],
  ['ZCT', 'zone', 'B02-PT', ['Zona collaudo integrato', 'Integrated testing zone']],
  ['TB1', 'room', 'ZCT', ['Banco collaudo 1', 'Test bench 1']],
  ['TB2', 'room', 'ZCT', ['Banco collaudo 2', 'Test bench 2']],
];

// Document register. The site office drafts every document (editor) and the
// site lead issues it (owner), matching the register module: a never-issued
// revision stays a draft with no file and no events, an issued revision always
// carries the file row the module requires before issuing, and a later issue
// supersedes the previous current revision. Entries: number, category, title,
// revisions [label, draft day, issue day, note], withdrawal [day, reason].
const DOCUMENTS = [
  ['NL-DRW-01', 'drawing', ['Layout generale delle linee di trasporto', 'Conveyor lines general arrangement'], [
    ['P.01', 0, 1, null],
    ['P.02', 10, 11, ['Aggiornate le quote dopo il rilievo delle guide.', 'Heights updated after the guide survey.']],
  ], null],
  ['NL-DRW-02', 'drawing', ['Planimetria del magazzino automatico', 'Automated store layout plan'], [
    ['P.01', 2, 2, null],
  ], null],
  ['NL-DRW-03', 'drawing', ['Schema funzionale del quadro Q01', 'Q01 panel functional diagram'], [
    ['P.01', 3, 4, null],
    ['P.02', 14, 16, ['Corretta la numerazione dei morsetti da 11 a 14.', 'Corrected the numbering of terminals 11 to 14.']],
  ], null],
  ['NL-PRC-01', 'procedure', ['Procedura di montaggio delle rulliere motorizzate', 'Powered roller installation procedure'], [
    ['P.01', 0, 1, null],
    ['P.02', 5, 6, ['Precisate le coppie di serraggio dei supporti.', 'Specified the bracket tightening torques.']],
    ['P.03', 15, null, null],
  ], null],
  ['NL-PRC-02', 'procedure', ['Procedura di posa delle passerelle portacavi', 'Cable tray installation procedure'], [
    ['P.01', 4, 5, null],
  ], null],
  ['NL-INS-01', 'instruction', ['Istruzioni per i lavori in quota', 'Work at height instructions'], [
    ['P.01', 2, 2, null],
  ], null],
  ['NL-INS-02', 'instruction', ['Regole di accesso all’area di collaudo', 'Test bay access rules'], [
    ['P.01', 2, 3, null],
  ], [12, ['Sostituite dalle nuove regole di accesso diffuse dalla direzione.',
    'Replaced by the new access rules circulated by the site office.']]],
  ['NL-RPT-01', 'report', ['Rapporto delle prove a vuoto', 'No-load cycle test report'], [
    ['P.01', 17, null, ['Bozza in attesa del completamento dei dieci cicli.', 'Draft awaiting completion of the ten cycles.']],
  ], null],
  ['NL-RPT-02', 'report', ['Verbale di rilievo dei montanti della campata A', 'Bay A uprights survey record'], [
    ['P.01', 9, 10, null],
  ], null],
  ['NL-PLN-01', 'other', ['Piano di collaudo integrato', 'Integrated testing plan'], [
    ['P.01', 7, 8, null],
    ['P.02', 15, 16, ['Aggiornate le sequenze dopo i primi lotti di prova.', 'Sequences updated after the first trial batches.']],
  ], null],
];

// RFI and correspondence. Every transmission records a channel, and the
// snapshot written with it is what the register module would freeze. Entries:
// kind, number, base day, direction, counterparty discipline, subject, body,
// response required flag, due days, head revision [number, label], recipients
// [kind, discipline], events [event, day offset, time, channel, note, effective
// time] and, for transmittals, the issued items [number, label].
const CORRESPONDENCE = [
  ['rfi', 'NL-RFI-01', 5, 'outgoing', 'mechanical',
    ['Conferma della quota di ingresso delle guide', 'Confirmation of the infeed guide height'],
    ['Le quote rilevate sulle guide differiscono dal layout in revisione corrente. Si prega di confermare la quota di progetto.',
     'The surveyed guide heights differ from the current revision layout. Please confirm the design height.'],
    true, 7, ['NL-DRW-01', 'P.01'], [['to', 'mechanical']], [
      ['recorded', 0, '09:00', null, null, null],
      ['transmitted', 0, '09:30', 'portal', null, '09:00'],
      ['answered', 3, '14:00', null, ['Registrata la conferma della quota di progetto.', 'The confirmation of the design height was recorded.'], null],
    ], null],
  ['rfi', 'NL-RFI-02', 11, 'outgoing', 'supplier',
    ['Consegna dei carter residui', 'Delivery of the remaining guards'],
    ['Riscontro parziale della fornitura: due carter mancanti. Si prega di confermare la data di consegna.',
     'Partial delivery receipt: two guards are missing. Please confirm the delivery date.'],
    true, 5, null, [['to', 'supplier']], [
      ['recorded', 0, '09:00', null, null, null],
      ['transmitted', 0, '09:30', 'email', null, '09:00'],
      ['answered', 2, '11:00', null, ['Confermata la consegna dei due carter residui.', 'Delivery of the two remaining guards was confirmed.'], null],
      ['closed', 4, '09:00', null, ['Fornitura completata e riscontro registrato.', 'Delivery completed and receipt recorded.'], null],
    ], null],
  ['rfi', 'NL-RFI-03', 14, 'incoming', 'controls',
    ['Parametri di decelerazione della sequenza', 'Sequence deceleration parameters'],
    ['Si richiede la conferma dei parametri prima delle prove a carico.', 'Confirmation of the parameters is requested before the loaded trials.'],
    true, 7, ['NL-DRW-03', 'P.01'], [['to', 'controls']], [
      ['recorded', 0, '09:00', null, null, null],
    ], null],
  ['transmittal', 'NL-TRA-01', 12, 'outgoing', 'mechanical',
    ['Trasmissione degli elaborati di montaggio', 'Issue of the installation drawings'],
    ['Si trasmettono gli elaborati in revisione corrente per il montaggio delle linee.',
     'The current revision drawings for the line installation are enclosed.'],
    false, null, null, [['to', 'mechanical'], ['cc', 'electrical']], [
      ['recorded', 0, '09:00', null, null, null],
      ['transmitted', 0, '16:00', 'handover', null, '15:30'],
    ], [['NL-DRW-01', 'P.02'], ['NL-DRW-02', 'P.01']]],
  ['notice', 'NL-NOT-01', 14, 'outgoing', 'mechanical',
    ['Sospensione dell’accesso al ponteggio', 'Suspension of scaffold access'],
    ['Accesso sospeso fino al ripristino della tavola fermapiede.', 'Access is suspended until the toe board has been reinstated.'],
    false, null, null, [['to', 'mechanical'], ['cc', 'electrical']], [
      ['recorded', 0, '09:00', null, null, null],
      ['transmitted', 0, '09:30', 'portal', null, '09:00'],
      ['closed', 4, '09:00', null, ['Accesso ripristinato dopo il controllo.', 'Access was reinstated after the check.'], null],
    ], null],
  ['instruction', 'NL-INS-01', 17, 'outgoing', 'electrical',
    ['Correzione della numerazione delle morsettiere', 'Terminal block numbering correction'],
    ['Si trasmette la numerazione corretta dei morsetti da 11 a 14 dello schema del quadro Q01.',
     'The corrected numbering of terminals 11 to 14 on the Q01 panel diagram is enclosed.'],
    true, 5, ['NL-DRW-03', 'P.02'], [['to', 'electrical']], [
      ['recorded', 0, '09:00', null, null, null],
      ['transmitted', 0, '09:30', 'pec', null, '09:15'],
      ['answered', 1, '10:00', null, ['Numerazione applicata e controllata.', 'Numbering applied and checked.'], null],
    ], null],
  ['letter', 'NL-LET-01', 18, 'incoming', 'supplier',
    ['Conferma dei termini di consegna', 'Confirmation of the delivery terms'],
    ['Si trasmette la riconferma dei termini di consegna del lotto residuo.',
     'The reconfirmation of the delivery terms for the remaining batch is enclosed.'],
    false, null, null, [['to', 'supplier']], [
      ['recorded', 0, '09:00', null, null, null],
      ['cancelled', 1, '09:00', null, ['Ritirata: duplicata della precedente.', 'Withdrawn: duplicate of the previous letter.'], null],
    ], null],
];

// NCR register. The timeline of each entry replays the same transitions the
// module enforces: a draft may stay unissued, an issued head may collect a
// response, its acceptance and the resolution verification belong to a
// verifying member who is never the response author, and the verification
// carries a note plus evidence. Entries: responsible company discipline,
// severity, source, place or null, document reference or null, external
// reference or null, title, description, creation [day, time, role], timeline
// steps [event, day, time, role, payload] and evidence file [day, time, sample]
// or null. Roles are 'o' (owner) and 'e' (editor).
const NCRS = [
  ['mechanical', 'medium', 'external', 'RBA', ['NL-DRW-02', 'P.01'], 'VIS-ASRS-114',
    ['Quota della guida di ingresso fuori disegno', 'Infeed guide height does not match the drawing'],
    ['Il rilievo della guida di ingresso della campata A differisce di 8 mm dalla quota riportata nel planimetria del magazzino.',
     'The survey of the bay A infeed guide differs by 8 mm from the height shown on the store layout plan.'],
    [5, '10:00', 'e'],
    [['issued', 5, '11:00', 'o', null],
     ['cancelled', 9, '09:30', 'o', ['Reclassificato: lo scostamento rientra nella tolleranza di posa dichiarata dal fornitore.',
       'Reclassified: the deviation falls within the installation tolerance declared by the supplier.']]],
    null],
  ['mechanical', 'medium', 'client', 'DRV', null, null,
    ['Supporti dei motoriduttori fuori allineamento', 'Geared motor brackets out of alignment'],
    ['Due supporti della linea 2 presentano uno scostamento di 3 mm rispetto al piano di posa approvato.',
     'Two brackets on line 2 deviate by 3 mm from the approved installation plan.'],
    [9, '10:00', 'e'],
    [['issued', 9, '16:00', 'e', null]],
    null],
  ['mechanical', 'high', 'audit', 'L1', null, 'AUD-SCF-07',
    ['Fissaggio della tavola fermapiede mancante sul ponteggio', 'Missing toe board fixing on the access scaffold'],
    ['Il controllo di sicurezza sul ponteggio di accesso alla linea 1 ha rilevato un fissaggio mancante della tavola fermapiede.',
     'The safety check on the line 1 access scaffold found one toe board fixing missing.'],
    [13, '09:00', 'e'],
    [['issued', 13, '10:00', 'o', null],
     ['response_recorded', 15, '11:00', 'e', {
       disposition: 'repair',
       note: ['Sostituito il fissaggio e ricontrollata la presa della tavola; si richiede l’accettazione.',
         'The fixing was replaced and the board grip rechecked; acceptance is requested.']}]],
    null],
  ['electrical', 'medium', 'internal', 'QC1', ['NL-DRW-03', 'P.01'], null,
    ['Etichette delle morsettiere 11-14 non conformi', 'Terminal labels 11 to 14 non-conforming'],
    ['Le etichette dei morsetti da 11 a 14 del quadro Q01 non corrispondono alla numerazione dello schema funzionale.',
     'Labels on terminals 11 to 14 of the Q01 panel do not match the numbering on the functional diagram.'],
    [15, '08:30', 'e'],
    [['issued', 15, '09:30', 'o', null],
     ['response_recorded', 16, '10:00', 'e', {
       disposition: 'rework',
       note: ['Sostituite quattro etichette sul lato quadro; si richiede la verifica.',
         'Four labels were replaced on the panel side and review is requested.']}],
     ['response_rejected', 16, '15:00', 'o', ['La risposta non riporta il confronto con la distinta morseria aggiornata.',
       'The response does not record the comparison with the updated terminal schedule.']],
     ['response_recorded', 17, '10:00', 'e', {
       disposition: 'rework',
       note: ['Ricontrollate tutte le etichette con la distinta: numerazione da 11 a 14 confermata.',
         'All labels were checked against the schedule; numbering 11 to 14 is confirmed.']}],
     ['response_accepted', 17, '12:00', 'o', null],
     ['resolution_verified', 18, '10:00', 'o', {
       evidence: ['Ispezione a campione di otto morsetti: etichette conformi alla distinta aggiornata.',
         'Sample inspection of eight terminals: labels conform to the updated schedule.']}],
     ['closed', 19, '09:00', 'e', null]],
    [18, '09:30', ['Verbale di ispezione a campione dei morsetti del quadro Q01.',
      'Sample inspection record of the Q01 panel terminals.']]],
  ['mechanical', 'medium', 'internal', 'L2', ['NL-PRC-01', 'P.02'], null,
    ['Rulliera con rulli grippati', 'Roller section with seized rollers'],
    ['Durante la prova di scorrimento della rulliera motorizzata della linea 2 tre rulli risultano grippati.',
     'During the free-running check of the line 2 powered roller section, three rollers are seized.'],
    [17, '09:00', 'o'],
    [['issued', 17, '09:15', 'o', null],
     ['response_recorded', 19, '10:00', 'e', {
       disposition: 'replace',
       note: ['Sostituiti i tre rulli grippati con unità dal magazzino ricambi; si richiede l’accettazione.',
         'The three seized rollers were replaced with units from the spare parts store; acceptance is requested.']}],
     ['response_accepted', 20, '09:00', 'o', null]],
    null],
  ['controls', 'low', 'internal', 'TB1', null, null,
    ['Documentazione della prova a vuoto incompleta', 'Incomplete no-load test documentation'],
    ['Mancano le registrazioni degli ultimi tre cicli previsti dal piano di collaudo integrato.',
     'The records of the last three cycles required by the integrated testing plan are missing.'],
    [18, '16:00', 'e'],
    [],
    null],
];

// WIR register. The inspection is a second act by another member: the
// requester never inspects their own request, a failed outcome names the NCR
// it raised and a cancelled request keeps its reason. Closing follows a passed
// outcome. Entries: place (mandatory), asset or null, document reference or null,
// ITP point or null, external reference or null, title, description, request
// [day, time], then the follow-up acts: inspected [day, time, outcome, note],
// closed [day, time], cancelled [day, time, note], the superseded WIR index, the
// NCR index linked to a failed inspection, and the request evidence file
// [day, time, sample] or null.
const WIRS = [
  ['L1', null, ['NL-PRC-02', 'P.01'], '6.1-02', null,
    ['Ispezione della passerella portacavi della linea 1', 'Inspection of the line 1 cable tray'],
    ['Controllo di posa e serraggio dei supporti della passerella portacavi della linea 1.',
     'Checks of the fitting and tightening of the line 1 cable tray supports.'],
    [6, '09:00'], [7, '11:00', 'passed',
      ['Dodici metri posati e dodici supporti serrati alla coppia indicata dalla procedura.',
       'Twelve metres installed and twelve supports torqued as the procedure requires.']],
    [8, '09:00'], null, null, null, null],
  ['RBA', null, null, '5.1-01', null,
    ['Ispezione dei montanti della campata A', 'Inspection of the bay A uprights'],
    ['Controllo di verticalità e completezza dei fissaggi degli otto montanti della campata A.',
     'Check of plumb and completeness of the fixings of the eight bay A uprights.'],
    [8, '09:30'], [9, '10:30', 'passed',
      ['Otto montanti entro la tolleranza di verticalità e fissaggi completi.',
       'Eight uprights within plumb tolerance and all fixings in place.']],
    null, null, null, null, null],
  ['MPS', null, null, '4.3-01', null,
    ['Ispezione del nastro di trasferimento', 'Inspection of the transfer belt'],
    ['Controllo di centratura e tensione del nastro di trasferimento prima del collegamento alla linea.',
     'Check of the tracking and tension of the transfer belt before the connection to the line.'],
    [10, '09:00'], null, null,
    [11, '09:00', ['Richiesta ritirata: l’ispezione è riprogrammata dopo lo spostamento dell’unità alla linea 1.',
      'Request withdrawn: the inspection is rescheduled after the relocation of the unit to line 1.']],
    null, null, null],
  ['L2', null, ['NL-PRC-01', 'P.02'], '4.1-03', null,
    ['Ispezione delle rulliere motorizzate della linea 2', 'Inspection of the line 2 powered roller sections'],
    ['Prova di scorrimento libera delle rulliere motorizzate della linea 2 secondo il piano di controllo.',
     'Free-running check of the line 2 powered roller sections as required by the inspection and test plan.'],
    [15, '09:00'], [17, '08:30', 'failed',
      ['Tre rulli grippati durante la prova di scorrimento; sezione messa fuori servizio.',
       'Three rollers seized during the free-running check and the section was taken out of service.']],
    null, null, null, 4, null],
  ['QC1', 'A09', ['NL-DRW-03', 'P.02'], '6.3-03', null,
    ['Ispezione del cablaggio del quadro Q01', 'Inspection of the Q01 panel wiring'],
    ['Controllo delle terminazioni e dell’identificazione dei cavi del quadro principale Q01.',
     'Check of the terminations and cable identification of the Q01 main panel.'],
    [18, '09:00'], null, null, null, null, null,
    [18, '10:00', ['Riepilogo delle terminazioni completate sul quadro Q01.',
      'Summary of the terminations completed on the Q01 panel.']]],
  ['L2', null, null, '4.1-03', null,
    ['Re-ispezione delle rulliere motorizzate della linea 2', 'Re-inspection of the line 2 powered roller sections'],
    ['Ripetizione della prova di scorrimento dopo la sostituzione dei rulli grippati.',
     'Repeat of the free-running check after replacement of the seized rollers.'],
    [20, '14:00'], [22, '11:00', 'passed',
      ['Sezione a scorrimento libero su dieci giri completi senza contatti laterali.',
       'The section runs freely over ten complete revolutions without side contact.']],
    null, null, 3, null, null],
];

// ITP register. A hold always names one Site Progress item; a witness may
// name one too. Verification and release are separate acts by members other
// than the creator, and a released hold has its latest linked WIR passed or
// closed. Entries: code, type, place, progress item index or null, document
// reference or null, title pair, acceptance criteria pair, creation [day, time,
// role], timeline steps [event, day, time, role, note pair|null]. Roles are
// 'e' (editor), 'o' (owner), 'v' (verifier).
const ITPS = [
  ['4.1-03', 'hold', 'L1', 0, ['NL-PRC-01', 'P.02'],
    ['Punto di attesa per le rulliere della linea 2', 'Hold point for the line 2 roller sections'],
    ['Rulli sostituiti e sezione a scorrimento libero su dieci giri completi.',
      'Rollers replaced and the section running freely over ten complete revolutions.'],
    [15, '09:00', 'e'], [
      ['ready', 16, '09:00', 'e', ['Sezione pronta per la verifica indipendente.',
        'Section ready for independent verification.']],
      ['rejected', 17, '14:00', 'o', ['Tre rulli ancora grippati durante il controllo: ripresentare dopo la sostituzione.',
        'Three rollers still seized during the check: resubmit after replacement.']],
    ]],
  ['6.1-02', 'hold', 'L1', 6, ['NL-PRC-02', 'P.01'],
    ['Punto di attesa della passerella portacavi linea 1', 'Hold point for the line 1 cable tray'],
    ['Dodici metri posati, supporti serrati alla coppia e fissaggi completi.',
      'Twelve metres installed, supports torqued and all fixings complete.'],
    [6, '09:00', 'e'], [
      ['ready', 7, '09:00', 'e', ['Passerella completata e pronta per l’ispezione.',
        'Cable tray complete and ready for inspection.']],
      ['verified', 7, '15:00', 'o', ['Ispezione indipendente conforme alla procedura.',
        'Independent inspection conforms to the procedure.']],
      ['released', 8, '10:00', 'v', ['Rilascio registrato dopo il passaggio della WIR.',
        'Release recorded after the WIR passed.']],
    ]],
  ['5.1-01', 'hold', 'RBA', 5, ['NL-RPT-02', 'P.01'],
    ['Punto di attesa dei montanti della campata A', 'Hold point for the bay A uprights'],
    ['Otto montanti entro la tolleranza di verticalità con fissaggi completi.',
      'Eight uprights within plumb tolerance with all fixings complete.'],
    [8, '09:00', 'e'], [
      ['ready', 8, '10:00', 'e', ['Montanti pronti per la verifica indipendente.',
        'Uprights ready for independent verification.']],
      ['verified', 9, '09:00', 'o', ['Verticalità e fissaggi verificati sul posto.',
        'Plumb and fixings verified on site.']],
      ['released', 9, '15:00', 'v', ['Rilascio registrato dopo l’ispezione superata.',
        'Release recorded after the passed inspection.']],
    ]],
  ['6.3-03', 'hold', 'QC1', 3, ['NL-DRW-03', 'P.02'],
    ['Punto di attesa del cablaggio del quadro Q01', 'Hold point for the Q01 panel wiring'],
    ['Venti terminazioni corrispondono allo schema di prova e alla distinta aggiornata.',
      'Twenty terminations match the test drawing and updated schedule.'],
    [15, '09:00', 'e'], [
      ['ready', 16, '09:00', 'e', ['Terminazioni pronte per l’ispezione indipendente.',
        'Terminations ready for independent inspection.']],
    ]],
  ['4.3-01', 'hold', 'MPS', 4, null,
    ['Punto di attesa del nastro di trasferimento', 'Hold point for the transfer belt'],
    ['Centratura e tensione del nastro confermate prima del collegamento alla linea.',
      'Belt tracking and tension confirmed before connection to the line.'],
    [9, '09:00', 'e'], []],
  ['8.1-01', 'witness', 'TB1', null, ['NL-PLN-01', 'P.01'],
    ['Punto di testimonianza dei cicli a vuoto', 'Witness point for the no-load cycles'],
    ['Dieci cicli registrati senza arresti inattesi.',
      'Ten cycles recorded without unexpected stops.'],
    [10, '09:00', 'e'], []],
  ['6.2-01', 'witness', 'L2', null, ['NL-PRC-02', 'P.01'],
    ['Punto di testimonianza delle etichette dei cavi', 'Witness point for the cable labels'],
    ['Dodici cavi etichettati su entrambe le estremità.',
      'Twelve cables labelled at both ends.'],
    [10, '09:00', 'e'], [
      ['ready', 11, '09:00', 'e', ['Etichettatura completata e pronta per la testimonianza.',
        'Labelling complete and ready for witnessing.']],
      ['notified', 12, '09:00', 'e', ['Testimone avvisato dell’ispezione del 18.',
        'Witness notified of the inspection on day 18.']],
    ]],
  ['8.2-01', 'witness', 'TB2', null, ['NL-PLN-01', 'P.02'],
    ['Punto di testimonianza delle prove a carico', 'Witness point for the loaded trials'],
    ['Cinque trasferimenti registrati senza inceppamenti.',
      'Five transfers recorded without jams.'],
    [12, '09:00', 'e'], [
      ['ready', 13, '09:00', 'e', ['Banco di prova pronto per il carico campione.',
        'Test bench ready for the trial load.']],
      ['verified', 14, '11:00', 'o', ['Cinque trasferimenti osservati senza inceppamenti.',
        'Five transfers observed without jams.']],
    ]],
  ['6.3-01', 'witness', 'QC1', null, ['NL-DRW-03', 'P.02'],
    ['Punto di testimonianza della continuità dei morsetti', 'Witness point for terminal continuity'],
    ['Quattro misure di continuità riportate nel verbale di prova.',
      'Four continuity readings recorded in the test record.'],
    [13, '09:00', 'e'], [
      ['ready', 14, '09:00', 'e', ['Morsetti pronti per la misura.',
        'Terminals ready for measurement.']],
      ['waived', 15, '10:00', 'o', ['Esonero registrato: continuità coperta dal collaudo del quadro.',
        'Waiver recorded: continuity covered by the panel commissioning.']],
    ]],
];

const ITP_INDEX = new Map(ITPS.map(([code], index) => [code, index]));

// Registry entries used as punch responsibilities. The existing narrative
// companies and crews are reused so the punch list never names a contractor
// that is absent from the site registry.
const REGISTRY_COMPANIES = [
  ['mechanical', 'Montaggi Tramagel', 'Flintmere Mechanical'],
  ['electrical', 'Impianti Veltoluce', 'Copperquill Electrical'],
  ['controls', 'Controlli Listarovo', 'Nacrewharf Controls'],
  ['supplier', 'Forniture Ramofuso', 'Coilfen Supplies'],
];

const REGISTRY_TEAMS = [
  ['mechanical', 'mechanical', ['Squadra montaggi', 'Installation crew']],
  ['electrical', 'electrical', ['Squadra cablaggi', 'Wiring crew']],
  ['controls', 'controls', ['Squadra prove', 'Test crew']],
];

// Punch list. Entries: area [kind, code], severity, responsibility
// [kind, discipline], title pair, description pair, request [day, time], and
// timeline steps [event, day, time, role, note pair|null]. The blocking open
// item on place L1 is the area the handover dossier of the next slice will
// publish, so the exceptions rule marks it inside that perimeter.
const PUNCHES = [
  [['place', 'L1'], 'blocking', ['company', 'mechanical'],
    ['Perni di fissaggio mancanti sulla rulliera 1', 'Missing fixing pins on roller conveyor 1'],
    ['Su quattro supporti della linea 1 mancano i perni di sicurezza: la rulliera non è utilizzabile in sicurezza.',
      'Four supports on line 1 are missing their safety pins: the conveyor cannot be used safely.'],
    [17, '09:00'], []],
  [['asset', 'A09'], 'blocking', ['team', 'mechanical'],
    ['Sportello del quadro Q01 danneggiato', 'Damaged door on panel Q01'],
    ['Lo sportello del quadro principale non si chiude: protezione delle parti in tensione incompleta.',
      'The main panel door does not close: protection of live parts is incomplete.'],
    [16, '09:00'], [
      ['started', 17, '08:00', 'e', ['Squadra incaricata della sostituzione dello sportello.',
        'Crew assigned to replace the door.']],
    ]],
  [['place', 'L2'], 'major', ['company', 'electrical'],
    ['Guaina danneggiata sul cavo di alimentazione', 'Damaged sheath on the power cable'],
    ['Tratto di guaina tagliato sul cavo del motore della linea 2; continuità intatta.',
      'Cut sheath section on the line 2 motor cable; continuity intact.'],
    [14, '09:00'], [
      ['started', 14, '11:00', 'e', ['Avviato il ripristino della guaina.',
        'Sheath repair started.']],
      ['resolved', 15, '10:00', 'e', ['Guaina ripristinata e fascettata sulla canalina.',
        'Sheath restored and strapped to the tray.']],
    ]],
  [['place', 'QC1'], 'major', ['team', 'electrical'],
    ['Serraggio insufficiente delle morsettiere', 'Insufficient terminal tightening'],
    ['Sei morsetti del quadro Q01 sotto la coppia prescritta dalla distinta di collaudo.',
      'Six terminals of panel Q01 below the torque required by the test schedule.'],
    [15, '09:00'], [
      ['started', 15, '10:00', 'e', ['Serraggio ripetuto con chiave tarata.',
        'Tightening repeated with a calibrated wrench.']],
      ['resolved', 16, '10:00', 'e', ['Sei morsetti serrati alla coppia prescritta.',
        'Six terminals tightened to the prescribed torque.']],
      ['verified', 17, '09:00', 'o', ['Controllo indipendente della coppia superato.',
        'Independent torque check passed.']],
    ]],
  [['place', 'MPS'], 'minor', ['company', 'controls'],
    ['Etichette di magazzino non aggiornate', 'Warehouse labels not updated'],
    ['Tre posizioni del magazzino imballi riportano ancora la vecchia codifica.',
      'Three packaging store positions still show the old code.'],
    [13, '09:00'], [
      ['started', 13, '11:00', 'e', ['Sostituzione delle etichette in corso.',
        'Label replacement under way.']],
      ['resolved', 14, '10:00', 'e', ['Etichette sostituite su tutte le posizioni.',
        'Labels replaced on all positions.']],
      ['verified', 15, '09:00', 'o', ['Verifica a campione delle etichette superata.',
        'Sample label verification passed.']],
      ['closed', 16, '11:00', 'v', ['Voce chiusa dopo la verifica.',
        'Item closed after verification.']],
    ]],
  [['place', 'TB1'], 'minor', ['team', 'controls'],
    ['Cavo di prova lasciato sul banco', 'Test cable left on the bench'],
    ['Il cavo del banco 1 non era riconsegnato a fine turno, ma la prolunga è risultata integra: segnalazione respinta.',
      'The bench 1 cable was not returned after the shift, but the extension was intact: report rejected.'],
    [18, '09:00'], [
      ['rejected', 18, '15:00', 'o', ['Voce respinta: il cavo era già stato riconsegnato dal tecnico di turno.',
        'Item rejected: the cable had already been returned by the shift technician.']],
    ]],
];

// WBS code and the place where that item's work happens. A deliberate subset:
// only part of the WBS tree carries an explicit place link.
const WBS_PLACE_CODES = [
  ['1', 'B01'], ['2', 'B01-PT'], ['3', 'B01-SP'], ['4', 'ZTR'], ['4.1', 'L1'], ['4.2', 'DRV'], ['4.3', 'L2'],
  ['5', 'ZAS'], ['5.3', 'SCR'], ['6.1', 'L1'], ['6.3', 'QC1'], ['7.1', 'QC1'], ['8', 'ZCT'], ['8.2', 'TB2'],
];

const COMPANIES = {
  mechanical: ['Montaggi Tramagel', 'Flintmere Mechanical'],
  electrical: ['Impianti Veltoluce', 'Copperquill Electrical'],
  controls: ['Controlli Listarovo', 'Nacrewharf Controls'],
  supplier: ['Forniture Ramofuso', 'Coilfen Supplies'],
};

// Equipment vendors stay fictional, matching the supplier style of each locale.
const VENDORS = {
  conveyor: ['Convogliatori Brondesta — simulazione', 'Rollfedcon Conveyors — simulation'],
  drive: ['Azionamenti Sparveldo — simulazione', 'Torquehaven Drives — simulation'],
  racking: ['Scaffalature Ferrosavo — simulazione', 'Beemwick Racking — simulation'],
  crane: ['Elevatori Zamponera — simulazione', 'Craneholm Systems — simulation'],
  panel: ['Elettroquadri Voltenna — simulazione', 'Panelbrooke Electrical — simulation'],
  plc: ['Automazione Cernivel — simulazione', 'Lodestar Controls — simulation'],
  scanner: ['Codifica Retlumen — simulazione', 'Scanzel Ident — simulation'],
  bench: ['Collaudo Misuravo — simulazione', 'Testforge Benches — simulation'],
  dispenser: ['Imballaggi Cartavel — simulazione', 'Palletwell Systems — simulation'],
};

// Installation day offsets follow the progress of each area's tasks rather than
// day zero: conveyors appear once the frames are closed, drives as the motors are
// fitted, and test benches when the commissioning cycles begin. The optional last
// element restricts an asset to one jurisdiction (successor units on NL-IT-01).
const ASSETS = [
  ['A01', 'conveyor', 'RC-420', 'conveyor', 'L1', 7, null, ['Rulliera motorizzata 1', 'Powered roller conveyor 1']],
  ['A02', 'conveyor', 'RC-420', 'conveyor', 'L1', 8, null, ['Rulliera motorizzata 2', 'Powered roller conveyor 2']],
  ['A03', 'drive', 'GD-180', 'drive', 'DRV', 4, null, ['Motoriduttore 1', 'Geared drive unit 1']],
  ['A04', 'drive', 'GD-180', 'drive', 'DRV', 5, null, ['Motoriduttore 2', 'Geared drive unit 2']],
  ['A05', 'racking', 'RK-2400', 'racking', 'RBA', 4, 6, ['Scaffalatura campata A', 'Pallet racking bay A']],
  ['A06', 'racking', 'RK-2400', 'racking', 'RBB', 9, null, ['Scaffalatura campata B', 'Pallet racking bay B']],
  ['A07', 'crane', 'SC-450', 'stacker_crane', 'SCR', 15, null, ['Trasloelevatore 1', 'Stacker crane 1']],
  ['A08', 'crane', 'SC-450', 'stacker_crane', 'SCR', 16, null, ['Trasloelevatore 2', 'Stacker crane 2']],
  ['A09', 'panel', 'QP-630', 'electrical_panel', 'QC1', 7, null, ['Quadro principale Q01', 'Main electrical panel Q01']],
  ['A10', 'plc', 'PC-1100', 'plc', 'QC1', 11, 13, ['Armadio PLC controllo linee', 'Line control PLC cabinet']],
  ['A11', 'panel', 'QP-630', 'electrical_panel', 'QC2', 12, null, ['Quadro distribuzione Q02', 'Distribution panel Q02']],
  ['A12', 'conveyor', 'BT-310', 'conveyor', 'MPS', 9, null, ['Nastro di trasferimento', 'Transfer belt conveyor']],
  ['A13', 'dispenser', 'PD-75', 'pallet_dispenser', 'MPS', 12, null, ['Distributore pallet', 'Pallet dispenser']],
  ['A14', 'conveyor', 'TX-220', 'conveyor', 'LB1', 13, null, ['Nastro telescopico baia 1', 'Loading bay 1 telescopic conveyor']],
  ['A15', 'bench', 'TC-500', 'test_bench', 'TB1', 13, 15, ['Banco collaudo 1', 'Test bench 1']],
  ['A16', 'drive', 'GD-180', 'drive', 'DRV', 36, null, ['Motoriduttore 2 sostitutivo', 'Replacement geared drive unit 2'], 'IT'],
  ['A17', 'scanner', 'BC-90', 'barcode_reader', 'QC1', 13, null, ['Lettore codice ingresso linea', 'Line infeed barcode scanner']],
  ['A18', 'scanner', 'BC-90', 'barcode_reader', 'L1', 33, null, ['Lettore codice ingresso linea sostitutivo', 'Replacement line infeed barcode scanner'], 'IT'],
];

const ASSET_INSTALL_REASON = ['Installazione iniziale dell’unità.', 'Initial installation of the unit.'];

// Six units (three per site) receive a second dated position once their area progresses.
const ASSET_MOVES = [
  ['A12', 20, 'L1', ['Spostato alla linea 1 dopo l’allestimento in zona spedizioni.', 'Moved to line 1 after staging in the shipping zone.']],
  ['A13', 24, 'LB2', ['Ricollocato alla baia di carico 2 per il flusso di spedizione.', 'Relocated to loading bay 2 for the shipping flow.']],
  ['A17', 18, 'L1', ['Montaggio definitivo all’ingresso della linea dopo la prova a banco.', 'Final mounting at the line infeed after bench testing.']],
];

const ASSET_REPLACEMENT_REASON = ['Installato come unità sostitutiva.', 'Installed as the replacement unit.'];

// Only NL-IT-01 records replacements: the register keeps the predecessor history
// closed at the effective instant and installs the successor in the same place.
const ASSET_REPLACEMENTS = [
  ['A04', 'A16', 36, ['Sostituito per rumore di cuscinetti rilevato durante le prove.', 'Replaced for bearing noise found during the trials.']],
  ['A17', 'A18', 33, ['Sostituito per letture incomplete durante le prove a carico.', 'Replaced for incomplete reads during the loaded flow tests.']],
];

// Each task carries its acceptance criterion in the creation event.
const TASKS = [
  ['4.1', 'mechanical', 'closed', ['Allineare i telai della linea 1', 'Align the line 1 frames'],
    ['Scostamento massimo di 2 mm su quattro telai.', 'Maximum deviation of 2 mm across four frames.']],
  ['4.1', 'mechanical', 'to_verify', ['Montare sei rulliere motorizzate', 'Fit six powered roller sections'],
    ['Sei rulliere girano libere a mano.', 'All six roller sections turn freely by hand.']],
  ['4.2', 'mechanical', 'in_progress', ['Posare i motoriduttori della linea 2', 'Fit the line 2 geared motors'],
    ['Tre motoriduttori hanno i fissaggi marcati.', 'All three geared motors have marked fixings.']],
  ['4.3', 'mechanical', 'todo', ['Centrare il nastro di trasferimento', 'Track the transfer belt'],
    ['Nessun contatto laterale durante tre giri.', 'There is no side contact over three revolutions.']],
  ['5.1', 'mechanical', 'closed', ['Montare i montanti della campata A', 'Erect the bay A uprights'],
    ['Otto montanti rilevati e misure registrate.', 'Eight uprights are surveyed and measurements recorded.']],
  ['5.2', 'mechanical', 'in_progress', ['Registrare le guide di ingresso', 'Adjust the infeed guides'],
    ['Due guide parallele allo scartamento di progetto.', 'Both guides are parallel at the design gauge.']],
  ['6.1', 'electrical', 'closed', ['Posare la passerella della linea 1', 'Install the line 1 cable tray'],
    ['Dodici metri posati e tutti i supporti fissati.', 'Twelve metres are installed and all supports secured.']],
  ['6.2', 'electrical', 'to_verify', ['Identificare i cavi di campo', 'Label the field cables'],
    ['Dodici cavi etichettati su entrambe le estremità.', 'Twelve cables carry labels at both ends.']],
  ['6.3', 'electrical', 'in_progress', ['Terminare i conduttori del quadro Q01', 'Terminate the Q01 panel conductors'],
    ['Venti terminazioni corrispondono allo schema di prova.', 'Twenty terminations match the test drawing.']],
  ['6.3', 'electrical', 'todo', ['Rilevare la continuità dei collegamenti', 'Record bonding continuity'],
    ['Quattro misure riportate nel verbale di prova.', 'Four readings are entered in the test record.']],
  ['7.1', 'controls', 'closed', ['Verificare gli ingressi del controllore', 'Check the PLC inputs'],
    ['Otto ingressi rispondono alla simulazione.', 'Eight inputs respond to simulation.']],
  ['7.2', 'controls', 'to_verify', ['Verificare i nodi della rete industriale', 'Check the industrial network nodes'],
    ['Tutti i sei nodi compaiono nella diagnostica.', 'All six nodes appear in diagnostics.']],
  ['7.3', 'controls', 'todo', ['Configurare la sequenza di accumulo', 'Configure the accumulation sequence'],
    ['Tre contenitori mantengono la distanza prevista.', 'Three totes maintain the specified spacing.']],
  ['8.1', 'controls', 'in_progress', ['Eseguire dieci cicli a vuoto', 'Run ten no-load cycles'],
    ['Dieci cicli registrati senza arresti inattesi.', 'Ten cycles are recorded without unexpected stops.']],
  ['8.2', 'controls', 'todo', ['Provare il trasferimento con carico campione', 'Test transfer with a trial load'],
    ['Cinque trasferimenti registrati senza inceppamenti.', 'Five transfers are recorded without jams.']],
  ['4.1', 'mechanical', 'in_progress', ['Ripristinare la tavola fermapiede', 'Reinstate the toe board'],
    ['Tavola riposizionata e fissaggi ricontrollati.', 'The toe board is refitted and its fixings rechecked.']],
  ['6.3', 'electrical', 'to_verify', ['Correggere la numerazione delle morsettiere', 'Correct the terminal block numbering'],
    ['Le etichette da 11 a 14 corrispondono alla distinta.', 'Labels 11 to 14 match the terminal schedule.']],
  ['4.3', 'mechanical', 'blocked', ['Montare i carter di ritorno', 'Fit the return guards'],
    ['Otto carter montati con fissaggi completi.', 'All eight guards are fitted with complete fixings.']],
];

const DEVIATIONS = [
  ['open', 'high', 'L2', ['Due carter mancanti', 'Two guards missing'],
    ['Ricevuti sei carter sugli otto imballati.', 'Six of the eight packed guards were received.']],
  ['open', 'low', 'ASRS', ['Quota di ingresso da confermare', 'Infeed height to confirm'],
    ['Il rilievo della guida non coincide con il disegno di montaggio.', 'The guide survey differs from the installation drawing.']],
  ['approved', 'medium', 'L2', ['Nuovo supporto per il ritorno del nastro', 'New belt return bracket'],
    ['La modifica evita interferenze con la traversa.', 'The change clears the cross member.']],
  ['approved', 'low', 'TEST', ['Ripetizione di un ciclo a vuoto', 'Repeat one no-load cycle'],
    ['Ripetere la prova dopo il riallineamento del sensore.', 'Repeat the test after realigning the sensor.']],
  ['in_progress', 'high', 'L1', ['Tavola fermapiede allentata', 'Loose toe board'],
    ['Manca un fissaggio sul lato di accesso al ponteggio.', 'One fixing is missing on the scaffold access side.']],
  ['in_progress', 'medium', 'ASRS', ['Guida di ingresso fuori quota', 'Infeed guide outside tolerance'],
    ['La squadra sta ripetendo il rilievo su quattro punti.', 'The crew is repeating the survey at four points.']],
  ['work_completed', 'medium', 'Q01', ['Etichette morsettiere invertite', 'Terminal labels swapped'],
    ['Corrette quattro etichette; resta il controllo indipendente.', 'Four labels have been corrected and await independent review.']],
  ['closed', 'low', 'TEST', ['Contenitore campione non identificato', 'Trial tote unlabelled'],
    ['Ripristinata l’identificazione e ripetuto il passaggio.', 'Identification was restored and the run repeated.']],
];

// One row per weekday, in story order: area, plan, actual, next step, optional obstruction.
const DIARY = [
  ['L1', ['Rilevare quattro telai', 'Survey four frames'], ['La squadra meccanica ha rilevato quattro telai.', 'The mechanical crew surveyed four frames.'], ['Fissare gli appoggi', 'Secure the supports']],
  ['YARD', ['Spostare due casse', 'Move two crates'], ['Una cassa è entrata al coperto.', 'One crate was moved under cover.'], ['Spostare la seconda cassa a piazzale asciutto', 'Move the second crate once the yard dries'], ['Pioggia: movimentazione sospesa nel piazzale.', 'Rain halted handling in the yard.']],
  ['L1', ['Posare sei rulliere', 'Fit six roller sections'], ['Quattro rulliere posate dalla squadra meccanica.', 'The mechanical crew fitted four roller sections.'], ['Completare le ultime due rulliere', 'Fit the last two roller sections']],
  ['ASRS', ['Montare quattro montanti', 'Erect four uprights'], ['Quattro montanti rilevati in campata A.', 'Four uprights were surveyed in bay A.'], ['Montare i quattro montanti restanti', 'Erect the four remaining uprights']],
  ['L1', ['Posare dodici metri di passerella', 'Fit twelve metres of cable tray'], ['La squadra elettrica ha posato dodici metri.', 'The electrical crew fitted twelve metres.'], ['Numerare le uscite', 'Number the outlets']],
  ['L2', ['Posare tre motoriduttori', 'Fit three geared motors'], ['Due motoriduttori sono fissati.', 'Two geared motors are secured.'], ['Attrezzare il terzo supporto', 'Prepare the third bracket']],
  ['ASRS', ['Verificare la quota di ingresso', 'Check the infeed height'], ['Rilevati quattro punti sulle guide.', 'Four points were surveyed on the guides.'], ['Riprendere dopo il riscontro tecnico', 'Resume after the technical decision'], ['Si attende la decisione tecnica sulla quota.', 'The technical decision on height is pending.']],
  ['Q01', ['Numerare venti morsetti', 'Number twenty terminals'], ['La squadra elettrica ha numerato venti morsetti.', 'The electrical crew numbered twenty terminals.'], ['Riscontrare la numerazione con la distinta', 'Check numbering against the schedule']],
  ['L2', ['Preparare il montaggio del nastro', 'Prepare for belt fitting'], ['Allestiti due punti di appoggio.', 'Two support points were prepared.'], ['Posare il tratto di ritorno', 'Fit the return section']],
  ['ASRS', ['Completare la campata A', 'Complete bay A'], ['Rilevati gli ultimi quattro montanti.', 'The last four uprights were surveyed.'], ['Installare due travi', 'Install two beams']],
  ['L2', ['Montare otto carter di ritorno', 'Fit eight return guards'], ['Contati sei carter; il montaggio resta sospeso.', 'Six guards were counted and fitting remains on hold.'], ['Sollecitare i due carter mancanti', 'Chase the two missing guards'], ['Consegna incompleta: mancano due carter.', 'Short delivery: two guards are missing.']],
  ['L2', ['Identificare dodici cavi', 'Label twelve cables'], ['La squadra elettrica ha etichettato dodici cavi.', 'The electrical crew labelled twelve cables.'], ['Controllare le etichette lato quadro', 'Check the panel-end labels']],
  ['Q01', ['Simulare otto ingressi', 'Simulate eight inputs'], ['Otto risposte registrate dalla squadra automazione.', 'The controls crew recorded eight responses.'], ['Verificare due uscite', 'Check two outputs']],
  ['Q01', ['Rilevare sei nodi di rete', 'Check six network nodes'], ['Trovati sei nodi e annotati gli indirizzi sul banco prova.', 'Six nodes were found and their addresses logged on the test bench.'], ['Ripetere il controllo a quadro chiuso', 'Repeat the check with the panel closed']],
  ['L1', ['Ispezionare il ponteggio di accesso', 'Inspect the access scaffold'], ['Un fissaggio della tavola fermapiede è allentato.', 'One toe board fixing is loose.'], ['Verificare il ripristino con la squadra meccanica', 'Review the repair with the mechanical crew'], ['Accesso al ponteggio sospeso.', 'Scaffold access is suspended.']],
  ['Q01', ['Correggere quattro etichette', 'Correct four terminal labels'], ['Sostituite le etichette da 11 a 14.', 'Labels 11 to 14 were replaced.'], ['Richiedere la verifica indipendente', 'Request independent verification']],
  ['TEST', ['Provare la sequenza a vuoto', 'Test the no-load sequence'], ['Registrati quattro cicli dalla squadra collaudo.', 'The test crew recorded four cycles.'], ['Proseguire fino a dieci cicli', 'Continue to ten cycles']],
  ['ASRS', ['Controllare due guide di ingresso', 'Check two infeed guides'], ['La squadra meccanica ha misurato due guide.', 'The mechanical crew measured two guides.'], ['Confermare lo scartamento', 'Confirm the guide gauge']],
  ['TEST', ['Identificare il contenitore campione', 'Label the trial tote'], ['Etichetta ripristinata e un passaggio ripetuto.', 'The label was restored and one pass repeated.'], ['Preparare i cinque passaggi a carico', 'Prepare five loaded passes']],
  ['TEST', ['Verificare il conteggio dei cicli', 'Verify the cycle count'], ['La squadra collaudo ha registrato altri tre cicli.', 'The test crew recorded three more cycles.'], ['Pianificare gli ultimi tre cicli', 'Schedule the last three cycles']],
];

const NIGHTS = [
  [4, 'L1', ['Completare due rulliere in turno notturno', 'Fit two roller sections on the night shift'],
    ['Una rulliera fissata prima delle 00:00 e una alle 01:20.', 'One roller section was secured before midnight and one at 01:20.'],
    ['Ricontrollare i fissaggi al cambio turno', 'Recheck the fixings at shift change']],
  [9, 'ASRS', ['Posizionare due travi della campata A', 'Position two beams in bay A'],
    ['Prima trave alle 23:10 e seconda alle 02:00.', 'The first beam was placed at 23:10 and the second at 02:00.'],
    ['Rilevare le quote delle travi', 'Survey the beam heights']],
  [14, 'Q01', ['Verificare due uscite al banco', 'Check two outputs on the test bench'],
    ['Prima uscita alle 22:40 e seconda alle 01:10.', 'The first output was checked at 22:40 and the second at 01:10.'],
    ['Confrontare i riscontri con la squadra elettrica', 'Review the findings with the electrical crew']],
  [19, 'TEST', ['Completare tre cicli a vuoto', 'Complete three no-load cycles'],
    ['Un ciclo alle 23:45 e due completati entro le 03:00.', 'One cycle ran at 23:45 and two more finished by 03:00.'],
    ['Consolidare il conteggio dei dieci cicli', 'Reconcile the total of ten cycles']],
];

// Four weekly batches of integrated trials follow the initial installation diary.
const TRIALS = [
  ['YARD', ['Preparare il lotto di prova', 'Prepare the trial batch'],
    ['Verificati gli identificativi dei contenitori.', 'Container identifiers checked.'],
    ['Portare il lotto alla linea 1', 'Move the batch to line 1']],
  ['L1', ['Provare il trasferimento a carico', 'Run the loaded transfer test'],
    ['Registrati cinque passaggi a carico.', 'Five loaded passes recorded.'],
    ['Controllare l’ingresso al magazzino', 'Check the store infeed']],
  ['ASRS', ['Provare il deposito e il prelievo', 'Test storage and retrieval'],
    ['Recuperati tutti i contenitori del lotto.', 'All containers in the batch were retrieved.'],
    ['Verificare i segnali di fine ciclo', 'Check end-of-cycle signals']],
  ['Q01', ['Verificare i segnali di fine ciclo', 'Check end-of-cycle signals'],
    ['Rilevati i riscontri sul quadro di prova.', 'Feedback signals were recorded at the test panel.'],
    ['Confrontare i riscontri con la sequenza', 'Compare feedback with the sequence']],
  ['TEST', ['Riesaminare le prove del lotto', 'Review the batch trials'],
    ['Esiti e misure raccolti nel verbale simulato.', 'Results and measurements recorded in the simulated test log.'],
    ['Aggiornare il riepilogo delle prove', 'Update the trial summary']],
];

// Working-day indices covered by the diary and attendance registers. The
// initial diary has twenty day entries and four weekly batches of five trials,
// so the fixture spans forty working days per site instead of stopping after
// the first four weeks.
const DIARY_WORKING_DAYS = DIARY.length + TRIALS.length * 4;

// Three declarations per site form the operational triad: one independently
// verified, one waiting for verification and one rejected with its reason.
// Percentages match the latest progress step of the named item (weighted 4.1 at
// 75%, quantity 6.2 at 75%, weighted 5.2 at 35%) and the acts follow the
// declaration module: editor declares, owner reconciles, never the author.
const PROGRESS_DECLARATIONS = [
  { itemIndex: 0, declaredPercent: 75, decision: 'verified', verifiedPercent: 75,
    declareTime: '09:00', decideTime: '11:00',
    note: ['Telai e rulliere montati al 75%: chiesta verifica indipendente.',
      'Conveyor frames and rollers fitted to 75%: independent verification requested.'],
    decisionNote: ['Verifica indipendente: quote e fissaggi dei telai conformi.',
      'Independent verification: frame levels and fixings conform.'] },
  { itemIndex: 7, declaredPercent: 75, decision: 'declared', declareTime: '10:00',
    note: ['Cavi posati ed etichettati al 75%: in attesa di verifica indipendente.',
      'Cables installed and labelled to 75%: awaiting independent verification.'] },
  { itemIndex: 2, declaredPercent: 35, decision: 'rejected', declareTime: '10:30', decideTime: '11:30',
    note: ['Travi e guide montate al 35%: richiesta verifica delle quote.',
      'Beams and guide rails fitted to 35%: level verification requested.'],
    decisionNote: ['Manca il verbale di controllo delle guide: ripresentare la dichiarazione con il riscontro quote.',
      'The guide inspection record is missing: redeclare with the level survey attached.'] },
];

const PEOPLE = {
  IT: [
    'Nerivo Tramagel', 'Livessa Broccen', 'Taverno Filorosso', 'Orelva Spondiva',
    'Dacivel Norcast', 'Lumitra Varosel', 'Ralvian Corbesc', 'Ilevara Muntesc',
    'Nivestra Veltoluce', 'Valmero Ramefitto', 'Dorelin Cernavel', 'Miralba Datifilo',
    'Silveto Listarovo', 'Anveria Palturel',
  ],
  UK: [
    'Tavren Flintmere', 'Elvara Coilfen', 'Bramwick Siltbrook', 'Marnelle Wakeforge',
    'Dagmir Zelowik', 'Veliska Drzewan', 'Jarevik Smolaryn', 'Milveta Borzewik',
    'Fenwick Copperquill', 'Norabelle Wirehurst', 'Zorvian Rzedlow', 'Linvara Gridmarsh',
    'Eldran Nacrewharf', 'Varlen Wrzosvek',
  ],
};

// F-11 — one derivation of "the last person of a discipline" feeds both the
// registry rows and the account names, so a site account can never carry a
// name other than the one of the person registry_account_links points at. The
// partition mirrors the attendance partition: indexes 0-7 mechanical, 8-11
// electrical, 12 and beyond controls.
const disciplineFor = index => (index < 8 ? 'mechanical' : index < 12 ? 'electrical' : 'controls');
const lastOfDiscipline = (people, discipline) => {
  const indexes = people.map((_, index) => index).filter(index => disciplineFor(index) === discipline);
  return indexes[indexes.length - 1];
};
// addRegistry links the site accounts to the team leads in this order: owner,
// editor and verifier take the last person of the mechanical, electrical and
// controls partition, following REGISTRY_TEAMS.
const SITE_ACCOUNT_ROLES = ['owner', 'editor', 'verifier'];
const linkedPersonName = (jurisdiction, role) => {
  const people = PEOPLE[jurisdiction];
  const [discipline] = REGISTRY_TEAMS[SITE_ACCOUNT_ROLES.indexOf(role)];
  return people[lastOfDiscipline(people, discipline)];
};

// Logins, emails, ids and roles are unchanged: only the display name of the
// three linked accounts per site follows their person. The portfolio accounts
// are not linked to a person and keep their office names. F-14: the three
// viewer accounts hold the same authorising role as each other and the same
// site preset as every other member, so their names declare that role. A name
// that reads as an appointment ("… Review") would suggest a professional role
// or a scoped permission the seed does not grant.
const ACCOUNTS = [
  ['owner.it', linkedPersonName('IT', 'owner'), 'owner'], ['editor.it', linkedPersonName('IT', 'editor'), 'editor'],
  ['verifier.it', linkedPersonName('IT', 'verifier'), 'verifier'], ['owner.uk', linkedPersonName('UK', 'owner'), 'owner'],
  ['editor.uk', linkedPersonName('UK', 'editor'), 'editor'], ['verifier.uk', linkedPersonName('UK', 'verifier'), 'verifier'],
  ['viewer', 'Northline Portfolio viewer', 'viewer'],
  ['viewer.schedule', 'Northline Schedule viewer', 'viewer'],
  ['viewer.logistics', 'Northline Logistics viewer', 'viewer'],
  ['owner.delivery', 'Northline Delivery Office', 'owner'],
  ['owner.hse', 'Northline Safety Office', 'owner'],
].map(([login, name, role]) => ({ id: id('user', login), email: `${login}@northline.invalid`, login, name, role }));

const CERTIFICATES = [
  ['qualification', -45, 'Abilitazione PLE', 'MEWP operator qualification'],
  ['qualification', -16, 'Abilitazione carrello elevatore', 'Forklift operator qualification'],
  ['training', -7, 'Formazione lavori in quota', 'Work at height training'],
  ['training', 5, 'Formazione primo soccorso', 'First aid training'],
  ['training', 12, 'Formazione antincendio', 'Fire warden training'],
  ['qualification', 96, 'Abilitazione PLE', 'MEWP operator qualification'],
  ['training', 149, 'Formazione sicurezza elettrica', 'Electrical safety training'],
  ['training', 180, 'Formazione accesso al cantiere', 'Site induction training'],
  ['training', 210, 'Formazione su rischi di interferenza', 'Training on risks from overlapping work'],
  ['qualification', 279, 'Abilitazione carrello elevatore', 'Forklift operator qualification'],
];

const TOOLS = [
  ['mechanical', 'in_use', 'L1', 'Piattaforma a pantografo', 'Scissor lift'],
  ['mechanical', 'available', 'YARD', 'Carrello elevatore', 'Forklift'],
  ['mechanical', 'in_use', 'ASRS', 'Chiave dinamometrica', 'Torque wrench'],
  ['mechanical', 'maintenance', 'YARD', 'Paranco a catena', 'Chain hoist'],
  ['electrical', 'in_use', 'Q01', 'Misuratore di isolamento', 'Insulation tester'],
  ['electrical', 'available', 'L2', 'Scala portatile', 'Portable ladder'],
  ['controls', 'in_use', 'TEST', 'Banco prova segnali', 'Signal test bench'],
  ['mechanical', 'retired', 'YARD', 'Carrello portautensili', 'Tool trolley'],
];

const HSE_EVENTS = [
  ['near_miss', 'high', 1, 'YARD', 1, ['Una cassa si è spostata senza urtare persone.', 'A crate shifted clear of personnel.'], ['Sospendere la movimentazione e ripristinare l’area delimitata.', 'Pause handling and reinstate the exclusion area.']],
  ['near_miss', 'medium', 3, 'ASRS', 1, ['Il bordo del vano è rimasto esposto durante lo spostamento di una protezione.', 'The floor opening was exposed while a barrier was moved.'], ['Ripristinare la barriera del vano.', 'Reinstate the floor opening barrier.']],
  ['near_miss', 'medium', 5, 'L2', 1, ['Una scala portatile si è spostata prima dell’uso.', 'A portable ladder shifted before use.'], ['Ritirare la scala per un controllo.', 'Withdraw the ladder for inspection.']],
  ['near_miss', 'high', 7, 'Q01', 2, ['Percorso di accesso al quadro Q01 intercettato da un carrello.', 'A trolley crossed the Q01 panel access route.'], ['Separare il percorso del carrello.', 'Separate the trolley route.']],
  ['accident', 'low', 8, 'L2', 1, ['Piccolo taglio durante la movimentazione di un profilo.', 'Minor cut while handling a profile.'], ['Prestato primo soccorso e segregato il profilo.', 'First aid was given and the profile set aside.']],
  ['accident', 'medium', 10, 'YARD', 1, ['Contusione durante lo scarico dei carter.', 'Bruising during unloading of the guards.'], ['Sospeso lo scarico e prestato primo soccorso.', 'Unloading was paused and first aid given.']],
  ['observation', 'medium', 11, 'Q01', 0, ['L’accesso al quadro elettrico è ingombrato da un contenitore.', 'A container obstructs access to the electrical panel.'], ['Sgomberare la fascia di accesso.', 'Clear the marked access area.']],
  ['observation', 'low', 12, 'ASRS', 0, ['Un paio di occhiali dei DPI ha una lente graffiata.', 'One pair of PPE glasses has a scratched lens.'], ['Sostituire gli occhiali.', 'Replace the glasses.']],
  ['observation', 'high', 14, 'L1', 0, ['Fissaggio mancante sulla tavola fermapiede del ponteggio.', 'One scaffold toe board fixing is missing.'], ['Sospendere l’accesso e ripristinare il fissaggio.', 'Close access and reinstate the fixing.']],
  ['observation', 'low', 17, 'YARD', 0, ['La segnaletica pedonale dell’area di carico è poco visibile.', 'Pedestrian markings at the loading bay are hard to see.'], ['Rinnovare le marcature del percorso.', 'Renew the route markings.']],
];

const INSPECTIONS = [
  ['scaffolding', 4, 'internal', 'pass', null, null],
  ['ppe', 8, 'internal', 'pass', null, null],
  ['ppe', 12, 'external', 'pass_with_notes', 'eye_protection', ['Sostituire gli occhiali con la lente graffiata.', 'Replace the glasses with the scratched lens.']],
  ['scaffolding', 14, 'external', 'fail', 'toe_boards', ['Accesso sospeso. Ripristinare il fissaggio e ricontrollare (DEV-05).', 'Access suspended. Reinstate and recheck the fixing (DEV-05).']],
];

// One pass over the literal-date fixtures, matching the demo seed. The reference
// day is the source of every derived day: day() and stamp() resolve the working
// window ending at REFERENCE_DAY, site.start carries the site window, and the
// offsets in these registers are relative to them, so they follow the shift and
// must not be shifted twice. Today the walk only sees offsets, but a literal date
// added to any of these registers moves with the reference day instead of
// stranding the fixture in November.
shiftFixtureDates([DOCUMENTS, CORRESPONDENCE, NCRS, WIRS, ITPS, PUNCHES, TASKS, DEVIATIONS, DIARY, NIGHTS, TRIALS, PEOPLE,
  CERTIFICATES, TOOLS, HSE_EVENTS, INSPECTIONS, ASSETS, ASSET_MOVES, ASSET_REPLACEMENTS], SITE_DELTA);

export function buildDataset() {
  // The object list is derived from this build, not accumulated across calls:
  // an apply, a reset and an upload-only retry may run in one process, and a
  // second build must not duplicate every declared locator.
  attachmentObjects.length = 0;
  const tables = new Map();
  const add = (table, row) => {
    if (!tables.has(table)) tables.set(table, []);
    tables.get(table).push(row);
  };
  for (const site of SITES) {
    add('sites', { id: id(site.code), code: site.code, name: site.name, location: site.location,
      jurisdiction: site.jurisdiction, time_zone: site.timeZone,
      // The preset is 'full' so every seeded member can open the registers the
      // fixtures populate. Documents and quality are strict modules excluded
      // from the default preset, and a demo user who cannot open them sees the
      // work attributed to their own account as missing.
      module_preset: 'full',
      start_date: site.start, end_date: site.finish, created_at: at(site.start, RECORD_TIMES.created) });
  }
  for (const user of ACCOUNTS) {
    add('users', { id: user.id, email: user.email, name: user.name, password_algo: 'scrypt', created_at: at(SITES[0].start, RECORD_TIMES.created) });
  }
  for (const site of SITES) {
    const languageIndex = { it: 0, en: 1 }[site.contentLanguage];
    const local = pair => pair[languageIndex];
    const key = (...parts) => id(site.code, ...parts);
    // Day offsets name working days in the site's national calendar. The
    // window is the DIARY_WORKING_DAYS working days ending at the reference
    // day: the last working day on or before REFERENCE_DAY is the final diary,
    // attendance and progress day, so no seeded work is booked after the demo
    // day. Offset zero opens on the first working day of that window; later
    // offsets skip weekends and holidays instead of putting work on
    // non-working days.
    const windowEnd = isWorkingDay(REFERENCE_DAY, site.jurisdiction)
      ? REFERENCE_DAY
      : previousWorkingDay(REFERENCE_DAY, site.jurisdiction);
    const windowStart = workingDayOffset(windowEnd, -(DIARY_WORKING_DAYS - 1), site.jurisdiction);
    const calendarDays = new Map();
    const day = index => {
      if (!calendarDays.has(index)) calendarDays.set(index, workingDayAt(windowStart, index, site.jurisdiction));
      return calendarDays.get(index);
    };
    const wbsId = code => key('wbs', code);
    const scope = { site_id: key() };
    const stamp = index => at(day(index), RECORD_TIMES.created);
    const company = discipline => local(COMPANIES[discipline]);
    const account = role => ACCOUNTS.find(user => user.login === `${role}.${site.jurisdiction.toLowerCase()}`);
    const owner = account('owner'), editor = account('editor'), verifier = account('verifier');
    const area = code => local(AREAS[code]);
    const addSite = (table, row) => add(table, { ...scope, ...row });
    // Reference-relative beats resolve from the same window end as day():
    // the last working day on or before REFERENCE_DAY, so a beat and a window
    // day never disagree about where the reference sits on the calendar.
    const refDay = offset => workingDayOffset(windowEnd, offset, site.jurisdiction);
    // The published snapshot always covers the Monday-to-Monday week before the
    // requested reference week. Week-relative dates count calendar days from
    // that Monday: frozen commitments stay inside the snapshot week.
    const snapshotWeekStart = addDays(mondayOf(REFERENCE_DAY), -7);
    const weekDay = offset => addDays(snapshotWeekStart, offset);
    const context = { site, key, day, stamp, wbsId, owner, editor, verifier, local, company, area, add, addSite,
      refDay, weekDay };

    for (const user of ACCOUNTS) {
      if (['editor', 'verifier'].includes(user.role) && user !== editor && user !== verifier) continue;
      const otherSiteOwner = user.role === 'owner' && /[.](it|uk)$/.test(user.login) && user !== owner;
      addSite('site_members', { user_id: user.id, role: otherSiteOwner ? 'viewer' : user.role });
    }
    for (const [index, [code, it, en, start, finish, hours, zone]] of WBS.entries()) {
      const parent = code.split('.')[0];
      addSite('project_structure', {
        id: wbsId(code), parent_id: parent === code ? null : wbsId(parent), wbs_code: code, description: local([it, en]),
        level: parent === code ? 0 : 1, sort_order: index + 1, summary_task: WBS.some(([child]) => child.startsWith(`${code}.`)),
        planned_start: at(addDays(site.start, start), '08:00'), planned_finish: at(addDays(site.start, finish), RECORD_TIMES.plannedFinish),
        planned_hours: hours, section: area(zone), plc_area: zone, is_synthetic: true, created_at: at(site.start, RECORD_TIMES.created),
      });
    }
    addTasksAndDiary(context);
    addProgress(context);
    addProgressDeclarations(context);
    addAttendance(context);
    addDeviations(context);
    addSafety(context);
    addLogistics(context);
    addPlaces(context);
    addAssets(context);
    addRegistry(context);
    addDocumentsAndCorrespondence(context);
    addNcrs(context);
    addItpPoints(context);
    addWirs(context);
    addPunchItems(context);
    addWeeklyCommitments(context);
    addHandoverDossier(context);
  }
  return tables;
}

function addTasksAndDiary({ site, key, day, stamp, wbsId, owner, editor, verifier, local, company, area, add, addSite, refDay }) {
  for (const [index, [wbsCode, discipline, status, title, criterion]] of TASKS.entries()) {
    const taskId = key('task', index);
    const created = Math.min(index, 14);
    const zone = WBS.find(([code]) => code === wbsCode)[6];
    const submitted = status === 'to_verify' || status === 'closed';
    const declaredAt = submitted ? at(day(created + 1), RECORD_TIMES.declared) : null;
    const verifiedAt = status === 'closed' ? at(day(created + 2), RECORD_TIMES.verified) : null;
    const blocked = status === 'blocked';
    const corrective = index === 15 || index === 16;
    // The due date counts working days from the reference day with a
    // deterministic mixed offset (about -10 to +10 by index), so the seed
    // shows overdue and upcoming work at once: some due dates land before
    // REFERENCE_DAY, some after. The offset never reaches back past the
    // verification stamps (created + 2 stays within the first half of the
    // window), so a closed task is always verified before its due date.
    const dueOffset = ((index + 1) * 13) % 21 - 10;
    addSite('tasks', {
      id: taskId, wbs_id: wbsId(wbsCode), title: local(title), area: area(zone), company: company(discipline),
      executor: editor.name, verifier: verifier.name, executor_id: editor.id, verifier_id: verifier.id,
      priority: blocked || corrective ? 'high' : ['normal', 'high', 'low'][index % 3],
      due_date: refDay(dueOffset), status, created_at: at(day(created), RECORD_TIMES.created),
      blocked_from: blocked ? 'todo' : null, submitted_by: submitted ? editor.name : null,
      submitted_by_id: submitted ? editor.id : null, kind: corrective ? 'corrective' : null,
      declared_at: declaredAt, verified_at: verifiedAt,
    });
    const event = (time, actor, from, to, action, note, reason = '') => add('task_events', {
      task_id: taskId, at: time, actor: actor.name, from_status: from, to_status: to, action, note: local(note), reason,
    });
    event(at(day(created), RECORD_TIMES.created), owner, 'todo', 'todo', 'create',
      [`Criterio di accettazione: ${criterion[0]}`, `Acceptance criterion: ${criterion[1]}`]);
    if (blocked) event(at(day(created), RECORD_TIMES.booked), editor, 'todo', 'blocked', 'block',
      ['Montaggio rinviato.', 'Fitting deferred.'], local(['Mancano due carter.', 'Two guards are missing.']));
    if (status === 'in_progress' || submitted) event(at(day(created), RECORD_TIMES.booked), editor, 'todo', 'in_progress', 'start',
      ['Avviato il lavoro nell’area assegnata.', 'Work started in the assigned area.']);
    if (declaredAt) event(declaredAt, editor, 'in_progress', 'to_verify', 'submit',
      ['Lavoro dichiarato eseguito. Richiesto controllo indipendente.', 'Work reported complete. Independent review requested.']);
    if (verifiedAt) event(verifiedAt, verifier, 'to_verify', 'closed', 'verify',
      ['Verifica indipendente eseguita. Criterio soddisfatto.', 'Independent review complete. Criterion met.']);
  }
  const entry = (index, shift, zone, plan, actual, next, obstruction) => {
    const diaryId = key('diary', index, shift);
    const date = day(index);
    const createdAt = shift === 'day' ? stamp(index) : at(addDays(date, 1), '03:00');
    addSite('diary', {
      id: diaryId, operational_date: date, shift, plan: `${area(zone)}. ${local(plan)}.`,
      actual: local(actual), next_step: `${local(next)}.`,
      impediments: local(obstruction ?? ['Nessun impedimento registrato.', 'No issues recorded.']),
      time_zone: site.timeZone, day_cutoff_time: '06:00', created_at: createdAt,
    });
    // The diary register accepts only PDF and image attachments. The one-page
    // PDF is built from the entry text in memory: with --upload-attachments
    // those exact bytes are uploaded at the same locator, so the demo opens a
    // real file the register itself would have accepted.
    const filename = `synthetic-${site.code}-${date}-${shift}.pdf`;
    const pdf = diaryPdf(filename, local(actual));
    noteAttachmentObject(pdf, `synthetic/northline/${site.code}/diary/${filename}`, 'application/pdf');
    addSite('attachments', {
      id: key('diary-attachment', index, shift), entity_type: 'diary', entity_id: diaryId,
      filename, mime: 'application/pdf', size: pdf.length,
      content_sha256: createHash('sha256').update(pdf).digest('hex'),
      storage_locator: `synthetic/northline/${site.code}/diary/${filename}`,
      uploaded_by: editor.id, created_at: createdAt,
    });
  };
  for (const [index, content] of DIARY.entries()) entry(index, 'day', ...content);
  for (const [index, ...content] of NIGHTS) entry(index, 'night', ...content);
  for (let batch = 1; batch <= 4; batch++) {
    for (const [offset, [zone, plan, actual, next]] of TRIALS.entries()) {
      entry(DIARY.length + (batch - 1) * TRIALS.length + offset, 'day', zone, plan,
        [`Lotto ${batch}. ${actual[0]}`, `Batch ${batch}. ${actual[1]}`], next);
    }
  }
}

function addProgress({ key, stamp, wbsId, owner, editor, local, area, add, addSite }) {
  // Quantity and yes/no examples use the supported percentage scale. The binary examples only use 0 or 100.
  const types = [
    ['weighted', ['Montaggio a fasi ponderate', 'Weighted installation steps'], [
      ['prepare', 20, 'Predisposizione', 'Preparation'], ['install', 60, 'Montaggio', 'Installation'],
      ['review', 20, 'Controllo', 'Review'],
    ]],
    ['quantity_pct', ['Quantità montata (%)', 'Installed quantity (%)'], [['installed', 100, 'Quota montata', 'Installed share']]],
    ['binary_pct', ['Esito sì/no (0/100%)', 'Yes/no outcome (0/100%)'], [['verified', 100, 'Esito registrato', 'Recorded outcome']]],
  ];
  for (const [code, name, steps] of types) {
    const typeId = key('progress-type', code);
    addSite('progress_types', { id: typeId, code, name: local(name), created_by: owner.id, created_at: stamp(0) });
    for (const [index, [step, weight, it, en]] of steps.entries()) {
      add('progress_type_steps', { id: key('progress-step', code, step), progress_type_id: typeId, position: index + 1,
        code: step, description: local([it, en]), weight });
    }
  }

  const items = [
    ['4.1', 0, [[100, 100], [25, 75], [0, 50]]],
    ['4.2', 0, [[100, 100], [0, 50], [0, 0]]],
    ['5.2', 0, [[50, 100], [0, 25], [0, 0]]],
    ['6.3', 0, [[100, 100], [50, 100], [0, 75]]],
    ['4.3', 1, [[0, 1]], 4], ['5.1', 1, [[4, 8]], 8], ['6.1', 1, [[6, 12]], 12], ['6.2', 1, [[4, 12]], 16],
    ['7.1', 2, [[100]]], ['7.2', 2, [[100]]], ['8.1', 2, [[0]]], ['8.2', 2, [[0]]],
  ];
  for (const [index, [wbsCode, typeIndex, samples, target]] of items.entries()) {
    const [, it, en, , , hours, zone] = WBS.find(([code]) => code === wbsCode);
    const [type, , steps] = types[typeIndex];
    const itemId = key('progress-item', index);
    addSite('site_progress_items', { id: itemId, wbs_id: wbsId(wbsCode), description: local([it, en]), section: area(zone),
      plc_area: zone, progress_pct: [50, 30, 10, 85, 20, 100, 75, 50, 100, 0, 0, 0][index],
      planned_progress_pct: [80, 55, 40, 95, 40, 100, 100, 75, 100, 100, 60, 30][index],
      planned_start: stamp(0), planned_finish: stamp(19), planned_hours: hours,
      source_row: index + 1, created_at: stamp(0),
      progress_type_id: key('progress-type', type) });
    for (const [stepIndex, [step]] of steps.entries()) {
      const stepId = key('progress-step', type, step);
      const values = target ? samples[stepIndex].map(quantity => quantity / target * 100) : samples[stepIndex];
      add('site_progress_item_steps', { id: key('progress-state', index, step), site_progress_item_id: itemId,
        progress_type_step_id: stepId, wbs_id: wbsId(wbsCode), percent: values.at(-1), updated_by: editor.id, updated_at: stamp(19) });
      for (const [sample, percent] of values.entries()) {
        addSite('progress_entries', { id: key('progress-entry', index, step, sample), site_progress_item_id: itemId,
          progress_type_step_id: stepId, percent, recorded_at: stamp(sample === values.length - 1 ? 19 : 9), recorded_by: editor.id });
      }
    }
  }
}

// Mirrors server/audit.mjs appendAuditEvent for the declaration slice: the
// seeded audit rows are the same persisted snapshot and diff the module writes
// on those acts, with deterministic ids so a rebuild reproduces them.
const AUDIT_METADATA = new Set(['id', 'site_id', 'created_at', 'updated_at', 'deleted_at']);
function declarationAuditChanges({ action, before, after, note }) {
  const snapshot = row => JSON.parse(JSON.stringify({ ...row, deleted_at: row.deleted_at ?? null }));
  const row = snapshot(action === 'delete' ? before : after);
  let changes;
  if (['update', 'move', 'archive', 'revoke'].includes(action)) {
    const previous = snapshot(before);
    changes = Object.fromEntries(Object.entries(row)
      .filter(([key, value]) => !AUDIT_METADATA.has(key) && value !== previous[key])
      .map(([key, value]) => [key, { from: previous[key], to: value }]));
  } else {
    changes = action === 'create'
      ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
      : row;
  }
  if (note != null) changes.note = note;
  return changes;
}

function addProgressDeclarations({ key, day, editor, owner, local, add }) {
  const siteId = key();
  for (const spec of PROGRESS_DECLARATIONS) {
    const declarationId = key('progress-declaration', spec.itemIndex);
    const declaredAt = at(day(20), spec.declareTime);
    const declaredNote = local(spec.note);
    const base = {
      id: declarationId,
      site_id: siteId,
      site_progress_item_id: key('progress-item', spec.itemIndex),
      declared_percent: spec.declaredPercent,
      declared_by: editor.id,
      declared_at: declaredAt,
      note: declaredNote,
      state: 'declared',
      verified_percent: null,
      verified_by: null,
      verified_at: null,
      version: 1,
      created_at: declaredAt,
      updated_at: declaredAt,
    };
    const decided = spec.decision !== 'declared';
    const decidedAt = decided ? at(day(21), spec.decideTime) : null;
    const verified = spec.decision === 'verified';
    const current = decided ? {
      ...base,
      state: verified ? 'verified' : 'rejected',
      verified_percent: verified ? spec.verifiedPercent : null,
      verified_by: verified ? owner.id : null,
      verified_at: verified ? decidedAt : null,
      version: 2,
      updated_at: decidedAt,
    } : base;
    add('progress_declarations', current);
    const eventRow = (version, event, fromPercent, toPercent, actorId, when, note) => ({
      id: key('progress-declaration-event', spec.itemIndex, version),
      declaration_id: declarationId,
      site_id: siteId,
      event,
      from_percent: fromPercent,
      to_percent: toPercent,
      actor_id: actorId,
      at: when,
      note,
      version,
    });
    add('progress_declaration_events',
      eventRow(1, 'declared', null, spec.declaredPercent, editor.id, declaredAt, declaredNote));
    const auditRow = (step, action, actorId, when, changes) => ({
      id: key('progress-declaration-audit', spec.itemIndex, step),
      site_id: siteId,
      entity_type: 'progress_declaration',
      entity_id: declarationId,
      action,
      at: when,
      actor: actorId,
      changes: JSON.stringify(changes),
    });
    add('audit_events', auditRow('create', 'create', editor.id, declaredAt, declarationAuditChanges({
      action: 'create', after: base, note: `Declared ${spec.declaredPercent}%`,
    })));
    if (decided) {
      const decisionNote = local(spec.decisionNote);
      add('progress_declaration_events',
        eventRow(2, spec.decision, spec.declaredPercent, verified ? spec.verifiedPercent : null,
          owner.id, decidedAt, decisionNote));
      add('audit_events', auditRow(verified ? 'verified' : 'rejected', 'update', owner.id, decidedAt,
        declarationAuditChanges({
          action: 'update', before: base, after: current,
          note: verified ? `Verified ${spec.verifiedPercent}%` : `Rejected: ${decisionNote}`,
        })));
    }
  }
}

function addAttendance({ site, key, day, stamp, editor, local, company, addSite }) {
  const people = PEOPLE[site.jurisdiction];
  const shiftLead = people.length - 1;
  for (const [index, name] of people.entries()) {
    const [first, last] = name.split(' ');
    const employeeId = key('employee', index);
    const [discipline, qualification, crew] = [
      ['mechanical', ['Montatore meccanico', 'Mechanical fitter'], ['Squadra montaggi', 'Installation crew']],
      ['electrical', ['Cablatore', 'Electrical fitter'], ['Squadra cablaggi', 'Wiring crew']],
      ['controls', ['Tecnico automazione', 'Controls technician'], ['Squadra prove', 'Test crew']],
    ][index < 8 ? 0 : index < 12 ? 1 : 2];
    addSite('employees', { id: employeeId, employee_no: number('NL-E', index), first_name: first, last_name: last,
      company: company(discipline), qualification: local(qualification), team: local(crew), supervisor: editor.name, created_at: stamp(0) });
    for (let dayIndex = 0; dayIndex < DIARY_WORKING_DAYS; dayIndex++) {
      const workDayId = key('work-day', index, dayIndex);
      const night = index >= 11 && NIGHTS.some(([nightDay]) => nightDay === dayIndex);
      const extendedShift = !night && (dayIndex + index) % 7 === 0;
      const hours = extendedShift ? 9 : 8;
      const booked = [dayIndex % shiftLead, (dayIndex + 5) % shiftLead, shiftLead].includes(index);
      const sourceHours = booked ? (night ? 6 : 7.5) : 0;
      addSite('work_days', { id: workDayId, employee_id: employeeId, operational_date: day(dayIndex),
        shift: night ? 'night' : 'day', start_time: night ? '21:00:00' : '06:00:00',
        finish_time: night ? '05:00:00' : extendedShift ? '15:00:00' : '14:00:00',
        work_time: hours, booked_hours: sourceHours, open_hours: hours - sourceHours, created_at: stamp(dayIndex) });
      if (booked) addSite('time_bookings', { id: key('booking', index, dayIndex), work_day_id: workDayId,
        site_progress_item_id: key('progress-item', (dayIndex + index) % 12), hours: night ? 5.5 : [6, 7, 7.5][dayIndex % 3],
        created_by: editor.id, created_at: night ? at(addDays(day(dayIndex), 1), '06:00') : at(day(dayIndex), RECORD_TIMES.booked) });
    }
  }
  for (const [index, [category, offset, it, en]] of CERTIFICATES.entries()) {
    const expires = addDays(REFERENCE_DAY, offset);
    addSite('employee_certifications', { id: key('certification', index), employee_id: key('employee', index % people.length),
      category, name: local([it, en]), issuer: local(['Ente di prova simulato', 'Simulated assessment provider']),
      issued_on: addDays(expires, -365), expires_on: expires,
      outcome: null, created_at: stamp(19), updated_at: stamp(19) });
  }
}

function addDeviations({ key, stamp, owner, editor, local, add, addSite }) {
  for (const [index, [status, priority, zone, title, description]] of DEVIATIONS.entries()) {
    const created = [10, 6, 8, 12, 14, 14, 15, 17][index];
    addSite('deviations', {
      id: key('deviation', index), deviation_no: number('DEV', index), title: local(title),
      problem_description: local(description), status, priority, plc_area: zone, author: owner.name, assigned_to: editor.name,
      creation_date: stamp(created), approved_date: status === 'open' ? null : stamp(created),
      due_date: stamp(Math.min(created + 3, 19)), closed_date: status === 'closed' ? stamp(19) : null,
      created_at: stamp(created),
    });
  }
  for (const [deviation, task] of [[4, 15], [6, 16]]) {
    add('deviation_links', { deviation_id: key('deviation', deviation), entity_type: 'task', entity_id: key('task', task) });
  }
  const impactId = key('cost-impact', 'guard-shortfall');
  addSite('cost_impacts', { id: impactId, title: local(['Fermo montaggio per carter mancanti', 'Fitting delay due to missing guards']),
    status: 'open', claim_amount: 480, created_by: owner.id, created_at: stamp(10) });
  add('cost_impact_deviations', { cost_impact_id: impactId, deviation_id: key('deviation', 0) });
}

function addSafety({ site, key, day, stamp, verifier, local, company, area, add, addSite }) {
  for (const [index, [discipline, status, zone, it, en]] of TOOLS.entries()) {
    addSite('tools', { id: key('tool', index), code: number('NL-T', index), name: local([it, en]), status,
      company: company(discipline), location: area(zone), created_at: stamp(0), updated_at: stamp(19),
      notes: status === 'in_use' ? local(['Consegnata alla squadra incaricata.', 'Issued to the assigned crew.']) : null });
  }
  for (const [index, [type, severity, dayIndex, zone, persons, notes, measures]] of HSE_EVENTS.entries()) {
    addSite('hse_events', { id: key('hse-event', index), event_no: number('NL-HSE', index), type, severity, occurred_on: day(dayIndex),
      location: area(zone), persons_involved: persons, notes: local(notes), measures: local(measures),
      deviation_id: index === 8 ? key('deviation', 4) : null, created_at: stamp(dayIndex), updated_at: stamp(dayIndex) });
  }
  const templateFor = category => findTemplate(`${site.jurisdiction.toLowerCase()}_${category}`);
  // The asset form requires a supported checklist. Other subjects appear in the event register.
  for (const [category, code, name] of [
    ['scaffolding', 'NL-H-A01', ['Ponteggio di accesso linea 1', 'Line 1 access scaffold']],
    ['ppe', 'NL-H-A02', ['DPI della squadra montaggi', 'Installation crew PPE']],
  ]) {
    const template = templateFor(category);
    addSite('hse_assets', { id: key('hse-asset', category), kind: template.kind, category: template.category,
      name: local(name), code, template_code: template.code, created_at: stamp(0), updated_at: stamp(0) });
  }
  for (const [index, [category, dayIndex, mode, outcome, exception, note]] of INSPECTIONS.entries()) {
    const template = templateFor(category);
    const inspectionId = key('hse-inspection', index);
    const performed = day(dayIndex);
    // These are historical snapshots of the eight checks carried out during each visit.
    addSite('hse_inspections', { id: inspectionId, asset_id: key('hse-asset', category), performed_on: performed,
      performed_by: mode === 'internal' ? verifier.name : local(['Referente HSE Ruvensal', 'Greyspindle HSE Reviewer']),
      performer_role: local(['Verifica HSE', 'HSE reviewer']), mode, outcome, notes: note ? local(note) : null,
      next_due_on: outcome === 'fail' ? addDays(performed, 2) : null, created_at: stamp(dayIndex), updated_at: stamp(dayIndex) });
    const exceptionCode = site.jurisdiction === 'UK' && exception === 'toe_boards' ? 'edge_protection' : exception;
    for (const [position, item] of template.items.slice(0, 8).entries()) {
      const defect = item.code === exceptionCode;
      add('hse_inspection_items', { id: key('hse-inspection-item', index, item.code), inspection_id: inspectionId,
        item_code: item.code, label: item.label, position, result: defect ? 'not_ok' : 'ok', note: defect ? local(note) : null });
    }
  }
}

function addLogistics({ key, day, stamp, wbsId, local, company, add, addSite }) {
  const orders = [
    ['in_execution', ['Carter in consegna frazionata.', 'Guards being delivered in batches.'], [
      ['4.3', 8, 'in_execution', 'Carter di ritorno', 'Return guards'],
      ['4.2', 4, 'in_execution', 'Supporti per motoriduttori', 'Geared motor brackets'],
    ]],
    ['open', ['Conferma del fornitore ricevuta; ritiro da concordare.', 'Supplier confirmation received; collection to be arranged.'], [
      ['6.3', 12, 'in_execution', 'Morsetti numerati', 'Numbered terminal blocks'],
    ]],
    ['completed', ['Fornitura ricevuta integralmente.', 'Delivery received in full.'], [
      ['6.1', 12, 'completed', 'Sezioni di passerella da un metro', 'One-metre cable tray sections'],
    ]],
  ];
  const unit = local(['pz', 'pcs']);
  const packedLines = [];
  for (const [orderIndex, [status, notes, lines]] of orders.entries()) {
    const orderId = key('po', orderIndex);
    const complete = status === 'completed';
    addSite('purchase_orders', { id: orderId, po_no: number('NL-PO', orderIndex), supplier_name: company('supplier'),
      ordered_on: day(0), status, notes: local(notes), closed_at: complete ? stamp(4) : null,
      created_at: stamp(0), updated_at: stamp(complete ? 4 : 10) });
    for (const [lineIndex, [wbsCode, quantity, lineStatus, it, en]] of lines.entries()) {
      const lineId = key('po-line', orderIndex, lineIndex);
      const materialNo = `NL-M-${wbsCode}`;
      const description = local([it, en]);
      add('purchase_order_items', { id: lineId, purchase_order_id: orderId, line_no: (lineIndex + 1) * 10,
        material_no: materialNo, description, unit, quantity, status: lineStatus, wbs_id: wbsId(wbsCode),
        execution_started_on: day(1), completed_on: complete ? day(4) : null, created_at: stamp(0), updated_at: stamp(complete ? 4 : 2) });
      packedLines.push({ orderId, lineId, quantity, materialNo, description });
    }
  }
  const packageNotes = [
    ['Collo spedito; riscontro parziale ancora aperto.', 'Package dispatched; partial receipt still open.'],
    ['Collo imballato in attesa di ritiro.', 'Package packed and awaiting collection.'],
    ['Collo imballato e pronto al ritiro.', 'Package packed and ready for collection.'],
    ['Collo ricevuto integralmente.', 'Package received in full.'],
  ];
  for (const [index, { orderId, lineId, quantity, materialNo, description }] of packedLines.entries()) {
    const packageId = key('package', index);
    addSite('packages', { id: packageId, purchase_order_id: orderId, package_no: number('NL-PK', index),
      status: 'closed', notes: local(packageNotes[index]), closed_at: stamp(2), created_at: stamp(1), updated_at: stamp(2) });
    add('package_items', { id: key('package-item', index), package_id: packageId, purchase_order_item_id: lineId,
      quantity_packed: quantity, material_no: materialNo, description, unit, created_at: stamp(2) });
  }
  for (const [index, packageIndex] of [0, 3].entries()) {
    const partial = index === 0;
    const shipmentId = key('shipment', index);
    const arrived = partial ? 10 : 4;
    const { lineId, quantity } = packedLines[packageIndex];
    addSite('shipments', { id: shipmentId, shipment_no: number('NL-SP', index),
      carrier: local(['Trasporti Ramofuso — simulazione', 'Coilfen Haulage — simulation']),
      shipped_on: day(arrived - 1), expected_on: day(arrived), arrived_on: day(arrived),
      status: partial ? 'arrived' : 'received', created_at: stamp(arrived - 1), updated_at: stamp(arrived) });
    add('shipment_packages', { shipment_id: shipmentId, package_id: key('package', packageIndex) });
    add('shipment_receipts', { id: key('receipt', index), shipment_id: shipmentId, purchase_order_item_id: lineId,
      quantity_received: partial ? 6 : quantity, created_at: stamp(arrived),
      note: partial ? local(['Sei carter su otto. Uno ammaccato, separato per controllo.', 'Six of eight guards. One dented and set aside for inspection.']) : null });
  }
}

// The recorded path mirrors the slice-one places chain from building down to the place.
const PLACE_INDEX = new Map(PLACES.map(([code, kind, parent, names]) => [code, { kind, parent, names }]));
const placePathFor = (code, key, local) => {
  const recordedPath = [];
  for (let node = code; node; node = PLACE_INDEX.get(node).parent) {
    const { kind, names } = PLACE_INDEX.get(node);
    recordedPath.unshift({ id: key('place', node), kind, name: local(names) });
  }
  return JSON.stringify(recordedPath);
};

function addPlaces({ site, key, local, owner, editor, wbsId, addSite }) {
  const placeId = code => key('place', code);
  const places = new Map();
  for (const [code, kind, parent, names] of PLACES) {
    places.set(code, { kind, name: local(names), parent });
  }
  for (const [code, { kind, name, parent }] of places) {
    addSite('places', { id: placeId(code), kind, name, parent_id: parent ? placeId(parent) : null,
      archived_at: null, created_at: at(site.start, RECORD_TIMES.created), updated_at: at(site.start, RECORD_TIMES.created), created_by: owner.id });
  }
  for (const [wbsCode, placeCode] of WBS_PLACE_CODES) {
    const [, it, en] = WBS.find(([code]) => code === wbsCode);
    addSite('wbs_place_links', { id: key('wbs-place', wbsCode, placeCode), wbs_id: wbsId(wbsCode),
      place_id: placeId(placeCode), version: 1, valid_from: at(site.start, RECORD_TIMES.created), valid_to: null, created_by: editor.id,
      ended_by: null, reason: `${local([it, en])} — ${local(['area di lavoro assegnata.', 'assigned work area.'])}`,
      end_reason: null, provenance: 'explicit', recorded_path: placePathFor(placeCode, key, local) });
  }
}

function addAssets({ site, key, day, local, company, editor, addSite }) {
  const assetId = code => key('asset', code);
  const moves = new Map(ASSET_MOVES.map(([code, dayIndex, place, reason]) => [code, { dayIndex, place, reason }]));
  const rows = ASSETS.filter(([, , , , , , , , only]) => !only || only === site.jurisdiction);
  // A replacement is only recorded where both sides exist in the register (NL-IT-01).
  const owned = new Set(rows.map(([code]) => code));
  const replacedBy = new Map();
  const replaces = new Map();
  for (const [predecessor, successor, dayIndex, reason] of ASSET_REPLACEMENTS) {
    if (!owned.has(predecessor) || !owned.has(successor)) continue;
    replacedBy.set(predecessor, { successor, dayIndex, reason });
    replaces.set(successor, { predecessor, dayIndex, reason });
  }
  const position = (code, place, from, to, reason) => addSite('asset_positions', {
    asset_id: assetId(code), place_id: key('place', place), valid_from: from, valid_to: to,
    created_by: editor.id, reason: local(reason), recorded_path: placePathFor(place, key, local),
  });
  for (const [index, [code, vendor, model, category, place, installed, commissioned, names]] of rows.entries()) {
    const move = moves.get(code);
    const superseded = replacedBy.get(code);
    const successorOf = replaces.get(code);
    const installFrom = at(day(installed), '08:00');
    addSite('assets', {
      id: assetId(code), tag: `NL-A-${code.slice(1)}`, name: local(names), category,
      status: superseded ? 'replaced' : 'installed',
      serial_number: `${model}-${site.jurisdiction}${String(101 + index).padStart(4, '0')}`,
      manufacturer: local(VENDORS[vendor]), model, installed_on: day(installed),
      commissioned_on: commissioned == null ? null : day(commissioned),
      warranty_start: day(installed), warranty_end: addDays(day(installed), 730),
      warranty_provider: company('supplier'), archived_at: null,
      created_at: installFrom, updated_at: superseded ? at(day(superseded.dayIndex), '08:00') : installFrom,
    });
    // The initial position is dated at the installation; a later move or the
    // replacement closes it exactly where the next record begins.
    const moveFrom = move ? at(day(move.dayIndex), '08:00') : null;
    const closeAt = moveFrom ?? (superseded ? at(day(superseded.dayIndex), '08:00') : null);
    position(code, place, installFrom, closeAt, successorOf ? ASSET_REPLACEMENT_REASON : ASSET_INSTALL_REASON);
    if (move) {
      position(code, move.place, moveFrom, superseded ? at(day(superseded.dayIndex), '08:00') : null, move.reason);
    }
    if (superseded) {
      addSite('asset_replacements', { predecessor_id: assetId(code), successor_id: assetId(superseded.successor),
        effective_at: at(day(superseded.dayIndex), '08:00'), reason: local(superseded.reason) });
    }
  }
}

// The document and correspondence registers follow the modules: the file of a
// revision lives in the shared attachments table as metadata only, exactly as
// the diary rows above do, and states are derived from events, never stored.
function addRegistry({ key, stamp, owner, editor, verifier, local, addSite, site }) {
  for (const [discipline, it, en] of REGISTRY_COMPANIES) {
    const name = local([it, en]);
    addSite('registry_companies', {
      id: key('registry-company', discipline), name, search_name: name.toLocaleLowerCase('en'),
      archived_at: null, revision: 1, created_at: stamp(0), created_by: owner.id,
    });
  }
  for (const [discipline, lead, names] of REGISTRY_TEAMS) {
    const name = local(names);
    addSite('registry_teams', {
      id: key('registry-team', discipline), name, search_name: name.toLocaleLowerCase('en'),
      lead_company_id: key('registry-company', lead), archived_at: null, revision: 1,
      created_at: stamp(0), created_by: owner.id,
    });
  }
  // Lotto B / F-11 — named people, affiliations, team memberships, account
  // links and authority roles for the site's workforce. The people are the
  // workforce names already used for employees and attendance; the
  // discipline partition mirrors the attendance partition.
  const people = PEOPLE[site.jurisdiction];
  // Same derivation as the account names (F-11): the team leads and the
  // accounts linked to them come from one partition of the workforce.
  const lastOf = discipline => lastOfDiscipline(people, discipline);
  const siteStart = at(site.start, '00:00');
  for (const [index, name] of people.entries()) {
    const [first, ...family] = name.split(' ');
    addSite('registry_people', {
      id: key('registry-person', index), name, search_name: name.toLocaleLowerCase('en'),
      given_name: first, family_name: family.join(' '), language: site.contentLanguage,
      archived_at: null, revision: 1, created_at: stamp(0), created_by: owner.id,
    });
  }
  for (const [index] of people.entries()) {
    addSite('registry_affiliations', {
      id: key('registry-affiliation', index), person_id: key('registry-person', index),
      company_id: key('registry-company', disciplineFor(index)), relationship: 'employee', source: 'seed',
      valid_from: siteStart, valid_to: null, created_at: stamp(0), created_by: owner.id,
    });
  }
  for (const [index] of people.entries()) {
    addSite('registry_team_memberships', {
      id: key('registry-team-membership', index), team_id: key('registry-team', disciplineFor(index)),
      person_id: key('registry-person', index), role: 'member', valid_from: siteStart, valid_to: null,
      created_at: stamp(0), created_by: owner.id,
    });
  }
  for (const [discipline] of REGISTRY_TEAMS) {
    addSite('registry_team_memberships', {
      id: key('registry-team-membership', `lead-${discipline}`), team_id: key('registry-team', discipline),
      person_id: key('registry-person', lastOf(discipline)), role: 'lead', valid_from: siteStart, valid_to: null,
      created_at: stamp(0), created_by: owner.id,
    });
  }
  // The key people are the team leads; each site account links to one of them.
  const keyPeople = REGISTRY_TEAMS.map(([discipline]) => key('registry-person', lastOf(discipline)));
  const siteAccounts = [owner, editor, verifier];
  keyPeople.forEach((personId, index) => {
    addSite('registry_account_links', {
      id: key('registry-account-link', index), person_id: personId, account_id: siteAccounts[index].id,
      valid_from: siteStart, revoked_at: null, created_at: stamp(0), created_by: owner.id,
    });
  });
  // The editor account's person is the executor; the verifier's is the verifier.
  const roleForAccount = account => (account.role === 'editor' ? 'executor' : 'verifier');
  for (const account of [editor, verifier]) {
    addSite('registry_authority_roles', {
      id: key('registry-authority-role', roleForAccount(account)),
      person_id: keyPeople[siteAccounts.findIndex(candidate => candidate.id === account.id)],
      role: roleForAccount(account), valid_from: siteStart, valid_to: at(site.finish, '00:00'),
      created_at: stamp(0), created_by: owner.id,
    });
  }
}

function addDocumentsAndCorrespondence({ site, key, day, owner, editor, local, company, addSite }) {
  const draftAt = index => at(day(index), RECORD_TIMES.document);
  const issueAt = index => at(day(index), '15:00');
  const fileSample = (number, label, title) => `${number} ${label}\n${local(title)}\n`;
  const revisionIdFor = (number, label) => {
    const documentIndex = DOCUMENTS.findIndex(entry => entry[0] === number);
    const revisionIndex = DOCUMENTS[documentIndex][3].findIndex(revision => revision[0] === label);
    return key('document-revision', documentIndex, revisionIndex);
  };

  for (const [documentIndex, [number, category, title, revisions, withdrawal]] of DOCUMENTS.entries()) {
    const documentId = key('document', documentIndex);
    // The last issued revision is current; a later draft does not move the
    // pointer until it is issued. The head is written first with a null pointer
    // because the reference to its own revisions would be circular on insert;
    // apply sets the pointer once the revisions are in place.
    const lastUpdatedAt = [withdrawal ? at(day(withdrawal[0]), '10:00') : null,
      ...revisions.filter(([, , issued]) => issued !== null).map(([, , issued]) => issueAt(issued))]
      .filter(value => value).sort().at(-1) ?? draftAt(revisions[0][1]);
    addSite('documents', {
      id: documentId, number, display_number: number, title: local(title), category, issuer: owner.name,
      status: withdrawal ? 'withdrawn' : 'active', withdrawn_reason: withdrawal ? local(withdrawal[1]) : null,
      withdrawn_at: withdrawal ? at(day(withdrawal[0]), '10:00') : null, withdrawn_by: withdrawal ? owner.id : null,
      current_revision_id: null, created_at: draftAt(revisions[0][1]), created_by: editor.id,
      updated_at: lastUpdatedAt,
    });
    const issued = [];
    for (const [revisionIndex, [label, draftDay, issuedDay, note]] of revisions.entries()) {
      const revisionId = key('document-revision', documentIndex, revisionIndex);
      addSite('document_revisions', {
        id: revisionId, document_id: documentId, seq: revisionIndex + 1, label, title: local(title),
        note: note ? local(note) : null,
        supersedes_revision_id: revisionIndex ? key('document-revision', documentIndex, revisionIndex - 1) : null,
        created_at: draftAt(draftDay), created_by: editor.id,
      });
      if (issuedDay !== null) {
        // The module refuses to issue a revision without a file (document
        // revisions follow the attachment allowlist: text/plain carries a .txt
        // name, the sample sits far below the 10 MiB limit). As with the diary
        // samples above, the row records metadata only: no storage object is
        // created for the demo.
        const filename = `synthetic-${site.code}-${number}-${label}.txt`;
        const sample = fileSample(number, label, title);
        noteAttachmentObject(sample, `synthetic/northline/${site.code}/documents/${filename}`, 'text/plain');
        addSite('attachments', {
          id: key('document-file', documentIndex, revisionIndex), entity_type: 'document_revision', entity_id: revisionId,
          filename, mime: 'text/plain', size: Buffer.byteLength(sample),
          content_sha256: createHash('sha256').update(sample).digest('hex'),
          storage_locator: `synthetic/northline/${site.code}/documents/${filename}`,
          uploaded_by: editor.id, created_at: draftAt(draftDay),
        });
        // Issuing records the evidence event; the previous current revision is
        // superseded at the same moment, as the register module does.
        const issueTime = issueAt(issuedDay);
        addSite('document_revision_events', {
          id: key('document-issue-event', documentIndex, revisionIndex), revision_id: revisionId,
          event: 'issued', actor_id: owner.id, at: issueTime, note: note ? local(note) : null,
        });
        if (issued.length) {
          addSite('document_revision_events', {
            id: key('document-superseded-event', documentIndex, revisionIndex), revision_id: issued.at(-1),
            event: 'superseded', actor_id: owner.id, at: issueTime,
            note: local([`Sostituita dalla revisione ${label}.`, `Superseded by revision ${label}.`]),
          });
        }
        issued.push(revisionId);
      }
    }
    if (withdrawal) {
      addSite('document_events', {
        id: key('document-event', documentIndex), document_id: documentId, event: 'withdrawn',
        actor_id: owner.id, at: at(day(withdrawal[0]), '10:00'), note: local(withdrawal[1]),
      });
    }
  }

  for (const [index, entry] of CORRESPONDENCE.entries()) {
    const [kind, number, baseDay, direction, counterpartyDiscipline, subject, body, responseRequired,
      dueDays, headRevision, recipientList, events, items] = entry;
    const correspondenceId = key('correspondence', index);
    const createdBy = ['notice', 'instruction'].includes(kind) ? owner : editor;
    // Recipients name the companies already working on the site, drawn from the
    // same company list the tasks and employees use.
    const recipients = recipientList.map(([recipientKind, discipline], recipientIndex) => ({
      kind: recipientKind, name: company(discipline), ordinal: recipientIndex + 1,
      email: `${discipline}.office@northline.invalid`,
    }));
    const status = events.some(([event]) => event === 'cancelled') ? 'cancelled'
      : events.some(([event]) => event === 'closed') ? 'closed'
        : events.some(([event]) => event === 'answered') ? 'answered' : 'open';
    const dueDate = responseRequired && dueDays ? addDays(day(baseDay), dueDays) : null;
    // Every recorded act bumps the version; the item list of a transmittal is
    // one recorded act of its own, exactly as through the module routes.
    addSite('correspondence', {
      id: correspondenceId, kind, number, display_number: number, subject: local(subject),
      body: local(body), direction, counterparty: company(counterpartyDiscipline), status,
      response_required: responseRequired, due_date: dueDate,
      document_revision_id: headRevision ? revisionIdFor(...headRevision) : null, amends_correspondence_id: null,
      version: events.length + (items ? 1 : 0), created_at: at(day(baseDay), '09:00'), created_by: createdBy.id,
      updated_at: at(day(baseDay + events.at(-1)[1]), events.at(-1)[2]),
    });
    for (const recipient of recipients) {
      addSite('correspondence_recipients', {
        id: key('correspondence-recipient', index, recipient.ordinal), correspondence_id: correspondenceId,
        kind: recipient.kind, name: recipient.name, email: recipient.email, ordinal: recipient.ordinal,
      });
    }
    let version = 0;
    const itemsRecorded = Boolean(items);
    const eventRows = events.map(([event, dayOffset, time, channel, note, effective], eventIndex) => {
      // Recording the item list of a transmittal is an act of its own between
      // the creation and the transmission.
      if (event === 'transmitted' && itemsRecorded) version += 1;
      version += 1;
      return {
        id: key('correspondence-event', index, eventIndex), correspondence_id: correspondenceId,
        event, channel,
        actor_id: ['recorded', 'transmitted'].includes(event) ? createdBy.id
          : event === 'answered' ? editor.id : owner.id,
        recorded_at: at(day(baseDay + dayOffset), time),
        effective_at: effective ? at(day(baseDay + dayOffset), effective) : null,
        note: note ? local(note) : null, version,
      };
    });
    for (const eventRow of eventRows) addSite('correspondence_events', eventRow);
    if (items) {
      for (const [itemIndex, [itemNumber, itemLabel]] of items.entries()) {
        addSite('correspondence_transmittal_items', {
          id: key('correspondence-item', index, itemIndex), correspondence_id: correspondenceId,
          document_revision_id: revisionIdFor(itemNumber, itemLabel), document_number: itemNumber,
          revision_label: itemLabel, ordinal: itemIndex + 1,
        });
      }
    }
    const transmitted = eventRows.find(eventRow => eventRow.event === 'transmitted');
    if (transmitted) {
      // The snapshot freezes what the module freezes at transmission: the head,
      // its recipients, the attachment manifest (empty here) and the items.
      const content = {
        number, displayNumber: number, kind, subject: local(subject), body: local(body), direction,
        counterparty: company(counterpartyDiscipline), responseRequired, dueDate,
        documentRevisionId: headRevision ? revisionIdFor(...headRevision) : null,
        items: (items ?? []).map(([itemNumber, itemLabel]) => ({
          documentRevisionId: revisionIdFor(itemNumber, itemLabel), documentNumber: itemNumber,
          revisionLabel: itemLabel,
        })),
      };
      addSite('correspondence_snapshots', {
        id: key('correspondence-snapshot', index), correspondence_id: correspondenceId,
        event_id: transmitted.id, content: JSON.stringify(content), recipients: JSON.stringify(recipients),
        attachments: '[]', snapshot_hash: snapshotHash(content, recipients, []),
        created_at: transmitted.recorded_at, created_by: transmitted.actor_id,
      });
    }
  }
}

// The NCR register replays the module's transitions onto deterministic rows.
// The per-site counter is part of the fixture: one site row carries the highest
// allocated number so a record created after the seed takes the next one. A
// response is its own immutable row and its author is never the member who
// accepts it or verifies the resolution; the verification carries a note and
// at least one evidence file, kept as attachments metadata under the same
// text/plain allowlist the register enforces.
function addNcrs({ site, key, day, owner, editor, local, company, addSite }) {
  const actor = role => role === 'o' ? owner : editor;
  const revisionId = reference => {
    const documentIndex = DOCUMENTS.findIndex(entry => entry[0] === reference[0]);
    const revisionIndex = DOCUMENTS[documentIndex][3].findIndex(revision => revision[0] === reference[1]);
    return key('document-revision', documentIndex, revisionIndex);
  };
  // Heads first, then the responses they point at, then the events: the row
  // groups are flushed in this order so the apply loop, which inserts one
  // table at a time in first-seen order, never writes a child before the row
  // its foreign key names (the head's response pointers are linked after the
  // inserts, like the document register links its current revision).
  const heads = [], allResponses = [], allEvents = [], allFiles = [];
  for (const [index, entry] of NCRS.entries()) {
    const [discipline, severity, source, place, reference, external, title, description, created, timeline, evidence] = entry;
    const ncrId = key('ncr', index);
    const displayName = `NCR-${String(index + 1).padStart(4, '0')}`;
    const createdBy = actor(created[2]);
    const createdAt = at(day(created[0]), created[1]);
    const responses = [];
    const events = [];
    let status = 'draft';
    let currentResponseId = null;
    let acceptedResponseId = null;
    let acceptedById = null;
    let acceptedAt = null;
    let verifiedById = null;
    let verifiedAt = null;
    let evidenceNote = null;
    let closedById = null;
    let closedAt = null;
    for (const [step, [event, stepDay, time, role, payload]] of timeline.entries()) {
      const user = actor(role);
      const when = at(day(stepDay), time);
      let responseId = null;
      if (event === 'issued') {
        status = 'issued';
      } else if (event === 'response_recorded') {
        const seq = responses.length + 1;
        responseId = key('ncr-response', index, seq);
        responses.push({
          id: responseId, ncr_id: ncrId, seq, disposition: payload.disposition,
          note: local(payload.note), technical_authorization_ref: null,
          response_by_id: user.id, response_at: when, created_at: when,
        });
        status = 'response_recorded';
        currentResponseId = responseId;
      } else if (event === 'response_rejected') {
        // The refused response stays in history and the head returns to issued.
        status = 'issued';
        currentResponseId = null;
        responseId = responses.at(-1).id;
      } else if (event === 'response_accepted') {
        status = 'response_accepted';
        responseId = currentResponseId;
        acceptedResponseId = currentResponseId;
        acceptedById = user.id;
        acceptedAt = when;
      } else if (event === 'resolution_verified') {
        status = 'resolution_verified';
        responseId = acceptedResponseId;
        verifiedById = user.id;
        verifiedAt = when;
        evidenceNote = local(payload.evidence);
      } else if (event === 'closed') {
        status = 'closed';
        closedById = user.id;
        closedAt = when;
      } else if (event === 'cancelled') {
        status = 'cancelled';
      }
      events.push({
        id: key('ncr-event', index, step), ncr_id: ncrId, event, actor_id: user.id, at: when,
        note: Array.isArray(payload) ? local(payload) : payload?.note ? local(payload.note) : null,
        version: step + 2, response_id: responseId,
      });
    }
    heads.push({
      id: ncrId, number: index + 1, display_number: displayName, external_reference: external,
      title: local(title), description: local(description), severity, source, status,
      place_id: place ? key('place', place) : null, asset_id: null,
      responsible_company_id: null, responsible_company_name: company(discipline),
      document_revision_id: reference ? revisionId(reference) : null,
      current_response_id: currentResponseId, accepted_response_id: acceptedResponseId,
      accepted_by_id: acceptedById, accepted_at: acceptedAt,
      resolution_verified_by_id: verifiedById, resolution_verified_at: verifiedAt,
      resolution_evidence_note: evidenceNote, closed_by_id: closedById, closed_at: closedAt,
      version: events.length + 1, created_at: createdAt, created_by: createdBy.id,
      updated_at: events.at(-1)?.at ?? createdAt,
    });
    allResponses.push(...responses);
    allEvents.push(...events);
    if (evidence) {
      const filename = `synthetic-${site.code}-${displayName}-evidence.txt`;
      const sample = `${filename}\n${local(evidence[2])}\n`;
      noteAttachmentObject(sample, `synthetic/northline/${site.code}/quality/${filename}`, 'text/plain');
      allFiles.push({
        id: key('ncr-file', index), entity_type: 'quality_ncr', entity_id: ncrId,
        filename, mime: 'text/plain', size: Buffer.byteLength(sample),
        content_sha256: createHash('sha256').update(sample).digest('hex'),
        storage_locator: `synthetic/northline/${site.code}/quality/${filename}`,
        uploaded_by: editor.id, created_at: at(day(evidence[0]), evidence[1]),
      });
    }
  }
  for (const row of heads) addSite('quality_ncrs', row);
  for (const row of allResponses) addSite('quality_ncr_responses', row);
  for (const row of allEvents) addSite('quality_ncr_events', row);
  for (const row of allFiles) addSite('attachments', row);
  addSite('quality_ncr_counters', { last_number: NCRS.length });
}

// The WIR register mirrors wir.mjs: the requester and the inspector are two
// members, a failed outcome names the NCR the inspection raised, a passed
// outcome may be closed by the requester side and a cancelled request keeps
// its reason. A re-inspection is a new request that supersedes the failed one.
function addWirs({ site, key, day, owner, editor, local, addSite }) {
  const revisionId = reference => {
    const documentIndex = DOCUMENTS.findIndex(entry => entry[0] === reference[0]);
    const revisionIndex = DOCUMENTS[documentIndex][3].findIndex(revision => revision[0] === reference[1]);
    return key('document-revision', documentIndex, revisionIndex);
  };
  for (const [index, entry] of WIRS.entries()) {
    const [place, asset, reference, itp, external, title, description, requested,
      inspection, closing, cancellation, supersedes, linkedNcr, file] = entry;
    const wirId = key('wir', index);
    const displayName = `WIR-${String(index + 1).padStart(4, '0')}`;
    const requestedAt = at(day(requested[0]), requested[1]);
    let eventSlot = 0;
    const eventRow = (event, actorId, at, note, version) => ({
      id: key('wir-event', index, eventSlot++), wir_id: wirId, event, actor_id: actorId, at, note, version,
    });
    const events = [eventRow('requested', editor.id, requestedAt, null, 1)];
    let status = 'requested';
    let inspectorId = null;
    let inspectedAt = null;
    let outcomeNote = null;
    let qualityNcrId = null;
    let version = 1;
    if (inspection) {
      // The requester asks, another member inspects: the owner holds the
      // verification capability the register requires.
      const when = at(day(inspection[0]), inspection[1]);
      version += 1;
      status = inspection[2];
      outcomeNote = local(inspection[3]);
      inspectorId = owner.id;
      inspectedAt = when;
      qualityNcrId = linkedNcr === null ? null : key('ncr', linkedNcr);
      events.push(eventRow('inspected', owner.id, when, outcomeNote, version));
    }
    if (cancellation) {
      const when = at(day(cancellation[0]), cancellation[1]);
      version += 1;
      status = 'cancelled';
      events.push(eventRow('cancelled', editor.id, when, local(cancellation[2]), version));
    }
    if (closing) {
      const when = at(day(closing[0]), closing[1]);
      version += 1;
      status = 'closed';
      events.push(eventRow('closed', editor.id, when, null, version));
    }
    addSite('quality_wirs', {
      id: wirId, number: index + 1, display_number: displayName, external_reference: external,
      title: local(title), description: local(description), place_id: key('place', place),
      asset_id: asset ? key('asset', asset) : null,
      document_revision_id: reference ? revisionId(reference) : null,
      itp_point_code: itp,
      itp_point_id: itp && ITP_INDEX.has(itp) ? key('itp-point', ITP_INDEX.get(itp)) : null,
      requested_by_id: editor.id, requested_at: requestedAt,
      inspector_id: inspectorId, inspected_at: inspectedAt, outcome_note: outcomeNote,
      quality_ncr_id: qualityNcrId,
      supersedes_wir_id: supersedes === null ? null : key('wir', supersedes),
      status, version, created_at: requestedAt, updated_at: events.at(-1).at,
    });
    for (const event of events) addSite('quality_wir_events', event);
    if (file) {
      const filename = `synthetic-${site.code}-${displayName}-request.txt`;
      const sample = `${filename}\n${local(file[2])}\n`;
      noteAttachmentObject(sample, `synthetic/northline/${site.code}/quality/${filename}`, 'text/plain');
      addSite('attachments', {
        id: key('wir-file', index), entity_type: 'quality_wir', entity_id: wirId,
        filename, mime: 'text/plain', size: Buffer.byteLength(sample),
        content_sha256: createHash('sha256').update(sample).digest('hex'),
        storage_locator: `synthetic/northline/${site.code}/quality/${filename}`,
        uploaded_by: editor.id, created_at: at(day(file[0]), file[1]),
      });
    }
  }
  addSite('quality_wir_counters', { last_number: WIRS.length });
}

// The ITP register replays the module's transitions onto deterministic rows:
// the creation event is version 1 and every recorded act increments the head
// and carries the same version. The creator never verifies, rejects or
// releases their own point; released holds keep their verified evidence and
// cascade their events when the head is removed by an explicit reset.
function addItpPoints({ site, key, day, owner, editor, verifier, local, addSite }) {
  const actor = role => role === 'e' ? editor : role === 'v' ? verifier : owner;
  const revisionId = reference => {
    const documentIndex = DOCUMENTS.findIndex(entry => entry[0] === reference[0]);
    const revisionIndex = DOCUMENTS[documentIndex][3].findIndex(revision => revision[0] === reference[1]);
    return key('document-revision', documentIndex, revisionIndex);
  };
  for (const [index, entry] of ITPS.entries()) {
    const [code, type, place, itemIndex, reference, title, criteria, created, steps] = entry;
    const pointId = key('itp-point', index);
    const createdAt = at(day(created[0]), created[1]);
    const createdBy = actor(created[2]);
    let status = 'planned';
    let verifiedById = null, verifiedAt = null;
    let releasedById = null, releasedAt = null;
    let rejectedById = null, rejectedAt = null;
    const events = [{
      id: key('itp-event', index, 0), point_id: pointId, site_id: key(), event: 'created',
      actor_id: createdBy.id, at: createdAt, note: null, version: 1,
    }];
    for (const [stepIndex, [event, stepDay, time, role, note]] of steps.entries()) {
      const user = actor(role);
      const when = at(day(stepDay), time);
      const nextStatus = event === 'notified' ? status : event === 'waived' ? 'released' : event;
      if (event === 'verified') { verifiedById = user.id; verifiedAt = when; }
      if (nextStatus === 'released') { releasedById = user.id; releasedAt = when; }
      if (nextStatus === 'rejected') { rejectedById = user.id; rejectedAt = when; }
      status = nextStatus;
      events.push({
        id: key('itp-event', index, stepIndex + 1), point_id: pointId, site_id: key(), event,
        actor_id: user.id, at: when, note: note ? local(note) : null, version: stepIndex + 2,
      });
    }
    addSite('itp_points', {
      id: pointId, code, type, title: local(title), acceptance_criteria: local(criteria),
      place_id: place ? key('place', place) : null,
      site_progress_item_id: itemIndex === null ? null : key('progress-item', itemIndex),
      document_revision_id: reference ? revisionId(reference) : null,
      status, version: events.length, created_by: createdBy.id, created_at: createdAt,
      updated_at: events.at(-1).at, verified_by: verifiedById, verified_at: verifiedAt,
      released_by: releasedById, released_at: releasedAt, rejected_by: rejectedById, rejected_at: rejectedAt,
    });
    for (const event of events) addSite('itp_point_events', event);
  }
}

// The punch list mirrors the register statuses and independent verification:
// resolver and verifier are different members, a rejected item keeps its
// reason and a closed item has its verification and closing acts. History is
// append-only; the head is the only deletion entry point for a reset.
function addPunchItems({ site, key, day, editor, owner, verifier, local, addSite }) {
  const actor = role => role === 'e' ? editor : role === 'v' ? verifier : owner;
  for (const [index, entry] of PUNCHES.entries()) {
    const [areaRef, severity, responsibility, title, description, requested, steps] = entry;
    const itemId = key('punch-item', index);
    const requestedAt = at(day(requested[0]), requested[1]);
    const createdBy = editor;
    const events = [{
      id: key('punch-event', index, 0), item_id: itemId, site_id: key(), event: 'created',
      actor_id: createdBy.id, at: requestedAt, note: null, version: 1,
    }];
    let status = 'open';
    let resolutionNote = null, resolvedById = null, resolvedAt = null;
    let verifiedById = null, verifiedAt = null;
    let closedById = null, closedAt = null;
    let rejectedById = null, rejectedAt = null, rejectionNote = null;
    for (const [stepIndex, [event, stepDay, time, role, note]] of steps.entries()) {
      const user = actor(role);
      const when = at(day(stepDay), time);
      const text = note ? local(note) : null;
      if (event === 'started') status = 'in_progress';
      else if (event === 'resolved') {
        status = 'resolved';
        resolutionNote = text; resolvedById = user.id; resolvedAt = when;
      } else if (event === 'verified') {
        status = 'verified'; verifiedById = user.id; verifiedAt = when;
      } else if (event === 'closed') {
        status = 'closed'; closedById = user.id; closedAt = when;
      } else if (event === 'rejected') {
        status = 'rejected'; rejectedById = user.id; rejectedAt = when; rejectionNote = text;
      }
      events.push({
        id: key('punch-event', index, stepIndex + 1), item_id: itemId, site_id: key(), event,
        actor_id: user.id, at: when, note: text, version: stepIndex + 2,
      });
    }
    const [areaKind, areaCode] = areaRef;
    const [responsibilityKind, discipline] = responsibility;
    addSite('punch_items', {
      id: itemId,
      place_id: areaKind === 'place' ? key('place', areaCode) : null,
      asset_id: areaKind === 'asset' ? key('asset', areaCode) : null,
      title: local(title), description: local(description), severity,
      responsible_team_id: responsibilityKind === 'team' ? key('registry-team', discipline) : null,
      responsible_company_id: responsibilityKind === 'company' ? key('registry-company', discipline) : null,
      requested_at: requestedAt, status, version: events.length,
      resolution_note: resolutionNote, resolved_by: resolvedById, resolved_at: resolvedAt,
      verified_by: verifiedById, verified_at: verifiedAt, closed_by: closedById, closed_at: closedAt,
      rejected_by: rejectedById, rejected_at: rejectedAt, rejection_note: rejectionNote,
      created_by: createdBy.id, created_at: requestedAt, updated_at: events.at(-1).at,
    });
    for (const event of events) addSite('punch_item_events', event);
  }
}

// Weekly commitments and one published week. The seed replays the module
// contracts directly: every status is represented, a missed commitment may be
// left without a cause only through the CHECK-admissible `to_determine` code,
// and the published week freezes a coherent cohort whose PPC is derivable
// server-side (kept / frozen cohort). The open taken promise sits in the
// reference week so it is never part of the frozen past cohort.
const WEEKLY_PROMISES = [
  { name: 'kept', status: 'mantenuto', task: 1, dayOffset: 1,
    result: ['Sei rulliere della linea 1 montate e verificate', 'Six line 1 roller sections fitted and verified'],
    criterion: ['Sei rulliere fissate e libere di girare a mano.', 'Six roller sections secured and free to turn by hand.'] },
  { name: 'missed', status: 'mancato', task: 2, dayOffset: 2, reason: 'to_determine',
    result: ['Posare i motoriduttori della linea 2', 'Fit the line 2 geared motors'],
    criterion: ['Tre motoriduttori montati con fissaggi marcati.', 'Three geared motors fitted with marked fixings.'] },
  { name: 'cancelled', status: 'annullato', task: 7, dayOffset: 2, reason: 'materials',
    result: ['Etichettare dodici cavi di campo', 'Label twelve field cables'],
    criterion: ['Dodici cavi etichettati su entrambe le estremità.', 'Twelve cables labelled at both ends.'] },
  { name: 'open', status: 'preso', task: 8, dayOffset: null,
    result: ['Terminare i conduttori del quadro Q01', 'Terminate the Q01 panel conductors'],
    criterion: ['Venti terminazioni conformi allo schema di prova.', 'Twenty terminations conform to the test drawing.'] },
  { name: 'proposed', status: 'proposto', task: 3, dayOffset: null,
    result: ['Centrare il nastro di trasferimento', 'Track the transfer belt'],
    criterion: ['Nessun contatto laterale durante tre giri.', 'There is no side contact over three revolutions.'] },
];

function addWeeklyCommitments({ site, key, owner, editor, verifier, local, addSite, refDay, weekDay }) {
  const weekStart = weekDay(0);
  const publishedAt = at(weekStart, '08:00');
  const snapshotId = key('weekly-snapshot');
  const rows = [];
  const events = [];
  const snapshotItems = [];
  const common = { responsible_kind: 'company', responsible_name: local(COMPANIES.mechanical),
    promised_time_zone: site.timeZone, promised_day_cutoff: '06:00' };
  for (const promise of WEEKLY_PROMISES) {
    const commitmentId = key('weekly-commitment', promise.name);
    const taskId = key('task', promise.task);
    const result = local(promise.result);
    const criterion = local(promise.criterion);
    const taken = promise.status !== 'proposto';
    const closed = ['mantenuto', 'mancato', 'annullato'].includes(promise.status);
    const inPublishedCohort = ['kept', 'missed', 'cancelled'].includes(promise.name);
    let proposedAt, takenAt = null, promisedDay = null, closedAt = null;
    if (promise.name === 'open') {
      proposedAt = at(refDay(-2), '09:00');
      takenAt = at(refDay(-1), '10:00');
      promisedDay = refDay(0);
    } else if (promise.name === 'proposed') {
      proposedAt = at(refDay(-1), '09:00');
      promisedDay = refDay(3);
    } else {
      proposedAt = at(weekDay(-4), '09:00');
      takenAt = at(weekDay(-3), '10:00');
      promisedDay = weekDay(promise.name === 'cancelled' ? 3 : promise.dayOffset);
      if (promise.name === 'kept') closedAt = at(weekDay(promise.dayOffset), '12:00');
      else if (promise.name === 'missed') closedAt = at(weekDay(3), '09:00');
      else closedAt = at(weekDay(1), '10:00');
    }
    const confirmedAt = promise.name === 'kept' ? at(weekDay(promise.dayOffset), '11:00') : null;
    const late = promise.name === 'missed';
    const row = {
      id: commitmentId, task_id: taskId, supersedes_id: null, ...common,
      proposed_by_id: editor.id, taken_by_id: taken ? editor.id : null,
      recorded_by_id: closed ? owner.id : editor.id,
      result, criterion, confirmation_form: taken ? 'structured_confirmation' : null,
      promised_day: promisedDay, taken_at: takenAt,
      status: promise.status,
      status_reason_code: late || promise.name === 'cancelled' ? promise.reason : null,
      status_reason_note: null,
      closed_by_id: closed ? owner.id : null, closed_at: closedAt,
      confirmed_by_id: promise.name === 'kept' ? verifier.id : null, confirmed_at: confirmedAt,
      confirmation_source: promise.name === 'kept'
        ? local(['Verbale di verifica in campo.', 'On-site verification record.']) : null,
      confirmation_admissible: promise.name === 'kept' ? true : null,
      version: closed ? 3 : taken ? 2 : 1,
      created_at: proposedAt, updated_at: closedAt ?? takenAt ?? proposedAt,
    };
    rows.push(row);
    const eventRow = (step, action, fromStatus, toStatus, actorId, recordedById, when, extra = {}) => ({
      id: key('weekly-event', promise.name, step), commitment_id: commitmentId,
      snapshot_id: null, action, from_status: fromStatus, to_status: toStatus,
      actor_id: actorId, recorded_by_id: recordedById, at: when,
      reason_code: extra.reasonCode ?? null, reason_note: null, source: extra.source ?? null,
    });
    events.push(eventRow(0, 'proposed', null, 'proposto', editor.id, editor.id, proposedAt));
    if (taken) events.push(eventRow(1, 'taken', 'proposto', 'preso', editor.id, editor.id, takenAt));
    if (promise.name === 'kept') {
      events.push(eventRow(2, 'kept', 'preso', 'mantenuto', owner.id, owner.id, closedAt,
        { source: row.confirmation_source }));
    } else if (promise.name === 'missed') {
      events.push(eventRow(2, 'missed', 'preso', 'mancato', owner.id, owner.id, closedAt,
        { reasonCode: promise.reason }));
    } else if (promise.name === 'cancelled') {
      events.push(eventRow(2, 'cancelled', 'preso', 'annullato', owner.id, owner.id, closedAt,
        { reasonCode: promise.reason }));
    }
    if (inPublishedCohort) {
      snapshotItems.push({
        id: key('weekly-snapshot-item', promise.name), snapshot_id: snapshotId,
        commitment_id: commitmentId, task_id: taskId, taken_by_id: editor.id,
        responsible_kind: row.responsible_kind, responsible_name: row.responsible_name,
        result, criterion, confirmation_form: row.confirmation_form,
        promised_day: promisedDay, taken_at: takenAt,
      });
    }
  }
  for (const row of rows) addSite('weekly_commitments', row);
  addSite('weekly_commitment_snapshots', {
    id: snapshotId, week_start: weekStart, version: 1,
    published_by_id: owner.id, published_at: publishedAt, item_count: snapshotItems.length,
  });
  for (const row of snapshotItems) addSite('weekly_commitment_snapshot_items', row);
  for (const row of events) addSite('weekly_commitment_events', row);
  addSite('weekly_commitment_events', {
    id: key('weekly-event', 'published'), commitment_id: null, snapshot_id: snapshotId,
    action: 'published', from_status: null, to_status: null,
    actor_id: owner.id, recorded_by_id: owner.id, at: publishedAt,
    reason_code: null, reason_note: null, source: null,
  });
}

// One published handover dossier per site. The revision covers Line 1, the
// asset installed there and two synthetic register files; its content hash is
// the module's own handoverContentHash over the stored references, so export
// reports hash_valid true. No attestation or release decision is seeded: those
// are append-only acts that need the full registry authority chain.
function addHandoverDossier({ site, key, owner, editor, local, add, addSite, refDay }) {
  const dossierId = key('handover-dossier');
  const revisionId = key('handover-revision');
  const createdAt = at(refDay(-5), '09:00');
  const publishedAt = at(refDay(-3), '10:00');
  const title = local(['Fascicolo di consegna — Linea 1', 'Handover dossier — Line 1']);
  const intendedUse = local(['Consegna dell’area Linea 1 per l’avvio del collaudo integrato.',
    'Handover of the Line 1 area for the start of integrated testing.']);
  const placeLabel = local(['Linea 1', 'Line 1']);
  const assetEntry = ASSETS.find(([code]) => code === 'A01');
  const assetName = local(assetEntry[7]);
  const documentFilename = `synthetic-${site.code}-NL-DRW-01-P.01.txt`;
  const evidenceFilename = `synthetic-${site.code}-NCR-0004-evidence.txt`;
  const refs = [
    { id: key('handover-ref', 'place', 'L1'), ref_kind: 'place', ref_id: key('place', 'L1'),
      label: placeLabel, ref_status: 'active', recorded_path: placePathFor('L1', key, local), position: 0 },
    { id: key('handover-ref', 'asset', 'A01'), ref_kind: 'asset', ref_id: key('asset', 'A01'),
      label: `NL-A-01 · ${assetName}`, ref_status: 'installed',
      recorded_path: placePathFor('L1', key, local), position: 1 },
    { id: key('handover-ref', 'document', 'NL-DRW-01'), ref_kind: 'document',
      ref_id: key('document-file', 0, 0), label: documentFilename, ref_status: 'available',
      recorded_path: null, position: 2 },
    { id: key('handover-ref', 'evidence', 'NCR-0004'), ref_kind: 'evidence',
      ref_id: key('ncr-file', 3), label: evidenceFilename, ref_status: 'available',
      recorded_path: null, position: 3 },
  ].map(ref => ({ ...ref, revision_id: revisionId, created_at: createdAt }));
  const revision = {
    id: revisionId, dossier_id: dossierId, revision: 1, supersedes_id: null, status: 'published',
    title, intended_use: intendedUse, excluded_place_ids: '[]',
    valid_until: refDay(60), completion_due: refDay(30),
    content_hash: null, published_by_id: owner.id, published_at: publishedAt,
    created_by_id: editor.id, created_at: createdAt, updated_at: publishedAt,
  };
  revision.content_hash = handoverContentHash(revision, refs);
  addSite('handover_dossiers', {
    id: dossierId, title, current_revision_id: revisionId,
    created_by_id: editor.id, created_at: createdAt, updated_at: publishedAt,
  });
  add('handover_dossier_revisions', revision);
  for (const ref of refs) add('handover_revision_refs', ref);
}

// Keys also define the reset scope. Task events use their logical key because
// the database allocates their integer primary key.
const rowKeys = table => table === 'task_events' ? ['task_id', 'at', 'action'] : (compositeKeys[table] ?? ['id']);
const whereKey = keys => keys.map(key => `${key} = ?`).join(' AND ');
const eventKey = row => JSON.stringify([row.task_id, new Date(row.at).toISOString(), row.action]);

function matchingKeys(table, rows) {
  const keys = rowKeys(table);
  const values = rows.flatMap(row => keys.map(key => row[key]));
  const condition = keys.length === 1
    ? `${keys[0]} IN (${rows.map(() => '?').join(', ')})`
    : rows.map(() => `(${whereKey(keys)})`).join(' OR ');
  return [condition, ...values];
}

// The cleanup must find a row the previous reference day wrote, and that row's
// key may embed the day itself: asset_positions keys on (asset_id, valid_from)
// and a task event is keyed by (task_id, at, action). Two things survive an
// anchor change and are therefore what the delete is built on: the site the row
// belongs to, and the ledger entry the seed wrote when it inserted the row (the
// values as inserted, not as re-derived). Rows a person created in the demo are
// in neither set, so the delete does not select them and they survive a rebuild.
// That is what `fixtureScope` selects. It is not yet what the reset may remove:
// this file also has to protect what those rows point at (see `removableKeys`).
// What it still does not stop is the apply colliding with a person's row —
// moving a seeded asset leaves a second open position that the fixture's own
// insert breaks on — which belongs to the apply, not to the delete.
const keyColumns = table => compositeKeys[table] ?? ['id'];
const quoteName = name => '"' + name.replaceAll('"', '""') + '"';

async function ledgerKeys(tx, table, scoped) {
  // On a table that carries site_id the plain entry is safe to read as well: the
  // site filter below keeps a key of another site from matching anything, and a
  // row whose ownership marker is missing is still the seed's. A table without
  // site_id reads only the ownership entries, because the plain ones describe
  // the FITT fixtures too.
  const names = scoped ? [table, northlineLedgerPrefix + table] : [northlineLedgerPrefix + table];
  const recorded = await tx.all(`SELECT record_id FROM demo_seed_records
    WHERE table_name IN (${names.map(() => '?').join(', ')})`, ...names);
  return new Set(recorded.map(row => row.record_id));
}

function keyCondition(table, keys) {
  const columns = keyColumns(table);
  const tuples = [...keys].map(key => compositeKeys[table] ? recordIdValues(key) : [key]);
  const condition = columns.length === 1
    ? `${columns[0]} IN (${tuples.map(() => '?').join(', ')})`
    : tuples.map(() => `(${columns.map(column => `${column} = ?`).join(' AND ')})`).join(' OR ');
  return [condition, ...tuples.flat()];
}

// Scope of one table's fixtures, or null when there is nothing to remove. Sites
// and users are shells the seed keeps: reset removes them by their stable id and
// an apply never removes them at all.
async function fixtureScope(tx, tables, table) {
  if (table === 'sites' || table === 'users') return null;
  if (table === 'task_events') {
    // The database allocates the event id and the logical key carries the day,
    // so ownership comes from the task, whose id does not move.
    const owners = await ledgerKeys(tx, 'tasks', true);
    for (const task of tables.get('tasks') ?? []) owners.add(task.id);
    if (!owners.size) return null;
    return [`task_id IN (SELECT id FROM tasks WHERE ${SITE_SCOPE}
      AND id IN (${[...owners].map(() => '?').join(', ')}))`, ...SITE_IDS, ...owners];
  }
  const scoped = (tables.get(table) ?? []).some(row => row.site_id !== undefined);
  const keys = await ledgerKeys(tx, table, scoped);
  for (const row of tables.get(table) ?? []) keys.add(fixtureRecordId(table, row));
  if (!keys.size) return null;
  const [condition, ...values] = keyCondition(table, keys);
  return scoped ? [`${SITE_SCOPE} AND (${condition})`, ...SITE_IDS, ...values] : [condition, ...values];
}

// The rows `fixtureScope` selects that the ledger actually records as the
// seed's. Ownership has to be the ledger, not the scope: on `task_events` the
// scope is the owning task, so it also catches the events a person recorded on
// that task. A row the seed never wrote stays a survivor even when the scope
// reaches it.
//
// Entries written before timestamps were normalised carry a `Date.toString()`
// value inside a composite key. `fixtureScope` already translates them back
// through `recordIdValues`, and the comparison has to use the same canonical
// form: otherwise the seed's own row looks unregistered and survives the
// delete, while the apply re-inserts its key.
const canonicalRecordId = recordId => {
  if (!recordId.startsWith('[')) return recordId;
  try {
    return JSON.stringify(recordIdValues(recordId));
  } catch {
    return recordId;
  }
};

async function fixtureKeys(tx, tables, table) {
  const scope = await fixtureScope(tx, tables, table);
  if (!scope) return new Set();
  const [where, ...values] = scope;
  const columns = keyColumns(table);
  const scoped = (tables.get(table) ?? []).some(row => row.site_id !== undefined);
  const ledger = new Set([...await ledgerKeys(tx, table, scoped)].map(canonicalRecordId));
  const rows = await tx.all(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${where}`, ...values);
  return new Set(rows.map(row => fixtureRecordId(table, row)).filter(key => ledger.has(key)));
}

// A number counter is state, not a copy: `last_number` is the only authority for
// the next allocation, and a person's row may already hold the number it issued.
// When a row of the register a counter numbers survives this reset, the counter
// survives with it; removing it would let the next allocation reuse a number
// that row already carries. The register is the table name the counter is named
// after (`quality_ncr_counters` -> `quality_ncrs`), so a third register needs no
// new list here.
async function retainCounters(tx, pending) {
  for (const [table, doomed] of pending) {
    if (!doomed.size || !table.endsWith('_counters')) continue;
    const base = table.slice(0, -'_counters'.length);
    const register = [base, `${base}s`].find(name => pending.has(name));
    if (!register) continue;
    // `site_id` carries the counter's key, so it is read even when the register
    // itself is keyed by another column.
    const columns = [...new Set(['site_id', ...keyColumns(register)])];
    const rows = await tx.all(`SELECT ${columns.join(', ')} FROM ${register}`);
    const surviving = new Set(rows
      .filter(row => !pending.get(register).has(fixtureRecordId(register, row)))
      .map(row => row.site_id));
    for (const key of [...doomed]) if (surviving.has(recordIdValues(key)[0])) doomed.delete(key);
  }
}

// The rows the reset may remove: every fixture row no surviving row names,
// walked up the foreign keys to a fixed point. A row a person created is in no
// fixture scope, so it survives — and so must everything it points at, or the
// delete either aborts the transaction on a foreign key or, under a declared
// cascade, takes the person's row with it. The edges are read from the schema
// (`pragma_foreign_key_list` on SQLite, `pg_constraint` on PostgreSQL), the same
// way the seed-demo reset reads them; no table is named here by hand.
//
// The direction of the walk is what keeps the fixture dataset removable: a
// survivor protects its parents, never its children, so a fixture row nobody
// outside the plan names still goes, and a fixture-only rebuild removes exactly
// what it removed before.
// Some history is part of a surviving parent rather than an independent
// fixture: a handover revision that survives the reset must keep the references,
// attestation records and release data that describe its exact content, or the
// retained revision loses scope and its content hash stops verifying. The
// default walk protects a survivor's parents; these children are protected by a
// surviving parent in return.
const preservedChildren = new Map([
  ['handover_dossier_revisions', new Set(['handover_revision_refs',
    'handover_attestation_requirements', 'handover_attestations', 'release_decisions',
    'handover_execution_links'])],
  // A surviving weekly commitment keeps its event trail and frozen snapshot
  // items: a user publication can retain the commitment itself while the
  // rebuild moves the reference day, and re-dating its events around the same
  // immutable head would corrupt the history. The walk then reaches the
  // surviving snapshot through its preserved items, which keeps its own items
  // and publication event as well.
  ['weekly_commitments', new Set(['weekly_commitment_events', 'weekly_commitment_snapshot_items'])],
  ['weekly_commitment_snapshots', new Set(['weekly_commitment_snapshot_items', 'weekly_commitment_events'])],
]);

async function removableKeys(tx, tables) {
  const pending = new Map();
  for (const table of tables.keys()) pending.set(table, await fixtureKeys(tx, tables, table));
  const references = groupDemoReferences(await inboundDemoReferences(tx, await demoDatabaseIsSqlite(tx)));
  const scopes = new Map();
  let passes = 0;
  for (let changed = true; changed;) {
    if (++passes > 128) throw new Error('Demo reset retention did not reach a fixed point.');
    changed = false;
    for (const [parent, constraints] of references) {
      const doomed = pending.get(parent);
      const preserve = preservedChildren.get(parent);
      if (!doomed?.size && !preserve) continue;
      if (!scopes.has(parent)) scopes.set(parent, await fixtureScope(tx, tables, parent));
      const scope = scopes.get(parent);
      if (!scope) continue;
      const [where, ...values] = scope;
      const parentColumns = keyColumns(parent);
      for (const reference of constraints) {
        // A child table outside the dataset is never removed, so every one of
        // its rows is a survivor and naming it is enough: its own key is only
        // read when the child is a table the reset is also deleting from.
        const tracked = pending.has(reference.child);
        const childColumns = tracked ? keyColumns(reference.child) : [];
        const selected = [
          ...parentColumns.map((column, index) => `parent.${quoteName(column)} AS p${index}`),
          ...childColumns.map((column, index) => `child.${quoteName(column)} AS c${index}`),
        ].join(', ');
        const rows = await tx.all(`SELECT ${selected}
          FROM ${reference.qualifiedChild} AS child
          JOIN (SELECT * FROM ${quoteName(parent)} WHERE ${where}) AS parent ON ${reference.join}`, ...values);
        for (const row of rows) {
          const parentKey = fixtureRecordId(parent,
            Object.fromEntries(parentColumns.map((column, index) => [column, row[`p${index}`]])));
          const childKey = tracked ? fixtureRecordId(reference.child,
            Object.fromEntries(childColumns.map((column, index) => [column, row[`c${index}`]]))) : null;
          if (!doomed.has(parentKey)) {
            if (!preserve?.has(reference.child) || !tracked) continue;
            const childDoomed = pending.get(reference.child);
            if (!childDoomed.has(childKey)) continue;
            childDoomed.delete(childKey);
            changed = true;
            continue;
          }
          // A child that is leaving too does not protect its parent.
          if (tracked && pending.get(reference.child).has(childKey)) continue;
          doomed.delete(parentKey);
          changed = true;
        }
      }
    }
  }
  await retainCounters(tx, pending);
  return pending;
}

async function deleteFixtures(tx, tables, table, removable) {
  const scope = await fixtureScope(tx, tables, table);
  if (!scope) return 0;
  let [where, ...values] = scope;
  const keys = removable?.get(table);
  if (keys) {
    // The selection already starts from the scope; narrowing it to the rows the
    // retention walk cleared is what keeps a named row in place.
    if (!keys.size) return 0;
    const [condition, ...keyValues] = keyCondition(table, keys);
    where = `(${where}) AND (${condition})`;
    values = [...values, ...keyValues];
  }
  return Number((await tx.run(`DELETE FROM ${table} WHERE ${where}`, ...values)).rowCount);
}

// Locator degli oggetti che il seed dichiara per le righe di allegato. Serve ai test:
// una riga senza oggetto, o un oggetto con il locator sbagliato, e' un allegato che la
// demo non potra' aprire. Si confrontano gli insiemi, non i conteggi.
export function declaredAttachmentLocators() {
  return attachmentObjects.map(object => object.storageLocator);
}

export function declaredAttachmentObjects() {
  return attachmentObjects.map(object => ({ ...object }));
}

export function plan() {
  return {
    sites: SITES.map(({ code, jurisdiction, timeZone }) => ({ code, jurisdiction, timeZone })),
    referenceDay: REFERENCE_DAY,
    counts: Object.fromEntries(Array.from(buildDataset(), ([table, rows]) => [table, rows.length])),
  };
}

async function insert(tx, table, rows, insertedIds) {
  if (!rows.length) return 0;
  const keys = rowKeys(table);
  const columns = Object.keys(rows[0]);
  const values = [];
  const bind = value => {
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    values.push(value);
    return '?';
  };
  const tuples = rows.map(row => `(${columns.map(column => bind(row[column])).join(', ')})`);
  const conflict = table === 'task_events' ? '' : ` ON CONFLICT (${keys.join(', ')}) DO NOTHING`;
  const primaryKey = (compositeKeys[table] ?? ['id']).join(', ');
  const inserted = await tx.all(`INSERT INTO ${table} (${columns.join(', ')})
    VALUES ${tuples.join(', ')}${conflict} RETURNING ${primaryKey}`, ...values);
  // A global table is not owned through the ledger: see `globalTables`.
  if (!globalTables.has(table)) await recordNorthlineFixtures(tx, table, inserted);
  // Primary keys of the rows this apply actually inserted. The linking steps
  // below use them so they touch only fresh heads: a null pointer on an
  // existing row is not evidence that the seed still owns it.
  if (insertedIds) {
    insertedIds.set(table, new Set(inserted.map(row => row[(compositeKeys[table] ?? ['id'])[0]])));
  }
  // The apply filters task events against the stored logical key before this
  // call, so every event passed here is new and its database id is what the
  // ledger records. Their RETURNING clause carries only that id.
  if (table === 'task_events' || globalTables.has(table)) return inserted.length;
  const returned = new Set(inserted.map(row => fixtureRecordId(table, row)));
  await registerExistingRows(tx, table, rows.filter(row => !returned.has(fixtureRecordId(table, row))));
  return inserted.length;
}

// ON CONFLICT DO NOTHING hides the rows that already existed, so an earlier
// apply, a partial reset or a restored database can leave seed-owned rows
// without a ledger entry. Existence alone is not identity: a person can create
// a site with the same code, and a real visitor is a member of a demo site.
// Only the exact deterministic key of the dataset (`id`, or `compositeKeys`) is
// adopted, and adoption writes ledger entries only. The existing rows are never
// updated, reinserted or otherwise touched, so append-only triggers and the
// audit trail stay silent.
async function registerExistingRows(tx, table, rows) {
  if (!rows.length || globalTables.has(table)) return 0;
  // Task events allocate their integer id, so the deterministic key is the
  // logical one; the row is fetched first and recorded by the id it carries.
  const columns = table === 'task_events' ? ['id', ...rowKeys(table)] : rowKeys(table);
  const [condition, ...values] = matchingKeys(table, rows);
  const found = await tx.all(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${condition}`, ...values);
  await recordNorthlineFixtures(tx, table, found);
  return found.length;
}

// Standing backfill for a database seeded before this rule existed. It adopts
// the same rows an apply would, writes nothing but ledger entries, and is
// idempotent: a second run finds the same rows and adds no duplicate key.
export async function registerExisting(db) {
  requireDemoAppEnv();
  const tables = buildDataset();
  return db.transaction(async tx => {
    await requireDemoDatabase(tx);
    const registered = {};
    for (const [table, rows] of tables) registered[table] = await registerExistingRows(tx, table, rows);
    return registered;
  });
}

async function lockSites(tx, sites) {
  // A write lock serialises the seed commands using the same site order on both drivers.
  for (const site of sites) await tx.run('UPDATE sites SET id = id WHERE id = ?', site.id);
}

function requireValidPassword(password) {
  if (password !== undefined && (typeof password !== 'string' || !password || password.length > 1024)) {
    throw new Error('Invalid NORTHLINE_SEED_PASSWORD.');
  }
}

async function applyFixtures(tx, tables, password, demoSandbox) {
  const insertedIds = new Map();
  await requireDemoDatabase(tx);
  // A different generation recipe is never reconciled in place. The gate has
  // read-only preflight semantics on refusal and runs before lockSites or any
  // fixture write; upgrades use an explicit reset/rebuild instead.
  await gateDemoSeedApply(tx, { anchor: FINGERPRINT_ANCHOR });
  const registeredSites = await ledgerKeys(tx, 'sites', true);
  const counts = { sites: await insert(tx, 'sites', tables.get('sites')) };
  await lockSites(tx, tables.get('sites'));
  if (demoSandbox) {
    for (const site of tables.get('sites')) {
      // Initialising a newly adopted shell is distinct from a compatible
      // reapply: an existing fixture shell belongs to the site's operational
      // life and its sandbox choice is never rewritten here.
      if (registeredSites.has(site.id)) continue;
      await tx.run('UPDATE sites SET demo_sandbox = TRUE WHERE id = ? AND NOT demo_sandbox', site.id);
    }
  }
  // Fill the preset only when this dataset first adopts the shell. NULL then
  // falls back to the standard preset that excludes strict modules, while a
  // later NULL or explicit value is operational state and survives reapply.
  for (const site of tables.get('sites')) {
    if (registeredSites.has(site.id)) continue;
    await tx.run("UPDATE sites SET module_preset = 'full' WHERE id = ? AND module_preset IS NULL", site.id);
  }
  // Fixture weeks whose site/week is already published by a retained snapshot
  // (a person published the week before the reference day moved) are skipped
  // with their dependent items and events: the existing publication is
  // authoritative and the append-only frozen cohort is left untouched.
  const skippedSnapshots = new Set();
  for (const [table, plannedRows] of tables) {
    if (table === 'sites') continue;
    let rows = plannedRows;
    if (table === 'weekly_commitment_snapshots') {
      const condition = rows.map(() => '(site_id = ? AND week_start = ?)').join(' OR ');
      const existing = await tx.all(`SELECT id, site_id, week_start FROM weekly_commitment_snapshots
        WHERE ${condition}`, ...rows.flatMap(row => [row.site_id, row.week_start]));
      const occupied = new Map(existing.map(row => [`${row.site_id}\u0000${row.week_start}`, row.id]));
      rows = rows.filter(row => {
        const id = occupied.get(`${row.site_id}\u0000${row.week_start}`);
        if (id === undefined || id === row.id) return true;
        skippedSnapshots.add(row.id);
        return false;
      });
    } else if (table === 'weekly_commitment_snapshot_items' || table === 'weekly_commitment_events') {
      rows = plannedRows.filter(row => !skippedSnapshots.has(row.snapshot_id));
    } else if (table === 'users') {
      const [where, ...values] = matchingKeys(table, rows);
      const users = await tx.all(`SELECT id FROM users WHERE ${where}`, ...values);
      const existing = new Set(users.map(user => user.id));
      rows = [];
      for (const row of plannedRows) {
        if (existing.has(row.id)) continue;
        const password_hash = await hashPassword(password ?? randomBytes(32).toString('base64url'));
        rows.push({ ...row, password_hash });
      }
    } else if (table === 'task_events') {
      const [where, ...values] = matchingKeys(table, rows);
      const events = await tx.all(`SELECT task_id, at, action FROM task_events WHERE ${where}`, ...values);
      const existing = new Set(events.map(eventKey));
      const present = rows.filter(row => existing.has(eventKey(row)));
      const presentKeys = new Set(present.map(eventKey));
      rows = rows.filter(row => !presentKeys.has(eventKey(row)));
      // The stored events are filtered out before `insert`, so its early
      // return never sees them: adopt the ones that already exist here, by
      // the id they carry, or a restored database keeps them unregistered.
      await registerExistingRows(tx, table, present);
    } else if (table === 'quality_ncrs') {
      // The head references its own responses: the circular pointer columns
      // go in as null and are linked below, once the responses are in place.
      rows = rows.map(row => ({ ...row, current_response_id: null, accepted_response_id: null }));
    }
    counts[table] = await insert(tx, table, rows, insertedIds);
  }
  // Document heads are inserted with a null current pointer (their revisions
  // are their own children, so the reference would be circular); the pointer
  // is linked here, and only for heads this apply inserted. A head the seed
  // did not insert belongs to the register's later life: a user may have
  // issued a newer revision or withdrawn the document, and reapplying the
  // seed must never walk it back to the fixture revision.
  const freshDocuments = insertedIds.get('documents') ?? new Set();
  for (const site of SITES) {
    for (const [documentIndex, [, , , revisions]] of DOCUMENTS.entries()) {
      const current = revisions.map(([, , issued]) => issued !== null).lastIndexOf(true);
      if (current < 0) continue;
      const documentId = id(site.code, 'document', documentIndex);
      if (!freshDocuments.has(documentId)) continue;
      await tx.run('UPDATE documents SET current_revision_id = ? WHERE id = ?',
        id(site.code, 'document-revision', documentIndex, current),
        documentId);
    }
  }
  // The NCR heads go in with null response pointers (their referenced rows
  // are their own children). The links are filled here, again only for heads
  // inserted now: quality.mjs deliberately clears both pointers when a user
  // rejects a response, so a null pointer on an existing head is a real
  // state, not an uninitialised fixture.
  const freshNcrs = insertedIds.get('quality_ncrs') ?? new Set();
  for (const row of tables.get('quality_ncrs')) {
    if (row.current_response_id === null && row.accepted_response_id === null) continue;
    if (!freshNcrs.has(row.id)) continue;
    await tx.run(`UPDATE quality_ncrs SET current_response_id = ?, accepted_response_id = ?
      WHERE id = ?`,
    row.current_response_id, row.accepted_response_id, row.id);
  }
  return counts;
}

export async function apply(db, { password = process.env.NORTHLINE_SEED_PASSWORD, demoSandbox = true } = {}) {
  requireDemoAppEnv();
  requireValidPassword(password);
  const tables = buildDataset();
  return db.transaction(tx => applyFixtures(tx, tables, password, demoSandbox));
}

// The document and correspondence registers are append-only evidence: their
// revision and event rows refuse per-row deletion while the parent still
// exists. The reset removes the correspondence and document heads first and
// lets the declared cascades take the children; the counts of the cascade
// children are taken beforehand so the report stays exact.
const documentRegisterTables = new Set(['documents', 'document_revisions', 'document_revision_events',
  'document_events', 'correspondence', 'correspondence_recipients', 'correspondence_events',
  'correspondence_transmittal_items', 'correspondence_snapshots']);
// Progress declaration history is append-only too: events refuse deletion while
// their declaration exists. Removing the declaration heads first lets the
// declared foreign-key cascade remove the history.
const declarationRegisterTables = new Set(['progress_declarations', 'progress_declaration_events']);

// The quality registers are append-only evidence with the same shape: NCR
// responses and both event tables refuse per-row deletion while the head
// exists, so the reset removes the heads and lets the declared cascades take
// the children. The WIR heads go first because a failed inspection names its
// NCR; the counters follow the heads they allocated.
const qualityRegisterTables = new Set(['quality_ncr_counters', 'quality_ncr_responses', 'quality_ncr_events',
  'quality_ncrs', 'quality_wir_counters', 'quality_wir_events', 'quality_wirs']);
// ITP and punch history cascades from their heads; the weekly snapshot items
// and events cascade from the snapshot/commitment heads in that order.
const itpRegisterTables = new Set(['itp_points', 'itp_point_events']);
const punchRegisterTables = new Set(['punch_items', 'punch_item_events']);
const weeklyRegisterTables = new Set(['weekly_commitments', 'weekly_commitment_snapshots',
  'weekly_commitment_snapshot_items', 'weekly_commitment_events']);

// Removal in the foreign-key-safe order: children before parents, except the
// append-only registers above, whose heads go first so their own cascades take
// the history. Every table with a site_id is scoped to the two seeded sites,
// which is the part that does not depend on the reference day; a child without
// one is reached through the parent that owns it, or by the key the ledger
// recorded. Shells (sites, users) are removed only by a reset.
//
// Before anything is removed, `removableKeys` decides per table which fixture
// rows a surviving row names and must stay. The counts are then taken from the
// table itself rather than from the selection, because the register children
// follow a retained head instead of the declared cascade: reporting what the
// scope selected would claim a deletion that did not happen.
const countedTables = tables => [...tables.keys(), 'sessions'];
const tableCount = async (tx, table) => Number((await tx.get(`SELECT COUNT(*) AS count FROM ${table}`)).count);

async function removeFixtures(tx, tables, { shells = true } = {}) {
  const removable = await removableKeys(tx, tables);
  const counted = countedTables(tables);
  const before = new Map();
  for (const table of counted) before.set(table, await tableCount(tx, table));
  for (const table of ['quality_wirs', 'quality_ncrs', 'quality_wir_counters', 'quality_ncr_counters']) {
    await deleteFixtures(tx, tables, table, removable);
  }
  // WIRs are gone first because their optional ITP link is restrictive; the
  // ITP heads then cascade their events. Weekly snapshots are removed before
  // commitments because snapshot items still name the commitment head.
  for (const table of ['itp_points', 'punch_items', 'weekly_commitment_snapshots', 'weekly_commitments']) {
    await deleteFixtures(tx, tables, table, removable);
  }
  for (const table of ['correspondence_transmittal_items', 'correspondence_recipients',
    'correspondence', 'documents']) {
    await deleteFixtures(tx, tables, table, removable);
  }
  await deleteFixtures(tx, tables, 'progress_declarations', removable);
  for (const [table, rows] of [...tables].reverse()) {
    if (documentRegisterTables.has(table) || qualityRegisterTables.has(table)
      || declarationRegisterTables.has(table) || itpRegisterTables.has(table)
      || punchRegisterTables.has(table) || weeklyRegisterTables.has(table)) continue;
    if (!shells && (table === 'sites' || table === 'users')) continue;
    if (table === 'users') {
      const placeholders = rows.map(() => '?').join(', ');
      const ids = rows.map(row => row.id);
      await tx.run(`DELETE FROM sessions WHERE user_id IN (${placeholders})`, ...ids);
      await tx.run(`DELETE FROM users WHERE id IN (${placeholders})`, ...ids);
      continue;
    }
    if (table === 'sites') {
      await tx.run(`DELETE FROM sites WHERE id IN (${SITE_IDS.map(() => '?').join(', ')})`, ...SITE_IDS);
      continue;
    }
    await deleteFixtures(tx, tables, table, removable);
  }
  const removed = {};
  for (const table of counted) removed[table] = before.get(table) - await tableCount(tx, table);
  return removed;
}

export async function reset(db) {
  requireDemoAppEnv();
  const tables = buildDataset();
  return db.transaction(async tx => {
    await requireDemoDatabase(tx);
    await lockSites(tx, tables.get('sites'));
    const removed = await removeFixtures(tx, tables);
    await clearNorthlineFixtures(tx);
    return removed;
  });
}

// Explicit recovery path for a changed recipe. Shell sites/accounts and their
// ledger ownership stay in place so user rows that reference fixture parents
// survive the deterministic rebuild; ordinary apply never selects this path.
async function resetFixturesForRebuild(tx, tables) {
  await requireDemoDatabase(tx);
  await lockSites(tx, tables.get('sites'));
  const removed = await removeFixtures(tx, tables, { shells: false });
  await clearNorthlineFixtures(tx, { keep: ['sites', 'users'] });
  // The shell survives for its inbound user references, but an explicit
  // rebuild still adopts the current fixture window just like a fresh seed.
  for (const site of tables.get('sites')) {
    await tx.run('UPDATE sites SET start_date = ?, end_date = ? WHERE id = ?',
      site.start_date, site.end_date, site.id);
  }
  await gateDemoSeedApply(tx, { rebuild: true, anchor: FINGERPRINT_ANCHOR });
  return removed;
}

export async function resetForRebuild(db) {
  requireDemoAppEnv();
  const tables = buildDataset();
  return db.transaction(tx => resetFixturesForRebuild(tx, tables));
}

export async function resetAndApply(db, { password = process.env.NORTHLINE_SEED_PASSWORD, demoSandbox = true } = {}) {
  requireDemoAppEnv();
  requireValidPassword(password);
  const tables = buildDataset();
  return db.transaction(async tx => {
    const removed = await resetFixturesForRebuild(tx, tables);
    const inserted = await applyFixtures(tx, tables, password, demoSandbox);
    return { removed, inserted };
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.log(JSON.stringify({ dryRun: true, ...plan() }, null, 2));
  } else {
    const uploadAttachments = args.includes('--upload-attachments');
    const action = args.filter(argument => argument !== '--upload-attachments')[0];
    if (args.filter(argument => argument !== '--upload-attachments').length !== 1
      || !['--apply', '--reset', '--reset-apply', '--register-existing'].includes(action)) {
      throw new Error('Usage: node server/seed-northline.mjs [--apply | --reset | --reset-apply | --register-existing] [--upload-attachments]');
    }
    if (process.env.NODE_ENV === 'production') throw new Error('Synthetic seed is disabled in production.');
    requireDemoAppEnv();
    if ((process.env.DB_DRIVER || 'sqlite') === 'sqlite') {
      const path = process.env.DATA_DIR || './data/app.db';
      if (!(await stat(path, { throwIfNoEntry: false }))?.isFile()) {
        throw new Error('Demo seed operation requires an existing SQLite database file.');
      }
    }
    const db = await openDb(undefined, { migrate: false, initializeSchema: false });
    try {
      const result = action === '--apply' ? { applied: true, inserted: await apply(db) }
        : action === '--reset' ? { reset: true, removed: await reset(db) }
          : action === '--reset-apply'
            ? { applied: true, ...await resetAndApply(db) }
            : { registered: await registerExisting(db) };
      // Carica i byte dichiarati dalle fixture solo dopo che le righe esistono:
      // se lo storage non e' configurato, il comando fallisce invece di fingere.
      if (uploadAttachments) {
        const rows = await db.all(`SELECT storage_locator, content_sha256 FROM attachments
          WHERE storage_locator LIKE 'synthetic/northline/%'`);
        const persistedSha256 = new Map(rows.map(row => [row.storage_locator, row.content_sha256]));
        result.attachments = await materialiseAttachmentObjects({ storage: new S3Storage(), persistedSha256 });
      }
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await closeDb(db);
    }
  }
}
