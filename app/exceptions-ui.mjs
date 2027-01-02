// Pure rules and markup for the cross-module exceptions dashboard (phase 1).
// The shell supplies translation, escaping and the loaded aggregate. This module
// never touches the DOM, network or storage and never invents a zero: an
// unavailable rule stays explicit and blocks the calm state.

export const RULE_IDS = Object.freeze([
  'ncr_open_overdue',
  'wir_pending_inspection',
  'itp_hold_blocking',
  'punch_blocking_open',
  'commitments_missed_no_reason',
  'attendance_missing_operational_day',
  'correspondence_unanswered_overdue',
  'hse_certification_expired',
  'task_overdue',
  'verification_stalled',
]);
export const URGENCY_IDS = Object.freeze(['critical', 'high', 'attention']);
export const REASON_KEYS = Object.freeze([
  'hr_source_not_configured', 'no_commitments_in_window', 'query_timeout', 'query_error',
]);
export const AGE_KINDS = Object.freeze([
  'since_created', 'since_requested', 'since_rejected', 'since_verified',
  'past_planned_start', 'since_updated', 'since_due', 'since_transmitted',
  'since_closed', 'since_promised', 'since_operational_day_start', 'since_to_verify',
]);
export const MODULE_IDS = Object.freeze([
  'quality', 'wirs', 'itp', 'punch', 'tasks', 'workforce_presence', 'correspondence',
  'documents', 'hse',
]);
// Views an exception item can open, and the vocabulary of the declared
// coverage (server/exceptions.mjs: RULE_CATALOG, NOT_COVERED). The lists are
// mirrored here only to map ids to message keys; the server stays the source of
// what is covered, and the tests check the two sides against each other.
export const TARGET_VIEWS = Object.freeze([
  'quality', 'wirs', 'itp', 'punch', 'tasks', 'workforce_presence', 'correspondence',
  'certifications',
]);
export const NOT_COVERED_AREAS = Object.freeze([
  'deviations_overdue', 'materials_purchase_orders', 'hse_actions_deadlines',
]);
export const NOT_COVERED_REASONS = Object.freeze([
  'not_implemented', 'needs_model', 'needs_owner_decision',
]);
export const NOT_COVERED_PRIORITIES = Object.freeze(['high', 'medium', 'low']);
export const OWNER_KEYS = Object.freeze([
  'ncr_author', 'ncr_verifier', 'owner_or_verifier', 'independent_verifier',
  'editor_or_company', 'owner_or_release', 'itp_verifier', 'punch_verifier',
  'owner_or_editor', 'owner_presence_import', 'internal_team',
  'responsible_company', 'responsible_team', 'counterparty_chase',
]);

