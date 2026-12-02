import React from 'react';
import { LYRIC_TRANSLATION_TARGETS } from '../../../shared/lyricSources.js';
import { translationTargetLabel } from '../../../shared/extensions/web/lyrics-workbench/shared/translation-languages.js';
import { t, useLocale } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import SettingsSection from './SettingsSection.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';
import { SettingsActions, SettingsButton } from './SettingsControls.jsx';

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
  const [draft, setDraft] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const reload = () => refresh().catch(() => {});
  const close = () => { setDraft(null); setError(''); };

  async function save(event) {
    event.preventDefault();
    if (!draft || pending.current || loading || !data || draft === data.value.targetLanguage) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const updated = await instanceRequest(path, {
        method: 'PUT', csrfToken: session.csrfToken, expectedAccountId: accountId,
        body: { value: { ...data.value, targetLanguage: draft }, expectedRevision: data.revision },
      });
      setData(updated);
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
  return <SettingsSection title={title} meta={data && translationTargetLabel(data.value.targetLanguage, locale)}
    action={data && <SettingsButton disabled={loading} onClick={() => setDraft(data.value.targetLanguage)}>{t('配置')}</SettingsButton>}>
    {loadError && <div role="alert" className="flex items-center gap-3 text-sm">
      <p>{t('操作未完成，请重试。')}</p>
      <SettingsButton disabled={loading} onClick={() => { void reload(); }}>{t('重试')}</SettingsButton>
    </div>}
    {draft && <SettingsEditDialog title={title} busy={busy} onClose={close} message={error} messageTone="error">
      <form className="space-y-4" onSubmit={save}>
        <SelectControl className="settings-field w-full" aria-label={title} value={draft} disabled={busy}
          onChange={event => setDraft(event.target.value)}>
          {LYRIC_TRANSLATION_TARGETS.map(language => <option key={language} value={language}>
            {translationTargetLabel(language, locale)}
          </option>)}
        </SelectControl>
        <SettingsActions>
          <SettingsButton closeDialog disabled={busy}>{t('取消')}</SettingsButton>
          <SettingsButton type="submit" variant="primary" disabled={busy || loading || draft === data.value.targetLanguage}>
            {t('保存')}
          </SettingsButton>
        </SettingsActions>
      </form>
    </SettingsEditDialog>}
  </SettingsSection>;
}
