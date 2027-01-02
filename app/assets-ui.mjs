import { assetErrorKey } from './i18n.mjs';
import { loadEvidence } from './attachment-evidence-ui.mjs';
import { mountPlaceSelector, placeBreadcrumb } from './place-selector.mjs';

const statuses = ['planned', 'installed', 'replaced', 'decommissioned'];
const historyFieldLabels = {
  tag: 'assetTag', name: 'name', category: 'assetCategory', status: 'status', serial_number: 'assetSerial',
  manufacturer: 'assetManufacturer', model: 'assetModel', installed_on: 'assetInstalledOn',
  commissioned_on: 'assetCommissionedOn', warranty_start: 'assetWarrantyStart', warranty_end: 'assetWarrantyEnd',
  warranty_provider: 'assetWarrantyProvider', tag_transfer_proposed_tag: 'assetProposedTag',
};
const historyDateFields = ['installed_on', 'commissioned_on', 'warranty_start', 'warranty_end'];
const mounted = new WeakMap();
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function filterAssets(assets, { search = '', status = '' } = {}, language = 'it') {
  const needle = search.trim().toLocaleLowerCase(language);
  return assets.filter(asset => (!status || asset.status === status) &&
    [asset.tag, asset.serial_number].some(value => (value ?? '').toLocaleLowerCase(language).includes(needle)));
}

export function sortAssets(assets, language = 'it') {
  const { compare } = new Intl.Collator(language, { numeric: true });
  return [...assets].sort((a, b) => compare(a.tag, b.tag) || compare(a.name, b.name) || a.id.localeCompare(b.id));
}

export function assetActions(role, asset) {
  // Session memberships only expose demo_user on an eligible sandbox site.
  if (!['owner', 'editor', 'demo_user'].includes(role) || !asset || asset.archived_at) return [];
  if (asset.status === 'planned') return ['install', 'decommission'];
  if (asset.status === 'installed') return ['move', 'replace', 'decommission'];
  if (asset.status === 'replaced' && asset.successor && !asset.successor.tagTransferProposal) return ['proposeTagTransfer'];
  return [];
}

