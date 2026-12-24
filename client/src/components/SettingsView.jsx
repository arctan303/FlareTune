import { setUiLanguage, t, useLocale } from '../i18n/index.js';
import React, { useState, useEffect } from 'react';
import {
  ChevronLeft,
} from 'lucide-react';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import { useUIStore } from '../store/useUIStore.js';
import { instanceRequest, updateOwnUiLanguage } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import AccountSettings from './AccountSettings.jsx';
import { ListeningPreferenceRows } from './ListeningPreferences.jsx';
import LanguagePicker from './LanguagePicker.jsx';
import SelectControl from './SelectControl.jsx';
import { SettingsGroup } from './SettingsSection.jsx';
import { SettingsButton } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import AdminView from './AdminView.jsx';
import CatalogSourcesSettings, { CatalogSourcesConfig } from './CatalogSourcesSettings.jsx';
import LyricTranslationLanguageSettings from './LyricTranslationLanguageSettings.jsx';
import LyricWorkbenchSettings, { LyricSourcesSettings } from './LyricWorkbenchSettings.jsx';
import NativeAiSettings from './NativeAiSettings.jsx';

function openService(section) {
  syncBrowserHistory(formatPath({ type: 'page', page: 'settings', section }));
}

function ServiceSettings({ session, sourcesOnly = false, children }) {
  const accountId = session.user.accountId;
  const loadPolicy = React.useCallback(
    (signal) => instanceRequest('admin/lyrics/settings', { expectedAccountId: accountId, signal }),
    [accountId],
  );
  const policyResource = useSettingsResource(loadPolicy);
  if (sourcesOnly) return <>
    {policyResource.error && <div role="alert" className="flex items-center gap-3 text-sm">
      {t('操作未完成，请重试。')}
      <SettingsButton onClick={() => void policyResource.refresh().catch(() => {})}>{t('重试')}</SettingsButton>
    </div>}
    <LyricSourcesSettings options={{ expectedAccountId: accountId, csrfToken: session.csrfToken }}
      onlineEnabled={policyResource.data?.value.onlineEnabled === true} />
  </>;

  return (
    <>
      <SettingsGroup title={t('内容语言')}>
        <LyricTranslationLanguageSettings session={session} policyResource={policyResource} />
      </SettingsGroup>
      {children}
      <SettingsGroup title={t('歌词服务')}>
        <LyricWorkbenchSettings onManageSources={() => openService('admin-lyric-sources')} session={session} policyResource={policyResource} />
      </SettingsGroup>
    </>
  );
}

