import { Buffer } from 'node:buffer';
import { Hono, type Context, type Next } from 'hono';
import { cors } from 'hono/cors';
import * as access from '../_shared/posts/access.ts';
import { env } from '../_shared/posts/env.ts';
import { isUuid, parseModelList } from '../_shared/posts/format.ts';
import { checkKey, NoCreditsError } from '../_shared/posts/openrouter.ts';
import { DEFAULT_PROMPTS } from '../_shared/posts/prompts.ts';
import { decryptSecret, encryptSecret } from '../_shared/posts/secrets.ts';
import * as service from '../_shared/posts/service.ts';

type Env = { Variables: { userId: string; email: string; member: access.Member | null } };

const DEFAULT_ORIGINS =
  'https://marlex.vercel.app,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,app://marlex';
const allowedOrigins = () => (env('POSTS_ALLOWED_ORIGINS') || DEFAULT_ORIGINS).split(',').map((s) => s.trim());

function onError(err: Error): Response {
  if (err instanceof service.UserError) return Response.json({ error: err.message }, { status: err.status });
  if (err instanceof NoCreditsError) return Response.json({ error: 'Закончились кредиты OpenRouter' }, { status: 402 });
  if (err.name === 'TimeoutError') {
    return Response.json({ error: 'Не успел за 2 минуты, попробуй ещё раз или сузь запрос' }, { status: 504 });
  }
  console.error('[posts-api]', err);
  return Response.json({ error: 'Не получилось, попробуй ещё раз' }, { status: 500 });
}

const text = (v: unknown, max: number, empty: string) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new service.UserError(empty);
  if (s.length > max) throw new service.UserError(`Слишком длинно, до ${max} знаков`);
  return s;
};

const member = (c: Context<Env>) => c.get('member')!;

async function owned(c: Context<Env>): Promise<service.Post> {
  const post = await service.getOwnedPost(c.get('userId'), c.req.param('id') ?? '');
  if (!post) throw new service.UserError('Пост не найден', 404);
  return post;
}

const requireMember = async (c: Context<Env>, next: Next) => {
  if (!c.get('member')) return c.json({ error: 'Нет доступа к генератору постов' }, 403);
  await next();
};

// Supabase routes /functions/v1/posts-api/* here with the path starting at /posts-api.
export const app = new Hono<Env>().basePath('/posts-api');
app.onError(onError);

app.use(
  '*',
  cors({
    origin: (origin) => (allowedOrigins().includes(origin) ? origin : null),
    allowHeaders: ['Authorization', 'Content-Type'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    maxAge: 600,
  }),
);

// The site sends the better-auth session token (useSession().data.session.token); see ADR-011.
app.use('*', async (c, next) => {
  const token = c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const user = token ? await access.sessionUser(token) : null;
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  c.set('userId', user.id);
  c.set('email', user.email);
  c.set('member', await access.getMember(user.id));
  await next();
});

app.get('/me', async (c) => {
  const m = c.get('member');
  let keyHint: string | null = null;
  if (m?.openrouter_key_enc) {
    try {
      keyHint = `…${(await decryptSecret(m.openrouter_key_enc)).slice(-4)}`;
    } catch {
      keyHint = '…????';
    }
  }
  return c.json({
    member: !!m,
    superadmin: access.isSuperadmin(c.get('email')),
    telegramLinked: m ? await access.telegramLinked(c.get('userId')) : false,
    channel: m?.channel ?? null,
    keyHint,
    textModels: m?.text_models ?? null,
    imageModels: m?.image_models ?? null,
    defaultTextModels: env('OPENROUTER_TEXT_MODELS') || service.DEFAULT_TEXT_MODELS,
    defaultImageModels: env('OPENROUTER_IMAGE_MODELS') || service.DEFAULT_IMAGE_MODELS,
  });
});

// ─── Superadmin ───────────────────────────────────────────
const admin = new Hono<Env>();
admin.use('*', async (c, next) => {
  if (!access.isSuperadmin(c.get('email'))) return c.json({ error: 'Forbidden' }, 403);
  await next();
});
admin.get('/members', async (c) => c.json(await access.listMembers()));
admin.get('/users', async (c) => c.json(await access.listCandidates()));
admin.get('/defaults', (c) => c.json(DEFAULT_PROMPTS));
admin.post('/members', async (c) => {
  const { email } = await c.req.json<{ email?: string }>();
  const result = await access.addMemberByEmail(text(email, 200, 'Укажи email'));
  if (result === 'no_user') throw new service.UserError('Такого пользователя нет: пусть сначала зарегистрируется на сайте', 404);
  return c.json({ result });
});
admin.put('/members/:userId', async (c) => {
  const body = await c.req.json<Record<string, unknown>>();
  const fields = { channel: 'channel', promptEditor: 'prompt_editor', promptFactcheck: 'prompt_factcheck', promptCover: 'prompt_cover' } as const;
  const patch: access.AdminPatch = {};
  for (const [from, to] of Object.entries(fields)) {
    if (from in body) patch[to] = (typeof body[from] === 'string' ? (body[from] as string).trim() : '') || null;
  }
  if (patch.channel && !/^(@[A-Za-z0-9_]{5,32}|-100\d{5,})$/.test(patch.channel)) {
    throw new service.UserError('Канал: @username или числовой id вида -100…');
  }
  await access.updateMemberAdmin(c.req.param('userId'), patch);
  return c.json({ ok: true });
});
admin.delete('/members/:userId', async (c) => {
  await access.removeMember(c.req.param('userId'));
  return c.json({ ok: true });
});
admin.post('/members/:userId/refs', async (c) => {
  const { dataUrl } = await c.req.json<{ dataUrl?: string }>();
  const match = dataUrl?.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) throw new service.UserError('Нужна картинка PNG, JPEG или WebP');
  const bytes = new Uint8Array(Buffer.from(match[2], 'base64'));
  if (bytes.length > 3_000_000) throw new service.UserError('Картинка больше 3 МБ');
  if ((await access.addCoverRef(c.req.param('userId'), { bytes, type: match[1] })) === 'limit') {
    throw new service.UserError(`Не больше ${access.MAX_COVER_REFS} примеров`);
  }
  return c.json({ ok: true });
});
admin.delete('/refs/:id', async (c) => {
  const id = c.req.param('id');
  if (!isUuid(id)) throw new service.UserError('Не найдено', 404);
  await access.deleteCoverRef(id);
  return c.json({ ok: true });
});
app.route('/admin', admin);

