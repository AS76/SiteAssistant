import { mountPlaceSelector } from './place-selector.mjs';

export function mountTaskLocationFields(root, { api, site, current, areaInput, area = '', allowEmpty = true,
  allowAssetOnly = false, showAsset = true, t }) {
  root.innerHTML = '<div data-place></div><input type="hidden" name="placeId"><label class="field"><span></span>' +
    '<select name="assetId"></select></label><button type="button" data-asset-place hidden></button>' +
    '<p role="status" data-asset-status></p><button type="button" data-asset-retry hidden></button>';
  const place = root.querySelector('[name=placeId]');
  const asset = root.querySelector('[name=assetId]');
  const suggest = root.querySelector('[data-asset-place]');
  const retry = root.querySelector('[data-asset-retry]');
  const status = root.querySelector('[data-asset-status]');
  asset.closest('label').hidden = !showAsset;
  asset.disabled = !showAsset;
  const doc = root.ownerDocument;
  const option = (label, value) => {
    const result = doc.createElement('option');
    result.textContent = label;
    result.value = value;
    return result;
  };
  root.querySelector('label span').textContent = t('taskLocationAsset');
  suggest.textContent = t('taskLocationUseAssetPlace');
  retry.textContent = t('retry');
  place.value = current?.place_id ?? '';
  const currentAsset = current?.asset;
  const assetLabel = row => `${row.tag} · ${row.name}`;
  asset.add(option(t('placeNoSelection'), ''));
  if (currentAsset) {
    asset.add(option(assetLabel(currentAsset), currentAsset.id));
    asset.value = currentAsset.id;
  }

  let assets = [];
  const updateSuggestion = () => {
    const candidate = assets.find(row => row.id === asset.value)?.place_id;
    suggest.hidden = !candidate || candidate === place.value;
    status.textContent = '';
  };
  const selector = mountPlaceSelector(root.querySelector('[data-place]'), {
    api, siteId: site.id, siteName: site.name, value: current?.place_id, area: areaInput?.value ?? area, t, allowEmpty,
    initialLabel: current && `${current.place.name}${current.place.status === 'archived' ? ` · ${t('placeArchived')}` : ''}`,
    searchOnServer: true,
    onSelect(id) {
      place.value = id ?? '';
      if (!id && !allowAssetOnly) asset.value = '';
      updateSuggestion();
    },
  });
  areaInput?.addEventListener('input', () => selector.setLegacyArea(areaInput.value));
  asset.addEventListener('change', updateSuggestion);
  suggest.addEventListener('click', () => {
    const candidate = assets.find(row => row.id === asset.value)?.place_id;
    if (!selector.selectPlace(candidate)) status.textContent = t('taskLocationUnavailable');
  });

  async function loadAssets() {
    retry.hidden = true;
    try {
      const rows = await api.listAssets(site.id);
      const selected = asset.value;
      assets = rows.filter(row => ['planned', 'installed'].includes(row.status));
      const selectable = currentAsset && !assets.some(row => row.id === currentAsset.id) ? [currentAsset, ...assets] : assets;
      asset.replaceChildren(option(t('placeNoSelection'), ''), ...selectable.map(row => option(assetLabel(row), row.id)));
      asset.value = selected;
      updateSuggestion();
    } catch {
      status.textContent = t('taskLocationAssetLoadError');
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', loadAssets);
  if (showAsset) void loadAssets();
}
