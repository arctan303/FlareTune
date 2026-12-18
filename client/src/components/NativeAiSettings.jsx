import React from 'react';
import { Pencil, Plus } from 'lucide-react';
import { AI_PROTOCOLS, AI_SOURCES, effectiveAiBaseUrl } from '../../../shared/extensions/web/ai-gateway/shared/aiProtocols.js';
import { formatNumber, t } from '../i18n/index.js';
import { instanceRequest } from '../instance/api.js';
import { useSettingsResource } from '../hooks/useSettingsResource.js';
import SettingsEditDialog from './SettingsEditDialog.jsx';
import SettingsSection, { SettingsListLink } from './SettingsSection.jsx';
import SettingsSkeleton from './SettingsSkeleton.jsx';
import SelectControl from './SelectControl.jsx';
import { SettingsActions, SettingsButton, SettingsToggle } from './SettingsControls.jsx';
import { SettingsInput } from './SettingsReadOnly.jsx';

const path = 'admin/ai/plans';
const fieldLabel = value => <span className="settings-field-label">{t(value)}</span>;
const conflictMessage = '配置已更新，请刷新后确认再保存。';

function startDraft(plan) {
  return { name: plan?.name || '', kind: plan?.kind || 'deepseek',
    protocol: plan?.protocol || AI_SOURCES.deepseek.protocol, baseUrl: plan?.baseUrl || '',
    model: plan?.model || '', apiKey: '', enabled: plan?.enabled ?? true };
}

function planVersion(plan) {
  return plan ? { expectedUpdatedAt: plan.updatedAt, expectedProviderUpdatedAt: plan.providerUpdatedAt } : {};
}

