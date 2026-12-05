import React from 'react';
import { LYRIC_TRANSLATION_TARGETS, MAX_LYRIC_SOURCES } from '../../../shared/lyricSources.js';
import { translationTargetLabel } from '../../../shared/extensions/web/lyrics-workbench/shared/translation-languages.js';
import { formatNumber, t, useLocale } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import { usePlayerStore } from '../store/usePlayerStore.js';
import SettingsSection from './SettingsSection.jsx';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import { SettingsInput, SettingsTextarea } from './SettingsReadOnly.jsx';

const policyPath = 'admin/lyrics/settings';
const sourcePath = 'admin/lyrics/sources';
const conflictMessage = '配置已更新，请刷新后确认再保存。';
const thinkingHelpId = 'lyrics-ai-thinking-help';
const probeFormats = { word: '逐字', line: '逐行', none: '纯文本' };
const probeStages = { search: '搜索', download: '下载', parse: '解析' };
const probeErrors = {
  timeout: '请求超时，请稍后重试。',
  network: '无法连接歌词接口，请检查地址或稍后重试。',
  rate_limited: '歌词接口请求过于频繁，请稍后重试。',
  invalid: '接口返回内容不符合歌词协议。',
  unavailable: '候选没有可用歌词，请换一首歌测试。',
  aborted: '测试已中断，请重试。',
};

function songForProbe(song) {
  const { title, artist, duration } = song ?? {};
  return { title: title ?? '', artist: artist ?? '',
    ...(Number.isFinite(duration) && duration > 0 && duration <= 86_400 && { duration }) };
}

function LoadError({ retry }) {
  return <div role="alert" className="flex items-center gap-3 text-sm">
    <p>{t('操作未完成，请重试。')}</p><SettingsButton onClick={retry}>{t('重试')}</SettingsButton>
  </div>;
}

