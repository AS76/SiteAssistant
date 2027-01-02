// Pure rules and markup for the site document register. No DOM and no network:
// the view passes the translator and the escaper, so the list, the detail and
// the API cannot disagree about what a state means or who may write.
//
// The server contract lives in server/documents.mjs. A revision is immutable
// once issued; a withdrawn document stays readable and accepts no revision.
// The interface therefore never offers to edit or delete a revision.

import { statusGlyphMarkup } from './status-glyphs.mjs';

export const documentWriteRoles = Object.freeze(['owner', 'editor']);
// Matches the server's MAX_LIMIT: past this page the UI says the list is bounded.
export const DOCUMENT_LIST_LIMIT = 500;
export const documentCategories = Object.freeze(['drawing', 'procedure', 'instruction', 'report', 'other']);

// Every key this module renders. The test uses the list to prove both
// languages exist and do not silently fall back to the key itself.
export const documentMessageKeys = Object.freeze([
  'documents', 'documentsSub', 'documentsNew', 'documentsEmpty', 'documentsEmptyHint',
  'documentsNumber', 'documentsTitleField', 'documentsCategory', 'documentsIssuer',
  'documentsCurrentRevision', 'documentsStatus', 'documentsStatusActive', 'documentsStatusWithdrawn',
  'documentsWithdrawnReason', 'documentsWithdrawnAt',
  'documentsCategoryDrawing', 'documentsCategoryProcedure', 'documentsCategoryInstruction',
  'documentsCategoryReport', 'documentsCategoryOther', 'documentsCategoryChoose',
  'documentsRevisionDraft', 'documentsRevisionIssued', 'documentsRevisionSuperseded', 'documentsRevisionUnknown',
  'documentsNoCurrentRevision', 'documentsRevisionNumber', 'documentsRevisions', 'documentsRevisionSeq',
  'documentsRevisionLabel', 'documentsRevisionState', 'documentsIssuedBy', 'documentsIssuedAt',
  'documentsFile', 'documentsNoFile', 'documentsDownload', 'documentsNoRevisions', 'documentsActions',
  'documentsAddRevision', 'documentsRevisionTitle', 'documentsRevisionNote', 'documentsUpload',
  'documentsUploadHint', 'documentsUploadFile', 'documentsIssue', 'documentsIssueNote', 'documentsIssueHint',
  'documentsWithdraw', 'documentsWithdrawHint', 'documentsWithdrawConfirm', 'documentsCreated',
  'documentsFileInvalid', 'documentsReasonRequired', 'documentsLimitNotice',
  'documentsErrorFileRequired', 'documentsErrorAlreadyIssued', 'documentsErrorOutOfOrder',
  'documentsErrorWithdrawn', 'documentsErrorFrozen', 'documentsErrorNumberExists',
]);

const categoryKeys = {
  drawing: 'documentsCategoryDrawing',
  procedure: 'documentsCategoryProcedure',
  instruction: 'documentsCategoryInstruction',
  report: 'documentsCategoryReport',
  other: 'documentsCategoryOther',
};
const revisionStateKeys = {
  draft: 'documentsRevisionDraft',
  issued: 'documentsRevisionIssued',
  superseded: 'documentsRevisionSuperseded',
};
const revisionTones = { draft: 'draft', issued: 'issued', superseded: 'superseded' };
const documentStatusKeys = { active: 'documentsStatusActive', withdrawn: 'documentsStatusWithdrawn' };

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const pick = (row, camel, snake, fallback = null) => row?.[camel] ?? row?.[snake] ?? fallback;
const fill = (template, values) => String(template)
  .replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);

function context(ctx = {}) {
  return {
    t: ctx.t || (key => key),
    esc: ctx.esc || escapeHtml,
    language: ctx.language || 'it',
    role: ctx.role,
    offline: Boolean(ctx.offline),
    // S4-I2: Document Control (create/revision/upload/issue/withdraw) needs the
    // strict documents module on top of the write role. Callers that do not
    // pass the flag keep the historical role-only behavior of this module.
    control: ctx.control !== false,
  };
}