export const exceptionsMessageKeys = Object.freeze([
  'exceptions', 'exceptionsSub', 'exceptionsRefresh', 'exceptionsScope',
  'exceptionsActiveSite', 'exceptionsAllSites', 'exceptionsFilterRule', 'exceptionsFilterUrgency',
  'exceptionsAllRules', 'exceptionsAllUrgencies', 'exceptionsUrgencyCritical',
  'exceptionsUrgencyHigh', 'exceptionsUrgencyAttention', 'exceptionsRibbonCritical',
  'exceptionsRibbonHigh', 'exceptionsRibbonAttention', 'exceptionsRibbonUnavailable',
  'exceptionsThresholds', 'exceptionsMeta', 'exceptionsCalmTitle', 'exceptionsCalmText',
  'exceptionsPartialTitle', 'exceptionsPartialText', 'exceptionsPartialEmpty',
  'exceptionsUnavailable', 'exceptionsUnavailablePrefix', 'exceptionsReason_unknown',
  'exceptionsRuleUnknown', 'exceptionsThresholdDays', 'exceptionsThresholdGrace',
  'exceptionsThresholdActive', 'exceptionsFreshness', 'exceptionsPanelUnavailable',
  'exceptionsZeroRules', 'exceptionsEmpty', 'exceptionsEmptyHint', 'exceptionsEmptyFiltered',
  'exceptionsEmptyFilteredHint', 'exceptionsClearFilters', 'exceptionsOpen',
  'exceptionsBack', 'exceptionsOriginTitle', 'exceptionsOriginNote',
  'exceptionsOwnerPrefix', 'exceptionsOwnerUnknown', 'exceptionsAge_unknown',
  'exceptionsAge_operational_day', 'exceptionsModuleUnknown',
  'exceptionsCoverageTitle', 'exceptionsCoverageRules', 'exceptionsCoverageNotCovered',
  'exceptionsCoverageComplete', 'exceptionsCoveragePartialText', 'exceptionsCoverageUnknownText',
  'exceptionsTargetUnknown', 'exceptionsNotCoveredUnknown',
  'exceptionsNotCoveredReason_unknown', 'exceptionsNotCoveredPriority_unknown',
  ...RULE_IDS.map(id => `exceptionsRule_${id}`),
  ...URGENCY_IDS.map(id => `exceptionsUrgency${id[0].toUpperCase()}${id.slice(1)}`),
  ...REASON_KEYS.map(key => `exceptionsReason_${key}`),
  ...MODULE_IDS.map(id => `exceptionsModule_${id}`),
  ...TARGET_VIEWS.map(id => `exceptionsTarget_${id}`),
  ...NOT_COVERED_AREAS.map(id => `exceptionsNotCovered_${id}`),
  ...NOT_COVERED_REASONS.map(id => `exceptionsNotCoveredReason_${id}`),
  ...NOT_COVERED_PRIORITIES.map(id => `exceptionsNotCoveredPriority_${id}`),
  ...AGE_KINDS.filter(id => id !== 'since_operational_day_start').map(id => `exceptionsAge_${id}`),
  ...OWNER_KEYS.map(id => `exceptionsOwner_${id}`),
]);

const ruleKeys = Object.freeze(Object.fromEntries(RULE_IDS.map(id => [id, `exceptionsRule_${id}`])));
const urgencyKeys = Object.freeze({
  critical: 'exceptionsUrgencyCritical', high: 'exceptionsUrgencyHigh', attention: 'exceptionsUrgencyAttention',
});
const urgencyGlyphs = Object.freeze({ critical: '▲', high: '◆', attention: '○' });
const urgencyRank = Object.freeze({ critical: 0, high: 1, attention: 2 });
const moduleKeys = Object.freeze({
  quality: 'exceptionsModule_quality', wirs: 'exceptionsModule_wirs', itp: 'exceptionsModule_itp',
  punch: 'exceptionsModule_punch', tasks: 'exceptionsModule_tasks',
  workforce_presence: 'exceptionsModule_workforce_presence',
  correspondence: 'exceptionsModule_correspondence',
  documents: 'exceptionsModule_documents', hse: 'exceptionsModule_hse',
});
const reasonKeys = Object.freeze(Object.fromEntries(REASON_KEYS.map(key => [key, `exceptionsReason_${key}`])));
const ageKinds = new Set(AGE_KINDS);
const ownerKeys = new Set(OWNER_KEYS);
const targetViews = new Set(TARGET_VIEWS);
const notCoveredAreas = new Set(NOT_COVERED_AREAS);
const notCoveredReasons = new Set(NOT_COVERED_REASONS);
const notCoveredPriorities = new Set(NOT_COVERED_PRIORITIES);

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const fill = (template, values) => String(template).replace(/\{(\w+)\}/g,
  (match, key) => values[key] ?? match);

function context(ctx = {}) {
  return {
    t: ctx.t || (key => key),
    esc: ctx.esc || escapeHtml,
    language: ctx.language || 'it',
    timeZone: ctx.timeZone,
    siteLabel: ctx.siteLabel || '',
  };
}

