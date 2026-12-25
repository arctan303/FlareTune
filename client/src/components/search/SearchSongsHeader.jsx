import { CheckSquare, ListPlus, Play } from 'lucide-react';
import { t } from '../../i18n/index.js';
import PageBackButton from '../PageBackButton.jsx';
import ActionCircleButton from '../catalog/ActionCircleButton.jsx';
import DetailMoreMenu from '../catalog/DetailMoreMenu.jsx';

export default function SearchSongsHeader({ disabled, playbackDisabled = disabled, isBulkSelecting, selectedCount,
  onBack, onPlayAll, onInsertAllNext, onToggleBulkSelection, extraMenuItems = [] }) {
  const moreItems = [
    { key: 'play', label: t('播放全部'), icon: Play, disabled: playbackDisabled, onClick: onPlayAll },
    { key: 'insert-next', label: t('全部加为下一首'), icon: ListPlus, disabled: playbackDisabled, onClick: onInsertAllNext },
    { key: 'select', label: isBulkSelecting ? t('退出多选') : t('多选'), icon: CheckSquare, disabled, onClick: onToggleBulkSelection },
    ...extraMenuItems.filter(Boolean),
  ];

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
          <DetailMoreMenu items={moreItems} />
        </div>
      </div>
      <header>
        <h2 className="text-3xl sm:text-4xl font-bold text-[var(--ink)] tracking-tight">{t('单曲')}</h2>
        {isBulkSelecting ? (
          <p className="text-xs text-[var(--muted)] mt-1 font-medium tabular-nums">{t('已选择 {p0} 首', { p0: selectedCount })}</p>
        ) : null}
      </header>
    </div>
  );
}
