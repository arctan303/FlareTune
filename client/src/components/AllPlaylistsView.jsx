import { t } from '../i18n/index.js';
import React from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ArrowUpDown, GripVertical, Loader2, Plus, X } from 'lucide-react';
import PlaylistShelfGrid from './PlaylistShelfGrid.jsx';
import { CollectionCardCover, collectionCardCopy } from './catalog/CollectionCard.jsx';
import PageBackButton from './PageBackButton.jsx';
import { accountPlaylistsStore, useAccountPlaylists } from '../accountPlaylists.js';
import { showToast, useUIStore } from '../store/useUIStore.js';
import { nearestPlaylistSlot } from '../playlistGridDrag.js';
import { albumColumnsForWidth, albumGridLayout } from './catalog/albumGridLayout.js';
import CatalogSkeleton from './catalog/CatalogSkeleton.jsx';
import { useModalFocus } from '../hooks/useModalFocus.js';
import { libraryShelfEntries, usePersonalLibrary } from '../personalLibrary.js';

const LOCAL_SHELF_ORDER_PREFIX = 'flaretune:library-order:v1:';

function readLocalShelfOrder(accountId) {
    if (!accountId || typeof localStorage === 'undefined') return [];
    try {
        const raw = localStorage.getItem(`${LOCAL_SHELF_ORDER_PREFIX}${accountId}`);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
        return [];
    }
}

function writeLocalShelfOrder(accountId, ids) {
    if (!accountId || typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(`${LOCAL_SHELF_ORDER_PREFIX}${accountId}`, JSON.stringify(ids.map(String)));
    } catch {}
}

function clearLocalShelfOrder(accountId) {
    if (!accountId || typeof localStorage === 'undefined') return;
    try {
        localStorage.removeItem(`${LOCAL_SHELF_ORDER_PREFIX}${accountId}`);
    } catch {}
}

const LIBRARY_SORT_OPTIONS = [
    { key: 'custom', label: '自定义顺序' },
    { key: 'updated', label: '最近更新' },
    { key: 'name', label: '名称' },
    { key: 'tracks', label: '曲目数' },
];

