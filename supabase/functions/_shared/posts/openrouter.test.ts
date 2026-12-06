// @vitest-environment node
import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { image, NoCreditsError, outputText, respond, transcribe, type AiConfig } from './openrouter.ts';

const cfg: AiConfig = { apiKey: 'sk-or-test', textModels: ['m1', 'm2'], imageModels: ['img1'], sttModels: ['stt1'] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const answer = (text: string, cost = 0.01) => ({
  status: 'completed',
  model: 'm',
  output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  usage: { cost },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('respond', () => {
  it('falls back to the next model and reads usage.cost', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: { message: 'boom' } }, 500)).mockResolvedValueOnce(json(answer('Пост')));
    vi.stubGlobal('fetch', fetchMock);
    const res = await respond(cfg, { system: 's', user: 'u', tools: true });
    expect(res).toMatchObject({ text: 'Пост', costUsd: 0.01 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://openrouter.ai/api/v1/responses');
    expect(init.headers.Authorization).toBe('Bearer sk-or-test');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('m2');
    expect(body.tools.map((t: { type: string }) => t.type)).toEqual(['openrouter:web_search', 'openrouter:web_fetch']);
    expect(body.max_tool_calls).toBe(8);
  });

  it('treats an error inside HTTP 200 as a failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: { message: 'provider' } })).mockResolvedValueOnce(json(answer('ok')));
    vi.stubGlobal('fetch', fetchMock);
    expect((await respond(cfg, { system: 's', user: 'u' })).text).toBe('ok');
  });

  it('stops on 402 without trying other models', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: { message: 'credits' } }, 402));
    vi.stubGlobal('fetch', fetchMock);
    await expect(respond(cfg, { system: 's', user: 'u' })).rejects.toBeInstanceOf(NoCreditsError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops on a timeout without trying other models', async () => {
    const fetchMock = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(respond(cfg, { system: 's', user: 'u', tools: true })).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not start the next model when the shared budget is spent', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetchMock = vi.fn().mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 120_000); // first model failed slowly
      return json({ error: { message: 'slow failure' } }, 502);
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(respond(cfg, { system: 's', user: 'u', tools: true })).rejects.toThrow('slow failure');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends no tools when tools is off', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(answer('x')));
    vi.stubGlobal('fetch', fetchMock);
    await respond(cfg, { system: 's', user: 'u' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tools).toBeUndefined();
  });
});

describe('outputText', () => {
  it('takes the last message item', () => {
    const payload = {
      output: [
        { type: 'message', content: [{ type: 'output_text', text: 'черновик' }] },
        { type: 'web_search_call' },
        { type: 'message', content: [{ type: 'output_text', text: 'итог' }] },
      ],
    };
    expect(outputText(payload)).toBe('итог');
  });
});

describe('image', () => {
  it('sends 4:5 with references and decodes b64 with its media type', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ data: [{ b64_json: Buffer.from('png').toString('base64'), media_type: 'image/png' }], usage: { cost: 0.13 } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await image(cfg, 'prompt', ['data:image/jpeg;base64,AAA']);
    expect(Buffer.from(res.data).toString()).toBe('png');
    expect(res.mediaType).toBe('image/png');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: 'img1', aspect_ratio: '4:5', resolution: '1K', n: 1 });
    expect(body.input_references).toEqual([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } }]);
  });
});

describe('transcribe', () => {
  it('sends base64 audio with format and language', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ text: ' привет ', usage: { cost: 0.001 } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await transcribe(cfg, new Uint8Array(Buffer.from('ogg')), 'ogg');
    expect(res.text).toBe('привет');
    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: 'stt1',
      language: 'ru',
      input_audio: { data: Buffer.from('ogg').toString('base64'), format: 'ogg' },
    });
  });
});
