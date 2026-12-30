/** 一次比對取用的最近詞數 */
const RECENT_TOKENS = 8;
/** 搜尋範圍內至少包含幾個「內容不重複」的段落 */
const DISTINCT_LINES = 3;
const MIN_SCORE = 0.3;

/** 切成比對單位：每個中文字、每個英文單字或數字各算一個，忽略標點與大小寫。 */
export function tokenize(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/(\d)[,，](?=\d)/g, '$1')
      .match(/\p{Script=Han}|[\p{L}\p{N}]+?(?=\p{Script=Han}|[^\p{L}\p{N}]|$)/gu) ?? []
  );
}

const toBigrams = (tokens: string[]) => tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`);

/**
 * 從 startIndex 往後的幾個段落中，找出最符合辨識文字的一段。
 * 找不到夠可信的結果時回傳 -1。
 */
export function findBestLine(lines: string[], startIndex: number, recognized: string): number {
  const recent = tokenize(recognized).slice(-RECENT_TOKENS);
  if (recent.length < 2) return -1;
  const recentBigrams = toBigrams(recent);
  const recentKey = ` ${recent.join(' ')}`;

  let best = -1;
  let bestScore = MIN_SCORE;
  const seen = new Set<string>();

  for (let i = startIndex; i < lines.length && seen.size < DISTINCT_LINES; i++) {
    const tokens = tokenize(lines[i]);
    const key = tokens.join(' ');
    // 重複的段落由較前面的優先
    if (tokens.length === 0 || seen.has(key)) continue;
    seen.add(key);

    const lineBigrams = new Set(toBigrams(tokens));
    const matches = recentBigrams.filter((b) => lineBigrams.has(b)).length;
    // 剛好唸完一整個短段落 (如「謝謝大家」) 時視為完全符合
    const justFinished = tokens.length >= 2 && recentKey.endsWith(` ${key}`);
    // 往後跳至少要有兩組連續詞符合，避免因常見詞誤跳
    if (!justFinished && i !== startIndex && matches < 2) continue;

    const score = justFinished ? 1 : matches / recentBigrams.length;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best;
}
