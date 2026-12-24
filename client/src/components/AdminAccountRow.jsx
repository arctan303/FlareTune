import React from 'react';
import { Edit3, KeyRound, Trash2 } from 'lucide-react';
import { SettingsInput, SettingsWriteButton } from './SettingsReadOnly.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import SelectControl from './SelectControl.jsx';
import { t } from '../i18n/index.js';
import { validLocalPassword } from '../instance/state.js';
import { adminErrorMessage, deleteManagedAccount, patchManagedAccount, resetManagedPassword } from '../instance/adminApi.js';
import { Field, inputClass, buttonClass } from './AdminSettingsFields.jsx';

export default function AccountRow({ account, currentAccountId, csrfToken, onSaved, onDeleted, onMessage, busy, setBusy }) {
  const [resetOpen, setResetOpen] = React.useState(false);
  const [editOpen, setEditOpen] = React.useState(false);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState('');
  const [displayName, setDisplayName] = React.useState(account.displayName || '');
  const [role, setRole] = React.useState(account.role);
  const [status, setStatus] = React.useState(account.status);
  const [rowError, setRowError] = React.useState('');
  const isSelf = Boolean(currentAccountId && account.accountId === currentAccountId);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    onMessage('');
    setRowError('');
    try {
      const result = await patchManagedAccount(account.accountId,
        { displayName, role, status, expectedUpdatedAt: account.updatedAt }, csrfToken);
      onSaved(result.account);
      setEditOpen(false);
      onMessage('账号已更新。');
    } catch (error) { setRowError(adminErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function reset(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get('temporaryPassword');
    if (!validLocalPassword(password)) {
      setRowError('临时密码至少需要 8 个字符，且不能超过 1024 字节。');
      return;
    }
    setBusy(true);
    onMessage('');
    setRowError('');
    try {
      await resetManagedPassword(account.accountId, password, csrfToken);
      form.reset();
      setResetOpen(false);
      onMessage(t("已重置 {p0} 的临时密码；请通过安全渠道交给本人，首次登录须改密。", { p0: (account.username) }));
    } catch (error) { setRowError(adminErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true);
    setDeleteError('');
    try {
      await deleteManagedAccount(account.accountId, account.updatedAt, csrfToken);
      setDeleteOpen(false);
      onDeleted?.(account.accountId);
      onMessage(t('已永久删除 {p0} 的账号。', { p0: account.username }));
    } catch (error) {
      // 404「账号已不存在」只属于删除账号场景，勿放进公共 adminErrorMessage 误伤设置保存等接口。
      setDeleteError(error?.status === 404 ? '该账号已不存在，请刷新列表。' : adminErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const cancelEdit = () => {
    setDisplayName(account.displayName || '');
    setRole(account.role);
    setStatus(account.status);
    setEditOpen(false);
    setRowError('');
  };

  return (
    <div className="py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-9 h-9 rounded-full bg-[var(--surface)] border border-[var(--line)] flex items-center justify-center font-semibold text-sm text-[var(--ink)] shrink-0">
            {(account.username || 'U').slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <strong className="text-[15px] font-semibold text-[var(--ink)]">{account.username}</strong>
              {account.displayName && (
                <span className="text-[14px] text-[var(--muted)] truncate">({account.displayName})</span>
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-1">
              <span className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                account.role === 'admin'
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400 font-semibold'
                  : 'bg-[var(--line)] text-[var(--muted)]'
              }`}>
                {account.role === 'admin' ? t("系统管理员") : t("普通成员")}
              </span>
              <span className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                account.status === 'active'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
              }`}>
                {account.status === 'active' ? t("启用中") : t("已停用")}
              </span>
            </div>
          </div>
        </div>

        {/* 操作按钮组（无边框纯图标） */}
        <SettingsActions>
          <SettingsButton
            type="button"
            variant="icon"
            title={editOpen ? t("收起") : t("编辑")}
            aria-label={editOpen ? t("收起") : t("编辑")}
            className={editOpen ? '!opacity-100 !text-[var(--accent)]' : ''}
            onClick={() => {
              setRowError('');
              setEditOpen((v) => !v);
              if (!editOpen) setResetOpen(false);
            }}
            aria-expanded={editOpen}
          >
            <Edit3 size={18} aria-hidden="true" />
          </SettingsButton>

          <SettingsButton
            type="button"
            variant="icon"
            title={resetOpen ? t("收起重置") : t("重置密码")}
            aria-label={resetOpen ? t("收起重置") : t("重置密码")}
            className={resetOpen ? '!opacity-100 !text-[var(--accent)]' : ''}
            onClick={() => {
              setRowError('');
              setResetOpen((v) => !v);
              if (!resetOpen) setEditOpen(false);
            }}
            aria-expanded={resetOpen}
          >
            <KeyRound size={18} aria-hidden="true" />
          </SettingsButton>

          {!isSelf && (
            <SettingsButton
              type="button"
              variant="icon"
              title={t("永久删除")}
              aria-label={t("永久删除")}
              onClick={() => {
                setRowError('');
                setEditOpen(false);
                setResetOpen(false);
                setDeleteError('');
                setDeleteOpen(true);
              }}
            >
              <Trash2 size={18} aria-hidden="true" />
            </SettingsButton>
          )}
        </SettingsActions>
      </div>

      {rowError && <p role="alert" className="text-sm text-[var(--danger)]">{t(rowError)}</p>}

      {/* 编辑表单：折叠展开 */}
      {editOpen && (
        <form onSubmit={save} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem_auto] sm:items-end pt-3 border-t border-[var(--line)] animate-[fade-in_0.15s_ease-out]">
          <Field label={t("显示名称")}>
            <SettingsInput className={inputClass} maxLength={80} value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder={t("用户昵称")} />
          </Field>
          <Field label={t("角色")}>
            <SelectControl aria-label={t("角色")} className={inputClass} value={role} onChange={(event) => setRole(event.target.value)}>
              <option value="member">{t("普通成员")}</option>
              <option value="admin">{t("系统管理员")}</option>
            </SelectControl>
          </Field>
          <Field label={t("状态")}>
            <SelectControl aria-label={t("状态")} className={inputClass} value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="active">{t("启用")}</option>
              <option value="disabled">{t("停用")}</option>
            </SelectControl>
          </Field>
          <SettingsActions>
            <SettingsButton type="button" variant="quiet" onClick={cancelEdit}>{t("取消")}</SettingsButton>
            <SettingsWriteButton className={buttonClass} type="submit" disabled={busy}>{t("保存")}</SettingsWriteButton>
          </SettingsActions>
        </form>
      )}

      {/* 密码重置表单：折叠展开 */}
      {resetOpen && (
        <form onSubmit={reset} className="mt-3 flex flex-wrap items-end gap-3 rounded-xl bg-[var(--surface-raised)] border border-[var(--line)] p-3 animate-[fade-in_0.15s_ease-out]">
          <p className="w-full text-xs leading-relaxed text-[var(--muted)]">{t('重置将退出该账号的所有会话；本人下次登录必须修改临时密码。')}</p>
          <div className="flex-1 min-w-[200px]">
            <Field label={t("一次性临时密码")}>
              <SettingsInput className={inputClass} type="password" name="temporaryPassword" autoComplete="new-password" minLength={8} maxLength={1024} required placeholder={t("输入新的临时密码（至少 8 位）")} />
            </Field>
          </div>
          <SettingsActions>
            <SettingsButton type="button" variant="quiet" onClick={() => { setResetOpen(false); setRowError(''); }}>{t("取消")}</SettingsButton>
            <SettingsWriteButton className={buttonClass} type="submit" disabled={busy}>{t("确认重置")}</SettingsWriteButton>
          </SettingsActions>
        </form>
      )}

      {deleteOpen && (
        <SettingsEditDialog title={t('永久删除账号')} size="small" busy={busy} message={deleteError}
          onClose={() => { setDeleteOpen(false); setDeleteError(''); }}>
          <strong className="block break-words text-sm">
            {account.username}{account.displayName && account.displayName !== account.username ? ` (${account.displayName})` : ''}
          </strong>
          <p className="mt-3 text-sm leading-relaxed">
            {t('永久删除后无法恢复。该账号的所有会话将立即失效，个人歌单、收藏、收听历史、偏好设置和头像/封面图片都会删除，共享曲库不受影响。')}
          </p>
          <SettingsActions className="settings-actions--footer">
            <SettingsButton type="button" variant="quiet" disabled={busy}
              onClick={() => { setDeleteOpen(false); setDeleteError(''); }}>{t('取消')}</SettingsButton>
            <SettingsButton type="button" variant="danger" disabled={busy} onClick={remove}>
              {busy ? t('正在删除…') : t('永久删除')}
            </SettingsButton>
          </SettingsActions>
        </SettingsEditDialog>
      )}
    </div>
  );
}
