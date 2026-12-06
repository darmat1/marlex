// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.stubEnv('VERCEL', '1'); // no local listen()
vi.mock('./db/index.js', () => ({ db: {} }));
vi.mock('./auth.js', () => ({ auth: { handler: vi.fn(async () => new Response('auth handler')) }, trustedOrigins: [] }));
vi.mock('@better-auth/oauth-provider', () => ({
  oauthProviderAuthServerMetadata: () => async () => Response.json({ kind: 'oauth' }),
  oauthProviderOpenIdConfigMetadata: () => async () => Response.json({ kind: 'openid' }),
}));
const { app } = await import('./index.js');

describe('OAuth discovery for MCP clients', () => {
  it.each([
    ['/.well-known/oauth-authorization-server/api/auth', 'oauth'],
    ['/.well-known/openid-configuration/api/auth', 'openid'],
    ['/api/auth/.well-known/openid-configuration', 'openid'],
  ])('%s', async (path, kind) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind });
  });

  // Hono's '/api/auth/**' stopped matching once these routes were added, and every sign-in got a 404.
  it.each(['/api/auth/ok', '/api/auth/jwks', '/api/auth/sign-in/email', '/api/auth/oauth2/authorize'])('%s still reaches better-auth', async (path) => {
    expect(await (await app.request(path)).text()).toBe('auth handler');
  });
});
