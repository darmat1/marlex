// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isChatMember, sendHtml, tg } from './telegram.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeAll(() => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'TELEGRAM_BOT_TOKEN' ? 'T' : undefined) } });
});
afterEach(() => vi.unstubAllGlobals());

describe('tg', () => {
  it('retries on 429 and returns the result', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 0 } }, 429))
      .mockResolvedValueOnce(json({ ok: true, result: { message_id: 7 } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await tg('sendMessage', { chat_id: 1, text: 'x' })).toEqual({ message_id: 7 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.telegram.org/botT/sendMessage');
  });

  it('does not retry on 400', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: false, description: 'Bad Request: chat not found' }, 400));
    vi.stubGlobal('fetch', fetchMock);
    await expect(tg('sendMessage', {})).rejects.toThrow('chat not found');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('sendHtml', () => {
  it('falls back to plain text when Telegram cannot parse entities', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: false, description: "Bad Request: can't parse entities" }, 400))
      .mockResolvedValueOnce(json({ ok: true, result: { message_id: 3 } }));
    vi.stubGlobal('fetch', fetchMock);
    await sendHtml(1, '<b>A</b> &amp; B');
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second.text).toBe('A & B');
    expect(second.parse_mode).toBeUndefined();
  });
});

describe('isChatMember', () => {
  it('is true only for someone in the group now, and false when Telegram cannot tell', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const answers = [
      json({ ok: true, result: { status: 'member' } }),
      json({ ok: true, result: { status: 'creator' } }),
      json({ ok: true, result: { status: 'restricted', is_member: true } }),
      json({ ok: true, result: { status: 'left' } }),
      json({ ok: true, result: { status: 'restricted', is_member: false } }),
      json({ ok: false, description: 'Bad Request: chat not found' }, 400),
    ];
    const fetchMock = vi.fn(async () => answers.shift()!);
    vi.stubGlobal('fetch', fetchMock);
    const results = [];
    for (let i = 0; i < 6; i++) results.push(await isChatMember(-100, 42));
    expect(results).toEqual([true, true, true, false, false, false]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ chat_id: -100, user_id: 42 });
  });
});
