import React, { useEffect, useState } from 'react';
import { t, useLocale } from '../../i18n/index.js';
import { readEnabledSources } from '../../services/catalogRead.js';
import { useMusicSourcesRevision } from '../../hooks/useMusicSourcesRevision.js';
import { SOURCE_LABELS, sourceLabel } from '../../utils/catalogIdentity.js';

export function formatSearchSourceLabel(item) {
  if (!item?.id) return '';
  if (item.id === 'local' || item.id === 'r2') return t('本地');
  if (Object.hasOwn(SOURCE_LABELS, item.id)) return sourceLabel(item.id);
  return item.displayName || sourceLabel(item.id);
}

export function useEnabledSearchSources(isAuthenticated, accountId) {
  const sourceRevision = useMusicSourcesRevision();
  const [state, setState] = useState({ sources: [], loaded: false });

  useEffect(() => {
    if (!isAuthenticated) {
      setState({ sources: [], loaded: false });
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    readEnabledSources(controller.signal)
      .then((sources) => {
        if (!active || controller.signal.aborted) return;
        const normalized = Array.isArray(sources)
          ? sources.filter((item) => item && typeof item.id === 'string' && item.id.trim())
          : [];
        setState({ sources: normalized, loaded: true });
      })
      .catch((error) => {
        if (!active || error?.name === 'AbortError') return;
        // Degrade gracefully without blocking search when /api/sources is unavailable.
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isAuthenticated, accountId, sourceRevision]);

  return state;
}

export default function SearchSourceFilterBar({ sources = [], value = 'all', onChange }) {
  useLocale();
  if (!Array.isArray(sources) || sources.length < 2) return null;

  const options = [
    { id: 'all', label: t('全部来源') },
    ...sources.map((item) => ({ id: item.id, label: formatSearchSourceLabel(item) })),
  ];

  return (
    <div
      role="group"
      aria-label={t('按音源筛选')}
      className="discover-pills mx-auto mb-7 max-w-[720px] justify-center"
    >
      {options.map((option) => {
        const active = value === option.id;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange?.(option.id)}
            className={`discover-pill whitespace-nowrap ${active ? 'is-active' : ''}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
