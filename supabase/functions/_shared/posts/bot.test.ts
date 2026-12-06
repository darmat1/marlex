// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./access.ts', () => ({
  memberByTelegram: vi.fn(),
  userByTelegram: vi.fn(),
  isSuperadmin: vi.fn(),
  consumeLinkCode: vi.fn(),
  getMember: vi.fn(),
  createInvite: vi.fn(),
  inviteStatus: vi.fn(),
  grantFromTelegram: vi.fn(),
  loginRequest: vi.fn(),
  decideLogin: vi.fn(),
}));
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
    coverUrl: vi.fn((path: string) => `https://cdn/${path}`),
    transcribeVoice: vi.fn(),
    getOwnedPost: vi.fn(),
    postForChat: vi.fn(),
    setTelegramMessages: vi.fn(),
    postByTelegramMessage: vi.fn(),
    postCost: vi.fn(),
  };
});
vi.mock('./telegram.ts', () => ({
  sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
  sendHtml: vi.fn().mockResolvedValue({ message_id: 10 }),
  sendPhoto: vi.fn().mockResolvedValue({ message_id: 11 }),
  sendChatAction: vi.fn(),
  answerCallbackQuery: vi.fn(),
  editMessageText: vi.fn().mockResolvedValue({}),
  downloadFile: vi.fn(),
}));

const envVars: Record<string, string> = {
  SUPABASE_URL: 'https://ref.supabase.co',
  TELEGRAM_WEBHOOK_SECRET: 's',
  TELEGRAM_BOT_TOKEN: '777:abc',
  TELEGRAM_BOT_USERNAME: 'marlextest_bot',
};
const waitUntil = vi.fn();
vi.stubGlobal('Deno', { env: { get: (k: string) => envVars[k] } });
vi.stubGlobal('EdgeRuntime', { waitUntil });

const access = await import('./access.ts');
const service = await import('./service.ts');
const telegram = await import('./telegram.ts');
const { deliverPost, handleBotRequest, handleUpdate, runJob, showCoverInTelegram } = await import('./bot.ts');

const JOB_URL = 'https://ref.supabase.co/functions/v1/posts-bot/job';
const BOT_ID = 777;
const member = { user_id: 'u1', channel: '@test_channel' } as any;
const authorMember = { user_id: 'u2', channel: '@u2_channel' } as any;
const post = { id: '0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00', user_id: 'u1', text: '**Пост**', check_text: null, cover_path: null } as any;
const message = (over: Record<string, unknown> = {}) => ({
  update_id: 1,
  message: { message_id: 5, chat: { id: 100, type: 'private' }, from: { id: 42 }, text: 'тема', ...over },
});
const groupMsg = (over: Record<string, unknown> = {}) =>
  message({ chat: { id: -100, type: 'supergroup' }, from: { id: 42, first_name: 'Иван' }, ...over });
