import { setUiLanguage, t, useLocale } from '../i18n/index.js';
import React, { useState, useEffect } from 'react';
import {
  ChevronLeft,
  Check,
  User,
} from 'lucide-react';
import { formatPath, returnToParentRoute, syncBrowserHistory } from '../utils/navigation.js';
import { useUIStore } from '../store/useUIStore.js';
import { instanceRequest, updateOwnUiLanguage } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import { AVAILABLE_PLAYER_MODES, PLAYER_MODE_META } from '../constants/playerModes.js';
import { resolveCoverUrl } from '../utils.js';
import AccountSettings from './AccountSettings.jsx';
import { ListeningPreferenceRows } from './ListeningPreferences.jsx';
import LanguagePicker from './LanguagePicker.jsx';
import SelectControl from './SelectControl.jsx';
import PrivateCoverImage from './PrivateCoverImage.jsx';
import SettingsSection, { SettingsGroup } from './SettingsSection.jsx';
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

/**
 * 播放器形态微缩沙盘模型
 */
function PlayerModeMockup({ mode, coverUrl }) {
  if (mode === 'cinematic') {
    return (
      <div className="player-skin-mockup player-skin-mockup--cinematic relative w-full h-full rounded-xl overflow-hidden flex flex-col justify-between p-2.5 select-none transition-all duration-300">
        <div className="absolute inset-0 bg-gradient-to-br from-[#24202c] via-[#181a28] to-[#10151b]" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-black/20 to-black/75" />
        <div
          className="absolute inset-0 opacity-50 transition-opacity duration-500"
          style={{ background: 'radial-gradient(ellipse 80% 60% at 50% 45%, rgba(236, 72, 153, 0.4) 0%, transparent 70%)' }}
        />
        <div className="relative z-10 flex items-center justify-between opacity-80">
          <div className="w-1.5 h-1 border-b-2 border-l-2 border-white -rotate-45" />
          <span className="text-[9px] px-1.5 py-0.5 rounded bg-black/50 backdrop-blur-sm text-white/90 border border-white/10 font-medium flex items-center gap-1">
            <User size={9} strokeWidth={2.4} />
            <span>{t("写真")}</span>
          </span>
        </div>
        <div className="relative z-10 flex flex-col items-center gap-1.5 my-auto">
          <div className="h-1 rounded-full bg-white/35 w-[38%]" />
          <div className="h-2.5 rounded-full bg-white w-[68%] shadow-[0_0_10px_rgba(255,255,255,0.9)] my-0.5" />
          <div className="h-1 rounded-full bg-white/30 w-[48%]" />
        </div>
        <div className="relative z-10 mx-auto w-[46%] h-3 rounded-full bg-white/20 border border-white/30 backdrop-blur-md flex items-center justify-between px-2 shadow-sm">
          <div className="w-1.5 h-1.5 rounded-full bg-white/60" />
          <div className="w-2 h-2 rounded-full bg-white shadow-[0_0_5px_rgba(255,255,255,0.9)]" />
          <div className="w-1.5 h-1.5 rounded-full bg-white/60" />
        </div>
      </div>
    );
  }

  // 经典双栏 Classic
  return (
    <div className="player-skin-mockup player-skin-mockup--classic relative w-full h-full rounded-xl overflow-hidden p-2.5 flex flex-col justify-between select-none transition-all duration-300 bg-gradient-to-br from-[#303338] via-[#202226] to-[#141518] border border-white/10 text-white">
      <div
        className="absolute -left-3 -top-3 w-24 h-24 rounded-full opacity-35 blur-xl pointer-events-none"
        style={{ background: 'color-mix(in srgb, var(--accent, #3b82f6) 40%, white 20%)' }}
      />
      <div className="relative z-10 flex items-center justify-between opacity-60">
        <div className="w-1.5 h-1 border-b-2 border-l-2 border-white -rotate-45" />
        <div className="w-2 h-2 rounded-full bg-white/40" />
      </div>
      <div className="relative z-10 flex items-stretch gap-2.5 flex-1 min-h-0 my-0.5">
        <div className="w-[43%] flex flex-col justify-between shrink-0">
          <div className="relative w-full aspect-square rounded-lg overflow-hidden border border-white/20 shadow-lg bg-black/60 shrink-0">
            <PrivateCoverImage
              src={coverUrl}
              alt=""
              className="w-full h-full object-cover"
              loading="lazy"
            />
          </div>
          <div className="w-full flex flex-col gap-0.5 mt-0.5">
            <div className="h-1.5 w-[75%] rounded-full bg-white font-bold" />
            <div className="w-full h-0.5 rounded-full bg-white/20 overflow-hidden">
              <div className="h-full bg-white w-[42%]" />
            </div>
            <div className="flex items-center justify-between opacity-70 pt-0.5">
              <div className="w-1.5 h-1.5 rounded-full bg-white/40" />
              <div className="w-2 h-2 rounded-full bg-white shadow-sm" />
              <div className="w-1.5 h-1.5 rounded-full bg-white/40" />
            </div>
          </div>
        </div>
        <div className="flex-1 flex flex-col justify-center gap-1 min-w-0 pr-0.5 pl-0.5">
          <div className="h-1 rounded-full bg-white/20 w-[60%]" />
          <div className="h-2 rounded-full bg-white w-[92%] shadow-[0_0_8px_rgba(255,255,255,0.8)] my-0.5" />
          <div className="h-1 rounded-full bg-white/30 w-[55%]" />
          <div className="h-1 rounded-full bg-white/25 w-[75%]" />
          <div className="h-1 rounded-full bg-white/20 w-[85%]" />
          <div className="h-1 rounded-full bg-white/10 w-[45%]" />
        </div>
      </div>
    </div>
  );
}