// The demo role is simulated and is not a document author, exactly as on the
// server. Nothing is queued offline, so no write control is offered there.
export function canWrite(role, offline = false, control = true) {
  return Boolean(control) && !offline && documentWriteRoles.includes(role);
}

export function categoryLabelKey(category) {
  return categoryKeys[category] ?? 'documentsCategoryOther';
}

export function revisionStateKey(state) {
  return revisionStateKeys[state] ?? 'documentsRevisionUnknown';
}

export function revisionTone(state) {
  return revisionTones[state] ?? 'unknown';
}

export function documentStatusKey(status) {
  return documentStatusKeys[status] ?? 'documentsStatusActive';
}

export function formatDocumentDate(value, language = 'it') {
  if (value == null || value === '') return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { day: '2-digit', month: 'short', year: 'numeric' }).format(parsed);
}

function normalizeFile(file) {
  if (!file) return null;
  return {
    id: pick(file, 'id', 'id'),
    filename: pick(file, 'filename', 'filename'),
    mime: pick(file, 'mime', 'mime'),
    size: pick(file, 'size', 'size'),
  };
}

export function normalizeRevision(row) {
  if (!row) return null;
  return {
    id: pick(row, 'id', 'id'),
    documentId: pick(row, 'documentId', 'document_id'),
    seq: Number(pick(row, 'seq', 'seq', 0)),
    label: pick(row, 'label', 'label'),
    title: pick(row, 'title', 'title'),
    note: pick(row, 'note', 'note'),
    state: pick(row, 'state', 'state', 'draft'),
    issuedBy: pick(row, 'issuedBy', 'issued_by'),
    issuedByName: pick(row, 'issuedByName', 'issued_by_name'),
    issuedAt: pick(row, 'issuedAt', 'issued_at'),
    file: normalizeFile(row.file),
  };
}

export function normalizeDocument(row) {
  if (!row) return null;
  const revisions = Array.isArray(row.revisions) ? row.revisions.map(normalizeRevision) : [];
  const currentId = pick(row, 'currentRevisionId', 'current_revision_id');
  const current = row.currentRevision ?? row.current_revision
    ?? revisions.find(revision => revision.id === currentId) ?? null;
  return {
    id: pick(row, 'id', 'id'),
    number: pick(row, 'number', 'number'),
    displayNumber: pick(row, 'displayNumber', 'display_number'),
    title: pick(row, 'title', 'title'),
    category: pick(row, 'category', 'category'),
    issuer: pick(row, 'issuer', 'issuer'),
    status: pick(row, 'status', 'status', 'active'),
    withdrawnReason: pick(row, 'withdrawnReason', 'withdrawn_reason'),
    withdrawnAt: pick(row, 'withdrawnAt', 'withdrawn_at'),
    currentRevisionId: pick(row, 'currentRevisionId', 'current_revision_id'),
    currentRevision: current ? normalizeRevision(current) : null,
    revisions,
  };
}

// A revision can only be changed while it is a draft. Once issued the file and
// the metadata are frozen, because a later change is a new revision.
export function canEditRevision(revision) {
  return normalizeRevision(revision)?.state === 'draft';
}

export function canUploadRevision(revision) {
  return canEditRevision(revision);
}

// Issuing needs the latest revision and an existing file; the server refuses
// anything else with DOCUMENT_REVISION_OUT_OF_ORDER or ..._FILE_REQUIRED.
export function canIssueRevision(revision, document) {
  const row = normalizeRevision(revision);
  const doc = normalizeDocument(document);
  if (!row || !doc || row.state !== 'draft' || !row.file) return false;
  const highest = Math.max(0, ...doc.revisions.map(entry => entry.seq));
  return row.seq === highest;
}

export function revisionLabelText(revision, t = key => key) {
  const row = normalizeRevision(revision);
  if (!row) return '';
  return row.label || fill(t('documentsRevisionNumber'), { seq: row.seq });
}