const callback = (data: string, over: Record<string, unknown> = {}) => ({
  update_id: 1,
  callback_query: {
    id: 'cb1',
    from: { id: 42 },
    data,
    message: { message_id: 20, chat: { id: -100, type: 'supergroup' } },
    ...over,
  },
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
  it('ignores group messages without mention', async () => {
    await handleUpdate(message({ chat: { id: -100, type: 'group' } }) as any);
    expect(access.memberByTelegram).not.toHaveBeenCalled();
    expect(telegram.sendMessage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses strangers', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(null);
    await handleUpdate(message() as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Нет доступа. Попроси админа выдать доступ.');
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

  it('queues a post job for a group mention from a member', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(groupMsg({ text: '@marlextest_bot тема' }) as any);
    expect(queued()).toEqual([{ url: JOB_URL, secret: 's', job: { kind: 'post', userId: 'u1', chatId: -100, request: 'тема' } }]);
  });

  it('queues an edit under the author userId when replying to another member post in a group', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post: { ...post, user_id: 'u2' }, kind: 'post' });
    vi.mocked(access.getMember).mockResolvedValue({ ...member, user_id: 'u2' });
    await handleUpdate(groupMsg({ text: 'короче', reply_to_message: { message_id: 10, from: { id: BOT_ID } } }) as any);
    expect(queued()[0].job).toEqual({ kind: 'edit', userId: 'u2', chatId: -100, postId: post.id, instruction: 'короче' });
  });

  it('refuses to edit a post whose author is no longer a member', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post: { ...post, user_id: 'u2' }, kind: 'post' });
    vi.mocked(access.getMember).mockResolvedValue(null);
    await handleUpdate(groupMsg({ text: 'короче', reply_to_message: { message_id: 10, from: { id: BOT_ID } } }) as any);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(telegram.sendMessage).toHaveBeenCalledWith(-100, 'Автор поста больше не участник.');
  });

  it('uses a quoted message in a group as material for a new post', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue(null);
    const quote = { message_id: 7, from: { id: 42 }, text: 'Стартап X привлёк $5 млн' };
    await handleUpdate(groupMsg({ text: '@marlextest_bot акцент на цифрах', reply_to_message: quote }) as any);
    expect(queued()[0].job).toEqual({
      kind: 'post',
      userId: 'u1',
      chatId: -100,
      request: 'Material from the chat (a quoted message):\n"""\nСтартап X привлёк $5 млн\n"""\n\nTask: акцент на цифрах',
    });
  });

  it('writes from the quote alone when the bot is only mentioned', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue(null);
    const quote = { message_id: 7, from: { id: 5 }, caption: 'https://techcrunch.com/x' };
    await handleUpdate(groupMsg({ text: '@marlextest_bot', reply_to_message: quote }) as any);
    expect(queued()[0].job.request).toContain('https://techcrunch.com/x');
    expect(queued()[0].job.request).toContain('Task: Write a post based on this material.');
  });

  it('uses a quoted message in a private chat too', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue(null);
    await handleUpdate(message({ text: 'коротко', reply_to_message: { message_id: 3, from: { id: 42 }, text: 'новость' } }) as any);
    expect(queued()[0].job.request).toContain('новость');
  });

  it('does not quote the bot own non-post messages', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue(null);
    await handleUpdate(
      groupMsg({ text: '@marlextest_bot тема', reply_to_message: { message_id: 9, from: { id: BOT_ID }, text: 'Пишу пост, это до 2 минут…' } }) as any,
    );
    expect(queued()[0].job).toEqual({ kind: 'post', userId: 'u1', chatId: -100, request: 'тема' });
  });

  it('ignores replies to the bot service messages in a group unless the bot is mentioned', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(access.inviteStatus).mockResolvedValue(null);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue(null);
    await handleUpdate(groupMsg({ text: 'стой', reply_to_message: { message_id: 9, from: { id: BOT_ID }, text: 'Пишу пост, это до 2 минут…' } }) as any);
    expect(queued()).toEqual([]);
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('adds the post cost under «Проверка»', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue({ ...post, check_text: 'факт — ссылка', cover_path: 'x.png' });
    vi.mocked(service.postCost).mockResolvedValue({ usd: 0.314, unpriced: 0 });
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    const texts = vi.mocked(telegram.sendHtml).mock.calls.map((c) => c[1]);
    expect(texts.some((t) => t.includes('Проверка') && t.includes('💰 Всего за пост: $0,31'))).toBe(true);
  });

  it('puts the cover into the post message and updates the cost under «Проверка»', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.getOwnedPost).mockResolvedValue(post);
    vi.mocked(service.makeCover).mockResolvedValue({
      ...post,
      check_text: 'Проверка (не для публикации):\n- факт',
      cover_path: 'c.png',
      tg_chat_id: 100,
      tg_post_message_id: 10,
    });
    vi.mocked(service.postCost).mockResolvedValue({ usd: 0.21, unpriced: 0 });
    await runJob({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id, costMessageId: 12 });
    expect(telegram.editMessageText).toHaveBeenCalledWith(
      100,
      10,
      expect.stringContaining('Пост'),
      expect.objectContaining({
        parse_mode: 'HTML',
        link_preview_options: { url: 'https://cdn/c.png', prefer_large_media: true, show_above_text: true },
      }),
    );
    const costEdit = vi.mocked(telegram.editMessageText).mock.calls.find((c) => c[1] === 12)!;
    expect(costEdit[2]).toContain('💰 Всего за пост: $0,21');
    expect(JSON.stringify(costEdit[3])).toContain(`cov:${post.id}`); // an edit without reply_markup drops the buttons
    expect(costEdit[2].match(/Проверка/g)).toHaveLength(1);
    expect(telegram.sendPhoto).not.toHaveBeenCalled();
  });

  it('writes the «Проверка» heading once', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue({ ...post, check_text: 'Проверка (не для публикации):\n- факт' });
    vi.mocked(service.postCost).mockResolvedValue({ usd: 0.06, unpriced: 0 });
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    const check = vi.mocked(telegram.sendHtml).mock.calls[1][1];
    expect(check.match(/Проверка/g)).toHaveLength(1);
  });

  it('puts the running total on the cover caption', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.getOwnedPost).mockResolvedValue(post);
    vi.mocked(service.makeCover).mockResolvedValue({ ...post, cover_path: 'c.png' });
    vi.mocked(service.postCost).mockResolvedValue({ usd: 0.45, unpriced: 0 });
    await runJob({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id });
    expect(vi.mocked(telegram.sendPhoto).mock.calls[0][2]).toMatchObject({ caption: '💰 Всего за пост: $0,45' });
  });

  it('still delivers when the cost lookup fails', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue({ ...post, check_text: 'факт', cover_path: 'x.png' });
    vi.mocked(service.postCost).mockRejectedValue(new Error('db down'));
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(vi.mocked(telegram.sendHtml).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('ignores /start addressed to the bot in a group', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(groupMsg({ text: '/start@marlextest_bot' }) as any);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('sends an invite and saves it when a superadmin asks for access in a group', async () => {
    vi.mocked(access.userByTelegram).mockResolvedValue({ id: 'u1', email: 'admin@example.com', name: 'Admin' });
    vi.mocked(access.isSuperadmin).mockReturnValue(true);
    await handleUpdate(groupMsg({ text: '@marlextest_bot выдай доступ' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(
      -100,
      'Чтобы получить доступ к Marlex, ответьте на это сообщение: имя и email. Например: Мария Ши, maria@example.com',
    );
    expect(access.createInvite).toHaveBeenCalledWith(-100, 1, 'u1');
  });

  it('refuses non-superadmins asking to grant access in a group', async () => {
    vi.mocked(access.userByTelegram).mockResolvedValue({ id: 'u1', email: 'user@example.com', name: 'User' });
    vi.mocked(access.isSuperadmin).mockReturnValue(false);
    await handleUpdate(groupMsg({ text: '@marlextest_bot выдай доступ' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(-100, 'Выдавать доступ может только админ.');
    expect(access.createInvite).not.toHaveBeenCalled();
  });

  it('tells private callers that access invites work in groups', async () => {
    await handleUpdate(message({ text: 'выдай доступ' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Это делается в группе: отметь меня там.');
  });

  it('grants access on reply to an active invite and replies with instructions', async () => {
    vi.mocked(access.inviteStatus).mockResolvedValue('active');
    vi.mocked(access.grantFromTelegram).mockResolvedValue({ kind: 'created', name: 'Мария Ши' });
    await handleUpdate(
      groupMsg({
        message_id: 9,
        from: { id: 55, first_name: 'Мария' },
        text: 'Мария Ши, maria@example.com',
        reply_to_message: { message_id: 1, from: { id: BOT_ID } },
      }) as any,
    );
    expect(access.grantFromTelegram).toHaveBeenCalledWith(55, 'Мария Ши', 'maria@example.com');
    expect(telegram.sendMessage).toHaveBeenCalledWith(
      -100,
      expect.stringContaining('https://t.me/marlextest_bot?start=hi'),
      { reply_parameters: { message_id: 9 } },
    );
  });

  it('handles missing email and expired invites on invite replies', async () => {
    vi.mocked(access.inviteStatus).mockResolvedValueOnce('active').mockResolvedValueOnce('expired');
    await handleUpdate(
      groupMsg({
        message_id: 9,
        from: { id: 55 },
        text: 'Мария Ши',
        reply_to_message: { message_id: 1, from: { id: BOT_ID } },
      }) as any,
    );
    expect(vi.mocked(telegram.sendMessage).mock.calls[0][1]).toContain('Не вижу email');
    await handleUpdate(
      groupMsg({
        message_id: 10,
        from: { id: 55 },
        text: 'Мария Ши, maria@example.com',
        reply_to_message: { message_id: 1, from: { id: BOT_ID } },
      }) as any,
    );
    expect(vi.mocked(telegram.sendMessage).mock.calls[1][1]).toContain('Приглашение устарело');
    expect(access.grantFromTelegram).not.toHaveBeenCalled();
  });

  it('no longer runs a paid factcheck from old buttons', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(callback(`fc:${post.id}`) as any);
    expect(queued()).toEqual([]);
    expect(vi.mocked(telegram.answerCallbackQuery).mock.calls[0][1]).toContain('MCP');
  });

  it('publishes to the post author channel on group ok callback', async () => {
    const u2Post = { ...post, user_id: 'u2' };
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postForChat).mockResolvedValue(u2Post);
    vi.mocked(access.getMember).mockResolvedValue(authorMember);
    vi.mocked(service.publish).mockResolvedValue({ messageId: 99, url: 'https://t.me/u2_channel/99' });
    await handleUpdate(callback(`ok:${post.id}`) as any);
    expect(service.publish).toHaveBeenCalledWith(authorMember, u2Post);
    expect(telegram.editMessageText).toHaveBeenCalledWith(-100, 20, 'Опубликовано: https://t.me/u2_channel/99');
  });

  it('handles private /start login_<code> for pending and expired requests', async () => {
    const code = '0123456789abcdef0123';
    vi.mocked(access.loginRequest)
      .mockResolvedValueOnce({ status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() })
      .mockResolvedValueOnce({ status: 'pending', expires_at: new Date(Date.now() - 1000).toISOString() });
    vi.mocked(access.userByTelegram).mockResolvedValue({ id: 'u1', email: 'u1@example.com', name: 'Мария' });
    await handleUpdate(message({ text: `/start login_${code}` }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Войти на сайт Marlex как Мария?\nНажми «Войти», только если ты сам сейчас начал вход на сайте.', {
      reply_markup: {
        inline_keyboard: [[{ text: '✅ Войти', callback_data: `lok:${code}` }, { text: '🚫 Это не я', callback_data: `lno:${code}` }]],
      },
    });
    await handleUpdate(message({ text: `/start login_${code}` }) as any);
    expect(vi.mocked(telegram.sendMessage).mock.calls[1][1]).toContain('Ссылка для входа устарела');
  });

  it('handles lok/lno login callbacks and expired decisions', async () => {
    const code = '0123456789abcdef0123';
    vi.mocked(access.userByTelegram).mockResolvedValue({ id: 'u1', email: 'u1@example.com', name: 'Мария' });
    vi.mocked(access.decideLogin).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await handleUpdate(callback(`lok:${code}`, { message: { message_id: 20, chat: { id: 100, type: 'private' } } }) as any);
    expect(access.decideLogin).toHaveBeenCalledWith(code, 'u1', true);
    expect(telegram.editMessageText).toHaveBeenCalledWith(100, 20, 'Вход подтверждён, вернись на сайт.');
    await handleUpdate(callback(`lno:${code}`, { message: { message_id: 20, chat: { id: 100, type: 'private' } } }) as any);
    expect(access.decideLogin).toHaveBeenCalledWith(code, 'u1', false);
    expect(telegram.editMessageText).toHaveBeenCalledWith(100, 20, 'Вход отклонён.');
    await handleUpdate(callback(`lok:${code}`, { message: { message_id: 20, chat: { id: 100, type: 'private' } } }) as any);
    expect(vi.mocked(telegram.editMessageText).mock.calls[2][2]).toContain('Ссылка для входа устарела');
  });

  it('reports unlinked Telegram on /start login_<code>', async () => {
    const code = '0123456789abcdef0123';
    vi.mocked(access.loginRequest).mockResolvedValue({ status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() });
    vi.mocked(access.userByTelegram).mockResolvedValue(null);
    await handleUpdate(message({ text: `/start login_${code}` }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Этот Telegram не привязан к учётной записи Marlex.');
  });

  it('asks confirmation for the author channel on group pub callback', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postForChat).mockResolvedValue({ ...post, user_id: 'u2' });
    vi.mocked(access.getMember).mockResolvedValue(authorMember);
    await handleUpdate(callback(`pub:${post.id}`) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(-100, 'Опубликовать в @u2_channel?', {
      reply_markup: { inline_keyboard: [[{ text: 'Да', callback_data: `ok:${post.id}` }, { text: 'Отмена', callback_data: 'no:' }]] },
    });
  });

  it('reports forbidden or already taken emails on invite replies', async () => {
    vi.mocked(access.inviteStatus).mockResolvedValue('active');
    vi.mocked(access.grantFromTelegram).mockResolvedValueOnce({ kind: 'email_forbidden' }).mockResolvedValueOnce({ kind: 'email_taken' });
    await handleUpdate(
      groupMsg({ message_id: 9, from: { id: 55 }, text: 'Admin, admin@example.com', reply_to_message: { message_id: 1, from: { id: BOT_ID } } }) as any,
    );
    expect(telegram.sendMessage).toHaveBeenCalledWith(-100, 'Этот email нельзя использовать.', { reply_parameters: { message_id: 9 } });
    await handleUpdate(
      groupMsg({ message_id: 10, from: { id: 55 }, text: 'User, u@example.com', reply_to_message: { message_id: 1, from: { id: BOT_ID } } }) as any,
    );
    expect(vi.mocked(telegram.sendMessage).mock.calls[1][1]).toContain('Этот email уже зарегистрирован.');
  });

  it('refuses non-members addressing the bot in a group', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(null);
    await handleUpdate(groupMsg({ text: '@marlextest_bot тема' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(-100, 'Нет доступа. Попроси админа выдать доступ.');
  });

  it('greets members by name and turns away non-members on /start hi', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValueOnce(member).mockResolvedValueOnce(null);
    vi.mocked(access.userByTelegram).mockResolvedValueOnce({ id: 'u1', email: 'u1@example.com', name: 'Мария' });
    await handleUpdate(message({ text: '/start hi' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Привет, Мария! Пришли тему текстом или голосом. темы — подборка свежих новостей.');
    await handleUpdate(message({ text: '/start hi' }) as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Привет! Доступ выдаёт администратор.');
  });
});

describe('runJob', () => {
  it('writes the post and leaves the paid cover to a button', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue(post);
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(service.writePost).toHaveBeenCalledWith(member, 'тема', 'telegram');
    expect(service.setTelegramMessages).toHaveBeenCalledWith(post.id, { tg_chat_id: 100, tg_post_message_id: 10 });
    expect(queued()).toEqual([]);
    const [postCall, infoCall] = vi.mocked(telegram.sendHtml).mock.calls;
    expect(postCall[2]).not.toHaveProperty('reply_markup'); // the post looks as it will in the channel
    expect(JSON.stringify(infoCall[2].reply_markup)).toContain(`cov:${post.id}`);
  });

  it('draws the cover from the button and refreshes the cost in that message', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postForChat).mockResolvedValue({ ...post, tg_post_message_id: 19 });
    await handleUpdate(callback(`cov:${post.id}`) as any);
    expect(queued()[0].job).toEqual({ kind: 'cover', userId: 'u1', chatId: -100, postId: post.id, costMessageId: 20 });
  });

  it('offers a redraw when the cover fails and does not blame the balance for in-flight limits', async () => {
    const { NoCreditsError } = await import('./openrouter.ts');
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.getOwnedPost).mockResolvedValue(post);
    vi.mocked(service.makeCover).mockRejectedValue(
      new NoCreditsError('This request would exceed your available credits given your current in-flight requests. Retry after in-flight requests settle, or add credits.'),
    );
    await runJob({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id });
    const [, text, extra] = vi.mocked(telegram.sendMessage).mock.calls.at(-1)!;
    expect(text).toMatch(/^Обложка: .*несколько запросов/);
    expect(extra).toEqual({ reply_markup: { inline_keyboard: [[{ text: '🔄 Перерисовать', callback_data: `cov:${post.id}` }]] } });
  });

  it('explains a timeout', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(vi.mocked(telegram.sendMessage).mock.calls.at(-1)?.[1]).toContain('Не успел');
  });

  it('shares a post delivered to a group with all members', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue(post);
    await runJob({ kind: 'post', userId: 'u1', chatId: -100, request: 'тема' });
    expect(service.setTelegramMessages).toHaveBeenCalledWith(post.id, { tg_chat_id: -100, tg_post_message_id: 10, shared_chat_id: -100 });
  });
});

describe('deliverPost', () => {
  it('a preview leaves the post bound to the chat it lives in', async () => {
    await deliverPost(42, { ...post, tg_chat_id: -100, tg_post_message_id: 7 }, false);
    expect(telegram.sendHtml).toHaveBeenCalledWith(42, expect.any(String), expect.anything());
    expect(service.setTelegramMessages).not.toHaveBeenCalled();
  });
});

describe('showCoverInTelegram', () => {
  it('puts the cover into the post message the bot delivered', async () => {
    const shown = await showCoverInTelegram({ ...post, tg_chat_id: -100, tg_post_message_id: 10, cover_path: 'p/1.png' });
    expect(shown).toBe(true);
    expect(telegram.editMessageText).toHaveBeenCalledWith(
      -100,
      10,
      expect.any(String),
      expect.objectContaining({ link_preview_options: expect.objectContaining({ url: 'https://cdn/p/1.png' }) }),
    );
    expect(await showCoverInTelegram({ ...post, tg_post_message_id: null, cover_path: 'p/1.png' })).toBe(false);
  });
});
