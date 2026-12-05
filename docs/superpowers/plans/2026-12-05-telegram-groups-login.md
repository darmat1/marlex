# Bot in groups, group access and Telegram sign-in — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the posts bot works in Telegram groups, a superadmin grants accounts to group members through the bot, and people sign in to the site through the bot like in Ink CRM3.0.

**Spec:** `docs/superpowers/specs/2026-12-05-telegram-groups-login-design.md` (read it first; user-facing texts there are the source of truth).

**Architecture:** Telegram identity moves to `user.telegram_id`. The posts bot (Supabase Edge Function, `supabase/functions/_shared/posts/bot.ts`) learns group addressing, invites and login approval. Sign-in sessions are issued by a better-auth plugin on the Vercel server (`server/src/telegram-login.ts`), because only that server holds `BETTER_AUTH_SECRET`; the bot and the plugin meet in the `telegram_login_requests` table.

**Tech stack:** Deno Edge Functions + supabase-js (service role), Hono, better-auth 1.7.1 + drizzle-orm 0.45 (Vercel server), React 19 + Vite, Vitest.

**Rules for the implementer**
- Read `CLAUDE.md` / `PROJECT_CONTEXT.md`. Prompts and code comments in English; user-facing texts in Russian, copied from the spec.
- Do not commit. Do not run drizzle-kit, deno or deploy commands.
- Checks after each task: `npx vitest run supabase server` and `npx tsc --noEmit -p .` and `npx tsc --noEmit -p server`.
- Server code is native ESM on Vercel: relative imports in `server/src` and `api/` end with `.js`.

---

### Task 1: Schema and migration — DONE (commit ce5b4293)

`server/src/db/schema.ts`: `user.telegramId` (`telegram_id bigint unique`), `post_members.telegram_user_id` removed, new tables `telegramLoginRequests`, `telegramInvites`. `drizzle/0002_telegram_groups_login.sql` copies linked Telegram ids from `post_members` to `user` before dropping the column.

---

### Task 2: Telegram identity on `user` (Edge Functions)

**Files:** Modify `supabase/functions/_shared/posts/access.ts`, `supabase/functions/posts-api/app.ts`, `supabase/functions/_shared/posts/access.test.ts` (only if it references removed fields).

- [ ] **Step 1:** In `access.ts`, remove `telegram_user_id` from `interface Member`. Add:

```ts
export interface TelegramUser {
  id: string;
  email: string;
  name: string;
}

export async function userByTelegram(telegramId: number): Promise<TelegramUser | null> {
  return must(await db.from('user').select('id, email, name').eq('telegram_id', telegramId).maybeSingle());
}

export async function memberByTelegram(telegramId: number): Promise<Member | null> {
  const u = await userByTelegram(telegramId);
  return u ? getMember(u.id) : null;
}

export async function telegramLinked(userId: string): Promise<boolean> {
  const u = must(await db.from('user').select('telegram_id').eq('id', userId).maybeSingle());
  return u?.telegram_id != null;
}
```

(`memberByTelegram` replaces the old one that read `post_members.telegram_user_id`.)

- [ ] **Step 2:** `consumeLinkCode` writes the Telegram id to `user`. Replace its two `post_members` updates after the expiry check with:

```ts
  // One Telegram account belongs to one user (unique column): detach it elsewhere first.
  must(await db.from('user').update({ telegram_id: null }).eq('telegram_id', telegramUserId).neq('id', row.user_id));
  must(await db.from('user').update({ telegram_id: telegramUserId, updatedAt: now() }).eq('id', row.user_id));
  must(
    await db
      .from('post_members')
      .update({ link_code: null, link_code_expires: null, updated_at: now() })
      .eq('user_id', row.user_id),
  );
```

- [ ] **Step 3:** `listMembers`: select `'id, email, name, telegram_id'` from `user` and set `telegramLinked: u?.telegram_id != null` (find `u` by `m.user_id` the way the function already does for email/name).
- [ ] **Step 4:** `posts-api/app.ts` `/me`: `telegramLinked: m ? await access.telegramLinked(c.get('userId')) : false`. Update `app.test.ts` mocks if they break (add `telegramLinked: vi.fn()` to the access mock).
- [ ] **Step 5:** `grep -rn telegram_user_id supabase src server api` returns nothing except `drizzle/`. Run the checks.

---

### Task 3: Pure group helpers

