import React from 'react';
import { ChevronLeft, ChevronRight, CircleMinus, Edit3, Music, Search, Trash2, X } from 'lucide-react';
import { getLanguageLabel } from '../constants/language.js';
import { t } from '../i18n/index.js';
import { deleteCatalogSong, listCatalogSongs } from '../services/catalogAdminApi.js';
import { formatDuration, resolveCoverUrl } from '../utils.js';
import { trackSourceLabel } from '../utils/catalogIdentity.js';
import { createLatestRequest } from '../utils/latestRequest.js';
import { isLocalCatalogSong } from '../utils/musicSource.js';
import { publishSongUpdate } from '../utils/quickSongEditPatch.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import QuickSongEditDialog from './QuickSongEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsInput, SettingsWriteButton } from './SettingsReadOnly.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';

export default function AdminCatalogSection({ source = 'all' } = {}) {
  const [cursors, setCursors] = React.useState([null]);
  const cursor = cursors.at(-1);
  const [query, setQuery] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [list, setList] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [listError, setListError] = React.useState('');
  const [message, setMessage] = React.useState('');
  const [editingId, setEditingId] = React.useState(null);
  const [removing, setRemoving] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [removeError, setRemoveError] = React.useState('');
  const listRequest = React.useRef(createLatestRequest());
  const lastCount = React.useRef(null);

  const load = React.useCallback(async ({ refreshTotal = false } = {}) => {
    const isCurrent = listRequest.current.begin();
    setLoading(true);
    setListError('');
    try {
      const includeTotal = refreshTotal || lastCount.current?.search !== search || lastCount.current?.source !== source;
      const result = await listCatalogSongs({ cursor, q: search, source, includeTotal });
      if (!isCurrent()) return;
      if (includeTotal) lastCount.current = { source, search, total: result.total ?? null };
      if (cursor && !result.songs.length) {
        setCursors(stack => stack.slice(0, -1));
        return;
      }
      setList({ ...result, search, total: lastCount.current?.total ?? null });
    } catch (error) {
      if (isCurrent()) setListError(error.message || '曲库数据加载失败，请重试。');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [cursor, search, source]);

  React.useEffect(() => {
    void load();
    const refresh = event => {
      const removed = event.detail?.removedId;
      if (removed) setList(previous => previous && ({
        ...previous, songs: previous.songs.filter(item => item.id !== removed), total: null,
      }));
      lastCount.current = null;
      void load();
    };
    window.addEventListener('flaretune:catalog-song-updated', refresh);
    return () => {
      listRequest.current.invalidate();
      window.removeEventListener('flaretune:catalog-song-updated', refresh);
    };
  }, [load]);

  function applySearch(value) {
    setMessage('');
    setQuery(value);
    setSearch(value.trim());
    setCursors([null]);
    if (!cursor && search === value.trim()) void load({ refreshTotal: true });
  }

  async function confirmRemove() {
    if (busy || !removing) return;
    setBusy(true);
    setRemoveError('');
    try {
      await deleteCatalogSong(removing.id, removing.version);
      const local = isLocalCatalogSong(removing);
      window.dispatchEvent(new CustomEvent('flaretune:catalog-song-updated', {
        detail: { removedId: removing.id, identityChanged: !local },
      }));
      setMessage(local
        ? t('{p0}元数据已删除；关联媒体文件已安全保留。', { p0: t('歌曲「{p0}」', { p0: removing.title }) })
        : t('《{title}》已移出曲库。', { title: removing.title }));
      setRemoving(null);
    } catch (error) {
      setRemoveError(error.message || '曲库操作失败');
      if (error.status === 409 || error.status === 404) void load({ refreshTotal: true });
    } finally {
      setBusy(false);
    }
  }

  const items = list?.songs ?? [];
  const localRemoval = removing && isLocalCatalogSong(removing);
  const searchLabel = t('搜索标题、歌手或专辑…');
  return <div className="admin-catalog min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <form className="flex min-w-0 flex-1 basis-52 items-center gap-2"
        onSubmit={event => { event.preventDefault(); applySearch(query); }}>
        <SettingsInput type="text" className="settings-field min-w-0 flex-1" value={query} maxLength={256}
          aria-label={searchLabel} placeholder={searchLabel} allowInReadOnly onChange={event => setQuery(event.target.value)} />
        {(query || search) && <SettingsButton variant="quiet" aria-label={t('清除搜索条件')}
          onClick={() => applySearch('')}><X size={16} /></SettingsButton>}
        <SettingsButton type="submit" aria-label={t('搜索')} title={t('搜索')}><Search size={16} /></SettingsButton>
      </form>
      {list?.search === search && list.total != null && <span className="text-xs text-[var(--muted)]">
        {t('{p0} 首歌曲', { p0: list.total })}
      </span>}
    </div>
    {listError && <div role="alert" className="app-inline-notice text-sm text-[var(--danger)]">
      <span>{t(listError)}</span><SettingsButton disabled={loading} onClick={() => void load()}>{t('重试')}</SettingsButton>
    </div>}
    {loading && list && <p role="status" className="text-xs text-[var(--muted)]">{t('正在更新曲库数据…')}</p>}
    {message && <div role="status" className="flex items-center justify-between gap-3 border-b border-[var(--line)] pb-2 text-sm text-[var(--ink)]">
      <span className="min-w-0 break-words">{message}</span>
      <SettingsButton variant="quiet" aria-label={t('关闭')} onClick={() => setMessage('')}><X size={16} /></SettingsButton>
    </div>}
    {loading && !list && <SettingsSkeleton compact rows={5} label="正在加载曲库数据…" />}
    {!loading && !listError && !items.length && <p role="status" className="py-6 text-center text-sm text-[var(--muted)]">
      {t('暂无符合条件的歌曲')}
    </p>}
    <div className="divide-y divide-[var(--line)]" aria-busy={loading}>
      {items.map(item => {
        const local = isLocalCatalogSong(item);
        const removeLabel = local ? t('删除') : t('移出曲库');
        const details = [item.artist || t('未知歌手'), item.album, item.duration && formatDuration(item.duration)].filter(Boolean).join(' · ');
        return <div key={item.id} className="flex min-w-0 items-center gap-2 py-2.5 sm:gap-3 sm:px-2">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--surface)]">
            {item.cover_url ? <PrivateCoverImage src={resolveCoverUrl(item.cover_url)} alt="" className="h-full w-full object-cover" loading="lazy" />
              : <Music size={16} className="text-[var(--muted)]" />}
          </div>
          <div className="min-w-0 flex-1">
            <strong className="block truncate text-sm font-semibold" title={item.title}>{item.title}</strong>
            <p className="truncate text-xs text-[var(--muted)]" title={details}>{details}</p>
            {(source === 'all' || item.language) && <p className="mt-0.5 truncate text-xs text-[var(--muted)]">
              {[source === 'all' && trackSourceLabel(item), item.language && getLanguageLabel(item.language)].filter(Boolean).join(' · ')}
            </p>}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <SettingsWriteButton type="button" title={t('编辑歌曲信息')} aria-label={t('编辑歌曲信息') + ' · ' + item.title}
              className="grid h-10 w-10 place-items-center rounded-xl text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--ink)]"
              onClick={() => { setMessage(''); setEditingId(item.id); }}><Edit3 size={16} /></SettingsWriteButton>
            <SettingsWriteButton type="button" title={removeLabel} aria-label={removeLabel + ' · ' + item.title}
              className="grid h-10 w-10 place-items-center rounded-xl text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--danger)]"
              onClick={() => { setMessage(''); setRemoveError(''); setRemoving(item); }}>
              {local ? <Trash2 size={16} /> : <CircleMinus size={16} />}
            </SettingsWriteButton>
          </div>
        </div>;
      })}
    </div>
    {(cursors.length > 1 || list?.nextCursor) && <SettingsActions>
      <SettingsButton disabled={loading || cursors.length <= 1} aria-label={t('上一页')}
        onClick={() => setCursors(stack => stack.slice(0, -1))}><ChevronLeft size={16} /></SettingsButton>
      <span className="text-xs text-[var(--muted)]">{cursors.length}</span>
      <SettingsButton disabled={loading || !!listError || !list?.nextCursor} aria-label={t('下一页')}
        onClick={() => setCursors(stack => [...stack, list.nextCursor])}><ChevronRight size={16} /></SettingsButton>
    </SettingsActions>}
    {editingId && <QuickSongEditDialog key={editingId} songId={editingId} management onClose={() => setEditingId(null)}
      onSaved={song => { publishSongUpdate(song); setMessage(t('歌曲信息已更新')); }} />}
    {removing && <SettingsEditDialog title={localRemoval ? t('确认删除') : t('移出曲库')} busy={busy}
      onClose={() => setRemoving(null)} message={removeError}>
      <strong className="block break-words text-sm">{removing.title}</strong>
      <p className="mb-3 break-words text-xs text-[var(--muted)]">{[trackSourceLabel(removing), removing.artist, removing.album].filter(Boolean).join(' · ')}</p>
      <p className="text-sm leading-relaxed">
        {localRemoval ? t('仅删除歌曲元数据，媒体文件会保留。有其他引用时无法删除。')
          : t('移出后会清除这首歌在 FlareTune 中的手动修改。来源歌曲、收藏、歌单、历史和歌词都会保留。')}
      </p>
      {!localRemoval && <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
        {t('下次有效收听、新增收藏或加入歌单时，这首歌可以重新入库。')}
      </p>}
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
        <SettingsButton variant="danger" disabled={busy} onClick={confirmRemove}>
          {localRemoval ? (busy ? t('正在删除…') : t('确认删除')) : (busy ? t('正在移出…') : t('移出曲库'))}
        </SettingsButton>
      </SettingsActions>
    </SettingsEditDialog>}
  </div>;
}
