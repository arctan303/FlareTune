import { isValidLyricTranslationTarget } from '../../../../shared/lyricSources.js';
import { InstanceRequestError } from '../freshAuth.js';

export const chineseScriptSql = `(SELECT CASE WHEN json_valid(value_json) THEN json_extract(value_json, '$.chineseScript') END
  FROM instance_settings WHERE key = 'lyrics.ai')`;
export const targetLanguageSql = `(SELECT CASE WHEN json_valid(value_json) THEN json_extract(value_json, '$.targetLanguage') END
  FROM instance_settings WHERE key = 'lyrics.ai')`;

export const isChineseScript = value => ['original', 'simplified', 'traditional'].includes(value);
export const isLyricAiProfileId = value => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/iu.test(value);

export function normalizeLyricPolicy(policy = {}) {
  return {
    onlineEnabled: policy.onlineEnabled !== false,
    completionEnabled: policy.completionEnabled !== false,
    automaticCompletionEnabled: policy.automaticCompletionEnabled !== false,
    thinkingEnabled: policy.thinkingEnabled === true,
    chineseScript: isChineseScript(policy.chineseScript) ? policy.chineseScript : 'original',
    targetLanguage: isValidLyricTranslationTarget(policy.targetLanguage) ? policy.targetLanguage : 'zh',
    ...(Object.hasOwn(policy, 'aiProfileId') && { aiProfileId: isLyricAiProfileId(policy.aiProfileId) ? policy.aiProfileId : null }),
  };
}

export async function readLyricPolicy(db) {
  const row = await db.prepare("SELECT value_json, revision FROM instance_settings WHERE key = 'lyrics.ai'").first();
  return { ...normalizeLyricPolicy(row ? JSON.parse(row.value_json) : {}), revision: row?.revision ?? 0 };
}

export async function requireOnlineLyrics(db) {
  if (!(await readLyricPolicy(db)).onlineEnabled) {
    throw new InstanceRequestError('LYRIC_ONLINE_DISABLED', 409, 'Online lyric lookup is disabled');
  }
}