export default function SettingsView({ route, section, themePreference = 'system', selectTheme }) {
  useLocale();
  const playerMode = useUIStore((state) => state.playerMode);
  const setPlayerMode = useUIStore((state) => state.setPlayerMode);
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

  // 播放器状态
  const currentSong = usePlayerStore((s) => s.currentSong);
  const coverUrl = resolveCoverUrl(currentSong?.cover_url || '');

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

  const playerModeSection = (
    <SettingsSection title={t("播放器外观")}>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-3.5" role="group" aria-label={t("播放器外观")}>
        {AVAILABLE_PLAYER_MODES.map((mode) => {
          const meta = PLAYER_MODE_META[mode];
          if (!meta) return null;
          const active = mode === playerMode;
          const Icon = meta.icon;

          return (
            <button type="button" aria-pressed={active}
              key={mode}
              onClick={() => setPlayerMode(mode)}
              className={`group flex w-full text-left items-center gap-3.5 rounded-xl p-3 border transition-all cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                active
                  ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_6%,var(--surface-raised))] shadow-2xs'
                  : 'border-[var(--line)] bg-[var(--surface)] hover:border-[var(--line-strong)]'
              }`}
            >
              {/* 左侧：严格 16:10 黄金比例微缩沙盘 (绝不拉伸变形，高度紧凑) */}
              <div className="w-40 sm:w-44 lg:w-48 aspect-[16/10] rounded-lg overflow-hidden border border-white/15 shadow-2xs shrink-0 bg-black/40">
                <PlayerModeMockup
                  mode={mode}
                  coverUrl={coverUrl}
                />
              </div>

              {/* 右侧：信息与控制区 */}
              <div className="flex-1 min-w-0 flex flex-col justify-between self-stretch py-0.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-current/10 text-[var(--accent)]">
                        <Icon size={12} strokeWidth={2} />
                      </span>
                      <strong className="text-xs font-semibold text-[var(--ink)] truncate">
                        {t(meta.name)}
                      </strong>
                    </div>

                    {active && (
                      <div className="w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shrink-0">
                        <Check size={10} strokeWidth={3} />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </SettingsSection>
  );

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

              <SettingsGroup className="mt-8">
                {playerModeSection}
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
