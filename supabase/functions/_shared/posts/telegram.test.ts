// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sendHtml, tg } from './telegram.ts';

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
