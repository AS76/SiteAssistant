import { requireModule } from './module-access.mjs';
// In-app assistant: a server-side proxy to the model with a small, read-only tool set.
// The key never reaches the browser, every query is scoped to one site and the caller's
// role, and the model can only read: writes stay in the forms the user confirms.
import { getSite, RepositoryError, requireRole } from './repository.mjs';
import { assistantPrices, assertAssistantBudget, beginAssistantUsage, finishAssistantUsage } from './assistant-usage.mjs';
import { calendarDateFormatter, calendarDayStart, weekStart } from './operational-day.mjs';
import { governanceFromEnv } from './assistant-governance.mjs';
import { loadPrivacyConfig } from './privacy.mjs';

const fail = (code, message, status = 400) => { throw new RepositoryError(status, message, code); };
const LEGACY_BASE = 'https://api.deepseek.com';
export const DEFAULT_MODEL = process.env.ASSISTANT_MODEL || 'deepseek-flash';
const MAX_TOOL_ROUNDS = 4;
const MAX_ROWS = 20;

const trimmed = value => typeof value === 'string' ? value.trim() : '';

function isDeepSeekBaseUrl(baseUrl) {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'api.deepseek.com';
  } catch {
    return false;
  }
}

export function assistantProviderConfig({ apiKey, baseUrl, env = process.env } = {}) {
  const envKey = trimmed(env.ASSISTANT_API_KEY);
  const source = apiKey !== undefined ? 'option' : envKey ? 'env' : 'legacy';
  const key = source === 'option' ? trimmed(apiKey) : envKey || trimmed(env.DEEPSEEK_API_KEY);
  // Unchanged precedence: an explicit argument wins, otherwise the environment decides.
  const rawBaseUrl = baseUrl !== undefined ? baseUrl : env.ASSISTANT_BASE_URL;
  const configured = trimmed(rawBaseUrl);
  if (!key || source === 'env') return { key, baseUrl: configured || null, source, mismatch: false };
  if (source === 'legacy' && rawBaseUrl !== undefined && !isDeepSeekBaseUrl(configured)) {
    return { key: '', baseUrl: null, source, mismatch: true };
  }
  return { key, baseUrl: configured || LEGACY_BASE, source, mismatch: false };
}

export function assistantApiKey(env = process.env) {
  return assistantProviderConfig({ env }).key;
}

