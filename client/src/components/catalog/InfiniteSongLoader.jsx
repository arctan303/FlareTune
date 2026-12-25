import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { t } from '../../i18n/index.js';

function findScrollRoot(node) {
  if (typeof window === 'undefined' || !window.getComputedStyle) return null;
  let el = node?.parentElement || null;
  while (el && el !== document.body && el !== document.documentElement) {
    const overflowY = window.getComputedStyle(el).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * 歌曲完整列表统一的无感加载尾部。
 * - onLoadMore 约定返回 Promise<boolean>：true 追加成功，false 本次加载失败，undefined 表示被跳过/取消。
 * - 同步 ref 锁防同一帧并发；失败即停自动触发，底部原位给重试入口。
 * - 自动识别内层滚动容器（如 .collection-scroll / .detail-split-layout__main）作为 root。
 * - 测试/无 IntersectionObserver 环境自动降级为显式「加载更多」按钮。
 */
export default function InfiniteSongLoader({
  enabled = true,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  resetKey = '',
  rootMargin = '0px 0px 720px 0px',
}) {
  const sentinelRef = useRef(null);
  const busyRef = useRef(false);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [resetKey, enabled]);

  const run = useCallback(async (force = false) => {
    if (busyRef.current) return undefined;
    if (!enabled || !hasMore) return false;
    if (failed && !force) return undefined;
    busyRef.current = true;
    setBusy(true);
    let ok = true;
    try {
      ok = await onLoadMoreRef.current?.();
    } catch {
      ok = false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
    if (ok === false) setFailed(true);
    else if (ok === true) setFailed(false);
    return ok;
  }, [enabled, hasMore, failed]);

  const observerSupported = typeof IntersectionObserver !== 'undefined';
  const isLoading = busy || loadingMore;

  useEffect(() => {
    if (!observerSupported || !enabled || !hasMore || failed || isLoading) return undefined;
    const node = sentinelRef.current;
    if (!node) return undefined;
    const root = findScrollRoot(node);
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting)) void run();
    }, { root, rootMargin, threshold: 0 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [observerSupported, enabled, hasMore, failed, isLoading, run, rootMargin]);

  if (!enabled) return null;
  return (
    <div
      ref={sentinelRef}
      className="infinite-song-footer"
      data-state={isLoading ? 'loading' : failed ? 'error' : hasMore ? 'idle' : 'end'}
    >
      {isLoading ? (
        <span className="infinite-song-footer__status" role="status" aria-label={t('正在加载…')}>
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          <span>{t('加载中…')}</span>
        </span>
      ) : failed ? (
        <button type="button" className="infinite-song-footer__retry" onClick={() => run(true)}>
          {t('加载更多失败，请稍后重试')} · {t('重试')}
        </button>
      ) : hasMore ? (
        observerSupported ? (
          <span className="sr-only">{t('正在加载…')}</span>
        ) : (
          <button
            type="button"
            className="secondary-button px-4 py-2"
            disabled={isLoading}
            onClick={() => run(true)}
          >
            {t('加载更多')}
          </button>
        )
      ) : null}
    </div>
  );
}
