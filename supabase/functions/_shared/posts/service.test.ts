// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

// supabase-js builder stand-in: records every call, any chain works, `await` yields the builder.
const { calls, builder } = vi.hoisted(() => {
  const calls: { method: string; args: any[] }[] = [];
  const builder: any = new Proxy(
    {},
    { get: (_t, method: string) => (method === 'then' ? undefined : (...args: any[]) => (calls.push({ method, args }), builder)) },
  );
  return { calls, builder };
});
vi.stubGlobal('Deno', { env: { get: () => undefined } });
vi.mock('./db.ts', () => ({
  db: { from: (...args: any[]) => (calls.push({ method: 'from', args }), builder), storage: {} },
  must: vi.fn(() => []),
  COVERS: 'post-covers',
  REFS: 'post-cover-refs',
}));
vi.mock('./access.ts', () => ({ coverRefsFor: vi.fn(), telegramIdOf: vi.fn() }));
vi.mock('./telegram.ts', () => ({ sendHtml: vi.fn(), sendPhotoHtml: vi.fn(), isChatMember: vi.fn() }));
const { visiblePosts, saveAgentVersion } = await import('./service.ts');
const { must } = await import('./db.ts');
const { telegramIdOf } = await import('./access.ts');
const { isChatMember } = await import('./telegram.ts');

const parent = {
  id: 'p1', user_id: 'u1', parent_id: null, source: 'telegram', request: 'тема', text: 'Старый', check_text: 'старая проверка',
  factcheck: null, cover_prompt: 'prompt', cover_path: 'p1/1.png', tg_chat_id: -100, tg_post_message_id: 5,
  tg_cover_message_id: null, channel_message_id: null, published_at: null, created_at: '2026-12-05T10:00:00+00:00', shared_chat_id: -100,
} as const;
const inserted = () => calls.find((c) => c.method === 'insert')!.args[0];

beforeEach(() => {
  calls.length = 0;
  vi.clearAllMocks();
});

describe('visiblePosts', () => {
  it("asks only for the member's own posts and the shared ones", async () => {
    await visiblePosts('u1');
    expect(calls).toContainEqual({ method: 'or', args: ['user_id.eq.u1,shared_chat_id.not.is.null'] });
  });
  it('shows shared posts only from groups the member is in now', async () => {
    const rows = [
      { id: 'own', user_id: 'u1', shared_chat_id: -200 },
      { id: 'team', user_id: 'u2', shared_chat_id: -100 },
      { id: 'pair', user_id: 'u2', shared_chat_id: -200 },
      { id: 'team2', user_id: 'u3', shared_chat_id: -100 },
    ];
    vi.mocked(must).mockReturnValueOnce(rows);
    vi.mocked(telegramIdOf).mockResolvedValue(42);
    vi.mocked(isChatMember).mockImplementation(async (chat) => chat === -100);
    expect((await visiblePosts('u1')).map((p) => p.id)).toEqual(['own', 'team', 'team2']);
    expect(isChatMember).toHaveBeenCalledTimes(2); // once per group
  });
  it('without a linked Telegram shows only her own posts', async () => {
    vi.mocked(must).mockReturnValueOnce([
      { id: 'own', user_id: 'u1', shared_chat_id: null },
      { id: 'team', user_id: 'u2', shared_chat_id: -100 },
    ]);
    vi.mocked(telegramIdOf).mockResolvedValue(null);
    expect((await visiblePosts('u1')).map((p) => p.id)).toEqual(['own']);
    expect(isChatMember).not.toHaveBeenCalled();
  });
  it('refuses an id that could change the filter', async () => {
    expect(await visiblePosts('u1,user_id.neq.x')).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('saveAgentVersion', () => {
  it('keeps the author, cover and group of the version it continues, and splits off «Проверка»', async () => {
    await saveAgentVersion('u2', 'Новый текст\n\n---\nПроверка (не для публикации):\n- источник', undefined, parent as any);
    expect(inserted()).toMatchObject({
      user_id: 'u1', parent_id: 'p1', source: 'agent', request: 'тема', text: 'Новый текст',
      cover_path: 'p1/1.png', cover_prompt: 'prompt', tg_chat_id: -100, shared_chat_id: -100,
    });
    expect(inserted().check_text).toContain('источник');
  });
  it('starts a private draft of the caller without a parent', async () => {
    await saveAgentVersion('u2', 'Текст', 'про Microsoft', null);
    expect(inserted()).toMatchObject({ user_id: 'u2', parent_id: null, source: 'agent', request: 'про Microsoft', shared_chat_id: null });
  });
});