export const exceptionRuleKey = id => ruleKeys[id] || 'exceptionsRuleUnknown';
export const exceptionUrgencyKey = urgency => urgencyKeys[urgency] || 'exceptionsUrgencyAttention';
export const exceptionUrgencyGlyph = urgency => urgencyGlyphs[urgency] || '○';
export const exceptionModuleKey = module => moduleKeys[module] || 'exceptionsModuleUnknown';
export const exceptionAgeKindKey = ageKind => ageKinds.has(ageKind)
  ? `exceptionsAge_${ageKind}` : 'exceptionsAge_unknown';
export const exceptionReasonKey = reason => reasonKeys[reason] || 'exceptionsReason_unknown';
export const exceptionTargetKey = view => targetViews.has(view)
  ? `exceptionsTarget_${view}` : 'exceptionsTargetUnknown';
export const exceptionNotCoveredKey = areaKey => notCoveredAreas.has(areaKey)
  ? `exceptionsNotCovered_${areaKey}` : 'exceptionsNotCoveredUnknown';
export const exceptionNotCoveredReasonKey = reason => notCoveredReasons.has(reason)
  ? `exceptionsNotCoveredReason_${reason}` : 'exceptionsNotCoveredReason_unknown';
export const exceptionNotCoveredPriorityKey = priority => notCoveredPriorities.has(priority)
  ? `exceptionsNotCoveredPriority_${priority}` : 'exceptionsNotCoveredPriority_unknown';

function exceptionTime(value, language, timeZone) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return '—';
  }
}

export function exceptionOwnerLabel(owner, ctx = {}) {
  const { t } = context(ctx);
  if (!owner || typeof owner !== 'object') return t('exceptionsOwnerUnknown');
  const key = owner.key && ownerKeys.has(owner.key)
    ? `exceptionsOwner_${owner.key}` : 'exceptionsOwnerUnknown';
  const label = t(key);
  return owner.name ? `${label} · ${owner.name}` : label;
}

export function exceptionAgeLabel(item, ctx = {}) {
  const { t } = context(ctx);
  const meta = item?.meta && typeof item.meta === 'object' ? item.meta : {};
  if (item?.ageKind === 'since_operational_day_start') {
    const hours = Number.isFinite(Number(meta.hoursOpen)) ? Number(meta.hoursOpen) : 0;
    return fill(t('exceptionsAge_operational_day'), { hours });
  }
  const days = Number.isFinite(Number(item?.ageDays)) ? Number(item.ageDays) : 0;
  return fill(t(exceptionAgeKindKey(item?.ageKind)), { days });
}

export function isExceptionsPartial(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.partialData === true) return true;
  const summary = data.summary && typeof data.summary === 'object' ? data.summary : {};
  if (Number(summary.unavailableRules ?? 0) > 0) return true;
  return Array.isArray(data.rules) && data.rules.some(rule => rule?.status !== 'ok');
}

// Rules-level calm: the server confirms allClear AND every returned rule is ok
// with zero items: a single unavailable or partial rule keeps the partial
// state visible.
function rulesAreCalm(data) {
  if (!data || typeof data !== 'object' || data.allClear !== true) return false;
  if (data.partialData === true) return false;
  const rules = Array.isArray(data.rules) ? data.rules : [];
  if (!rules.length) return false;
  if (!rules.every(rule => rule?.status === 'ok' && Number(rule.count ?? 0) === 0
    && (!Array.isArray(rule.items) || rule.items.length === 0))) return false;
  const summary = data.summary && typeof data.summary === 'object' ? data.summary : {};
  if (Number(summary.total ?? 0) !== 0) return false;
  if (Number(summary.evaluatedRules ?? 0) <= 0) return false;
  if (Number(summary.unavailableRules ?? 0) > 0) return false;
  return true;
}

// What the server declares about its own perimeter. Coverage is only complete
// when the payload says so and lists no uncovered area; a payload without a
// coverage section declares nothing, so completeness cannot be assumed.
export function exceptionsCoverageState(data) {
  const coverage = data?.coverage && typeof data.coverage === 'object' ? data.coverage : null;
  if (!coverage) return { declared: false, complete: false, notCovered: 0 };
  const notCovered = Array.isArray(coverage.notCovered) ? coverage.notCovered : [];
  return {
    declared: true,
    complete: coverage.complete === true && notCovered.length === 0,
    notCovered: notCovered.length,
  };
}

