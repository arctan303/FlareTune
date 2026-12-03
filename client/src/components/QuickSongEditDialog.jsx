import SelectControl from './SelectControl.jsx';
import { t } from '../i18n/index.js';
import React from 'react';
import { ALL_LANGUAGES } from '../constants/language.js';
import { resolveCoverUrl } from '../utils.js';
import { getCatalogSong, updateCatalogSong, uploadCatalogMedia } from '../services/catalogAdminApi.js';
import { createQuickSongPatch } from '../utils/quickSongEditPatch.js';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

const editableFields = ['title', 'artist', 'album', 'language'];

export default function QuickSongEditDialog({ songId, onClose, onSaved }) {
  const titleRef = React.useRef(null);
  const uploadedCoverRef = React.useRef(null);
  const [song, setSong] = React.useState(null);
  const [draft, setDraft] = React.useState(null);
  const [file, setFile] = React.useState(null);
  const [previewUrl, setPreviewUrl] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  const reload = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const detail = (await getCatalogSong(songId)).song;
      setSong(detail);
      setDraft(Object.fromEntries(editableFields.map((key) => [key, detail[key] || ''])));
      setFile(null);
      uploadedCoverRef.current = null;
      requestAnimationFrame(() => titleRef.current?.focus());
    } catch (cause) {
      setError(cause?.message || '歌曲信息加载失败。');
    } finally {
      setLoading(false);
    }
  }, [songId]);

  React.useEffect(() => { void reload(); }, [reload]);
  React.useEffect(() => {
    if (!file) { setPreviewUrl(null); return undefined; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const save = async (event) => {
    event.preventDefault();
    if (!song || !draft || saving) return;
    const patch = createQuickSongPatch(song, draft);
    if (Object.keys(patch).length === 0 && !file) { onClose(); return; }
    setSaving(true);
    setError('');
    let stage = 'upload';
    try {
      if (file) {
        uploadedCoverRef.current ||= (await uploadCatalogMedia('cover', file)).url;
        patch.cover_url = uploadedCoverRef.current;
      }
      stage = 'save';
      const updated = (await updateCatalogSong(songId, { ...patch, expectedVersion: song.version })).song;
      onSaved(updated);
      onClose();
    } catch (cause) {
      setError(stage === 'save' && cause?.status === 409 ? '歌曲已被其他操作修改。请重新读取后再编辑。' : cause?.message || '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsEditDialog title={t('编辑歌曲信息')} size="medium" busy={saving} onClose={onClose} closeOnBackdrop>
      <form onSubmit={save} className="space-y-4">
        {loading ? <p role="status" className="py-8 text-center text-sm text-[var(--muted)]">{t('正在读取歌曲…')}</p> : song && draft ? <>
          <div className="flex items-center gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3.5">
            {previewUrl || song.cover_url ? <PrivateCoverImage src={previewUrl || resolveCoverUrl(song.cover_url)} alt={t('当前歌曲封面预览')} className="h-16 w-16 shrink-0 rounded-lg object-cover border border-[var(--line)]" /> : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-[var(--line)] text-xs text-[var(--muted)]">{t('无封面')}</span>}
            <div className="min-w-0 flex-1">
              <strong className="block truncate text-sm font-semibold text-[var(--ink)]">{song.title}</strong>
              <span className="block truncate text-xs text-[var(--muted)] mt-0.5">{song.artist || t('未知歌手')}</span>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="settings-button cursor-pointer">
                  <span>{t('替换封面')}</span>
                  <input type="file" accept=".jpg,.jpeg,.png,.webp" className="sr-only" onChange={(event) => { setFile(event.target.files?.[0] || null); uploadedCoverRef.current = null; }} />
                </label>
                {file && <span className="truncate text-xs text-[var(--muted)]">{file.name}</span>}
              </div>
            </div>
          </div>
          <label className="block"><span className="settings-field-label">{t('歌曲标题')}</span><input ref={titleRef} required maxLength={300} value={draft.title} onChange={(event) => setDraft((old) => ({ ...old, title: event.target.value }))} className="settings-field" /></label>
          <div className="settings-form-grid">
            <label className="block min-w-0"><span className="settings-field-label">{t('歌手')}</span><input maxLength={300} value={draft.artist} onChange={(event) => setDraft((old) => ({ ...old, artist: event.target.value }))} className="settings-field" /></label>
            <label className="block min-w-0"><span className="settings-field-label">{t('专辑')}</span><input maxLength={300} value={draft.album} onChange={(event) => setDraft((old) => ({ ...old, album: event.target.value }))} className="settings-field" /></label>
          </div>
          <div><span className="settings-field-label">{t('歌曲语言')}</span><SelectControl aria-label={t('歌曲语言')} value={draft.language} onChange={(event) => setDraft((old) => ({ ...old, language: event.target.value }))} className="settings-field"><option value="">{t('未设置')}</option>{ALL_LANGUAGES.map(({ code, label }) => <option key={code} value={code}>{t(label)}</option>)}</SelectControl></div>
        </> : null}
        {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-rose-500/10 px-3.5 py-2.5 text-sm text-[var(--danger)]"><span>{t(error)}</span><button type="button" onClick={() => void reload()} disabled={saving} className="font-medium underline">{t('重新读取')}</button></div>}
        <SettingsActions className="settings-actions--footer">
          <SettingsButton closeDialog variant="quiet" disabled={saving}>{t('取消')}</SettingsButton>
          <SettingsButton type="submit" variant="primary" disabled={!song || loading || saving}>{saving ? t('保存中…') : t('保存修改')}</SettingsButton>
        </SettingsActions>
      </form>
    </SettingsEditDialog>
  );
}
