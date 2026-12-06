import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { db } from './db/index.js';
import * as schema from './db/schema.js';
import { telegramLogin } from './telegram-login.js';
import { jwt } from 'better-auth/plugins';
import { oauthProvider } from '@better-auth/oauth-provider';

const getBaseUrl = () => {
  if (process.env.BETTER_AUTH_URL) return process.env.BETTER_AUTH_URL;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return 'http://localhost:3001';
};

const authSecret = process.env.BETTER_AUTH_SECRET;
if (!authSecret) {
  throw new Error(
    'BETTER_AUTH_SECRET is not set. Refusing to start with an insecure default — set it in .env (local) or the deployment environment.'
  );
}

export const trustedOrigins = [
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'https://marlex.vercel.app',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'app://marlex',
];

// The MCP server is the only OAuth resource: tokens are JWTs with this audience (ADR-013).
const MCP_RESOURCE_URL =
  process.env.MCP_RESOURCE_URL || 'https://ogdgltqhizwznvpkjukj.supabase.co/functions/v1/posts-mcp';

export const auth = betterAuth({
  baseURL: getBaseUrl(),
  secret: authSecret,
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),
  disabledPaths: ['/token'],
  emailAndPassword: {
    enabled: true,
    autoSignIn: true,
  },
  plugins: [
    telegramLogin(),
    // The jwt plugin's own /token would shadow OAuth tokens; disabled above, keys stay at /api/auth/jwks.
    jwt({ disableSettingJwtHeader: true }),
    oauthProvider({
      loginPage: '/app',
      consentPage: '/app/oauth/consent',
      // Claude and ChatGPT register themselves (RFC 7591). A token still needs a member's sign-in and consent.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
      resources: [MCP_RESOURCE_URL],
      enforcePerClientResources: false,
    }),
  ],
  trustedOrigins,
  // Cross-origin cookies (Electron app:// / Vercel-hosted PWA) need SameSite=None,
  // which requires Secure — only safe over the HTTPS production deployment, not local http dev.
  ...(process.env.VERCEL
    ? { advanced: { defaultCookieAttributes: { sameSite: 'none' as const, secure: true } } }
    : {}),
});