// The absolute calm banner needs both halves: no exception in the active rules
// AND full declared coverage. Rules calm with uncovered areas is not "all
// clear": it is a partial coverage, and the banner says so.
export function shouldShowCalmExceptions(data) {
  return rulesAreCalm(data) && exceptionsCoverageState(data).complete;
}

export function filterExceptionsData(data, filters = {}) {
  const source = data && typeof data === 'object' ? data : {};
  const rule = filters.rule || '';
  const urgency = filters.urgency || '';
  const originalRules = Array.isArray(source.rules) ? source.rules : [];
  let rules = originalRules
    .filter(entry => !rule || entry?.id === rule)
    .map(entry => ({ ...entry, items: Array.isArray(entry?.items) ? entry.items.slice() : [] }));
  if (urgency) {
    // A partial rule stays visible with an empty urgency slice: dropping it
    // would erase its unavailable coverage from the recomputed summary.
    rules = rules.map(entry => {
      if (entry.status === 'unavailable') return entry;
      const items = entry.items.filter(item => item?.urgency === urgency);
      return { ...entry, items, count: items.length };
    }).filter(entry => entry.status !== 'ok' || entry.items.length > 0);
  }
  const items = rules.flatMap(entry => entry.items);
  const byUrgency = { critical: 0, high: 0, attention: 0 };
  for (const item of items) if (Object.hasOwn(byUrgency, item?.urgency)) byUrgency[item.urgency] += 1;
  const evaluatedRules = rules.filter(entry => entry.status === 'ok').length;
  const unavailableRules = rules.filter(entry => entry.status !== 'ok').length;
  const partialData = unavailableRules > 0;
  const summary = { total: items.length, byUrgency, evaluatedRules, unavailableRules };
  const allClear = !partialData && summary.total === 0 && evaluatedRules > 0
    && rules.every(entry => entry.status === 'ok');
  return { ...source, rules, summary, partialData, allClear };
}

function ruleLevel(rule) {
  if (rule?.status === 'unavailable') return 3;
  const items = Array.isArray(rule?.items) ? rule.items : [];
  if (!items.length) return rule?.status && rule.status !== 'ok' ? 3 : 4;
  let best = 3;
  for (const item of items) best = Math.min(best, urgencyRank[item?.urgency] ?? 3);
  return best;
}

export function orderExceptionRules(rules = []) {
  const sorted = [...rules].sort((left, right) =>
    ruleLevel(left) - ruleLevel(right)
    || RULE_IDS.indexOf(left?.id) - RULE_IDS.indexOf(right?.id));
  return {
    active: sorted.filter(rule => ruleLevel(rule) < 4),
    zero: sorted.filter(rule => ruleLevel(rule) === 4),
  };
}

export function exceptionsMetaMarkup(data, filters = {}, ctx = {}) {
  const { t, esc, language, timeZone } = context(ctx);
  const summary = data?.summary && typeof data.summary === 'object' ? data.summary : {};
  const scope = filters.scopeAll ? t('exceptionsAllSites')
    : fill(t('exceptionsActiveSite'), { site: ctx.siteLabel || t('exceptionsScope') });
  const text = fill(t('exceptionsMeta'), {
    scope,
    time: exceptionTime(data?.computedAt, language, timeZone),
    evaluated: Number(summary.evaluatedRules ?? 0),
    total: RULE_IDS.length,
  });
  return `<p class="notebook-meta exceptions-meta" role="status">${esc(text)}</p>`;
}

