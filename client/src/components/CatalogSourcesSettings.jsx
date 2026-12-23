import React from 'react';
import { ChevronRight, Settings2, Upload } from 'lucide-react';
import { t, useLocale } from '../i18n/index.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { instanceRequest } from '../instance/api.js';
import { sourceLabel } from '../utils/catalogIdentity.js';
import CatalogManagement from './CatalogManagement.jsx';
import ExtensionSettings from './ExtensionSettings.jsx';
import KugouExtensionSettings from './KugouExtensionSettings.jsx';
import SettingsSection from './SettingsSection.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';

export const SOURCE_SETTINGS_COMPONENTS = Object.freeze({
  youtube: ExtensionSettings,
  kugou: KugouExtensionSettings,
});

/**
 * 设置页内的「曲库来源配置」卡片组（仅保留低频音源启停与配置，不再混排曲库内容列表）
 */
export function CatalogSourcesConfig({ session, onOpenCatalog = null, sourceSettingsComponents = SOURCE_SETTINGS_COMPONENTS }) {
  useLocale();
  const accountId = session.user.accountId;
  const load = React.useCallback(signal => instanceRequest('admin/extensions', { signal, expectedAccountId: accountId }), [accountId]);
  const { data, error, loading, refresh } = useSettingsResource(load);
  const denied = error?.status === 401 || error?.status === 403 || error?.code === 'ACCOUNT_MISMATCH';
  const sources = denied ? [] : (data?.extensions || []).filter(row => row.kind === 'source');

  return (
    <>
      {error && <div role="alert" className="app-inline-notice m-4">
        <span>{t('无法读取曲库源。')}</span>
        <SettingsButton disabled={loading} onClick={() => void refresh().catch(() => {})}>{t('重试')}</SettingsButton>
      </div>}
      {loading && !data && <div className="p-4"><SettingsSkeleton cards={1} rows={2} /></div>}
      {!loading && !error && !sources.length && <p role="status" className="p-4 text-sm text-[var(--muted)]">{t('暂无曲库源')}</p>}
      {sources.map(item => {
        const SettingsComponent = Object.hasOwn(sourceSettingsComponents, item.id)
          ? sourceSettingsComponents[item.id]
          : null;
        if (SettingsComponent) return <SettingsComponent key={item.id} session={session} source={item} />;
        const title = item.id === 'local' ? t('本地曲库（R2）') : (item.displayName || sourceLabel(item.id));
        const status = !item.enabled ? t('已停用') : item.status === 'ready' ? t('已启用') : t('来源暂不可用');
        return (
          <SettingsSection
            key={item.id}
            title={title}
            meta={status}
            action={onOpenCatalog ? (
              <SettingsButton variant="icon" onClick={onOpenCatalog} title={t('曲库管理')} aria-label={t('曲库管理')}>
                <ChevronRight size={17} aria-hidden="true" />
              </SettingsButton>
            ) : null}
          />
        );
      })}
    </>
  );
}

/**
 * 独立于设置之外的「曲库管理」全宽工作台页面（管理员可见）
 */
export default function CatalogSourcesSettings({ session, onUpload, onOpenConfig = null }) {
  useLocale();
  const accountId = session.user.accountId;
  const [source, setSource] = React.useState('all');
  const load = React.useCallback(signal => instanceRequest('admin/extensions', { signal, expectedAccountId: accountId }), [accountId]);
  const { data, error, loading, refresh } = useSettingsResource(load);
  const denied = error?.status === 401 || error?.status === 403 || error?.code === 'ACCOUNT_MISMATCH';
  const sources = denied ? [] : (data?.extensions || []).filter(row => row.kind === 'source');
  const selected = sources.some(item => item.id === source) ? source : 'all';

  return (
    <div className="min-w-0 space-y-5 animate-[fade-in_0.2s_ease-out]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-4">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)] sm:text-3xl">{t('曲库管理')}</h1>
        {sources.length > 0 && <SettingsActions className="ml-auto max-w-full">
          {onOpenConfig && (
            <SettingsButton onClick={onOpenConfig}>
              <Settings2 size={15} aria-hidden="true" />{t('来源配置')}
            </SettingsButton>
          )}
          {(selected === 'all' || selected === 'local') && sources.some(item => item.id === 'local') &&
            <SettingsButton variant="primary" onClick={onUpload} readOnlyAction>
              <Upload size={15} aria-hidden="true" />{t('上传歌曲')}
            </SettingsButton>}
        </SettingsActions>}
      </header>
      {error && <div role="alert" className="app-inline-notice">
        <span>{t('无法读取曲库源。')}</span>
        <SettingsButton disabled={loading} onClick={() => void refresh().catch(() => {})}>{t('重试')}</SettingsButton>
      </div>}
      {loading && !data && <SettingsSkeleton cards={1} rows={5} />}
      {!loading && !error && !sources.length && <p role="status">{t('暂无曲库源')}</p>}
      {sources.length > 0 && <>
        <div className="flex flex-wrap gap-x-5 border-b border-[var(--line)]" role="group" aria-label={t('曲库源')}>
          {['all', ...sources.map(item => item.id)].map(id =>
            <button key={id} type="button" aria-pressed={selected === id} onClick={() => setSource(id)}
              className={'-mb-px max-w-full break-words border-b-2 py-3 text-sm font-semibold transition-colors ' +
                (selected === id ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-transparent text-[var(--muted)] hover:text-[var(--ink)]')}>
              {id === 'all' ? t('全部') : id === 'local' ? t('本地') : (sources.find(item => item.id === id)?.displayName || sourceLabel(id))}
            </button>)}
        </div>
        <CatalogManagement source={selected} />
      </>}
    </div>
  );
}
