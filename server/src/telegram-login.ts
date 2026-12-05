import { createHash, randomBytes } from 'node:crypto';
import type { BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { and, eq, lt } from 'drizzle-orm';
import { db } from './db/index.js';
import { telegramLoginRequests } from './db/schema.js';

// Sign-in through the posts bot, as in Ink CRM3.0: the browser keeps the secret, the bot approves the code
// (supabase/functions/_shared/posts/bot.ts), and this server turns an approved request into a better-auth session.
const TTL_MS = 5 * 60_000;
const CODE = /^[0-9a-f]{20}$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export type PollStatus = 'invalid' | 'pending' | 'denied' | 'expired' | 'approved';

export function pollStatus(
  row: { status: string; secretHash: string; expiresAt: Date } | undefined,
  secret: string,
  now = new Date(),
): PollStatus {
  if (!row || row.secretHash !== sha256(secret)) return 'invalid';
  if (row.status === 'denied') return 'denied';
  if (row.status === 'used') return 'invalid';
  if (row.expiresAt < now) return 'expired';
  return row.status === 'approved' ? 'approved' : 'pending';
}

export const telegramLogin = () =>
  ({
    id: 'telegram-login',
    endpoints: {
      telegramStart: createAuthEndpoint('/telegram/start', { method: 'POST' }, async (ctx) => {
        const bot = process.env.TELEGRAM_BOT_USERNAME;
        if (!bot) return ctx.json({ error: 'Telegram sign-in is not configured' }, { status: 503 });
        const code = randomBytes(10).toString('hex');
        const secret = randomBytes(32).toString('hex');
        await db.delete(telegramLoginRequests).where(lt(telegramLoginRequests.createdAt, new Date(Date.now() - 86_400_000)));
        await db.insert(telegramLoginRequests).values({ code, secretHash: sha256(secret), expiresAt: new Date(Date.now() + TTL_MS) });
        return ctx.json({ code, secret, url: `https://t.me/${bot}?start=login_${code}`, expiresIn: TTL_MS / 1000 });
      }),
      telegramPoll: createAuthEndpoint('/telegram/poll', { method: 'POST' }, async (ctx) => {
        const body = (ctx.body ?? {}) as { code?: unknown; secret?: unknown };
        const code = typeof body.code === 'string' ? body.code : '';
        const secret = typeof body.secret === 'string' ? body.secret : '';
        if (!CODE.test(code) || !secret) return ctx.json({ status: 'invalid' as const });
        const [row] = await db.select().from(telegramLoginRequests).where(eq(telegramLoginRequests.code, code));
        const status = pollStatus(row, secret);
        if (status !== 'approved') return ctx.json({ status });
        // A parallel poll gets zero rows here, so one approval gives exactly one session.
        const [taken] = await db
          .update(telegramLoginRequests)
          .set({ status: 'used' })
          .where(and(eq(telegramLoginRequests.code, code), eq(telegramLoginRequests.status, 'approved')))
          .returning({ userId: telegramLoginRequests.userId });
        const user = taken?.userId ? await ctx.context.internalAdapter.findUserById(taken.userId) : null;
        if (!user) return ctx.json({ status: 'invalid' as const });
        const session = await ctx.context.internalAdapter.createSession(user.id);
        await setSessionCookie(ctx, { session, user });
        return ctx.json({ status: 'ok' as const });
      }),
    },
  }) satisfies BetterAuthPlugin;
