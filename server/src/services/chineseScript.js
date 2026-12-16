import { ConverterFactory } from 'opencc-js/core';
import simplifiedToTraditional from 'opencc-js/from/cn';
import traditionalToSimplified from 'opencc-js/to/cn';

// Generic script conversion only. Regional vocabulary substitution would
// change titles. Build each dictionary once, only on the first eligible read.
let simplify;
let traditionalize;
const han = /\p{Script=Han}/u;
const otherScript = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}々ヶ]/u;
// Unlabelled Han alone is ambiguous. Prefer missing a conversion over rewriting
// Japanese names and titles. Never infer language from a listener's locale.
const chineseHint = /[这這说說还听聽个們们让讓裡吗嗎么麼给谁为对對过過爱梦风你她没沒从從请請时见欢歡车头发张陈陳刘劉邓鄧赵趙孙郑鄭吴吳许杨楊谢伦倫杰傑华语乐樂聲蓝转轉泪淚无岁歲远边邊当难长觉覺离離哪呀啊吧啦呢]|後來|為你|張學|張國/u;

export function hasChineseHint(text) {
  return typeof text === 'string' && !otherScript.test(text) && chineseHint.test(text);
}

export function convertChinese(text, mode, language = '') {
  if ((mode !== 'simplified' && mode !== 'traditional') || typeof text !== 'string'
    || !han.test(text) || otherScript.test(text)) return text;
  const tag = String(language || '').toLowerCase().split(/[-_]/u)[0];
  if (!tag || tag === 'und' || tag === 'unknown') {
    if (!chineseHint.test(text)) return text;
  } else if (!['zh', 'yue', 'cmn', 'zho'].includes(tag)) return text;
  if (mode === 'simplified') return (simplify ??= ConverterFactory(...traditionalToSimplified))(text);
  return (traditionalize ??= ConverterFactory(...simplifiedToTraditional))(text);
}