export default function LyricWorkbenchSettings({ session, policyResource = null }) {
  const accountId = session.user.accountId;
  const options = { expectedAccountId: accountId, csrfToken: session.csrfToken };
  const hasSharedPolicy = Boolean(policyResource);
  const load = React.useCallback(signal => (
    hasSharedPolicy ? null : instanceRequest(policyPath, { expectedAccountId: accountId, signal })
  ), [accountId, hasSharedPolicy]);
  const loadPlans = React.useCallback(async signal => {
    const { plans } = await instanceRequest('admin/ai/plans', { expectedAccountId: accountId, signal });
    return plans.filter(plan => plan.model);
  }, [accountId]);
  const ownResource = useSettingsResource(load);
  const { data, setData, loading, error: loadError, refresh } = policyResource || ownResource;
  const { data: plans, error: plansError, loading: plansLoading, refresh: refreshPlans } = useSettingsResource(loadPlans);
  const [editor, setEditor] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const reload = () => refresh().catch(() => {});
  const close = () => { setError(''); setEditor(null); };
  const selection = value => value.aiProfileId === undefined
    ? plans?.find(plan => plan.isDefault)?.id ?? '' : value.aiProfileId ?? '';
  const selected = data && plans?.find(plan => plan.id === selection(data.value));
  const editorPlan = editor && plans?.find(plan => plan.id === selection(editor.value));

  async function save(event) {
    event.preventDefault();
    if (!data || !editor || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const policy = await instanceRequest(policyPath, { ...options, method: 'PUT',
        body: { value: editor.value, expectedRevision: editor.revision } });
      setData(policy);
      close();
    } catch (failure) {
      setError(failure.status === 409 ? conflictMessage : '设置未保存，请刷新后重试。');
      if (failure.status === 409) await reload();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const change = patch => setEditor(current => ({ ...current, value: { ...current.value, ...patch } }));

  return <>
    <SettingsSection title={t('歌词处理')} action={data && <SettingsButton onClick={() => {
      setError(''); setEditor({ value: { ...data.value }, revision: data.revision });
    }}>{t('配置')}</SettingsButton>}>
      {!data && loading && <SettingsSkeleton compact rows={1} />}
      {loadError && <LoadError retry={reload} />}
      {data && <dl className={selected?.kind === 'deepseek' ? 'grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4' : 'grid gap-3 text-sm sm:grid-cols-3'}>
        <div><dt className="text-[var(--muted)]">{t('联网获取歌词')}</dt><dd>{t(data.value.onlineEnabled ? '已启用' : '已停用')}</dd></div>
        <div><dt className="text-[var(--muted)]">{t('启用歌词 AI')}</dt><dd>{t(data.value.completionEnabled ? '已启用' : '已停用')}</dd></div>
        {selected?.kind === 'deepseek' && <div><dt className="text-[var(--muted)]">{t('思考模式')}</dt><dd>{t(data.value.thinkingEnabled ? '已启用' : '已停用')}</dd></div>}
        <div className="min-w-0 break-words"><dt className="text-[var(--muted)]">{t('AI 模型方案')}</dt>
          <dd>{selected?.name || t(plans ? '未设置' : plansLoading ? '正在加载…' : '暂时无法验证')}</dd></div>
      </dl>}
      {data && editor && <SettingsEditDialog title={t('歌词处理')} size="medium" busy={busy} onClose={close} message={error}>
        <form className="space-y-4" onSubmit={save}>
          <div className="settings-form-group">
            <SettingsToggle label={t('联网获取歌词')} checked={editor.value.onlineEnabled} disabled={busy}
              onChange={event => change({ onlineEnabled: event.target.checked })} />
            <SettingsToggle label={t('启用歌词 AI')} checked={editor.value.completionEnabled} disabled={busy}
              onChange={event => change({ completionEnabled: event.target.checked })} />
          </div>
          <div>
            <span className="settings-field-label">{t('AI 模型方案')}</span>
            {plans && <SelectControl className="settings-field" aria-label={t('AI 模型方案')} value={selection(editor.value)} disabled={busy}
              onChange={event => change({ aiProfileId: event.target.value || null })}>
              <option value="">{t('未设置')}</option>
              {plans.map(plan => <option key={plan.id} value={plan.id}
                disabled={(!plan.enabled || !plan.hasKey) && plan.id !== selection(editor.value)}>
                {plan.name + ' · ' + plan.model + (!plan.enabled || !plan.hasKey ? ' · ' + t('来源暂不可用') : '')}
              </option>)}
            </SelectControl>}
            {!plans && plansLoading && <p role="status" className="text-sm text-[var(--muted)]">{t('正在加载…')}</p>}
            {plansError && <LoadError retry={() => void refreshPlans().catch(() => {})} />}
          </div>
          {editorPlan?.kind === 'deepseek' && <div className="settings-form-group">
            <SettingsToggle label={t('思考模式')} checked={editor.value.thinkingEnabled ?? false} disabled={busy}
              description={<span id={thinkingHelpId}>{t('开启后可能改善歌词翻译效果，但会增加补译耗时。')}</span>}
              aria-describedby={thinkingHelpId} onChange={event => change({ thinkingEnabled: event.target.checked })} />
          </div>}
          <SettingsActions className="settings-actions--footer">
            <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
            <SettingsButton type="submit" variant="primary" disabled={busy}>{t(busy ? '正在保存…' : '保存')}</SettingsButton>
          </SettingsActions>
        </form>
      </SettingsEditDialog>}
    </SettingsSection>
    <LyricSourcesSettings options={options} onlineEnabled={data?.value.onlineEnabled === true} />
  </>;
}

function LyricSourcesSettings({ options, onlineEnabled }) {
  const accountId = options.expectedAccountId;
  const load = React.useCallback(signal => instanceRequest(sourcePath, { expectedAccountId: accountId, signal }).then(result => result.setting), [accountId]);
  const { data, setData, loading, error: loadError, refresh } = useSettingsResource(load);
  const [editor, setEditor] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const reload = () => refresh().catch(() => {});
  const sources = data?.value.sources || [];
  const locked = busy || testing;
  const atLimit = sources.length >= MAX_LYRIC_SOURCES;
  const open = record => {
    setError('');
    const draft = record ? { ...record } : {
      id: 'lyric_' + crypto.randomUUID().replaceAll('-', ''), name: '', note: '', protocol: 'auto',
      enabled: true, searchUrl: '', downloadUrl: '', translationLanguage: 'zh',
    };
    setEditor({ record, draft, revision: data.revision, confirmDelete: false });
  };
  const close = () => { setError(''); setEditor(null); };
  const edit = (field, value) => setEditor(current => ({ ...current, draft: { ...current.draft, [field]: value } }));

  async function save(removal) {
    if (!data || !editor || locked || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const { record, draft, revision } = editor;
    const next = removal ? sources.filter(item => item.id !== record.id)
      : record ? sources.map(item => item.id === record.id ? draft : item) : [...sources, draft];
    try {
      const result = await instanceRequest(sourcePath, { ...options, method: 'PUT',
        body: { value: { ...data.value, sources: next }, expectedRevision: revision } });
      setData(result.setting);
      close();
    } catch (failure) {
      setError(failure.status === 409 ? conflictMessage : failure.status === 400
        ? '请检查搜索和下载接口地址。' : '设置未保存，请刷新后重试。');
      if (failure.status === 409) await reload();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    <SettingsSection title={t('歌词源')} action={data &&
      <SettingsButton disabled={atLimit} onClick={() => open(null)}>{t('添加源')}</SettingsButton>}>
      {!data && loading && <SettingsSkeleton compact rows={1} />}
      {loadError && <LoadError retry={reload} />}
      {data && <>
        <ul className="divide-y divide-[var(--line)]">
          <li className="flex items-center justify-between gap-3 py-3"><span>LRCLIB</span>
            <span className="text-xs text-[var(--muted)]">{t('内置')}</span></li>
          {sources.map(source => <li key={source.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0 break-words">
              <p>{source.name}</p><p className="text-xs text-[var(--muted)]">{[t(source.enabled ? '已启用' : '已停用'), source.note].filter(Boolean).join(' · ')}</p>
            </div>
            <SettingsButton aria-label={t('配置') + ' · ' + source.name} onClick={() => open(source)}>{t('配置')}</SettingsButton>
          </li>)}
        </ul>
        {atLimit && <p className="text-xs text-[var(--muted)]">{t('最多添加 {count} 个歌词源。', { count: MAX_LYRIC_SOURCES })}</p>}
      </>}
    </SettingsSection>
    {data && editor && <SettingsEditDialog title={t(editor.record ? '配置歌词源' : '添加源')} size={editor.confirmDelete ? 'small' : 'medium'} busy={locked} onClose={close} message={error}>
      {editor.confirmDelete ? <div>
        <p className="text-sm leading-relaxed text-[var(--muted)]">{t('移除“{p0}”歌词源？已保存的歌词不会删除。', { p0: editor.draft.name })}</p>
        <SettingsActions className="settings-actions--footer">
          <SettingsButton variant="quiet" disabled={locked} onClick={() => setEditor(current => ({ ...current, confirmDelete: false }))}>{t('取消')}</SettingsButton>
          <SettingsButton variant="danger" disabled={locked} onClick={() => void save(true)}>{t('删除')}</SettingsButton>
        </SettingsActions>
      </div> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(false); }}>
        <SourceFields draft={editor.draft} edit={edit} locked={locked} />
        <SourceProbe draft={editor.draft} options={options} disabled={busy || !onlineEnabled} setParentBusy={setTesting} />
        <SettingsActions className="settings-actions--footer">
          {editor.record && <SettingsButton className="settings-actions__start" variant="danger" disabled={locked}
            onClick={() => { setError(''); setEditor(current => ({ ...current, confirmDelete: true })); }}>{t('删除')}</SettingsButton>}
          <SettingsButton closeDialog variant="quiet" disabled={locked}>{t('取消')}</SettingsButton>
          <SettingsButton type="submit" variant="primary" disabled={locked}>{t(busy ? '正在保存…' : '保存')}</SettingsButton>
        </SettingsActions>
      </form>}
    </SettingsEditDialog>}
  </>;
}

function SourceFields({ draft, edit, locked }) {
  const locale = useLocale();
  return <>
    <div className="settings-form-grid">
      <label className="block min-w-0"><span className="settings-field-label">{t('名称')}</span>
        <SettingsInput className="settings-field" required maxLength={80} disabled={locked} value={draft.name}
          onChange={event => edit('name', event.target.value)} /></label>
      <div className="min-w-0"><span className="settings-field-label">{t('来源译文语言')}</span>
        <SelectControl className="settings-field" aria-label={t('来源译文语言')} disabled={locked} value={draft.translationLanguage}
          onChange={event => edit('translationLanguage', event.target.value)}>
          {LYRIC_TRANSLATION_TARGETS.map(code => <option key={code} value={code}>{translationTargetLabel(code, locale)}</option>)}
        </SelectControl>
      </div>
    </div>
    {Object.entries({ searchUrl: '搜索接口地址', downloadUrl: '下载接口地址' }).map(([field, label]) =>
      <label key={field} className="block"><span className="settings-field-label">{t(label)}</span>
        <SettingsInput className="settings-field" type="url" required={draft.enabled} maxLength={2048} disabled={locked}
          value={draft[field]} onChange={event => edit(field, event.target.value)} /></label>)}
    <label className="block"><span className="settings-field-label">{t('备注')}</span>
      <SettingsTextarea className="settings-field" rows={2} maxLength={500} disabled={locked} value={draft.note}
        onChange={event => edit('note', event.target.value)} /></label>
    <div className="settings-form-group">
      <SettingsToggle label={t('启用歌词源')} checked={draft.enabled} disabled={locked}
        onChange={event => edit('enabled', event.target.checked)} />
    </div>
  </>;
}

export function SourceProbe({ draft, options, disabled, setParentBusy }) {
  const currentSong = usePlayerStore(state => state.currentSong);
  const [song, setSong] = React.useState(() => songForProbe(currentSong));
  const [result, setResult] = React.useState(null);
  const [testing, setTesting] = React.useState(false);
  const request = React.useRef(null);
  React.useEffect(() => () => request.current?.abort(), []);
  React.useEffect(() => { setResult(null); },
    [draft.protocol, draft.searchUrl, draft.downloadUrl, draft.translationLanguage, song.title, song.artist, song.duration]);
  const canTest = !disabled && draft.searchUrl.trim() && draft.downloadUrl.trim() && song.title.trim() && song.artist.trim();
  async function run() {
    if (request.current || !canTest) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(16_000)]);
    request.current = controller;
    setTesting(true);
    setParentBusy(true);
    setResult(null);
    const { protocol, searchUrl, downloadUrl, translationLanguage } = draft;
    try {
      const tested = await instanceRequest(sourcePath + '/test', { ...options, method: 'POST', signal,
        body: { source: { protocol, searchUrl: searchUrl.trim(), downloadUrl: downloadUrl.trim(), translationLanguage },
          song: { ...song, title: song.title.trim(), artist: song.artist.trim() } } });
      if (!controller.signal.aborted) setResult(tested);
    } catch {
      if (!controller.signal.aborted) setResult({ status: 'failed', kind: signal.aborted ? 'timeout' : null });
    } finally {
      request.current = null;
      if (!controller.signal.aborted) { setTesting(false); setParentBusy(false); }
    }
  }

  const lock = testing || disabled;
  return <details className="rounded-xl border border-[var(--line)] p-3">
    <summary className="cursor-pointer text-sm font-medium">{t('快速测试')}</summary>
    <div className="mt-3 space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {Object.entries({ title: '测试歌名', artist: '测试歌手' }).map(([field, title]) =>
          <label key={field} className="block"><span className="settings-field-label">{t(title)}</span>
            <SettingsInput className="settings-field" maxLength={300} disabled={lock} value={song[field]}
              onChange={event => setSong(({ title, artist }) => ({ title, artist, [field]: event.target.value }))} /></label>)}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <SettingsButton disabled={lock || !currentSong?.title || !currentSong?.artist}
          onClick={() => setSong(songForProbe(currentSong))}>{t('使用当前歌曲')}</SettingsButton>
        <SettingsButton disabled={testing || !canTest} onClick={() => void run()}>{t(testing ? '测试中…' : '开始测试')}</SettingsButton>
      </div>
      {disabled && <p className="text-sm text-[var(--muted)]">{t('可在开启联网获取歌词后试查。')}</p>}
      {testing && <p role="status" className="text-sm text-[var(--muted)]">{t('正在搜索、下载并解析歌词…')}</p>}
      {result && <SourceProbeResult result={result} />}
    </div>
  </details>;
}

