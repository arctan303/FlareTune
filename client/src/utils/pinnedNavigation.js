import { formatPath } from './navigation.js';
import { isGroupArtistId } from './musicSource.js';

// Pinned entries keep their exact reference: a group pin opens the all-source
// group page, a member pin opens that group filtered to the member's source,
// and album or legacy single-source pins keep their direct routes.
export function openPinnedEntry(item, { openArtistDrawer, syncBrowserHistory }) {
  const { kind, id, source } = item?.libraryRef || {};
  if (!kind || !id) return;
  if (kind === 'album') {
    syncBrowserHistory(formatPath({ type: 'album', id }));
    return;
  }
  if (kind !== 'artist') return;
  if (isGroupArtistId(id)) {
    openArtistDrawer({ id, source: null, name: item.title, coverUrl: item.coverUrl });
    return;
  }
  if (item.canonicalArtistId && item.merged) {
    openArtistDrawer({
      id: item.canonicalArtistId, source: null, name: item.title,
      coverUrl: item.coverUrl, sourceFilter: source,
    });
    return;
  }
  openArtistDrawer({ id, source, name: item.title, coverUrl: item.coverUrl });
}
