import { requireModule } from './module-access.mjs';
// In-app assistant: a server-side proxy to the model with a small, read-only tool set.
// The key never reaches the browser, every query is scoped to one site and the caller's
// role, and the model can only read: writes stay in the forms the user confirms.
import { getSite, RepositoryError, requireRole } from './repository.mjs';
import { assistantPrices, assertAssistantBudget, beginAssistantUsage, finishAssistantUsage } from './assistant-usage.mjs';
import { calendarDateFormatter, calendarDayStart, weekStart } from './operational-day.mjs';

const fail = (code, message, status = 400) => { throw new RepositoryError(status, message, code); };
// The provider-specific default belongs to the legacy DeepSeek credential only.
const LEGACY_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = process.env.ASSISTANT_MODEL || 'deepseek-flash';
const MAX_TOOL_ROUNDS = 4;
const MAX_ROWS = 20;

const trimmed = value => typeof value === 'string' ? value.trim() : '';

// One credential, two names. ASSISTANT_API_KEY is the current variable; DEEPSEEK_API_KEY is
// read only as a fallback, for installations configured before the rename. The source decides
// the destination: a generic key must name its base URL, so the key is never sent to a default
// endpoint that belongs to another provider.
export function assistantProviderConfig({ apiKey, baseUrl, env = process.env } = {}) {
  const source = apiKey !== undefined ? 'option' : trimmed(env.ASSISTANT_API_KEY) ? 'env' : 'legacy';
  const key = apiKey !== undefined ? trimmed(apiKey)
    : source === 'env' ? trimmed(env.ASSISTANT_API_KEY) : trimmed(env.DEEPSEEK_API_KEY);
  const configured = baseUrl !== undefined ? trimmed(baseUrl) : trimmed(env.ASSISTANT_BASE_URL);
  if (!key) return { key: '', baseUrl: configured || null, source };
  if (configured) return { key, baseUrl: configured, source };
  // Only a key passed programmatically or the legacy DeepSeek variable keep the old default.
  if (source === 'env') return { key, baseUrl: null, source };
  return { key, baseUrl: LEGACY_BASE, source };
}

export function assistantApiKey(env = process.env) {
  return assistantProviderConfig({ env }).key;
}

// Optional provider-routing policy for OpenAI-compatible gateways. OpenRouter uses
// this to enforce ZDR and a provider allowlist per request; direct providers ignore it.
function validProvider(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || JSON.stringify(parsed).length > 4000) return false;
  const strings = value => Array.isArray(value) && value.length <= 20 && value.every(item => typeof item === 'string' && item.length <= 120);
  const allowed = new Set(['order', 'allow_fallbacks', 'only', 'ignore', 'data_collection', 'zdr', 'sort', 'max_price', 'quantizations', 'require_parameters']);
  for (const [key, item] of Object.entries(parsed)) {
    if (!allowed.has(key)) return false;
    if (['order', 'only', 'ignore', 'quantizations'].includes(key) && !strings(item)) return false;
    if (['allow_fallbacks', 'zdr', 'require_parameters'].includes(key) && typeof item !== 'boolean') return false;
    if (key === 'data_collection' && !['allow', 'deny'].includes(item)) return false;
    if (key === 'sort' && (typeof item !== 'string' || item.length > 40)) return false;
    if (key === 'max_price' && !((typeof item === 'number' && Number.isFinite(item) && item >= 0) || (item && typeof item === 'object' && !Array.isArray(item)))) return false;
  }
  return true;
}
export function providerPolicy(value = process.env.ASSISTANT_PROVIDER_JSON) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return validProvider(parsed) ? parsed : { invalid: true };
  } catch {
    return { invalid: true };
  }
}
const DEFAULT_PROVIDER = providerPolicy();

const FAMILIES = {
  deviations: { table: 'deviations', label: 'deviation_no',
    columns: 'id, deviation_no, title, status, priority, assigned_to, creation_date, closed_date',
    search: ['deviation_no', 'title', 'problem_description'], order: 'creation_date DESC',
    dateColumn: 'creation_date', dateKind: 'timestamp' },
  site_progress_items: { table: 'site_progress_items', label: 'description',
    columns: 'id, description, section, plc_area, progress_pct, planned_progress_pct, progress_type_id',
    search: ['description', 'section', 'plc_area'], order: 'source_row' },
  cost_impacts: { table: 'cost_impacts', label: 'title',
    columns: 'id, title, status, claim_amount, settlement_amount, result, created_at', search: ['title'], order: 'created_at DESC' },
  time_bookings: { table: 'time_bookings', label: 'hours',
    columns: 'id, work_day_id, site_progress_item_id, hours, created_at', search: [], order: 'created_at DESC' },
  tasks: { table: 'tasks', label: 'title',
    columns: 'id, title, status, priority, executor, verifier, due_date', search: ['title', 'area'], order: 'created_at DESC',
    dateColumn: 'due_date' },
  diary: { table: 'diary', label: 'operational_date',
    columns: 'id, operational_date, shift, plan, actual, impediments, next_step', search: ['actual', 'plan'], order: 'operational_date DESC',
    dateColumn: 'operational_date' },
  wbs: { table: 'project_structure', label: 'wbs_code',
    columns: 'id, wbs_code, description, level, progress_pct, planned_start, planned_finish',
    search: ['wbs_code', 'description'], order: 'sort_order' },
};