export default function AllPlaylistsView({
    playlists,
    songsMap,
    loadState,
    accountStatus = 'ready',
    accountError,
    onRetryAccount,
    onOpen,
    onOpenPinned,
    onPrefetch,
    onBack,
    onManageShelf,
    isAuthenticated,
    isLeaving = false,
    standalone = false,
    session,
}) {
    const memberPlaylists = useAccountPlaylists((state) => state.playlists);
    const serverShelf = useAccountPlaylists((state) => state.shelf);
    const hasServerShelf = Boolean(serverShelf && Number.isInteger(serverShelf.revision));
    const accountId = useUIStore((state) => state.authSession?.user?.accountId || null);
    const regularCount = memberPlaylists.filter((p) => p.kind === 'regular').length;
    const [sortMode, setSortMode] = React.useState('custom');
    const [localOrderIds, setLocalOrderIds] = React.useState(() => readLocalShelfOrder(accountId));
    React.useEffect(() => {
        setLocalOrderIds(hasServerShelf ? [] : readLocalShelfOrder(accountId));
    }, [accountId, hasServerShelf]);

    const [isCreateOpen, setIsCreateOpen] = React.useState(false);
    const [name, setName] = React.useState('');
    const [description, setDescription] = React.useState('');
    const [isCreating, setIsCreating] = React.useState(false);
    const [errorMsg, setErrorMsg] = React.useState('');
    const nameInputRef = React.useRef(null);
    const createModalRef = React.useRef(null);
    const createAttemptRef = React.useRef(null);
    useModalFocus({ active: isCreateOpen, modalRef: createModalRef, initialFocusRef: nameInputRef,
        onClose: () => setIsCreateOpen(false), busy: isCreating });

    // 确保当前账号的「我的收藏」歌单必定合并在首位，并应用排序
    const favoriteInAccount = memberPlaylists.find((p) => p.kind === 'favorite');
    const combinedPlaylists = React.useMemo(() => {
        let base = playlists;
        if (favoriteInAccount) {
            const exists = playlists.some((p) => String(p.id) === String(favoriteInAccount.id) || p.kind === 'favorite');
            if (!exists) base = [{ ...favoriteInAccount, source: 'member' }, ...playlists];
        }
        if (hasServerShelf || !localOrderIds.length) return base;
        const orderMap = new Map(localOrderIds.map((id, idx) => [String(id), idx]));
        const orderOf = item => orderMap.get(String(item.id)) ?? Number.MAX_SAFE_INTEGER;
        return [...base].sort((a, b) => orderOf(a) - orderOf(b));
    }, [playlists, favoriteInAccount, hasServerShelf, localOrderIds]);

    const library = usePersonalLibrary(standalone ? session?.user?.accountId : null);
    const libraryEntries = React.useMemo(() => {
        const entries = libraryShelfEntries(library.data, combinedPlaylists);
        if (sortMode === 'custom') return entries;
        const favorites = entries.filter(item => item.kind === 'favorite');
        const rest = entries.filter(item => item.kind !== 'favorite');
        if (sortMode === 'updated') {
            const updatedAt = item => Number(item.updatedAt || item.createdAt || item.addedAt) || 0;
            rest.sort((a, b) => updatedAt(b) - updatedAt(a));
        } else if (sortMode === 'name') {
            const label = item => String(item.name || item.title || '');
            rest.sort((a, b) => label(a).localeCompare(label(b)));
        } else if (sortMode === 'tracks') {
            rest.sort((a, b) => (Number(b.songCount) || 0) - (Number(a.songCount) || 0));
        }
        return [...favorites, ...rest];
    }, [library.data, combinedPlaylists, sortMode]);
    const libraryPlaylistIds = JSON.stringify(combinedPlaylists.map(playlist => playlist.id).sort());
    const refreshLibrary = library.refresh;
    const observedMembers = React.useRef(null);
    React.useEffect(() => {
        const previous = observedMembers.current;
        observedMembers.current = { subject: library.subject, ids: libraryPlaylistIds };
        if (refreshLibrary) void refreshLibrary({
            fresh: previous?.subject === library.subject && previous.ids !== libraryPlaylistIds,
        }).catch(() => {});
    }, [refreshLibrary, library.subject, libraryPlaylistIds]);

    // 页面内直接排序编辑模式
    const [isOrdering, setIsOrdering] = React.useState(false);
    const [draftPlaylists, setDraftPlaylists] = React.useState(libraryEntries);
    const mixedOrderRevision = React.useRef(null);
    const [isSavingOrder, setIsSavingOrder] = React.useState(false);
    const [activeDragIndex, setActiveDragIndex] = React.useState(null);
    const [floatingDrag, setFloatingDrag] = React.useState(null);
    const dragIndexRef = React.useRef(null);
    const dragCleanupRef = React.useRef(null);
    const floatingElRef = React.useRef(null);
    const shelfGridRef = React.useRef(null);
    const contentRef = React.useRef(null);
    const [availableColumns, setAvailableColumns] = React.useState(2);
    React.useLayoutEffect(() => {
        const element = contentRef.current;
        const update = () => {
            if (element?.clientWidth) setAvailableColumns(albumColumnsForWidth(Math.max(0, element.clientWidth - 4)));
        };
        update();
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
        observer?.observe(element);
        if (!observer) window.addEventListener('resize', update);
        return () => {
            observer?.disconnect();
            if (!observer) window.removeEventListener('resize', update);
        };
    }, []);
    const reorderAnimationsRef = React.useRef(new Map());
    const settleTimerRef = React.useRef(null);

    React.useEffect(() => () => {
        dragCleanupRef.current?.();
        clearTimeout(settleTimerRef.current);
        for (const animation of reorderAnimationsRef.current.values()) animation.cancel();
    }, []);

    React.useEffect(() => {
        if (!isOrdering) {
            setDraftPlaylists(libraryEntries);
        }
    }, [libraryEntries, isOrdering]);

    React.useEffect(() => {
        createAttemptRef.current = null;
        if (isCreateOpen) {
            setName('');
            setDescription('');
            setErrorMsg('');
        }
    }, [isCreateOpen]);

    const handleStartOrdering = () => {
        mixedOrderRevision.current = library.data?.revision ?? null;
        setDraftPlaylists([...libraryEntries]);
        setIsOrdering(true);
    };

    const handleCancelOrdering = () => {
        setDraftPlaylists([...libraryEntries]);
        setIsOrdering(false);
        setActiveDragIndex(null);
        dragIndexRef.current = null;
        setFloatingDrag(null);
    };

    const handleMoveBy = (fromIndex, offset) => {
        const toIndex = fromIndex + offset;
        if (toIndex < 0 || toIndex >= draftPlaylists.length) return;
        setDraftPlaylists((current) => {
            const next = [...current];
            const [moved] = next.splice(fromIndex, 1);
            next.splice(toIndex, 0, moved);
            return next;
        });
    };

    const handlePointerDownHandle = (index, event, cardEl) => {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        const handleEl = event.currentTarget;
        const pointerId = event.pointerId;
        try {
            handleEl.setPointerCapture?.(pointerId);
        } catch {}

        const targetCard = cardEl || handleEl.closest?.('[data-playlist-index]');
        const rect = targetCard?.getBoundingClientRect?.() || handleEl.getBoundingClientRect();
        const grabOffsetX = event.clientX - rect.left;
        const grabOffsetY = event.clientY - rect.top;

        const playlist = draftPlaylists[index];
        if (!playlist) return;

        clearTimeout(settleTimerRef.current);
        flushSync(() => {
            setActiveDragIndex(index);
            setFloatingDrag({
                playlist,
                width: rect.width,
                height: rect.height,
                initialX: rect.left,
                initialY: rect.top,
                grabOffsetX,
                grabOffsetY,
            });
        });
        dragIndexRef.current = index;
        const orderBeforeDrag = [...draftPlaylists];

        const gridCards = () => Array.from(shelfGridRef.current?.children || [])
            .filter((element) => element.hasAttribute('data-playlist-key'));

        const animateReorder = (fromIdx, targetIdx) => {
            const before = new Map(gridCards().map((card) => [card.dataset.playlistKey, card.getBoundingClientRect()]));
            for (const animation of reorderAnimationsRef.current.values()) animation.cancel();
            reorderAnimationsRef.current.clear();

            flushSync(() => {
                setActiveDragIndex(targetIdx);
                setDraftPlaylists((current) => {
                    const next = [...current];
                    const [moved] = next.splice(fromIdx, 1);
                    next.splice(targetIdx, 0, moved);
                    return next;
                });
            });

            for (const card of gridCards()) {
                if (Number(card.dataset.playlistIndex) === targetIdx) continue;
                const previous = before.get(card.dataset.playlistKey);
                if (!previous) continue;
                const current = card.getBoundingClientRect();
                const deltaX = previous.left - current.left;
                const deltaY = previous.top - current.top;
                if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) continue;
                const animation = card.animate([
                    { transform: `translate3d(${deltaX}px, ${deltaY}px, 0)` },
                    { transform: 'translate3d(0, 0, 0)' },
                ], { duration: 210, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
                reorderAnimationsRef.current.set(card.dataset.playlistKey, animation);
                animation.addEventListener('finish', () => {
                    if (reorderAnimationsRef.current.get(card.dataset.playlistKey) === animation) {
                        reorderAnimationsRef.current.delete(card.dataset.playlistKey);
                    }
                }, { once: true });
            }
        };

        const onPointerMove = (moveEvent) => {
            if (moveEvent.pointerId !== pointerId) return;

            // 1. 1:1 跟随鼠标移动（直接通过 transform 控制，免去每次微移产生 React 重新渲染）
            if (floatingElRef.current) {
                const currentLeft = moveEvent.clientX - grabOffsetX;
                const currentTop = moveEvent.clientY - grabOffsetY;
                floatingElRef.current.style.transform = `translate3d(${currentLeft}px, ${currentTop}px, 0) scale(1.04) rotate(1.2deg)`;
            }

            // 2. 拖拽至窗口上下边缘时平滑自动滚屏
            if (moveEvent.clientY < 70) {
                window.scrollBy({ top: -10, behavior: 'auto' });
            } else if (moveEvent.clientY > window.innerHeight - 70) {
                window.scrollBy({ top: 10, behavior: 'auto' });
            }

            // 网格空隙也属于拖动路径：按二维距离选最近的槽位。
            const grid = shelfGridRef.current;
            if (!grid) return;
            const gridRect = grid.getBoundingClientRect();
            if (moveEvent.clientX < gridRect.left - 40 || moveEvent.clientX > gridRect.right + 40 ||
                moveEvent.clientY < gridRect.top - 40 || moveEvent.clientY > gridRect.bottom + 40) return;
            const slots = gridCards().map((card) => ({
                index: Number(card.dataset.playlistIndex),
                left: gridRect.left + card.offsetLeft,
                right: gridRect.left + card.offsetLeft + card.offsetWidth,
                top: gridRect.top + card.offsetTop,
                bottom: gridRect.top + card.offsetTop + card.offsetHeight,
            }));
            const targetIdx = nearestPlaylistSlot(moveEvent.clientX, moveEvent.clientY, slots);
            if (targetIdx < 0 || targetIdx === dragIndexRef.current) return;
            const fromIdx = dragIndexRef.current;
            dragIndexRef.current = targetIdx;
            animateReorder(fromIdx, targetIdx);
            try { navigator.vibrate?.(10); } catch {}
        };

        const cleanupListeners = () => {
            dragCleanupRef.current = null;
            try {
                handleEl.releasePointerCapture?.(pointerId);
            } catch {}
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
            window.removeEventListener('keydown', onKeyDown);
        };

        const cleanupDrag = () => {
            setActiveDragIndex(null);
            dragIndexRef.current = null;
            setFloatingDrag(null);
        };

        const onPointerUp = (upEvent) => {
            if (upEvent.pointerId !== pointerId) return;
            cleanupListeners();
            if (upEvent.type === 'pointercancel') {
                setDraftPlaylists(orderBeforeDrag);
                cleanupDrag();
                return;
            }
            const destination = gridCards().find((card) => Number(card.dataset.playlistIndex) === dragIndexRef.current);
            if (!destination || !floatingElRef.current) {
                cleanupDrag();
                return;
            }
            const targetRect = destination.getBoundingClientRect();
            floatingElRef.current.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)';
            floatingElRef.current.style.transform = `translate3d(${targetRect.left}px, ${targetRect.top}px, 0)`;
            settleTimerRef.current = setTimeout(cleanupDrag, 180);
        };

        const onKeyDown = (keyEvent) => {
            if (keyEvent.key === 'Escape') {
                cleanupListeners();
                setDraftPlaylists(orderBeforeDrag);
                cleanupDrag();
            }
        };

        dragCleanupRef.current?.();
        dragCleanupRef.current = cleanupListeners;
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerUp);
        window.addEventListener('keydown', onKeyDown);
    };

    const handleSaveOrder = async () => {
        const mixedRevision = mixedOrderRevision.current;
        if (mixedRevision !== null) {
            setIsSavingOrder(true);
            try {
                await library.save({ items: draftPlaylists.map(item => item.libraryRef), expectedRevision: mixedRevision }, session);
                setSortMode('custom');
                showToast(t('唱片架调整已保存'));
                handleCancelOrdering();
            } catch (error) {
                if (error?.name === 'AbortError') return;
                if (error?.status === 409) {
                    showToast(t('资料库顺序已在其他位置更新，正在刷新'));
                    await refreshLibrary().catch(() => {});
                    handleCancelOrdering();
                } else showToast(t('操作未完成，请重试。'));
            } finally {
                setIsSavingOrder(false);
            }
            return;
        }
        const orderedIds = draftPlaylists.map((p) => String(p.id));
        const shelf = accountPlaylistsStore.getState().shelf;
        if (!shelf || !Number.isInteger(shelf.revision)) {
            writeLocalShelfOrder(accountId, orderedIds);
            setLocalOrderIds(orderedIds);
            setSortMode('custom');
            showToast(t("歌单排序已保存"));
            setIsOrdering(false);
            return;
        }

        setIsSavingOrder(true);
        try {
            const items = draftPlaylists.map((p) => ({ kind: 'member', id: String(p.id) }));
            await accountPlaylistsStore.getState().updateShelfOrder(items, shelf.revision);
            clearLocalShelfOrder(accountId);
            setLocalOrderIds([]);
            setSortMode('custom');
            showToast(t("歌单排序已保存"));
            setIsOrdering(false);
        } catch (error) {
            if (error?.status === 404) {
                writeLocalShelfOrder(accountId, orderedIds);
                setLocalOrderIds(orderedIds);
                setSortMode('custom');
                showToast(t("歌单排序已保存"));
                setIsOrdering(false);
            } else if (error?.status === 409) {
                clearLocalShelfOrder(accountId);
                setLocalOrderIds([]);
                showToast(t("歌单顺序已在其他位置更新，正在刷新"));
                await accountPlaylistsStore.getState().refreshShelf().catch(() => {});
            } else {
                showToast(error?.message || '保存歌单排序失败');
            }
        } finally {
            setIsSavingOrder(false);
        }
    };

    const handleCreate = async (event) => {
        event?.preventDefault();
        const trimmedName = name.trim();
        const cleanDescription = description.trim();
        if (!trimmedName || Array.from(trimmedName).length > 40) {
            setErrorMsg('歌单名称需为 1 到 40 个字符。');
            return;
        }
        if (Array.from(cleanDescription).length > 300) {
            setErrorMsg('歌单简介不能超过 300 个字符。');
            return;
        }
        const requestInput = JSON.stringify([trimmedName, cleanDescription]);
        if (regularCount >= 50 && createAttemptRef.current?.input !== requestInput) {
            setErrorMsg('已达 50 个歌单上限。');
            return;
        }

        setIsCreating(true);
        setErrorMsg('');
        try {
            if (createAttemptRef.current?.input !== requestInput) {
                createAttemptRef.current = { input: requestInput, key: crypto.randomUUID() };
            }
            const result = await accountPlaylistsStore.getState().createPlaylist({
                name: trimmedName,
                description: cleanDescription,
                idempotencyKey: createAttemptRef.current.key,
            });
            showToast(t("已创建歌单《{p0}》", { p0: (result.playlist?.name || trimmedName) }));
            setIsCreateOpen(false);
        } catch (error) {
            setErrorMsg(error?.code === 'PLAYLIST_LIMIT_REACHED' ? '已达 50 个歌单上限。' : (error?.message || '创建歌单失败'));
        } finally {
            setIsCreating(false);
        }
    };

    const createSkeletonCard = isAuthenticated ? (
        <button
            type="button"
            key="create-playlist-card"
            onClick={() => setIsCreateOpen(true)}
            className="record-card record-card--create group cursor-pointer text-center"
            aria-label={t("新建个人歌单")}
        >
            <div className="record-card__cover mb-3 flex flex-col items-center justify-center border-2 border-dashed border-[var(--line)] rounded-xl aspect-square w-full transition-all duration-200 group-hover:border-[var(--accent)] group-hover:bg-[var(--surface-raised)]">
                <div className="flex items-center justify-center w-11 h-11 rounded-full bg-[var(--surface-raised)] text-[var(--accent-strong)] mb-2 group-hover:scale-110 transition-transform">
                    <Plus size={22} strokeWidth={2.2} />
                </div>
                <span className="text-xs font-semibold text-[var(--ink)]">{t("新建歌单")}</span>
            </div>
            <h4 className="record-card__title truncate text-sm font-semibold text-[var(--ink)] group-hover:text-[var(--accent-strong)]">{t("＋ 新建歌单")}</h4>
        </button>
    ) : null;

    const displayPlaylists = isOrdering ? draftPlaylists : libraryEntries;
    const hasPlaylists = libraryEntries.length > 0;
    const isLoading = !library.data && (accountStatus === 'idle' || accountStatus === 'loading');
    const failed = !library.data && accountStatus === 'error';
    const floatingKind = floatingDrag?.playlist.libraryRef?.kind ?? 'playlist';
    const floatingCopy = floatingDrag && collectionCardCopy(floatingKind, floatingDrag.playlist);
    const gridLayout = albumGridLayout(availableColumns, displayPlaylists.length + (createSkeletonCard ? 1 : 0), Infinity);

    return (
        <div className={`all-playlists-view ${isLeaving ? 'is-leaving' : ''}`}>
            <header className="all-playlists-header mb-6 sm:mb-8">
                {!standalone && (
                    <PageBackButton onClick={onBack} className="mb-4" />
                )}

                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <h2 className="all-playlists-title text-2xl sm:text-3xl font-semibold tracking-tight">{standalone ? t("资料库") : t("全部歌单")}</h2>
                        <p className="all-playlists-meta text-xs sm:text-sm text-[var(--muted)] mt-1">
                            {library.data ? t('共 {p0} 项', { p0: libraryEntries.length }) : hasPlaylists || (!isLoading && !failed)
                                ? t("共 {p0} 个歌单", { p0: combinedPlaylists.length })
                                : isLoading ? t("正在加载歌单…") : t("歌单加载失败，请重试。")}
                        </p>
                    </div>

                    {isAuthenticated && (
                        <div className="flex flex-wrap items-center gap-2.5">
                            {isOrdering ? (
                                <>
                                    <button
                                        type="button"
                                        disabled={isSavingOrder}
                                        onClick={handleCancelOrdering}
                                        className="secondary-button px-3.5 py-1.5 text-xs font-medium rounded-xl cursor-pointer"
                                    >{t("取消")}</button>
                                    <button
                                        type="button"
                                        disabled={isSavingOrder}
                                        onClick={handleSaveOrder}
                                        className="primary-button inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-xl cursor-pointer shadow-sm"
                                    >
                                        {isSavingOrder ? <Loader2 size={13} className="animate-spin" /> : null}
                                        <span>{t("完成保存")}</span>
                                    </button>
                                </>
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => setIsCreateOpen(true)}
                                        className="primary-button inline-flex items-center gap-1.5 min-h-9 px-3.5 py-1.5 text-xs font-semibold rounded-xl cursor-pointer"
                                    >
                                        <Plus size={14} strokeWidth={2.3} aria-hidden="true" />
                                        <span>{t("新建歌单")}</span>
                                    </button>
                                    {hasPlaylists && (
                                        <label className="inline-flex items-center">
                                            <span className="sr-only">{t("排序方式")}</span>
                                            <select
                                                value={sortMode}
                                                onChange={(e) => setSortMode(e.target.value)}
                                                aria-label={t("排序方式")}
                                                className="library-sort-select"
                                            >
                                                {LIBRARY_SORT_OPTIONS.map((opt) => (
                                                    <option key={opt.key} value={opt.key}>{t(opt.label)}</option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                    <button
                                        type="button"
                                        onClick={handleStartOrdering}
                                        disabled={(standalone ? !library.data : accountStatus !== 'ready') || !hasPlaylists}
                                        className="text-button text-button--accent inline-flex items-center gap-1.5 min-h-9 px-3.5 py-1.5 text-xs font-medium rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] hover:bg-[var(--surface)] cursor-pointer transition-all shadow-2xs"
                                        aria-label={t(standalone ? '调整资料库顺序' : '调整歌单展示顺序')}
                                    >
                                        <ArrowUpDown size={14} aria-hidden="true" />
                                        <span>{t("排序编辑")}</span>
                                    </button>
                                </>
                            )}
                        </div>
                    )}
                </div>
            </header>

            <section ref={contentRef} className="all-playlists-content" aria-label={t(standalone ? '资料库' : '全量歌单列表')} aria-busy={isLoading}>
                {standalone && library.status === 'error' && <div className="app-inline-notice" role="alert">
                    <span>{t('资料库暂时无法加载。')}</span>
                    <button type="button" className="app-section-link" onClick={() => void refreshLibrary().catch(() => {})}>{t('重试')}</button>
                </div>}
                {failed && (
                    <div className="app-inline-notice" role="alert">
                        <span>{t("个人歌单暂时不可用。")}{accountError?.status > 0 ? ` (HTTP ${accountError.status})` : ''}</span>
                        <button type="button" className="app-section-link" onClick={onRetryAccount}>{t("重试")}</button>
                    </div>
                )}
                {isLoading && hasPlaylists && <p role="status" className="text-sm text-[var(--muted)] mb-4">{t("正在加载歌单…")}</p>}
                {isLoading && !hasPlaylists && <CatalogSkeleton type="albums" overview={false} />}
                {(hasPlaylists || (!isLoading && !failed)) && (
                <PlaylistShelfGrid
                    className="record-shelf--bounded"
                    style={{ gridTemplateColumns: `repeat(${gridLayout.columns}, minmax(0, 1fr))`, maxWidth: gridLayout.maxWidth + 4 }}
                    playlists={displayPlaylists}
                    songsMap={songsMap}
                    loadState={loadState}
                    onOpen={isOrdering ? undefined : (item, event) => item.libraryRef && item.libraryRef.kind !== 'playlist'
                        ? onOpenPinned?.(item) : onOpen?.(item, event)}
                    onPrefetch={isOrdering || !onPrefetch ? undefined : item => {
                        if (!item.libraryRef || item.libraryRef.kind === 'playlist') onPrefetch(item);
                    }}
                    appendChild={createSkeletonCard}
                    isOrdering={isOrdering}
                    activeDragIndex={activeDragIndex}
                    onPointerDownHandle={handlePointerDownHandle}
                    onMoveBy={handleMoveBy}
                    gridRef={shelfGridRef}
                />
                )}
            </section>

            {isCreateOpen && typeof document !== 'undefined' && createPortal(
                <div
                    ref={createModalRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="create-playlist-title"
                    className="fixed inset-0 z-[150] flex items-center justify-center p-4"
                    style={{ paddingLeft: 'var(--app-sidebar-width, 0px)' }}
                >
                    <div
                        className="fixed inset-0 bg-black/45 backdrop-blur-sm transition-opacity"
                        onClick={() => !isCreating && setIsCreateOpen(false)}
                    />
                    <div className="playlist-modal-dialog relative z-10 animate-[fade-in_0.2s_ease-out]">
                        <div className="flex items-center justify-between mb-4">
                            <h3 id="create-playlist-title" className="text-lg font-semibold text-[var(--ink)]">{t("新建个人歌单")}</h3>
                            <button
                                type="button"
                                disabled={isCreating}
                                onClick={() => setIsCreateOpen(false)}
                                className="text-[var(--muted)] hover:text-[var(--ink)] p-1 rounded-md cursor-pointer"
                                aria-label={t("关闭对话框")}
                            >
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleCreate} className="space-y-4">
                            <div>
                                <label htmlFor="create-playlist-name" className="block text-xs font-medium text-[var(--muted)] mb-1">{t("歌单名称")}{' '}<span className="text-red-500" aria-hidden="true">*</span></label>
                                <input
                                    id="create-playlist-name"
                                    ref={nameInputRef}
                                    type="text"
                                    required
                                    aria-invalid={errorMsg === '歌单名称需为 1 到 40 个字符。' || undefined}
                                    aria-describedby={errorMsg ? 'create-playlist-error' : undefined}
                                    value={name}
                                    maxLength={40}
                                    onChange={(e) => setName(e.target.value)}
                                    placeholder={t("输入歌单名称 (1~40字)")}
                                    className="playlist-modal-input"
                                />
                            </div>
                            <div>
                                <label htmlFor="create-playlist-description" className="block text-xs font-medium text-[var(--muted)] mb-1">{t("歌单简介")}</label>
                                <textarea
                                    id="create-playlist-description"
                                    aria-invalid={errorMsg === '歌单简介不能超过 300 个字符。' || undefined}
                                    aria-describedby={errorMsg ? 'create-playlist-error' : undefined}
                                    value={description}
                                    maxLength={300}
                                    rows={3}
                                    onChange={(e) => setDescription(e.target.value)}
                                    placeholder={t("输入歌单简介 (选填，最多300字)")}
                                    className="playlist-modal-input resize-none"
                                />
                            </div>
                            {errorMsg && <p id="create-playlist-error" role="alert" className="text-xs text-red-500">{t(errorMsg)}</p>}
                            <div className="flex items-center justify-end gap-3 pt-2">
                                <button
                                    type="button"
                                    disabled={isCreating}
                                    onClick={() => setIsCreateOpen(false)}
                                    className="secondary-button px-4 py-2 text-sm font-medium rounded-xl cursor-pointer"
                                >{t("取消")}</button>
                                <button
                                    type="submit"
                                    disabled={isCreating}
                                    className="primary-button inline-flex items-center gap-1.5 px-5 py-2 text-sm font-semibold rounded-xl cursor-pointer"
                                >
                                    {isCreating ? <Loader2 size={16} className="animate-spin" /> : null}
                                    <span>{t("创建歌单")}</span>
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}

            {floatingDrag && typeof document !== 'undefined' && createPortal(
                <div
                    ref={floatingElRef}
                    className="fixed pointer-events-none z-[9999] select-none will-change-transform"
                    style={{
                        top: 0,
                        left: 0,
                        width: `${floatingDrag.width}px`,
                        height: `${floatingDrag.height}px`,
                        transform: `translate3d(${floatingDrag.initialX}px, ${floatingDrag.initialY}px, 0) scale(1.04) rotate(1.2deg)`,
                        transformOrigin: `${floatingDrag.grabOffsetX}px ${floatingDrag.grabOffsetY}px`,
                    }}
                >
                    <div className="record-card collection-card record-card--editable record-card--floating h-full w-full flex flex-col justify-between">
                        <div className="flex items-center justify-between p-1 mb-2 rounded-lg bg-[var(--surface-raised)] border border-[var(--accent)] text-[var(--accent-strong)] text-xs font-medium shadow-xs">
                            <div className="flex-1 flex items-center justify-center gap-1.5 py-1">
                                <GripVertical size={14} className="shrink-0 text-[var(--accent)]" />
                                <span className="text-[11px] font-semibold">{t("拖拽调整中")}</span>
                            </div>
                        </div>
                        <div className="record-card__cover mb-3 overflow-hidden rounded-xl flex-1 pointer-events-none">
                            <CollectionCardCover kind={floatingKind} item={floatingDrag.playlist} songsMap={songsMap} />
                        </div>
                        <h3 className="record-card__title truncate text-sm font-semibold">
                            {floatingCopy.title}
                        </h3>
                        <p className="record-card__meta mt-1 truncate text-xs text-[var(--muted)]">
                            {floatingCopy.meta}
                        </p>
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
}
