/**
 * 统一的多歌手名称标准化与拆分模块
 * 支持常见音乐元数据中的合作、合唱、Feat. 格式，并兼顾防误拆保护：
 * - 先做 NFKC 归一化（统一全角符号：，；／＆｜＋（）［］与全角空格）
 * - 保护常见含分隔符的知名组合/艺人白名单（如 AC/DC、Simon & Garfunkel、Tyler, The Creator 等）
 * - 移除 `·` / `•` 作为分隔符，防止误拆中文译名（如「迈克尔·杰克逊」「泰勒·斯威夫特」）
 * - 正确剥离配对括号内的合作署名，如 `A (feat. B)`、`A [ft. B & C]`、`A（with B）`
 * - 支持 `/`, `\`, `;`, `、`, `|`, `,`, `&`, `+`, `×`, 空白包裹的 `x`/`vs`/`vs.`/`v.s.`/`feat.`/`ft.`/`featuring`/`with`
 */

export const PROTECTED_ARTIST_NAMES = Object.freeze([
  'Crosby, Stills, Nash & Young',
  'Daryl Hall & John Oates',
  'Nick Cave & The Bad Seeds',
  'Bob Marley & The Wailers',
  'Selena Gomez & The Scene',
  'Sly & The Family Stone',
  'Florence + The Machine',
  'Crosby, Stills & Nash',
  'Emerson, Lake & Palmer',
  'Huey Lewis & The News',
  'Blood, Sweat & Tears',
  'Captain & Tennille',
  'Tyler, The Creator',
  'Earth, Wind & Fire',
  'Angus & Julia Stone',
  'Man With A Mission',
  'Simon & Garfunkel',
  'Ashford & Simpson',
  'Belle & Sebastian',
  'Of Monsters & Men',
  'Peter, Paul & Mary',
  'Ike & Tina Turner',
  'Super Junior-D&E',
  'Kool & The Gang',
  'Above & Beyond',
  'Mumford & Sons',
  'Chase & Status',
  'Love & Rockets',
  '10,000 Maniacs',
  'Brooks & Dunn',
  'Mario & Nasty',
  'Mario & Nesty',
  'Sonny & Cher',
  'Tegan & Sara',
  'Hall & Oates',
  'Sam & Dave',
  'She & Him',
  'Lil Nas X',
  'S/mileage',
  'M/A/R/R/S',
  'X Japan',
  'AC/DC',
  'K/DA',
  'f(x)',
  'C&K',
  'D&E',
]);

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

const normalizeKey = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();

const PROTECTED_KEY_SET = new Set(PROTECTED_ARTIST_NAMES.map(normalizeKey));

const BOUNDARY_LEFT = '(?:^|[\\s/\\\\,;、|&+×(\\[])';
const BOUNDARY_RIGHT = '(?=$|[\\s/\\\\,;、|&+×)\\]])';

// 按长度降序编译，避免短名称抢先匹配长名称的子串
const PROTECTED_PATTERNS = [...PROTECTED_ARTIST_NAMES]
  .sort((a, b) => b.length - a.length)
  .map((name) => new RegExp(`(${BOUNDARY_LEFT})(${escapeRegExp(name.normalize('NFKC'))})${BOUNDARY_RIGHT}`, 'giu'));

// 配对括号内起始的合作标注关键字
const BRACKET_COLLAB_PREFIX_RE =
  /^\s*(?:(?:feat\.|ft\.|vs\.|v\.s\.)\s*|(?:feat|ft|featuring|with|vs)\s+)/iu;

function unwrapBracketCollabs(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '(' || ch === '[') {
      const close = ch === '(' ? ')' : ']';
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === ch) depth += 1;
        else if (text[j] === close) depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        const inner = text.slice(i + 1, j - 1);
        const match = BRACKET_COLLAB_PREFIX_RE.exec(inner);
        if (match) {
          const rest = inner.slice(match[0].length);
          out += ` / ${rest} / `;
          i = j;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

// 非括号内的英文合作连接词
const KEYWORD_COLLAB_RE =
  /(?:\s+(?:feat\.|ft\.|vs\.|v\.s\.)\s*|\s+(?:feat|ft|featuring|with|vs|x)\s+)/giu;

// CJK 字符紧贴 feat./ft. 且无前导空格的情况（如 `周杰伦feat.费玉清`）
const CJK_ATTACHED_FEAT_RE =
  /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])(?:feat\.|ft\.)\s*/giu;

// 中置 `+`（两侧均有非空白字符，避免误拆 `A+` 等尾缀）
const INFIX_PLUS_RE = /(?<=\S)\s*\+\s*(?=\S)/gu;

// 高置信与受保护标点分隔符（刻意不包含 `·` 和 `•`，防止误拆中文译名）
const PUNCT_DELIMITER_RE = /[&,;、×\\|]/gu;

export function isProtectedArtistName(rawArtist) {
  if (!rawArtist || typeof rawArtist !== 'string') return false;
  return PROTECTED_KEY_SET.has(normalizeKey(rawArtist));
}

export function parseArtistNames(rawArtist) {
  if (!rawArtist || typeof rawArtist !== 'string') return [];

  const normalized = rawArtist.normalize('NFKC').replace(/\s+/gu, ' ').trim();
  if (!normalized) return [];
  if (PROTECTED_KEY_SET.has(normalized.toLowerCase())) return [normalized];

  // 使用私用区占位符保护白名单组合名称，使其在合唱字符串中也能完整保留
  const protectedTokens = [];
  let working = normalized;
  for (const pattern of PROTECTED_PATTERNS) {
    working = working.replace(pattern, (_match, prefix, token) => {
      const idx = protectedTokens.length;
      protectedTokens.push(token);
      return `${prefix}\uE000${idx}\uE001`;
    });
  }

  working = unwrapBracketCollabs(working)
    .replace(KEYWORD_COLLAB_RE, ' / ')
    .replace(CJK_ATTACHED_FEAT_RE, ' / ')
    .replace(INFIX_PLUS_RE, ' / ')
    .replace(PUNCT_DELIMITER_RE, ' / ');

  const restore = (segment) =>
    segment.replace(/\uE000(\d+)\uE001/gu, (_m, idx) => protectedTokens[Number(idx)] ?? '');

  const parts = working
    .split('/')
    .map((segment) => restore(segment).trim())
    .filter((name) => name.length > 0 && /[\p{L}\p{N}]/u.test(name));

  // 去重并保持原有顺序
  const seen = new Set();
  const result = [];
  for (const name of parts) {
    const key = normalizeKey(name);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(name);
    }
  }
  return result;
}