export function documentBadgeMarkup(document, ctx = {}) {
  const { t, esc } = context(ctx);
  const status = normalizeDocument(document)?.status ?? 'active';
  return `<span class="badge document-status document-status-${esc(status)}">${statusGlyphMarkup(status)}${esc(t(documentStatusKey(status)))}</span>`;
}

export function revisionBadgeMarkup(revision, ctx = {}) {
  const { t, esc } = context(ctx);
  const state = normalizeRevision(revision)?.state ?? 'draft';
  return `<span class="badge document-revision-state document-state-${esc(revisionTone(state))}">${statusGlyphMarkup(state)}${esc(t(revisionStateKey(state)))}</span>`;
}

// One list row: number, title, category, issuer, current revision and state,
// document status. Every user value is escaped, including the hostile ones, and
// every cell keeps its column label for the phone card layout.
export function documentRow(row, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const document = normalizeDocument(row);
  if (!document) return '';
  const current = document.currentRevision;
  const number = document.displayNumber || document.number || '';
  return `<tr class="document-row" data-document-id="${esc(document.id)}">
    <td data-label="${esc(t('documentsNumber'))}"><button type="button" data-command="document-open" data-id="${esc(document.id)}">${esc(number || '—')}</button></td>
    <td data-label="${esc(t('documentsTitleField'))}">${esc(document.title || '—')}</td>
    <td data-label="${esc(t('documentsCategory'))}">${esc(t(categoryLabelKey(document.category)))}</td>
    <td data-label="${esc(t('documentsIssuer'))}">${esc(document.issuer || '—')}</td>
    <td data-label="${esc(t('documentsCurrentRevision'))}">${current ? esc(revisionLabelText(current, t)) : `<span class="note">${esc(t('documentsNoCurrentRevision'))}</span>`}
      ${current ? revisionBadgeMarkup(current, ctx) : ''}</td>
    <td data-label="${esc(t('documentsStatus'))}">${documentBadgeMarkup(document, ctx)}${document.status === 'withdrawn' && document.withdrawnAt
      ? `<div class="note">${esc(formatDocumentDate(document.withdrawnAt, language))}</div>` : ''}</td>
  </tr>`;
}

export function documentListMarkup(rows, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const documents = Array.isArray(rows) ? rows.map(normalizeDocument).filter(Boolean) : [];
  if (!documents.length) {
    return `<div class="empty"><strong>${esc(t('documentsEmpty'))}</strong>${esc(t('documentsEmptyHint'))}</div>`;
  }
  // The server returns a bounded page (500). Say so instead of presenting a
  // partial register as complete.
  const limitNotice = documents.length >= DOCUMENT_LIST_LIMIT
    ? `<p class="note documents-limit" role="status">${esc(fill(t('documentsLimitNotice'), { count: DOCUMENT_LIST_LIMIT }))}</p>` : '';
  return `${limitNotice}<div class="table-scroll mobile-card-wrap"><table class="documents-table mobile-card-table">
    <thead><tr>
      <th scope="col">${esc(t('documentsNumber'))}</th>
      <th scope="col">${esc(t('documentsTitleField'))}</th>
      <th scope="col">${esc(t('documentsCategory'))}</th>
      <th scope="col">${esc(t('documentsIssuer'))}</th>
      <th scope="col">${esc(t('documentsCurrentRevision'))}</th>
      <th scope="col">${esc(t('documentsStatus'))}</th>
    </tr></thead>
    <tbody>${documents.map(document => documentRow(document, { t, esc, language, role: ctx.role, offline: ctx.offline })).join('')}</tbody>
  </table></div>`;
}

function fileCell(revision, ctx) {
  const { t, esc } = context(ctx);
  if (!revision.file) return `<span class="note">${esc(t('documentsNoFile'))}</span>`;
  return `<span class="documents-file">${esc(revision.file.filename || '—')}</span>`;
}