export function exceptionsRibbonMarkup(data, ctx = {}) {
  const { t, esc } = context(ctx);
  const summary = data?.summary && typeof data.summary === 'object' ? data.summary : {};
  const byUrgency = summary.byUrgency && typeof summary.byUrgency === 'object' ? summary.byUrgency : {};
  const cells = [
    ['critical', 'exceptionsRibbonCritical', byUrgency.critical ?? 0],
    ['high', 'exceptionsRibbonHigh', byUrgency.high ?? 0],
    ['attention', 'exceptionsRibbonAttention', byUrgency.attention ?? 0],
  ];
  const unavailable = Number(summary.unavailableRules ?? 0);
  if (unavailable > 0) cells.push(['unavailable', 'exceptionsRibbonUnavailable', unavailable]);
  return `<ul class="kpi-ribbon exceptions-ribbon" aria-label="${esc(t('exceptions'))}">${cells.map(([key, label, value]) =>
    `<li data-urgency="${esc(key)}"><span class="kpi-ribbon-label">${esc(t(label))}</span><strong class="num">${esc(String(Number.isFinite(Number(value)) ? Number(value) : 0))}</strong></li>`).join('')}</ul>`;
}

export function exceptionsBannerMarkup(data, ctx = {}) {
  const { t, esc } = context(ctx);
  if (shouldShowCalmExceptions(data)) {
    return `<section class="calm-banner" role="status" aria-labelledby="exceptions-calm-title">
      <h2 id="exceptions-calm-title">${esc(t('exceptionsCalmTitle'))}</h2>
      <p>${esc(t('exceptionsCalmText'))}</p>
    </section>`;
  }
  if (isExceptionsPartial(data)) {
    const summary = data?.summary && typeof data.summary === 'object' ? data.summary : {};
    const unavailable = Number(summary.unavailableRules ?? 0);
    const total = Number(summary.total ?? 0);
    const text = total === 0
      ? fill(t('exceptionsPartialEmpty'), { count: unavailable })
      : fill(t('exceptionsPartialText'), { count: unavailable });
    return `<section class="today-partial" role="status" aria-labelledby="exceptions-partial-title">
      <h2 id="exceptions-partial-title">${esc(t('exceptionsPartialTitle'))}</h2>
      <p>${esc(text)}</p>
    </section>`;
  }
  // No exception in the active rules, but the perimeter is not fully covered:
  // the same partial-coverage alert, with the count of areas not observed.
  if (rulesAreCalm(data)) {
    const state = exceptionsCoverageState(data);
    const text = state.declared
      ? fill(t('exceptionsCoveragePartialText'), { count: state.notCovered })
      : t('exceptionsCoverageUnknownText');
    return `<section class="today-partial exceptions-coverage-partial" role="status" aria-labelledby="exceptions-coverage-partial-title">
      <h2 id="exceptions-coverage-partial-title">${esc(t('exceptionsPartialTitle'))}</h2>
      <p>${esc(text)}</p>
    </section>`;
  }
  return '';
}

// «Copertura delle eccezioni»: what the aggregate observes and what it declares
// it does not. Rendered from the server's coverage section, never inferred from
// the items, so an empty list of exceptions cannot pass for full coverage.
export function exceptionsCoverageMarkup(data, ctx = {}) {
  const { t, esc } = context(ctx);
  const coverage = data?.coverage && typeof data.coverage === 'object' ? data.coverage : null;
  if (!coverage) return '';
  const rules = Array.isArray(coverage.rules) ? coverage.rules : [];
  const notCovered = Array.isArray(coverage.notCovered) ? coverage.notCovered : [];
  const notCoveredBody = notCovered.length
    ? `<ul class="exceptions-coverage-list" data-coverage="not-covered">${notCovered.map(area => {
      const detail = [
        t(exceptionNotCoveredReasonKey(area?.reason)),
        t(exceptionNotCoveredPriorityKey(area?.priority)),
      ];
      return `<li data-area="${esc(area?.areaKey ?? '')}"><span class="exceptions-coverage-area">${esc(t(exceptionNotCoveredKey(area?.areaKey)))}</span><span class="note">${esc(detail.join(' · '))}</span></li>`;
    }).join('')}</ul>`
    : `<p class="note exceptions-coverage-complete">${esc(t('exceptionsCoverageComplete'))}</p>`;
  const rulesBody = rules.length
    ? `<ul class="exceptions-coverage-list" data-coverage="rules">${rules.map(rule => {
      const detail = [
        t(exceptionModuleKey(rule?.module)),
        exceptionOwnerLabel({ kind: 'role', key: rule?.ownerRoleKey }, ctx),
        t(exceptionTargetKey(rule?.targetView)),
      ];
      return `<li data-rule="${esc(rule?.id ?? '')}"><span class="exceptions-coverage-rule">${esc(t(exceptionRuleKey(rule?.id)))}</span><span class="note">${esc(detail.join(' · '))}</span></li>`;
    }).join('')}</ul>`
    : '';
  return `<section class="panel exceptions-coverage" data-exceptions-coverage aria-labelledby="exceptions-coverage-title">
    <div class="panel-header exceptions-coverage-head">
      <div class="exceptions-rule-title"><h2 id="exceptions-coverage-title">${esc(t('exceptionsCoverageTitle'))}</h2></div>
    </div>
    <div class="panel-body exceptions-coverage-body">
      <h3>${esc(fill(t('exceptionsCoverageNotCovered'), { count: notCovered.length }))}</h3>
      ${notCoveredBody}
      <h3>${esc(fill(t('exceptionsCoverageRules'), { count: rules.length }))}</h3>
      ${rulesBody}
    </div>
  </section>`;
}