export function mountAssets(root, { api, site, role, canWrite = true, userId, language, offline, onRegisterChange, t }) {
  const previous = mounted.get(root);
  if (previous?.panel.parentElement === root && previous.siteId === site?.id &&
      previous.role === role && previous.canWrite === canWrite && previous.userId === userId &&
      previous.language === language && previous.offline === offline) return;

  const label = key => esc(t(key));
  const actions = record => canWrite ? assetActions(role, record) : [];
  const actionLabel = action => label(`assetAction_${action}`);
  const statusLabel = status => label(`assetStatus_${status}`);
  const field = (key, markup) => `<label class="field"><span>${label(key)}</span>${markup}</label>`;
  const fact = (key, markup) => `<div><dt>${label(key)}</dt><dd>${markup}</dd></div>`;
  const missing = label('assetNoValue');
  const value = text => text == null ? missing : esc(text);
  const formatDate = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
  const formatTime = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC',
  });
  const time = instant => `<time datetime="${esc(instant)}">${esc(formatTime.format(new Date(instant)))} UTC</time>`;
  const date = day => day ? `<time datetime="${esc(day)}">${esc(formatDate.format(new Date(day)))}</time>` : missing;
  const path = nodes => esc(nodes.map(node => node.name).join(' › '));
  const errorText = error => t(error.message === 'apiUnavailable' ? 'apiUnavailable' : assetErrorKey(error.code));
  const errorMarkup = (error, retry) => `<div class="places-error"><p role="alert">${esc(errorText(error))}</p>
    <button type="button" data-asset-retry="${retry}">${label('retry')}</button></div>`;
  const loading = '<p role="status" tabindex="-1">' + label('loading') + '</p>';

  root.innerHTML = `<div class="assets-view"><header class="page-heading"><h1>${label('assets')}</h1></header></div>`;
  const panel = root.firstElementChild;
  mounted.set(root, { panel, siteId: site?.id, role, canWrite, userId, language, offline });
  if (!site || offline) {
    panel.insertAdjacentHTML('beforeend', `<p role="status">${label(offline ? 'assetOnlineOnly' : 'noSites')}</p>`);
    return;
  }

  panel.insertAdjacentHTML('beforeend', `
    <p class="places-feedback" data-asset-feedback role="status"></p>
    <div class="places-layout">
      <section class="panel panel-body" aria-label="${label('assetRegister')}">
        <div class="assets-filters">
          ${field('assetSearch', '<input type="search" name="assetSearch">')}
          ${field('status', `<select name="assetStatus"><option value="">${label('placeAllStatuses')}</option>
            ${statuses.map(status => `<option value="${status}">${statusLabel(status)}</option>`).join('')}</select>`)}
          <div data-asset-place-filter></div>
          <label><input type="checkbox" name="includeArchived"> ${label('assetIncludeArchived')}</label>
        </div>
        <div data-asset-list></div>
      </section>
      <section class="panel panel-body places-detail" data-asset-detail aria-label="${label('assetDetails')}">
        <p>${label('assetChooseDetail')}</p>
      </section>
    </div>
    <dialog class="assets-dialog" aria-labelledby="asset-dialog-title"></dialog>`);

  const list = panel.querySelector('[data-asset-list]');
  const detail = panel.querySelector('[data-asset-detail]');
  const feedback = panel.querySelector('[data-asset-feedback]');
  const placeFilter = panel.querySelector('[data-asset-place-filter]');
  const search = panel.querySelector('[name="assetSearch"]');
  const status = panel.querySelector('[name="assetStatus"]');
  const includeArchived = panel.querySelector('[name="includeArchived"]');
  const dialog = panel.querySelector('dialog');
  let places, byId, rows, asset, selectedId, placeId = null;
  let listVersion = 0, detailVersion = 0, saving = false;
  let dialogState = null, dialogInitialState = null;
  const active = () => panel.parentElement === root && panel.isConnected;

  function selectRow() {
    for (const button of list.querySelectorAll('[data-asset-open]')) {
      if (button.dataset.assetOpen === selectedId) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function renderList() {
    if (!rows) return;
    const results = filterAssets(rows, { search: search.value, status: status.value }, language);
    list.innerHTML = results.length ? `<ul class="assets-results">${results.map(row => `<li>
      <button type="button" data-asset-open="${esc(row.id)}">
        <strong>${esc(row.tag)} · ${esc(row.name)}</strong>
        <span>${statusLabel(row.status)}${row.archived_at ? ` · ${label('placeArchived')}` : ''} · ${row.place_id ? path(placeBreadcrumb(byId, row.place_id, site)) : label('assetNoPosition')}</span>
      </button></li>`).join('')}</ul>` : `<p role="status">${label('assetNoResults')}</p>`;
    selectRow();
  }

  async function loadList() {
    const version = ++listVersion;
    rows = null;
    list.innerHTML = loading;
    try {
      const [catalog, locations] = await Promise.all([
        api.listAssets(site.id, { includeArchived: includeArchived.checked, placeId }), api.listPlaces(site.id, { includeArchived: true }),
      ]);
      if (!active() || version !== listVersion) return;
      if (!places) mountPlaceSelector(placeFilter, {
        siteId: site.id, siteName: site.name, places: locations, allowEmpty: true,
        label: t('assetPlaceFilter'), emptyLabel: t('assetAllPlaces'), t,
        onSelect: id => {
          if (placeId === id) return;
          placeId = id;
          void loadList();
        },
      });
      places = locations;
      byId = new Map(places.map(place => [place.id, place]));
      rows = sortAssets(catalog, language);
      renderList();
    } catch (error) {
      if (active() && version === listVersion) list.innerHTML = errorMarkup(error, 'list');
    }
  }

  function replacementFact(key, link) {
    if (!link) return '';
    return fact(key, `<button type="button" data-asset-open="${esc(link.id)}">${esc(link.tag)} · ${esc(link.name)}</button>
      <div>${time(link.effectiveAt)} · ${esc(link.reason)}</div>
      ${link.tagTransferProposal ? `<div>${label('assetTagTransferPending')} · ${esc(link.tagTransferProposal.tag)}</div>` : ''}`);
  }

  function historyValue(field, item) {
    if (field === 'status' && item != null) return statusLabel(item);
    return historyDateFields.includes(field) ? date(item) : value(item);
  }

  function historyMarkup(events) {
    return `<section data-asset-history>
      <h3>${label('assetHistory')}</h3>
      ${events.length ? `<ol class="places-history">${events.map(event => `<li>
        <strong>${label(`assetHistoryEvent_${event.kind}`)}</strong>
        <dl class="places-facts">
          ${fact('assetHistoryActor', event.actorName == null ? label('assetHistoryUnknownActor') : esc(event.actorName))}
          ${event.effectiveAt ? fact('assetStatusEffectiveAt', time(event.effectiveAt)) : ''}
          ${event.effectiveAt !== event.recordedAt ? fact('assetStatusRecordedAt', time(event.recordedAt)) : ''}
          ${Object.entries(event.changes).filter(([field]) => Object.hasOwn(historyFieldLabels, field)).map(([field, change]) =>
            fact(historyFieldLabels[field], event.kind === 'create' || field === 'tag_transfer_proposed_tag'
              ? historyValue(field, change.to) : `${historyValue(field, change.from)} → ${historyValue(field, change.to)}`)).join('')}
          ${event.reason ? fact('reason', esc(event.reason)) : ''}
        </dl>
      </li>`).join('')}</ol>` : `<p>${label('assetHistoryEmpty')}</p>`}
    </section>`;
  }

  async function showDetail(id, focus = true) {
    const version = ++detailVersion;
    selectedId = id;
    asset = undefined;
    selectRow();
    detail.innerHTML = loading;
    const placeholder = detail.firstElementChild;
    if (focus) placeholder.focus();
    try {
      const [record, positions, history] = await Promise.all([api.getAsset(id), api.listAssetPositions(id), api.listAssetHistory(id)]);
      if (!active() || version !== detailVersion) return;
      const restoreFocus = root.ownerDocument.activeElement === placeholder;
      asset = record;
      const availableActions = actions(asset);
      detail.innerHTML = `<h2 tabindex="-1">${esc(asset.tag)} · ${esc(asset.name)}</h2>
        <dl class="places-facts">
          ${fact(asset.archived_at ? 'assetLastOperationalStatus' : 'status', statusLabel(asset.status))}
          ${fact('assetSerial', value(asset.serial_number))}
          ${fact('assetManufacturer', value(asset.manufacturer))}
          ${fact('assetModel', value(asset.model))}
          ${fact('assetInstalledOn', date(asset.installed_on))}
          ${asset.archived_at ? fact('placeArchived', time(asset.archived_at)) : ''}
          ${replacementFact('assetPredecessor', asset.predecessor)}
          ${replacementFact('assetSuccessor', asset.successor)}
        </dl>
        <h3>${label('assetWarranty')}</h3>
        <dl class="places-facts">
          ${fact('assetWarrantyStart', date(asset.warranty_start))}
          ${fact('assetWarrantyEnd', date(asset.warranty_end))}
          ${fact('assetWarrantyProvider', value(asset.warranty_provider))}
        </dl>
        <h3>${label('assetCurrentPosition')}</h3>
        <p>${asset.currentPosition ? path(asset.currentPosition.path) : label('assetNoPosition')}</p>
        ${availableActions.length ? `<div class="places-actions">${availableActions.map(action => `<button type="button" data-asset-action="${action}"${action === 'install' || action === 'move' ? ' class="primary"' : ''}>${actionLabel(action)}</button>`).join('')}</div>` : ''}
        ${historyMarkup(history)}
        <h3>${label('assetPositionHistory')}</h3>
        ${positions.length ? `<ol class="places-history">${positions.map(position => `<li>
          <strong>${path([{ name: site.name }, ...JSON.parse(position.recorded_path)])}</strong>
          <dl class="places-facts">
            ${fact('assetPositionFrom', time(position.valid_from))}
            ${fact('assetPositionTo', position.valid_to ? time(position.valid_to) : label('assetPositionOpen'))}
            ${fact('reason', value(position.reason))}
          </dl>
        </li>`).join('')}</ol>` : `<p>${label('assetNoHistory')}</p>`}
        <section><h3>${label('attachmentEvidenceTitle')}</h3><div data-asset-evidence></div></section>`;
      void loadEvidence(detail.querySelector('[data-asset-evidence]'), () => api.listAssetEvidence(id),
        { baseUrl: api.baseUrl, t, time });
      if (restoreFocus) detail.firstElementChild.focus();
    } catch (error) {
      if (!active() || version !== detailVersion) return;
      const restoreFocus = root.ownerDocument.activeElement === placeholder;
      detail.innerHTML = errorMarkup(error, 'detail');
      if (restoreFocus) detail.querySelector('button').focus();
    }
  }

  function openAction(action, trigger) {
    if (!actions(asset).includes(action)) return;
    const record = asset;
    const needsPlace = action === 'install' || action === 'move';
    const needsSuccessor = action === 'replace';
    const needsTime = needsPlace || needsSuccessor;
    const needsReason = action === 'replace' || action === 'decommission';
    const proposingTag = action === 'proposeTagTransfer';
    const now = new Date().toISOString().slice(0, 23);
    let destination = action === 'install' ? record.currentPosition?.place_id ?? null : null;
    const requestKeys = new Map();
    let refresh = false;
    dialog.innerHTML = `<header class="modal-header"><h2 id="asset-dialog-title">${actionLabel(action)} · ${esc(record.tag)}</h2></header>
      <form class="modal-body">
        <p class="assets-dialog-error" role="alert"></p>
        <fieldset>
          ${needsPlace ? '<div data-asset-destination></div>' : ''}
          ${needsSuccessor ? field('assetSuccessor', `<select name="successorId" required>
            <option value="">${label('loading')}</option></select>`) : ''}
          ${needsTime ? field('assetEffectiveTime', `<input type="datetime-local" name="when" value="${now}" max="${now}" step="0.001" required>`) : ''}
          ${proposingTag ? `<p>${label('assetTagTransferConfirmation')}</p>` : field(needsReason ? 'assetReasonRequired' : 'reason',
            `<textarea name="reason" maxlength="2000"${needsReason ? ' required' : ''}></textarea>`)}
          <div class="form-actions">
            <button type="button" data-asset-cancel autofocus>${label('cancel')}</button>
            <button type="submit" class="${needsReason ? 'danger' : 'primary'}">${actionLabel(action)}</button>
          </div>
        </fieldset>
      </form>`;
    const form = dialog.querySelector('form');
    const controls = form.querySelector('fieldset');
    const alert = form.querySelector('[role="alert"]');
    const cancel = form.querySelector('[data-asset-cancel]');
    cancel.addEventListener('click', () => dialog.close());
    dialog.onclose = () => {
      if (!active()) return;
      if (refresh) {
        void loadList();
        void showDetail(record.id);
      } else trigger.focus();
    };

    if (needsPlace) mountPlaceSelector(form.querySelector('[data-asset-destination]'), {
      api, siteId: site.id, siteName: site.name, value: destination, label: t('assetPlaceRequired'), t,
      onSelect: id => { destination = id; },
    });
    if (needsSuccessor) {
      const select = form.elements.successorId;
      void api.listAssets(site.id).then(catalog => {
        const candidates = sortAssets(catalog.filter(row => row.id !== record.id && !row.archived_at &&
          ['planned', 'installed'].includes(row.status)), language);
        select.innerHTML = `<option value="">${label(candidates.length ? 'assetChooseSuccessor' : 'assetNoSuccessors')}</option>
          ${candidates.map(row => `<option value="${esc(row.id)}">${esc(row.tag)} · ${esc(row.name)}</option>`).join('')}`;
      }).catch(error => {
        select.innerHTML = `<option value="">${label('assetChooseSuccessor')}</option>`;
        alert.textContent = errorText(error);
      });
    }
    // Same accidental-close guard as the generic #modal: Escape must not
    // silently discard entered data. The explicit Cancel button still closes.
    // Snapshot after every mount so selector-rendered controls are pristine.
    dialogState = () => JSON.stringify([[...new FormData(form).entries()], destination]);
    dialogInitialState = dialogState();
    dialog.showModal();
    cancel.focus();

    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopPropagation();
      if (saving) return;
      const data = new FormData(form);
      const reason = data.get('reason')?.trim();
      alert.textContent = '';
      if (needsPlace && !destination) {
        alert.textContent = t('assetChoosePlace');
        form.querySelector('[role="combobox"]').focus();
        return;
      }
      if (needsReason && !reason) {
        alert.textContent = t('reasonRequired');
        form.elements.reason.focus();
        return;
      }
      saving = controls.disabled = true;
      form.setAttribute('aria-busy', 'true');
      refresh = true;
      try {
        const input = { revision: record.revision };
        let write;
        if (action === 'install' || needsSuccessor) {
          if (needsSuccessor) input.successorId = data.get('successorId');
          else input.placeId = destination;
          input.effectiveAt = new Date(`${data.get('when')}Z`).toISOString();
          input.reason = reason || null;
          write = needsSuccessor ? api.replaceAsset : api.installAsset;
        } else if (action === 'move') {
          input.placeId = destination;
          input.validFrom = new Date(`${data.get('when')}Z`).toISOString();
          input.reason = reason || null;
          write = api.moveAsset;
        } else if (proposingTag) {
          write = api.proposeAssetTagTransfer;
        } else {
          input.status = 'decommissioned';
          input.reason = reason;
          write = api.updateAsset;
        }
        const signature = JSON.stringify(input);
        if (!requestKeys.has(signature)) requestKeys.set(signature, crypto.randomUUID());
        await write(record.id, input, requestKeys.get(signature));
        onRegisterChange?.(site.id);
        if (!active()) return;
        feedback.textContent = t(`assetSuccess_${action}`);
        dialog.close();
      } catch (error) {
        if (active()) alert.textContent = errorText(error);
      } finally {
        saving = controls.disabled = false;
        form.removeAttribute('aria-busy');
      }
    });
  }

  dialog.addEventListener('cancel', event => {
    if (saving || (dialogState && dialogState() !== dialogInitialState)) event.preventDefault();
  });
  search.addEventListener('input', renderList);
  status.addEventListener('change', renderList);
  includeArchived.addEventListener('change', loadList);
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { assetOpen, assetAction, assetRetry } = button.dataset;
    if (assetOpen) {
      feedback.textContent = '';
      void showDetail(assetOpen);
    }
    if (assetAction) {
      feedback.textContent = '';
      openAction(assetAction, button);
    }
    if (assetRetry === 'list') void loadList();
    if (assetRetry === 'detail') void showDetail(selectedId);
  });
  void loadList();
}
