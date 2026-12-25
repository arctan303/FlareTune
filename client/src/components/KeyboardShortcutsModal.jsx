import React from 'react';
import { X, Keyboard } from 'lucide-react';
import { t } from '../i18n/index.js';
import { useModalFocus } from '../hooks/useModalFocus.js';
import { isTypingKeyboardTarget } from '../hooks/useKeyboard.js';

const SHORTCUT_ITEMS = [
  { keys: ['Space'], label: '播放 / 暂停' },
  { keys: ['J'], label: '下一首' },
  { keys: ['K'], label: '上一首' },
  { keys: ['←', '→'], label: '快退 / 快进 5 秒' },
  { keys: ['↑', '↓'], label: '增大 / 减小音量' },
  { keys: ['L'], label: '切换全屏播放器' },
  { keys: ['F'], label: '收藏 / 取消收藏' },
  { keys: ['/', 'Ctrl+K'], label: '搜索' },
  { keys: ['?'], label: '显示 / 隐藏快捷键' },
  { keys: ['Esc'], label: '关闭弹窗' },
];

export default function KeyboardShortcutsModal({ isOpen, onClose }) {
  const modalRef = React.useRef(null);
  const closeButtonRef = React.useRef(null);

  useModalFocus({
    active: isOpen,
    modalRef,
    initialFocusRef: closeButtonRef,
    onClose,
  });

  React.useEffect(() => {
    if (!isOpen) return undefined;
    const handleToggleClose = (event) => {
      if (event.key !== '?' || event.ctrlKey || event.altKey || event.metaKey) return;
      if (isTypingKeyboardTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
    };
    window.addEventListener('keydown', handleToggleClose, true);
    return () => window.removeEventListener('keydown', handleToggleClose, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-modal-title"
        className="w-full max-w-sm rounded-2xl border border-[var(--line)] bg-[var(--surface-raised,var(--surface))] text-[var(--ink)] shadow-2xl overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--line)]">
          <h2 id="shortcuts-modal-title" className="flex items-center gap-2 text-sm font-semibold">
            <Keyboard size={16} aria-hidden="true" />
            <span>{t('键盘快捷键')}</span>
          </h2>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label={t('关闭键盘快捷键说明')}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--muted)] hover:bg-[var(--line)]/50 hover:text-[var(--ink)] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <X size={15} />
          </button>
        </div>

        <ul className="px-5 py-3 divide-y divide-[var(--line)]/60">
          {SHORTCUT_ITEMS.map((item) => (
            <li key={item.label} className="flex items-center justify-between gap-4 py-2 text-xs">
              <span className="text-[var(--muted)]">{t(item.label)}</span>
              <span className="flex items-center gap-1 shrink-0">
                {item.keys.map((keyLabel) => (
                  <kbd
                    key={keyLabel}
                    className="inline-flex min-w-[24px] items-center justify-center rounded-md border border-[var(--line)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink)] tabular-nums"
                  >
                    {keyLabel}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