// Relative periods are resolved on the server from the site's current calendar date, so the
// model never has to do date arithmetic and the tool arguments stay verifiable.
const PERIODS = ['today', 'this_week'];
function periodRange(period, today) {
  if (period === 'today') return { from: today, to: today };
  const monday = weekStart(today), sunday = new Date(`${monday}T00:00:00Z`);
  sunday.setUTCDate(sunday.getUTCDate() + 6);
  return { from: monday, to: sunday.toISOString().slice(0, 10) };
}

// A stored calendar day and a stored instant are different things: `creation_date` of an
// imported deviation is a timestamp, so a date-only bound would exclude every record after
// midnight. A timestamp column is filtered on the half-open interval of the site's calendar
// day, with the boundary computed in the site time zone (a daylight-saving change included).
function nextCalendarDay(day) {
  const next = new Date(`${day}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

// SQLite stores imported instants with microsecond precision; the bound uses the same
// shape so text ordering stays chronological, and PostgreSQL accepts the same literal.
const sqlInstant = instant => new Date(instant).toISOString().replace(/\.(\d{3})Z$/, '.$1000Z');

function rangeFilter(family, range, timeZone) {
  if (family.dateKind !== 'timestamp') return { sql: `${family.dateColumn} BETWEEN ? AND ?`, values: [range.from, range.to] };
  const from = calendarDayStart(range.from, timeZone);
  const to = calendarDayStart(nextCalendarDay(range.to), timeZone);
  if (!Number.isFinite(from) || !Number.isFinite(to)) fail('TOOL_INVALID_PERIOD', 'Fuso orario non valido.');
  return { sql: `${family.dateColumn} >= ? AND ${family.dateColumn} < ?`, values: [sqlInstant(from), sqlInstant(to)] };
}

const PERIOD_PARAM = { type: 'string', enum: PERIODS,
  description: 'Intervallo sulla data corrente: today = oggi, this_week = lunedì-domenica. Il server calcola le date.' };

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'find_records',
      description: 'Cerca record del cantiere corrente. Restituisce poche righe con id, codice e stato.',
      parameters: { type: 'object', properties: {
        family: { type: 'string', enum: Object.keys(FAMILIES) },
        text: { type: 'string', description: 'Testo da cercare (codice, titolo, descrizione).' },
        status: { type: 'string', description: 'Filtro esatto sullo stato, quando la famiglia ne ha uno.' },
        period: PERIOD_PARAM,
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      }, required: ['family'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'count_records',
      description: 'Conta i record di una famiglia, eventualmente per stato.',
      parameters: { type: 'object', properties: {
        family: { type: 'string', enum: Object.keys(FAMILIES) },
        status: { type: 'string', description: 'Filtro esatto sullo stato, quando la famiglia ne ha uno.' },
        group_by_status: { type: 'boolean' },
        period: PERIOD_PARAM,
      }, required: ['family'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'sum_hours',
      description: 'Somma le ore prenotate, totali o per elemento di avanzamento.',
      parameters: { type: 'object', properties: { by_item: { type: 'boolean' }, period: PERIOD_PARAM }, required: [] },
    },
  },
];

const ABSENT = { it: 'non risulta nei dati di questo cantiere', en: 'no such data in this site' };
const UNVERIFIED = { it: 'non ho potuto verificarlo', en: 'I could not verify it' };

const SYSTEM = {
  it: ({ today, timeZone }) => `Sei l'assistente dentro SiteAssistant, un gestionale di cantiere. Rispondi in italiano, breve e concreto.
Oggi è il ${today}. Fuso orario del cantiere: ${timeZone}.
Regole non negoziabili:
- Usa solo i dati che ottieni dai tool. Non inventare numeri, stati, date o nomi. Non dedurre un totale che non hai calcolato.
- Ogni affermazione su esistenza, assenza, conteggio o stato di dati di cantiere deve poggiare su un risultato di uno strumento per questo cantiere e per i filtri richiesti.
- Se una ricerca pertinente non restituisce righe, rispondi esattamente: "${ABSENT.it}".
- Se uno strumento fallisce o non puoi verificare, rispondi esattamente: "${UNVERIFIED.it}".
- Per "oggi" e "questa settimana" passa period "today" o "this_week": il server calcola le date, la settimana va dal lunedì alla domenica. Non calcolare date a mano.
- Cita sempre i record che usi con il loro codice tra parentesi quadre, per esempio [DEV-014] o [WBS 2.1].
- Non puoi scrivere: se l'utente chiede di modificare qualcosa, spiega quale schermata aprire.
- Massimo 120 parole, salvo richiesta esplicita di dettaglio.
- Se la domanda è in inglese, rispondi in inglese con gli stessi codici.`,
  en: ({ today, timeZone }) => `You are the assistant inside SiteAssistant, a construction site management tool. Answer in English, briefly and concretely.
Today is ${today}. Site time zone: ${timeZone}.
Non-negotiable rules:
- Use only the data returned by the tools. Never invent numbers, statuses, dates or names. Do not derive a total you did not compute.
- Any statement about existence, absence, count or status of site data must rest on a tool result for this site and for the requested filters.
- If a relevant search returns no rows, answer exactly: "${ABSENT.en}".
- If a tool fails or you cannot verify, answer exactly: "${UNVERIFIED.en}".
- For "today" and "this week" pass period "today" or "this_week": the server computes the dates, Monday to Sunday. Do not compute dates yourself.
- Always cite the records you use with their code in square brackets, for example [DEV-014] or [WBS 2.1].
- You cannot write: if the user asks to change something, explain which screen to open.
- At most 120 words unless the user explicitly asks for detail.
- If the question is in Italian, answer in Italian with the same codes.`,
};

// Questions that ask for site facts need a tool result; "how do I use this screen" does not.
// A data marker always wins: "help me count the open deviations" is a data question even when
// it opens with a navigation phrase. Navigation only suppresses a bare mention of a record
// family, as in "how do I open the deviations screen".
const NAVIGATION = /\b(how (do|can|does|should|to)\b|where (do|can|is|are)\b|come (si|posso|faccio|devo)\b|dove (si|posso|trovo)\b|aiuto|help me|explain how|spiega come)\b/i;
const DATA_INTENT = [
  /\b(quant[oa]|quanti|quante|numero|conteggio|totale|somma)\b/i,
  /\b(ci sono|esist[eo]|esistono|risulta|risultano|sono presenti)\b/i,
  /\b(elenco|elenca|lista|mostra|trova|cerca|dimmi|riassumi)\b/i,
  /\b(in ritardo|in scadenza|scade|scadenza|ritardo)\b/i,
  /\b(oggi|ieri|questa settimana|settimana scorsa|mese scorso)\b/i,
  /\b(how many|count|number of|total|sum|summar\w*)\b/i,
  /\b(are there|is there|does .* exist|do .* exist|exist)\b/i,
  /\b(list|show|find|search|tell me|due|overdue|late)\b/i,
  /\b(today|yesterday|this week|last week|this month)\b/i,
];
// Record families the assistant can query, keyed by the FAMILIES table.
const FAMILY_INTENT = {
  deviations: /\b(deviazion\w*|deviation\w*)\b/i,
  tasks: /\b(attivit\w*|activit\w*|task\w*)\b/i,
  diary: /\b(diario|diary)\b/i,
  time_bookings: /\b(ore|hours|prenotazion\w*|booking\w*)\b/i,
  cost_impacts: /\b(impatt\w*|impact\w*|claim\w*)\b/i,
  site_progress_items: /\b(avanzamento|progress)\b/i,
  wbs: /\b(wbs|struttura|work structure)\b/i,
};
// "in progress" is a task status, not a mention of the progress family: status phrases are
// removed before the subject is detected, or one question would name two families. The
// separator may be a space or a hyphen ("in-progress", "work-in-progress").
const STATUS_PHRASE = /\b(in[\s-]+progress|in[\s-]+corso|da verificare|to verify|lavor[oi] completat[oi]|work completed)\b/gi;
// Data the assistant is asked about but has no read tool for. A successful query on some other
// family cannot answer these: it must not be treated as a pertinent result.
const UNSUPPORTED_SUBJECT = new RegExp('\\b(' + [
  'ispezion\\w*', 'inspection\\w*', 'finding\\w*', 'certificat\\w*', 'certification\\w*',
  'attrezzatur\\w*', 'equipment\\w*', 'tool\\w*', 'pacchett\\w*', 'package\\w*',
  'spedizion\\w*', 'shipment\\w*', 'asset\\w*',
].join('|') + ')\\b', 'i');

export function requestedFamilies(text) {
  if (typeof text !== 'string') return [];
  const subject = text.replace(STATUS_PHRASE, ' ');
  return Object.entries(FAMILY_INTENT).filter(([, pattern]) => pattern.test(subject)).map(([family]) => family);
}

export function dataIntent(text) {
  if (typeof text !== 'string') return false;
  if (DATA_INTENT.some(pattern => pattern.test(text))) return true;
  if (NAVIGATION.test(text)) return false;
  return requestedFamilies(text).length > 0 || UNSUPPORTED_SUBJECT.test(text);
}

const isFailure = result => typeof result?.error === 'string';
const isEmptyResult = (name, result) => name === 'find_records' ? result?.count === 0
  : name === 'count_records' ? result?.total === 0 : false;

// Status words that name a stored value, per family. Only an unambiguous question (one family,
// one valid status) makes the filter checkable.
const STATUS_INTENT = {
  open: /\b(apert[aeio]|open)\b/i,
  closed: /\b(chius[aeio]|closed)\b/i,
  rejected: /\b(rifiutat[aeio]|respint[aeio]|rejected)\b/i,
  approved: /\b(approvat[aeio]|approved)\b/i,
  blocked: /\b(bloccat[aeio]|blocked)\b/i,
  todo: /\b(da fare|da eseguire|to do|to-do|todo)\b/i,
  to_verify: /\b(da verificare|to verify)\b/i,
  in_progress: /\b(in[\s-]+corso|in[\s-]+progress)\b/i,
  work_completed: /\b(lavor[oi] completat[oi]|work completed)\b/i,
  submitted: /(?<!notifica )(?<!notifiche )\b(inviat[aei]|presentat[aeio]|submitted)\b/i,
  notification_sent: /\b(notifica inviata|notifiche inviate|notificat[oaie]|notification sent)\b/i,
};
const STATUS_VALUES = {
  deviations: ['open', 'approved', 'in_progress', 'work_completed', 'closed', 'rejected'],
  tasks: ['todo', 'in_progress', 'to_verify', 'closed', 'blocked'],
  cost_impacts: ['open', 'notification_sent', 'submitted', 'closed'],
};

// Relative periods the tools accept, keyed by the value the model must pass. A question that
// names exactly one of them commits the answer to that window.
const PERIOD_INTENT = {
  today: /\b(oggi|today)\b/i,
  this_week: /\b(questa settimana|settimana corrente|this week)\b/i,
};

// Every status the question names and that is meaningful for at least one of its families.
// A multi-part question ("closed tasks and closed deviations", "open and closed deviations")
// asks for each of these combinations, so a call is checked against the question, not against
// a single global filter.
function mentionedStatuses(text) {
  if (typeof text !== 'string') return [];
  return Object.entries(STATUS_INTENT).filter(([, pattern]) => pattern.test(text)).map(([status]) => status);
}

// The status a question names belongs to the family named next to it: "open deviations and
// closed tasks" asks for two specific pairs, not for the four combinations of a Cartesian
// product. A status segment without a family applies to every named family that has it.
function statusAssociations(text, families) {
  if (typeof text !== 'string' || !families.length) return [];
  const pairs = [];
  for (const segment of text.split(/\b(?:and|or|e|o)\b|,/i)) {
    const segmentFamilies = requestedFamilies(segment);
    for (const status of mentionedStatuses(segment)) {
      for (const family of (segmentFamilies.length ? segmentFamilies : families)) {
        if (!STATUS_VALUES[family]?.includes(status)) continue;
        const pair = `${family}:${status}`;
        if (!pairs.includes(pair)) pairs.push(pair);
      }
    }
  }
  return pairs.map(pair => {
    const [family, status] = pair.split(':');
    return { family, status };
  });
}

// Every period the question names. A question can ask for more than one ("today and this
// week"): each answer is validated against the period it actually queried.
function requestedPeriods(text) {
  if (typeof text !== 'string') return [];
  return Object.keys(PERIOD_INTENT).filter(period => PERIOD_INTENT[period].test(text));
}

// The period a question names belongs to the family named next to it: "deviations today and
// tasks this week" asks for two windows, not for the four combinations of a Cartesian product.
// A period segment without a family applies to every named family, like a status segment.
function periodAssociations(text, families) {
  if (typeof text !== 'string' || !families.length) return [];
  const pairs = [];
  for (const segment of text.split(/\b(?:and|or|e|o)\b|,/i)) {
    const segmentFamilies = requestedFamilies(segment);
    for (const period of requestedPeriods(segment)) {
      for (const family of (segmentFamilies.length ? segmentFamilies : families)) {
        const pair = `${family}:${period}`;
        if (!pairs.includes(pair)) pairs.push(pair);
      }
    }
  }
  return pairs.map(pair => {
    const [family, period] = pair.split(':');
    return { family, period };
  });
}

// The status and the period a question names belong to each other when they sit in the same
// clause: "open deviations today and closed deviations this week" asks for two pairs, not for
// the four combinations of the family's statuses and periods. A status named without a period
// has no window of its own and takes the one resolved for its family. A clause that names its
// own family and no period, while the question names a window elsewhere ("open deviations today
// or any open deviations at all"), asks the window-less question itself: that clause is kept
// apart, so a zero over one window cannot stand for the whole question.
function statusPeriodAssociations(text, families) {
  if (typeof text !== 'string' || !families.length) return [];
  const pairs = [];
  const namesWindow = requestedPeriods(text).length > 0;
  for (const segment of text.split(/\b(?:and|or|e|o)\b|,/i)) {
    const segmentFamilies = requestedFamilies(segment);
    const segmentStatuses = mentionedStatuses(segment);
    const segmentPeriods = requestedPeriods(segment);
    // A bare status in "todo or blocked tasks today" only lists one of the statuses the window
    // applies to; it does not ask the window-less question.
    const unrestricted = namesWindow && segmentFamilies.length > 0;
    for (const status of segmentStatuses) {
      for (const family of (segmentFamilies.length ? segmentFamilies : families)) {
        if (!STATUS_VALUES[family]?.includes(status)) continue;
        for (const period of (segmentPeriods.length ? segmentPeriods : [null])) {
          if (!pairs.some(pair => pair.family === family && pair.status === status && pair.period === period)) {
            pairs.push(period ? { family, status, period } : { family, status, period, unrestricted });
          }
        }
      }
    }
  }
  return pairs;
}

// A result is pertinent when it covers the requested period and queried a record family the
// question named; for an unambiguous status question, the family's status column must have
// been filtered by that value. A question that names no queryable family is rejected in
// claimGuard before any result is considered: no family can be shown to answer it.
// Coverage matters as much as the subject: an unrestricted question ("are there deviations?")
// is not answered by a query narrowed to one status or one period, and a status question is not
// answered by a query counting some other status.
// A call covers a family's window when it named one of the periods requested for that family,
// or, when the question requested none for it, when it stayed unrestricted. A request may
// include the window-less question itself ("any open at all"), which a call with no period
// covers.
const periodCovers = (requested, period) => requested.length ? requested.includes(period ?? null) : period === undefined;

function isPertinent({ name, args, result }, families, associations, periodsFor, statusPeriods = []) {
  if (name === 'sum_hours') {
    return (!families.length || families.includes('time_bookings')) && periodCovers(periodsFor('time_bookings'), args?.period);
  }
  const family = args?.family;
  if (!Object.hasOwn(FAMILIES, family)) return false;
  if (families.length && !families.includes(family)) return false;
  if (!periodCovers(periodsFor(family), args?.period)) return false;
  if (!FAMILIES[family].columns.includes('status')) return true;
  // Grouped counts list every status of the family, so they cover a requested status even when
  // its count is zero and it therefore has no row in by_status.
  const grouped = args?.group_by_status === true && Array.isArray(result?.by_status);
  const familyStatuses = associations.filter(association => association.family === family)
    .map(association => association.status);
  if (args?.status !== undefined) {
    if (!(familyStatuses.includes(args.status) && STATUS_VALUES[family]?.includes(args.status))) return false;
    // A status and its window are asked for together: a count of open deviations this week is
    // no evidence about the same deviations today, even when both windows were requested for
    // another pair of the question. A pair without a window of its own leaves the family's
    // coverage above in charge.
    const joint = statusPeriods.filter(pair => pair.family === family && pair.status === args.status);
    return !joint.length || joint.some(pair => !pair.period || pair.period === args.period);
  }
  return familyStatuses.length ? grouped : true;
}

// A claim about site data must rest on a successful and pertinent tool result. When it does
// not, the reply is replaced: no pertinent result, or a last round with nothing usable, means
// "not verified"; a pertinent search that returns no rows means "no such data in this site".
// A search on another family, without the requested status, or over another period cannot
// support either statement. A cited subject the assistant cannot query is never supported.
// The latest message is authoritative; a follow-up that names no family borrows the subject
// from the nearest earlier question that named one, so the guard resolves references the same
// way the provider does. A status or period named by the follow-up stays; one it does not name
// is inherited with the subject.
function resolveScope(question, prior) {
  // Walk the conversation in order so an intermediate follow-up ("How many closed ones?")
  // updates the scope the next follow-up ("How many today?") inherits. A question that
  // names a family starts a new subject; one that names only a status or a period updates
  // that part and keeps the rest. A resolved family keeps the period named next to it, so
  // "deviations today and tasks this week" keeps its two windows in a follow-up that names
  // no period: the global union of the periods is not the same answer. A status keeps the
  // period named next to it, and both survive a follow-up that names neither.
  let scope = { families: [], associations: [], periods: [], periodsByFamily: [], statusPeriods: [] };
  for (const message of [...prior, question]) {
    const families = requestedFamilies(message);
    const statusWords = mentionedStatuses(message);
    const periods = requestedPeriods(message);
    if (families.length) {
      scope = { families, associations: statusAssociations(message, families), periods,
        periodsByFamily: periodAssociations(message, families),
        statusPeriods: statusPeriodAssociations(message, families) };
    } else if (statusWords.length || periods.length) {
      if (statusWords.length) {
        scope.associations = statusAssociations(message, scope.families);
        scope.statusPeriods = statusPeriodAssociations(message, scope.families);
      }
      if (periods.length) {
        scope.periods = periods;
        scope.periodsByFamily = periodAssociations(message, scope.families);
        // A new window replaces the inherited ones, so a status that named no window of its
        // own is answered over the periods this question asked for.
        if (!statusWords.length) {
          scope.statusPeriods = scope.associations.map(({ family, status }) => ({ family, status, period: null }));
        }
      }
    }
  }
  return scope;
}

// A follow-up that names only a status or a period ("And the closed ones?") carries no data
// marker of its own. The conversation already named the family, so the answer is as factual as
// the question it follows: without this the guard would treat it as ordinary conversation and
// let an ungrounded reply through. A how-to follow-up stays a direct answer.
function conversationIntent(question, prior) {
  if (dataIntent(question)) return true;
  if (typeof question !== 'string' || NAVIGATION.test(question)) return false;
  return requestedFamilies(question).length === 0 && resolveScope(question, prior).families.length > 0;
}

export function claimGuard({ reply, lang, intent, question, prior = [], calls, results, lastRound }) {
  if (!intent) return reply;
  const { families, associations, periods, periodsByFamily, statusPeriods } = resolveScope(question, prior);
  // A data question must name a record family the tools can read, and must not name a subject
  // they cannot read: a successful query on another family establishes neither the absence nor
  // the existence of the requested fact.
  if (!families.length || UNSUPPORTED_SUBJECT.test(question || '')) return UNVERIFIED[lang];
  // Each family keeps the periods named next to it, so two pairs are not turned into a
  // Cartesian product. The pairs resolved by resolveScope survive a follow-up that names no
  // period: "And how many?" after "...deviations today and tasks this week" still means one
  // window per family. A question that names no period at all inherits the resolved window
  // for every family: "How many closed ones?" after "...deviations today?" still means today.
  const periodPairs = periodsByFamily;
  const periodsFor = family => {
    const named = periodPairs.filter(pair => pair.family === family).map(pair => pair.period);
    const windows = [...(named.length ? named : (periodPairs.length ? [] : periods))];
    // A clause that named no period at all asks a question of its own ("any open deviations at
    // all"): the window-less query joins the windows requested for its family.
    if (statusPeriods.some(pair => pair.family === family && pair.unrestricted)) windows.push(null);
    return windows;
  };
  const successful = results.map((result, index) => ({ result, name: calls[index].name, args: calls[index].args }))
    .filter(({ result }) => !isFailure(result));
  if (!successful.length) return UNVERIFIED[lang];
  // A failing tool alongside a usable, pertinent result is not a failed verification: the
  // recovery round after the error keeps the answer, and the user keeps its citations.
  const usable = lastRound.some(({ name, args, result }) => !isFailure(result) && !isEmptyResult(name, result) &&
    isPertinent({ name, args, result }, families, associations, periodsFor, statusPeriods));
  if (lastRound.some(({ result }) => isFailure(result)) && !usable) return UNVERIFIED[lang];
  const pertinent = successful.filter(entry => isPertinent(entry, families, associations, periodsFor, statusPeriods));
  if (!pertinent.length) return UNVERIFIED[lang];
  const records = pertinent.filter(entry => entry.name !== 'sum_hours');
  // An absence is a statement about the whole question: every family it names must have
  // been queried successfully. One empty family says nothing about the others. A text
  // filter the question did not ask for narrows the search instead of covering it.
  const familyOf = entry => entry.name === 'sum_hours' ? 'time_bookings' : entry.args?.family;
  const requestedText = entry => typeof entry.args?.text === 'string' ? entry.args.text.toLowerCase() : null;
  const coversFamily = entry => requestedText(entry) === null
    || String(question || '').toLowerCase().includes(requestedText(entry));
  const absenceRecords = records.filter(coversFamily);
  // Absence is claimed only when every requested combination of family, status and period
  // has its own successful result: two separate coverage sets would let open/today and
  // rejected/this_week stand for open or rejected today or this week. A family keeps the
  // periods named next to it, so another family's window does not stand for it. A grouped
  // count covers every status of its family only when it is not itself filtered by a status.
  const associatedFamilies = new Set(associations.map(association => association.family));
  const statusOptions = [
    ...associations,
    ...families.filter(family => !associatedFamilies.has(family)).map(family => ({ family, status: null })),
  ];
  const combinations = statusOptions.flatMap(({ family, status }) => {
    // A status keeps the periods named next to it: "open today and closed this week" is two
    // pairs, not the four combinations of the family's statuses and periods. A status named
    // without a period takes the window resolved for its family, but a clause that named no
    // period on purpose keeps that window-less question as a combination of its own.
    const paired = status
      ? statusPeriods.filter(pair => pair.family === family && pair.status === status
        && (pair.period || pair.unrestricted)).map(pair => pair.period)
      : [];
    const requested = paired.length ? paired : periodsFor(family);
    const options = requested.length ? requested : [null];
    return options.flatMap(period => {
      if (period && !(family === 'time_bookings' || FAMILIES[family]?.dateColumn)) return [];
      return [{ family, status, period }];
    });
  });
  const covers = (entry, { family, status, period }) => {
    if (familyOf(entry) !== family) return false;
    if (status) {
      const groupedAll = entry.args?.group_by_status === true && entry.args?.status === undefined
        && Array.isArray(entry.result?.by_status);
      if (entry.args?.status !== status && !groupedAll) return false;
    }
    return period ? entry.args?.period === period : entry.args?.period === undefined;
  };
  const missing = combinations.filter(combination => !absenceRecords.some(entry => covers(entry, combination)));
  // The absence rule speaks for the whole question, so it only applies when no requested
  // family has a positive result. A successful total on one family ("7 booked hours") is
  // not an empty result: it supports the answer even though another family counted zero.
  if (pertinent.every(({ name, result }) => isEmptyResult(name, result))) {
    return missing.length ? UNVERIFIED[lang] : ABSENT[lang];
  }
  return reply;
}

// One rate limiter per process: the demo runs a single instance.
const attempts = new Map();
export const WINDOW_MS = 60 * 60 * 1000;
export const MAX_PER_WINDOW = 30;
export function allowRequest(userId, now = Date.now()) {
  const entry = attempts.get(userId) || { count: 0, reset: now + WINDOW_MS };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + WINDOW_MS; }
  entry.count += 1;
  attempts.set(userId, entry);
  return entry.count <= MAX_PER_WINDOW;
}

const escapeLike = value => String(value).replace(/[%_\\]/g, match => `\\${match}`);

async function runTool(db, { siteId, user, today, timeZone }, name, args) {
  if (!TOOLS.some(tool => tool.function.name === name)) fail('UNKNOWN_TOOL', 'Strumento non disponibile.');
  const family = Object.hasOwn(FAMILIES, args?.family) ? FAMILIES[args.family] : undefined;
  if (name !== 'sum_hours' && !family) fail('UNKNOWN_FAMILY', 'Famiglia non supportata.');
  // The period is resolved here, not by the model, so "today" and "this week" are the site's
  // calendar dates and the resulting tool arguments can be checked.
  const resolved = { ...args };
  let range;
  if (args?.period !== undefined) {
    if (!PERIODS.includes(args.period)) fail('TOOL_INVALID_PERIOD', 'Intervallo non supportato.');
    range = periodRange(args.period, today);
    resolved.from = range.from;
    resolved.to = range.to;
  }
  await requireRole(db, siteId, user);
  const module = name === 'sum_hours' ? 'bookings'
    : ({ site_progress_items: 'progress', cost_impacts: 'impacts', time_bookings: 'bookings' })[args.family] || args.family;
  await requireModule(db, siteId, user, module);
  if (name === 'find_records') {
    if (args.family === 'time_bookings') await requireModule(db, siteId, user, 'workforce_names');
    if (range && !family.dateColumn) fail('TOOL_UNSUPPORTED_PERIOD', 'Intervallo non disponibile per questa famiglia.');
    const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), MAX_ROWS) : 10;
    const clauses = ['site_id = ?'], values = [siteId];
    if (args.status && typeof args.status === 'string' && family.columns.includes('status')) { clauses.push('status = ?'); values.push(args.status); }
    if (args.text && family.search.length) {
      // LOWER+LIKE works on both drivers; ILIKE is PostgreSQL-only.
      clauses.push(`(${family.search.map(column => `LOWER(${column}) LIKE LOWER(?)`).join(' OR ')})`);
      for (const _ of family.search) values.push(`%${escapeLike(args.text)}%`);
    }
    if (range) { const bound = rangeFilter(family, range, timeZone); clauses.push(bound.sql); values.push(...bound.values); }
    const rows = await db.all(`SELECT ${family.columns} FROM ${family.table} WHERE ${clauses.join(' AND ')}
      ORDER BY ${family.order} LIMIT ${limit}`, ...values);
    return { args: resolved, result: { family: args.family, count: rows.length, ...(range ? { period: range } : {}), rows } };
  }
  if (name === 'count_records') {
    if (range && !family.dateColumn) fail('TOOL_UNSUPPORTED_PERIOD', 'Intervallo non disponibile per questa famiglia.');
    const clauses = ['site_id = ?'], values = [siteId];
    // A status argument must narrow the count: silently counting every row would report a
    // number for a filter the caller asked for and did not get.
    if (args.status && typeof args.status === 'string' && family.columns.includes('status')) {
      clauses.push('status = ?'); values.push(args.status);
    }
    if (range) { const bound = rangeFilter(family, range, timeZone); clauses.push(bound.sql); values.push(...bound.values); }
    if (args.group_by_status && family.columns.includes('status')) {
      const rows = await db.all(`SELECT status, COUNT(*) AS count FROM ${family.table} WHERE ${clauses.join(' AND ')}
        GROUP BY status ORDER BY count DESC`, ...values);
      return { args: resolved, result: { family: args.family, total: rows.reduce((sum, row) => sum + Number(row.count), 0),
        ...(range ? { period: range } : {}), by_status: rows.map(row => ({ status: row.status, count: Number(row.count) })) } };
    }
    const row = await db.get(`SELECT COUNT(*) AS count FROM ${family.table} WHERE ${clauses.join(' AND ')}`, ...values);
    return { args: resolved, result: { family: args.family, total: Number(row.count), ...(range ? { period: range } : {}) } };
  }
  // Booked hours are dated on the work day, not on the booking row.
  const hoursFrom = range ? `FROM time_bookings b JOIN work_days w ON w.id = b.work_day_id AND w.site_id = b.site_id`
    : 'FROM time_bookings b';
  const hoursWhere = range ? 'b.site_id = ? AND w.operational_date BETWEEN ? AND ?' : 'b.site_id = ?';
  const hoursValues = range ? [siteId, range.from, range.to] : [siteId];
  if (args?.by_item) {
    const rows = await db.all(`SELECT b.site_progress_item_id, SUM(b.hours) AS hours ${hoursFrom}
      WHERE ${hoursWhere} GROUP BY b.site_progress_item_id ORDER BY hours DESC LIMIT ${MAX_ROWS}`, ...hoursValues);
    return { args: resolved, result: { ...(range ? { period: range } : {}),
      by_item: rows.map(row => ({ item_id: row.site_progress_item_id, hours: Number(row.hours) })) } };
  }
  const row = await db.get(`SELECT COALESCE(SUM(b.hours), 0) AS hours ${hoursFrom} WHERE ${hoursWhere}`, ...hoursValues);
  return { args: resolved, result: { ...(range ? { period: range } : {}), total_hours: Number(row.hours) } };
}

function citationsFrom(calls, results) {
  const seen = new Set(), citations = [];
  const add = (family, row) => {
    const id = row.id; if (!id || seen.has(`${family}:${id}`)) return;
    seen.add(`${family}:${id}`);
    const label = family === 'wbs' ? `WBS ${row.wbs_code ?? ''}`.trim()
      : family === 'deviations' ? String(row.deviation_no ?? id).trim()
        : String(row[FAMILIES[family].label] ?? id).slice(0, 60);
    citations.push({ family, id, label });
  };
  results.forEach((result, index) => {
    if (calls[index].name === 'find_records' && Array.isArray(result.rows)) for (const row of result.rows) add(result.family, row);
  });
  return citations.slice(0, 12);
}

export async function chat(db, { siteId, user, messages, view, language = 'it' },
  { fetchImpl = fetch, apiKey, baseUrl, model = DEFAULT_MODEL, provider = DEFAULT_PROVIDER, now = new Date() } = {}) {
  if (!user?.id) fail('UNAUTHENTICATED', 'Authentication required.', 401);
  await requireRole(db, siteId, user);
  const site = await getSite(db, siteId);
  if (!site.assistant_enabled) fail('ASSISTANT_DISABLED', 'Assistente disattivato per questo cantiere.', 409);
  await assertAssistantBudget(db, siteId);
  const destination = assistantProviderConfig({ apiKey, baseUrl });
  if (!destination.key) fail('ASSISTANT_NOT_CONFIGURED', 'Assistente non configurato.', 503);
  // A generic key without its own endpoint is a configuration error, not a guess: the request
  // stops here, before any outbound call.
  if (!destination.baseUrl) {
    fail('ASSISTANT_NOT_CONFIGURED', 'ASSISTANT_BASE_URL è obbligatoria con ASSISTANT_API_KEY.', 503);
  }
  if (provider && (!validProvider(provider) || provider.invalid)) fail('ASSISTANT_NOT_CONFIGURED', 'Configurazione del provider non valida.', 503);
  if (!allowRequest(user.id)) fail('ASSISTANT_RATE_LIMITED', 'Troppe richieste: riprova tra qualche minuto.', 429);
  const history = (Array.isArray(messages) ? messages : []).slice(-8)
    .filter(message => ['user', 'assistant'].includes(message?.role) && typeof message.content === 'string')
    .map(message => ({ role: message.role, content: message.content.slice(0, 4000) }));
  if (!history.length) fail('INVALID_MESSAGES', 'Serve almeno un messaggio.');
  const prices = assistantPrices();

  const lang = language === 'en' ? 'en' : 'it';
  // Same time convention as the rest of the server: the site's IANA zone from the site row.
  const timeZone = site.time_zone || 'Europe/Rome';
  const today = calendarDateFormatter(timeZone)(now);
  const question = history.filter(message => message.role === 'user').at(-1)?.content;
  // The guard resolves a follow-up ("How many closed ones?") against the earlier questions,
  // the same history the provider receives.
  const priorQuestions = history.filter(message => message.role === 'user').slice(0, -1).map(message => message.content);
  const intent = conversationIntent(question, priorQuestions);
  const context = lang === 'en' ? `Current view: ${view || 'overview'}. Interface language: English.`
    : `Vista corrente: ${view || 'panoramica'}. Lingua dell'interfaccia: italiano.`;
  const conversation = [{ role: 'system', content: `${SYSTEM[lang]({ today, timeZone })}\n${context}` }, ...history];
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new RepositoryError(504, 'Tempo di risposta dell’assistente scaduto.', 'ASSISTANT_TIMEOUT');
      controller.abort(error);
      reject(error);
    }, site.assistant_timeout_ms);
  });
  try {
    return await Promise.race([deadline, completeChat(db, { siteId, user, lang, today, timeZone, question, priorQuestions, intent, conversation },
      { fetchImpl, apiKey: destination.key, baseUrl: destination.baseUrl, model, provider, prices,
        signal: controller.signal, deadline })]);
  } finally {
    clearTimeout(timer);
  }
}