function uploadForm(revision, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="documents-inline-form" data-document-form="revision-upload"
    data-revision="${esc(revision.id)}" data-document="${esc(revision.documentId)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field"><span>${esc(t('documentsUploadFile'))}</span>
      <input type="file" name="file" required></label>
    <p class="note">${esc(t('documentsUploadHint'))}</p>
    <button type="submit">${esc(t('documentsUpload'))}</button>
  </form>`;
}

function issueForm(revision, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="documents-inline-form" data-document-form="issue"
    data-revision="${esc(revision.id)}" data-document="${esc(revision.documentId)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <label class="field"><span>${esc(t('documentsIssueNote'))} <small>(${esc(t('optional'))})</small></span>
      <input name="note" maxlength="2000"></label>
    <p class="note">${esc(t('documentsIssueHint'))}</p>
    <button type="submit" class="primary">${esc(t('documentsIssue'))}</button>
  </form>`;
}

// What a revision offers depends on its own state, not only on the role: an
// issued or superseded revision keeps its download and nothing else.
export function revisionActionsMarkup(row, document, ctx = {}) {
  const { t, esc, role, offline, control } = context(ctx);
  const revision = normalizeRevision(row);
  const parent = normalizeDocument(document);
  if (!revision) return '';
  const parts = [];
  if (revision.file) {
    parts.push(`<button type="button" class="documents-download" data-command="document-revision-download"
      data-revision="${esc(revision.id)}" data-filename="${esc(revision.file.filename || 'document')}">${esc(t('documentsDownload'))}</button>`);
  }
  // A withdrawn document keeps its revisions readable but accepts no write:
  // the server refuses with DOCUMENT_WITHDRAWN and the UI must not offer it.
  if (offline || parent?.status === 'withdrawn' || !canWrite(role, offline, control)) return parts.join(' ');
  if (canUploadRevision(revision)) parts.push(uploadForm(revision, ctx));
  if (canIssueRevision(revision, document)) parts.push(issueForm(revision, ctx));
  return parts.join(' ');
}

export function revisionRow(row, document, ctx = {}) {
  const { t, esc, language } = context(ctx);
  const revision = normalizeRevision(row);
  if (!revision) return '';
  return `<tr class="document-revision-row" data-revision-id="${esc(revision.id)}">
    <td>${esc(revision.seq)}</td>
    <td>${esc(revisionLabelText(revision, t))}</td>
    <td>${revisionBadgeMarkup(revision, ctx)}</td>
    <td>${esc(revision.issuedByName || '—')}</td>
    <td>${esc(formatDocumentDate(revision.issuedAt, language))}</td>
    <td>${fileCell(revision, ctx)}</td>
    <td class="documents-actions">${revisionActionsMarkup(revision, document, ctx)}</td>
  </tr>`;
}

export function documentCreateFormMarkup(ctx = {}) {
  const { t, esc } = context(ctx);
  const options = `<option value="">${esc(t('documentsCategoryChoose'))}</option>`
    + documentCategories.map(category =>
      `<option value="${esc(category)}">${esc(t(categoryLabelKey(category)))}</option>`).join('');
  return `<form id="document-create-form" data-document-form="create">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <div class="form-grid">
      <label class="field"><span>${esc(t('documentsNumber'))}</span>
        <input name="number" required maxlength="120" autocomplete="off"></label>
      <label class="field"><span>${esc(t('documentsTitleField'))}</span>
        <input name="title" required maxlength="300"></label>
      <label class="field"><span>${esc(t('documentsCategory'))}</span>
        <select name="category" required>${options}</select></label>
      <label class="field"><span>${esc(t('documentsIssuer'))}</span>
        <input name="issuer" required maxlength="200"></label>
    </div>
    <div class="form-actions"><button type="button" data-command="close-modal">${esc(t('cancel'))}</button>
      <button type="submit" class="primary">${esc(t('save'))}</button></div>
  </form>`;
}

