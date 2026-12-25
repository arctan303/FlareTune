import SelectControl from './SelectControl.jsx';
import { t } from '../i18n/index.js';
import React from 'react';
import { RefreshCw, UserPlus, Edit3, Globe } from 'lucide-react';
import { useUIStore } from '../store/useUIStore.js';
import { getInstanceStatus } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { validLocalPassword } from '../instance/state.js';
import Section from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import AccountRow from './AdminAccountRow.jsx';
import { Field, inputClass, buttonClass } from './AdminSettingsFields.jsx';
import { GoogleAdminSettings } from './GoogleLogin.jsx';
import {
  adminErrorMessage, createManagedAccount, getAdminSettings, getManagedAccounts, parseExactHttpsOrigins,
  putAdminSetting,
} from '../instance/adminApi.js';

export default function AdminView({ embeddedTab = 'system' }) {
  const authSession = useUIStore((state) => state.authSession);
  const accountId = authSession.user?.accountId;
  const isAdmin = authSession.user?.role === 'admin';
  const tab = embeddedTab === 'accounts' ? 'accounts' : 'system';
  const resource = tab === 'accounts' ? 'accounts' : 'settings';
  const showStatus = tab === 'system';
  const load = React.useCallback(signal => {
    if (!isAdmin || !resource) return null;
    const options = { expectedAccountId: accountId, signal };
    return resource === 'accounts' ? getManagedAccounts(options) : getAdminSettings(options);
  }, [accountId, isAdmin, resource]);
  const loadStatus = React.useCallback(signal => isAdmin && showStatus ? getInstanceStatus(undefined, signal) : null, [accountId, isAdmin, showStatus]);
  const { data: overview, setData: setOverview, loading, error: loadError, refresh: reload } = useSettingsResource(load);
  const { data: status, refresh: reloadStatus } = useSettingsResource(loadStatus);
  const [draft, setDraft] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [isCreatingAccount, setIsCreatingAccount] = React.useState(false);
  const [nameEditorOpen, setNameEditorOpen] = React.useState(false);
  const [originsEditorOpen, setOriginsEditorOpen] = React.useState(false);
  const editorState = React.useRef({});
  editorState.current = { nameEditorOpen, originsEditorOpen };
  const settingRevision = React.useRef({});

  const refresh = () => {
    setMessage('');
    void reload().catch(() => {});
    if (showStatus) void reloadStatus().catch(() => {});
  };

  React.useEffect(() => {
    if (!overview?.settings) return;
    setDraft(current => Object.fromEntries(Object.entries(overview.settings).map(([key, item]) => {
      const editing = key === 'instance.name' ? editorState.current.nameEditorOpen
        : key === 'cors.allowed_origins' && editorState.current.originsEditorOpen;
      return [key, editing ? current[key] : key === 'cors.allowed_origins' ? item.value.join('\n') : item.value];
    })));
  }, [overview]);

  async function saveSetting(event, key, override) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const value = override !== undefined ? override : key === 'cors.allowed_origins' ? parseExactHttpsOrigins(draft[key] || '') : draft[key];
      const expectedRevision = settingRevision.current[key] ?? overview.settings[key].revision;
      const result = await putAdminSetting(key, value, expectedRevision);
      setOverview((current) => ({ ...current, settings: { ...current.settings, [key]: result } }));
      setMessage(t("设置已成功保存。"));
      if (key === 'instance.name') setNameEditorOpen(false);
      if (key === 'cors.allowed_origins') setOriginsEditorOpen(false);
    } catch (error) { setMessage(error instanceof Error && !('status' in error) ? error.message : adminErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function createAccount(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (!validLocalPassword(data.get('temporaryPassword'))) {
      setMessage(t("临时密码至少需要 8 个字符，且不能超过 1024 字节。"));
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      const result = await createManagedAccount({
        username: data.get('username'), displayName: data.get('displayName'),
        role: data.get('role'), temporaryPassword: data.get('temporaryPassword'),
      });
      form.reset();
      setIsCreatingAccount(false);
      setOverview((current) => ({ ...current, accounts: [...current.accounts, result.account] }));
      setMessage(t("账号已创建。请通过安全渠道交付临时密码；首次登录须改密。"));
    } catch (error) { setMessage(adminErrorMessage(error)); }
    finally { setBusy(false); }
  }

  const setting = (key, label, hint, multiline = false) => (
    <form onSubmit={(event) => saveSetting(event, key)} className="space-y-4">
      <Field label={label} hint={hint}>
        {multiline ? (
          <textarea
            className={`${inputClass} min-h-28 font-mono`}
            value={draft[key] || ''}
            onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))}
            spellCheck={false}
          />
        ) : (
          <input
            className={inputClass}
            value={draft[key] || ''}
            onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))}
            maxLength={key === 'instance.name' ? 80 : 2048}
          />
        )}
      </Field>
      <SettingsActions className="settings-actions--footer">
        <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
        <SettingsButton variant="primary" type="submit" disabled={busy}>{t(busy ? "正在保存…" : "保存设置")}</SettingsButton>
      </SettingsActions>
    </form>
  );

  return (
    <div className="admin-view space-y-6 pb-24 text-[var(--ink)]">
      {message && (
        <div role="status" className="rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] p-4 text-xs">
          {t(message)}
        </div>
      )}

      {loadError && overview && <p role="alert" className="text-sm text-[var(--danger)]">{t(adminErrorMessage(loadError))}</p>}
      {!isAdmin ? (
        <Section title={t("无权访问")}>{t("只有管理员可以打开系统管理。")}</Section>
      ) : resource && loading && !overview ? (
        <SettingsSkeleton cards={showStatus ? 1 : 3} rows={2} label="正在加载实例设置…" />
      ) : resource && !overview ? (
        <Section title={t("无法加载")} action={<SettingsButton onClick={refresh}>{t('重试')}</SettingsButton>}>
          <p role="alert">{t(adminErrorMessage(loadError))}</p>
        </Section>
      ) : (
        <>
          {/* 账号 */}
          {tab === 'accounts' && (
            <div>
              {/* 顶部操作与概览栏（扁平无框） */}
              <div className="flex flex-wrap items-center justify-between gap-3 py-3 border-b border-[var(--line)]">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold text-[var(--ink)]">{t("账号列表")}</h2>
                  <span className="text-[13px] text-[var(--muted)] font-mono">
                    {overview.accounts?.length || 0}
                  </span>
                </div>

                <SettingsActions>
                  <SettingsButton
                    type="button"
                    variant="icon"
                    onClick={() => void refresh()}
                    disabled={loading || busy}
                    aria-label={t("刷新数据")}
                    title={t("刷新数据")}
                  >
                    <RefreshCw size={18} className={loading ? 'animate-spin text-[var(--accent)]' : ''} aria-hidden="true" />
                  </SettingsButton>
                  <SettingsButton
                    type="button"
                    variant="icon"
                    onClick={() => { setMessage(''); setIsCreatingAccount(true); }}
                    aria-label={t("创建新账号")}
                    title={t("创建新账号")}
                  >
                    <UserPlus size={19} aria-hidden="true" />
                  </SettingsButton>
                </SettingsActions>
              </div>

              {/* 创建账号弹窗 */}
              {isCreatingAccount && (
                <SettingsEditDialog title={t("创建新成员账号")} size="medium" message={message} busy={busy} onClose={() => setIsCreatingAccount(false)}>
                  <form onSubmit={createAccount} className="space-y-4">
                    <div className="settings-form-grid">
                      <Field label={t("用户名")}>
                        <input className={inputClass} name="username" pattern={'[a-z0-9_.\\-]{3,64}'} minLength={3} maxLength={64} autoComplete="off" required placeholder={t("如 alex_turner")} />
                      </Field>
                      <Field label={t("显示名称")}>
                        <input className={inputClass} name="displayName" maxLength={80} autoComplete="off" placeholder={t("用户昵称")} />
                      </Field>
                      <Field label={t("角色")}>
                        <SelectControl aria-label={t("角色")} className={inputClass} name="role">
                          <option value="member">{t("普通成员")}</option>
                          <option value="admin">{t("系统管理员")}</option>
                        </SelectControl>
                      </Field>
                      <Field label={t("一次性临时密码")}>
                        <input className={inputClass} type="password" name="temporaryPassword" autoComplete="new-password" minLength={8} maxLength={1024} required placeholder={t("初始临时密码（至少 8 位）")} />
                      </Field>
                    </div>
                    <SettingsActions className="settings-actions--footer">
                      <SettingsButton closeDialog variant="quiet" disabled={busy}>{t("取消")}</SettingsButton>
                      <button className={buttonClass} type="submit" disabled={busy}>{t("确认创建账号")}</button>
                    </SettingsActions>
                  </form>
                </SettingsEditDialog>
              )}

              {/* 现有账号列表（扁平细线分隔） */}
              <div className="divide-y divide-[var(--line)] border-b border-[var(--line)]">
                {overview.accounts?.length ? (
                  overview.accounts.map((account) => (
                    <AccountRow
                      key={`${account.accountId}:${account.updatedAt}`}
                      account={account}
                      currentAccountId={accountId}
                      busy={busy}
                      setBusy={setBusy}
                      onMessage={setMessage}
                      onDeleted={(deletedId) => setOverview((current) => ({
                        ...current,
                        accounts: current.accounts.filter((item) => item.accountId !== deletedId),
                      }))}
                      onSaved={(saved) => setOverview((current) => ({
                        ...current,
                        accounts: current.accounts.map((item) => (item.accountId === saved.accountId ? saved : item)),
                      }))}
                    />
                  ))
                ) : (
                  <div className="py-8 text-center text-[14px] text-[var(--muted)]">{t("暂无账号数据。")}</div>
                )}
              </div>
            </div>
          )}

          {/* 系统 */}
          {tab === 'system' && (
            <div className="divide-y divide-[var(--line)] border-b border-[var(--line)]">
              <Section
                title={t("实例与网络配置")}
                action={
                  <SettingsButton
                    type="button"
                    variant="icon"
                    onClick={() => void refresh()}
                    disabled={loading || busy}
                    aria-label={t("刷新数据")}
                    title={t("刷新数据")}
                  >
                    <RefreshCw size={18} className={loading ? 'animate-spin text-[var(--accent)]' : ''} aria-hidden="true" />
                  </SettingsButton>
                }
              >
                <div className="divide-y divide-[var(--line)]">
                  <div className="settings-row">
                    <div>
                      <span className="settings-row__label block">{t("实例名称")}</span>
                      <span className="mt-0.5 block text-[14px] text-[var(--muted)]">{overview.settings['instance.name']?.value || t("未命名实例")}</span>
                    </div>
                    <SettingsButton
                      type="button"
                      variant="icon"
                      title={t("修改名称")}
                      aria-label={t("修改名称")}
                      onClick={() => { setMessage(''); settingRevision.current['instance.name'] = overview.settings['instance.name'].revision; setNameEditorOpen(true); }}
                    >
                      <Edit3 size={18} aria-hidden="true" />
                    </SettingsButton>
                  </div>
                  <div className="settings-row">
                    <div className="min-w-0">
                      <span className="settings-row__label block">{t("附加允许来源 (CORS)")}</span>
                      <div className="mt-0.5 text-[14px] text-[var(--muted)]">
                        {overview.settings['cors.allowed_origins']?.value?.length ? (
                          <span>{overview.settings['cors.allowed_origins'].value.length} {t("个来源")} · {overview.settings['cors.allowed_origins'].value.slice(0, 3).join(' · ')}</span>
                        ) : (
                          <span>{t("未配置附加来源")}</span>
                        )}
                      </div>
                    </div>
                    <SettingsButton
                      type="button"
                      variant="icon"
                      title={t("管理来源")}
                      aria-label={t("管理来源")}
                      onClick={() => { setMessage(''); settingRevision.current['cors.allowed_origins'] = overview.settings['cors.allowed_origins'].revision; setOriginsEditorOpen(true); }}
                    >
                      <Globe size={18} aria-hidden="true" />
                    </SettingsButton>
                  </div>
                </div>
              </Section>
              {nameEditorOpen && <SettingsEditDialog title={t("修改实例名称")} size="small" message={message} busy={busy} onClose={() => { setDraft((current) => ({ ...current, 'instance.name': overview.settings['instance.name']?.value || '' })); setNameEditorOpen(false); }}>
                {setting('instance.name', t("名称"), t("最多 80 个字符。"))}
              </SettingsEditDialog>}
              {originsEditorOpen && <SettingsEditDialog title={t("管理附加允许来源")} message={message} busy={busy} onClose={() => { setDraft((current) => ({ ...current, 'cors.allowed_origins': (overview.settings['cors.allowed_origins']?.value || []).join('\n') })); setOriginsEditorOpen(false); }}>
                {setting('cors.allowed_origins', t("精确 HTTPS Origin（每行一个）"), t("例如 https://music.example.com；不接受通配符、路径或末尾斜杠。"), true)}
              </SettingsEditDialog>}
            </div>
          )}
        </>
      )}
      {isAdmin && showStatus && <div className="divide-y divide-[var(--line)] border-b border-[var(--line)]">
        <GoogleAdminSettings key={`google:${accountId}`} session={authSession} />
        <Section title={t("运行概况")}>
          <div className="divide-y divide-[var(--line)]">
            <div className="settings-row">
              <span className="settings-row__label">{t("应用版本")}</span>
              <span className="text-[14px] text-[var(--muted)]">FlareTune {__APP_VERSION__}</span>
            </div>
            <div className="settings-row">
              <span className="settings-row__label">{t("实例状态")}</span>
              <span className="inline-flex items-center gap-1.5 text-[14px]">
                <span className={`w-2 h-2 rounded-full ${status?.state === 'ready' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                <span className={status?.state === 'ready' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'}>
                  {status?.state === 'ready' ? t("就绪 (Ready)") : t("暂时无法验证")}
                </span>
              </span>
            </div>
          </div>
        </Section>
      </div>}
    </div>
  );
}