async function providerCompletion(conversation, { fetchImpl, apiKey, baseUrl, model, provider, signal, toolChoice = 'auto' }) {
  signal.throwIfAborted();
  try {
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: conversation, tools: TOOLS, tool_choice: toolChoice, temperature: 0.2, max_tokens: 700,
        ...(provider ? { provider } : {}) }),
      signal,
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) fail('ASSISTANT_AUTH', 'Chiave del provider non valida.', 503);
      if (response.status === 429) fail('ASSISTANT_RATE_LIMITED', 'Provider occupato: riprova.', 429);
      fail('ASSISTANT_UNAVAILABLE', 'Assistente non disponibile.', 502);
    }
    const payload = await response.json();
    signal.throwIfAborted();
    return payload;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RepositoryError) throw error;
    fail('ASSISTANT_UNAVAILABLE', 'Assistente non disponibile.', 502);
  }
}

async function meteredCompletion(db, { siteId, user, conversation }, provider) {
  const { model, prices, signal, deadline } = provider;
  const id = await beginAssistantUsage(db, { siteId, userId: user.id, model, signal });
  let payload, failure;
  try {
    payload = await Promise.race([providerCompletion(conversation, provider), deadline]);
    return payload;
  } catch (error) {
    failure = signal.aborted ? 'provider_timeout' : 'provider_error';
    throw error;
  } finally {
    await finishAssistantUsage(db, id, { payload, requestedModel: model, prices, failure });
  }
}

