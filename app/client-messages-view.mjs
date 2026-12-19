// The client-message screen: list, composer, review actions and the delivery
// outcome. The view owns its container and repaints itself; the rules live in
// client-messages-ui.mjs and the server owns the state machine, so a button
// here never offers something the API would refuse.
import {
  MAX_RECIPIENTS, REJECT_NOTE_MIN, messageActions, messageSummaryKey, parseRecipients,
} from './client-messages-ui.mjs';

const mounted = new WeakMap();
const WRITE_ROLES = ['owner', 'editor'];
// The stored state and the delivery summary reuse the badges the rest of the
// application already styles: no new colour vocabulary is introduced here.
const STATE_KEYS = {
  draft: 'clientStateDraft', in_review: 'clientStateInReview', approved: 'clientStateApproved',
  rejected: 'clientStateRejected', cancelled: 'clientStateCancelled',
};
const STATE_CLASSES = { draft: 'open', in_review: 'approved', approved: 'closed', rejected: 'rejected', cancelled: 'retired' };
const SUMMARY_KEYS = {
  accepted: 'clientSummaryAccepted', partial: 'clientSummaryPartial', unknown: 'clientSummaryUnknown',
  rejected: 'clientSummaryRejected', unsent: 'clientSummaryUnsent', stuck: 'clientSummaryStuck',
};
const DELIVERY_KEYS = {
  accepted: 'clientDeliveryAccepted', rejected: 'clientDeliveryRejected',
  unknown: 'clientDeliveryUnknown', pending: 'clientDeliveryPending',
};
const DELIVERY_CLASSES = { accepted: 'closed', rejected: 'rejected', unknown: 'maintenance' };
const ERROR_KEYS = {
  CLIENT_MESSAGE_LOCKED: 'clientMessageLocked', CLIENT_MESSAGE_TRANSITION: 'clientMessageTransition',
  CLIENT_MESSAGE_NOT_APPROVED: 'clientMessageNotApproved', CLIENT_MESSAGE_ALREADY_SENT: 'clientMessageAlreadySent',
  CLIENT_MESSAGE_DELIVERY_CONFLICT: 'clientMessageDeliveryConflict', MESSAGE_NOT_FOUND: 'clientMessageNotFound',
  CLIENT_MESSAGE_DELIVERY_UNKNOWN: 'clientMessageDeliveryUnknown',
  CLIENT_MESSAGE_DELIVERY_NOT_STUCK: 'clientMessageDeliveryNotStuck',
  MESSAGE_CONFLICT: 'clientMessageConflict', MAIL_NOT_CONFIGURED: 'mailUnavailable', MAIL_UNAVAILABLE: 'mailUnavailable',
};
const TRANSITIONS = { submit: 'in_review', approve: 'approved', rework: 'draft', cancel: 'cancelled' };
const TRANSITION_TOASTS = {
  submit: 'clientMessageSubmitted', approve: 'clientMessageApproved',
  rework: 'clientMessageUpdated', cancel: 'clientMessageCancelled',
};

const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
// Placeholders stay visible when a value is missing, exactly as the server
// renders its own templates: a missing value is a visible defect, not an empty line.
const fill = (text, values) => String(text ?? '').replace(/\{([a-zA-Z0-9_]+)\}/g,
  (placeholder, key) => Object.hasOwn(values, key) ? String(values[key]) : placeholder);

function dateText(value, language) {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return String(value);
  return new Intl.DateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB',
    { dateStyle: 'medium', timeStyle: 'short' }).format(parsed);
}

