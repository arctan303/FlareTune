import React, { useEffect, useState } from 'react';
import { t } from '../../i18n/index.js';
import { readEnabledSources } from '../../services/catalogRead.js';
import { useMusicSourcesRevision } from '../../hooks/useMusicSourcesRevision.js';
import { SOURCE_LABELS, sourceLabel } from '../../utils/catalogIdentity.js';
import { SourceFilterMenuButton } from '../ArtistSourceFilterButton.jsx';

export function formatSearchSourceLabel(item) {
  if (!item?.id) return '';
  if (item.id === 'local' || item.id === 'r2') return t('本地');
  if (Object.hasOwn(SOURCE_LABELS, item.id)) return sourceLabel(item.id);
  return item.displayName || sourceLabel(item.id);
}

export function buildSourceWarningMap(warnings = [], formatWarning = (items) => items?.[0]?.reason || items?.[0]?.code || '') {
  return (Array.isArray(warnings) ? warnings : []).reduce((map, item) => {
    if (item?.source && item.source !== 'local' && !map[item.source]) {
      const msg = formatWarning([item]);
      if (msg) map[item.source] = msg;
    }
    return map;
  }, {});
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

export default function SearchSourceFilterBar({ sources = [], value = 'all', onChange, warningMap = {}, onRetry = null, compact = false }) {
  return <SourceFilterMenuButton sources={sources} value={value} onChange={onChange} warningMap={warningMap} onRetry={onRetry} compact={compact} />;
}
