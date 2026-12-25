import React from 'react';
import { ArrowUp, X } from 'lucide-react';
import { t } from '../i18n/index.js';
import { CatalogPicker } from './CatalogEntityDialog.jsx';
import { CatalogIdentity } from './CatalogEntityList.jsx';
import { SettingsButton } from './SettingsControls.jsx';
import { entityName } from '../utils/catalogIdentity.js';
import { isLocalCatalogSong } from '../utils/musicSource.js';

export default function CatalogSongAssignments({ song, draft, onChange, disabled, onOpenPicker = null }) {
  const [picker, setPicker] = React.useState(null);
  const editable = isLocalCatalogSong(song) || song?.cataloged === true;
  const { creditedArtists: artists, release } = draft;
  const selectedArtist = artists.find(item => item.id);
  const selectedArtistId = selectedArtist?.id || '';
  const openPicker = next => {
    if (!editable) return;
    if (onOpenPicker) onOpenPicker(next);
    else setPicker(next);
  };
  const choose = item => {
    if (!editable) return;
    if (picker.kind === 'albums') onChange({ release: item });
    else {
      const next = [...artists];
      next[picker.index] = item;
      onChange({ creditedArtists: next });
    }
    setPicker(null);
  };
  function moveUp(index) {
    if (!editable) return;
    const next = [...artists];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    onChange({ creditedArtists: next });
  }
  const originalArtist = song.originalArtist || song.artist;
  const originalAlbum = song.originalAlbum || song.album;
  return <div className="space-y-2">
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="settings-field-label mb-0">{t('歌手')}</span>
        {editable && <SettingsButton variant="quiet" disabled={disabled}
          onClick={() => openPicker({ kind: 'artists', index: artists.length, q: artists.length ? '' : originalArtist })}>
          {t('添加歌手')}
        </SettingsButton>}
      </div>
      {artists.map((person, index) => <div key={person.id ?? person.keepIndex} className="flex min-w-0 items-center gap-1">
        {editable ? <>
          <button type="button" disabled={disabled} aria-label={t('更换歌手 {p0}', { p0: entityName(person) })}
            onClick={() => openPicker({ kind: 'artists', index, q: entityName(person) })}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl py-1 pr-1 hover:bg-[var(--surface)]">
            <CatalogIdentity item={person} kind="artists" compact />
          </button>
          {index > 0 && <SettingsButton variant="quiet" disabled={disabled} onClick={() => moveUp(index)}
            aria-label={t('上移歌手 {p0}', { p0: entityName(person) })}><ArrowUp size={16} /></SettingsButton>}
          <SettingsButton variant="quiet" disabled={disabled}
            aria-label={t('移除歌手 {p0}', { p0: entityName(person) })}
            onClick={() => onChange({ creditedArtists: artists.filter((_, position) => position !== index) })}>
            <X size={16} />
          </SettingsButton>
        </> : <div className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-1">
          <CatalogIdentity item={person} kind="artists" compact />
        </div>}
      </div>)}
      {!artists.length && originalArtist && <p className="break-words text-xs text-[var(--muted)]">
        {t('原始标签：{p0}', { p0: originalArtist })}
      </p>}
    </div>
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="settings-field-label mb-0">{t('专辑')}</span>
        {editable && <SettingsButton variant="quiet" disabled={disabled}
          onClick={() => openPicker({ kind: 'albums', q: entityName(release) || originalAlbum })}>
          {t('选择专辑')}
        </SettingsButton>}
      </div>
      {release ? <div className="flex min-w-0 items-center gap-2 py-1">
        <CatalogIdentity item={release} kind="albums" compact />
        {editable && <SettingsButton variant="quiet" disabled={disabled} aria-label={t('移除专辑关联')}
          onClick={() => onChange({ release: null })}><X size={16} /></SettingsButton>}
      </div> : <p className="break-words text-xs text-[var(--muted)]">
        {originalAlbum ? t('原始标签：{p0}', { p0: originalAlbum }) : t('无专辑')}
      </p>}
    </div>
    {editable && !onOpenPicker && picker && <CatalogPicker kind={picker.kind} source="" initialQuery={picker.q || ''}
      artistId={picker.kind === 'albums' ? selectedArtistId : ''} artistName={selectedArtist?.name || ''} allowAllAlbums={picker.kind === 'albums'}
      excluded={picker.kind === 'artists' ? artists.map(item => item.id) : []}
      onSelect={choose} onClose={() => setPicker(null)} />}
  </div>;
}
