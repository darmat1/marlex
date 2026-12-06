// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';

const AUD = 'https://fn.example/functions/v1/posts-mcp';
const ISS = 'https://marlex.example/api/auth';
vi.stubGlobal('Deno', { env: { get: (k: string) => (({ MCP_RESOURCE_URL: AUD, AUTH_ISSUER: ISS }) as Record<string, string>)[k] } });
vi.mock('./access.ts', () => ({ getMember: vi.fn() }));
const { authenticate, resourceMetadata } = await import('./mcp-auth.ts');
const access = await import('./access.ts');

const { publicKey, privateKey } = await generateKeyPair('ES256');
const stranger = await generateKeyPair('ES256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'ES256', kid: 'k1' }] });

type Opts = { aud?: string; exp?: number | string; key?: CryptoKey; typ?: string; azp?: string | null };
const token = (o: Opts = {}) =>
  new SignJWT(o.azp === null ? {} : { azp: o.azp ?? 'client-1' })
    .setProtectedHeader({ alg: 'ES256', kid: 'k1', typ: o.typ ?? 'at+jwt' })
    .setSubject('u1')
    .setIssuer(ISS)
    .setAudience(o.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '1h')
    .sign(o.key ?? privateKey);
const call = (t?: string) =>
  authenticate(new Request(AUD, { method: 'POST', headers: t ? { authorization: `Bearer ${t}` } : {} }), keys);

beforeEach(() => {
  vi.mocked(access.getMember).mockReset().mockResolvedValue({ user_id: 'u1' } as any);
});

describe('authenticate', () => {
  it('lets a member in with a valid token', async () => {
    expect(await call(await token())).toEqual({ userId: 'u1', member: { user_id: 'u1' } });
  });
  it('answers 401 with the metadata address to a missing or unusable token', async () => {
    const bad = [
      undefined,
      'garbage',
      await token({ key: stranger.privateKey }),
      await token({ aud: 'https://elsewhere.example' }),
      await token({ exp: Math.floor(Date.now() / 1000) - 60 }),
      await token({ typ: 'JWT' }),
      await token({ azp: null }),
    ];
    for (const t of bad) {
      const res = (await call(t)) as Response;
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${AUD}/.well-known/oauth-protected-resource"`);
    }
  });
  it('answers 403 to someone who is no longer a member', async () => {
    vi.mocked(access.getMember).mockResolvedValue(null);
    expect(((await call(await token())) as Response).status).toBe(403);
  });
});

describe('resourceMetadata', () => {
  it('points the agent to better-auth', async () => {
    expect(await resourceMetadata().json()).toMatchObject({ resource: AUD, authorization_servers: [ISS] });
  });
});