**Files:** Create `supabase/functions/_shared/posts/group.ts`, `supabase/functions/_shared/posts/group.test.ts`.

- [ ] **Step 1: Write the failing tests** (`// @vitest-environment node` on top, like other tests in this folder):

```ts
import { describe, expect, it } from 'vitest';
import { addressedText, botIdFromToken, displayName, isAccessCommand, isTopicsCommand, parseAccessReply } from './group.ts';

const BOT = 'marlextest_bot';
const BOT_ID = 777;

describe('addressedText', () => {
  it('ignores group chatter', () => expect(addressedText({ text: 'привет всем' }, BOT, BOT_ID)).toBeNull());
  it('strips the mention, any case', () => expect(addressedText({ text: '@MarlexTest_Bot  тема про ИИ' }, BOT, BOT_ID)).toBe('тема про ИИ'));
  it('reads captions', () => expect(addressedText({ caption: 'вот @marlextest_bot' }, BOT, BOT_ID)).toBe('вот'));
  it('accepts replies to the bot without mention', () =>
    expect(addressedText({ text: 'короче', reply_to_message: { from: { id: BOT_ID } } }, BOT, BOT_ID)).toBe('короче'));
  it('voice reply to the bot gives empty text, not null', () =>
    expect(addressedText({ reply_to_message: { from: { id: BOT_ID } } }, BOT, BOT_ID)).toBe(''));
  it('a reply to someone else is not addressed', () =>
    expect(addressedText({ text: 'да', reply_to_message: { from: { id: 5 } } }, BOT, BOT_ID)).toBeNull());
  it('does not match a longer username', () => expect(addressedText({ text: '@marlextest_bot2 тема' }, BOT, BOT_ID)).toBeNull());
  it('keeps commands addressed to the bot', () => expect(addressedText({ text: '/темы@marlextest_bot' }, BOT, BOT_ID)).toBe('/темы'));
});

describe('commands', () => {
  it.each(['выдай доступ', 'Создай учётки', 'дай доступ ребятам', 'открой аккаунты'])('access: %s', (t) => expect(isAccessCommand(t)).toBe(true));
  it.each(['напиши пост про доступ к воде', 'выдай пост', 'тема'])('not access: %s', (t) => expect(isAccessCommand(t)).toBe(false));
  it.each(['темы', '/темы', '/topics', '/темы@marlextest_bot'])('topics: %s', (t) => expect(isTopicsCommand(t)).toBe(true));
  it('topics needs the whole text', () => expect(isTopicsCommand('темы для поста')).toBe(false));
});

describe('parseAccessReply', () => {
  it('name and email', () => expect(parseAccessReply('Мария Ши, Maria@Example.com', 'tg')).toEqual({ name: 'Мария Ши', email: 'maria@example.com' }));
  it('email first, trailing dot', () => expect(parseAccessReply('anna@ex.io — Анна-Мария.', 'tg')).toEqual({ name: 'Анна-Мария.', email: 'anna@ex.io' }));
  it('falls back to the Telegram name', () => expect(parseAccessReply('petr@ex.io', 'Пётр Петров')).toEqual({ name: 'Пётр Петров', email: 'petr@ex.io' }));
  it('no email', () => expect(parseAccessReply('Мария Ши', 'tg')).toBeNull());
});

describe('misc', () => {
  it('bot id from token', () => expect(botIdFromToken('777:AAbb')).toBe(777));
  it('display name', () => expect(displayName({ id: 1, first_name: 'Мария', last_name: 'Ши' })).toBe('Мария Ши'));
});
```

Note `'anna@ex.io — Анна-Мария.'`: only punctuation at the *edges of the remaining text* next to where the email was is stripped (`—`, `,`, `;`, `:`, spaces); inner hyphens stay; a trailing dot after the name stays. If you find a cleaner rule that keeps the other cases, adjust this one expectation and say so.

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/posts/group.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** `group.ts`:

```ts
/** Pure helpers for the posts bot in groups. No I/O, unit-tested in group.test.ts. */

export interface TgFrom {
  id: number;
  first_name?: string;
  last_name?: string;
}

export function botIdFromToken(token: string): number {
  return Number(token.split(':')[0]);
}

export function displayName(from: TgFrom): string {
  return [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Text of a group message meant for the bot, without the @mention; null when the message is not for the bot.
 * A message is for the bot when it mentions the bot or replies to one of its messages.
 */
export function addressedText(
  msg: { text?: string; caption?: string; reply_to_message?: { from?: { id: number } } },
  botUsername: string,
  botId: number,
): string | null {
  const raw = msg.text ?? msg.caption ?? '';
  // Usernames are ASCII, so \b and (?!\w) behave; the lookahead stops @bot from matching @bot2.
  const mention = new RegExp(`@${escapeRe(botUsername)}(?!\\w)`, 'gi');
  const mentioned = raw.search(mention) !== -1;
  if (!mentioned && msg.reply_to_message?.from?.id !== botId) return null;
  return raw.replace(mention, ' ').replace(/\s+/g, ' ').trim();
}

// No \b: in JS it only knows ASCII letters, and these words are Cyrillic.
const ACCESS_RE = /^(выдай|выдать|дай|создай|открой)\s.*(доступ|уч[её]тк|аккаунт)/iu;
export function isAccessCommand(text: string): boolean {
  return text.length < 80 && ACCESS_RE.test(text);
}

export function isTopicsCommand(text: string): boolean {
  return /^\/?(темы|topics)(@\w+)?$/iu.test(text.trim());
}

const EMAIL_RE = /[^\s@,;:<>()«»"]+@[^\s@,;:<>()«»"]+\.[^\s@,;:<>()«»"]+/;
const EDGE_PUNCT = /^[\s,;:—–-]+|[\s,;:—–-]+$/g;

export function parseAccessReply(text: string, fallbackName: string): { name: string; email: string } | null {
  const found = text.match(EMAIL_RE);
  if (!found) return null;
  const email = found[0].replace(/\.+$/, '').toLowerCase();
  const rest = text.replace(found[0], ' ').replace(EDGE_PUNCT, '').replace(/\s+/g, ' ').trim();
  const name = (rest || fallbackName.trim() || 'Без имени').slice(0, 100);
  return { name, email };
}
```

- [ ] **Step 4:** Run the test file — PASS. Run the checks.

---

### Task 4: Data functions for invites, accounts and login approval

**Files:** Modify `supabase/functions/_shared/posts/access.ts`, `supabase/functions/_shared/posts/service.ts`. These are thin supabase-js calls; they are mocked in bot tests (Task 5) and checked live.

- [ ] **Step 1:** `access.ts`:

```ts
const INVITE_TTL_MS = 7 * 86_400_000;

export async function createInvite(chatId: number, messageId: number, createdBy: string) {
  must(
    await db.from('telegram_invites').insert({
      chat_id: chatId,
      message_id: messageId,
      created_by: createdBy,
      expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    }),
  );
}

/** null when the message is not an invite. */
export async function inviteStatus(chatId: number, messageId: number): Promise<'active' | 'expired' | null> {
  const row = must(
    await db.from('telegram_invites').select('expires_at').eq('chat_id', chatId).eq('message_id', messageId).maybeSingle(),
  );
  if (!row) return null;
  return new Date(row.expires_at) > new Date() ? 'active' : 'expired';
}

async function ensureMember(userId: string) {
  must(await db.from('post_members').upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true }));
}

export type GrantResult = { kind: 'created' | 'existing'; name: string } | { kind: 'email_taken' } | { kind: 'email_forbidden' };

/**
 * Account for a person who answered an invite. Never attaches the Telegram id to an existing account found by email:
 * anyone could type someone else's email and then sign in to that account through Telegram.
 */
export async function grantFromTelegram(telegramId: number, name: string, email: string): Promise<GrantResult> {
  const linked = await userByTelegram(telegramId);
  if (linked) {
    await ensureMember(linked.id);
    return { kind: 'existing', name: linked.name };
  }
  if (isSuperadmin(email)) return { kind: 'email_forbidden' };
  const taken = must(await db.from('user').select('id').eq('email', email).maybeSingle());
  if (taken) return { kind: 'email_taken' };
  const id = crypto.randomUUID();
  // better-auth columns are timestamp without time zone holding UTC wall time; an ISO string stores exactly that.
  const ts = now();
  must(await db.from('user').insert({ id, name, email, emailVerified: false, telegram_id: telegramId, createdAt: ts, updatedAt: ts }));
  await ensureMember(id);
  return { kind: 'created', name };
}

export async function loginRequest(code: string): Promise<{ status: string; expires_at: string } | null> {
  return must(await db.from('telegram_login_requests').select('status, expires_at').eq('code', code).maybeSingle());
}

/** One conditional update, so a request is decided once and never after it expired. */
export async function decideLogin(code: string, userId: string, approve: boolean): Promise<boolean> {
  const rows: unknown[] = must(
    await db
      .from('telegram_login_requests')
      .update({ status: approve ? 'approved' : 'denied', user_id: approve ? userId : null })
      .eq('code', code)
      .eq('status', 'pending')
      .gt('expires_at', now())
      .select('code'),
  );
  return rows.length > 0;
}
```

