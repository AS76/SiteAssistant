// Pure rules and HTML for the progress-declaration panel of a Site Progress
// item detail. No DOM, no i18n table and no network here: the view passes the
// translator (`t`), the escaper (`esc`) and the caller's context, so the panel
// and the API cannot disagree about who may write.
//
// The server contract lives in server/progress-declarations.mjs. A declaration
// is the supervisor's statement; a verification is a second person's decision
// on it. Nothing here rewrites the imported progress value.

// Mirrors DECLARE_ROLES and RECONCILE_ROLES on the server. The demo role is a
// simulated one and is deliberately not offered by this interface.
export const declareRoles = ['owner', 'editor', 'site_manager', 'supervisor', 'verifier'];
export const reconcileRoles = ['owner', 'editor', 'site_manager'];

// A rejection needs a reason of at least three characters, as on the server.
export const REJECT_NOTE_MIN = 3;

const declarationStateKeys = {
  declared: 'progressDeclarationStateDeclared',
  verified: 'progressDeclarationStateVerified',
  rejected: 'progressDeclarationStateRejected',
};

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;

// The API maps rows to camelCase; the documented contract is snake_case. Accept
// both so a caller cannot render an empty panel because of a naming difference.
function normalizeDeclaration(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    siteProgressItemId: pick(row, 'siteProgressItemId', 'site_progress_item_id'),
    declaredPercent: pick(row, 'declaredPercent', 'declared_percent'),
    declaredBy: pick(row, 'declaredBy', 'declared_by'),
    declaredAt: pick(row, 'declaredAt', 'declared_at'),
    note: pick(row, 'note', 'note'),
    state: pick(row, 'state', 'state', 'declared'),
    verifiedPercent: pick(row, 'verifiedPercent', 'verified_percent'),
    verifiedBy: pick(row, 'verifiedBy', 'verified_by'),
    verifiedAt: pick(row, 'verifiedAt', 'verified_at'),
    version: Number(pick(row, 'version', 'version', 1)),
    declaredByName: pick(row, 'declaredByName', 'declared_by_name'),
    verifiedByName: pick(row, 'verifiedByName', 'verified_by_name'),
  };
}

// A declaration is written by a role the server accepts and needs a connection:
// nothing is queued offline, so no form is offered.
export function canDeclare(role, offline = false) {
  return !offline && declareRoles.includes(role);
}

// Verification is a second person's act. It needs an existing declaration, a
// role the server accepts, an item that still exists and an author that is not
// the caller: the author never gets an approve-like action, owners included.
export function canReconcile(role, declaration, userId, itemPresent = true) {
  const row = normalizeDeclaration(declaration);
  if (!row || !itemPresent) return false;
  if (row.siteProgressItemId == null) return false;
  if (!reconcileRoles.includes(role)) return false;
  return row.declaredBy !== userId;
}

export function declarationStateKey(state) {
  return declarationStateKeys[state] ?? 'progressDeclarationStateUnknown';
}

// The Site Progress list reads the derived status endpoint, never the imported
// percentage. A row without status (read failed or offline) renders nothing:
// absence of evidence is not "undeclared".
export function statusSummary(rows) {
  const summary = { total: 0, undeclared: 0, declared: 0, verified: 0, rejected: 0, stagnating: 0 };
  if (!Array.isArray(rows)) return summary;
  for (const row of rows) {
    if (!row) continue;
    summary.total += 1;
    const state = pick(row, 'state', 'state');
    if (state === 'declared' || state === 'verified' || state === 'rejected') summary[state] += 1;
    else summary.undeclared += 1;
    if (pick(row, 'stagnating', 'stagnating') === true) summary.stagnating += 1;
  }
  return summary;
}

