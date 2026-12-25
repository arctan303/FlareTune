import React from 'react';
import { Loader2, Search } from 'lucide-react';
import { t, useLocale } from '../../../../../client/src/i18n/index.js';
import SelectControl from '../../../../../client/src/components/SelectControl.jsx';
import { candidateTranslationLanguage, filterLyricsCandidates, sortLyricsCandidates, projectProviderWarnings,
  initialLyricInspections, projectCandidateInspectionError, lyricRetryAt } from "./candidates.js";
import { normalizeTranslationTarget, translationLanguageMatches, translationTargetLabel } from '../../../../translationLanguages.js';

const SOURCES = { custom_krc: '自定义逐字源', custom_lrc: '自定义逐行源', lrclib: 'LRCLIB', youtube: 'YouTube Music' };
const MODES = { word: '逐字', line: '逐行', none: '无时间轴' };
const VERSION_LABELS = { exact: '原音源同一录音', aligned: '歌词时间轴吻合', close: '时长接近',
  unknown: '时长未知', distant: '时长有差异', drift: '歌词时间轴偏差逐渐增大' };
const LEGACY_VERSION_LABELS = { 40: '原音源同一录音', 30: '时长接近', 20: '时长未知', 10: '时长有差异' };
const keyOf = (value) => `${value?.source || ''}:${value?.providerLyricId || ''}`;
const resultDurationDelta = (candidate, result) => result?.ranking ? result.ranking.durationDelta : candidate?.durationDelta;
const BATCH_SIZE = 4;

function languageName(language, locale) {
  const label = translationTargetLabel(language, locale);
  if (label !== language) return label;
  try { return new Intl.DisplayNames(locale, { type: 'language' }).of(language); }
  catch { return language; }
}

function translationLabel(result, target, locale) {
  if (!result.translationAvailable) return t('无翻译');
  const actual = candidateTranslationLanguage(result);
  if (!actual) return t('译文语言未知');
  const language = languageName(actual, locale);
  if (!target) return language;
  if (!translationLanguageMatches(actual, target)) return t('{language} · 其他语言', { language });
  return result.targetTranslationAvailable ? language : t('{language} · 未获加分', { language });
}