export function exceptionsToolbarMarkup(data, filters = {}, ctx = {}) {
  const { t, esc } = context(ctx);
  const scopeAll = Boolean(filters.scopeAll);
  const siteLabel = ctx.siteLabel || t('exceptionsScope');
  const scopeText = scopeAll ? t('exceptionsAllSites')
    : fill(t('exceptionsActiveSite'), { site: siteLabel });
  const selectedRule = filters.rule || '';
  const selectedUrgency = filters.urgency || '';
  // The server gates the declared coverage per member: when it is present,
  // the filter offers only the rules that member may read. Without a
  // declared coverage the full vocabulary is offered, as before.
  const declared = Array.isArray(data?.coverage?.rules)
    ? data.coverage.rules.map(rule => rule?.id).filter(id => RULE_IDS.includes(id))
    : [];
  // A present-but-empty coverage is an explicit server gate (no readable
  // rule sources): offer no rule instead of the full vocabulary. Only an
  // absent coverage array falls back to RULE_IDS.
  const offeredRules = Array.isArray(data?.coverage?.rules) ? declared : RULE_IDS;
  const ruleOptions = [{ value: '', label: t('exceptionsAllRules') },
    ...offeredRules.map(id => ({ value: id, label: t(exceptionRuleKey(id)) }))];
  const urgencyOptions = [{ value: '', label: t('exceptionsAllUrgencies') },
    ...URGENCY_IDS.map(id => ({ value: id, label: t(exceptionUrgencyKey(id)) }))];
  const select = (name, labelKey, options, selected) => `<label class="field exceptions-filter"><span>${esc(t(labelKey))}</span>
    <select data-exceptions-filter="${name}">${options.map(option =>
      `<option value="${esc(option.value)}"${option.value === selected ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select></label>`;
  const rules = Array.isArray(data?.rules) ? data.rules : [];
  const threshold = id => rules.find(rule => rule?.id === id)?.threshold || {};
  const ncrDays = Number(threshold('ncr_open_overdue').days ?? 7);
  const corrDays = Number(threshold('correspondence_unanswered_overdue').days ?? 7);
  const thresholds = fill(t('exceptionsThresholds'), { ncr: ncrDays, corr: corrDays });
  return `<div class="toolbar exceptions-toolbar" role="search">
    <div class="field exceptions-scope-field"><span>${esc(t('exceptionsScope'))}</span>
      <label class="exceptions-scope-toggle"><input type="checkbox" role="switch" data-exceptions-scope${scopeAll ? ' checked' : ''}>
        <span>${esc(t('exceptionsAllSites'))}</span></label>
      <small class="exceptions-scope-label">${esc(scopeText)}</small>
    </div>
    ${select('rule', 'exceptionsFilterRule', ruleOptions, selectedRule)}
    ${select('urgency', 'exceptionsFilterUrgency', urgencyOptions, selectedUrgency)}
    <button type="button" class="exceptions-refresh" data-command="exceptions-reload">${esc(t('exceptionsRefresh'))}</button>
    <p class="exceptions-thresholds note">${esc(thresholds)}</p>
  </div>`;
}

function ruleMetaText(rule, ctx) {
  const { t, esc } = context(ctx);
  const parts = [];
  const threshold = rule?.threshold && typeof rule.threshold === 'object' ? rule.threshold : null;
  if (threshold) {
    if (threshold.kind === 'active_blocking') parts.push(t('exceptionsThresholdActive'));
    else if (Number.isFinite(Number(threshold.days))) parts.push(fill(t('exceptionsThresholdDays'), { days: Number(threshold.days) }));
    else if (Number.isFinite(Number(threshold.graceMinutes))) parts.push(fill(t('exceptionsThresholdGrace'), { minutes: Number(threshold.graceMinutes) }));
  }
  parts.push(rule?.status === 'unavailable' ? t('exceptionsPanelUnavailable') : t('exceptionsFreshness'));
  return parts.map(esc).join(' · ');
}

export function exceptionsRowMarkup(item, ctx = {}) {
  const { t, esc } = context(ctx);
  const urgency = URGENCY_IDS.includes(item?.urgency) ? item.urgency : 'attention';
  const urgencyClass = urgency === 'critical' ? 'urgent' : urgency === 'high' ? 'warn' : 'attention';
  const reference = String(item?.reference ?? '').trim();
  const title = String(item?.title ?? '').trim();
  const heading = reference && reference !== title
    ? `${reference} · ${title}` : (title || reference);
  const moduleLabel = t(exceptionModuleKey(item?.module));
  const site = [item?.siteCode, item?.siteName].filter(Boolean).join(' · ');
  const age = exceptionAgeLabel(item, ctx);
  const owner = `${t('exceptionsOwnerPrefix')}: ${exceptionOwnerLabel(item?.expectedOwner, ctx)}`;
  const meta = [moduleLabel, site, age, owner].filter(Boolean).join(' · ');
  const badge = `<span class="badge exceptions-urgency-${esc(urgency)}"><span class="badge-glyph" aria-hidden="true">${exceptionUrgencyGlyph(urgency)}</span>${esc(t(exceptionUrgencyKey(urgency)))}</span>`;
  const target = item?.target && typeof item.target === 'object' ? item.target : {};
  return `<li class="op-row exceptions-row ${urgencyClass}" data-exception-id="${esc(item?.id ?? '')}" data-exception-rule="${esc(item?.ruleId ?? '')}">
    <button type="button" class="op-row-btn exceptions-row-btn" data-command="exceptions-open" data-id="${esc(item?.id ?? '')}" data-rule="${esc(item?.ruleId ?? '')}" data-target-view="${esc(target.view ?? '')}" data-site-id="${esc(item?.siteId ?? '')}">
      <span class="exceptions-row-main">
        <span class="exceptions-row-line">
          <span class="exceptions-row-title">${esc(heading)}</span>
          ${badge}
        </span>
        <span class="exceptions-row-meta">${esc(meta)}</span>
      </span>
      <span class="exceptions-row-open" aria-hidden="true">${esc(t('exceptionsOpen'))} →</span>
    </button>
  </li>`;
}

export function exceptionsRulePanelMarkup(rule, ctx = {}) {
  const { t, esc } = context(ctx);
  const status = rule?.status || 'ok';
  const items = Array.isArray(rule?.items) ? rule.items : [];
  const unavailable = status === 'unavailable';
  const reason = t(exceptionReasonKey(rule?.unavailableReason));
  const count = unavailable ? null : Number(rule?.count ?? items.length);
  const countMarkup = unavailable
    ? `<span class="badge exceptions-unavailable"><span class="badge-glyph" aria-hidden="true">◌</span>${esc(t('exceptionsUnavailable'))}</span>`
    : `<strong class="num">${esc(String(Number.isFinite(count) ? count : items.length))}</strong>`;
  const unavailableText = `<p class="exceptions-unavailable-text">${esc(t('exceptionsUnavailablePrefix'))} · ${esc(reason)}</p>`;
  let body = '';
  if (unavailable) body = `<div class="panel-body exceptions-unavailable-body">${unavailableText}</div>`;
  else {
    const partialNote = status === 'partial'
      ? `<div class="panel-body exceptions-partial-body">${unavailableText}</div>` : '';
    body = `${partialNote}${items.length ? `<ul class="op-list">${items.map(item => exceptionsRowMarkup(item, ctx)).join('')}</ul>` : ''}`;
  }
  return `<section class="panel exceptions-rule-panel" data-rule="${esc(rule?.id ?? '')}" data-status="${esc(status)}">
    <div class="panel-header exceptions-rule-head">
      <div class="exceptions-rule-title"><h2>${esc(t(exceptionRuleKey(rule?.id)))}</h2>
        <p class="notebook-meta">${ruleMetaText(rule, ctx)}</p></div>
      <div class="exceptions-rule-count">${countMarkup}</div>
    </div>
    ${body}
  </section>`;
}

export function exceptionsZeroRulesMarkup(rules, ctx = {}) {
  const { t, esc } = context(ctx);
  if (!rules.length) return '';
  const count = fill(t('exceptionsZeroRules'), { count: rules.length });
  return `<details class="panel exceptions-zero-rules">
    <summary>${esc(count)}</summary>
    <ul class="exceptions-zero-list">${rules.map(rule =>
      `<li><span>${esc(t(exceptionRuleKey(rule?.id)))}</span><strong class="num">0</strong></li>`).join('')}</ul>
  </details>`;
}

function emptyMarkup(ctx) {
  const { t, esc } = context(ctx);
  return `<div class="empty"><strong>${esc(t('exceptionsEmpty'))}</strong><p class="note">${esc(t('exceptionsEmptyHint'))}</p></div>`;
}

function emptyFilteredMarkup(ctx) {
  const { t, esc } = context(ctx);
  return `<div class="empty"><strong>${esc(t('exceptionsEmptyFiltered'))}</strong>
    <p class="note">${esc(t('exceptionsEmptyFilteredHint'))}</p>
    <div class="empty-actions"><button type="button" class="primary" data-command="exceptions-clear-filters">${esc(t('exceptionsClearFilters'))}</button></div>
  </div>`;
}

export function exceptionsContentMarkup(data, filters = {}, ctx = {}) {
  const normalized = context(ctx);
  const { t, esc } = normalized;
  const filtered = filterExceptionsData(data, filters);
  const rules = filtered.rules || [];
  const summary = filtered.summary || { total: 0, unavailableRules: 0 };
  const hasFilters = Boolean(filters.rule || filters.urgency);
  const ribbon = Number(summary.total ?? 0) > 0
    ? exceptionsRibbonMarkup(filtered, normalized) : '';
  const banner = exceptionsBannerMarkup(filtered, normalized);
  const toolbar = exceptionsToolbarMarkup(filtered, filters, normalized);
  const coverage = exceptionsCoverageMarkup(filtered, normalized);
  let body;
  if (!rules.length) {
    body = hasFilters ? emptyFilteredMarkup(normalized) : emptyMarkup(normalized);
  } else {
    const { active, zero } = orderExceptionRules(rules);
    body = active.map(rule => exceptionsRulePanelMarkup(rule, normalized)).join('')
      + exceptionsZeroRulesMarkup(zero, normalized);
  }
  return `<div class="exceptions-view" data-exceptions-view>
    ${exceptionsMetaMarkup(filtered, filters, normalized)}
    ${ribbon}
    ${banner}
    ${toolbar}
    <div class="exceptions-rules">${body}</div>
    ${coverage}
  </div>`;
}