Make `addMemberByEmail` keep its behaviour (it needs the added/exists result, leave it as is).

- [ ] **Step 2:** `service.ts`, next to `getOwnedPost`:

```ts
/** A post the caller may act on from this chat: their own, or any post the bot delivered to this chat (group work). */
export async function postForChat(userId: string, id: string, chatId: number): Promise<Post | null> {
  if (!isUuid(id)) return null;
  const post: Post | null = must(await db.from('posts').select('*').eq('id', id).maybeSingle());
  return post && (post.user_id === userId || post.tg_chat_id === chatId) ? post : null;
}
```

- [ ] **Step 3:** Run the checks.

---

### Task 5: Bot routing — groups, invites, author-owned work, login approval

**Files:** Modify `supabase/functions/_shared/posts/bot.ts`, `supabase/functions/_shared/posts/bot.test.ts`.

Behaviour (texts exactly as in the spec):

- [ ] **Step 1: Types.** `TgUser` gets `first_name?`, `last_name?`; `TgMessage.reply_to_message` becomes `{ message_id: number; from?: TgUser }`.

- [ ] **Step 2: Env helpers** at module level, read lazily (tests stub `Deno.env`):

```ts
const botName = () => requireEnv('TELEGRAM_BOT_USERNAME');
const botId = () => botIdFromToken(requireEnv('TELEGRAM_BOT_TOKEN'));
const siteUrl = () => env('SITE_URL') || 'https://marlex.vercel.app';
const GROUP_TYPES = new Set(['group', 'supergroup']);
```

- [ ] **Step 3: `handleUpdate` flow.**
  1. Callback → `handleCallback`. Message without `from` or from a bot → ignore. Chat type not `private`/`group`/`supergroup` → ignore.
  2. **Group:** `text = addressedText(msg, botName(), botId())`; `null` → return silently. If `msg.reply_to_message` exists, `inviteStatus(chatId, reply_to_message.message_id)`; not null → `handleAccessReply` and return. Then `isAccessCommand(text)` → `handleAccessCommand` and return.
  3. **Private:** `text = (msg.text ?? msg.caption ?? '').trim()`. `/start` handling:
     - payload `login_<20 hex>` → `startLogin(chatId, from.id, code)`;
     - no payload or `hi` → greeting (member: «Привет, {name}! Пришли тему текстом или голосом. темы — подборка свежих новостей.», else «Привет! Доступ выдаёт администратор.»);
     - anything else → existing `consumeLinkCode` branch unchanged.
     `isAccessCommand(text)` in private → «Это делается в группе: отметь меня там.»
  4. Both: `m = memberByTelegram(from.id)`; none → «Нет доступа. Попроси админа выдать доступ.» Then the existing voice / topics / reply / new-post logic with two changes:
     - topics check uses `isTopicsCommand(input)`;
     - a reply to a post or cover queues the job with `userId: target.post.user_id` (the author's settings and key), not the requester's. New posts and topics keep the requester's `userId`.

- [ ] **Step 4: Access handlers.**

```ts
async function handleAccessCommand(msg: TgMessage) {
  const chatId = msg.chat.id;
  const u = await access.userByTelegram(msg.from!.id);
  if (!u || !access.isSuperadmin(u.email)) {
    await sendMessage(chatId, 'Выдавать доступ может только админ.');
    return;
  }
  const sent = await sendMessage(
    chatId,
    'Чтобы получить доступ к Marlex, ответьте на это сообщение: имя и email. Например: Мария Ши, maria@example.com',
  );
  await access.createInvite(chatId, sent.message_id, u.id);
}

async function handleAccessReply(msg: TgMessage, text: string, status: 'active' | 'expired') {
  const chatId = msg.chat.id;
  const reply = (t: string) => sendMessage(chatId, t, { reply_parameters: { message_id: msg.message_id } });
  if (status === 'expired') return void (await reply('Приглашение устарело, попроси админа новое.'));
  const parsed = parseAccessReply(text, displayName(msg.from!));
  if (!parsed) return void (await reply('Не вижу email. Ответь на сообщение так: Имя, email'));
  const r = await access.grantFromTelegram(msg.from!.id, parsed.name, parsed.email);
  if (r.kind === 'email_forbidden') return void (await reply('Этот email нельзя использовать.'));
  if (r.kind === 'email_taken') {
    return void (await reply(
      'Этот email уже зарегистрирован. Войди на сайте и в разделе «Посты» нажми «Подключить Telegram». Нет раздела «Посты» — попроси админа.',
    ));
  }
  const bot = botName();
  await reply(
    `Готово, ${r.name}, доступ открыт.\n` +
      `1. Включи бота в личке: https://t.me/${bot}?start=hi и нажми «Запустить».\n` +
      `2. Сайт: ${siteUrl()}, кнопка «Войти через Telegram».\n` +
      `В группе пиши мне так: @${bot} тема поста.`,
  );
}
```

Wrap the group branch in the same `try/catch → sendMessage(chatId, userMessage(err))` as the rest of `handleUpdate`.

- [ ] **Step 5: Login in the bot.**

```ts
const LOGIN_CODE = /^[0-9a-f]{20}$/;