export default function SettingsView({ route, section, themePreference = 'system', selectTheme }) {
  useLocale();
  const authSession = useUIStore((state) => state.authSession);
  const setAuthSession = useUIStore((state) => state.setAuthSession);
  const user = authSession?.user;

  const isAdmin = authSession?.authenticated && user?.role === 'admin';
  const validSections = [
    'appearance',
    'personal',
    'admin-catalog',
    'admin-services',
    'admin-lyric-sources',
    'admin-ai-plans',
    'admin-add-song',
    'admin-accounts',
    'admin-system',
  ];
  const rawSection = section || 'appearance';
  const requestedSection = rawSection === 'connections'
    ? 'personal'
    : rawSection === 'listening'
      ? 'appearance'
      : ['admin-lyrics', 'admin-ai', 'admin-extensions'].includes(rawSection)
        ? 'admin-services'
        : rawSection;
  const activeSection = validSections.includes(requestedSection)
    && (isAdmin || !requestedSection.startsWith('admin'))
    ? requestedSection
    : 'appearance';

  useEffect(() => {
    const path = formatPath({ ...route, type: 'page', page: 'settings', section: activeSection,
      ...(activeSection !== rawSection ? { pluginId: undefined, pluginSection: undefined } : {}) });
    if (window.location.pathname !== path) syncBrowserHistory(path, { replace: true });
  }, [activeSection, rawSection, route?.pluginId, route?.pluginSection]);

  // 本地组件状态
  const [languageBusy, setLanguageBusy] = useState(false);
  const [languageError, setLanguageError] = useState('');

  const saveLanguage = async (nextLanguage) => {
    if (languageBusy || !user?.accountId || (nextLanguage === (user?.uiLanguage || 'auto') && !languageError)) return;
    setLanguageBusy(true);
    setLanguageError('');
    try {
      await updateOwnUiLanguage(nextLanguage, authSession.csrfToken, user.accountId);
      if (useUIStore.getState().authSession?.user?.accountId !== user.accountId) return;
      setAuthSession((current) => current.user?.accountId === user.accountId
        ? { ...current, user: { ...current.user, uiLanguage: nextLanguage } } : current);
      if (!await setUiLanguage(nextLanguage)) setLanguageError('语言资源加载失败，请重试。');
    } catch {
      setLanguageError('界面语言保存失败，请重试。');
    } finally {
      setLanguageBusy(false);
    }
  };

  return (
    <div className="app-page settings-page pb-28">
      <div className="settings-main-pane mx-auto w-full max-w-4xl">
          {/* 分支 1：播放与外观（扁平无外框、统一 3 级字阶、右沿一条线对齐） */}
          {activeSection === 'appearance' && (
            <div className="animate-[fade-in_0.2s_ease-out]">
              <header className="pb-4 border-b border-[var(--line)]">
                <h1 className="text-[22px] font-semibold tracking-tight text-[var(--ink)]">{t("播放与外观")}</h1>
              </header>

              {/* 常规与播放（界面语言 + 外观模式 + 点按歌曲时 + 歌词间奏器） */}
              <SettingsGroup>
                <div className="py-1">
                  <div className="settings-row">
                    <span className="settings-row__label">{t('界面语言')}</span>
                    <LanguagePicker showLabel={false} disabled={languageBusy} onChange={saveLanguage} />
                  </div>
                  {languageError && <p role="alert" className="pb-2 text-[13px] text-red-600 dark:text-red-400">{t(languageError)}</p>}
                </div>

                <div className="settings-row">
                  <span className="settings-row__label">{t("外观模式")}</span>
                  <SelectControl
                    className="max-w-full"
                    aria-label={t("外观模式")}
                    allowInReadOnly
                    value={themePreference}
                    onChange={(event) => selectTheme?.(event.target.value)}
                  >
                    <option value="system">{t("跟随系统")}</option>
                    <option value="light">{t("浅色模式")}</option>
                    <option value="dark">{t("深色模式")}</option>
                  </SelectControl>
                </div>

                <ListeningPreferenceRows />
              </SettingsGroup>
            </div>
          )}

          {activeSection === 'personal' && <AccountSettings />}

          {/* 分支 3：站点管理子页面（曲库管理 / 服务与来源 / 账号管理 / 系统设置） */}
          {activeSection === 'admin-catalog' && isAdmin && (
            <CatalogSourcesSettings
              key={`catalog:${authSession.user.accountId}`}
              session={authSession}
              onUpload={() => syncBrowserHistory(formatPath({ type: 'page', page: 'settings', section: 'admin-add-song' }))}
              onOpenConfig={() => syncBrowserHistory(formatPath({ type: 'page', page: 'settings', section: 'admin-services' }))}
            />
          )}
          {activeSection.startsWith('admin-') && !['admin-catalog', 'admin-add-song'].includes(activeSection) && isAdmin && (
            <div className="space-y-6 animate-[fade-in_0.2s_ease-out]">
              <header className="border-b border-[var(--line)] pb-4">
                {['admin-lyric-sources', 'admin-ai-plans'].includes(activeSection) ?
                  <button type="button" className="flex min-h-10 items-center gap-1 text-sm text-[var(--muted)] hover:text-[var(--ink)]"
                    onClick={() => returnToParentRoute(formatPath({ type: 'page', page: 'settings', section: 'admin-services' }))}><ChevronLeft size={16} aria-hidden="true" />{t('服务与来源')}</button> :
                <h1 className="text-[22px] font-semibold tracking-tight text-[var(--ink)]">
                  {{
                    'admin-services': t('服务与来源'),
                    'admin-accounts': t('账号管理'),
                    'admin-system': t('系统设置'),
                  }[activeSection] || t("站点管理")}
                </h1>}
              </header>
              <React.Suspense fallback={<SettingsSkeleton cards={3} rows={2} label="正在打开站点管理…" />}>
                {activeSection === 'admin-services' ? (
                  <div className="space-y-6">
                    <ServiceSettings key={authSession.user.accountId} session={authSession}>
                      <SettingsGroup title={t('曲库来源')}>
                        <CatalogSourcesConfig
                          key={`sources:${authSession.user.accountId}`}
                          session={authSession}
                          onOpenCatalog={() => syncBrowserHistory(formatPath({ type: 'page', page: 'settings', section: 'admin-catalog' }))}
                        />
                      </SettingsGroup>
                    </ServiceSettings>
                    <SettingsGroup title={t('AI 服务')}>
                      <NativeAiSettings onManage={() => openService('admin-ai-plans')} key={`ai:${authSession.user.accountId}`} session={authSession} />
                    </SettingsGroup>
                  </div>
                ) : activeSection === 'admin-lyric-sources' ? (
                  <ServiceSettings key={authSession.user.accountId} session={authSession} sourcesOnly />
                ) : activeSection === 'admin-ai-plans' ? (
                  <NativeAiSettings key={authSession.user.accountId} session={authSession} />
                ) : (
                  <AdminView key={`${authSession.user.accountId}:${activeSection}`} embeddedTab={activeSection.replace('admin-', '')} />
                )}
              </React.Suspense>
            </div>
          )}
      </div>
    </div>
  );
}
