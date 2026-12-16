import { LyricSourceError } from './lyricSourceError.js';

// One operation shares this allowance across all source adapters and downloads.
// Stay below Workers Free's 50 subrequests, leaving room for D1, R2 and AI.
export const LYRIC_REQUEST_LIMIT = 32;
const LRCLIB_RESERVED_REQUESTS = 2;

export function createLyricRequestBudget() {
  let used = 0;
  let customUsed = 0;
  let reserved = 0;
  function consume(provider) {
    if (used + reserved >= LYRIC_REQUEST_LIMIT
      || (provider !== 'lrclib' && customUsed + reserved >= LYRIC_REQUEST_LIMIT - LRCLIB_RESERVED_REQUESTS)) {
      throw new LyricSourceError('rate_limited', provider, 'budget', 'Lyric operation request budget exceeded');
    }
    used += 1;
    if (provider !== 'lrclib') customUsed += 1;
  }

  // Each configured source gets its own claims, even when several use the
  // same adapter. Retries and alternate formats draw only on spare capacity.
  function reserveSource(download) {
    const pending = new Set(download ? ['search', 'download'] : ['search']);
    reserved += pending.size;
    return {
      consume(provider, stage) {
        if (pending.delete(stage?.startsWith('download-') ? 'download' : stage)) reserved -= 1;
        consume(provider);
      },
      release() {
        reserved -= pending.size;
        pending.clear();
      },
    };
  }
  return { consume, reserveSource };
}

export function lyricSourceBudgets(sources, budget = createLyricRequestBudget(), { download = true } = {}) {
  const budgets = new Map();
  for (const source of new Set(sources)) {
    // LRCLIB has its own two slots. Native lyrics use the recording's provider.
    const custom = source !== 'lrclib' && source !== 'youtube';
    budgets.set(source, custom && budget.reserveSource ? budget.reserveSource(download) : budget);
  }
  return budgets;
}
