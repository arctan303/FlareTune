import { t } from '../i18n/index.js';
import React from 'react';
import {
  Activity,
  Compass,
  Disc,
  Home,
  Library,
  Languages,
  Menu,
  PictureInPicture,
  PictureInPicture2,
  Palette,
  Search,
  Settings,
  SlidersHorizontal,
  FileText,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import AccountMenu from './AccountMenu.jsx';
import SidebarMiniPlayer from './SidebarMiniPlayer.jsx';
import TuneWordmark from './TuneWordmark.jsx';
import PageBackButton from './PageBackButton.jsx';
import { useCompactPlayerPlacement } from '../hooks/useCompactPlayerPlacement.js';
import { useSidebarNavigationMotion } from '../hooks/useSidebarNavigationMotion.js';
import { useUIStore } from '../store/useUIStore.js';
import { returnFromSidebarWorkspace } from '../utils/navigation.js';

const PRIMARY_ITEMS = [
  { id: 'home', label: '主页', icon: Home, order: 10 },
  { id: 'discover', label: '发现', icon: Compass, order: 20 },
  { id: 'search', label: '搜索', icon: Search, order: 30 },
  { id: 'library', label: '资料库', icon: Library, order: 40 },
];

const PERSONAL_SETTINGS = [
  { id: 'personal', label: '账号与安全', icon: UserRound },
  { id: 'appearance', label: '播放与外观', icon: Palette },
];

const ADMIN_SETTINGS = [
  { id: 'admin-catalog', label: '曲库管理', icon: Disc },
  { id: 'admin-services', label: '服务与来源', icon: SlidersHorizontal },
  { id: 'admin-accounts', label: '账号管理', icon: Users },
  { id: 'admin-system', label: '系统设置', icon: Activity },
];
const LYRICS_SECTIONS = [
  { id: 'current', label: '当前歌词', icon: Languages },
  { id: 'tools', label: '文件与管理', icon: FileText },
  { id: 'candidates', label: '候选歌词', icon: Search },
];

export default function AppSidebar({ activePage, activeRoute, onNavigate }) {
  const [isMobileOpen, setIsMobileOpen] = React.useState(false);
  const { placement, transition, isPageOverride } = useCompactPlayerPlacement(activePage, activeRoute);
  const isFullScreen = useUIStore((state) => state.isFullScreen);
  const settingsActiveSection = activeRoute?.type === 'page' && activeRoute.page === 'settings'
    ? (activeRoute.section === 'connections'
      ? 'personal'
      : activeRoute.section === 'listening'
        ? 'appearance'
        : activeRoute.section === 'admin-add-song'
          ? 'admin-catalog'
          : ['admin-lyrics', 'admin-ai', 'admin-extensions', 'admin-lyric-sources', 'admin-ai-plans'].includes(activeRoute.section)
            ? 'admin-services'
            : activeRoute.section || 'appearance')
    : null;
  const lyricsActiveSection = activeRoute?.page === 'lyrics' ? activeRoute.section || 'current' : 'current';
  const isAdmin = useUIStore((state) => state.authSession?.authenticated && state.authSession?.user?.role === 'admin');
  const setCompactPlayerPlacement = useUIStore((state) => state.setCompactPlayerPlacement);
  const sidebarRef = React.useRef(null);
  const navigationRef = useSidebarNavigationMotion(activePage, activeRoute);
  const closeButtonRef = React.useRef(null);
  const previousFocusRef = React.useRef(null);

  React.useEffect(() => {
    if (!isMobileOpen) return undefined;
    previousFocusRef.current = document.activeElement;
    const mainContent = sidebarRef.current?.closest('.app-workspace')?.querySelector('.app-main');
    mainContent?.setAttribute('inert', '');
    const focusTimer = requestAnimationFrame(() => closeButtonRef.current?.focus());
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsMobileOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = Array.from(sidebarRef.current?.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) || []).filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      mainContent?.removeAttribute('inert');
      previousFocusRef.current?.focus?.();
    };
  }, [isMobileOpen]);

  const navigate = (page, section) => {
    onNavigate(page, section);
    setIsMobileOpen(false);
  };

  const selectSettingsSection = (section) => {
    onNavigate('settings', section);
    setIsMobileOpen(false);
  };

  const renderSettingsItem = ({ id, label, icon: Icon }) => (
    <button
      key={id}
      type="button"
      className={`app-nav-item ${settingsActiveSection === id ? 'is-active' : ''}`}
      onClick={() => selectSettingsSection(id)}
      aria-current={settingsActiveSection === id ? 'page' : undefined}
      title={t(label)}
      data-tooltip={t(label)}
    >
      <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
      <span>{t(label)}</span>
    </button>
  );

  const returnFromLyrics = () => {
    if (!useUIStore.getState().approveLyricsWorkspaceExit()) return;
    returnFromSidebarWorkspace('/home');
    setIsMobileOpen(false);
  };

  const returnFromSecondarySidebar = () => {
    returnFromSidebarWorkspace('/home');
    setIsMobileOpen(false);
  };

  return (
    <>
      <header className="app-mobile-header">
        <button type="button" className="app-mobile-brand" onClick={() => navigate('home')}>
          <TuneWordmark />
        </button>
        <button
          type="button"
          className="app-mobile-menu-button"
          onClick={() => setIsMobileOpen(true)}
          aria-expanded={isMobileOpen}
          aria-controls="app-primary-sidebar"
          aria-label={t("打开导航")}
        >
          <Menu size={21} aria-hidden="true" />
        </button>
      </header>

      {isMobileOpen && (
        <button
          type="button"
          className="app-sidebar-backdrop"
          onClick={() => setIsMobileOpen(false)}
          aria-label={t("关闭导航")}
        />
      )}

      <aside
        ref={sidebarRef}
        id="app-primary-sidebar"
        className={`app-sidebar ${isMobileOpen ? 'is-mobile-open' : ''}`}
        data-player-placement={placement}
        aria-label={t("Tune 主导航")}
      >
        <div className="app-sidebar__topbar">
          <button type="button" className="app-sidebar__brand" onClick={() => navigate('home')} data-tooltip="Tune">
            <TuneWordmark />
          </button>
          <button
            ref={closeButtonRef}
            type="button"
            className="app-sidebar__close"
            onClick={() => setIsMobileOpen(false)}
            aria-label={t("关闭导航")}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <nav ref={navigationRef} className="app-sidebar__nav" aria-label={activePage === 'settings' ? t("设置分类") : activePage === 'lyrics' ? t("歌词工作台分区") : t("主要页面")}>
          {activePage === 'lyrics' ? (
            <>
              <PageBackButton label={t('返回')} className="app-nav-item app-sidebar__back" onClick={returnFromLyrics} />
              {LYRICS_SECTIONS.map(({ id, label, icon: Icon }) => <button key={id} type="button"
                className={`app-nav-item ${lyricsActiveSection === id ? 'is-active' : ''}`}
                aria-current={lyricsActiveSection === id ? 'page' : undefined}
                onClick={() => navigate('lyrics', id)} data-tooltip={t(label)}>
                <Icon size={19} strokeWidth={1.8} aria-hidden="true" /><span>{t(label)}</span>
              </button>)}
            </>
          ) : activePage === 'settings' ? (
            <>
              <PageBackButton label={t("返回")} className="app-nav-item app-sidebar__back" onClick={returnFromSecondarySidebar} />
              <div className="app-sidebar__nav-group" aria-label={t("个人偏好")}>
                <p className="app-sidebar__group-label">{t("个人偏好")}</p>
                {PERSONAL_SETTINGS.map(renderSettingsItem)}
              </div>
              {isAdmin && (
                <div className="app-sidebar__nav-group" aria-label={t("站点管理")}>
                  <p className="app-sidebar__group-label">{t("站点管理")}</p>
                  {ADMIN_SETTINGS.map(renderSettingsItem)}
                </div>
              )}
            </>
          ) : <>
          {PRIMARY_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`app-nav-item ${activePage === id || (['history', 'stats'].includes(activePage) && id === 'home') ? 'is-active' : ''}`}
              onClick={() => navigate(id)}
              aria-current={activePage === id ? 'page' : undefined}
              data-tooltip={t(label)}
            >
              <Icon size={19} strokeWidth={1.8} aria-hidden="true" />
              <span>{t(label)}</span>
            </button>
          ))}
          <button
            type="button"
            className={`app-nav-item ${activePage === 'settings' ? 'is-active' : ''}`}
            onClick={() => navigate('settings')}
            data-tooltip={t("设置")}
            aria-current={activePage === 'settings' ? 'page' : undefined}
          >
            <Settings size={19} strokeWidth={1.8} aria-hidden="true" />
            <span>{t("设置")}</span>
          </button>
          </>}
        </nav>

        {(() => {
          const isTransitioningToSidebar = transition?.to === 'sidebar';
          const isTransitioningFromSidebar = transition?.from === 'sidebar';
          const shouldRenderSidebarPlayer = placement === 'sidebar' || isTransitioningToSidebar || (isTransitioningFromSidebar && transition?.phase === 'exit');
          const isSlotOpen = placement === 'sidebar' && !(isTransitioningFromSidebar && transition?.phase === 'exit');

          return (
            <div className="app-sidebar__secondary" aria-label={t("辅助功能")}>
              {shouldRenderSidebarPlayer && (
                <div className={`sidebar-mini-player__motion-slot ${isSlotOpen ? 'is-open' : ''} ${isFullScreen ? 'sidebar-mini-player__motion-slot--fullscreen' : ''}`}
                  aria-hidden={isFullScreen || !isSlotOpen || undefined} inert={isFullScreen || !isSlotOpen ? '' : undefined}>
                  <SidebarMiniPlayer
                    isTransitioning={Boolean(transition)}
                    motionPhase={transition?.from === 'sidebar' && transition.phase === 'exit'
                      ? 'exit'
                      : transition?.to === 'sidebar' && transition.phase === 'enter' ? 'enter' : null}
                  />
                </div>
              )}
              <div className="app-sidebar__footer">
                <AccountMenu onNavigate={navigate} />
                {!isPageOverride && (
                  <button
                    type="button"
                    className="app-sidebar__placement-btn"
                    onClick={() => {
                      setCompactPlayerPlacement(placement === 'sidebar' ? 'dock' : 'sidebar');
                      setIsMobileOpen(false);
                    }}
                    disabled={Boolean(transition)}
                    data-tooltip={placement === 'sidebar' ? t("切换到底部播放器") : t("切换到侧边播放器")}
                    title={placement === 'sidebar' ? t("切换到底部播放器") : t("切换到侧边播放器")}
                    aria-label={placement === 'sidebar' ? t("切换到底部播放器") : t("切换到侧边播放器")}
                  >
                    {placement === 'sidebar' ? (
                      <PictureInPicture size={18} strokeWidth={1.8} aria-hidden="true" />
                    ) : (
                      <PictureInPicture2 size={18} strokeWidth={1.8} aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </aside>
    </>
  );
}