// Precedence: a verification closed the item, so it beats stagnation; a
// declared or rejected item that stopped moving is the state that asks for
// attention; otherwise the state itself decides the tone.
export function progressStatusBadge(row) {
  const state = pick(row, 'state', 'state', 'undeclared');
  const stagnating = pick(row, 'stagnating', 'stagnating') === true;
  if (state === 'verified') return { key: 'progressStatusVerified', tone: 'ok' };
  if (stagnating && (state === 'declared' || state === 'rejected')) {
    return { key: 'progressStatusStagnating', tone: 'attention' };
  }
  if (state === 'rejected') return { key: 'progressStatusRejected', tone: 'attention' };
  if (state === 'declared') return { key: 'progressStatusDeclared', tone: 'pending' };
  return { key: 'progressStatusUndeclared', tone: 'neutral' };
}

const stagnationDaysOf = rows => {
  for (const row of rows) {
    const days = Number(pick(row, 'stagnationDays', 'stagnation_days'));
    if (Number.isFinite(days)) return days;
  }
  return 14;
};

export function progressStatusBadgeMarkup(row, ctx = {}) {
  if (!row || ctx.offline) return '';
  const t = ctx.t || (key => key);
  const badge = progressStatusBadge(row);
  return `<span class="badge progress-status-badge pstatus-${badge.tone}">${t(badge.key)}</span>`;
}

export function progressStatusSummaryMarkup(rows, ctx = {}) {
  if (ctx.offline || !Array.isArray(rows) || !rows.length) return '';
  const t = ctx.t || (key => key);
  const summary = statusSummary(rows);
  const segments = [
    fill(t('progressStatusSummaryItems'), { count: summary.total }),
    fill(t('progressStatusSummaryDeclared'), { count: summary.declared }),
    fill(t('progressStatusSummaryVerified'), { count: summary.verified }),
  ];
  if (summary.stagnating) {
    segments.push(fill(t('progressStatusSummaryStagnating'),
      { count: summary.stagnating, days: stagnationDaysOf(rows) }));
  }
  return `<p class="note progress-status-summary" role="status">${segments.join(' · ')}</p>`;
}

// One call for the list: `status` is the endpoint answer, or null when the
// read failed or the app is offline. Badges stay aligned with `rows`; a failed
// read yields no summary and no badge instead of a fabricated state.
export function progressStatusListMarkup(rows, status, ctx = {}) {
  if (ctx.offline || !Array.isArray(status)) return { summary: '', badges: [] };
  const source = Array.isArray(rows) ? rows : [];
  const idOf = value => pick(value, 'siteProgressItemId', 'site_progress_item_id');
  const visibleIds = new Set(source.map(row => row?.id));
  const visible = status.filter(row => row && visibleIds.has(idOf(row)));
  const byItem = new Map(visible.map(row => [idOf(row), row]));
  // A perimeter-restricted member sees the whole list but only the status of
  // their own activities: counts over that subset are not totals for the list.
  // Say what the summary covers instead of presenting a partial count as total.
  const summary = visible.length < source.length
    ? progressStatusCoverageMarkup(visible.length, source.length, ctx)
    : progressStatusSummaryMarkup(visible, ctx);
  return { summary, badges: source.map(row => progressStatusBadgeMarkup(byItem.get(row?.id), ctx)) };
}

export function progressStatusCoverageMarkup(covered, total, ctx = {}) {
  if (ctx.offline || !total) return '';
  const t = ctx.t || (key => key);
  return `<p class="note progress-status-summary" role="status">${fill(t('progressStatusPartialCoverage'),
    { covered, total })}</p>`;
}

export function formatPercent(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? `${number}%` : '—';
}

