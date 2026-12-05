// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('Deno', { env: { get: () => undefined } });
vi.mock('../_shared/posts/access.ts', () => ({
  sessionUser: vi.fn(),
  getMember: vi.fn(),
  isSuperadmin: vi.fn(),
  telegramLinked: vi.fn().mockResolvedValue(false),
  listMembers: vi.fn().mockResolvedValue([]),
}));
vi.mock('../_shared/posts/service.ts', () => {
  class UserError extends Error {
    constructor(message: string, readonly status = 400) {
      super(message);
    }
  }
  return {
    UserError,
    getOwnedPost: vi.fn(),
    publish: vi.fn(),
    writePost: vi.fn(),
    toDto: (p: unknown) => p,
    DEFAULT_TEXT_MODELS: 'a/b',
    DEFAULT_IMAGE_MODELS: 'c/d',
  };
});

const access = await import('../_shared/posts/access.ts');
const service = await import('../_shared/posts/service.ts');
const { app } = await import('./app.ts');

const POST_ID = '0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00';
const call = (path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) =>
  app.request(`/posts-api${path}`, {
    method: init.body !== undefined ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok', ...init.headers },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(access.sessionUser).mockResolvedValue({ id: 'u1', email: 'u1@example.com' });
  vi.mocked(access.getMember).mockResolvedValue({ user_id: 'u1' } as never);
  vi.mocked(access.isSuperadmin).mockReturnValue(false);
});

describe('posts-api', () => {
  it('rejects requests without a valid session', async () => {
    expect((await app.request('/posts-api/me')).status).toBe(401);
    vi.mocked(access.sessionUser).mockResolvedValue(null);
    expect((await call('/me')).status).toBe(401);
  });

  it('allows CORS only for the site origins, error responses included', async () => {
    const ok = await app.request('/posts-api/me', { headers: { Origin: 'https://marlex.vercel.app' } });
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://marlex.vercel.app');
    const evil = await app.request('/posts-api/me', { headers: { Origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('requires membership for generation', async () => {
    vi.mocked(access.getMember).mockResolvedValue(null);
    expect((await call('/posts', { body: { request: 'тема' } })).status).toBe(403);
    expect(service.writePost).not.toHaveBeenCalled();
  });

  it("hides other people's posts", async () => {
    vi.mocked(service.getOwnedPost).mockResolvedValue(null);
    expect((await call(`/posts/${POST_ID}/publish`, { body: {} })).status).toBe(404);
  });

  it('returns 409 when publishing twice', async () => {
    vi.mocked(service.getOwnedPost).mockResolvedValue({ id: POST_ID } as never);
    vi.mocked(service.publish).mockRejectedValue(new service.UserError('Этот пост уже опубликован', 409));
    const res = await call(`/posts/${POST_ID}/publish`, { body: {} });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Этот пост уже опубликован' });
  });

  it('turns a model timeout into 504 with a clear message', async () => {
    vi.mocked(service.writePost).mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    const res = await call('/posts', { body: { request: 'тема' } });
    expect(res.status).toBe(504);
    expect((await res.json()).error).toContain('Не успел');
  });

  it('keeps the admin area for superadmins only', async () => {
    vi.mocked(access.getMember).mockResolvedValue(null);
    expect((await call('/admin/members')).status).toBe(403);
    vi.mocked(access.isSuperadmin).mockReturnValue(true);
    expect((await call('/admin/members')).status).toBe(200);
  });

  it('reads telegramLinked from access for members on /me', async () => {
    vi.mocked(access.telegramLinked).mockResolvedValue(true);
    const res = await call('/me');
    expect(res.status).toBe(200);
    expect(access.telegramLinked).toHaveBeenCalledWith('u1');
    expect((await res.json()).telegramLinked).toBe(true);
  });
});