export default function NativeAiSettings({ session, onManage }) {
  const accountId = session.user.accountId;
  const load = React.useCallback(signal => instanceRequest(path, { expectedAccountId: accountId, signal }), [accountId]);
  const { data, setData, loading, error: loadError, refresh } = useSettingsResource(load);
  const [editor, setEditor] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const reload = () => refresh().catch(() => {});
  const close = () => { setError(''); setEditor(null); };
  const open = plan => { setError(''); setEditor({ plan, draft: startDraft(plan), confirmDelete: false }); };
  const edit = patch => setEditor(current => ({ ...current, draft: { ...current.draft, ...patch } }));

  async function save(removal) {
    if (!editor || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const { plan, draft } = editor;
    const version = planVersion(plan);
    try {
      const result = await instanceRequest(plan ? path + '/' + encodeURIComponent(plan.id) : path, {
        method: removal ? 'DELETE' : plan ? 'PATCH' : 'POST', body: removal ? version : { ...draft, ...version },
        csrfToken: session.csrfToken, expectedAccountId: accountId,
      });
      setData(current => ({ plans: [...current.plans.filter(item => item.id !== plan?.id), ...(!removal ? [result] : [])]
        .sort((a, b) => a.name.localeCompare(b.name) || a.model.localeCompare(b.model)) }));
      close();
    } catch (failure) {
      setError(failure.code === 'AI_PLAN_IN_USE' ? '此方案正在使用，请先在对应功能中切换方案。'
        : failure.status === 409 ? conflictMessage : '设置未保存，请刷新后重试。');
      if (failure.status === 409 && failure.code !== 'AI_PLAN_IN_USE') await reload();
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (onManage) return <SettingsListLink title={t('AI 模型配置')} onClick={onManage}
    count={data ? formatNumber(data.plans.length) : loadError ? t('暂时无法验证') : '…'} />;

  return <SettingsSection title={t('AI 模型配置')} action={data && <SettingsButton variant="icon" title={t('添加方案')} aria-label={t('添加方案')} onClick={() => open(null)}><Plus size={18} aria-hidden="true" /></SettingsButton>}>
    {loadError && <div role="alert" className="flex items-center gap-3 text-sm">
      <p>{t('操作未完成，请重试。')}</p><SettingsButton onClick={reload}>{t('重试')}</SettingsButton>
    </div>}
    {!data && loading && <SettingsSkeleton compact rows={1} />}
    {data?.plans.length === 0 && <p className="text-sm text-[var(--muted)]">{t('未设置')}</p>}
    {!!data?.plans.length && <ul>{data.plans.map(plan => <li key={plan.id}
      className="flex items-center justify-between gap-3 border-b border-[var(--line)] py-3 last:border-b-0">
      <div className="min-w-0 break-words">
        <p className="font-medium">{plan.name}</p>
        <p className="text-xs text-[var(--muted)]">{[
          plan.model || t('未设置'), !plan.enabled ? t('已停用') : plan.needsKey ? t('密钥需重新录入') : null,
        ].filter(Boolean).join(' · ')}</p>
      </div>
      <SettingsButton variant="icon" title={t('配置')} onClick={() => open(plan)} aria-label={plan.name + ' · ' + t('配置')}><Pencil size={15} aria-hidden="true" /></SettingsButton>
    </li>)}</ul>}
    {editor && <SettingsEditDialog title={t(editor.plan ? '配置方案' : '添加方案')} size={editor.confirmDelete ? 'small' : 'medium'} busy={busy} onClose={close} message={error}>
      {editor.confirmDelete ? <div>
        <p className="text-sm leading-relaxed text-[var(--muted)]">{t('确定删除此 AI 方案？')}</p>
        <SettingsActions className="settings-actions--footer">
          <SettingsButton variant="quiet" disabled={busy} onClick={() => setEditor(current => ({ ...current, confirmDelete: false }))}>{t('取消')}</SettingsButton>
          <SettingsButton variant="danger" disabled={busy} onClick={() => void save(true)}>{t('删除')}</SettingsButton>
        </SettingsActions>
      </div> : <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(false); }}>
        <AiPlanFields draft={editor.draft} plan={editor.plan} edit={edit} busy={busy}
          fetchModels={(body, signal) => instanceRequest(path + '/models', {
            method: 'POST', body, signal, csrfToken: session.csrfToken, expectedAccountId: accountId,
          })} />
        <SettingsActions className="settings-actions--footer">
          {editor.plan && <SettingsButton className="settings-actions__start" variant="danger" disabled={busy}
            onClick={() => { setError(''); setEditor(current => ({ ...current, confirmDelete: true })); }}>{t('删除')}</SettingsButton>}
          <SettingsButton closeDialog variant="quiet" disabled={busy}>{t('取消')}</SettingsButton>
          <SettingsButton variant="primary" type="submit" disabled={busy}>{t(busy ? '正在保存…' : '保存')}</SettingsButton>
        </SettingsActions>
      </form>}
    </SettingsEditDialog>}
  </SettingsSection>;
}

function AiPlanFields({ draft, plan, edit, busy, fetchModels }) {
  const [models, setModels] = React.useState([]);
  const [loading, setLoading] = React.useState(false);
  const [listMessage, setListMessage] = React.useState('');
  const query = React.useRef(null);
  const modelField = React.useRef(null);
  const keyRequired = !plan?.hasKey || plan.kind !== draft.kind || plan.protocol !== draft.protocol
    || plan.baseUrl !== effectiveAiBaseUrl(draft.kind, draft.baseUrl, draft.protocol);
  React.useEffect(() => () => query.current?.abort(), []);

  const changeConnection = patch => {
    query.current?.abort();
    setLoading(false);
    setModels([]);
    setListMessage('');
    edit(patch);
  };

  async function readModels() {
    if (loading || busy || (keyRequired && !draft.apiKey.trim())) return;
    const controller = new AbortController();
    query.current = controller;
    setLoading(true);
    setListMessage('');
    try {
      const { models: found, hasMore } = await fetchModels({
        ...(plan && { id: plan.id, ...planVersion(plan) }),
        kind: draft.kind, protocol: draft.protocol, baseUrl: draft.baseUrl, apiKey: draft.apiKey,
      }, controller.signal);
      if (controller.signal.aborted) return;
      setModels(found);
      if (!found.length || hasMore) setListMessage('列表为空或未列出全部模型，仍可手动填写模型 ID。');
    } catch {
      if (!controller.signal.aborted) { setModels([]); setListMessage('操作未完成，请重试。'); }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <>
    <label className="block">{fieldLabel('名称')}<SettingsInput className="settings-field" value={draft.name} maxLength={80} required
      disabled={busy} onChange={event => edit({ name: event.target.value })} /></label>
    <div className="settings-form-grid">
      <div className="min-w-0">{fieldLabel('供应商')}
        <SelectControl className="settings-field" aria-label={t('供应商')} value={draft.kind} disabled={busy}
          onChange={event => changeConnection({ kind: event.target.value, protocol: AI_SOURCES[event.target.value].protocol,
            baseUrl: '', apiKey: '', model: '' })}>
          {Object.entries(AI_SOURCES).map(([id, item]) => <option key={id} value={id}>{t(item.name)}</option>)}
        </SelectControl>
      </div>
      <div className="min-w-0">{fieldLabel('请求协议')}
        <SelectControl className="settings-field" aria-label={t('请求协议')} value={draft.protocol} disabled={busy}
          onChange={event => changeConnection({ protocol: event.target.value, baseUrl: '', apiKey: '', model: '' })}>
          {Object.entries(AI_PROTOCOLS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </SelectControl>
      </div>
    </div>
    <label className="block">{fieldLabel('服务地址')}<SettingsInput className="settings-field" type="url" value={draft.baseUrl}
      placeholder={effectiveAiBaseUrl(draft.kind, '', draft.protocol)} required={!effectiveAiBaseUrl(draft.kind, '', draft.protocol)}
      disabled={busy} onChange={event => changeConnection({ baseUrl: event.target.value })} /></label>
    <label className="block">{fieldLabel('API Key')}<SettingsInput className="settings-field" type="password" autoComplete="new-password"
      value={draft.apiKey} required={keyRequired} disabled={busy}
      onChange={event => changeConnection({ apiKey: event.target.value })} /></label>
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <label className="settings-field-label mb-0" htmlFor="native-ai-plan-model">{t('模型 ID')}</label>
        <SettingsButton disabled={busy || loading || (keyRequired && !draft.apiKey.trim())} onClick={() => void readModels()}>
          {t(loading ? '正在获取模型…' : '获取模型')}
        </SettingsButton>
      </div>
      <div className="model-input" ref={modelField}>
        <SettingsInput id="native-ai-plan-model" className={'settings-field' + (models.length ? ' pr-11' : '')} value={draft.model}
          placeholder={t('获取模型后选择，或手动填写模型 ID')} maxLength={160} required disabled={busy}
          onChange={event => edit({ model: event.target.value })} />
        {!!models.length && <SelectControl aria-label={t('选择模型')} className="model-input__choices" menuAnchorRef={modelField}
          value={models.includes(draft.model) ? draft.model : ''} disabled={busy}
          onChange={event => edit({ model: event.target.value })}>
          <option disabled value="">{t('选择模型')}</option>{models.map(model => <option key={model} value={model}>{model}</option>)}
        </SelectControl>}
      </div>
      {listMessage && <p role="status" className="text-xs text-[var(--muted)]">{t(listMessage)}</p>}
    </div>
    <div className="settings-form-group">
      <SettingsToggle label={t('启用方案')} checked={draft.enabled} disabled={busy}
        onChange={event => edit({ enabled: event.target.checked })} />
    </div>
  </>;
}