function formatInstant(value, language) {
  const iso = String(value ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '—';
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${iso}T12:00:00Z`));
}

const fill = (template, values) => String(template)
  .replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);

// Version is the revision the caller read. It is carried in a hidden field so a
// redeclaration or a reconciliation names it instead of overwriting silently.
function versionInput(declaration) {
  if (!declaration) return '';
  return `<input type="hidden" name="version" value="${Number(declaration.version)}">`;
}

// The declaration row keeps the verifier for a verification, but a rejection
// deliberately clears those columns: the rejecting person, instant and reason
// live in the append-only history. Reading the latest rejection keeps the panel
// truthful instead of showing dashes and losing the reason.
function latestDecision(events) {
  if (!Array.isArray(events)) return null;
  const decisions = events
    .filter(event => event && ['verified', 'rejected'].includes(pick(event, 'event', 'event')))
    .sort((left, right) => Number(pick(left, 'version', 'version', 0)) - Number(pick(right, 'version', 'version', 0)));
  const event = decisions[decisions.length - 1];
  if (!event) return null;
  return {
    event: pick(event, 'event', 'event'),
    actorName: pick(event, 'actorName', 'actor_name'),
    at: pick(event, 'at', 'at'),
    note: pick(event, 'note', 'note'),
  };
}

function statusBlock(declaration, ctx, decision) {
  const { t, esc } = ctx;
  if (!declaration) {
    return `<p class="progress-declaration-status" role="status" aria-live="polite">${t('progressDeclarationNone')}</p>`;
  }
  const formatDate = ctx.dateLabel || (value => formatInstant(value, ctx.language));
  const lines = [fill(t('progressDeclarationDeclaredLine'), {
    percent: esc(formatPercent(declaration.declaredPercent)),
    name: esc(declaration.declaredByName ?? '—'),
    date: esc(formatDate(declaration.declaredAt)),
  })];
  if (declaration.state === 'verified') {
    lines.push(fill(t('progressDeclarationVerifiedLine'), {
      percent: esc(formatPercent(declaration.verifiedPercent)),
      name: esc(declaration.verifiedByName ?? decision?.actorName ?? '—'),
      date: esc(formatDate(declaration.verifiedAt ?? decision?.at)),
    }));
  } else if (declaration.state === 'rejected') {
    lines.push(fill(t('progressDeclarationRejectedLine'), {
      name: esc(decision?.actorName ?? '—'),
      date: esc(formatDate(decision?.at)),
    }));
  }
  return `<div class="progress-declaration-status" role="status" aria-live="polite">
    ${lines.map(line => `<p>${line}</p>`).join('')}
    <p><span class="badge">${esc(t(declarationStateKey(declaration.state)))}</span></p>
  </div>`;
}

function declareForm(row, declaration, ctx) {
  const { t, esc } = ctx;
  const itemId = row?.id ?? declaration?.siteProgressItemId ?? '';
  return `<form id="progress-declaration-form" class="progress-declaration-form" data-id="${esc(itemId)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${t(declaration ? 'progressDeclarationRedeclare' : 'progressDeclarationDeclare')}</h4>
    ${versionInput(declaration)}
    <label class="field" for="progress-declaration-percent">${t('progressDeclarationPercent')}
      <input id="progress-declaration-percent" name="percent" type="number" min="0" max="100" step="any" inputmode="decimal" required value="${declaration?.declaredPercent == null ? '' : esc(declaration.declaredPercent)}">
    </label>
    <label class="field" for="progress-declaration-note">${t('progressDeclarationNoteField')}
      <textarea id="progress-declaration-note" name="note" rows="2" maxlength="2000"></textarea>
    </label>
    <p class="note">${t('progressDeclarationPercentHint')}</p>
    <div class="form-actions"><button type="submit" class="primary">${t('progressDeclarationSubmit')}</button></div>
  </form>`;
}

function reconcileForm(row, declaration, ctx) {
  const { t, esc } = ctx;
  const itemId = row?.id ?? declaration?.siteProgressItemId ?? '';
  return `<form id="progress-declaration-reconcile-form" class="progress-declaration-form" data-id="${esc(declaration.id)}" data-item="${esc(itemId)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${t('progressDeclarationReconcile')}</h4>
    ${versionInput(declaration)}
    <label class="field" for="progress-declaration-decision">${t('progressDeclarationDecision')}
      <select id="progress-declaration-decision" name="decision" required>
        <option value="verified">${t('progressDeclarationVerify')}</option>
        <option value="rejected">${t('progressDeclarationReject')}</option>
      </select>
    </label>
    <label class="field" for="progress-declaration-verified-percent">${t('progressDeclarationVerifiedPercent')}
      <input id="progress-declaration-verified-percent" name="verified_percent" type="number" min="0" max="100" step="any" inputmode="decimal" value="${esc(declaration.declaredPercent ?? '')}">
    </label>
    <label class="field" for="progress-declaration-reconcile-note">${t('progressDeclarationReconcileNote')}
      <textarea id="progress-declaration-reconcile-note" name="note" rows="2" maxlength="2000"></textarea>
    </label>
    <p class="note">${t('progressDeclarationReconcileHint')}</p>
    <div class="form-actions"><button type="submit" class="primary">${t('progressDeclarationSubmitReconciliation')}</button></div>
  </form>`;
}

// The section appended to the item detail. `declarations` is the list endpoint
// (zero or one row); `null` means the read failed, which is shown as
// unavailable rather than as "no declaration", because those are two facts.
export function declarationSection(row, declarations, ctx = {}) {
  const t = ctx.t || (key => key);
  const esc = ctx.esc || escapeHtml;
  const language = ctx.language || 'it';
  const offline = Boolean(ctx.offline);
  const unavailable = declarations === null;
  const declaration = Array.isArray(declarations) && declarations.length
    ? normalizeDeclaration(declarations[0]) : null;
  const itemPresent = declaration ? declaration.siteProgressItemId != null : true;
  const decision = latestDecision(ctx.events);
  const parts = [
    '<section class="progress-declaration" aria-labelledby="progress-declaration-title">',
    `<h3 id="progress-declaration-title">${t('progressDeclarationTitle')}</h3>`,
  ];
  if (unavailable) {
    parts.push(`<p class="note" role="status" aria-live="polite">${t('progressDeclarationUnavailable')}</p>`, '</section>');
    return parts.join('');
  }
  // A declaration is a self check: another person still has to decide on it.
  // The header states that instead of leaving the reader to infer it.
  if (declaration && (declaration.state === 'declared' || declaration.state === 'rejected')) {
    parts.push(`<p class="note progress-independent-required">${t('progressStatusIndependentRequired')}</p>`);
  }
  parts.push(statusBlock(declaration, { t, esc, language, dateLabel: ctx.dateLabel }, decision));
  if (declaration?.note) {
    parts.push(`<p class="prewrap progress-declaration-note"><strong>${t('progressDeclarationNote')}</strong> ${esc(declaration.note)}</p>`);
  }
  if (declaration?.state === 'rejected' && decision?.note) {
    parts.push(`<p class="prewrap progress-declaration-note"><strong>${t('progressDeclarationRejectReason')}</strong> ${esc(decision.note)}</p>`);
  }
  if (declaration && !itemPresent) {
    // The item was retired by a later import: state stays readable, nothing is writable.
    parts.push(`<p class="note" role="note">${t('progressDeclarationItemRetired')}</p>`);
  } else if (offline) {
    parts.push(`<p class="note" role="note">${t('progressDeclarationOffline')}</p>`);
  } else {
    const mine = canDeclare(ctx.role, offline);
    const reconcile = canReconcile(ctx.role, declaration, ctx.userId, itemPresent);
    // The author sees an explanation, never an approve-like control.
    if (declaration && declaration.declaredBy === ctx.userId && !reconcile) {
      parts.push(`<p class="note">${t('progressDeclarationOwnNote')}</p>`);
    }
    if (mine) parts.push(declareForm(row, declaration, { t, esc }));
    if (reconcile) parts.push(reconcileForm(row, declaration, { t, esc }));
  }
  parts.push('</section>');
  return parts.join('');
}