// Per-instance kill switch for the demo deployment: disables the assistant for every role
// and every site on this instance, regardless of the per-site assistant_enabled toggle.
// Keys and the per-site toggle are untouched: other instances keep the assistant available.
export function assistantInstanceDisabled(env = process.env) {
  const value = trimmed(env.ASSISTANT_INSTANCE_DISABLED).toLowerCase();
  return value === '1' || value === 'true';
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
export { DEFAULT_PROVIDER };

// Server-side privacy boundary (data matrix). These column lists decide what the model can
// ever see: aggregate and structured data (progress, WBS, KPI, cost, booked hours) is allowed,
// diary and deviations are filtered, and names or personal identifiers, free-text personal
// data, health/eligibility records and personal documents are not exposed by default.
// Credentials are never in scope. Filtering the SELECT here is the boundary itself, so the
// model cannot obtain a withheld field by asking for it. Personnel fitness records
// (employee_certifications) are deliberately absent from this list.
export const FAMILIES = {
  deviations: { table: 'deviations', label: 'deviation_no',
    columns: 'id, deviation_no, title, COALESCE(workflow_status, status) AS status, priority, creation_date, closed_date',
    statusExpression: 'COALESCE(workflow_status, status)',
    search: ['deviation_no', 'title'], order: 'creation_date DESC',
    dateColumn: 'creation_date', dateKind: 'timestamp' },
  site_progress_items: { table: 'site_progress_items', label: 'description',
    columns: 'id, description, section, plc_area, progress_pct, planned_progress_pct, progress_type_id',
    search: ['description', 'section', 'plc_area'], order: 'source_row' },
  cost_impacts: { table: 'cost_impacts', label: 'title',
    columns: 'id, title, status, claim_amount, settlement_amount, result, created_at', search: ['title'], order: 'created_at DESC' },
  time_bookings: { table: 'time_bookings', label: 'hours',
    columns: 'id, work_day_id, site_progress_item_id, hours, created_at', search: [], order: 'created_at DESC' },
  tasks: { table: 'tasks', label: 'title',
    columns: 'id, title, status, priority, due_date', search: ['title', 'area'], order: 'created_at DESC',
    dateColumn: 'due_date' },
  diary: { table: 'diary', label: 'operational_date',
    columns: 'id, operational_date, shift', search: [], order: 'operational_date DESC',
    dateColumn: 'operational_date' },
  wbs: { table: 'project_structure', label: 'wbs_code',
    columns: 'id, wbs_code, description, level, progress_pct, planned_start, planned_finish',
    search: ['wbs_code', 'description'], order: 'sort_order' },
};

// Relative periods are resolved on the server from the site's current calendar date, so the
// model never has to do date arithmetic and the tool arguments stay verifiable. Only the
// windows marked readable have a tool argument of their own; a question can still name the
// others ("yesterday", "last week"), and the clause model keeps them as windows all the same,
// so the guard knows that no narrowed result speaks for them.
const PERIOD_INTENT = {
  today: { pattern: /\b(oggi|today)\b/i, readable: true },
  this_week: { pattern: /\b(questa settimana|settimana corrente|this week)\b/i, readable: true },
  yesterday: { pattern: /\b(ieri|yesterday)\b/i, readable: false },
  last_week: { pattern: /\b(settimana scorsa|scorsa settimana|last week)\b/i, readable: false },
  last_month: { pattern: /\b(mese scorso|scorso mese|last month)\b/i, readable: false },
  this_month: { pattern: /\b(questo mese|this month)\b/i, readable: false },
};
const PERIODS = Object.entries(PERIOD_INTENT).filter(([, intent]) => intent.readable)
  .map(([period]) => period);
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
- Non valutare, giudicare né confrontare le prestazioni o la produttività dei singoli lavoratori: è fuori dai tuoi scopi. Se ti viene chiesto, rifiuta.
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
- Never evaluate, rate or compare individual worker performance or productivity: it is outside your purpose. Refuse if asked.
- At most 120 words unless the user explicitly asks for detail.
- If the question is in Italian, answer in Italian with the same codes.`,
};

// Questions that ask for site facts need a tool result; "how do I use this screen" does not.
// Two kinds of wording mark a data question and they do not rank the same way. A measurement
// or an existence word ("how many", "are there", "today") always wins: "help me count the open
// deviations" is a data question even when it opens with a navigation phrase. A retrieval
// imperative ("show", "list", "tell me") is a marker only when the same question is not asking
// how to do something: "show me the open deviations" reports data, while "show me how to use
// the diary screen" asks for instructions and is answered from the interface. Navigation only
// suppresses a bare mention of a record family, as in "how do I open the deviations screen".
const NAVIGATION = /\b(how (do|can|does|should|to)\b|where (do|can|is|are)\b|come (si|posso|faccio|devo)\b|dove (si|posso|trovo)\b|aiuto|help me|explain how|spiega come)\b/i;
const DATA_INTENT = [
  /\b(quant[oa]|quanti|quante|numero|conteggio|totale|somma)\b/i,
  /\b(ci sono|esist[eo]|esistono|risulta|risultano|sono presenti)\b/i,
  /\briassumi\b/i,
  /\b(in ritardo|in scadenza|scade|scadenza|ritardo)\b/i,
  /\b(oggi|ieri|questa settimana|settimana scorsa|mese scorso)\b/i,
  /\b(how many|count|number of|total|sum|summar\w*)\b/i,
  /\b(are there|is there|does .* exist|do .* exist|exist)\b/i,
  /\b(due|overdue|late)\b/i,
  /\b(today|yesterday|this week|last week|this month)\b/i,
];
// Retrieval verbs the user aims at the data ("list", "tell me") or at the procedure ("tell me
// how"). Italian imperatives carry a pronoun suffix ("mostrami", "trovami"), so they match on
// their stem.
const RETRIEVAL_INTENT = /\b(list|show|find|search|tell me|elenco|elenca\w*|lista|mostra\w*|trova\w*|cerca\w*|dimmi)\b/i;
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

// Words a message can be made of when it closes the exchange instead of continuing it. The set
// is deliberately small and every word of the message must belong to it: an unknown word keeps
// the continuation path, which is the strict side, because a polite message that is not
// recognised costs a needless tool round while a wrongly recognised one would let an unchecked
// claim through.
const SOCIAL_WORDS = new Set([
  'thanks', 'thank', 'you', 'thx', 'ty', 'cheers', 'ok', 'okay', 'great', 'perfect', 'cool',
  'nice', 'awesome', 'amazing', 'excellent', 'sure', 'fine', 'alright', 'got', 'it', 'so', 'very',
  'much', 'a', 'lot', 'good', 'morning', 'afternoon', 'evening', 'night', 'bye', 'goodbye',
  'hello', 'hi', 'hey', 'please',
  'grazie', 'mille', 'infinite', 'molto', 'molte', 'gentile', 'gentilissimo', 'gentilissima',
  'perfetto', 'ottimo', 'bene', 'va', 'accordo', 'certo', 'esatto', 'ricevuto', 'capito', 'ciao',
  'saluti', 'arrivederci', 'buongiorno', 'buonasera', 'buonanotte', 'presto', 'ancora',
  'risentiamo', 'colgo', 'occasione', 'cordiali',
]);

// Automated individual performance evaluation is excluded from the assistant's purpose
// (owner decision D2): a question that asks to evaluate, rate, compare or rank workers,
// crews or individuals is refused before any provider call. A performance word together
// with a person word triggers the refusal, in either order. The stems are deliberately
// narrow (`operai\w*`, not `opera\w*`, so "operazioni" never matches).
const PERFORMANCE_WORDS = [
  'valut', 'giudic', 'confront', 'classific', 'miglior', 'peggior', 'produttiv', 'rendiment', 'efficien',
  'performance', 'productivity', 'efficiency', 'evaluat', 'rate', 'rated', 'rating', 'rank', 'score',
  'assess', 'compare', 'compared', 'comparing',
];
const PERSON_WORDS = [
  'lavorator', 'operai', 'dipendente', 'impiegat', 'person', 'squadr',
  'worker', 'employee', 'crew', 'team',
];
// "individual" alone is not a person reference: "individual WBS items" or
// "individual task completion rates" are ordinary progress questions. It counts
// only when it directly qualifies a person noun.
const INDIVIDUAL_PERSON = '\\bindividual\\s+(?:worker|employee|person|crew|team|member|people)\\w*\\b';
const performanceWords = new RegExp(`\\b(?:${PERFORMANCE_WORDS.join('|')})\\w*\\b`, 'i');
const personWords = new RegExp(`\\b(?:${PERSON_WORDS.join('|')})\\w*\\b|${INDIVIDUAL_PERSON}`, 'i');
export function performanceEvaluationIntent(text) {
  return typeof text === 'string' && performanceWords.test(text) && personWords.test(text);
}
const PERFORMANCE_EVAL_INTENT = { test: text => performanceEvaluationIntent(text) };

export function requestedFamilies(text) {
  if (typeof text !== 'string') return [];
  const subject = text.replace(STATUS_PHRASE, ' ');
  return Object.entries(FAMILY_INTENT).filter(([, pattern]) => pattern.test(subject)).map(([family]) => family);
}

export function dataIntent(text) {
  if (typeof text !== 'string') return false;
  if (DATA_INTENT.some(pattern => pattern.test(text))) return true;
  // A how-to request is answered from the interface, whatever verb opens it: "show me how to
  // use the diary screen" and "tell me how to create a task" name no site fact to verify.
  if (NAVIGATION.test(text)) return false;
  if (RETRIEVAL_INTENT.test(text)) return true;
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

// Every status the question names and that is meaningful for at least one of its families.
// A multi-part question ("closed tasks and closed deviations", "open and closed deviations")
// asks for each of these combinations, so a call is checked against the question, not against
// a single global filter.
function mentionedStatuses(text) {
  if (typeof text !== 'string') return [];
  return Object.entries(STATUS_INTENT).filter(([, pattern]) => pattern.test(text)).map(([status]) => status);
}

// Every period the question names, readable by a tool or not. A question can ask for more
// than one ("today and last week"); each window stays its own requirement, so the answer is
// validated against the window it actually covers.
export function requestedPeriods(text) {
  if (typeof text !== 'string') return [];
  return Object.entries(PERIOD_INTENT).filter(([, intent]) => intent.pattern.test(text))
    .map(([period]) => period);
}

// A clause that names a window no tool can read is not a window-less clause: the tool cannot
// narrow the query to it, so the only evidence that speaks for it is a query with no window of
// its own. A site-wide result covers every window inside it, while a result narrowed to
// another window ("today") covers nothing of it. That is what keeps "deviations today or last
// week" from reading a zero for today as an absence for the week before.
const readablePeriod = period => PERIODS.includes(period);

// A question is a list of clauses. Each clause names the family it asks about, the status it
// names (if any) and the window it names (if any), and the three are resolved together, so
// "open deviations today and closed deviations this week" stays two clauses instead of the
// four combinations of a Cartesian product. A clause may leave out the status, the family or
// the window; what counts is the query the clause requires, never the wording that produced
// it. A missing window has two meanings that stay distinct:
//   named     -> the clause names that window ("today", "this week");
//   inherit   -> the question names no window, so the clause inherits the resolved window;
//   unbounded -> the clause asks without any window ("at all", "in general", "any").
const CLAUSE_SEPARATOR = /\b(?:and|or|e|o)\b|,/i;
const UNBOUNDED_CLAUSE = /\b(at all|in general|overall|in assoluto|in generale|qualsiasi|qualunque|comunque|senza limiti)\b/i;

const unique = values => [...new Set(values)];
const requirementKey = ({ family, status, period }) => `${family}|${status ?? ''}|${period ?? ''}`;
function uniqueRequirements(requirements) {
  const seen = new Set();
  return requirements.filter(requirement => {
    const key = requirementKey(requirement);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Read the question once and keep the clauses it is made of. Each clause carries the family
// it names (or null, meaning every family the question names), the status it names (or null)
// and the windows it names, plus whether it is explicitly unlimited. Segmentation keeps a
// status, a family and a window that sit next to each other together; a status or a window
// without its own family applies to every family the question names, while a clause that
// leaves out the family it continues is resolved on the family of the segment before it. No
// clause is dropped because it has no status: a bare family is a clause asking the
// unrestricted question, and a status without a family is still a clause of the named subject.
function questionClauses(text) {
  if (typeof text !== 'string') {
    return { families: [], clauses: [], windows: new Map(), bareWindows: new Map(),
      windowless: new Set(), unlimited: new Set(), periods: [] };
  }
  const families = requestedFamilies(text);
  const periods = requestedPeriods(text);
  const clauses = [];
  const windows = new Map(families.map(family => [family, []]));
  // A window named together with its own family belongs to that family's clause; a window
  // named without a family belongs to the clauses already read. The two are kept apart so a
  // clause of an unrestricted family is not confused with a window the clauses inherit.
  const bareWindows = new Map(families.map(family => [family, []]));
  const windowless = new Set(), unlimited = new Set();
  let previousFamilies = [];
  for (const segment of text.split(CLAUSE_SEPARATOR)) {
    const segmentFamilies = requestedFamilies(segment);
    const segmentStatuses = mentionedStatuses(segment);
    const segmentPeriods = requestedPeriods(segment);
    const unlimitedClause = UNBOUNDED_CLAUSE.test(segment);
    const targets = segmentFamilies.length ? segmentFamilies : families;
    // A clause may also leave out the family it continues: in "Are there deviations today or
    // any at all?" the second clause names neither a family, a status nor a window, and it
    // asks about the family of the segment before it. A question whose first segment names no
    // family falls back to every family the question names.
    const continued = segmentFamilies.length ? segmentFamilies
      : previousFamilies.length ? previousFamilies : families;
    if (segmentFamilies.length) previousFamilies = segmentFamilies;
    if (segmentStatuses.length) {
      for (const status of segmentStatuses) {
        for (const family of targets) {
          if (!STATUS_VALUES[family]?.includes(status)) continue;
          clauses.push({ family, status, periods: segmentPeriods,
            ownFamily: segmentFamilies.length > 0, unlimited: unlimitedClause });
        }
      }
      continue;
    }
    if (segmentPeriods.length) {
      for (const family of targets) if (windows.has(family)) windows.get(family).push(...segmentPeriods);
      if (segmentFamilies.length) {
        for (const family of targets) if (bareWindows.has(family)) bareWindows.get(family).push(...segmentPeriods);
      }
      continue;
    }
    for (const family of continued) {
      // Only a segment that names its family is a bare clause of it: a continuation keeps the
      // markers it carries ("at all") without inventing a window-less clause of its own.
      if (segmentFamilies.length) windowless.add(family);
      if (unlimitedClause) unlimited.add(family);
    }
  }
  return { families, clauses, windows, bareWindows, windowless, unlimited, periods };
}

// The queries a question requires: one for every (family, status, window) a clause asks for.
// A status clause keeps the window named next to it plus the windows the question names for
// its family. A clause that names its own family and no window, while the question names a
// window elsewhere, is a window-less question of its own. A clause that names no window and
// the question names none either inherits the window already resolved for its family; only
// an explicitly unlimited clause forbids that inheritance.
function requiredQueries(model, inherited = new Map()) {
  const { families, clauses, windows, bareWindows, windowless, unlimited, periods: questionPeriods } = model;
  const requirements = [];
  const push = (family, status, period, source) => requirements.push({ family, status, period, source });
  const statusFamilies = new Set();
  for (const clause of clauses) {
    statusFamilies.add(clause.family);
    const shared = windows.get(clause.family) || [];
    const named = clause.periods.length ? unique([...clause.periods, ...shared])
      : unique([...shared, ...(clause.ownFamily ? [] : questionPeriods)]);
    if (clause.unlimited) push(clause.family, clause.status, null, 'unbounded');
    if (named.length) {
      for (const period of named) push(clause.family, clause.status, period, 'named');
    }
    if (clause.unlimited || named.length) continue;
    if (clause.ownFamily && questionPeriods.length) {
      push(clause.family, clause.status, null, 'unbounded');
      continue;
    }
    const inheritedPeriods = inherited.get(clause.family) || [];
    if (inheritedPeriods.length) {
      for (const period of inheritedPeriods) push(clause.family, clause.status, period, 'inherited');
      continue;
    }
    push(clause.family, clause.status, null, 'inherit');
  }
  for (const family of families) {
    const named = unique(windows.get(family) || []);
    // An unrestricted clause is a clause of its own: a status filter elsewhere in the same
    // family does not absorb it. "Open deviations or any deviations at all" asks two
    // questions, and the absence is declared only once both scopes have been queried.
    if (unlimited.has(family)) push(family, null, null, 'unbounded');
    if (statusFamilies.has(family)) {
      // The unrestricted clause of a family that also has a status clause: a bare family
      // ("deviations") or a family with its own window ("deviations today"). A window named
      // without a family is not a clause of its own: the status clauses already carry it.
      if (windowless.has(family)) push(family, null, null, 'unbounded');
      for (const period of unique(bareWindows.get(family) || [])) push(family, null, period, 'named');
      continue;
    }
    if (named.length) {
      for (const period of named) push(family, null, period, 'named');
    }
    if (unlimited.has(family) || named.length) continue;
    if (windowless.has(family) && questionPeriods.length) {
      push(family, null, null, 'unbounded');
      continue;
    }
    const inheritedPeriods = inherited.get(family) || [];
    if (inheritedPeriods.length) {
      for (const period of inheritedPeriods) push(family, null, period, 'inherited');
      continue;
    }
    push(family, null, null, 'inherit');
  }
  return uniqueRequirements(requirements);
}

// The window each family keeps for the rest of the conversation. A named window travels with
// its family; a question that names no window keeps the window already resolved, so a
// follow-up that names no period still asks the earlier question. An explicitly unlimited
// clause drops it instead.
function windowsByFamily(model, requirements, inherited) {
  const windows = new Map();
  for (const family of model.families) {
    const familyRequirements = requirements.filter(requirement => requirement.family === family);
    const named = unique(familyRequirements.filter(requirement => requirement.period).map(requirement => requirement.period));
    if (named.length) windows.set(family, named);
    else if (familyRequirements.some(requirement => requirement.source === 'unbounded')) windows.set(family, []);
    else windows.set(family, inherited.get(family) || []);
  }
  return windows;
}

// Walk the conversation in order so an intermediate follow-up ("How many closed ones?")
// updates the scope the next follow-up ("How many today?") inherits. A question that names a
// family starts a new subject with its own clauses; one that names only a status replaces the
// statuses of the resolved clauses; one that names only a period moves every resolved clause
// to that window. A message that names neither keeps the clauses as they are.
// A follow-up borrows the families of the conversation, but it carries the same clause markers
// a named clause carries: a window it names itself and the explicitly unlimited wording ("at
// all", "in general"). A named window wins over the marker and the marker wins over
// inheritance, so an unlimited follow-up stops asking about the earlier window instead of
// reading its zero as an absence.
function resolveClauses(question, prior) {
  let scope = { families: [], requirements: [], windows: new Map() };
  for (const message of [...prior, question]) {
    if (typeof message !== 'string') continue;
    const families = requestedFamilies(message);
    const statusWords = mentionedStatuses(message);
    const periods = requestedPeriods(message);
    const unlimited = UNBOUNDED_CLAUSE.test(message);
    // The marker drops the inherited window, unless the follow-up names a window itself.
    const clearsWindow = unlimited && !periods.length;
    if (families.length) {
      const model = questionClauses(message);
      const requirements = requiredQueries(model, scope.windows);
      scope = { families: model.families, requirements,
        windows: windowsByFamily(model, requirements, scope.windows) };
    } else if (statusWords.length) {
      const windows = periods.length ? new Map(scope.families.map(family => [family, periods]))
        : clearsWindow ? new Map(scope.families.map(family => [family, []])) : scope.windows;
      const requirements = [];
      for (const status of statusWords) {
        for (const family of scope.families) {
          if (!STATUS_VALUES[family]?.includes(status)) continue;
          const named = windows.get(family) || [];
          for (const period of (named.length ? named : [null])) {
            requirements.push({ family, status, period,
              source: period ? 'named' : clearsWindow ? 'unbounded' : 'inherit' });
          }
        }
      }
      scope = { ...scope, windows, requirements: uniqueRequirements(requirements) };
    } else if (periods.length) {
      const windows = new Map(scope.families.map(family => [family, periods]));
      const requirements = scope.requirements.flatMap(requirement =>
        periods.map(period => ({ ...requirement, period, source: 'named' })));
      scope = { ...scope, windows, requirements: uniqueRequirements(requirements) };
    } else if (clearsWindow) {
      // A follow-up with neither a family nor a status keeps the resolved clauses, but its
      // explicit wording still moves them out of the inherited window.
      const windows = new Map(scope.families.map(family => [family, []]));
      const requirements = scope.requirements.map(requirement =>
        ({ ...requirement, period: null, source: 'unbounded' }));
      scope = { ...scope, windows, requirements: uniqueRequirements(requirements) };
    }
  }
  return scope;
}

const familyOf = entry => entry.name === 'sum_hours' ? 'time_bookings' : entry.args?.family;

// A window no tool can read is covered only by a query filtered on that window. Every other
// result reads a wider or unspecified scope, and what it can say about the narrower window
// depends on the evidence it carries.
//
// A zero over the wider scope does hold inside every window within it: a count that came back
// zero, and a sum of booked hours that came back zero (or with no item in it), do support the
// absence inside the requested window. A positive aggregate has no date breakdown: a site-wide
// total of 100 deviations says nothing about how many were recorded yesterday, and a sum of
// booked hours over the whole site is just as silent about that day.
//
// A row-level search is a page, not a window. find_records caps its answer at ten rows by
// default, the model may ask for limit: 1, and for the periods the tools cannot filter on it
// offers no window argument, no offset and no cursor: the only way to prove such a page
// complete for a window would be a paging contract the tool does not have. The dates on the
// returned rows therefore establish what those rows say, never that they are all the rows of
// the requested window: a page whose newest rows are all from today looks the same whether
// yesterday is empty or merely later in the table. An empty page is refused for the same
// reason: the result carries the length of the page, not a total over the family, so the guard
// cannot tell an exhausted search from a truncated one and treats neither as an absence. Only
// a query that asked for that very window speaks for it.
const speaksForWindow = ({ name, result }) => name === 'count_records' ? result?.total === 0
  : name === 'sum_hours' && (Number(result?.total_hours) === 0
    || (Array.isArray(result?.by_item) && result.by_item.length === 0));

// A result answers a required query when it queried that family, that status and that window.
// A status-filtered query does not stand for the unrestricted clause, a grouped count stands
// for any single status of its family, and a window-less query does not stand for a named
// window (nor the other way round). A window no tool can read is covered by a query that asked
// for that very window, and by a window-less query only as far as that query speaks for it
// (the rule above); a query narrowed to another window spans only that other one. A result
// that answers no required query supports nothing, whether it is positive or negative.
function matchesRequirement(entry, { family, status, period }) {
  if (familyOf(entry) !== family) return false;
  if (entry.name !== 'sum_hours') {
    if (status) {
      const grouped = entry.args?.group_by_status === true && entry.args?.status === undefined
        && Array.isArray(entry.result?.by_status);
      if (entry.args?.status !== status && !grouped) return false;
    } else if (entry.args?.status !== undefined) return false;
  }
  if (period && !readablePeriod(period)) {
    return entry.args?.period === period
      || (entry.args?.period === undefined && speaksForWindow(entry));
  }
  return period ? entry.args?.period === period : entry.args?.period === undefined;
}

// A message made only of social words closes the exchange ("Thanks!", "Grazie mille!").
function socialOnly(text) {
  if (typeof text !== 'string') return false;
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length > 0 && words.every(word => SOCIAL_WORDS.has(word));
}

// A follow-up that names only a status or a period ("And the closed ones?") carries no data
// marker of its own. The conversation already named the family, so the answer is as factual as
// the question it follows: without this the guard would treat it as ordinary conversation and
// let an ungrounded reply through. A how-to follow-up stays a direct answer, and so does a
// social message: "Thanks!" after a count inherits no subject, so it forces no tool round and
// its direct answer is kept as written.
function conversationIntent(question, prior) {
  if (dataIntent(question)) return true;
  if (typeof question !== 'string' || NAVIGATION.test(question) || socialOnly(question)) return false;
  return requestedFamilies(question).length === 0 && resolveClauses(question, prior).families.length > 0;
}

// A claim about site data must rest on a successful result for every clause of the question.
// The coverage model above decides what "every clause" means: each required (family, status,
// window) query must have its own successful result. A result over another family, another
// status or another window supports neither the positive answer nor the absence. When the
// coverage is incomplete the reply is the cautious one: an unjustified absence is never
// allowed, and neither is a positive count that leaves another clause unqueried. "No such
// data" is returned only when every required query succeeded and returned no rows, and the
// question asked nothing else.
export function claimGuard({ reply, lang, intent, question, prior = [], calls, results, lastRound }) {
  if (!intent) return reply;
  const { families, requirements } = resolveClauses(question, prior);
  // A data question must name a record family the tools can read, and must not name a subject
  // they cannot read: a successful query on another family establishes neither the absence nor
  // the existence of the requested fact.
  if (!families.length || UNSUPPORTED_SUBJECT.test(question || '')) return UNVERIFIED[lang];
  if (!requirements.length) return UNVERIFIED[lang];
  const successful = results.map((result, index) => ({ result, name: calls[index].name, args: calls[index].args }))
    .filter(({ result }) => !isFailure(result));
  if (!successful.length) return UNVERIFIED[lang];
  // A failing tool alongside a usable, pertinent result is not a failed verification: the
  // recovery round after the error keeps the answer, and the user keeps its citations.
  const usable = lastRound.some(entry => !isFailure(entry.result) && !isEmptyResult(entry.name, entry.result)
    && requirements.some(requirement => matchesRequirement(entry, requirement)));
  if (lastRound.some(({ result }) => isFailure(result)) && !usable) return UNVERIFIED[lang];
  const pertinent = successful.filter(entry => requirements.some(requirement => matchesRequirement(entry, requirement)));
  if (!pertinent.length) return UNVERIFIED[lang];
  // Coverage is demanded whichever way the answer goes. One positive count cannot carry the
  // other clauses of the question: "7 open deviations and 0 closed tasks" asserts a task count
  // that nothing queried. Every required (family, status, window) needs its own successful
  // result, and a sum over a window is the coverage of the bookings of that window.
  const uncovered = requirements.filter(requirement =>
    !successful.some(entry => matchesRequirement(entry, requirement)));
  if (uncovered.length) return UNVERIFIED[lang];
  const records = pertinent.filter(entry => entry.name !== 'sum_hours');
  // A text filter the question did not ask for narrows the search instead of covering it.
  const requestedText = entry => typeof entry.args?.text === 'string' ? entry.args.text.toLowerCase() : null;
  const coversFamily = entry => requestedText(entry) === null
    || String(question || '').toLowerCase().includes(requestedText(entry));
  const absenceRecords = records.filter(coversFamily);
  // Absence is a statement about the whole question: each required (family, status, window)
  // must have its own successful empty result. One empty clause says nothing about the others.
  const missing = requirements.filter(requirement =>
    !absenceRecords.some(entry => matchesRequirement(entry, requirement)));
  // The absence rule speaks for the whole question, so it only applies when no pertinent
  // result is positive. A successful total on one family ("7 booked hours") is not an empty
  // result: it supports the answer even though another family counted zero.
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
    if (args.status && typeof args.status === 'string' && family.columns.includes('status')) {
      clauses.push(`${family.statusExpression ?? 'status'} = ?`); values.push(args.status);
    }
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
      clauses.push(`${family.statusExpression ?? 'status'} = ?`); values.push(args.status);
    }
    if (range) { const bound = rangeFilter(family, range, timeZone); clauses.push(bound.sql); values.push(...bound.values); }
    if (args.group_by_status && family.columns.includes('status')) {
      const statusColumn = family.statusExpression ?? 'status';
      const rows = await db.all(`SELECT ${statusColumn} AS status, COUNT(*) AS count FROM ${family.table} WHERE ${clauses.join(' AND ')}
        GROUP BY ${statusColumn} ORDER BY count DESC`, ...values);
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
  { fetchImpl = fetch, apiKey, baseUrl, model = DEFAULT_MODEL, provider = DEFAULT_PROVIDER, now = new Date(), env = process.env,
    privacyConfig, governance } = {}) {
  if (!user?.id) fail('UNAUTHENTICATED', 'Authentication required.', 401);
  await requireRole(db, siteId, user);
  const site = await getSite(db, siteId);
  // Instance kill switch: checked before any budget read, provider configuration or fetch,
  // so it holds for every role (including owner) and every assistant_enabled=true site.
  if (assistantInstanceDisabled(env)) fail('ASSISTANT_DISABLED', 'Assistente disattivato su questa istanza demo.', 409);
  if (!site.assistant_enabled) fail('ASSISTANT_DISABLED', 'Assistente disattivato per questo cantiere.', 409);
  const destination = assistantProviderConfig({ apiKey, baseUrl, env });
  // Authorization gate, before the budget read and before any provider call. The current
  // disclosure, the approved notice and the resolved runtime (endpoint origin, model,
  // provider routing) must still match what the owner acknowledged when the site was
  // enabled. Sites enabled before this gate existed have no row and fail closed too.
  const gate = governance ?? governanceFromEnv({
    env, privacyConfig, runtime: { baseUrl: destination.baseUrl, model, provider },
  });
  if (!gate.eligible || !gate.fingerprint) {
    fail('ASSISTANT_AUTHORIZATION_REQUIRED', 'Assistente non autorizzato: manca una dichiarazione di trattamento valida coperta dall’informativa.',
      409);
  }
  const authorization = await db.get('SELECT fingerprint FROM site_assistant_authorizations WHERE site_id = ?', siteId);
  if (!authorization) {
    fail('ASSISTANT_AUTHORIZATION_REQUIRED', 'Assistente non autorizzato per questo cantiere: serve la presa visione del titolare.', 409);
  }
  if (authorization.fingerprint !== gate.fingerprint) {
    fail('ASSISTANT_AUTHORIZATION_STALE', 'L’autorizzazione dell’assistente non è più valida: il titolare deve autorizzare di nuovo.',
      409);
  }
  await assertAssistantBudget(db, siteId);
  if (destination.mismatch) {
    fail('ASSISTANT_CREDENTIAL_MISMATCH', 'La chiave DeepSeek legacy si può usare solo con api.deepseek.com. Per un altro provider configura ASSISTANT_API_KEY.', 503);
  }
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
  // Automated individual performance evaluation is excluded from the assistant's purpose
  // (owner decision D2). The system prompt states it; this guard refuses the question
  // outright, before any provider call, so no reply can answer it anyway.
  if (PERFORMANCE_EVAL_INTENT.test(question ?? '')) {
    return { reply: lang === 'en' ? 'I do not evaluate or compare individual worker performance.'
      : 'Non valuto né confronto le prestazioni dei singoli lavoratori.', citations: [], model };
  }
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