function SourceProbeResult({ result }) {
  let message;
  if (result.status === 'ready') {
    message = t('测试通过：{count} 个候选，{lines} 行歌词，{type}，{translation}。', {
      count: formatNumber(result.candidateCount), lines: formatNumber(result.lineCount), type: t(probeFormats[result.syncMode]),
      translation: t(result.hasTranslation ? '有翻译' : '无翻译'),
    });
  } else if (result.status === 'no_matches') {
    message = t('搜索已完成，未找到候选；下载和解析尚未验证，请换一首歌测试。');
  } else if (probeStages[result.stage]) {
    message = t('测试失败（{stage}）：{reason}', { stage: t(probeStages[result.stage]),
      reason: t(probeErrors[result.kind] ?? '歌词接口暂时不可用，请稍后重试。') });
  } else {
    message = t(probeErrors[result.kind] ?? '试查未完成，请检查接口地址或更换测试歌曲。');
  }
  return <div role={result.status === 'failed' ? 'alert' : 'status'} className="space-y-1 text-sm">
    <p className={result.status === 'failed' ? 'text-[var(--danger)]' : undefined}>{message}</p>
    {Number.isFinite(result.elapsedMs) && <p className="text-[var(--muted)]">{t('耗时 {seconds} 秒', {
      seconds: formatNumber(result.elapsedMs / 1000, { maximumFractionDigits: 1 }),
    })}</p>}
  </div>;
}
