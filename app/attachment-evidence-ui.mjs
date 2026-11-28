const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const originLabels = { task: 'tasks', diary: 'diary', site: 'site', deviation: 'deviations' };
const sourceLabels = { file: 'attachmentSourceFile', camera: 'attachmentSourceCamera' };

export async function loadEvidence(root, read, { baseUrl, t, time }) {
  const label = key => escape(t(key));
  const fact = (key, value) => `<div><dt>${label(key)}</dt><dd>${value}</dd></div>`;
  const retry = () => {
    root.innerHTML = `<p role="alert">${label('attachmentEvidenceError')}</p><button type="button">${label('retry')}</button>`;
    root.querySelector('button').addEventListener('click', () => void loadEvidence(root, read, { baseUrl, t, time }));
  };
  root.innerHTML = `<p role="status">${label('loading')}</p>`;
  try {
    const files = await read();
    if (!root.isConnected) return;
    root.innerHTML = files.length ? `<ul class="places-history">${files.map(file => {
      const origin = label(originLabels[file.entity_type]);
      const owner = file.entity_type === 'task'
        ? `<button type="button" data-command="detail" data-id="${escape(file.entity_id)}">${origin}</button>`
        : file.entity_type === 'deviation' ? `<button type="button" data-command="core-detail" data-module="deviations" data-id="${escape(file.entity_id)}">${origin}</button>`
          : origin;
      const source = file.provenance?.source;
      const sourceName = source && Object.hasOwn(sourceLabels, source) ? label(sourceLabels[source]) : escape(source);
      return `<li>
        <a href="${escape(baseUrl)}/api/attachments/${encodeURIComponent(file.id)}">${escape(file.filename)}</a>
        <dl class="places-facts">
          ${fact('attachmentEvidenceOwner', owner)}
          ${fact('attachmentUploadedBy', escape(file.uploader_name || t('attachmentProvenanceUnknown')))}
          ${fact('attachmentUploadedAt', time(file.created_at))}
          ${file.provenance ? fact('attachmentEvidenceSource', sourceName) +
            fact('attachmentProvenanceReason', escape(file.provenance.reason)) : fact('attachmentEvidenceSource', label('attachmentProvenanceUnknown'))}
        </dl>
        <ul>${file.locations.map(location => {
          const path = location.recorded_path.map(node => node.name).join(' › ');
          const place = location.place
            ? `${escape(location.place.name)} · ${label(location.place.status === 'archived' ? 'placeArchived' : 'placeActive')}` : '';
          const asset = location.asset
            ? `${escape(location.asset.tag)} · ${escape(location.asset.name)} · ${label(`assetStatus_${location.asset.status}`)}${location.asset.archived_at ? ` · ${label('placeArchived')}` : ''}` : '';
          return `<li>
            ${label(location.source === 'task' ? 'attachmentContextTask' : 'attachmentContextExplicit')} · ${time(location.linked_at)}
            ${location.ended_at ? ` · ${label(location.end_action === 'removed' ? 'attachmentContextRemoved' : 'attachmentContextReplaced')} · ${time(location.ended_at)}` : ''}
            ${path ? `<div>${label('attachmentRecordedPath')} · ${escape(path)}</div>` : ''}
            ${place ? `<div>${place}</div>` : ''}${asset ? `<div>${asset}</div>` : ''}
          </li>`;
        }).join('')}</ul>
      </li>`;
    }).join('')}</ul>` : `<p>${label('attachmentEvidenceEmpty')}</p>`;
  } catch {
    if (root.isConnected) retry();
  }
}
