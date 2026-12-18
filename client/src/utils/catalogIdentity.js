import { t } from '../i18n/index.js';
import { isYouTubeEntity } from './musicSource.js';

export function trackSourceLabel(song) {
  if (isYouTubeEntity(song)) return 'YouTube Music';
  if (song?.source === 'local' || String(song?.id).startsWith('trk_loc_')) return t('本地');
  return song?.source || '';
}

export function sourceLabel(source) {
  if (source === 'local') return t('本地曲库');
  return source === 'youtube' ? 'YouTube Music' : source || '';
}

export function entityName(entity) {
  return entity?.displayName || entity?.name || entity?.title || entity?.originalName || '';
}

export function identitySummary(entity, { disambiguate = false } = {}) {
  return [
    sourceLabel(entity.source),
    entity.artist,
    entity.year,
    entity.originalName && entity.originalName !== entityName(entity) ? entity.originalName : '',
    entity.defaultForName && t('同名默认'),
    entity.canonicalArtistId && entity.canonicalArtistId !== entity.id && t('已关联'),
    disambiguate ? (entity.source === 'local' && entity.id ? '#' + entity.id.slice(-8) : entity.sourceId) : '',
  ].filter(Boolean).join(' · ');
}

export function identityDraft(item, name = '') {
  return {
    originalName: item?.originalName || name,
    displayName: item?.displayName || '',
    aliases: item?.aliases?.join('\n') || '',
    defaultForName: Boolean(item?.defaultForName),
    year: String(item?.year ?? ''),
    artist: item?.artistId ? { id: item.artistId, name: item.artist || item.artistId,
      source: item.artistSource ?? (isYouTubeEntity(item.artistId) ? 'youtube' : 'local') } : null,
  };
}

export function identityChanges(kind, item, draft) {
  const artist = kind === 'artists';
  const fields = {};
  if (!item) fields[artist ? 'name' : 'title'] = draft.originalName.trim();
  if (draft.displayName.trim() !== (item?.displayName || '')) fields.displayName = draft.displayName.trim();
  const aliases = [...new Set(draft.aliases.split(/\r?\n/).map(name => name.trim()).filter(Boolean))];
  if (JSON.stringify(aliases) !== JSON.stringify(item?.aliases || [])) fields.aliases = aliases;
  if (artist && (!item || item.source === 'local') && draft.defaultForName !== Boolean(item?.defaultForName)) {
    fields.defaultForName = draft.defaultForName;
  }
  if (!artist) {
    const year = draft.year.trim() ? Number(draft.year) : null;
    if (year !== (item?.year ?? null)) fields.year = year;
    if ((draft.artist?.id ?? null) !== (item?.artistId ?? null)) fields.artistId = draft.artist?.id ?? null;
  }
  return fields;
}
