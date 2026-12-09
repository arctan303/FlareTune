import React from 'react';
import { CloudDownload, CloudUpload, Loader2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { t } from '../../i18n/index.js';
import { formatCheckpointTime } from '../../services/playbackCheckpoint.js';
import {
  isRemoteCheckpointActionable,
  usePlaybackCheckpointStore,
} from '../../store/usePlaybackCheckpointStore.js';

export function PlaybackCheckpointBanner() {
  const {
    remoteSummary,
    localDeviceId,
    dismissedRevision,
    restoring,
    restoreRemoteCheckpoint,
    dismissRemoteSummary,
  } = usePlaybackCheckpointStore(useShallow((state) => ({
    remoteSummary: state.remoteSummary,
    localDeviceId: state.localDeviceId,
    dismissedRevision: state.dismissedRevision,
    restoring: state.restoring,
    restoreRemoteCheckpoint: state.restoreRemoteCheckpoint,
    dismissRemoteSummary: state.dismissRemoteSummary,
  })));

  if (!isRemoteCheckpointActionable(remoteSummary, { localDeviceId, dismissedRevision })) {
    return null;
  }

  const deviceText = remoteSummary.deviceLabel || t('其他设备');
  const timeText = formatCheckpointTime(remoteSummary.positionSec);

  return (
    <div className="mx-3 mt-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface-hover)]/60 px-3 py-2.5 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[var(--ink)]">
            {t('从上次听到哪继续')}
          </div>
          <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]">
            {t('{p0} · {p1}', { p0: deviceText, p1: timeText })}
          </div>
        </div>
        <button
          type="button"
          aria-label={t('忽略本次进度')}
          title={t('忽略本次进度')}
          onClick={() => dismissRemoteSummary()}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-current/10 hover:text-[var(--ink)] cursor-pointer"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          disabled={restoring}
          onClick={() => void restoreRemoteCheckpoint()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-fill,var(--accent))] px-3 py-1.5 text-[11px] font-semibold text-[var(--accent-contrast,white)] transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
        >
          {restoring ? (
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          ) : (
            <CloudDownload size={12} aria-hidden="true" />
          )}
          <span>{restoring ? t('正在恢复进度…') : t('一键续听')}</span>
        </button>
      </div>
    </div>
  );
}

export function PlaybackCheckpointSyncButton({ disabled = false }) {
  const { syncing, syncCurrentPlayback } = usePlaybackCheckpointStore(useShallow((state) => ({
    syncing: state.syncing,
    syncCurrentPlayback: state.syncCurrentPlayback,
  })));

  return (
    <button
      type="button"
      disabled={disabled || syncing}
      aria-label={t('同步当前进度')}
      title={t('同步当前进度')}
      onClick={() => void syncCurrentPlayback({ force: true, silent: false })}
      className="inline-flex h-8 w-8 items-center justify-center rounded-xl text-[var(--muted)] transition-colors hover:bg-current/10 hover:text-[var(--ink)] disabled:opacity-40 cursor-pointer"
    >
      {syncing ? (
        <Loader2 size={15} className="animate-spin" aria-hidden="true" />
      ) : (
        <CloudUpload size={15} strokeWidth={1.85} aria-hidden="true" />
      )}
    </button>
  );
}

export function PlaybackCheckpointDockButton({ isExpanded = false }) {
  const {
    remoteSummary,
    localDeviceId,
    dismissedRevision,
    restoring,
    restoreRemoteCheckpoint,
  } = usePlaybackCheckpointStore(useShallow((state) => ({
    remoteSummary: state.remoteSummary,
    localDeviceId: state.localDeviceId,
    dismissedRevision: state.dismissedRevision,
    restoring: state.restoring,
    restoreRemoteCheckpoint: state.restoreRemoteCheckpoint,
  })));

  if (!isRemoteCheckpointActionable(remoteSummary, { localDeviceId, dismissedRevision })) {
    return null;
  }

  const label = t('从 {p0} 继续收听', { p0: remoteSummary.deviceLabel || t('其他设备') });

  return (
    <button
      type="button"
      disabled={restoring}
      aria-label={label}
      title={label}
      onClick={(event) => {
        event.stopPropagation();
        void restoreRemoteCheckpoint();
      }}
      className={`relative inline-flex items-center justify-center rounded-full transition-all active:scale-90 outline-none ${
        isExpanded
          ? 'p-1.5 text-[var(--accent)] hover:text-white'
          : 'player-console__icon p-1.5 text-[var(--accent-strong)]'
      }`}
    >
      {restoring ? (
        <Loader2 size={isExpanded ? 18 : 19} className="animate-spin" aria-hidden="true" />
      ) : (
        <CloudDownload size={isExpanded ? 18 : 19} strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}
