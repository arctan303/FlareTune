import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Timer, Check } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { t } from '../../i18n/index.js';
import {
    SLEEP_TIMER_PRESET_MINUTES,
    formatSleepTimerRemaining,
    useSleepTimerStore,
} from '../../store/useSleepTimerStore.js';

export default function SleepTimerControl({ isExpanded = false }) {
    const { mode, remainingMs, startMinutes, startEndOfTrack, cancel } = useSleepTimerStore(useShallow((state) => ({
        mode: state.mode,
        remainingMs: state.remainingMs,
        startMinutes: state.startMinutes,
        startEndOfTrack: state.startEndOfTrack,
        cancel: state.cancel,
    })));

    const [open, setOpen] = useState(false);
    const [menuPos, setMenuPos] = useState({ bottom: 88, left: 16 });
    const buttonRef = useRef(null);
    const menuRef = useRef(null);

    const isActive = mode !== 'off';
    const remainingLabel = mode === 'countdown'
        ? formatSleepTimerRemaining(remainingMs)
        : mode === 'end-of-track'
            ? t('本首后')
            : '';

    useEffect(() => {
        if (!open) return undefined;
        const updatePosition = () => {
            const rect = buttonRef.current?.getBoundingClientRect?.();
            if (!rect) return;
            const menuWidth = 200;
            const maxLeft = Math.max(12, window.innerWidth - menuWidth - 12);
            const left = Math.min(maxLeft, Math.max(12, rect.left + rect.width / 2 - menuWidth / 2));
            const bottom = Math.max(12, window.innerHeight - rect.top + 10);
            setMenuPos({ bottom, left });
        };
        updatePosition();

        const handlePointerDown = (event) => {
            if (buttonRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
            setOpen(false);
        };
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                setOpen(false);
                buttonRef.current?.focus?.();
            }
        };
        window.addEventListener('pointerdown', handlePointerDown);
        window.addEventListener('keydown', handleKeyDown, true);
        window.addEventListener('resize', updatePosition);
        return () => {
            window.removeEventListener('pointerdown', handlePointerDown);
            window.removeEventListener('keydown', handleKeyDown, true);
            window.removeEventListener('resize', updatePosition);
        };
    }, [open]);

    const titleText = mode === 'countdown'
        ? t('休眠定时：{p0}', { p0: remainingLabel })
        : mode === 'end-of-track'
            ? t('播完当前曲目停止')
            : t('休眠定时');

    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                aria-label={titleText}
                aria-haspopup="menu"
                aria-expanded={open}
                title={titleText}
                onClick={(event) => {
                    event.stopPropagation();
                    setOpen((prev) => !prev);
                }}
                className={`relative inline-flex items-center justify-center gap-1 rounded-full transition-all active:scale-90 outline-none ${
                    isExpanded
                        ? `p-1.5 ${isActive ? 'text-[var(--accent)] hover:text-white' : 'text-white/70 hover:text-white'}`
                        : `player-console__icon p-1.5 ${isActive ? 'text-[var(--accent-strong)]' : ''}`
                }`}
            >
                <Timer size={isExpanded ? 18 : 19} strokeWidth={1.75} aria-hidden="true" />
                {isActive && (
                    <span className="text-[10px] font-mono font-semibold leading-none tabular-nums">
                        {remainingLabel}
                    </span>
                )}
            </button>
            {open && typeof document !== 'undefined' && createPortal(
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label={t('休眠定时')}
                    data-player-interaction="controls"
                    onClick={(event) => event.stopPropagation()}
                    style={{ position: 'fixed', bottom: `${menuPos.bottom}px`, left: `${menuPos.left}px`, width: '200px' }}
                    className="z-[120] rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-1.5 text-[var(--ink)] shadow-2xl backdrop-blur-xl"
                >
                    <div className="px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)]">
                        {t('休眠定时')}
                    </div>
                    {SLEEP_TIMER_PRESET_MINUTES.map((minutes) => (
                        <button
                            key={minutes}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                startMinutes(minutes);
                                setOpen(false);
                            }}
                            className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none"
                        >
                            <span>{t('{p0} 分钟后停止', { p0: minutes })}</span>
                        </button>
                    ))}
                    <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                            startEndOfTrack();
                            setOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none"
                    >
                        <span>{t('播完当前曲目停止')}</span>
                        {mode === 'end-of-track' && <Check size={14} className="text-[var(--accent)]" aria-hidden="true" />}
                    </button>
                    {isActive && (
                        <>
                            <div className="my-1 border-t border-[var(--line)]" />
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                    cancel();
                                    setOpen(false);
                                }}
                                className="flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none"
                            >
                                <span>{t('取消定时')}</span>
                            </button>
                        </>
                    )}
                </div>,
                document.body,
            )}
        </>
    );
}