export function mountClientMessages(root, {
  api, siteId, userId = '', siteCode = '', siteName = '', role, language = 'it', offline = false,
  t, errorMessage = error => error?.message || 'error', toast = () => {},
  showModal = null, closeModal = null,
}) {
  const previous = mounted.get(root);
  previous?.abort?.();
  const controller = new AbortController();
  const signal = controller.signal;
  mounted.set(root, { abort: () => { controller.abort(); root.clientMessagesDirty = false; root.clientMessagesScope = ''; } });
  root.innerHTML = '<div data-client-messages></div>';
  const container = root.firstElementChild;
  const alive = () => !signal.aborted && root.isConnected && container.isConnected;

  const canWrite = WRITE_ROLES.includes(role);
  let messages = null;
  let templates = [];
  let error = null;
  let detailId = '';
  let detail = null;
  let detailError = null;
  let detailPending = false;
  let editing = null;
  let busy = false;
  let generation = 0;

  // A background reload replaces this screen (the application repaints on
  // visibility change), which would take an unsaved message with it. The draft is
  // kept per site for the life of the tab and restored on mount; it is dropped the
  // moment the message is saved or the user cancels.
  // A composer that holds unsaved text marks the screen dirty; the application
  // asks before replacing the screen, so a background refresh does not throw the
  // text away. Keeping the mount alive is simpler and safer than persisting a
  // draft and reconciling it afterwards: no storage, no restore, no second save.
  // The marker names whose composer it is. A different user, or the same user on a
  // different site, is a different screen even when the view name has not changed.
  const setDirty = value => {
    root.clientMessagesDirty = Boolean(value);
    root.clientMessagesScope = value ? `${userId || 'anonymous'}:${siteId}` : '';
  };
  const isDirty = () => Boolean(root.clientMessagesDirty);
  const composerDirty = () => Boolean(editing) && isDirty();

  // The delivery endpoint is the authoritative per-recipient view; the list row
  // is the fallback while the detail is still loading.
  const messageById = id => (detail?.message?.id === id ? detail.message : null)
    ?? (messages ?? []).find(row => row.id === id) ?? null;
  const clientError = error => (ERROR_KEYS[error?.code] ? t(ERROR_KEYS[error.code]) : errorMessage(error));
  const countLabel = count => count === 1 ? t('clientMessageRecipientOne')
    : fill(t('clientMessageRecipientCount'), { count });
  const listButton = (label, attributes, css = '') =>
    `<button type="button" class="${css}" ${attributes}>${esc(label)}</button>`;

  function stateBadge(value) {
    return `<span class="badge core-status core-status-${esc(STATE_CLASSES[value] || 'open')}">${esc(t(STATE_KEYS[value] || 'coreUnknown'))}</span>`;
  }
  function summaryBadge(key) {
    return `<span class="badge">${esc(t(SUMMARY_KEYS[key] || 'clientSummaryUnsent'))}</span>`;
  }
  function deliveryBadge(value) {
    const key = value && Object.hasOwn(DELIVERY_KEYS, value) ? value : 'pending';
    return `<span class="badge core-status core-status-${esc(DELIVERY_CLASSES[key] || 'open')}">${esc(t(DELIVERY_KEYS[key]))}</span>`;
  }
  function templateLabel(row) {
    const key = `clientMessageTemplate_${row.code}`;
    const label = t(key);
    return `${label === key ? row.code : label} · ${t(row.locale === 'en' ? 'clientMessageLocaleEn' : 'clientMessageLocaleIt')}`;
  }
  function headingView(actionHtml = '') {
    const newButton = canWrite && !offline && !editing
      ? listButton(t('clientMessageNew'), 'data-client="new"', 'primary') : '';
    return `<div class="page-heading"><div><div class="eyebrow">${esc(siteCode)}${
      siteName ? `<span class="eyebrow-site-name"> · ${esc(siteName)}</span>` : ''}</div><h1>${esc(t('clientMessages'))}</h1>
      <p>${esc(t('clientMessagesSub'))}</p></div><div class="heading-actions">${actionHtml}${newButton}</div></div>`;
  }
  function backButton() {
    return listButton(t('clientMessageBack'), 'data-client="back"');
  }

  function field(labelKey, name, value = '', { type = 'text', required = false, full = false, max = 2000, hint = '', options = null } = {}) {
    const id = `client-field-${name}`;
    const attrs = `name="${name}" id="${id}"${required ? ' required' : ''}${hint ? ` aria-describedby="${id}-hint"` : ''}`;
    const control = options !== null ? `<select ${attrs}>${options}</select>`
      : type === 'textarea' ? `<textarea ${attrs} maxlength="${max}">${esc(value)}</textarea>`
        : `<input ${attrs} type="${type}" value="${esc(value)}" maxlength="${max}">`;
    const hintText = hint ? `<small id="${id}-hint">${esc(hint)}</small>` : '';
    return `<label class="field ${full ? 'full' : ''}" for="${id}"><span>${esc(t(labelKey))}${required ? ' *' : ` <small>(${esc(t('optional'))})</small>`}</span>${control}${hintText}</label>`;
  }

  function composeView() {
    const draft = editing ?? { id: '', subject: '', body: '', locale: 'it', activityRef: '', recipients: '' };
    const templateOptions = `<option value="">${esc(t('clientMessageTemplateNone'))}</option>`
      + templates.map((row, index) => `<option value="${index}">${esc(templateLabel(row))}</option>`).join('');
    const localeOptions = [['it', t('clientMessageLocaleIt')], ['en', t('clientMessageLocaleEn')]]
      .map(([value, label]) => `<option value="${value}" ${draft.locale === value ? 'selected' : ''}>${esc(label)}</option>`).join('');
    return `<section class="panel section-gap"><div class="panel-body">
      <form id="client-message-form">
        <div class="form-error" role="alert" tabindex="-1" hidden></div>
        <div class="form-grid">
          ${field('clientMessageTemplate', 'template', '', { options: templateOptions })}
          ${field('clientMessageLocale', 'locale', draft.locale, { options: localeOptions })}
          ${field('clientMessageSubject', 'subject', draft.subject, { required: true, max: 200, full: true })}
          ${field('clientMessageBody', 'body', draft.body, { type: 'textarea', required: true, max: 20000, full: true })}
          ${field('clientMessageActivityRef', 'activityRef', draft.activityRef, { max: 120, hint: t('clientMessageActivityRefHint'), full: true })}
          <label class="field full" for="client-field-recipients"><span>${esc(t('clientMessageRecipients'))} *</span>
            <textarea name="recipients" id="client-field-recipients" required maxlength="20000" aria-describedby="client-field-recipients-hint" aria-invalid="false">${esc(draft.recipients)}</textarea>
            <small id="client-field-recipients-hint">${esc(fill(t('clientMessageRecipientsHint'), { limit: MAX_RECIPIENTS }))}</small>
            <small class="date-error" data-client-recipients-error role="alert"></small>
          </label>
        </div>
        <div class="form-actions">${listButton(t('cancel'), 'data-client="cancel-edit"')}
          <button type="submit" class="primary">${esc(t(draft.id ? 'clientMessageSaveChanges' : 'clientMessageCreate'))}</button></div>
      </form></div></section>`;
  }

  function listView() {
    let html = headingView();
    if (error) {
      return html + `<p role="alert">${esc(errorMessage(error))}</p>${listButton(t('retry'), 'data-client="retry"')}`;
    }
    // The composer shows even before the list arrives: a new message does not need
    // the list, and hiding it behind a loading line would leave New with no effect.
    if (editing) html += composeView();
    if (messages === null) return html + `<p role="status">${esc(t('loading'))}</p>`;
    if (!messages.length) {
      return html + `<div class="empty"><strong>${esc(t('clientMessageEmpty'))}</strong>${esc(t('clientMessageEmptyHint'))}</div>`;
    }
    const rows = messages.map(row => {
      const count = Array.isArray(row.recipients) ? row.recipients.length : 0;
      const delivery = row.delivery_state && row.delivery_state !== 'unsent'
        ? summaryBadge(messageSummaryKey(row)) : '—';
      return `<tr><td data-label="${esc(t('clientMessageSubject'))}"><button type="button" class="text-button" data-client="open" data-id="${esc(row.id)}">${esc(row.subject)}</button></td>
        <td data-label="${esc(t('status'))}">${stateBadge(row.state)}</td>
        <td data-label="${esc(t('clientMessageRecipients'))}">${esc(countLabel(count))}</td>
        <td data-label="${esc(t('clientMessageCreatedOn'))}">${esc(dateText(row.created_at, language))}</td>
        <td data-label="${esc(t('clientMessageDelivery'))}">${delivery}</td></tr>`;
    }).join('');
    return html + `<div class="core-table-wrap"><table class="core-table"><thead><tr>${
      ['clientMessageSubject', 'status', 'clientMessageRecipients', 'clientMessageCreatedOn', 'clientMessageDelivery']
        .map(key => `<th scope="col">${esc(t(key))}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function actionButtons(message) {
    return messageActions(message, role).map(action => {
      const css = action.id === 'send' || action.id === 'retry' || action.id === 'closeStuck'
        ? 'primary' : action.id === 'delete' ? 'danger' : '';
      return listButton(t(action.labelKey), `data-client="action" data-id="${esc(message.id)}" data-action="${esc(action.id)}"`, css);
    }).join('');
  }

  // The stable code the server records, never a transport message. A known code
  // gets a readable label; anything else stays visible as written.
  function deliveryErrorText(code) {
    if (!code) return '';
    const key = `clientDeliveryError${code}`;
    const label = t(key);
    return label === key ? code : label;
  }

  function recipientsView(message) {
    const rows = Array.isArray(message.recipients) ? message.recipients : [];
    if (!rows.length) return `<p class="note">${esc(t('coreUnknown'))}</p>`;
    return `<ul>${rows.map(row => {
      // Only a refused address carries a reason and a count: an accepted one has
      // nothing to explain, and an unproven one is explained by the message-level
      // note below rather than by a retry.
      const detail = row.delivery_state === 'rejected'
        ? `<div class="note">${esc(fill(t('clientDeliveryError'), { code: deliveryErrorText(row.last_delivery_error) }))}
          · ${esc(fill(t('clientDeliveryAttempts'), { count: Number(row.delivery_attempts ?? 0) }))}</div>`
        : '';
      return `<li>${esc(row.email)}${row.name ? ` · ${esc(row.name)}` : ''}${
        row.delivery_state ? ` ${deliveryBadge(row.delivery_state)}` : ''}${detail}</li>`;
    }).join('')}</ul>`;
  }

  function historyView(events) {
    if (!Array.isArray(events) || !events.length) return `<p class="note">${esc(t('clientMessageHistoryEmpty'))}</p>`;
    return `<div class="timeline"><h3>${esc(t('clientMessageHistory'))}</h3>${events.map(event => `<div class="event">
      <strong>${esc(t(STATE_KEYS[event.to_state] || 'coreUnknown'))}</strong>
      <div class="event-meta">${esc(dateText(event.at, language))}${event.actor_name ? ` · ${esc(event.actor_name)}` : ''}</div>
      ${event.note ? `<p>${esc(event.note)}</p>` : ''}</div>`).join('')}</div>`;
  }

  function detailView() {
    const message = messageById(detailId);
    if (!message) {
      return headingView(error ? listButton(t('retry'), 'data-client="retry"') : backButton())
        + (error ? `<p role="alert">${esc(errorMessage(error))}</p>` : `<p role="status">${esc(t('loading'))}</p>`);
    }
    const summary = messageSummaryKey(message, message.recipients);
    let html = headingView(backButton());
    if (detailError) html += `<p role="alert">${esc(clientError(detailError))}</p>`;
    html += `<section class="panel panel-body"><h2>${esc(message.subject)}</h2>${stateBadge(message.state)}
      <dl class="detail-grid">
        <div><dt>${esc(t('clientMessageCreatedOn'))}</dt><dd>${esc(dateText(message.created_at, language))}</dd></div>
        <div><dt>${esc(t('clientMessageRecipients'))}</dt><dd>${esc(countLabel(Array.isArray(message.recipients) ? message.recipients.length : 0))}</dd></div>
        <div><dt>${esc(t('clientMessageDelivery'))}</dt><dd>${summaryBadge(summary)}</dd></div>
        ${message.sent_at ? `<div><dt>${esc(t('clientMessageSentOn'))}</dt><dd>${esc(dateText(message.sent_at, language))}</dd></div>` : ''}
        ${message.activity_ref ? `<div><dt>${esc(t('clientMessageActivityRef'))}</dt><dd>${esc(message.activity_ref)}</dd></div>` : ''}
      </dl>
      <p class="prewrap">${esc(message.body)}</p>
      ${detailPending ? `<p role="status">${esc(t('loading'))}</p>` : ''}
      ${message.delivery_state === 'unknown'
        ? `<p class="note">${esc(t('clientDeliveryUnknownHint'))}</p>` : ''}
      ${message.stuck_sending
        ? `<p class="note">${esc(t('clientDeliveryStuckHint'))}</p>` : ''}
      <h3>${esc(t('clientMessageRecipients'))}</h3>${recipientsView(message)}
      <div class="detail-actions">${actionButtons(message)}</div>
      ${detailPending ? '' : historyView(detail?.events)}</section>`;
    return html;
  }

  function paint() {
    if (!alive()) return;
    if (offline) {
      container.innerHTML = headingView() + `<div class="empty"><strong>${esc(t('clientMessageOffline'))}</strong></div>`;
      return;
    }
    container.innerHTML = detailId ? detailView() : listView();
  }

  async function loadDetail(ticket) {
    const [deliveries, events] = await Promise.allSettled([
      api.listClientMessageDeliveries(siteId, detailId),
      api.listClientMessageEvents(siteId, detailId),
    ]);
    if (!alive() || ticket !== generation) return;
    if (deliveries.status === 'fulfilled') {
      detail = { message: deliveries.value, events: events.status === 'fulfilled' && Array.isArray(events.value) ? events.value : [] };
      detailError = null;
    } else {
      detail = null;
      detailError = deliveries.reason;
    }
  }

  async function refresh(toastKey) {
    if (toastKey) toast(t(toastKey));
    const ticket = ++generation;
    try {
      const rows = await api.listClientMessages(siteId);
      if (!alive() || ticket !== generation) return;
      messages = Array.isArray(rows) ? rows : [];
      error = null;
      if (detailId && !messages.some(row => row.id === detailId)) {
        detailId = ''; detail = null; detailError = null;
      } else if (detailId) {
        await loadDetail(ticket);
      }
    } catch (caught) {
      if (!alive() || ticket !== generation) return;
      error = caught;
      messages = null;
    }
    // A response that lands while the composer is open updates the data but does
    // not repaint: the form holds what the user typed. Bumping the generation here
    // instead would also cancel init(), and a half-initialised screen has no
    // controls to come back from.
    if (alive() && ticket === generation) { detailPending = false; if (!editing) paint(); }
  }

  async function init() {
    const ticket = ++generation;
    try {
      const [list, templateList] = await Promise.all([
        api.listClientMessages(siteId), api.listClientMessageTemplates(siteId),
      ]);
      if (!alive() || ticket !== generation) return;
      messages = Array.isArray(list) ? list : [];
      templates = Array.isArray(templateList) ? templateList : [];
      error = null;
    } catch (caught) {
      if (!alive() || ticket !== generation) return;
      messages = null;
      error = caught;
    }
    if (alive() && ticket === generation && !editing) paint();
  }

  function startEdit(message) {
    if (!canWrite) return;
    setDirty(false);
    detailId = ''; detail = null; detailError = null;
    editing = message ? {
      id: message.id, subject: message.subject ?? '', body: message.body ?? '',
      locale: message.locale === 'en' ? 'en' : 'it', activityRef: message.activity_ref ?? '',
      recipients: (message.recipients ?? []).map(row => row.email).join('\n'),
      // The revision the editor opened, and the rows behind it: the save pins the
      // first and reuses the names and kinds of the second.
      version: message.version,
      existingRecipients: message.recipients ?? [],
    } : { id: '', subject: '', body: '', locale: 'it', activityRef: '', recipients: '', version: undefined, existingRecipients: [] };
    paint();
    const subject = container.querySelector('#client-message-form [name=subject]');
    subject?.focus();
  }

  function formError(form, message) {
    const target = form.querySelector('.form-error');
    if (!target) return;
    target.textContent = message;
    target.hidden = false;
    target.focus();
  }

  async function submitCompose(form) {
    const data = Object.fromEntries(new FormData(form));
    const parsed = parseRecipients(data.recipients, editing?.existingRecipients ?? []);
    const errors = [...parsed.errors];
    if (!parsed.recipients.length && !errors.length) errors.push({ code: 'required' });
    const area = form.querySelector('[data-client-recipients-error]');
    const textarea = form.elements.recipients;
    if (errors.length) {
      area.textContent = errors.map(error => error.code === 'too_many'
        ? fill(t('clientRecipientTooMany'), { limit: error.limit ?? MAX_RECIPIENTS })
        : error.code === 'required' ? t('clientMessageRecipientsRequired')
          : fill(t('clientRecipientInvalid'), { value: error.value })).join(' ');
      textarea.setAttribute('aria-invalid', 'true');
      textarea.focus();
      return;
    }
    area.textContent = '';
    textarea.setAttribute('aria-invalid', 'false');
    const input = {
      subject: data.subject, body: data.body, locale: data.locale === 'en' ? 'en' : 'it',
      activityRef: data.activityRef ?? '', recipients: parsed.recipients,
      // Only on update: a save names the revision it was composed against, so two
      // editors on the same draft cannot silently overwrite each other.
      ...(editing?.version !== undefined && { version: editing.version }),
    };
    const editingId = editing?.id;
    // The composer that started this save. If the user cancels and opens another
    // one while the request is in flight, completion must not clear that one or
    // repaint over it.
    const composer = editing;
    const submit = form.querySelector('[type=submit]');
    if (submit) submit.disabled = true;
    try {
      if (editingId) await api.updateClientMessage(siteId, editingId, input);
      else await api.createClientMessage(siteId, input);
      // A replaced mount is aborted; its late completion must not touch the screen
      // that took its place, which shares the same root.
      if (!alive() || editing !== composer) return;
      editing = null;
      setDirty(false);
        await refresh(editingId ? 'clientMessageUpdated' : 'clientMessageCreated');
    } catch (caught) {
      formError(form, clientError(caught));
      if (submit && form.isConnected) submit.disabled = false;
    }
  }

  async function runAction(message, action) {
    if (!message || busy) return;
    if (action === 'edit') { startEdit(message); return; }
    if (action === 'reject') { openRejectDialog(message); return; }
    if (action === 'delete') { openDeleteDialog(message); return; }
    if (action === 'send') { await sendMessage(message); return; }
    if (action === 'retry') { await retryMessage(message); return; }
    if (action === 'closeStuck') { await closeStuckMessage(message); return; }
    const to = TRANSITIONS[action];
    if (!to) return;
    busy = true;
    try {
      await api.transitionClientMessage(siteId, message.id, { to, version: message.version });
      await refresh(TRANSITION_TOASTS[action]);
    } catch (caught) {
      toast(clientError(caught));
    } finally {
      busy = false;
    }
  }

  async function sendMessage(message) {
    busy = true;
    try {
      const sent = await api.sendClientMessage(siteId, message.id, { version: message.version });
      // The transport may have refused every address: the summary says so, and
      // the recipient rows keep which addresses were accepted.
      detail = { message: sent, events: detail?.events ?? [] };
      const summary = messageSummaryKey(sent, sent.recipients);
      toast(summary === 'accepted' ? t('clientMessageSent') : t(SUMMARY_KEYS[summary]));
      await refresh();
    } catch (caught) {
      toast(clientError(caught));
      await refresh();
    } finally {
      busy = false;
    }
  }

  // An explicit retry, never automatic: the server resends only the addresses
  // whose last outcome was rejected, and recomputes the summary over all of them.
  // An unknown outcome has no retry button: the server would refuse it anyway.
  async function retryMessage(message) {
    busy = true;
    try {
      const retried = await api.retryClientMessage(siteId, message.id, { version: message.version });
      detail = { message: retried, events: detail?.events ?? [] };
      const summary = messageSummaryKey(retried, retried.recipients);
      toast(summary === 'accepted' ? t('clientMessageSent') : t(SUMMARY_KEYS[summary]));
      await refresh();
    } catch (caught) {
      toast(clientError(caught));
      await refresh();
    } finally {
      busy = false;
    }
  }

  // Explicit recovery of a delivery stuck in sending. It closes the outcome as
  // unverifiable and never resends: an interrupted attempt may have reached the
  // transport. The server refuses it unless the row is still stuck.
  async function closeStuckMessage(message) {
    busy = true;
    try {
      const closed = await api.closeStuckClientMessage(siteId, message.id);
      detail = { message: closed, events: detail?.events ?? [] };
      toast(t('clientMessageStuckClosed'));
      await refresh();
    } catch (caught) {
      toast(clientError(caught));
      await refresh();
    } finally {
      busy = false;
    }
  }

  function openDialog(titleKey, content) {
    if (typeof showModal !== 'function') return;
    showModal(t(titleKey), content);
  }

  function openRejectDialog(message) {
    openDialog('clientMessageRejectTitle', `<form id="client-message-reject-form">
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <label class="field" for="client-reject-note"><span>${esc(t('clientMessageRejectNote'))} *</span>
        <textarea id="client-reject-note" name="note" required minlength="${REJECT_NOTE_MIN}" maxlength="2000"></textarea>
        <small>${esc(fill(t('clientMessageRejectNoteHint'), { min: REJECT_NOTE_MIN }))}</small></label>
      <div class="form-actions">${listButton(t('cancel'), 'data-command="close-modal"')}
        <button type="submit" class="danger">${esc(t('clientActionReject'))}</button></div></form>`);
    const form = document.querySelector('#modal-content #client-message-reject-form');
    if (!form) return;
    form.elements.note.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const note = String(new FormData(form).get('note') ?? '').trim();
      if (note.length < REJECT_NOTE_MIN) {
        formError(form, fill(t('clientMessageRejectNoteHint'), { min: REJECT_NOTE_MIN }));
        return;
      }
      const submit = form.querySelector('[type=submit]');
      if (submit) submit.disabled = true;
      try {
        await api.transitionClientMessage(siteId, message.id, { to: 'rejected', note, version: message.version });
        closeModal?.();
        await refresh('clientMessageRejected');
      } catch (caught) {
        formError(form, clientError(caught));
        if (submit) submit.disabled = false;
      }
    });
  }

  function openDeleteDialog(message) {
    openDialog('clientMessageDeleteTitle', `<form id="client-message-delete-form">
      <div class="form-error" role="alert" tabindex="-1" hidden></div>
      <p>${esc(t('clientMessageDeleteConfirm'))}</p><p><strong>${esc(message.subject)}</strong></p>
      <div class="form-actions">${listButton(t('cancel'), 'data-command="close-modal"')}
        <button type="submit" class="danger">${esc(t('clientActionDelete'))}</button></div></form>`);
    const form = document.querySelector('#modal-content #client-message-delete-form');
    if (!form) return;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const submit = form.querySelector('[type=submit]');
      if (submit) submit.disabled = true;
      try {
        await api.deleteClientMessage(siteId, message.id);
        if (detailId === message.id) { detailId = ''; detail = null; detailError = null; }
        closeModal?.();
        await refresh('clientMessageDeleted');
      } catch (caught) {
        formError(form, clientError(caught));
        if (submit) submit.disabled = false;
      }
    });
  }

  container.addEventListener('click', event => {
    const target = event.target.closest('[data-client]');
    if (!target || !container.contains(target)) return;
    const id = target.dataset.id ?? '';
    switch (target.dataset.client) {
      case 'new': startEdit(null); break;
      case 'cancel-edit': editing = null; setDirty(false); paint(); break;
      case 'open':
        if (!id) return;
        detailId = id; detail = null; detailError = null; detailPending = true;
        editing = null; paint(); void refresh();
        break;
      case 'back': detailId = ''; detail = null; detailError = null; paint(); break;
      case 'retry': if (detailId) { detailPending = true; paint(); void refresh(); } else void init(); break;
      case 'action': void runAction(messageById(id), target.dataset.action ?? ''); break;
      default: break;
    }
  }, { signal });

  container.addEventListener('change', event => {
    if (!event.target.matches('#client-message-form select[name=template]')) return;
    const select = event.target;
    // The "no template" entry carries an empty value, and Number('') is 0: without
    // this guard, deselecting the template would silently re-apply the first one
    // over whatever the user had written.
    if (select.value === '') return;
    const index = Number(select.value);
    const template = Number.isInteger(index) && index >= 0 ? templates[index] : null;
    const form = select.closest('form');
    if (!template || !form) return;
    form.elements.subject.value = template.subject ?? '';
    form.elements.body.value = template.body ?? '';
    if (template.locale === 'it' || template.locale === 'en') form.elements.locale.value = template.locale;
    // Assigning values does not fire an input event; the composer is dirty all the
    // same, so a background refresh must not replace it.
    setDirty(true);
  }, { signal });

  container.addEventListener('input', event => {
    if (!editing || !event.target.closest('#client-message-form')) return;
    setDirty(true);
  }, { signal });

  container.addEventListener('submit', event => {
    const form = event.target.closest('#client-message-form');
    if (!form) return;
    event.preventDefault();
    void submitCompose(form);
  }, { signal });

  setDirty(false);
  paint();
  if (!offline) void init();
}