async function startLogin(chatId: number, telegramId: number, code: string) {
  const req = await access.loginRequest(code);
  if (!req || req.status !== 'pending' || new Date(req.expires_at) < new Date()) {
    await sendMessage(chatId, 'Ссылка для входа устарела, начни вход на сайте заново.');
    return;
  }
  const u = await access.userByTelegram(telegramId);
  if (!u) {
    await sendMessage(chatId, 'Этот Telegram не привязан к учётной записи Marlex.');
    return;
  }
  await sendMessage(chatId, `Войти на сайт Marlex как ${u.name}?`, {
    reply_markup: { inline_keyboard: [[{ text: '✅ Войти', callback_data: `lok:${code}` }, { text: '🚫 Это не я', callback_data: `lno:${code}` }]] },
  });
}

async function handleLoginDecision(q: TgCallback, approve: boolean, code: string) {
  const chatId = q.message?.chat.id;
  if (!chatId || q.message?.chat.type !== 'private' || !LOGIN_CODE.test(code)) return void (await answerCallbackQuery(q.id));
  // Re-check who pressed the button now, not who opened the link.
  const u = await access.userByTelegram(q.from.id);
  if (!u) return void (await answerCallbackQuery(q.id, 'Нет доступа'));
  const ok = await access.decideLogin(code, u.id, approve);
  await answerCallbackQuery(q.id);
  await editMessageText(
    chatId,
    q.message!.message_id,
    !ok ? 'Ссылка для входа устарела, начни вход на сайте заново.' : approve ? 'Вход подтверждён, вернись на сайт.' : 'Вход отклонён.',
  );
}
```

`handleCallback` starts with: split `data`; `lok`/`lno` → `handleLoginDecision` (before the member check: a signed-in person may not be a member).

- [ ] **Step 6: Callbacks in groups.** Allow chat types `private`, `group`, `supergroup` (others → «Нет доступа»). `t` and `no` as now (requester). For post actions replace `getOwnedPost(m.user_id, arg)` with `service.postForChat(m.user_id, arg, chatId)`, and use the **author** for the rest:

```ts
    const author = post.user_id === m.user_id ? m : await access.getMember(post.user_id);
    if (!author) throw new service.UserError('Автор поста больше не участник.');
    const base = { userId: author.user_id, chatId };
