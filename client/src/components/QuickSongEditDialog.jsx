import SelectControl from './SelectControl.jsx';
import { t } from '../i18n/index.js';
import React from 'react';
import { EXTENDED_LANGUAGES, PRIMARY_LANGUAGES } from '../constants/language.js';
import { resolveCoverUrl } from '../utils.js';
import { isLocalCatalogSong } from '../utils/musicSource.js';
import { getCatalogSong, updateCatalogSong, uploadCatalogMedia } from '../services/catalogAdminApi.js';
import CatalogEntityList from './CatalogEntityList.jsx';
import CatalogSongAssignments from './CatalogSongAssignments.jsx';
import { createQuickSongPatch, songAssignmentDraft } from '../utils/quickSongEditPatch.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

export default function QuickSongEditDialog({ songId, onClose, onSaved, management = false }) {
  const titleRef = React.useRef(null);
  const uploadedCoverRef = React.useRef(null);
  const owner = React.useRef(0);
  const [song, setSong] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [file, setFile] = React.useState(null);
  const [previewUrl, setPreviewUrl] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');
  const [pickerView, setPickerView] = React.useState(null);
  const local = isLocalCatalogSong(song);
  const editable = local || song?.cataloged === true;
  const albumArtistId = draft?.creditedArtists?.find(item => item.id)?.id || '';
  const editableDuration = management && local;
  const resetCover = draft?.cover_url === null;
  const currentCover = previewUrl || (!resetCover && song?.cover_url && resolveCoverUrl(song.cover_url));

  const reload = React.useCallback(async () => {
    const generation = ++owner.current;
    setLoading(true);
    setError('');
    try {
      const detail = (await getCatalogSong(songId)).song;
      if (generation !== owner.current) return;
      setSong(detail);
      setDraft({ title: detail.title || '', language: detail.language || '', ...songAssignmentDraft(detail),
        ...(management && isLocalCatalogSong(detail) ? { duration: detail.duration ?? '' } : {}) });
      setFile(null);
      setPickerView(null);
      uploadedCoverRef.current = null;
      requestAnimationFrame(() => titleRef.current?.focus());
    } catch (cause) {
      if (generation === owner.current) setError(cause?.message || '歌曲信息加载失败。');
    } finally {
      if (generation === owner.current) setLoading(false);
    }
  }, [songId, management]);

  React.useEffect(() => { void reload(); return () => { owner.current += 1; }; }, [reload]);
  React.useEffect(() => {
    if (!file) { setPreviewUrl(null); return undefined; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const save = async (event) => {
    event.preventDefault();
    if (!song || !draft || saving) return;
    const generation = owner.current;
    const patch = createQuickSongPatch(song, draft);
    if (Object.keys(patch).length === 0 && !file) { onClose(); return; }
    setSaving(true);
    setError('');
    let stage = 'upload';
    try {
      if (file) {
        if (!uploadedCoverRef.current) {
          const uploaded = await uploadCatalogMedia('cover', file);
          uploadedCoverRef.current = uploaded.path || uploaded.url;
          if (!uploadedCoverRef.current) throw new Error('封面上传失败，请重试。');
        }
        if (generation !== owner.current) return;
        patch.cover_url = uploadedCoverRef.current;
      }
      stage = 'save';
      const updated = (await updateCatalogSong(songId, { ...patch, expectedVersion: song.version })).song;
      if (generation !== owner.current) return;
      onSaved(updated);
      onClose();
    } catch (cause) {
      setError(stage === 'save' && cause?.status === 409 ? '歌曲已被其他操作修改。请重新读取后再编辑。' : cause?.message || '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const handlePickerSelect = (item) => {
    if (!editable || !pickerView) return;
    if (pickerView.kind === 'albums') {
      setDraft(previous => ({ ...previous, release: item }));
    } else {
      setDraft(previous => {
        const next = [...(previous?.creditedArtists || [])];
        next[pickerView.index] = item;
        return { ...previous, creditedArtists: next };
      });
    }
    setPickerView(null);
  };

  const dialogTitle = pickerView
    ? (pickerView.kind === 'artists' ? t('选择歌手') : t('选择专辑'))
    : t('编辑歌曲信息');

  return (
    <SettingsEditDialog
      title={dialogTitle}
      size="medium"
      busy={saving}
      onClose={onClose}
      onBack={pickerView ? () => setPickerView(null) : null}
      closeOnBackdrop={!pickerView}
    >
      {pickerView && editable && draft ? (
        <CatalogEntityList
          key={`${pickerView.kind}:${pickerView.index ?? 'album'}:${pickerView.kind === 'albums' ? albumArtistId : ''}`}
          kind={pickerView.kind}
          artistId={pickerView.kind === 'albums' ? albumArtistId : ''}
          allowAllAlbums={pickerView.kind === 'albums'}
          initialQuery={pickerView.q || ''}
          excluded={pickerView.kind === 'artists' ? (draft.creditedArtists || []).map(item => item.id) : []}
          liveSearch
          quickCreate
          onSelect={handlePickerSelect}
        />
      ) : (
        <form onSubmit={save} className="space-y-3 sm:space-y-4">
          {loading ? <p role="status" className="py-8 text-center text-sm text-[var(--muted)]">{t('正在读取歌曲…')}</p> : song && draft ? <>
            <div className="flex items-center gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-2 sm:p-3.5">
              {currentCover ? <PrivateCoverImage src={currentCover} alt={t('当前歌曲封面预览')} className="h-12 w-12 shrink-0 sm:h-16 sm:w-16 rounded-lg object-cover border border-[var(--line)]" /> : <span className="flex h-12 w-12 shrink-0 sm:h-16 sm:w-16 items-center justify-center rounded-lg bg-[var(--line)] text-xs text-[var(--muted)]">{t('无封面')}</span>}
              <div className="min-w-0 flex-1">
                <strong className="block truncate text-sm font-semibold text-[var(--ink)]">{song.title}</strong>
                <span className="block truncate text-xs text-[var(--muted)] mt-0.5">{song.artist || t('未知歌手')}</span>
                <div className="mt-1 flex flex-wrap items-center gap-2 sm:mt-2">
                  <label className="settings-button cursor-pointer">
                    <span>{currentCover ? t('替换封面') : t('上传封面')}</span>
                    <input type="file" accept=".jpg,.jpeg,.png,.webp" className="sr-only" disabled={saving} onChange={event => {
                      const selected = event.target.files?.[0];
                      if (!selected) return;
                      event.target.value = '';
                      uploadedCoverRef.current = null;
                      setFile(selected);
                    }} />
                  </label>
                  {file ? <SettingsButton variant="quiet" disabled={saving}
                    onClick={() => { setFile(null); uploadedCoverRef.current = null; }}>{t('取消替换')}</SettingsButton>
                    : !resetCover && (local ? song.cover_url : song.customCover) &&
                      <SettingsButton variant="quiet" disabled={saving} onClick={() => setDraft(old => ({ ...old, cover_url: null }))}>
                        {local ? t('移除封面') : t('恢复来源封面')}
                      </SettingsButton>}
                  {!file && resetCover && <span className="text-xs text-[var(--muted)]">
                    {local ? t('移除封面') : t('保存后恢复来源封面')}
                  </span>}
                </div>
              </div>
            </div>
            <label className="block"><span className="settings-field-label">{t('歌曲标题')}</span><input ref={titleRef} disabled={saving} required maxLength={300} value={draft.title} onChange={(event) => setDraft((old) => ({ ...old, title: event.target.value }))} className="settings-field" /></label>
            <CatalogSongAssignments song={song} draft={draft} disabled={saving}
              onOpenPicker={setPickerView}
              onChange={patch => setDraft(previous => ({ ...previous, ...patch }))} />
            <div className={editableDuration ? 'settings-form-grid' : ''}>
              {editableDuration && <label className="block">
                <span className="settings-field-label">{t('时长（秒）')}</span>
                <input type="number" min="0" step="any" disabled={saving} value={draft.duration}
                  onChange={event => setDraft(old => ({ ...old, duration: event.target.value }))} className="settings-field" />
              </label>}
              <div>
                <span className="settings-field-label">{t('歌曲语言')}</span>
                <SelectControl aria-label={t('歌曲语言')} value={draft.language} disabled={saving}
                  onChange={event => setDraft(old => ({ ...old, language: event.target.value }))} className="settings-field">
                  <option value="">{t('未设置')}</option>
                  <optgroup label={t('常用语种')}>
                    {PRIMARY_LANGUAGES.map(({ code, label }) => <option key={code} value={code}>{t(label)}</option>)}
                  </optgroup>
                  <optgroup label={t('其他语种')}>
                    {EXTENDED_LANGUAGES.map(({ code, label }) => <option key={code} value={code}>{t(label)}</option>)}
                  </optgroup>
                </SelectControl>
              </div>
            </div>
          </> : null}
          {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3.5 py-2.5 text-sm text-[var(--danger)]"><span>{t(error)}</span><button type="button" onClick={() => void reload()} disabled={saving} className="font-medium underline">{t('重新读取')}</button></div>}
          <SettingsActions className="settings-actions--footer sticky -bottom-5 bg-[var(--surface-raised)] pb-1">
            <SettingsButton closeDialog variant="quiet" disabled={saving}>{t('取消')}</SettingsButton>
            <SettingsButton type="submit" variant="primary" disabled={!draft?.title.trim() || loading || saving}>{saving ? t('保存中…') : t('保存修改')}</SettingsButton>
          </SettingsActions>
        </form>
      )}
    </SettingsEditDialog>
  );
}
