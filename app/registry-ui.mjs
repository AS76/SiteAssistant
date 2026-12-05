const labels = {
  it: {
    people: 'Persone', companies: 'Imprese', teams: 'Squadre', affiliations: 'Affiliazioni', tasks: 'Attività aperte',
    'company-roles': 'Ruoli delle imprese', 'team-memberships': 'Membri delle squadre',
    'authority-roles': 'Ruoli operativi', 'account-links': 'Account collegati',
    search: 'Cerca per nome', submitSearch: 'Cerca', archived: 'Archiviato', includeArchived: 'Includi archiviati',
    name: 'Nome', reason: 'Motivo', create: 'Aggiungi', save: 'Salva', archive: 'Archivia',
    history: 'Ultime 20 modifiche', references: 'Riferimenti attivi o pianificati',
    noResults: 'Nessun risultato in questa pagina.', previous: 'Indietro', next: 'Avanti',
    offline: 'Per aprire l’anagrafica serve una connessione.',
    changed: 'La scheda è cambiata. Riaprila prima di salvare.',
    blocked: 'Prima dell’archiviazione occorre chiudere o riassegnare i riferimenti.',
    actions: { create: 'Creazione', update: 'Modifica', archive: 'Archiviazione' },
    workforceBridge: 'Ponte occupazionale',
    workforceBridgeHint: 'Rivedi un valore importato e collegalo a una persona, un’impresa o una squadra. Un nome uguale è solo un suggerimento.',
    workforceEmployee: 'Dipendente importato', workforcePerson: 'Persona', workforceCompany: 'Impresa', workforceTeam: 'Squadra',
    workforceReview: 'Rivedi', workforceBack: 'Torna all’elenco', workforceOriginal: 'Valore importato',
    workforceNoLabel: 'Nessun valore importato', workforceLinked: 'Collegato a', workforcePrevious: 'Ultimo collegamento',
    workforceCandidates: 'Corrispondenze', workforceDisappeared: 'Assente dall’ultima importazione completa.',
    workforceDecision: 'Decisione', workforceChoose: 'Scegli', workforceLink: 'Collega la corrispondenza',
    workforceCreate: 'Crea una nuova anagrafica', workforceUnresolved: 'Lascia irrisolto', workforceTarget: 'Corrispondenza',
    workforceApplyDecision: 'Registra la decisione', workforceActivate: 'Attiva la revisione',
    workforceDisabled: 'Il titolare del cantiere deve attivare la revisione.',
    workforceForbidden: 'Servono i permessi sui nomi e sull’anagrafica.',
    workforceApplyFailed: 'Attribuzione non applicata: {status}. L’elenco è stato aggiornato.',
    workforceStatus: { matched: 'Collegato', unresolved: 'Da rivedere', applied: 'Applicato', stale: 'Da aggiornare',
      conflicting: 'Conflitto', compensated: 'Annullato', disappeared: 'Scomparso' },
  },
  en: {
    people: 'People', companies: 'Companies', teams: 'Crews', affiliations: 'Affiliations', tasks: 'Open tasks',
    'company-roles': 'Company roles', 'team-memberships': 'Crew memberships',
    'authority-roles': 'Operational roles', 'account-links': 'Linked accounts',
    search: 'Search by name', submitSearch: 'Search', archived: 'Archived', includeArchived: 'Include archived records',
    name: 'Name', reason: 'Reason', create: 'Add', save: 'Save', archive: 'Archive',
    history: 'Latest 20 changes', references: 'Current or scheduled references',
    noResults: 'No results on this page.', previous: 'Previous', next: 'Next',
    offline: 'Connect to the internet to open the registry.',
    changed: 'The record changed. Open it again before saving.',
    blocked: 'Close or reassign the references before archiving.',
    actions: { create: 'Created', update: 'Updated', archive: 'Archived' },
    workforceBridge: 'Workforce bridge',
    workforceBridgeHint: 'Review an imported value and link it to a person, company or crew. A matching name is only a suggestion.',
    workforceEmployee: 'Imported employee', workforcePerson: 'Person', workforceCompany: 'Company', workforceTeam: 'Crew',
    workforceReview: 'Review', workforceBack: 'Back to the list', workforceOriginal: 'Imported value',
    workforceNoLabel: 'No imported value', workforceLinked: 'Linked to', workforcePrevious: 'Last link',
    workforceCandidates: 'Matches', workforceDisappeared: 'Absent from the latest complete import.',
    workforceDecision: 'Decision', workforceChoose: 'Choose', workforceLink: 'Link the match',
    workforceCreate: 'Create a new registry record', workforceUnresolved: 'Leave unresolved', workforceTarget: 'Match',
    workforceApplyDecision: 'Record the decision', workforceActivate: 'Activate review',
    workforceDisabled: 'The site owner must activate review.',
    workforceForbidden: 'Named workforce and registry permissions are required.',
    workforceApplyFailed: 'Attribution was not applied: {status}. The list has been refreshed.',
    workforceStatus: { matched: 'Linked', unresolved: 'Needs review', applied: 'Applied', stale: 'Needs refresh',
      conflicting: 'Conflict', compensated: 'Rolled back', disappeared: 'Disappeared' },
  },
};
const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const pageSize = 25;

