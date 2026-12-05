// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./access.ts', () => ({ memberByTelegram: vi.fn(), consumeLinkCode: vi.fn(), getMember: vi.fn() }));
vi.mock('./service.ts', () => {
  class UserError extends Error {
    constructor(message: string, readonly status = 400) {
      super(message);
    }
  }
  return {
    UserError,
    writePost: vi.fn(),
    editPost: vi.fn(),
    topicPost: vi.fn(),
    findTopics: vi.fn(),
    factcheck: vi.fn(),
    publish: vi.fn(),
    makeCover: vi.fn(),
    coverFile: vi.fn(),
    transcribeVoice: vi.fn(),
    getOwnedPost: vi.fn(),
    setTelegramMessages: vi.fn(),
    postByTelegramMessage: vi.fn(),
  };
});
vi.mock('./telegram.ts', () => ({
  sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
  sendHtml: vi.fn().mockResolvedValue({ message_id: 10 }),
  sendPhoto: vi.fn().mockResolvedValue({ message_id: 11 }),
  sendChatAction: vi.fn(),
  answerCallbackQuery: vi.fn(),
  editMessageText: vi.fn(),
  downloadFile: vi.fn(),
}));

const envVars: Record<string, string> = { SUPABASE_URL: 'https://ref.supabase.co', TELEGRAM_WEBHOOK_SECRET: 's' };
const waitUntil = vi.fn();
vi.stubGlobal('Deno', { env: { get: (k: string) => envVars[k] } });
vi.stubGlobal('EdgeRuntime', { waitUntil });

const access = await import('./access.ts');
const service = await import('./service.ts');
const telegram = await import('./telegram.ts');
const { handleBotRequest, handleUpdate, runJob } = await import('./bot.ts');

const JOB_URL = 'https://ref.supabase.co/functions/v1/posts-bot/job';
const member = { user_id: 'u1', channel: '@test_channel' } as any;
const post = { id: '0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00', user_id: 'u1', text: '**Пост**', check_text: null, cover_path: null } as any;
const message = (over: Record<string, unknown> = {}) => ({
  update_id: 1,
  message: { message_id: 5, chat: { id: 100, type: 'private' }, from: { id: 42 }, text: 'тема', ...over },
});
const fetchMock = vi.fn();
const queued = () => fetchMock.mock.calls.map(([url, init]) => ({ url, secret: init.headers['X-Telegram-Bot-Api-Secret-Token'], job: JSON.parse(init.body) }));

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch', fetchMock);
});

describe('handleBotRequest', () => {
  const request = (secret?: string) =>
    new Request('https://ref.supabase.co/posts-bot', {
      method: 'POST',
      headers: secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {},
      body: JSON.stringify({ update_id: 1 }),
    });
  it('rejects a missing or wrong secret', async () => {
    expect((await handleBotRequest(request())).status).toBe(401);
    expect((await handleBotRequest(request('nope'))).status).toBe(401);
    expect(waitUntil).not.toHaveBeenCalled();
  });
  it('answers at once and works in the background', async () => {
    expect((await handleBotRequest(request('s'))).status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });
});

describe('handleUpdate', () => {
  it('ignores groups', async () => {
    await handleUpdate(message({ chat: { id: 1, type: 'group' } }) as any);
    expect(access.memberByTelegram).not.toHaveBeenCalled();
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('refuses strangers', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(null);
    await handleUpdate(message() as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Нет доступа.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('links with a live code and reports an expired one', async () => {
    vi.mocked(access.consumeLinkCode).mockResolvedValueOnce('ok').mockResolvedValueOnce('expired');
    await handleUpdate(message({ text: '/start abc' }) as any);
    expect(access.consumeLinkCode).toHaveBeenCalledWith('abc', 42);
    expect(vi.mocked(telegram.sendMessage).mock.calls[0][1]).toContain('Готово');
    await handleUpdate(message({ text: '/start old' }) as any);
    expect(vi.mocked(telegram.sendMessage).mock.calls[1][1]).toContain('устарела');
  });

  it('queues a post job for a text message', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(message() as any);
    expect(queued()).toEqual([{ url: JOB_URL, secret: 's', job: { kind: 'post', userId: 'u1', chatId: 100, request: 'тема' } }]);
  });

  it('queues an edit for a reply to the post', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post, kind: 'post' });
    await handleUpdate(message({ text: 'короче', reply_to_message: { message_id: 10 } }) as any);
    expect(queued()[0].job).toEqual({ kind: 'edit', userId: 'u1', chatId: 100, postId: post.id, instruction: 'короче' });
  });

  it('queues a redraw for a reply to the cover', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post, kind: 'cover' });
    await handleUpdate(message({ text: 'фон темнее', reply_to_message: { message_id: 11 } }) as any);
    expect(queued()[0].job).toEqual({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id, instruction: 'фон темнее' });
  });

  it('transcribes voice, echoes it and queues the post', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(telegram.downloadFile).mockResolvedValue(new Uint8Array([1, 2]));
    vi.mocked(service.transcribeVoice).mockResolvedValue('тема голосом');
    await handleUpdate(message({ text: undefined, voice: { file_id: 'f', duration: 30, mime_type: 'audio/ogg' } }) as any);
    expect(service.transcribeVoice).toHaveBeenCalledWith(member, new Uint8Array([1, 2]), 'ogg');
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, '🎙 тема голосом');
    expect(queued()[0].job).toEqual({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема голосом' });
  });

  it('rejects voice longer than 10 minutes without downloading', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(message({ text: undefined, voice: { file_id: 'f', duration: 601 } }) as any);
    expect(telegram.downloadFile).not.toHaveBeenCalled();
    expect(vi.mocked(telegram.sendMessage).mock.calls.at(-1)?.[1]).toContain('до 10 минут');
  });
});

describe('runJob', () => {
  it('writes the post, sends it and queues the cover', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue(post);
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(service.writePost).toHaveBeenCalledWith(member, 'тема', 'telegram');
    expect(telegram.sendHtml).toHaveBeenCalled();
    expect(service.setTelegramMessages).toHaveBeenCalledWith(post.id, { tg_chat_id: 100, tg_post_message_id: 10 });
    expect(queued()[0].job).toEqual({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id });
  });

  it('explains a timeout', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(vi.mocked(telegram.sendMessage).mock.calls.at(-1)?.[1]).toContain('Не успел');
  });
});
