import { describe, expect, it } from 'vitest';
import { formatScript } from './format';
import { findBestLine, tokenize } from './match';

const LINES = [
  '大家好，歡迎來到今天的簡報。',
  '這是一個基於 AI 語音辨識的自動提詞器。',
  '當您說話時，系統會自動捕捉您的聲音，',
  '並透過本地端的 Whisper 模型轉換為文字。',
  '謝謝！',
];

describe('tokenize', () => {
  it('splits Han characters and keeps words and numbers whole', () => {
    expect(tokenize('用Whisper模型，花了1,000元 OK')).toEqual(['用', 'whisper', '模', '型', '花', '了', '1000', '元', 'ok']);
  });
});

describe('findBestLine', () => {
  it('follows the line being read', () => {
    expect(findBestLine(LINES, 0, '歡迎來到今天的簡報')).toBe(0);
    expect(findBestLine(LINES, 0, '今天的簡報這是一個基於AI語音')).toBe(1);
    expect(findBestLine(LINES, 1, '本地端的 whisper 模型')).toBe(3);
  });
  it('only looks a few lines ahead', () => {
    expect(findBestLine(LINES, 0, '本地端的 whisper 模型')).toBe(-1);
  });
  it('does not jump on common or unrelated words', () => {
    expect(findBestLine(LINES, 0, '對的')).toBe(-1);
    expect(findBestLine(LINES, 0, '自動')).toBe(-1);
    expect(findBestLine(LINES, 0, '我們先休息五分鐘')).toBe(-1);
  });
  it('reaches very short lines', () => {
    expect(findBestLine(LINES, 3, '模型轉換為文字謝謝')).toBe(4);
  });
  it('prefers the first of repeated lines but can see past them', () => {
    expect(findBestLine(['大家好', '大家好', '大家好', '今天天氣很好'], 0, '大家好')).toBe(0);
    expect(findBestLine(['大家好', '大家好', '大家好', '今天天氣很好'], 0, '今天天氣很')).toBe(3);
  });
});

describe('formatScript', () => {
  it('breaks after sentences and merges short clauses', () => {
    expect(formatScript('你好。今天，我們談 AI，很高興。')).toBe('你好。\n今天，我們談 AI，很高興。');
  });
  it('keeps numbers and pipes intact', () => {
    const text = '我們去年的營收總共成長到了新台幣金額1,000,000元整，A|B 測試也完成了';
    expect(formatScript(text)).toBe('我們去年的營收總共成長到了新台幣金額1,000,000元整，\nA|B 測試也完成了');
  });
  it('keeps closing quotes with the sentence and is idempotent', () => {
    const once = formatScript('他說：「走吧！」然後就離開了……\n\n下一段');
    expect(once).toBe('他說：「走吧！」\n然後就離開了……\n下一段');
    expect(formatScript(once)).toBe(once);
  });
});
