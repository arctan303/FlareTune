import React from 'react';
import { X } from 'lucide-react';
import { t } from '../../i18n/index.js';

export default function ArtistIdentityPanel({
  group,
  isAdmin,
  photoManaged,
  linkBusy,
  name,
  setName,
  aliases,
  setAliases,
  aliasDraft,
  setAliasDraft,
  addAlias,
}) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-xs font-medium text-[var(--muted)]">{t('名称')}</h3>
        <input
          className="settings-field mt-1.5 w-full text-sm"
          maxLength={256}
          value={name}
          aria-label={t('名称')}
          disabled={group ? linkBusy : !(isAdmin && photoManaged) || linkBusy}
          onChange={event => setName(event.target.value)}
        />
      </div>
      {group && <div>
        <h3 className="text-xs font-medium text-[var(--muted)]">{t('别名')}</h3>
        <div className="artist-manage__chip-field mt-1.5">
          {aliases.map(alias => <span key={alias} className="inline-flex h-6 items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--surface-raised)] pl-2.5 pr-1 text-xs text-[var(--ink)]">
            <span>{alias}</span>
            <button type="button" aria-label={alias} className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--ink)] disabled:opacity-40"
              disabled={linkBusy} onClick={() => setAliases(previous => previous.filter(item => item !== alias))}>
              <X size={11} aria-hidden="true" />
            </button>
          </span>)}
          <input
            maxLength={128}
            value={aliasDraft}
            placeholder={t('输入别名后回车添加')}
            aria-label={t('添加别名')}
            disabled={linkBusy}
            onChange={event => setAliasDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); addAlias(); }
            }}
            onBlur={() => { if (aliasDraft.trim()) addAlias(); }}
          />
        </div>
      </div>}
    </section>
  );
}
