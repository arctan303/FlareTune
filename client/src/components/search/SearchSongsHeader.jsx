import { CheckSquare, ListPlus, Play } from 'lucide-react';
import { t } from '../../i18n/index.js';
import PageBackButton from '../PageBackButton.jsx';
import ActionCircleButton from '../catalog/ActionCircleButton.jsx';

export default function SearchSongsHeader({ disabled, playbackDisabled = disabled, isBulkSelecting, selectedCount,
  onBack, onPlayAll, onInsertAllNext, onToggleBulkSelection }) {
  return (
    <div className="mb-5">
      <div className="detail-page-topbar">
        <PageBackButton onClick={onBack} />
        <div className="detail-page-topbar__right action-btn-group">
          <ActionCircleButton
            icon={CheckSquare}
            label={isBulkSelecting ? t('退出多选') : t('多选')}
            active={isBulkSelecting}
            pressed={isBulkSelecting}
            onClick={onToggleBulkSelection}
            disabled={disabled}
          />
          <ActionCircleButton
            label={t('播放全部')}
            onClick={onPlayAll}
            disabled={playbackDisabled}
          >
            <Play size={16} fill="currentColor" className="ml-0.5" aria-hidden="true" />
          </ActionCircleButton>
          <ActionCircleButton
            icon={ListPlus}
            label={t('全部加为下一首')}
            onClick={onInsertAllNext}
            disabled={playbackDisabled}
          />
        </div>
      </div>
      <header>
        <h2 className="text-3xl sm:text-4xl font-bold text-[var(--ink)] tracking-tight">{t('单曲')}</h2>
        {isBulkSelecting ? (
          <p className="text-xs text-[var(--muted)] mt-1 font-medium">{t('已选择 {p0} 首', { p0: selectedCount })}</p>
        ) : null}
      </header>
    </div>
  );
}