```

`fc` / `cov` queue jobs with this `base`; `pub` asks «Опубликовать в {author.channel}?» (no channel → existing «Канал не задан…» error); `ok` calls `service.publish(author, post)`.

`runJob` stays as is: it loads the member from `job.userId` (now the author) and `getOwnedPost(author, postId)` matches.

- [ ] **Step 7: Tests.** In `bot.test.ts` extend the mocks: access gets `userByTelegram, isSuperadmin, createInvite, inviteStatus, grantFromTelegram, loginRequest, decideLogin`; service gets `postForChat`; env gets `TELEGRAM_BOT_TOKEN: '777:abc'`, `TELEGRAM_BOT_USERNAME: 'marlextest_bot'`. Keep existing tests passing (update those that relied on `getOwnedPost` in callbacks). Add:
  1. group message without mention → no `sendMessage`, no job;
  2. group `@marlextest_bot тема` from a member → job `{ kind: 'post', request: 'тема', userId: 'u1', chatId: -100 }`;
  3. group reply to another member's post (`postByTelegramMessage` → post with `user_id: 'u2'`, reply_to_message from the bot) → job `{ kind: 'edit', userId: 'u2' }`;
  4. group `@marlextest_bot выдай доступ` by a superadmin (`userByTelegram` → user, `isSuperadmin` → true) → invite text sent and `createInvite(-100, 1, 'u1')`;
  5. same by a non-superadmin → «Выдавать доступ может только админ.», no `createInvite`;
  6. group reply to an active invite by a non-member with `Мария Ши, maria@example.com` → `grantFromTelegram(55, 'Мария Ши', 'maria@example.com')` and a reply containing `https://t.me/marlextest_bot?start=hi` with `reply_parameters`;
  7. reply to an invite without email → «Не вижу email…»; to an expired invite → «Приглашение устарело…»;
  8. group callback `fc:<id>` on a post of `u2` → job `{ kind: 'factcheck', userId: 'u2' }`;
  9. group callback `ok:<id>` on a post of `u2` → `service.publish` called with the `u2` member from `getMember`;
  10. private `/start login_0123456789abcdef0123` with a pending request and a linked user → message with `lok:`/`lno:` buttons; expired request → «Ссылка для входа устарела…»;
  11. callback `lok:0123456789abcdef0123` → `decideLogin(code, 'u1', true)` and «Вход подтверждён, вернись на сайт.»; `decideLogin` → false → «Ссылка для входа устарела…»;
  12. private `/start hi` by a member → greeting with the name; non-member → «Привет! Доступ выдаёт администратор.»
- [ ] **Step 8:** Run the checks.

---

### Task 6: Sign-in plugin on the Vercel server

**Files:** Create `server/src/telegram-login.ts`, `server/src/telegram-login.test.ts`. Modify `server/src/auth.ts`, `vitest.config.ts` (add `'server/**/*.test.ts'` to `include`), `.env.example` (add `TELEGRAM_BOT_USERNAME=`).

- [ ] **Step 1: Failing test** for the pure state machine:

```ts
// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/index.js', () => ({ db: {} }));
const { pollStatus } = await import('./telegram-login.js');

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const now = new Date('2026-12-05T12:00:00Z');
const row = (over: Partial<{ status: string; secretHash: string; expiresAt: Date }> = {}) => ({
  status: 'pending',
  secretHash: hash('s3cret'),
  expiresAt: new Date('2026-12-05T12:05:00Z'),
  ...over,
});

describe('pollStatus', () => {
  it('unknown request', () => expect(pollStatus(undefined, 's3cret', now)).toBe('invalid'));
  it('wrong secret', () => expect(pollStatus(row(), 'nope', now)).toBe('invalid'));
  it('pending', () => expect(pollStatus(row(), 's3cret', now)).toBe('pending'));
  it('approved', () => expect(pollStatus(row({ status: 'approved' }), 's3cret', now)).toBe('approved'));
  it('denied wins over expiry', () =>
    expect(pollStatus(row({ status: 'denied', expiresAt: new Date('2026-12-05T11:00:00Z') }), 's3cret', now)).toBe('denied'));
  it('used is invalid', () => expect(pollStatus(row({ status: 'used' }), 's3cret', now)).toBe('invalid'));
  it('expired', () => expect(pollStatus(row({ expiresAt: new Date('2026-12-05T11:59:59Z') }), 's3cret', now)).toBe('expired'));
});
```

- [ ] **Step 2:** Run `npx vitest run server` — FAIL.
- [ ] **Step 3: Implement** `server/src/telegram-login.ts`:

```ts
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
```

If the better-auth types disagree (e.g. `ctx.json` options, `createSession` arguments), follow the installed types in `node_modules/better-auth` and `node_modules/@better-auth/core`, keep the behaviour, and say what you changed.

- [ ] **Step 4:** `auth.ts`: `import { telegramLogin } from './telegram-login.js';` and `plugins: [telegramLogin()],` in `betterAuth({...})`.
- [ ] **Step 5:** Run the checks (including `npx tsc --noEmit -p server`).

---

### Task 7: «Войти через Telegram» on the sign-in screen

**Files:** Create `src/components/auth/TelegramLogin.tsx`. Modify `src/components/auth/AuthScreen.tsx`.

