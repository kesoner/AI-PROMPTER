/** 每行字數上限 (不含空白) */
const MAX_LINE_LENGTH = 26;

const CLOSERS = '[」”’）)\\]}]*';
// 子句結尾：標點 (數字中的逗號除外，如 1,000) 或刪節號，加上可選的右側括號/引號
const CLAUSE_END = new RegExp(`(?:(?:[。！？；!?;，、]|,(?!\\d))+${CLOSERS}|\\.{3,}|…+)`, 'g');
// 句子的絕對終點
const STRONG_END = new RegExp(`(?:[。！？；!?;]+${CLOSERS}|\\.{3,}|…+)\\s*$`);

const visibleLength = (text: string) => text.replace(/\s/g, '').length;

function splitClauses(paragraph: string): string[] {
  const clauses: string[] = [];
  let start = 0;
  for (const match of paragraph.matchAll(CLAUSE_END)) {
    const end = match.index + match[0].length;
    clauses.push(paragraph.slice(start, end));
    start = end;
  }
  clauses.push(paragraph.slice(start));
  return clauses.filter((c) => c.trim() !== '');
}

/** 依標點與字數將講稿斷成適合提詞的短句，並保留原本的換行。 */
export function formatScript(script: string): string {
  const lines: string[] = [];
  for (const paragraph of script.split(/\n+/)) {
    let current = '';
    for (const clause of splitClauses(paragraph)) {
      const fits = visibleLength(current) + visibleLength(clause) <= MAX_LINE_LENGTH;
      if (current && (STRONG_END.test(current) || !fits)) {
        lines.push(current.trim());
        current = clause;
      } else {
        current += clause;
      }
    }
    if (current.trim()) lines.push(current.trim());
  }
  return lines.join('\n');
}