export default function LyricsCandidatePanel({ song, authenticated, canEdit, saving, api: lyricsWorkspaceApi,
  onImport, Preview, currentTime, followsPlayback, active = true }) {
  const [title, setTitle] = React.useState(song.title || '');
  const [artist, setArtist] = React.useState(song.artist || '');
  const [source, setSource] = React.useState('all');
  const [sources, setSources] = React.useState([]);
  const [sourceNames, setSourceNames] = React.useState({});
  const [targetLanguage, setTargetLanguage] = React.useState(null);
  const locale = useLocale();
  const sourceName = id => sourceNames[id] && sourceNames[id] !== SOURCES[id]
    ? sourceNames[id] : t(SOURCES[id] || '某歌词源');
  const [mode, setMode] = React.useState('all');
  const [translation, setTranslation] = React.useState('all');
  const [snapshot, setSnapshot] = React.useState(null);
  const [candidates, setCandidates] = React.useState([]);
  const [inspections, setInspections] = React.useState({});
  const [selectedKey, setSelectedKey] = React.useState('');
  const [searching, setSearching] = React.useState(false);
  const [inspecting, setInspecting] = React.useState([]);
  const [automatic, setAutomatic] = React.useState([]);
  const [error, setError] = React.useState('');
  const [warnings, setWarnings] = React.useState([]);
  const [clock, setClock] = React.useState(Date.now);
  const requests = React.useRef({ generation: 0, inspectionVersion: 0, disposed: false });
  const current = React.useRef({});
  current.current = { snapshot, candidates, inspections };
  const filtered = mode !== 'all' || translation !== 'all';
  const translationLanguages = React.useMemo(() => [...new Set(Object.values(inspections)
    .map(candidateTranslationLanguage).filter(Boolean))].sort(), [inspections]);
  const sorted = React.useMemo(() => sortLyricsCandidates(candidates, inspections, { targetLanguage }), [candidates, inspections, targetLanguage]);
  const visible = React.useMemo(() => filterLyricsCandidates(sorted, inspections, mode, translation), [sorted, inspections, mode, translation]);
  const selected = visible.find(item => keyOf(item) === selectedKey)
    || visible.find(item => inspections[keyOf(item)]?.state === 'ready')
    || visible.find(item => inspections[keyOf(item)]) || visible[0] || null;
  const selectedIndex = visible.indexOf(selected);
  const inspection = selected && inspections[keyOf(selected)];
  const inspectionTarget = inspection?.targetLanguage || targetLanguage;
  const ranking = inspection?.ranking;
  const versionLabel = VERSION_LABELS[ranking?.versionEvidence] || LEGACY_VERSION_LABELS[ranking?.version];
  const durationDelta = resultDurationDelta(selected, inspection);
  const keepsSelectedTranslation = translationLanguageMatches(inspection?.translation?.language, inspectionTarget);
  const importsOriginalOnly = inspectionTarget && inspection?.translationAvailable && !keepsSelectedTranslation;
  const inspectionError = projectCandidateInspectionError(inspection?.error);
  const unknown = candidates.filter(item => !inspections[keyOf(item)]);
  const failed = candidates.filter(item => inspections[keyOf(item)]?.state === 'error');
  const retryable = failed.filter(item => !(inspections[keyOf(item)]?.error?.retryAt > clock));
  const readyCount = candidates.filter(item => inspections[keyOf(item)]?.state === 'ready').length;
  const cooling = warnings.some(item => item.retryAt > clock)
    || Object.values(inspections).some(item => item.error?.retryAt > clock);
  React.useEffect(() => {
    if (!active || !cooling) return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active, cooling]);
  const retryLabel = retryAt => retryAt > clock
    ? t('{seconds} 秒后可重试', { seconds: Math.ceil((retryAt - clock) / 1000) }) : t('稍后重试');

  function importSelection() {
    const actualLanguage = inspection.translation?.language;
    if (!inspectionTarget) return onImport(inspection);
    const translation = keepsSelectedTranslation
      ? { ...inspection.translation, language: normalizeTranslationTarget(actualLanguage) } : null;
    onImport({ ...inspection, translation });
  }

  React.useEffect(() => {
    requests.current.disposed = false;
    let active = true;
    lyricsWorkspaceApi.getSources(song.id).then(response => {
      if (active) {
        setSources(response.data.sources || []);
        setSourceNames(Object.fromEntries((response.data.details || []).map(item => [item.id, item.name])));
        setTargetLanguage(previous => previous || response.data.targetLanguage || null);
      }
    }).catch(() => { if (active) setError('歌词源加载失败，请重试。'); });
    return () => {
      active = false;
      requests.current.disposed = true;
      requests.current.generation += 1;
      requests.current.search?.abort();
      requests.current.inspection?.abort();
    };
  }, []);
  React.useEffect(() => {
    if (!snapshot) { setTitle(song.title || ''); setArtist(song.artist || ''); }
  }, [song.title, song.artist]);

  const inspect = async (items) => {
    const query = current.current.snapshot;
    if (!query || !items.length) return;
    const requested = items.filter(item => !(current.current.inspections[keyOf(item)]?.error?.retryAt > Date.now())).slice(0, BATCH_SIZE);
    if (!requested.length) return;
    const state = requests.current;
    state.inspection?.abort();
    const controller = new AbortController();
    state.inspection = controller;
    const version = ++state.inspectionVersion;
    const generation = state.generation;
    const isCurrent = () => !state.disposed && !controller.signal.aborted
      && version === state.inspectionVersion && generation === state.generation;
    setInspecting(requested.map(keyOf));
    try {
      const response = await lyricsWorkspaceApi.inspectLyricsCandidates(song.id,
        requested.map(({ source: provider, providerLyricId }) => ({ source: provider, providerLyricId })),
        { ...query, signal: controller.signal });
      if (!isCurrent()) return;
      const inspectedTarget = response.data?.targetLanguage;
      const results = new Map((response.data?.results || []).map(item => {
        const retryAt = lyricRetryAt(item.error, Date.now());
        return [keyOf(item), { ...item, targetLanguage: inspectedTarget,
          ...(retryAt ? { error: { ...item.error, retryAt } } : {}) }];
      }));
      setClock(Date.now());
      if (inspectedTarget) setTargetLanguage(inspectedTarget);
      setInspections(previous => ({
        ...Object.fromEntries(Object.entries(previous).filter(([, item]) => !inspectedTarget
          || !item.targetLanguage || item.targetLanguage === inspectedTarget)),
        ...Object.fromEntries(requested.map(item => [keyOf(item),
          results.get(keyOf(item)) || { ...item, state: 'error', error: { code: 'missing_result' } }])),
      }));
    } catch {
      if (isCurrent()) setInspections(previous => ({ ...previous,
        ...Object.fromEntries(requested.map(item => [keyOf(item), { ...item, state: 'error' }])) }));
    } finally {
      if (isCurrent()) {
        const completed = new Set(requested.map(keyOf));
        setAutomatic(previous => previous.filter(item => !completed.has(keyOf(item))));
        setInspecting([]);
      }
    }
  };

  const search = async (query = { title: title.trim(), artist: artist.trim(), source }, { retry = false } = {}) => {
    if (!authenticated || !song.id || !query.title) return;
    const state = requests.current;
    const generation = ++state.generation;
    state.search?.abort();
    state.inspection?.abort();
    const controller = new AbortController(); state.search = controller;
    const isCurrent = () => !state.disposed && !controller.signal.aborted && generation === state.generation;
    setSearching(true); setError('');
    setInspecting([]);
    if (!retry) {
      setCandidates([]); setInspections({}); setSelectedKey(''); setSnapshot(query);
      setAutomatic([]); setWarnings([]);
    }
    try {
      const response = await lyricsWorkspaceApi.getLyricsCandidates(song.id, { ...query, signal: controller.signal });
      if (!isCurrent()) return;
      const found = Array.isArray(response.data?.candidates) ? response.data.candidates : [];
      const merged = retry
        ? [...current.current.candidates.filter(item => item.source !== query.source), ...found]
        : found;
      setCandidates(merged);
      setAutomatic(initialLyricInspections(merged, BATCH_SIZE).filter(item =>
        !retry || item.source === query.source || !current.current.inspections[keyOf(item)]));
      const nextWarnings = projectProviderWarnings(response.data?.warnings, Date.now());
      setClock(Date.now());
      if (retry) {
        setInspections(previous => Object.fromEntries(Object.entries(previous).filter(([, item]) => item.source !== query.source)));
        setWarnings(previous => [...previous.filter(item => item.source !== query.source), ...nextWarnings]);
      } else {
        setWarnings(nextWarnings);
      }
    } catch (failure) {
      if (isCurrent()) setError(failure?.message || '查找歌词失败');
    } finally { if (isCurrent()) setSearching(false); }
  };
  const retrySource = item => {
    if (!snapshot || searching || item.retryAt > Date.now()) return;
    void search({ ...snapshot, source: item.source }, { retry: true });
  };

  React.useEffect(() => {
    if (active && authenticated) return;
    requests.current.generation += 1;
    requests.current.search?.abort();
    requests.current.inspection?.abort();
    setSearching(false); setInspecting([]);
    if (!authenticated) {
      setSnapshot(null); setCandidates([]); setInspections({}); setSelectedKey('');
      setAutomatic([]); setWarnings([]); setError('');
    }
  }, [active, authenticated]);

  // Completing a batch advances the bounded plan, including on errors. Do
  // not interrupt a batch when the user selects a card or changes a filter.
  React.useEffect(() => {
    if (!active || !authenticated || !snapshot || searching || inspecting.length) return;
    if (automatic.length) void inspect(automatic);
    else if (selectedKey && !inspections[selectedKey]) {
      const chosen = candidates.find(item => keyOf(item) === selectedKey);
      if (chosen) void inspect([chosen]);
    }
  }, [active, authenticated, snapshot, searching, inspecting, automatic, selectedKey, candidates, inspections]);

  const changeSource = (nextSource) => {
    setSource(nextSource);
    if (snapshot) void search({ ...snapshot, source: nextSource });
  };
  const metadataWarnings = (candidate, result) => {
    const delta = resultDurationDelta(candidate, result);
    const mismatched = result?.state === 'ready' ? result.warnings?.includes('version_mismatch')
      : candidate.versionMismatch || candidate.warnings?.includes('version_mismatch');
    return <>
      {mismatched && <span className="lyric-studio__match-warning">{t('版本不符')}</span>}
      {delta > 3 && <span>
        {t('时长差 {seconds} 秒', { seconds: Math.round(delta * 10) / 10 })}</span>}
    </>;
  };
  return <div className="lyric-studio__candidate-content" hidden={!active}>
    <form className="lyric-studio__search" onSubmit={event => { event.preventDefault(); void search(); }}>
      <label>{t('歌名')}<input value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>{t('歌手')}<input value={artist} onChange={event => setArtist(event.target.value)} /></label>
      <button type="submit" disabled={!authenticated || searching || !title.trim()}>
        {searching ? <Loader2 size={16} className="animate-spin" /> : <Search size={16} />}{t('查找候选')}</button>
    </form>
    <div className="lyric-studio__candidate-filters">
      <label>{t('歌词来源')}<SelectControl aria-label={t('歌词来源')} value={source} onChange={event => changeSource(event.target.value)}>
        <option value="all">{t('全部来源')}</option>{sources.map(id => <option key={id} value={id}>{sourceName(id)}</option>)}
      </SelectControl></label>
      <label>{t('同步类型')}<SelectControl aria-label={t('同步类型')} value={mode} onChange={event => setMode(event.target.value)}>
        <option value="all">{t('全部类型')}</option><option value="word">{t('逐字')}</option>
        <option value="line">{t('逐行')}</option><option value="none">{t('无时间轴')}</option>
      </SelectControl></label>
      <label>{t('译文')}<SelectControl aria-label={t('译文')} value={translation} onChange={event => setTranslation(event.target.value)}>
        <option value="all">{t('不限译文')}</option>
        {targetLanguage && <option value="target">{t('完整目标译文')}</option>}
        <option value="yes">{t('有翻译')}</option><option value="no">{t('无翻译')}</option>
        {translation.startsWith('language:') && !translationLanguages.includes(translation.slice('language:'.length))
          && <option value={translation}>{languageName(translation.slice('language:'.length), locale)}</option>}
        {translationLanguages.map(language => <option key={language} value={`language:${language}`}>{languageName(language, locale)}</option>)}
      </SelectControl></label>
    </div>
    {warnings.length > 0 && <div className="lyric-studio__warning" role="status">{warnings.map(item =>
      <div className="lyric-studio__source-warning" key={item.source + item.key}>
        <span>{t('{source}：{reason}', { source: sourceName(item.source), reason: t(item.reason) })}</span>
        <button type="button" disabled={searching || item.retryAt > clock}
          aria-label={t('重试 {source}', { source: sourceName(item.source) })}
          onClick={() => retrySource(item)}>{searching ? t('读取中') : retryLabel(item.retryAt)}</button>
      </div>)}</div>}
    {error && <p className="lyric-studio__error" role="alert">{t(error)}</p>}
    {candidates.length > 0 && <div className="lyric-studio__inspection-status" role="status">
      <span>{t('已检查 {checked}/{total} 份', { checked: readyCount, total: candidates.length })}</span>
      {filtered && <span>{t('{count} 份符合筛选', { count: visible.length })}</span>}
      {failed.length > 0 && <span>{t('{count} 份检查失败', { count: failed.length })}</span>}
      {targetLanguage && <span>{t('目标译文 · {language}', { language: languageName(targetLanguage, locale) })}</span>}
      {inspecting.length > 0 ? <span>{t('正在检查候选…')}</span> : <>
        {unknown.length > 0 && <button type="button" onClick={() => void inspect(unknown)}>{t('继续检查')}</button>}
        {failed.length > 0 && <button type="button" disabled={!retryable.length} onClick={() => void inspect(retryable)}>{t('重试失败项')}</button>}
      </>}
    </div>}
    <div className="lyric-studio__candidate-list" aria-label={t('切换候选歌词')}>
      {visible.map(candidate => {
        const result = inspections[keyOf(candidate)];
        const ready = result?.state === 'ready';
        const candidateScore = result?.ranking;
        const isSelected = keyOf(candidate) === keyOf(selected);
        return <button type="button" key={keyOf(candidate)}
          aria-pressed={isSelected} className={'lyric-studio__candidate' + (isSelected ? ' is-selected' : '')}
          onClick={() => setSelectedKey(keyOf(candidate))}>
          <span className="lyric-studio__candidate-top">
            <strong title={sourceName(candidate.source)}>{sourceName(candidate.source)}</strong>
            {candidateScore?.eligible && <b className="lyric-studio__candidate-score">{t('{score} 分', { score: candidateScore.score })}</b>}
          </span>
          <span className="lyric-studio__candidate-recording">
            <strong title={candidate.matchedTitle || song.title}>{candidate.matchedTitle || song.title}</strong>
            <small title={[candidate.matchedArtist || song.artist, candidate.matchedAlbum].filter(Boolean).join(' · ')}>
              {candidate.matchedArtist || song.artist || t('未知歌手')}{candidate.matchedAlbum && ` · ${candidate.matchedAlbum}`}
            </small>
          </span>
          <span className="lyric-studio__candidate-facts">
            {ready ? <>
              <span className="lyric-studio__candidate-sync">{t(MODES[result.syncMode] || '无时间轴')}</span>
              <span>{translationLabel(result, result.targetLanguage || targetLanguage, locale)}</span>
              {candidateScore && (result.rankingUsesSearch || !candidateScore.eligible) && <span className={candidateScore.eligible ? '' : 'lyric-studio__match-warning'}>
                {t(result.rankingUsesSearch ? candidateScore.eligible ? '搜索参考分' : '未达到搜索评分条件' : '不参与自动择优')}</span>}
            </> : <span>{inspecting.includes(keyOf(candidate)) ? t('正在检查候选…')
              : result?.state === 'error' ? t('检测失败') : t('选中后检测')}</span>}
            {metadataWarnings(candidate, result)}
          </span>
        </button>;
      })}
      {!searching && !visible.length && <p className="lyric-studio__empty is-small">{!snapshot ? t('输入歌名后查找可用歌词。')
        : unknown.length || failed.length ? t('尚无已确认的匹配，继续检查或重试候选。')
          : t('没有符合条件的候选歌词。')}</p>}
    </div>
    {selected && <div className="lyric-studio__candidate-preview">
      <div className="lyric-studio__candidate-preview-heading">
        <div className="lyric-studio__candidate-navigation">
          <button type="button" disabled={selectedIndex <= 0} onClick={() => setSelectedKey(keyOf(visible[selectedIndex - 1]))} aria-label={t('上一份候选')}>‹</button>
          <strong>{selectedIndex + 1} / {visible.length} · {sourceName(selected.source)}</strong>
          <button type="button" disabled={selectedIndex >= visible.length - 1} onClick={() => setSelectedKey(keyOf(visible[selectedIndex + 1]))} aria-label={t('下一份候选')}>›</button>
        </div>
        {inspection?.state === 'error' && <button type="button" disabled={inspecting.length > 0 || inspection.error?.retryAt > clock}
          onClick={() => void inspect([selected])}>{inspection.error?.retryAt > clock ? retryLabel(inspection.error.retryAt) : t('重试预览')}</button>}
        {canEdit && <button type="button" className="is-primary" disabled={inspection?.state !== 'ready' || saving}
          onClick={importSelection}>{t(importsOriginalOnly ? '仅导入歌词原文' : '导入当前歌词草稿')}</button>}
      </div>
      {inspection?.state === 'ready' && <dl className="lyric-studio__candidate-details">
        {ranking?.eligible ? <>
          <div><dt>{t(inspection.rankingUsesSearch ? '版本得分（按搜索词）' : '版本得分')}</dt>
            <dd>{versionLabel && `${t(versionLabel)} · `}{t('{score} 分', { score: ranking.version })}</dd></div>
          <div><dt>{t('同步类型')}</dt><dd>{t(MODES[inspection.syncMode] || '无时间轴')} · {t('{score} 分', { score: ranking.sync })}</dd></div>
          <div><dt>{t('译文加分')}</dt><dd>{translationLabel(inspection, inspectionTarget, locale)} · {t('+{score} 分', { score: ranking.translation })}</dd></div>
        </> : <>
          {ranking?.eligible === false && <div><dt>{t('版本得分')}</dt>
            <dd>{versionLabel && `${t(versionLabel)} · `}{t(inspection.rankingUsesSearch ? '未达到搜索评分条件' : '不参与自动择优')}</dd></div>}
          <div><dt>{t('同步类型')}</dt><dd>{t(MODES[inspection.syncMode] || '无时间轴')}</dd></div>
          <div><dt>{t('译文')}</dt><dd>{translationLabel(inspection, inspectionTarget, locale)}</dd></div>
        </>}
        {Number.isFinite(durationDelta) && <div>
          <dt>{t('时长差')}</dt><dd>{t('{seconds} 秒', { seconds: Math.round(durationDelta * 10) / 10 })}</dd>
        </div>}
      </dl>}
      {inspection?.state === 'ready' ? <Preview key={keyOf(selected)} value={inspection} currentTime={currentTime} followsPlayback={followsPlayback} />
        : <p className="lyric-studio__empty is-small">{inspection?.state === 'error' ? <>
          {t('候选预览失败。')}{inspectionError && ` ${t('{source}：{reason}', {
            source: t(inspectionError.stage), reason: t(inspectionError.reason),
          })}`}
        </> : t('正在读取候选歌词…')}</p>}
    </div>}
  </div>;
}
