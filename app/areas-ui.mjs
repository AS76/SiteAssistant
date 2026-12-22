// C-11: the field view of the handover areas. It shows the effective state the
// server computed for each area, the recorded perimeter and — only to the roles
// the server authorises — the conditions and the reasons of a suspension or a
// revocation. Nothing here is a second resolver: the four displayed states are a
// grouping of the C-09 state, and the reason is displayed next to it, so an
// expired or revoked release is never presented as usable.
const mounted = new WeakMap();
const kindKeys = { place: 'handoverRefPlace', asset: 'handoverRefAsset', document: 'handoverRefDocument', evidence: 'handoverRefEvidence' };
const stateKeys = {
  not_released: 'areaStateNotReleased',
  released_with_restrictions: 'areaStateRestricted',
  suspended_or_expired: 'areaStateSuspendedOrExpired',
  released_for_defined_use: 'areaStateDefinedUse',
};
const reasonKeys = {
  no_decision: 'areaReasonNoDecision',
  decision_not_released: 'areaReasonDecisionNotReleased',
  expired: 'areaReasonExpired',
  suspended: 'areaReasonSuspended',
  revoked: 'areaReasonRevoked',
  unverifiable: 'areaReasonUnverifiable',
  outside_perimeter: 'areaReasonOutsidePerimeter',
  revision_without_area: 'areaReasonRevisionWithoutArea',
  perimeter: 'areaReasonPerimeter',
  declared_use: 'areaReasonDeclaredUse',
};
const basisKeys = {
  revision_not_current: 'stateBasisRevisionNotCurrent',
  content_changed: 'stateBasisContentChanged',
  revision_missing: 'stateBasisRevisionMissing',
  validity_unreadable: 'stateBasisValidityUnreadable',
};
const eventKeys = { suspension: 'stateEventSuspension', revocation: 'stateEventRevocation' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

// Instants are shown in UTC, as recorded: the calendar day of a validity and the
// instant it expires are different facts and are never merged into one.
function instantLabel(value) {
  if (!value) return '—';
  return `${esc(String(value).replace('T', ' ').slice(0, 19))} UTC`;
}

function validityText(validity, timeZone, t) {
  if (!validity) return esc(t('releaseValidityNone'));
  const day = validity.indefinite ? esc(t('releaseValidityIndefinite')) : esc(String(validity.until ?? ''));
  return timeZone ? `${day} · ${esc(timeZone)}` : day;
}

const fill = (template, values) => String(template).replace(/\{(\w+)\}/g,
  (match, key) => values[key] ?? match);
const countValue = value => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

// Punch counts are operational leftovers, not a release state. Missing fields
// are rendered as zero/false so an older payload never invents a block.
function punchBlock(area, t, punchCreate) {
  const punch = area?.punch && typeof area.punch === 'object' ? area.punch : {};
  const open = countValue(punch.open);
  const blockingOpen = countValue(punch.blocking_open);
  const bySeverity = punch.by_severity && typeof punch.by_severity === 'object' ? punch.by_severity : {};
  const blocking = countValue(bySeverity.blocking);
  const major = countValue(bySeverity.major);
  const minor = countValue(bySeverity.minor);
  const blocked = area?.blocked_by_punch === true
    ? `<p class="area-punch-blocked"><span class="badge" data-area-blocked-by-punch>${esc(t('areaBlockedByPunch'))}</span></p>`
    : '';
  const line = open > 0
    ? fill(t('areaPunchCounts'), { open, blocking_open: blockingOpen, blocking, major, minor })
    : t('areaNoPunch');
  const canCreate = punchCreate === true && ['place', 'asset'].includes(area?.kind);
  const create = canCreate
    ? `<p class="area-punch-actions"><button type="button" data-command="punch-new" data-punch-kind="${esc(area.kind)}" data-punch-ref="${esc(area.ref_id)}">${esc(t('areaPunchCreate'))}</button></p>`
    : '';
  return `${blocked}<p class="note area-punch" data-area-punch="open:blocking">${esc(line)}</p>${create}`;
}

function usersText(users, t) {
  const rows = Array.isArray(users) ? users : [];
  if (!rows.length) return '—';
  return rows.map(entry => entry.role
    ? esc(t(`responsibleRole_${entry.role}`))
    : `<code>${esc(entry.userId)}</code>`).join(', ');
}

function residualText(actions, t) {
  const rows = Array.isArray(actions) ? actions : [];
  if (!rows.length) return '—';
  return rows.map(row => `${esc(row.action)} — ${esc(t('releaseResponsible'))}: <code>${esc(row.responsibleUserId)}</code>`)
    .join('<br>');
}

// The restrictions are rendered only when the server sent them: the browser
// never decides by itself that a caller is authorised, and a payload without
// them is displayed as reserved rather than as "no conditions recorded".
function restrictionsBlock(area, t) {
  if (!area.restrictions_visible) {
    return `<p class="note" data-area-restrictions-reserved>${esc(t('areaRestrictionsReserved'))}</p>`;
  }
  const restrictions = area.restrictions;
  if (!restrictions) return `<p class="note">${esc(t('areaNoRestrictions'))}</p>`;
  const events = Array.isArray(restrictions.events) ? restrictions.events : [];
  const eventsList = events.length ? `<div class="table-scroll"><table><thead><tr>
      <th scope="col">${esc(t('stateEventKind'))}</th><th scope="col">${esc(t('stateReason'))}</th>
      <th scope="col">${esc(t('stateSuspendedUntil'))}</th><th scope="col">${esc(t('stateAt'))}</th></tr></thead><tbody>
      ${events.map(event => `<tr data-area-event-kind="${esc(event.kind)}">
        <td>${esc(t(eventKeys[event.kind] || 'coreUnknown'))}</td>
        <td class="prewrap">${esc(event.reason)}</td>
        <td>${event.kind !== 'suspension' ? esc(t('stateFinal'))
          : event.suspended_until == null ? esc(t('stateIndefinite')) : instantLabel(event.suspended_until)}</td>
        <td>${instantLabel(event.created_at)}</td></tr>`).join('')}
    </tbody></table></div>` : `<p class="note">${esc(t('stateNoEvents'))}</p>`;
  return `<div class="area-restrictions" data-area-restrictions>
    <h3>${esc(t('areaRestrictions'))}</h3>
    <dl class="detail-grid">
      <div class="full"><dt>${esc(t('releaseConditions'))}</dt><dd class="prewrap">${esc(restrictions.conditions || '—')}</dd></div>
      <div class="full"><dt>${esc(t('releaseMeasures'))}</dt><dd class="prewrap">${esc(restrictions.measures || '—')}</dd></div>
      <div><dt>${esc(t('releaseValidity'))}</dt><dd>${validityText(restrictions.validity, restrictions.validity_timezone, t)}</dd></div>
      <div><dt>${esc(t('releaseUsers'))}</dt><dd>${usersText(restrictions.users, t)}</dd></div>
      <div class="full"><dt>${esc(t('releaseResidualActions'))}</dt><dd>${residualText(restrictions.residual_actions, t)}</dd></div>
    </dl>
    ${eventsList}
  </div>`;
}

function areaNotes(area, t) {
  const notes = [];
  if (area.reason === 'unverifiable' && basisKeys[area.basis]) {
    notes.push(`<p class="note" data-area-basis="${esc(area.basis)}">${esc(t(basisKeys[area.basis]))}</p>`);
  }
  if (area.reason === 'revoked') {
    notes.push(`<p class="note" data-area-revoked>${esc(t('stateRevokedAt'))}: ${instantLabel(area.revoked_at)}</p>`);
  }
  if (area.reason === 'suspended') {
    notes.push(`<p class="note" data-area-suspended>${esc(t('stateSuspendedUntil'))}: ${area.suspended_until == null
      ? esc(t('stateIndefinite')) : instantLabel(area.suspended_until)}</p>`);
  }
  if (area.expires_at != null) {
    notes.push(`<p class="note" data-area-expires>${esc(t('stateExpiresAt'))}: ${instantLabel(area.expires_at)}</p>`);
  }
  return notes.join('');
}

export function renderHandoverAreas({ areas = [], counts = null, computedAt = null, t, punchCreate = false }) {
  const rows = Array.isArray(areas) ? areas : [];
  const totals = counts || { total: rows.length };
  const countRows = ['not_released', 'released_with_restrictions', 'suspended_or_expired', 'released_for_defined_use'];
  const summary = `<dl class="detail-grid area-counts" data-area-counts>
    <div><dt>${esc(t('areasCountTotal'))}</dt><dd>${Number(totals.total ?? rows.length)}</dd></div>
    ${countRows.map(state => `<div><dt>${esc(t(stateKeys[state]))}</dt><dd data-area-count="${esc(state)}">${Number(totals[state] ?? 0)}</dd></div>`).join('')}
  </dl>`;
  const list = rows.length ? `<ul class="area-list">${rows.map(area => `<li class="area-card"
      data-area-kind="${esc(area.kind)}" data-area-ref="${esc(area.ref_id)}"
      data-area-state="${esc(area.state)}" data-area-reason="${esc(area.reason)}"
      data-area-dossier="${esc(area.dossier_id)}">
      <div class="area-head">
        <h2>${esc(area.label)}</h2>
        <span class="badge" data-area-state="${esc(area.state)}">${esc(t(stateKeys[area.state] || 'coreUnknown'))}</span>
      </div>
      <p class="subtitle" data-area-meta>${esc(t(kindKeys[area.kind] || 'coreUnknown'))}
        · ${esc(t('areaDossier'))}: ${esc(area.dossier_title)}
        · ${esc(t('handoverVersion'))} ${Number(area.revision_number)}
        ${area.ref_status ? ` · ${esc(area.ref_status)}` : ''}</p>
      <p class="note" data-area-reason-text>${esc(t(reasonKeys[area.reason] || 'coreUnknown'))}</p>
      ${punchBlock(area, t, punchCreate)}
      ${areaNotes(area, t)}
      ${restrictionsBlock(area, t)}
    </li>`).join('')}</ul>` : `<p class="note" data-area-empty>${esc(t('areasEmpty'))}</p>`;
  return `<section class="handover-areas" data-handover-areas data-areas-state="ready">
    <div class="panel">
      <div class="panel-header"><div><h1>${esc(t('areasTitle'))}</h1>
        <p class="subtitle">${esc(t('areasNotice'))}</p></div>
        <button type="button" data-areas-action="reload">${esc(t('areasReload'))}</button></div>
      <div class="panel-body">
        <p class="note" data-area-server-notice>${esc(t('areasServerNotice'))}</p>
        ${computedAt ? `<p class="subtitle" data-area-computed-at>${esc(t('areasComputedAt'))}: ${instantLabel(computedAt)}</p>` : ''}
        ${summary}
        ${list}
      </div>
    </div>
  </section>`;
}

// Offline and failed reads are stated, never filled with the last known state:
// the effective state exists only on the server.
export function renderAreasUnavailable({ offline = false, message = null, t }) {
  return `<section class="handover-areas" data-handover-areas data-areas-state="unavailable">
    <div class="panel">
      <div class="panel-header"><div><h1>${esc(t('areasTitle'))}</h1>
        <p class="subtitle">${esc(t('areasNotice'))}</p></div>
        <button type="button" data-areas-action="reload">${esc(t('areasReload'))}</button></div>
      <div class="panel-body">
        <p class="note" data-area-server-notice>${esc(t('areasServerNotice'))}</p>
        <p role="${offline ? 'status' : 'alert'}" data-area-unavailable="${offline ? 'offline' : 'failed'}">
          ${esc(t(offline ? 'areasOffline' : 'areasUnavailable'))}</p>
        ${message ? `<p role="alert" data-area-error>${esc(message)}</p>` : ''}
      </div>
    </div>
  </section>`;
}

export function mountHandoverAreas(root, { api, site, offline = false, t,
  errorMessage = error => error?.message || 'error', connectivity = null, punchCreate = false }) {
  const previous = mounted.get(root);
  previous?.abort?.();
  const controller = new AbortController();
  const listeners = [];
  const release = () => {
    controller.abort();
    for (const detach of listeners.splice(0)) detach();
  };
  mounted.set(root, { abort: release });
  root.innerHTML = '<div data-areas-mount></div>';
  const container = root.firstElementChild;
  const alive = () => !controller.signal.aborted && root.isConnected && container.isConnected;
  // Overlapping reloads are allowed but only the most recent read may paint: a
  // superseded response never overwrites a newer state, and the connection is
  // part of the read, so a read made before it was lost is stale even when its
  // response arrives after it.
  let generation = 0;
  let disconnected = Boolean(offline);

  function renderUnavailable(options) {
    if (!alive()) return;
    container.innerHTML = renderAreasUnavailable({ ...options, t });
  }

  async function load() {
    if (!alive()) return;
    if (disconnected) {
      generation += 1;
      renderUnavailable({ offline: true });
      return;
    }
    const ticket = ++generation;
    try {
      const result = await api.listHandoverAreas(site);
      if (!alive() || disconnected || ticket !== generation) return;
      container.innerHTML = renderHandoverAreas({ areas: result?.areas, counts: result?.counts,
        computedAt: result?.computed_at, t, punchCreate });
    } catch (error) {
      // A lost response leaves no state on screen: the view states that it
      // cannot verify it, and never retries from a cached copy.
      if (!alive() || ticket !== generation) return;
      renderUnavailable({ offline: disconnected, message: errorMessage(error) });
    }
  }

  // The connection is subscribed here, so the view stops claiming a state as
  // soon as the device loses it: the last release is explicitly unverifiable,
  // and a read still in flight can no longer repaint it.
  if (connectivity && typeof connectivity.addEventListener === 'function') {
    const lost = () => {
      if (!alive()) return;
      disconnected = true;
      generation += 1;
      renderUnavailable({ offline: true });
    };
    const restored = () => {
      if (!alive()) return;
      disconnected = false;
      void load();
    };
    connectivity.addEventListener('offline', lost);
    connectivity.addEventListener('online', restored);
    listeners.push(() => connectivity.removeEventListener('offline', lost),
      () => connectivity.removeEventListener('online', restored));
  }

  container.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
  // The state is never cached: the only way to refresh it is another read, and
  // the reload control makes that explicit on the field.
  container.onclick = event => {
    const control = event.target.closest('[data-areas-action]');
    if (!control || control.dataset.areasAction !== 'reload' || !alive()) return;
    void load();
  };
  if (disconnected) {
    renderUnavailable({ offline: true });
    return { reload: load, destroy: release };
  }
  void load();
  return { reload: load, destroy: release };
}
