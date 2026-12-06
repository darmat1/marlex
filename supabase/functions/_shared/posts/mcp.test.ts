// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Post } from './service.ts';

vi.stubGlobal('Deno', { env: { get: (k: string) => (({ POSTS_TEAM_CHAT_ID: '-100' }) as Record<string, string>)[k] } });
vi.mock('./access.ts', () => ({ getMember: vi.fn(), telegramIdOf: vi.fn() }));
vi.mock('./bot.ts', () => ({
  deliverPost: vi.fn(),
  showCoverInTelegram: vi.fn().mockResolvedValue(false),
  userMessage: (err: Error) => err.message,
}));
vi.mock('./service.ts', () => {
  class UserError extends Error {
    constructor(message: string, readonly status = 400) {
      super(message);
    }
  }
  return {
    UserError,
    visiblePosts: vi.fn(),
    saveAgentVersion: vi.fn(),
    saveFactcheck: vi.fn(),
    shareChain: vi.fn(),
    makeCover: vi.fn(),
    coverFile: vi.fn(),
    coverUrl: (path: string) => `https://cdn/${path}`,
    postCost: vi.fn().mockResolvedValue({ usd: 0.15, unpriced: 0 }),
    publish: vi.fn(),
  };
});

const mcp = await import('./mcp.ts');
const service = await import('./service.ts');
const access = await import('./access.ts');
const bot = await import('./bot.ts');

const member = { user_id: 'u1', channel: '@test_channel', prompt_editor: null, prompt_factcheck: null, prompt_cover: null } as any;
const caller = { userId: 'u1', member };
const post = (over: Partial<Post>): Post => ({
  id: 'p1', user_id: 'u1', parent_id: null, source: 'telegram', request: 'тема', text: 'Заголовок\nТекст',
  check_text: null, factcheck: null, cover_prompt: null, cover_path: null, tg_chat_id: null, tg_post_message_id: null,
  tg_cover_message_id: null, channel_message_id: null, published_at: null, created_at: '2026-12-05T10:00:00+00:00',
  shared_chat_id: null, ...over,
});
const v1 = post({});
const v2 = post({ id: 'p2', parent_id: 'p1', text: 'Короче\nТекст', created_at: '2026-12-05T11:00:00+00:00' });
const said = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(service.visiblePosts).mockResolvedValue([v1, v2]);
});

describe('chains', () => {
  it('groups versions under the first one; a version with a hidden parent starts its own chain', () => {
    const orphan = post({ id: 'p9', parent_id: 'hidden', created_at: '2026-12-05T12:00:00+00:00' });
    expect(mcp.chains([v2, orphan, v1]).map((ch) => ch.map((p) => p.id))).toEqual([['p1', 'p2'], ['p9']]);
  });
});

describe('find_posts', () => {
  it('matches words in any version and lists the latest one', async () => {
    const text = said(await mcp.findPosts(caller, { query: 'заголовок' }));
    expect(text).toContain('p2 · 2026-12-05 · черновик · личный · без обложки · версий: 2');
    expect(text).not.toContain('p1 ·');
  });
  it('filters by status', async () => {
    expect(said(await mcp.findPosts(caller, { status: 'published' }))).toBe('Ничего не нашёл.');
  });
});

describe('get_post', () => {
  it('answers "not found" for a post the caller cannot see', async () => {
    expect(await mcp.run(() => mcp.getPost(caller, { id: 'someone-elses' }))).toEqual({
      content: [{ type: 'text', text: 'Пост не найден' }],
      isError: true,
    });
  });
  it('shows the latest version when asked for an old one', async () => {
    const text = said(await mcp.getPost(caller, { id: 'p1' }));
    expect(text).toContain('Это старая версия, показываю последнюю.');
    expect(text).toContain('id: p2');
  });
});

describe('save_post', () => {
  it('saves an edit as a new version of the latest one', async () => {
    vi.mocked(service.saveAgentVersion).mockResolvedValue(post({ id: 'p3' }));
    const r = await mcp.savePost(caller, { text: 'Новый текст', post_id: 'p1' });
    expect(service.saveAgentVersion).toHaveBeenCalledWith('u1', 'Новый текст', undefined, v2);
    expect(said(r)).toBe('Сохранил новую версию: p3');
  });
  it('saves a private draft without post_id', async () => {
    vi.mocked(service.saveAgentVersion).mockResolvedValue(post({ id: 'p4' }));
    expect(said(await mcp.savePost(caller, { text: 'Текст', request: 'про Microsoft' }))).toBe('Сохранил черновик: p4');
    expect(service.saveAgentVersion).toHaveBeenCalledWith('u1', 'Текст', 'про Microsoft', null);
  });
});