// ─── Member ───────────────────────────────────────────────
app.put('/settings', requireMember, async (c) => {
  const body = await c.req.json<{ openrouterKey?: string | null; textModels?: string | null; imageModels?: string | null }>();
  const patch: access.SettingsPatch = {};
  if (body.openrouterKey !== undefined) {
    const key = body.openrouterKey?.trim() || null;
    if (key && !(await checkKey(key))) throw new service.UserError('OpenRouter не принял этот ключ');
    patch.openrouter_key_enc = key ? await encryptSecret(key) : null;
  }
  try {
    if (body.textModels !== undefined) patch.text_models = parseModelList(body.textModels);
    if (body.imageModels !== undefined) patch.image_models = parseModelList(body.imageModels);
  } catch (err) {
    throw new service.UserError((err as Error).message);
  }
  await access.updateMemberSettings(c.get('userId'), patch);
  return c.json({ ok: true });
});

app.post('/telegram-link', requireMember, async (c) => {
  const bot = env('TELEGRAM_BOT_USERNAME');
  if (!bot) throw new service.UserError('Бот ещё не настроен');
  const code = await access.createLinkCode(c.get('userId'));
  return c.json({ url: `https://t.me/${bot}?start=${code}` });
});

app.post('/topics', requireMember, async (c) => c.json(await service.findTopics(member(c))));

app.get('/posts', requireMember, async (c) => c.json(await service.listPosts(c.get('userId'))));

app.post('/posts', requireMember, async (c) => {
  const body = await c.req.json<{ request?: string; topicsText?: string; n?: number }>();
  if (body.topicsText && Number.isInteger(body.n)) {
    const post = await service.topicPost(member(c), text(body.topicsText, 8000, 'Нет списка тем'), body.n!, 'web');
    return c.json(service.toDto(post));
  }
  const post = await service.writePost(member(c), text(body.request, 8000, 'Напиши тему или вставь ссылку'), 'web');
  return c.json(service.toDto(post));
});

app.put('/posts/:id/text', requireMember, async (c) => {
  const { text: value } = await c.req.json<{ text?: string }>();
  return c.json(service.toDto(await service.updateText(await owned(c), text(value, 6000, 'Пустой текст'))));
});

app.post('/posts/:id/edit', requireMember, async (c) => {
  const { instruction } = await c.req.json<{ instruction?: string }>();
  const post = await owned(c);
  const next = await service.editPost(member(c), post, text(instruction, 2000, 'Напиши, что поправить'), 'web');
  return c.json(service.toDto(next));
});

app.post('/posts/:id/cover', requireMember, async (c) => {
  const { instruction } = await c.req.json<{ instruction?: string }>().catch(() => ({ instruction: undefined }));
  const post = await owned(c);
  const note = instruction?.trim() ? text(instruction, 1000, '') : undefined;
  return c.json(service.toDto(await service.makeCover(member(c), post, note)));
});

app.post('/posts/:id/factcheck', requireMember, async (c) => {
  const post = await owned(c);
  return c.json({ factcheck: await service.factcheck(member(c), post) });
});

app.post('/posts/:id/publish', requireMember, async (c) => {
  const post = await owned(c);
  return c.json(await service.publish(member(c), post));
});
