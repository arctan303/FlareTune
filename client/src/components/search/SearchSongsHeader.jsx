import { CheckSquare, ListPlus, Play } from 'lucide-react';
import { t } from '../../i18n/index.js';
import PageBackButton from '../PageBackButton.jsx';

export default function SearchSongsHeader({ disabled, isBulkSelecting, selectedCount,
  onBack, onPlayAll, onInsertAllNext, onToggleBulkSelection }) {
  return (
    <div className="mb-5">
      <PageBackButton onClick={onBack} className="mb-3" />
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 px-1">
        <div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-[var(--ink)] tracking-tight">{t('单曲')}</h2>
          <p className="text-xs text-[var(--muted)] mt-1 font-medium">
            {isBulkSelecting ? t('已选择 {p0} 首', { p0: selectedCount }) : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onPlayAll} disabled={disabled}
            className="search-action-btn" title={t('播放当前列表全部歌曲')}>
            <Play size={12} fill="currentColor" />{t('播放全部')}
          </button>
          <button type="button" onClick={onInsertAllNext} disabled={disabled}
            className="search-action-btn" title={t('将当前列表全部歌曲插入下一首')}>
            <ListPlus size={13} />{t('全部加为下一首')}
          </button>
          <button type="button" onClick={onToggleBulkSelection} disabled={disabled}
            className={`search-action-btn ${isBulkSelecting ? 'is-active' : ''}`}>
            <CheckSquare size={13} />{isBulkSelecting ? t('退出多选') : t('多选')}
          </button>
        </div>
      </div>
    </div>
  );
}
