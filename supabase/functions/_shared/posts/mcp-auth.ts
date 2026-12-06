// Who calls posts-mcp: a better-auth OAuth access token (JWT) for this server and a current member (ADR-013).
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { getMember, type Member } from './access.ts';
import { requireEnv } from './env.ts';

export interface Caller {
  userId: string;
  member: Member;
}

/** The posts-mcp URL: the protected resource id and the token audience. */
const resourceUrl = () => requireEnv('MCP_RESOURCE_URL');
/** better-auth on Vercel, e.g. https://marlex.vercel.app/api/auth */
const issuer = () => requireEnv('AUTH_ISSUER');

let remoteKeys: JWTVerifyGetKey | undefined;
const jwks = () => (remoteKeys ??= createRemoteJWKSet(new URL(`${issuer()}/jwks`)));

/** RFC 9728 metadata: tells the agent where to sign in. */
export function resourceMetadata(): Response {
  return Response.json({
    resource: resourceUrl(),
    authorization_servers: [issuer()],
    bearer_methods_supported: ['header'],
    scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
  });
}

function unauthorized(): Response {
  return Response.json(
    { error: 'unauthorized' },
    {
      status: 401,
      headers: { 'WWW-Authenticate': `Bearer resource_metadata="${resourceUrl()}/.well-known/oauth-protected-resource"` },
    },
  );
}

/** The user id from an access token issued for this server, or null. */
async function verifyAccessToken(token: string, keys: JWTVerifyGetKey): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, keys, { issuer: issuer(), audience: resourceUrl(), typ: 'at+jwt' });
    return typeof payload.sub === 'string' && payload.azp ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Runs on every call: removing someone in the admin cuts off her agent at once. */
export async function authenticate(req: Request, keys: JWTVerifyGetKey = jwks()): Promise<Caller | Response> {
  const token = req.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const userId = token ? await verifyAccessToken(token, keys) : null;
  if (!userId) return unauthorized();
  const member = await getMember(userId);
  if (!member) return Response.json({ error: 'forbidden', error_description: 'Нет доступа к генератору постов' }, { status: 403 });
  return { userId, member };
}
