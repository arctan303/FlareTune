import React from 'react';
import { LYRIC_TRANSLATION_TARGETS } from '../../../shared/lyricSources.js';
import { translationTargetLabel } from '../../../shared/extensions/web/lyrics-workbench/shared/translation-languages.js';
import { t, useLocale } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';
import { SettingsButton } from './SettingsControls.jsx';

const path = 'admin/lyrics/settings';

export default function LyricTranslationLanguageSettings({ session, policyResource = null }) {
  const locale = useLocale();
  const accountId = session.user.accountId;
  const title = t('歌词译文语言');
  const hasSharedPolicy = Boolean(policyResource);
  const load = React.useCallback(signal => (
    hasSharedPolicy ? null : instanceRequest(path, { expectedAccountId: accountId, signal })
  ), [accountId, hasSharedPolicy]);
  const ownResource = useSettingsResource(load);
  const { data, setData, loading, error: loadError, refresh } = policyResource || ownResource;
  const [draft, setDraft] = React.useState({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const reload = () => refresh().catch(() => {});
  const close = () => { setDraft({}); setError(''); };
  const supportsScript = data && Object.hasOwn(data.value, 'chineseScript');
  const changed = data && Object.keys(draft).some(key => draft[key] !== data.value[key]);
  const change = key => event => {
    const value = event.target.value;
    setError('');
    setDraft(current => {
      const next = { ...current, [key]: value };
      if (value === data.value[key]) delete next[key];
      return next;
    });
  };

  async function save(event) {
    event.preventDefault();
    if (!changed || pending.current || loading) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await instanceRequest(path, {
        method: 'PUT', csrfToken: session.csrfToken, expectedAccountId: accountId,
        body: { value: { ...data.value, ...draft }, expectedRevision: data.revision },
      });
      setData(updated);
      if (draft.chineseScript && updated.value.chineseScript !== draft.chineseScript) {
        setError('简繁转换未保存，请检查服务端版本。');
        return;
      }
      close();
    } catch (failure) {
      setError(failure.status === 409 ? '配置已更新，请刷新后确认再保存。' : '设置未保存，请刷新后重试。');
      if (failure.status === 409) await reload();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (loading && !data) return <SettingsSkeleton cards={1} rows={1} />;
  return <section>
    <form onSubmit={save}>
      <div className="settings-row">
        <h2 className="settings-row__label">{title}</h2>
        {data && <SelectControl aria-label={title} value={draft.targetLanguage ?? data.value.targetLanguage} disabled={busy || loading}
          onChange={change('targetLanguage')}>
          {LYRIC_TRANSLATION_TARGETS.map(language => <option key={language} value={language}>
            {translationTargetLabel(language, locale)}
          </option>)}
        </SelectControl>}
      </div>
      {data && <div className="settings-row border-t border-[var(--line)]">
        <h2 className="settings-row__label">{t('中文简繁转换')}</h2>
        {supportsScript ? <SelectControl aria-label={t('中文简繁转换')} disabled={busy || loading}
          value={draft.chineseScript ?? data.value.chineseScript} onChange={change('chineseScript')}>
          <option value="original">{t('保持原文')}</option>
          <option value="simplified">{t('统一简体')}</option>
          <option value="traditional">{t('统一繁体')}</option>
        </SelectControl> : <span className="text-sm text-[var(--muted)]">{t('需更新服务端')}</span>}
      </div>}
      {changed && <div className="flex justify-end gap-2 pb-3">
        <SettingsButton variant="quiet" disabled={busy} onClick={close}>{t('取消')}</SettingsButton>
        <SettingsButton type="submit" variant="primary" disabled={busy || loading}>{t('保存')}</SettingsButton>
      </div>}
      {error && <p role="alert" className="pb-3 text-sm text-[var(--danger)]">{t(error)}</p>}
    </form>
    {loadError && <div role="alert" className="flex items-center gap-3 text-sm">
      <p>{t('操作未完成，请重试。')}</p>
      <SettingsButton disabled={loading} onClick={() => { void reload(); }}>{t('重试')}</SettingsButton>
    </div>}
  </section>;
}
