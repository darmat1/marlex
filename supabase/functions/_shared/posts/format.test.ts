// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  channelPostUrl,
  choosePublishMode,
  chunks,
  cleanLinks,
  cleanUrl,
  firstLine,
  htmlToPlain,
  isUuid,
  normalizePost,
  parseModelList,
  parseTopics,
  splitPost,
  toTelegramHtml,
  unfence,
  visibleLength,
  costLine,
  usd,
} from './format.ts';

describe('cleanUrl', () => {
  it('drops utm and other tracking params', () => {
    expect(cleanUrl('https://techcrunch.com/a/?utm_source=chatgpt.com')).toBe('https://techcrunch.com/a/');
    expect(cleanUrl('https://x.com/p?id=5&utm_medium=x&fbclid=1')).toBe('https://x.com/p?id=5');
  });
  it('leaves clean and invalid urls untouched', () => {
    expect(cleanUrl('https://embo.com/company')).toBe('https://embo.com/company');
    expect(cleanUrl('not a url')).toBe('not a url');
  });
});

describe('cleanLinks', () => {
  it('cleans urls in text and markdown links, keeps trailing punctuation', () => {
    expect(cleanLinks('См. https://a.com/x?utm_source=chatgpt.com.')).toBe('См. https://a.com/x.');
    expect(cleanLinks('[TechCrunch](https://tc.com/a?utm_source=chatgpt.com)')).toBe('[TechCrunch](https://tc.com/a)');
  });
});

describe('splitPost', () => {
  it('separates the check block after ---', () => {
    const raw = '**Заголовок**\n\nТекст.\n\n---\nПроверка (не для публикации):\n$5 млн — https://a.com — подтверждено';
    expect(splitPost(raw)).toEqual({
      text: '**Заголовок**\n\nТекст.',
      check: 'Проверка (не для публикации):\n$5 млн — https://a.com — подтверждено',
    });
  });
  it('accepts a bold heading after the separator', () => {
    expect(splitPost('Текст\n\n---\n\n**Проверка**\nстрока')).toEqual({ text: 'Текст', check: '**Проверка**\nстрока' });
  });
  it('does not split on a sentence that starts with the word', () => {
    expect(splitPost('**Пост**\n\nПроверка показала, что всё верно.')).toEqual({
      text: '**Пост**\n\nПроверка показала, что всё верно.',
      check: null,
    });
  });
});

describe('unfence / normalizePost', () => {
  it('turns fenced source links into plain lines and strips utm', () => {
    expect(unfence('Источник:\n```\nhttps://a.com/x\n```')).toBe('Источник:\nhttps://a.com/x');
    const raw = '**Т**\n\nИсточник:\n```\nhttps://a.com/x?utm_source=chatgpt.com\n```\n---\nПроверка (не для публикации):\nок — https://b.com/?utm_source=x';
    expect(normalizePost(raw)).toEqual({
      text: '**Т**\n\nИсточник:\nhttps://a.com/x',
      check: 'Проверка (не для публикации):\nок — https://b.com/',
    });
  });
});

describe('toTelegramHtml / htmlToPlain / visibleLength', () => {
  it('escapes html and converts bold, links and headings', () => {
    expect(toTelegramHtml('**Заголовок** & <b>\n[TC](https://a.com/?a=1&b=2)\n## Итог')).toBe(
      '<b>Заголовок</b> &amp; &lt;b&gt;\n<a href="https://a.com/?a=1&amp;b=2">TC</a>\n<b>Итог</b>',
    );
  });
  it('round-trips to plain text and counts visible characters', () => {
    expect(htmlToPlain('<b>A</b> &amp; &lt;x&gt;')).toBe('A & <x>');
    expect(visibleLength('**Ab** [c](https://x.com)')).toBe(4);
  });
});

describe('parseTopics', () => {
  it('reads bold numbered titles only', () => {
    const text = '**1. Expedia покупает Kiwi.com** · 3 дек · высокий\nСуть: ...\n**2. Тема два**\nСильнейшие темы дня: 1 и 2';
    expect(parseTopics(text)).toEqual([
      { n: 1, title: 'Expedia покупает Kiwi.com' },
      { n: 2, title: 'Тема два' },
    ]);
  });
});

describe('choosePublishMode', () => {
  it('uses a photo caption up to 1024 visible chars, text with cover preview above', () => {
    expect(choosePublishMode(1024, true)).toBe('photo');
    expect(choosePublishMode(1025, true)).toBe('text_with_cover');
    expect(choosePublishMode(500, false)).toBe('text');
  });
});

describe('chunks', () => {
  it('splits on paragraph boundaries and hard-splits huge paragraphs', () => {
    expect(chunks('aa\n\nbb\n\ncc', 6)).toEqual(['aa\n\nbb', 'cc']);
    expect(chunks('abcdefgh', 3)).toEqual(['abc', 'def', 'gh']);
  });
});

describe('small helpers', () => {
  it('channelPostUrl', () => {
    expect(channelPostUrl('@maryshirokova', 140)).toBe('https://t.me/maryshirokova/140');
    expect(channelPostUrl('-100123456', 5)).toBeNull();
  });
  it('parseModelList', () => {
    expect(parseModelList('anthropic/claude-sonnet-5.5, openai/gpt-6.1-terra\n')).toBe(
      'anthropic/claude-sonnet-5.5,openai/gpt-6.1-terra',
    );
    expect(parseModelList('  ')).toBeNull();
    expect(() => parseModelList('bad model')).toThrow('Неверный id модели: bad');
  });
  it('firstLine and isUuid', () => {
    expect(firstLine('\n**🚨 Заголовок**\nтекст')).toBe('🚨 Заголовок');
    expect(isUuid('0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00')).toBe(true);
    expect(isUuid('1; drop table')).toBe(false);
  });
});

describe('usd and costLine', () => {
  it('formats dollars with a comma', () => expect(usd(0.314)).toBe('$0,31'));
  it('under a cent', () => expect(usd(0.003)).toBe('<$0,01'));
  it('cost line', () => expect(costLine({ usd: 0.45, unpriced: 0 })).toBe('💰 Всего за пост: $0,45'));
  it('mentions calls without a price', () => expect(costLine({ usd: 0.3, unpriced: 1 })).toBe('💰 Всего за пост: $0,30 (и 1 выз. без цены)'));
});