// A complete HR promotion deletes the replaceable employee row, while the
// versioned ledger keeps the last observed identity. Both belong to the review
// list so a disappeared row and its previous links stay inspectable.
export function bridgeReviewRows(employees = [], ledger = []) {
  const live = new Set(employees.map(row => row.id));
  return [
    ...employees.map(row => ({ row, disappeared: false })),
    ...ledger.filter(row => !live.has(row.id)).map(row => ({ row, disappeared: true })),
  ];
}

export function mountRegistry(root, { api, siteId, role, language, offline, t, errorMessage, canReviewWorkforce = false }) {
  const copy = labels[language] ?? labels.en;
  const writable = ['owner', 'editor'].includes(role);
  const collections = ['people', 'companies', 'teams'];
  root.innerHTML = `<section class="panel panel-body"><h1>${esc(t('registry'))}</h1>${
    offline ? `<p role="status">${copy.offline}</p>` :
    `<form data-search class="form-grid">
      <label class="field"><span>${esc(t('registry'))}</span><select name="collection">${collections.map(key =>
        `<option value="${key}">${copy[key]}</option>`).join('')}</select></label>
      <label class="field"><span>${copy.search}</span><input type="search" maxlength="200" name="q"></label>
      <label><input type="checkbox" name="includeArchived"> ${copy.includeArchived}</label>
      <div><button>${copy.submitSearch}</button></div>
    </form>
    <p data-error role="alert" hidden></p>
    <div data-records></div>
    ${writable ? `<form data-create class="form-grid">
      <label class="field"><span>${copy.name}</span><input name="name" required maxlength="200"></label>
      <label class="field"><span>${copy.reason}</span><input name="reason" required maxlength="2000"></label>
      <div><button class="primary">${copy.create}</button></div>
    </form>` : ''}
    <div data-detail></div>
    ${canReviewWorkforce ? `<details data-workforce class="panel panel-body"><summary>${copy.workforceBridge}</summary>
      <div data-workforce-body></div></details>` : ''}`}</section>`;
  if (offline) return;
  const section = root.firstElementChild;
  const search = section.querySelector('[data-search]');
  const records = section.querySelector('[data-records]');
  const detail = section.querySelector('[data-detail]');
  const error = section.querySelector('[data-error]');
  let collection = 'people', offset = 0, query = '', includeArchived = false, listVersion = 0, detailVersion = 0;

  function showError(value) {
    error.hidden = !value;
    error.textContent = value
      ? ({ REGISTRY_REVISION_CONFLICT: copy.changed, REGISTRY_ACTIVE_REFERENCES: copy.blocked }[value.code] ?? errorMessage(value))
      : '';
  }

  async function load() {
    const version = ++listVersion;
    records.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    try {
      const rows = await api.listRegistry(siteId, collection, { q: query, includeArchived: includeArchived ? 1 : null, offset, limit: pageSize });
      if (version !== listVersion || !section.isConnected) return;
      records.innerHTML = rows.length
        ? `<ul>${rows.map(row => `<li><button type="button" class="text-button" data-open="${esc(row.id)}">${esc(row.name)}</button>${
          row.archived_at ? ` <small>${copy.archived}</small>` : ''}</li>`).join('')}</ul>`
        : `<p class="empty">${copy.noResults}</p>`;
      if (offset || rows.length === pageSize) {
        records.insertAdjacentHTML('beforeend', `${offset ? `<button type="button" data-page="-1">${copy.previous}</button> ` : ''}
          ${rows.length === pageSize ? `<button type="button" data-page="1">${copy.next}</button>` : ''}`);
      }
    } catch (value) {
      if (version === listVersion && section.isConnected) {
        records.replaceChildren();
        showError(value);
      }
    }
  }

  async function open(id) {
    const version = ++detailVersion, kind = collection;
    detail.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
    try {
      const [row, events] = await Promise.all([api.getRegistry(siteId, kind, id),
        api.registryHistory(siteId, kind, id, { limit: 20 })]);
      if (version !== detailVersion || !section.isConnected) return;
      detail.innerHTML = `<section><h2>${esc(row.name)}</h2>${row.archived_at ? `<p>${copy.archived}</p>` : ''}
        ${row.dependencies.length ? `<h3>${copy.references}</h3>
          <ul>${row.dependencies.map(dep => `<li>${copy[dep.collection]} · ${dep.ids.length}</li>`).join('')}</ul>` : ''}
        ${writable && !row.archived_at && !row.canArchive && !row.dependencies.length ? `<p>${copy.blocked}</p>` : ''}
        ${writable && !row.archived_at ? `<form class="form-grid">
          <label class="field"><span>${copy.name}</span><input name="name" value="${esc(row.name)}" required maxlength="200"></label>
          <label class="field"><span>${copy.reason}</span><input name="reason" required maxlength="2000"></label>
          <div><button class="primary" value="update">${copy.save}</button>
          ${row.canArchive ? `<button value="archive">${copy.archive}</button>` : ''}</div>
        </form>` : ''}
        <h3>${copy.history}</h3><ul>${events.map(event =>
          `<li><time datetime="${esc(event.recorded_at)}">${esc(event.recorded_at)}</time> · ${copy.actions[event.action]} · ${esc(event.reason)}
          ${event.before?.name && event.before.name !== event.after.name
            ? `<div>${esc(event.before.name)} → ${esc(event.after.name)}</div>` : ''}</li>`).join('')}</ul></section>`;
      detail.querySelector('form')?.addEventListener('submit', event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const input = { reason: data.get('reason'), revision: row.revision };
        const action = event.submitter?.value === 'archive' ? 'archive' : null;
        if (!action) input.name = data.get('name');
        void save(event.currentTarget, input, { id, action });
      });
    } catch (value) {
      if (version === detailVersion && section.isConnected) {
        detail.replaceChildren();
        showError(value);
      }
    }
  }

  async function save(form, input, options) {
    showError();
    const kind = collection;
    const controls = [...form.elements];
    const signature = JSON.stringify([kind, input, options]);
    // Reuse the key when retrying the same submission after a lost response.
    if (form.submission !== signature) {
      form.submission = signature;
      form.requestKey = crypto.randomUUID();
    }
    controls.forEach(control => { control.disabled = true; });
    try {
      const result = await api.saveRegistry(siteId, kind, input, { ...options, idempotencyKey: form.requestKey });
      form.submission = null;
      if (kind !== collection || !form.isConnected) return;
      if (!options.id) form.reset();
      await Promise.all([load(), open(result.id)]);
    } catch (value) {
      if (kind === collection && form.isConnected) showError(value);
    } finally {
      controls.forEach(control => { control.disabled = false; });
    }
  }

  function runSearch() {
    const data = new FormData(search);
    collection = data.get('collection');
    query = data.get('q').trim();
    includeArchived = data.has('includeArchived');
    offset = 0;
    detailVersion++;
    detail.replaceChildren();
    section.querySelector('[data-create]')?.reset();
    showError();
    void load();
  }
  search.addEventListener('submit', event => { event.preventDefault(); runSearch(); });
  search.elements.collection.addEventListener('change', runSearch);
  records.addEventListener('click', event => {
    const { open: id, page } = event.target.dataset;
    if (id) { showError(); void open(id); }
    if (page) { offset += Number(page) * pageSize; showError(); void load(); }
  });
  section.querySelector('[data-create]')?.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save(event.currentTarget, { name: data.get('name'), reason: data.get('reason') }, {});
  });

  const workforce = section.querySelector('[data-workforce]');
  if (workforce) {
    const body = workforce.querySelector('[data-workforce-body]');
    const fieldLabels = { person: copy.workforcePerson, company: copy.workforceCompany, team: copy.workforceTeam };
    const statusLabel = status => copy.workforceStatus[status] ?? status;
    const bridgeError = value => value.code === 'WORKFORCE_FORBIDDEN'
      ? copy.workforceForbidden : (errorMessage(value) ?? copy.workforceForbidden);
    const employeeName = row => [row.firstName, row.lastName].filter(Boolean).join(' ') || row.employeeNo || row.id;
    let loaded = false, entries = [], adoption = null;

    const cell = (row, field, item) => {
      const status = item?.disappeared ? 'disappeared' : item?.status ?? 'unresolved';
      const label = item?.source?.link?.label ?? item?.source?.previousLink?.label ?? item?.source?.original;
      return `<div class="bridge-cell"><span class="badge">${esc(statusLabel(status))}</span>
        ${label ? `<div class="prewrap">${esc(label)}</div>` : ''}
        <button type="button" class="text-button" data-bridge-review="${esc(row.id)}" data-bridge-field="${field}">${copy.workforceReview}</button></div>`;
    };

    const renderList = () => {
      body.innerHTML = `<p class="note">${copy.workforceBridgeHint}</p>
        ${adoption?.enabled ? '' : `<p>${copy.workforceDisabled}</p>`}
        <div class="table-scroll"><table><thead><tr><th scope="col">${copy.workforceEmployee}</th>
          <th scope="col">${copy.workforceCompany}</th><th scope="col">${copy.workforceTeam}</th>
          <th scope="col">${copy.workforcePerson}</th></tr></thead><tbody>
        ${entries.map(({ row, disappeared, items }) => `<tr>
          <td>${esc(employeeName(row))}
          ${row.employeeNo ? `<br><small>${esc(row.employeeNo)}</small>` : ''}
          ${disappeared ? `<br><small>${esc(copy.workforceStatus.disappeared)}</small>` : ''}</td>
          <td>${cell(row, 'company', items.company)}</td><td>${cell(row, 'team', items.team)}</td>
          <td>${cell(row, 'person', items.person)}</td></tr>`).join('')}</tbody></table></div>
        ${adoption?.enabled || role !== 'owner' ? '' : `<form data-bridge-activate class="toolbar">
          <button class="primary">${copy.workforceActivate}</button></form>`}`;
    };

    const loadBridge = async () => {
      body.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
      try {
        const [employees, ledger] = await Promise.all([
          api.listEmployees({ siteId }),
          api.listWorkforceLedger({ siteId }),
        ]);
        const reviewable = bridgeReviewRows(employees, ledger);
        const byKey = new Map();
        let currentAdoption = null;
        for (let start = 0; start < reviewable.length; start += 50) {
          const chunk = reviewable.slice(start, start + 50);
          for (const field of ['person', 'company', 'team']) {
            const result = await api.workforceBridge.preview(siteId,
              chunk.map(({ row }) => ({ recordId: row.id, field })));
            currentAdoption = result.adoption;
            for (const item of result.items) byKey.set(`${item.recordId}:${item.field}`, item);
          }
        }
        adoption = currentAdoption;
        entries = reviewable.map(({ row, disappeared }) => ({ row, disappeared, items: Object.fromEntries(
          ['person', 'company', 'team'].map(field => [field, byKey.get(`${row.id}:${field}`)])) }));
        loaded = true;
        if (!entries.length) body.innerHTML = `<p class="empty">${copy.noResults}</p>`;
        else renderList();
      } catch (value) {
        body.innerHTML = `<p role="alert">${esc(bridgeError(value))}</p>`;
      }
    };

    const renderReview = (employee, field, item) => {
      const { source, candidates, revision } = item;
      const options = candidates.records.map((target, index) =>
        `<option value="${index}">${esc(target.name)}</option>`).join('');
      body.innerHTML = `<p><button type="button" class="text-button" data-bridge-back>← ${copy.workforceBack}</button></p>
        <h3>${esc(fieldLabels[field])} · ${esc(employeeName(employee))}</h3>
        <p>${copy.workforceOriginal} · <span class="prewrap">${source.original ? esc(source.original) : copy.workforceNoLabel}</span>
        ${source.link ? `<br>${copy.workforceLinked} · ${esc(source.link.label)}` : ''}
        ${source.previousLink ? `<br>${copy.workforcePrevious} · ${esc(source.previousLink.label)}` : ''}
        ${source.disappeared ? `<br><strong>${copy.workforceDisappeared}</strong>` : ''}</p>
        <p>${copy.workforceCandidates} · ${candidates.total}</p>
        ${adoption?.enabled ? `<form data-bridge-decide class="form-grid">
          <label class="field"><span>${copy.workforceDecision}</span><select name="decision" required>
            <option value="">${copy.workforceChoose}</option>
            ${candidates.records.length ? `<option value="link">${copy.workforceLink}</option>` : ''}
            <option value="create">${copy.workforceCreate}</option>
            <option value="unresolved">${copy.workforceUnresolved}</option></select></label>
          <label class="field" data-bridge-target hidden><span>${copy.workforceTarget}</span>
            <select name="target"><option value="">${copy.workforceChoose}</option>${options}</select></label>
          <label class="field" data-bridge-name hidden><span>${copy.name}</span><input name="name" maxlength="120"></label>
          <label class="field"><span>${copy.reason}</span><input name="reason" required maxlength="2000"></label>
          <div><button class="primary">${copy.workforceApplyDecision}</button></div></form>` :
          role === 'owner' ? `<form data-bridge-activate><button class="primary">${copy.workforceActivate}</button></form>`
            : `<p>${copy.workforceDisabled}</p>`}`;
      const form = body.querySelector('[data-bridge-decide]');
      if (form) {
        form.bridge = { employeeId: employee.id, field, revision, records: candidates.records };
        form.elements.decision.addEventListener('change', () => {
          const action = form.elements.decision.value;
          form.querySelector('[data-bridge-target]').hidden = action !== 'link';
          form.querySelector('[data-bridge-name]').hidden = action !== 'create';
          form.elements.target.required = action === 'link';
          form.elements.name.required = action === 'create';
        });
      }
    };

    const openBridgeReview = async (employeeId, field) => {
      const employee = entries.find(entry => entry.row.id === employeeId)?.row;
      body.innerHTML = `<p role="status">${esc(t('loading'))}</p>`;
      try {
        const result = await api.workforceBridge.preview(siteId, [{ recordId: employeeId, field }]);
        adoption = result.adoption;
        renderReview(employee, field, result.items[0]);
      } catch (value) {
        body.innerHTML = `<p role="alert">${esc(bridgeError(value))}</p>`;
      }
    };

    body.addEventListener('click', event => {
      const review = event.target.closest('[data-bridge-review]');
      if (review) { void openBridgeReview(review.dataset.bridgeReview, review.dataset.bridgeField); return; }
      if (event.target.closest('[data-bridge-back]')) renderList();
    });

    body.addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.target;
      const button = form.querySelector('[type=submit], button');
      if (button) button.disabled = true;
      try {
        if (form.matches('[data-bridge-activate]')) {
          await api.workforceBridge.activate(siteId);
          await loadBridge();
          return;
        }
        if (!form.matches('[data-bridge-decide]')) return;
        const data = new FormData(form), action = data.get('decision');
        const decision = { action };
        if (action === 'link') {
          const target = form.bridge.records[Number(data.get('target'))];
          if (!target) throw new Error(copy.workforceTarget);
          Object.assign(decision, { id: target.id, revision: target.revision });
        }
        if (action === 'create') Object.assign(decision, { name: data.get('name'), reason: data.get('reason') });
        if (action === 'unresolved') decision.reason = data.get('reason');
        const batch = await api.workforceBridge.decide(siteId, {
          batchId: crypto.randomUUID(),
          decisions: [{ recordId: form.bridge.employeeId, field: form.bridge.field,
            revision: form.bridge.revision, decision }],
        });
        const applied = await api.workforceBridge.apply(siteId, batch.id);
        const failed = (applied.items ?? []).find(item => !['applied', 'matched', 'unresolved'].includes(item.status));
        if (failed) {
          body.insertAdjacentHTML('afterbegin', `<p role="alert">${esc(
            copy.workforceApplyFailed.replace('{status}', statusLabel(failed.status)))}</p>`);
          await loadBridge();
          return;
        }
        await loadBridge();
      } catch (value) {
        body.insertAdjacentHTML('afterbegin', `<p role="alert">${esc(bridgeError(value))}</p>`);
      } finally {
        if (button) button.disabled = false;
      }
    });

    workforce.addEventListener('toggle', () => { if (workforce.open && !loaded) void loadBridge(); });
  }

  void load();
}