function revisionForm(document, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="documents-form" data-document-form="revision" data-document="${esc(document.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t('documentsAddRevision'))}</h4>
    <div class="form-grid">
      <label class="field"><span>${esc(t('documentsRevisionLabel'))} <small>(${esc(t('optional'))})</small></span>
        <input name="label" maxlength="60"></label>
      <label class="field"><span>${esc(t('documentsRevisionTitle'))} <small>(${esc(t('optional'))})</small></span>
        <input name="title" maxlength="300"></label>
      <label class="field full"><span>${esc(t('documentsRevisionNote'))} <small>(${esc(t('optional'))})</small></span>
        <textarea name="note" rows="2" maxlength="2000"></textarea></label>
    </div>
    <div class="form-actions"><button type="submit" class="primary">${esc(t('documentsAddRevision'))}</button></div>
  </form>`;
}

function withdrawForm(document, ctx) {
  const { t, esc } = context(ctx);
  return `<form class="documents-form documents-withdraw-form" data-document-form="withdraw" data-document="${esc(document.id)}">
    <div class="form-error" role="alert" tabindex="-1" hidden></div>
    <h4>${esc(t('documentsWithdraw'))}</h4>
    <p class="note">${esc(t('documentsWithdrawConfirm'))}</p>
    <label class="field"><span>${esc(t('documentsWithdrawnReason'))}</span>
      <textarea name="reason" rows="2" minlength="3" maxlength="2000" required></textarea></label>
    <p class="note">${esc(t('documentsWithdrawHint'))}</p>
    <div class="form-actions"><button type="submit" class="danger">${esc(t('documentsWithdraw'))}</button></div>
  </form>`;
}

// The modal body for one document. The revision list is newest first; the
// server returns it oldest first, the register reads the other way.
export function documentDetailMarkup(row, ctx = {}) {
  const { t, esc, language, role, offline, control } = context(ctx);
  const document = normalizeDocument(row);
  if (!document) return '';
  const writer = canWrite(role, offline, control);
  const parts = [`<section class="documents-detail" data-document-id="${esc(document.id)}">`];
  parts.push(`<dl class="detail-grid documents-meta">
    <div><dt>${esc(t('documentsNumber'))}</dt><dd>${esc(document.displayNumber || document.number || '—')}</dd></div>
    <div><dt>${esc(t('documentsCategory'))}</dt><dd>${esc(t(categoryLabelKey(document.category)))}</dd></div>
    <div><dt>${esc(t('documentsIssuer'))}</dt><dd>${esc(document.issuer || '—')}</dd></div>
    <div><dt>${esc(t('documentsStatus'))}</dt><dd>${documentBadgeMarkup(document, ctx)}</dd></div>
  </dl>`);
  if (document.status === 'withdrawn') {
    parts.push(`<p class="note" role="note">${esc(t('documentsStatusWithdrawn'))}
      ${document.withdrawnAt ? `· ${esc(t('documentsWithdrawnAt'))} ${esc(formatDocumentDate(document.withdrawnAt, language))}` : ''}
      ${document.withdrawnReason ? `· ${esc(document.withdrawnReason)}` : ''}</p>`);
  }
  parts.push(`<h3>${esc(t('documentsRevisions'))}</h3>`);
  const revisions = [...document.revisions].sort((left, right) => right.seq - left.seq);
  if (!revisions.length) {
    parts.push(`<p class="note">${esc(t('documentsNoRevisions'))}</p>`);
  } else {
    parts.push(`<div class="table-scroll"><table class="documents-revisions-table">
      <thead><tr>
        <th scope="col">${esc(t('documentsRevisionSeq'))}</th>
        <th scope="col">${esc(t('documentsRevisionLabel'))}</th>
        <th scope="col">${esc(t('documentsRevisionState'))}</th>
        <th scope="col">${esc(t('documentsIssuedBy'))}</th>
        <th scope="col">${esc(t('documentsIssuedAt'))}</th>
        <th scope="col">${esc(t('documentsFile'))}</th>
        <th scope="col">${esc(t('documentsActions'))}</th>
      </tr></thead>
      <tbody>${revisions.map(revision => revisionRow(revision, document, ctx)).join('')}</tbody>
    </table></div>`);
  }
  if (writer && document.status !== 'withdrawn') {
    parts.push(revisionForm(document, ctx));
    parts.push(withdrawForm(document, ctx));
  }
  parts.push('</section>');
  return parts.join('');
}
