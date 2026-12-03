import { t } from '../i18n/index.js';
import React from 'react';
import { BookOpen, RefreshCw, X } from 'lucide-react';
import { useUIStore } from '../store/useUIStore.js';
import PageBackButton from './PageBackButton.jsx';
import { localizeLibraryPlaylist } from '../constants/roamLanguages.js';
import { useModalFocus } from '../hooks/useModalFocus.js';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';

export const cleanPlaylistDescription = (value) => value
    ? value.replace(/\\r\\n|\\n|\\r/g, '\n')
    : '';

export function PlaylistDescriptionDrawer({ playlist, info, isOpen, onClose }) {
    const isFullScreen = useUIStore((state) => state.isFullScreen);
    const [mounted, setMounted] = React.useState(false);
    const [isClosing, setIsClosing] = React.useState(false);
    const closeButtonRef = React.useRef(null);
    const modalRef = React.useRef(null);
    useModalFocus({ active: isOpen && mounted, modalRef, initialFocusRef: closeButtonRef, onClose });

    React.useEffect(() => {
        if (isOpen) {
            setMounted(true);
            setIsClosing(false);
        } else if (mounted) {
            setIsClosing(true);
            const timer = setTimeout(() => setMounted(false), 300);
            return () => clearTimeout(timer);
        }
        return undefined;
    }, [isOpen, mounted]);

    if (!mounted) return null;
    return (
        <div ref={modalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-hidden={!isOpen || undefined} inert={!isOpen ? '' : undefined} aria-labelledby="playlist-desc-drawer-title" className={`fixed inset-0 z-[100] flex justify-end ${isFullScreen ? 'dark' : ''}`}>
            <div className={`absolute inset-0 transition-opacity duration-300 ${isClosing ? 'opacity-0' : 'opacity-100'} drawer-backdrop`} onClick={onClose} />
            <div className={`theme-drawer w-full sm:w-[440px] h-full relative z-10 flex flex-col ${isClosing ? 'animate-[slide-out-right_0.3s_ease-in]' : 'animate-[slide-in-right_0.3s_ease-out]'} overflow-y-auto`}>
                <div className="theme-drawer__header sticky top-0 z-10 flex items-center justify-between px-6 py-5">
                    <h2 id="playlist-desc-drawer-title" className="theme-drawer__title text-lg font-semibold flex items-center gap-2">
                        <BookOpen size={20} strokeWidth={1.8} />{t("歌单简介")}</h2>
                    <button ref={closeButtonRef} aria-label={t("关闭歌单简介")} onClick={onClose} className="theme-drawer__close flex items-center justify-center">
                        <X size={16} strokeWidth={2} />
                    </button>
                </div>
                <div className="flex-1 overflow-y-auto px-6 py-5">
                    <p className="theme-drawer__meta text-xs uppercase tracking-wider mb-1">{playlist?.type === 'liked' ? t("私人精选") : t("歌单详情")}</p>
                    <h3 className="theme-drawer__title text-xl font-bold mb-2">{playlist?.kind === 'favorite' ? t("我的收藏") : playlist?.name}</h3>
                    {info?.creator && <p className="theme-drawer__meta text-xs mb-5">{t("创建者：")}{info.creator} {info?.createdAt ? ` • ${info.createdAt}` : ''}</p>}
                    <div className="theme-drawer__body text-sm space-y-3 leading-relaxed whitespace-pre-line border-t border-[var(--soft-line)] pt-4">
                        {cleanPlaylistDescription(info?.description) || t("暂无详细介绍。")}
                    </div>
                </div>
            </div>
        </div>
    );
}

export function PendingPlaylistDetail({ loadState, onClose, onRetry, headingRef }) {
    if (!['skeleton', 'error'].includes(loadState.status)) return null;
    if (loadState.status === 'error') {
        return (
            <div className="app-page playlist-detail playlist-detail--pending detail-page-shell w-full">
                <div className="detail-page-topbar">
                    <PageBackButton onClick={onClose} />
                </div>
                <section className="playlist-load-error state-panel state-panel--error" aria-labelledby="playlist-load-error-title">
                    <h2 ref={headingRef} id="playlist-load-error-title" tabIndex={-1}>{t("歌单暂时无法打开")}</h2>
                    <p className="state-panel__copy">{t(loadState.error?.message || '请求没有完成，请稍后重试。')}</p>
                    <button type="button" className="primary-button mt-5 inline-flex min-h-11 items-center gap-2 px-5" onClick={() => onRetry(loadState.playlist)}>
                        <RefreshCw size={17} aria-hidden="true" />{t("重新加载")}</button>
                </section>
            </div>
        );
    }

    const title = loadState.playlist?.kind === 'favorite'
        ? t("我的收藏")
        : (localizeLibraryPlaylist(loadState.playlist).playlist?.name || t("歌单"));

    return (
        <div className="app-page playlist-detail playlist-detail--pending detail-page-shell w-full" aria-labelledby="playlist-loading-title" aria-busy="true">
            <div className="detail-page-topbar">
                <PageBackButton onClick={onClose} />
            </div>
            <div className="detail-split-layout">
                <aside className="detail-split-layout__aside">
                    <div className="detail-split-layout__cover catalog-skeleton__block rounded-2xl" aria-hidden="true" />
                    <div className="detail-split-layout__copy flex flex-col items-center">
                        <p className="text-xs font-medium tracking-wide text-[var(--muted)]">{t("正在打开")}</p>
                        <h2 ref={headingRef} id="playlist-loading-title" tabIndex={-1} className="detail-split-layout__title mt-1.5 font-bold text-[var(--ink)] line-clamp-2 outline-none">{title}</h2>
                        <div className="catalog-skeleton__block h-3.5 w-32 mt-3" aria-hidden="true" />
                        <div className="detail-icon-actions mt-5 justify-center" aria-hidden="true">
                            <span className="catalog-skeleton__block rounded-full w-14 h-14" />
                            <span className="catalog-skeleton__block rounded-full w-11 h-11" />
                        </div>
                    </div>
                </aside>
                <div className="detail-split-layout__main custom-scrollbar" aria-hidden="true">
                    <CatalogSkeleton type="songs" overview={false} trackGridClassName="track-list track-list--detail" />
                </div>
            </div>
            <span className="sr-only" role="status">{t("正在加载歌单详情")}</span>
        </div>
    );
}
