import React from 'react';
import { t } from '../i18n/index.js';
import AdminCatalogSection from './AdminCatalogSection.jsx';
import { CatalogEntityDialog } from './CatalogEntityDialog.jsx';
import CatalogEntityList from './CatalogEntityList.jsx';
import { SettingsButton } from './SettingsControls.jsx';

export default function CatalogManagement({ source }) {
  const [kind, setKind] = React.useState('tracks');
  const [editing, setEditing] = React.useState(null);
  const [revision, setRevision] = React.useState(0);
  const [albumArtist, setAlbumArtist] = React.useState(null);
  React.useEffect(() => { setAlbumArtist(null); }, [source]);
  const options = [['tracks', t('歌曲')], ['artists', t('歌手')], ['albums', t('专辑')]];
  const scope = source + ':' + kind;
  const canCreate = source === 'all' || source === 'local';
  const artistName = albumArtist ? (albumArtist.displayName || albumArtist.name || '') : '';
  return <div className="min-w-0 space-y-3">
    <div role="group" aria-label={t('曲库管理')}
      className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1">
      {options.map(([id, label]) => <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}
        className={'min-h-9 rounded-lg px-3.5 text-sm font-semibold transition-colors sm:px-5 ' +
          (kind === id ? 'bg-[var(--surface-raised)] text-[var(--accent)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]')}>
        {label}
      </button>)}
    </div>
    {kind === 'tracks' ? <AdminCatalogSection key={scope} source={source} /> :
      kind === 'artists' ? <CatalogEntityList key={scope} kind="artists" fixedSource={source} revision={revision}
        onCreate={canCreate ? initialName => setEditing({ initialName }) : null}
        onSelect={item => setEditing({ id: item.id })}
        onManageAlbums={artist => { setAlbumArtist(artist); setKind('albums'); }} /> :
        <div className="min-w-0 space-y-2">
          {albumArtist && <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--muted)]">
            <span>{t('仅显示该歌手的专辑：{p0}', { p0: artistName })}</span>
            <SettingsButton variant="quiet" onClick={() => setAlbumArtist(null)}>{t('查看全部专辑')}</SettingsButton>
          </div>}
          <CatalogEntityList key={scope + ':' + (albumArtist?.id || '')} kind="albums" fixedSource={source} revision={revision}
            artistId={albumArtist?.id || ''} allowAllAlbums={Boolean(albumArtist)}
            onCreate={canCreate ? initialName => setEditing({
              initialName,
              ...(albumArtist ? { artistId: albumArtist.id, artistName } : {}),
            }) : null}
            onSelect={item => setEditing({ id: item.id })} />
        </div>}
    {editing && <CatalogEntityDialog {...editing} kind={kind} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); setRevision(value => value + 1); }} />}
  </div>;
}
