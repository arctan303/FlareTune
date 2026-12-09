import React from 'react';
import { PictureInPicture2 } from 'lucide-react';
import { t } from '../../i18n/index.js';
import { useDocumentPip } from '../../hooks/useDocumentPip.js';

export default function DocumentPipButton({ isExpanded = false }) {
    const { supported, isOpen, togglePip } = useDocumentPip();
    if (!supported) return null;

    const label = isOpen ? t('关闭悬浮迷你窗') : t('打开悬浮迷你窗');

    return (
        <button
            type="button"
            aria-label={label}
            aria-pressed={isOpen}
            title={label}
            onClick={(event) => {
                event.stopPropagation();
                void togglePip();
            }}
            className={`inline-flex items-center justify-center rounded-full transition-all active:scale-90 outline-none ${
                isExpanded
                    ? `p-1.5 ${isOpen ? 'text-[var(--accent)] hover:text-white' : 'text-white/70 hover:text-white'}`
                    : `player-console__icon p-1.5 ${isOpen ? 'text-[var(--accent-strong)]' : ''}`
            }`}
        >
            <PictureInPicture2 size={isExpanded ? 18 : 19} strokeWidth={1.75} aria-hidden="true" />
        </button>
    );
}
