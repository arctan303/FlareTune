import React from 'react';
import { createPortal } from 'react-dom';
import { t } from '../i18n/index.js';
import { SettingsDialogContext } from './SettingsControls.jsx';

export default function SettingsEditDialog({ title, onClose, onBack = null, children, message, busy, size = 'medium', closeOnBackdrop = false, messageTone = 'error' }) {
  const dialogRef = React.useRef(null);
  const closeTimer = React.useRef(null);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = React.useRef(busy);
  busyRef.current = busy;
  const [closing, setClosing] = React.useState(false);
  const requestClose = () => {
    if (busy || closeTimer.current !== null) return;
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      if (busyRef.current) setClosing(false);
      else onCloseRef.current();
    }, 150);
  };
  React.useEffect(() => {
    if (!busy || closeTimer.current === null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
    setClosing(false);
  }, [busy]);
  React.useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    dialog.showModal();
    dialog.querySelector('[autofocus], input:not(:disabled), textarea:not(:disabled), select:not(:disabled)')?.focus();
    return () => {
      clearTimeout(closeTimer.current);
      if (dialog.open) dialog.close();
      if (opener?.isConnected && !document.querySelector('dialog[open]')) opener.focus();
    };
  }, []);
  return createPortal(
    <SettingsDialogContext.Provider value={requestClose}><dialog ref={dialogRef} aria-label={title} onCancel={event => {
        // Native dialogs rendered through a React portal still share their React ancestors.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (onBack && !busy) onBack();
        else requestClose();
      }}
      onClick={event => { if (closeOnBackdrop && event.target === event.currentTarget) requestClose(); }}
      data-closing={closing || undefined} data-size={size} inert={closing ? '' : undefined}
      onSubmitCapture={event => {
        if (closing || closeTimer.current !== null) { event.preventDefault(); event.stopPropagation(); }
      }}
      className="settings-edit-dialog fixed inset-0 m-auto max-h-[85dvh] rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] p-0 text-[var(--ink)] backdrop:bg-black/45 backdrop:backdrop-blur-sm">
      <div className="settings-edit-dialog__header shrink-0 sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[var(--line)] bg-[var(--surface-raised)] px-6 py-4">
        <div className="flex min-w-0 items-center gap-2">
          {onBack && <button type="button" className="settings-dialog-close shrink-0" onClick={onBack} disabled={busy || closing} aria-label={t('返回')} title={t('返回')}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5M12 19l-7-7 7-7" />
            </svg>
          </button>}
          <h2 className="min-w-0 break-words text-[17px] font-semibold tracking-tight text-[var(--ink)]">{title}</h2>
        </div>
        <button type="button" className="settings-dialog-close shrink-0" onClick={requestClose} disabled={busy || closing} aria-label={t('关闭编辑')} title={t('关闭')}>
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div className="settings-edit-dialog__body custom-scrollbar overflow-y-auto px-6 py-5">
        {message && <div role={messageTone === 'error' ? 'alert' : 'status'} className={`mb-4 rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed ${messageTone === 'error' ? 'border-rose-500/20 bg-rose-500/10 text-[var(--danger)]' : 'border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]'}`}>{t(message)}</div>}
        {children}
      </div>
    </dialog></SettingsDialogContext.Provider>, document.body,
  );
}