- [ ] **Step 1:** Component (styles from `AuthScreen.tsx`: zinc/amber, `text-xs`, `rounded-xl`):

```tsx
import React, { useEffect, useState } from 'react';
import { authClient } from '../../lib/auth-client';

type Started = { code: string; secret: string; url: string; expiresIn: number };
type Poll = { status: 'invalid' | 'pending' | 'denied' | 'expired' | 'ok' };

/** Sign-in through the bot: open the link, press «Войти» in Telegram, this page picks up the session. */
export const TelegramLogin: React.FC = () => {
  const [req, setReq] = useState<(Started & { until: number }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const start = async () => {
    setMessage(null);
    const { data } = await authClient.$fetch<Started>('/telegram/start', { method: 'POST' });
    if (!data?.url) return setMessage('Не удалось начать вход, попробуй ещё раз.');
    setReq({ ...data, until: Date.now() + data.expiresIn * 1000 });
  };

  useEffect(() => {
    if (!req) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      setNow(Date.now());
      const { data } = await authClient.$fetch<Poll>('/telegram/poll', { method: 'POST', body: { code: req.code, secret: req.secret } });
      if (stopped) return;
      if (data?.status === 'ok') return window.location.reload();
      if (data?.status === 'denied') {
        setReq(null);
        return setMessage('Вход отклонён в Telegram.');
      }
      if (data?.status === 'expired' || data?.status === 'invalid' || Date.now() > req.until) {
        setReq(null);
        return setMessage('Время вышло, начни вход заново.');
      }
      timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [req]);

  const left = req ? Math.max(0, Math.round((req.until - now) / 1000)) : 0;
  // Render: no request → button «Войти через Telegram» (onClick start). With a request →
  // link button «Открыть Telegram» (href=req.url, target=_blank, rel=noopener noreferrer),
  // text «Нажми «Войти» в боте. Осталось m:ss», and a text button «Отмена» (setReq(null)).
  // message → <p role="status"> under it.
};
```

Write the JSX described in the last comment (replace the comment).

- [ ] **Step 2:** In `AuthScreen.tsx`, only when `isLogin`, right after `</form>`: a divider with «или» and `<TelegramLogin />`.
- [ ] **Step 3:** Run the checks.

---

### Task 8: Docs and config

**Files:** `supabase/posts.env.example`, `repodocs/decisions.md`, `repodocs/data-model.md` (or the file `repodocs/project-context.manifest.json` maps to `data_model`), `repodocs/security.md`, `repodocs/architecture.md`.

- [ ] `posts.env.example`: `SITE_URL=https://marlex.vercel.app` with a comment «link in the bot's welcome message».
- [ ] `decisions.md`: ADR-012 «Вход через Telegram-бота и Telegram ID на user» (anchor `<a id="ADR-012"></a>`, same format as ADR-011): sessions are issued by a better-auth plugin on Vercel because only it has `BETTER_AUTH_SECRET`; the bot approves requests in the shared DB; Telegram Login Widget rejected (needs `/setdomain`, phone confirmation popup, no group flow).
- [ ] Data model: `user.telegram_id`, `telegram_login_requests`, `telegram_invites`; `post_members.telegram_user_id` removed.
- [ ] Security: the four bullets from the spec's «Безопасность».
- [ ] Architecture: one line that `server/src/telegram-login.ts` is the sign-in plugin and the bot handles groups.

---

### Task 9: Go-live (main session + user)

- [ ] Review the diff (`reviewer`), run checks (`runner`), `deno check` both functions, commit.
- [ ] Local smoke of the plugin: run the server against the real DB, `POST /api/auth/telegram/start` → url; `poll` with a wrong secret → `invalid`.
- [ ] User: SQL editor — run `drizzle/0002_telegram_groups_login.sql`; Vercel — add `TELEGRAM_BOT_USERNAME`.
- [ ] Main session (after the user's OK): `supabase secrets set SITE_URL=…`, deploy `posts-api` and `posts-bot` right after the migration; push the branch; user merges the PR (Vercel redeploys).
- [ ] User: make the bot an admin of the group; connect own Telegram on the site.
- [ ] Live checklist: `@бот выдай доступ` → two people answer → accounts and instructions; each signs in through Telegram; «Это не я» → site shows «Вход отклонён»; a post in the group; another member edits it («короче») → new version, cost on the author; «В канал» → author's channel; a non-member mentions the bot → «Нет доступа…»; an expired login link → «Ссылка для входа устарела…».