async function completeChat(db, { siteId, user, lang, today, timeZone, question, priorQuestions, intent, conversation }, provider) {
  const toolCalls = [], toolResults = [];
  let lastRound = [];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    // A question about site data must start from a tool result. Navigation questions keep
    // "auto", so a how-to answer costs no tool round.
    const toolChoice = round === 0 && intent ? 'required' : 'auto';
    const payload = await meteredCompletion(db, { siteId, user, conversation }, { ...provider, toolChoice });
    const message = payload?.choices?.[0]?.message;
    if (!message) fail('ASSISTANT_UNAVAILABLE', 'Risposta non valida del provider.', 502);
    if (!message.tool_calls?.length) {
      const reply = claimGuard({ reply: String(message.content || '').trim(), lang, intent, question, prior: priorQuestions,
        calls: toolCalls, results: toolResults, lastRound });
      const replaced = reply !== String(message.content || '').trim();
      return { reply, citations: replaced ? [] : citationsFrom(toolCalls, toolResults), model: payload.model || provider.model };
    }
    conversation.push({ role: 'assistant', content: message.content || '', tool_calls: message.tool_calls });
    lastRound = [];
    for (const call of message.tool_calls) {
      provider.signal.throwIfAborted();
      let args = {};
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch { args = {}; }
      let outcome;
      try { outcome = await runTool(db, { siteId, user, today, timeZone }, call.function?.name, args); }
      catch (error) { outcome = { args, result: { error: error.code || 'TOOL_ERROR', message: error.message } }; }
      toolCalls.push({ name: call.function?.name, args: outcome.args });
      toolResults.push(outcome.result);
      lastRound.push({ name: call.function?.name, args: outcome.args, result: outcome.result });
      conversation.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(outcome.result).slice(0, 8000) });
    }
  }
  return { reply: lang === 'en' ? 'I could not answer with the available data. Try narrowing the question.'
    : 'Non riesco a chiudere la risposta con i dati disponibili. Prova a restringere la domanda.',
    citations: citationsFrom(toolCalls, toolResults), model: provider.model };
}