describe('make_cover', () => {
  it("draws on the author's key and returns the picture", async () => {
    const author = { ...member, user_id: 'u2' };
    const shared = post({ id: 'p5', user_id: 'u2', shared_chat_id: -100 });
    vi.mocked(service.visiblePosts).mockResolvedValue([shared]);
    vi.mocked(access.getMember).mockResolvedValue(author);
    vi.mocked(service.makeCover).mockResolvedValue({ ...shared, cover_path: 'p5/1.png' });
    vi.mocked(service.coverFile).mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), type: 'image/png' } as any);
    const r = await mcp.makeCover(caller, { post_id: 'p5', wish: 'темнее' });
    expect(service.makeCover).toHaveBeenCalledWith(author, shared, 'темнее');
    expect(r.content[0]).toEqual({ type: 'image', data: 'AQID', mimeType: 'image/png' });
    expect(said(r)).toContain('https://cdn/p5/1.png');
  });
});

describe('share_post', () => {
  it('needs a linked Telegram for a preview', async () => {
    vi.mocked(access.telegramIdOf).mockResolvedValue(null);
    expect(said(await mcp.run(() => mcp.sharePost(caller, { post_id: 'p2', to: 'preview' })))).toBe(
      'Привяжи Telegram, чтобы получать превью',
    );
    expect(bot.deliverPost).not.toHaveBeenCalled();
  });
  it('sends a preview to her own chat and keeps it private', async () => {
    vi.mocked(access.telegramIdOf).mockResolvedValue(42);
    await mcp.sharePost(caller, { post_id: 'p2', to: 'preview' });
    expect(bot.deliverPost).toHaveBeenCalledWith(42, v2, true);
    expect(service.shareChain).not.toHaveBeenCalled();
  });
  it('previews a group post without moving it out of the group', async () => {
    const shared = post({ id: 'p3', tg_chat_id: -100, tg_post_message_id: 7, shared_chat_id: -100, created_at: '2026-12-05T12:00:00+00:00' });
    vi.mocked(service.visiblePosts).mockResolvedValue([shared]);
    vi.mocked(access.telegramIdOf).mockResolvedValue(42);
    await mcp.sharePost(caller, { post_id: 'p3', to: 'preview' });
    expect(bot.deliverPost).toHaveBeenCalledWith(42, shared, false);
  });
  it('sends to the team group and shares every version', async () => {
    await mcp.sharePost(caller, { post_id: 'p2', to: 'group' });
    expect(bot.deliverPost).toHaveBeenCalledWith(-100, v2);
    expect(service.shareChain).toHaveBeenCalledWith(['p1', 'p2'], -100);
  });
  it('sends a post that lives in another group back to that group', async () => {
    const pair = post({ id: 'p4', shared_chat_id: -200, tg_chat_id: -200, created_at: '2026-12-05T13:00:00+00:00' });
    vi.mocked(service.visiblePosts).mockResolvedValue([pair]);
    await mcp.sharePost(caller, { post_id: 'p4', to: 'group' });
    expect(bot.deliverPost).toHaveBeenCalledWith(-200, pair);
    expect(service.shareChain).toHaveBeenCalledWith(['p4'], -200);
  });
});

describe('publish_post', () => {
  const ready = post({ id: 'p2', parent_id: 'p1', cover_path: 'p2/1.png', created_at: '2026-12-05T11:00:00+00:00' });
  const publishing = (args: object = {}) =>
    mcp.run(() => mcp.publishPost(caller, { post_id: 'p2', confirm: true, ...args } as any));
  beforeEach(() => {
    vi.mocked(service.visiblePosts).mockResolvedValue([v1, ready]);
  });

  it('publishes the latest version with a cover to the author channel', async () => {
    vi.mocked(service.publish).mockResolvedValue({ messageId: 7, url: 'https://t.me/test_channel/7' });
    expect(said(await publishing())).toBe('Опубликовано: https://t.me/test_channel/7');
    expect(service.publish).toHaveBeenCalledWith(member, ready);
  });
  it('refuses an old version, a post without a cover, a published one and a missing confirm', async () => {
    expect(said(await publishing({ post_id: 'p1' }))).toContain('Есть более новая версия p2');
    vi.mocked(service.visiblePosts).mockResolvedValue([v1, { ...ready, cover_path: null }]);
    expect(said(await publishing())).toBe('Сначала обложка: вызови make_cover');
    vi.mocked(service.visiblePosts).mockResolvedValue([v1, { ...ready, published_at: '2026-12-05T12:00:00+00:00' }]);
    expect(said(await publishing())).toBe('Пост уже опубликован');
    expect(said(await publishing({ confirm: false }))).toBe('Нужно явное «публикуй» от человека: confirm = true');
    expect(service.publish).not.toHaveBeenCalled();
  });
});
