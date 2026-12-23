import React from 'react';
import { X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { createCatalogEntity, getCatalogEntity, updateCatalogEntity } from '../services/catalogAdminApi.js';
import { identityChanges, identityDraft } from '../utils/catalogIdentity.js';
import CatalogEntityList, { CatalogIdentity } from './CatalogEntityList.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsInput, SettingsTextarea } from './SettingsReadOnly.jsx';

function titleFor(kind, create) {
  if (kind === 'artists') return create ? t('新建本地歌手') : t('编辑歌手');
  return create ? t('新建本地专辑') : t('编辑专辑');
}

function EntityForm({ kind, item, initialName, fromPicker, artistId = '', artistName = '', onClose, onSaved, reload }) {
  const [draft, setDraft] = React.useState(() => identityDraft(
    item || (kind === 'albums' && artistId ? { artistId, artist: artistName || artistId } : null), initialName));
  const [picking, setPicking] = React.useState(false);
  const [failure, setFailure] = React.useState(null);
  const [saving, setSaving] = React.useState(false);
  const pending = React.useRef(false);
  const artist = kind === 'artists';
  const local = !item || item.source === 'local';
  const linked = item?.canonicalArtistId && item.canonicalArtistId !== item.id;
  const update = change => setDraft(previous => ({ ...previous, ...change }));
  const changes = identityChanges(kind, item, draft);
  const canSave = !saving && failure?.status !== 409 && draft.originalName.trim() && Object.keys(changes).length > 0;

  async function save(event) {
    event.preventDefault();
    // The chooser can be opened from a track form. Only this entity is saved here.
    event.stopPropagation();
    if (!canSave || pending.current) return;
    pending.current = true;
    setSaving(true);
    setFailure(null);
    try {
      const saved = item
        ? await updateCatalogEntity(kind, item, changes)
        : await createCatalogEntity(kind, changes);
      window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', { detail: { identityChanged: Boolean(item) } }));
      onSaved(saved);
    } catch (error) {
      setFailure(error);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return <SettingsEditDialog title={titleFor(kind, !item)} busy={saving} onClose={onClose}>
    <form className="space-y-4" onSubmit={save}>
      {item ? <div className="flex items-center gap-3">
        <CatalogIdentity kind={kind} item={item} />
      </div> : <label className="block">
        <span className="settings-field-label">{artist ? t('歌手名称') : t('专辑名称')}</span>
        <SettingsInput className="settings-field" required maxLength={256} value={draft.originalName}
          onChange={event => update({ originalName: event.target.value })} />
      </label>}
      {!linked && <label className="block">
        <span className="settings-field-label">{t('展示名')}</span>
        <SettingsInput className="settings-field" maxLength={256} value={draft.displayName}
          placeholder={draft.originalName} onChange={event => update({ displayName: event.target.value })} />
      </label>}
      <label className="block">
        <span className="settings-field-label">{t('别名，每行一个')}</span>
        <SettingsTextarea className="settings-field min-h-20 resize-y" rows={3} value={draft.aliases}
          onChange={event => update({ aliases: event.target.value })} />
      </label>
      {local && artist && <SettingsToggle label={t('导入时优先匹配这位同名歌手')}
        checked={draft.defaultForName} onChange={event => update({ defaultForName: event.target.checked })} />}
      {!artist && <>
        <label className="block">
          <span className="settings-field-label">{t('发行年份')}</span>
          <SettingsInput className="settings-field" type="number" inputMode="numeric" min="1000" max="9999"
            value={draft.year} onChange={event => update({ year: event.target.value })} />
        </label>
        <div>
          <span className="settings-field-label">{t('专辑艺人')}</span>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {draft.artist && <CatalogIdentity kind="artists" item={draft.artist} />}
            <SettingsButton disabled={saving} onClick={() => setPicking(true)}>{t('选择歌手')}</SettingsButton>
            {draft.artist && <SettingsButton aria-label={t('移除专辑艺人')} disabled={saving}
              onClick={() => update({ artist: null })}><X size={16} /></SettingsButton>}
          </div>
        </div>
      </>}
      {failure && <div role="alert" className="app-inline-notice">
        {failure.status === 409 ? <>
          <span>{t('资料已更新，请重新读取后再编辑。')}</span>
          <SettingsButton onClick={reload}>{t('重新读取')}</SettingsButton>
        </> : <span>{failure.status === 400 ? t('请检查名称、别名或年份。') : t('保存失败，请重试。')}</span>}
      </div>}
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={saving}>{t('取消')}</SettingsButton>
        <SettingsButton type="submit" variant="primary" disabled={!canSave}>{saving ? t('保存中…') : t('保存')}</SettingsButton>
      </SettingsActions>
    </form>
    {picking && <CatalogPicker kind="artists" source={local ? 'local' : ''}
      onClose={() => setPicking(false)} onSelect={person => { update({ artist: person }); setPicking(false); }} />}
  </SettingsEditDialog>;
}

function EntityDetails({ id, kind, onClose, onSaved }) {
  const load = React.useCallback(signal => getCatalogEntity(kind, id, signal), [kind, id]);
  const { data, loading, error, refresh } = useSettingsResource(load);
  const reload = () => void refresh().catch(() => {});
  if (!data || error) return <SettingsEditDialog title={titleFor(kind, false)} onClose={onClose}>
    {loading ? <p role="status">{t('加载中…')}</p> : <div role="alert" className="app-inline-notice">
      <span>{t('曲库数据加载失败，请重试。')}</span>
      <SettingsButton onClick={reload}>{t('重试')}</SettingsButton>
    </div>}
  </SettingsEditDialog>;
  return <EntityForm key={data.updatedAt} item={data} kind={kind} onClose={onClose} onSaved={onSaved} reload={reload} />;
}

export function CatalogEntityDialog(props) {
  return props.id ? <EntityDetails {...props} /> : <EntityForm {...props} />;
}

export function CatalogPicker({ kind, initialQuery, excluded, onSelect, onClose, source = '', artistId = '', artistName = '', allowAllAlbums = false }) {
  const [creating, setCreating] = React.useState(null);
  if (creating !== null) return <EntityForm kind={kind} initialName={creating} fromPicker
    artistId={kind === 'albums' ? artistId : ''} artistName={artistName}
    onClose={() => setCreating(null)} onSaved={onSelect} />;
  return <SettingsEditDialog title={kind === 'artists' ? t('选择歌手') : t('选择专辑')} onClose={onClose}>
    <CatalogEntityList kind={kind} fixedSource={source} initialQuery={initialQuery} excluded={excluded}
      artistId={kind === 'albums' ? artistId : ''} allowAllAlbums={allowAllAlbums}
      onCreate={!source || source === 'local' ? setCreating : null} onSelect={onSelect} />
  </SettingsEditDialog>;
}
