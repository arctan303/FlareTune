import React from 'react';
import { t } from '../i18n/index.js';
import AdminCatalogSection from './AdminCatalogSection.jsx';
import { CatalogEntityDialog } from './CatalogEntityDialog.jsx';
import CatalogEntityList from './CatalogEntityList.jsx';

export default function CatalogManagement({ source }) {
  const [kind, setKind] = React.useState('tracks');
  const [editing, setEditing] = React.useState(null);
  const [revision, setRevision] = React.useState(0);
  const options = [['tracks', t('歌曲')], ['artists', t('歌手')], ['albums', t('专辑')]];
  const scope = source + ':' + kind;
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
      <CatalogEntityList key={scope} kind={kind} fixedSource={source} revision={revision}
        onCreate={source === 'all' || source === 'local' ? initialName => setEditing({ initialName }) : null}
        onSelect={item => setEditing({ id: item.id })} />}
    {editing && <CatalogEntityDialog {...editing} kind={kind} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); setRevision(value => value + 1); }} />}
  </div>;
}
