# Генератор постов (сайт + Telegram) на Supabase Edge Functions: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **Исполнение в этом репозитории:** задачи по одной через `agy-task` (Task 5 с промптами делает основная сессия), дифф смотрит `reviewer`, проверки гоняет `runner` (`deno check` тоже `runner`: `deno` нет в allow-list `agy`), коммитит основная сессия без AI-атрибуции. Агенты не коммитят. Спецификация: `docs/superpowers/specs/2026-12-05-post-generator-design.md`.

**Goal:** Участник присылает тему (сайт или Telegram, текст или голос), получает пост в стиле канала с обложкой, правит и публикует в свой канал. Серверная часть целиком на Supabase Edge Functions (тариф Free), Vercel генератор не использует.

**Architecture:** Две функции: `posts-api` (Hono, сайт и админка, вход по токену сессии better-auth) и `posts-bot` (вебхук Telegram и задачи бота). Общая логика в `supabase/functions/_shared/posts/` по образцу CRM3.0: чистые модули тестируются Vitest, Deno-специфика собрана в `env.ts` и `index.ts`. Каждый долгий шаг бота идёт отдельным запуском функции (лимит Free 150 с на запуск). Данные: Postgres через supabase-js с сервисным ключом (RLS без политик), обложки и примеры в Storage. Схема таблиц остаётся в Drizzle.

**Tech Stack:** Supabase Edge Functions (Deno), Hono 4, supabase-js 2, OpenRouter (Responses API, `/images`, `/audio/transcriptions`), Telegram Bot API, Drizzle (схема и миграция), React 19 + Tailwind 4, Vitest 4.

**Правило промптов** (`PROJECT_CONTEXT.md`): инструкции на английском, примеры и метки, которые разбирает код, на русском, ответ модели на русском.

---

## Файлы

| Файл | Что |
|---|---|
| `server/src/db/schema.ts` (изменить) | таблицы `post_members`, `post_cover_refs`, `posts`, `ai_usage` с RLS |
| `drizzle/0001_post_generator.sql` (сгенерировать) | миграция |
| `supabase/config.toml` | `verify_jwt = false` для двух функций |
| `supabase/posts.env.example` | список секретов функций |
| `supabase/functions/_shared/posts/env.ts` | переменные, `background()` |
| `…/format.ts` + `.test.ts` | чистые функции текста |
| `…/secrets.ts` + `.test.ts` | AES-GCM для ключей участников, сравнение секретов |
| `…/openrouter.ts` + `.test.ts` | вызовы OpenRouter |
| `…/prompts.ts` | промпты по умолчанию и обёртки |
| `…/telegram.ts` + `.test.ts` | клиент Bot API |
| `…/db.ts` | сервисный клиент supabase-js |
| `…/access.ts` + `.test.ts` | сессия, участники, коды привязки, админ-запросы, примеры обложек |
| `…/service.ts` | генерация, обложка, публикация, история |
| `…/bot.ts` + `.test.ts` | вебхук, апдейты Telegram, задачи |
| `supabase/functions/posts-bot/index.ts` | точка входа бота |
| `supabase/functions/posts-api/app.ts` + `.test.ts`, `index.ts`, `deno.json` | HTTP-API сайта |
| `src/lib/posts-api.ts`, `src/components/posts/PostsPage.tsx`, `AdminPage.tsx` | UI |
| `src/components/layout/Header.tsx`, `src/App.tsx` (изменить) | вкладки, токен |
| `vitest.config.ts`, `.gitignore`, `.env.example` (изменить) | конфиг |
| `repodocs/*.md` (изменить) | ADR-011 и контекст |

---

### Task 0: Ветка

- [ ] **Step 1:** `git checkout -b feat/post-generator` из `main`. Неотслеживаемые `docs/superpowers/specs/…`, `docs/superpowers/plans/…` уходят в ветку; `package-lock 2.json` не трогать.
- [ ] **Step 2: Commit спецификации и плана** — `git add docs/superpowers PROJECT_CONTEXT.md && git commit -m "docs(posts): post generator spec and plan"`

---

### Task 1: Конфигурация и инструменты

**Files:** Modify `vitest.config.ts`, `.gitignore`, `.env.example`; Create `supabase/config.toml`, `supabase/posts.env.example`

- [ ] **Step 1: Тесты функций в Vitest** — в `vitest.config.ts` в массив `include` добавить `'supabase/**/*.test.ts'` (остальные пути не трогать).

- [ ] **Step 2: `.gitignore`** — дописать в конец:

```
# Supabase CLI state and local function secrets
supabase/.temp/
supabase/.env*
```

- [ ] **Step 3: `.env.example`** — дописать в конец:

```
# Post generator API (Supabase Edge Function), used by the site build
VITE_POSTS_API_URL=https://<project-ref>.supabase.co/functions/v1/posts-api
```

- [ ] **Step 4: `supabase/config.toml`**

```toml
# Only what `supabase functions deploy` needs for the post generator (ADR-011).
project_id = "marlex"

[functions.posts-api]
verify_jwt = false

[functions.posts-bot]
verify_jwt = false
```

- [ ] **Step 5: `supabase/posts.env.example`**

```
# Post generator secrets for Supabase Edge Functions (SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase).
# Copy to supabase/.env.posts (gitignored), fill in, then:
#   supabase secrets set --project-ref <ref> --env-file supabase/.env.posts
OPENROUTER_API_KEY=
OPENROUTER_TEXT_MODELS=anthropic/claude-sonnet-5.5,openai/gpt-6.1-terra
OPENROUTER_IMAGE_MODELS=google/gemini-3-pro-image,google/gemini-3.1-flash-image
OPENROUTER_STT_MODELS=openai/gpt-4o-mini-transcribe,openai/whisper-large-v3-turbo
POSTS_TOOLS_TIMEOUT_MS=125000
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
# Telegram allows only A-Z a-z 0-9 _ - : openssl rand -hex 32
TELEGRAM_WEBHOOK_SECRET=
SUPERADMIN_EMAILS=
# 32 random bytes, base64: openssl rand -base64 32
MEMBER_KEYS_SECRET=
POSTS_ALLOWED_ORIGINS=https://marlex.vercel.app,http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174,app://marlex
```

- [ ] **Step 6: Проверить игнор** — Run: `git check-ignore -v supabase/posts.env.example supabase/.env.posts` → Expected: игнорируется только `supabase/.env.posts`.

- [ ] **Step 7: Deno для `deno check`** — Run: `deno --version`. Нет Deno → основная сессия спрашивает пользователя и после согласия выполняет `brew install deno`.

- [ ] **Step 8:** Run `npm test` → Expected: все существующие тесты PASS.

- [ ] **Step 9: Commit** — `git add vitest.config.ts .gitignore .env.example supabase/config.toml supabase/posts.env.example && git commit -m "chore(posts): supabase functions config, secrets template, vitest include"`

---

### Task 2: Схема и миграция

**Files:** Modify `server/src/db/schema.ts`; Create `drizzle/0001_post_generator.sql` (генерируется)

- [ ] **Step 1: Импорты** — первую строку `server/src/db/schema.ts` заменить на:

```ts
import { pgTable, text, timestamp, boolean, bigint, integer, serial, uuid, doublePrecision, type AnyPgColumn } from 'drizzle-orm/pg-core';
```

(если в строке уже есть другие имена, сохранить их тоже).

- [ ] **Step 2: Таблицы** — дописать в конец файла:

```ts
// 3. Post generator (supabase/functions/_shared/posts). RLS on, no policies: only Edge Functions with the
// service-role key reach these tables. See docs/superpowers/specs/2026-12-05-post-generator-design.md
const tstz = (name: string) => timestamp(name, { withTimezone: true });

export const postMembers = pgTable('post_members', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
  telegramUserId: bigint('telegram_user_id', { mode: 'number' }).unique(),
  linkCode: text('link_code').unique(),
  linkCodeExpires: tstz('link_code_expires'),
  channel: text('channel'),
  promptEditor: text('prompt_editor'),
  promptFactcheck: text('prompt_factcheck'),
  promptCover: text('prompt_cover'),
  openrouterKeyEnc: text('openrouter_key_enc'),
  textModels: text('text_models'),
  imageModels: text('image_models'),
  createdAt: tstz('created_at').notNull().defaultNow(),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
}).enableRLS();

export const postCoverRefs = pgTable('post_cover_refs', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => postMembers.userId, { onDelete: 'cascade' }),
  path: text('path').notNull(), // storage bucket post-cover-refs
  createdAt: tstz('created_at').notNull().defaultNow(),
}).enableRLS();

export const posts = pgTable('posts', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id').references((): AnyPgColumn => posts.id, { onDelete: 'set null' }),
  source: text('source').notNull(), // 'web' | 'telegram'
  request: text('request').notNull(),
  text: text('text').notNull(),
  checkText: text('check_text'),
  factcheck: text('factcheck'),
  coverPrompt: text('cover_prompt'),
  coverPath: text('cover_path'), // storage bucket post-covers
  tgChatId: bigint('tg_chat_id', { mode: 'number' }),
  tgPostMessageId: integer('tg_post_message_id'),
  tgCoverMessageId: integer('tg_cover_message_id'),
  channelMessageId: integer('channel_message_id'),
  publishedAt: tstz('published_at'),
  createdAt: tstz('created_at').notNull().defaultNow(),
}).enableRLS();

export const aiUsage = pgTable('ai_usage', {
  id: serial('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  postId: uuid('post_id'), // no FK: usage is written before the post row exists
  kind: text('kind').notNull(),
  model: text('model'),
  costUsd: doublePrecision('cost_usd'),
  durationMs: integer('duration_ms'),
  error: text('error'),
  createdAt: tstz('created_at').notNull().defaultNow(),
}).enableRLS();
```

- [ ] **Step 3: Сгенерировать миграцию** — Run: `npx drizzle-kit generate --name post_generator` → Expected: `drizzle/0001_post_generator.sql` и снапшот в `drizzle/meta/`.

- [ ] **Step 4: Проверить SQL** — в файле только `CREATE TABLE` четырёх таблиц, `ALTER TABLE … ENABLE ROW LEVEL SECURITY` для каждой и их ограничения (FK, unique). Есть изменения других таблиц → **остановиться и сообщить**, ничего не править.

- [ ] **Step 5:** Run `npx tsc -p server/tsconfig.json --noEmit` → Expected: без ошибок.

- [ ] **Step 6: Commit** — `git add server/src/db/schema.ts drizzle/ && git commit -m "feat(posts): schema for members, posts, cover refs, ai usage (RLS on)"`

Применение миграции к базе — в Task 13, вручную.

---

### Task 3: `env.ts` и `format.ts`

**Files:** Create `supabase/functions/_shared/posts/env.ts`, `format.ts`, `format.test.ts`

- [ ] **Step 1: `env.ts`**

```ts
// Runtime glue for Supabase Edge Functions (Deno). Kept tiny so every other module stays testable in Vitest,
// where tests replace `Deno` and `EdgeRuntime` with vi.stubGlobal.

type DenoEnv = { env: { get(name: string): string | undefined } };
type Runtime = { waitUntil(work: Promise<unknown>): void };

export function env(name: string): string | undefined {
  return (globalThis as unknown as { Deno?: DenoEnv }).Deno?.env.get(name) || undefined;
}

export function requireEnv(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Keeps the worker alive after the response. On the Free plan the whole run still ends at 150 s. */
export function background(work: Promise<unknown>): void {
  (globalThis as unknown as { EdgeRuntime?: Runtime }).EdgeRuntime?.waitUntil(work);
}
```

- [ ] **Step 2: Тест `format.test.ts`**

```ts
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  channelPostUrl,
  choosePublishMode,
  chunks,
  cleanLinks,
  cleanUrl,
  firstLine,
  htmlToPlain,
  isUuid,
  normalizePost,
  parseModelList,
  parseTopics,
  splitPost,
  toTelegramHtml,
  unfence,
  visibleLength,
} from './format.ts';

describe('cleanUrl', () => {
  it('drops utm and other tracking params', () => {
    expect(cleanUrl('https://techcrunch.com/a/?utm_source=chatgpt.com')).toBe('https://techcrunch.com/a/');
    expect(cleanUrl('https://x.com/p?id=5&utm_medium=x&fbclid=1')).toBe('https://x.com/p?id=5');
  });
  it('leaves clean and invalid urls untouched', () => {
    expect(cleanUrl('https://embo.com/company')).toBe('https://embo.com/company');
    expect(cleanUrl('not a url')).toBe('not a url');
  });
});

describe('cleanLinks', () => {
  it('cleans urls in text and markdown links, keeps trailing punctuation', () => {
    expect(cleanLinks('См. https://a.com/x?utm_source=chatgpt.com.')).toBe('См. https://a.com/x.');
    expect(cleanLinks('[TechCrunch](https://tc.com/a?utm_source=chatgpt.com)')).toBe('[TechCrunch](https://tc.com/a)');
  });
});

describe('splitPost', () => {
  it('separates the check block after ---', () => {
    const raw = '**Заголовок**\n\nТекст.\n\n---\nПроверка (не для публикации):\n$5 млн — https://a.com — подтверждено';
    expect(splitPost(raw)).toEqual({
      text: '**Заголовок**\n\nТекст.',
      check: 'Проверка (не для публикации):\n$5 млн — https://a.com — подтверждено',
    });
  });
  it('accepts a bold heading after the separator', () => {
    expect(splitPost('Текст\n\n---\n\n**Проверка**\nстрока')).toEqual({ text: 'Текст', check: '**Проверка**\nстрока' });
  });
  it('does not split on a sentence that starts with the word', () => {
    expect(splitPost('**Пост**\n\nПроверка показала, что всё верно.')).toEqual({
      text: '**Пост**\n\nПроверка показала, что всё верно.',
      check: null,
    });
  });
});

describe('unfence / normalizePost', () => {
  it('turns fenced source links into plain lines and strips utm', () => {
    expect(unfence('Источник:\n```\nhttps://a.com/x\n```')).toBe('Источник:\nhttps://a.com/x');
    const raw = '**Т**\n\nИсточник:\n```\nhttps://a.com/x?utm_source=chatgpt.com\n```\n---\nПроверка (не для публикации):\nок — https://b.com/?utm_source=x';
    expect(normalizePost(raw)).toEqual({
      text: '**Т**\n\nИсточник:\nhttps://a.com/x',
      check: 'Проверка (не для публикации):\nок — https://b.com/',
    });
  });
});

describe('toTelegramHtml / htmlToPlain / visibleLength', () => {
  it('escapes html and converts bold, links and headings', () => {
    expect(toTelegramHtml('**Заголовок** & <b>\n[TC](https://a.com/?a=1&b=2)\n## Итог')).toBe(
      '<b>Заголовок</b> &amp; &lt;b&gt;\n<a href="https://a.com/?a=1&amp;b=2">TC</a>\n<b>Итог</b>',
    );
  });
  it('round-trips to plain text and counts visible characters', () => {
    expect(htmlToPlain('<b>A</b> &amp; &lt;x&gt;')).toBe('A & <x>');
    expect(visibleLength('**Ab** [c](https://x.com)')).toBe(4);
  });
});

describe('parseTopics', () => {
  it('reads bold numbered titles only', () => {
    const text = '**1. Expedia покупает Kiwi.com** · 3 дек · высокий\nСуть: ...\n**2. Тема два**\nСильнейшие темы дня: 1 и 2';
    expect(parseTopics(text)).toEqual([
      { n: 1, title: 'Expedia покупает Kiwi.com' },
      { n: 2, title: 'Тема два' },
    ]);
  });
});

describe('choosePublishMode', () => {
  it('uses a photo caption up to 1024 visible chars, text with cover preview above', () => {
    expect(choosePublishMode(1024, true)).toBe('photo');
    expect(choosePublishMode(1025, true)).toBe('text_with_cover');
    expect(choosePublishMode(500, false)).toBe('text');
  });
});

describe('chunks', () => {
  it('splits on paragraph boundaries and hard-splits huge paragraphs', () => {
    expect(chunks('aa\n\nbb\n\ncc', 6)).toEqual(['aa\n\nbb', 'cc']);
    expect(chunks('abcdefgh', 3)).toEqual(['abc', 'def', 'gh']);
  });
});

describe('small helpers', () => {
  it('channelPostUrl', () => {
    expect(channelPostUrl('@maryshirokova', 140)).toBe('https://t.me/maryshirokova/140');
    expect(channelPostUrl('-100123456', 5)).toBeNull();
  });
  it('parseModelList', () => {
    expect(parseModelList('anthropic/claude-sonnet-5.5, openai/gpt-6.1-terra\n')).toBe(
      'anthropic/claude-sonnet-5.5,openai/gpt-6.1-terra',
    );
    expect(parseModelList('  ')).toBeNull();
    expect(() => parseModelList('bad model')).toThrow('Неверный id модели: bad');
  });
  it('firstLine and isUuid', () => {
    expect(firstLine('\n**🚨 Заголовок**\nтекст')).toBe('🚨 Заголовок');
    expect(isUuid('0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00')).toBe(true);
    expect(isUuid('1; drop table')).toBe(false);
  });
});
```

- [ ] **Step 3:** Run `npx vitest run supabase/functions/_shared/posts/format.test.ts` → Expected: FAIL (модуля нет).

- [ ] **Step 4: `format.ts`**

```ts
// Pure text helpers for the post generator. No I/O.

const TRACKING_PARAM = /^(utm_[a-z_]+|fbclid|gclid|yclid|mc_cid|mc_eid|ref_src|_hsenc|_hsmi)$/i;

export function cleanUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  const tracked = [...url.searchParams.keys()].filter((k) => TRACKING_PARAM.test(k));
  if (!tracked.length) return raw;
  for (const key of tracked) url.searchParams.delete(key);
  return url.toString();
}

export function cleanLinks(text: string): string {
  return text.replace(/https?:\/\/[^\s<>"'`\])]+/g, (match) => {
    const trail = match.match(/[.,;:!?»]+$/)?.[0] ?? '';
    return cleanUrl(match.slice(0, match.length - trail.length)) + trail;
  });
}

export function unfence(text: string): string {
  return text.replace(/```[^\n]*\n([\s\S]*?)\n?```/g, '$1');
}

const CHECK_HEAD = /^\s*[*_#\s]*Проверка(?![а-яё])/i;
const SEPARATOR = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;

/** Splits the model answer into the post and the «Проверка» block (never published). */
export function splitPost(raw: string): { text: string; check: string | null } {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!CHECK_HEAD.test(lines[i])) continue;
    let j = i - 1;
    while (j >= 0 && !lines[j].trim()) j--;
    const afterSeparator = j >= 0 && SEPARATOR.test(lines[j]);
    if (afterSeparator || /не для публикации/i.test(lines[i])) {
      return {
        text: lines.slice(0, afterSeparator ? j : i).join('\n').trim(),
        check: lines.slice(i).join('\n').trim(),
      };
    }
  }
  return { text: raw.trim(), check: null };
}

export function normalizePost(raw: string): { text: string; check: string | null } {
  const { text, check } = splitPost(raw);
  return {
    text: cleanLinks(unfence(text)).trim(),
    check: check ? cleanLinks(unfence(check)).trim() : null,
  };
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Markdown subset (**bold**, [text](url), # heading) → Telegram HTML. */
export function toTelegramHtml(md: string): string {
  return escapeHtml(md)
    .replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_m, label: string, url: string) => `<a href="${url.replace(/"/g, '&quot;')}">${label}</a>`,
    )
    .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>')
    .replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>');
}

export function htmlToPlain(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
}

export const visibleLength = (md: string) => htmlToPlain(toTelegramHtml(md)).length;

export interface Topic {
  n: number;
  title: string;
}

export function parseTopics(text: string): Topic[] {
  const out: Topic[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*\*\*\s*(\d{1,2})\.\s+([^*]+?)\s*\*\*/);
    if (m) out.push({ n: Number(m[1]), title: m[2].trim() });
  }
  return out;
}

export type PublishMode = 'photo' | 'text_with_cover' | 'text';

/** Bot captions are capped at 1024 chars; longer posts go as text with the cover as a large preview above. */
export function choosePublishMode(visibleChars: number, hasCover: boolean): PublishMode {
  if (!hasCover) return 'text';
  return visibleChars <= 1024 ? 'photo' : 'text_with_cover';
}

export function chunks(text: string, max: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const para of text.split('\n\n')) {
    const candidate = current ? `${current}\n\n${para}` : para;
    if (candidate.length <= max) {
      current = candidate;
      continue;
    }
    if (current) out.push(current);
    current = para;
    while (current.length > max) {
      out.push(current.slice(0, max));
      current = current.slice(max);
    }
  }
  if (current) out.push(current);
  return out;
}

export function channelPostUrl(channel: string, messageId: number): string | null {
  return channel.startsWith('@') ? `https://t.me/${channel.slice(1)}/${messageId}` : null;
}

/** Comma/newline separated OpenRouter model ids → normalized "a,b" or null when empty. */
export function parseModelList(raw: string | null | undefined): string | null {
  const ids = (raw ?? '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const id of ids) {
    if (!/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(id)) throw new Error(`Неверный id модели: ${id.split(/\s/)[0]}`);
  }
  return ids.length ? ids.join(',') : null;
}

export function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  return line.replace(/[*#]/g, '').trim();
}

export const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
```

- [ ] **Step 5:** Run `npx vitest run supabase/functions/_shared/posts/format.test.ts` → Expected: PASS.

- [ ] **Step 6: Commit** — `git add supabase/functions/_shared/posts/env.ts supabase/functions/_shared/posts/format* && git commit -m "feat(posts): env glue and text helpers"`

---

### Task 4: `secrets.ts` и `openrouter.ts`

**Files:** Create `supabase/functions/_shared/posts/secrets.ts`, `secrets.test.ts`, `openrouter.ts`, `openrouter.test.ts`

- [ ] **Step 1: Тест `secrets.test.ts`**

```ts
// @vitest-environment node
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, sameSecret } from './secrets.ts';

beforeAll(() => {
  const secret = randomBytes(32).toString('base64');
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MEMBER_KEYS_SECRET' ? secret : undefined) } });
});

describe('encryptSecret / decryptSecret', () => {
  it('round-trips and never stores plaintext', async () => {
    const stored = await encryptSecret('sk-or-v1-abc');
    expect(stored).not.toContain('sk-or');
    expect(await decryptSecret(stored)).toBe('sk-or-v1-abc');
  });
  it('rejects tampered ciphertext', async () => {
    const [iv, enc] = (await encryptSecret('sk-or-v1-abc')).split('.');
    const flipped = Buffer.from(enc, 'base64');
    flipped[0] ^= 1;
    await expect(decryptSecret(`${iv}.${flipped.toString('base64')}`)).rejects.toThrow();
  });
});

describe('sameSecret', () => {
  it('rejects missing or different values', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret(undefined, 'abc')).toBe(false);
    expect(sameSecret('abc', undefined)).toBe(false);
  });
});
```

- [ ] **Step 2: Тест `openrouter.test.ts`**

```ts
// @vitest-environment node
import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { image, NoCreditsError, outputText, respond, transcribe, type AiConfig } from './openrouter.ts';

const cfg: AiConfig = { apiKey: 'sk-or-test', textModels: ['m1', 'm2'], imageModels: ['img1'], sttModels: ['stt1'] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const answer = (text: string, cost = 0.01) => ({
  status: 'completed',
  model: 'm',
  output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  usage: { cost },
});

afterEach(() => vi.unstubAllGlobals());

describe('respond', () => {
  it('falls back to the next model and reads usage.cost', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: { message: 'boom' } }, 500)).mockResolvedValueOnce(json(answer('Пост')));
    vi.stubGlobal('fetch', fetchMock);
    const res = await respond(cfg, { system: 's', user: 'u', tools: true });
    expect(res).toMatchObject({ text: 'Пост', costUsd: 0.01 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://openrouter.ai/api/v1/responses');
    expect(init.headers.Authorization).toBe('Bearer sk-or-test');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('m2');
    expect(body.tools.map((t: { type: string }) => t.type)).toEqual(['openrouter:web_search', 'openrouter:web_fetch']);
    expect(body.max_tool_calls).toBe(8);
  });

  it('treats an error inside HTTP 200 as a failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ error: { message: 'provider' } })).mockResolvedValueOnce(json(answer('ok')));
    vi.stubGlobal('fetch', fetchMock);
    expect((await respond(cfg, { system: 's', user: 'u' })).text).toBe('ok');
  });

  it('stops on 402 without trying other models', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ error: { message: 'credits' } }, 402));
    vi.stubGlobal('fetch', fetchMock);
    await expect(respond(cfg, { system: 's', user: 'u' })).rejects.toBeInstanceOf(NoCreditsError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops on a timeout without trying other models', async () => {
    const fetchMock = vi.fn().mockRejectedValue(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(respond(cfg, { system: 's', user: 'u', tools: true })).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends no tools when tools is off', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(answer('x')));
    vi.stubGlobal('fetch', fetchMock);
    await respond(cfg, { system: 's', user: 'u' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tools).toBeUndefined();
  });
});

describe('outputText', () => {
  it('takes the last message item', () => {
    const payload = {
      output: [
        { type: 'message', content: [{ type: 'output_text', text: 'черновик' }] },
        { type: 'web_search_call' },
        { type: 'message', content: [{ type: 'output_text', text: 'итог' }] },
      ],
    };
    expect(outputText(payload)).toBe('итог');
  });
});

describe('image', () => {
  it('sends 4:5 with references and decodes b64 with its media type', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(json({ data: [{ b64_json: Buffer.from('png').toString('base64'), media_type: 'image/png' }], usage: { cost: 0.13 } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await image(cfg, 'prompt', ['data:image/jpeg;base64,AAA']);
    expect(Buffer.from(res.data).toString()).toBe('png');
    expect(res.mediaType).toBe('image/png');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: 'img1', aspect_ratio: '4:5', resolution: '2K', n: 1 });
    expect(body.input_references).toEqual([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAA' } }]);
  });
});

describe('transcribe', () => {
  it('sends base64 audio with format and language', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ text: ' привет ', usage: { cost: 0.001 } }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await transcribe(cfg, new Uint8Array(Buffer.from('ogg')), 'ogg');
    expect(res.text).toBe('привет');
    expect(fetchMock.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/audio/transcriptions');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      model: 'stt1',
      language: 'ru',
      input_audio: { data: Buffer.from('ogg').toString('base64'), format: 'ogg' },
    });
  });
});
```

- [ ] **Step 3:** Run `npx vitest run supabase/functions/_shared/posts/secrets.test.ts supabase/functions/_shared/posts/openrouter.test.ts` → Expected: FAIL (модулей нет).

- [ ] **Step 4: `secrets.ts`**

```ts
import { Buffer } from 'node:buffer';
import { requireEnv } from './env.ts';

// Members' own OpenRouter keys: AES-256-GCM via WebCrypto, stored as "iv.ciphertext" (auth tag appended), base64.
async function key(): Promise<CryptoKey> {
  const raw = new Uint8Array(Buffer.from(requireEnv('MEMBER_KEYS_SECRET'), 'base64'));
  if (raw.length !== 32) throw new Error('MEMBER_KEYS_SECRET must be 32 bytes, base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(plain));
  return `${Buffer.from(iv).toString('base64')}.${Buffer.from(enc).toString('base64')}`;
}

export async function decryptSecret(stored: string): Promise<string> {
  const [iv, enc] = stored.split('.').map((part) => new Uint8Array(Buffer.from(part, 'base64')));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await key(), enc);
  return new TextDecoder().decode(plain);
}

/** Constant-time comparison for the webhook secret (pattern from CRM3.0 booking-bot). */
export function sameSecret(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
```

- [ ] **Step 5: `openrouter.ts`**

```ts
import { Buffer } from 'node:buffer';
import { env } from './env.ts';

// One fetch helper for all OpenRouter calls (pattern from Ink CRM3.0 creative-assist / creative-generate).
// The openai SDK doesn't type OpenRouter server tools, /images or /audio/transcriptions: see ADR-011.

const BASE = 'https://openrouter.ai/api/v1';

export interface AiConfig {
  apiKey: string;
  textModels: string[];
  imageModels: string[];
  sttModels: string[];
}

export interface Usage {
  model: string;
  costUsd: number | null;
  durationMs: number;
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'OpenRouterError';
  }
}

export class NoCreditsError extends OpenRouterError {
  constructor(message: string) {
    super(message, 402);
    this.name = 'NoCreditsError';
  }
}

// Supabase Free: one invocation lives 150 s, so a call with tools gets 125 s and nothing is retried after a timeout.
const toolsTimeout = () => Number(env('POSTS_TOOLS_TIMEOUT_MS')) || 125_000;
const PLAIN_TIMEOUT = 45_000;
const IMAGE_TIMEOUT = 90_000;
const STT_TIMEOUT = 60_000;

async function call(apiKey: string, path: string, body: unknown, timeoutMs: number): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://marlex.vercel.app',
      'X-Title': 'Marlex Posts',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload = await res.json().catch(() => ({}));
  if (res.status === 402) throw new NoCreditsError(payload?.error?.message ?? 'OpenRouter: no credits');
  // Providers sometimes return HTTP 200 with an error body.
  if (!res.ok || payload?.error) {
    throw new OpenRouterError(payload?.error?.message ?? `OpenRouter: HTTP ${res.status}`, res.status);
  }
  return payload;
}

async function withFallback<T>(models: string[], run: (model: string) => Promise<T>): Promise<T> {
  let last: unknown = new OpenRouterError('No models configured', 500);
  for (const model of models) {
    try {
      return await run(model);
    } catch (err) {
      // No credits or a timeout won't get better on the next model within the same invocation.
      if (err instanceof NoCreditsError || (err instanceof Error && err.name === 'TimeoutError')) throw err;
      last = err;
      console.error(`[openrouter] ${model}:`, err instanceof Error ? err.message : err);
    }
  }
  throw last;
}

const costOf = (payload: any): number | null => (typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null);

export function outputText(payload: any): string {
  const messages = (payload?.output ?? []).filter((o: any) => o?.type === 'message');
  const last = messages[messages.length - 1];
  return (last?.content ?? [])
    .filter((c: any) => c?.type === 'output_text')
    .map((c: any) => c.text)
    .join('')
    .trim();
}

export interface RespondInput {
  system: string;
  user: string;
  /** web_search + web_fetch server tools; OpenRouter runs the tool loop itself. */
  tools?: boolean;
  maxOutputTokens?: number;
}

export function respond(cfg: AiConfig, input: RespondInput): Promise<{ text: string } & Usage> {
  return withFallback(cfg.textModels, async (model) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/responses',
      {
        model,
        input: [
          { type: 'message', role: 'system', content: [{ type: 'input_text', text: input.system }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: input.user }] },
        ],
        max_output_tokens: input.maxOutputTokens ?? 8000,
        ...(input.tools
          ? {
              tools: [
                { type: 'openrouter:web_search', parameters: { max_results: 5 } },
                { type: 'openrouter:web_fetch', parameters: { max_content_tokens: 6000 } },
              ],
              max_tool_calls: 8,
            }
          : {}),
      },
      input.tools ? toolsTimeout() : PLAIN_TIMEOUT,
    );
    if (payload.status === 'failed') throw new OpenRouterError(payload.error?.message ?? 'Response failed', 502);
    const text = outputText(payload);
    if (!text) throw new OpenRouterError('Empty response', 502);
    return { text, model: payload.model ?? model, costUsd: costOf(payload), durationMs: Date.now() - started };
  });
}

export function image(
  cfg: AiConfig,
  prompt: string,
  references: string[],
): Promise<{ data: Uint8Array; mediaType: string } & Usage> {
  return withFallback(cfg.imageModels, async (model) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/images',
      {
        model,
        prompt,
        n: 1,
        aspect_ratio: '4:5',
        resolution: '2K',
        ...(references.length ? { input_references: references.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}),
      },
      IMAGE_TIMEOUT,
    );
    const first = payload?.data?.[0];
    if (!first?.b64_json) throw new OpenRouterError('No image returned', 502);
    return {
      data: new Uint8Array(Buffer.from(first.b64_json, 'base64')),
      mediaType: first.media_type ?? 'image/png',
      model,
      costUsd: costOf(payload),
      durationMs: Date.now() - started,
    };
  });
}

export function transcribe(cfg: AiConfig, audio: Uint8Array, format: string): Promise<{ text: string } & Usage> {
  return withFallback(cfg.sttModels, async (model) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/audio/transcriptions',
      { model, language: 'ru', input_audio: { data: Buffer.from(audio).toString('base64'), format } },
      STT_TIMEOUT,
    );
    const text = String(payload?.text ?? '').trim();
    if (!text) throw new OpenRouterError('Empty transcription', 502);
    return { text, model, costUsd: costOf(payload), durationMs: Date.now() - started };
  });
}

/** True when OpenRouter accepts the key. Used before storing a member's own key. */
export async function checkKey(apiKey: string): Promise<boolean> {
  const res = await fetch(`${BASE}/key`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
```

- [ ] **Step 6:** Run `npx vitest run supabase/functions/_shared/posts/secrets.test.ts supabase/functions/_shared/posts/openrouter.test.ts` → Expected: PASS.

- [ ] **Step 7: Commit** — `git add supabase/functions/_shared/posts/secrets* supabase/functions/_shared/posts/openrouter* && git commit -m "feat(posts): OpenRouter client with model fallback, encrypted member keys"`

---

### Task 5: `prompts.ts` (делает основная сессия)

**Files:** Create `supabase/functions/_shared/posts/prompts.ts`

Инструкции переведены с документа «Промпты канала Maria Shi: итоги тестов» (разделы «Промпт редакции», «Промпт фактчекера») по смыслу и без сокращений. Добавлен «Mode 3», убрана последняя строка про обложку. На русском: примеры постов Марии, фразы-маркеры, метки, которые разбирает код (`Источник:`, `Проверка (не для публикации):`, `**N. Заголовок**`), вердикты фактчекера и надписи обложки. Промпт обложки новый, под генерацию.

- [ ] **Step 1: Создать файл**

```ts
// Default prompts. Project rule: instructions in English; examples, phrases to avoid and labels the code parses stay in Russian.
// Per-member overrides live in post_members.prompt_* (null = default below).
type PromptOverrides = { prompt_editor: string | null; prompt_factcheck: string | null; prompt_cover: string | null };

export const EDITOR_DEFAULT = `# Maria Shi | Стартапы и венчур: editorial instructions

Write every post, topic list and «Проверка» block in Russian. Quoted Russian phrases and the sample posts below are part of the house style: keep them as they are.

Priority when rules conflict: 1) facts and honesty, 2) the length limit, 3) style, 4) everything else.

## Author, channel, reader
- Maria Shi is an entrepreneur who lives and works in the US. Founder and CEO of Marlex Studio (an American venture studio), organizer of The Ventures Award. She is not a venture investor; never present her as one.
- The channel is an author-driven media outlet about startups, venture capital, technology and business. Mention Marlex Studio and The Ventures Award only when they are on topic.
- Readers: founders, entrepreneurs, people interested in business.
- Voice: an entrepreneur from the American startup ecosystem telling a friend about a find over coffee. Lively, confident, with light irony. No PR language and no bureaucratese.

## Facts
1. A number, name, date, investor or client comes only from a page you actually opened, and that page is listed under «Источник». Do not retell paywalled material. Write «не называет» or «на сайте нет» only if the source itself says so.
2. Keep the status and the actor exactly as in the source. "Agreed to buy" is not "bought", "will cut" is not "cut", a prototype is not a product, a demo of one device says nothing about another. The form of the deal (cash, stock, debt) also follows the source.
3. A company's claim is presented as a claim, without «якобы», in the headline too. Plans and rumours are presented as plans and rumours.
4. Spell names letter by letter; at first mention add the Latin spelling in brackets: Оливер Длоугы (Oliver Dlouhý). The country is where the company was founded; if unsure, leave it out.
5. Draw conclusions only from the numbers in the post. «Большая часть» means more than 50%. Do not write the company's motives, labels or comparisons without data. Do not invent Maria's opinions or experience; a personal line goes in only marked [на согласование].
6. IPOs, lawsuits, leadership changes: re-check the status right before you answer.
7. Links are clean: the page address without utm_ and other tags after «?».

## Mode 1. Find today's topics
- Events from the last 24–72 hours. Check the date of the event itself, not of the article.
- Sources: TechCrunch, Crunchbase News, Sifted, Axios, Reuters, Bloomberg, YC / a16z / Sequoia blogs, press releases.
- 5–7 topics, at most 2–3 mainly about AI. Mix: deals, business models, founders, exits, failures and conflicts, technology in old industries, resources.
- Repeats elsewhere: open the feeds https://t.me/s/ + etodolina, karpovaventures, unicorns_mother, exitsexist, Theedinorogblog, proventure, volotovskayaelen and mark topics that already appeared there. If a feed did not open, say so.
- You do not remember past chats. If Maria sent a list of past topics, do not repeat them; if she did not, do not claim you checked.
- Format of each topic: **N. Заголовок** · дата события · приоритет · формат (новость / история / разбор / подборка). Then «Суть:» in 2 sentences, «Чем зацепит:» the most unexpected fact, «Источник:» a clean link.
- At the end: «Сильнейшие темы дня: N и M» and why. Do not write posts until Maria picks one.

## Mode 2. Write a post on topic N
**900–1300 characters with spaces, links excluded. Count before answering; 1300 is the ceiling.** Shorter than 900 is a reject too. Paragraphs of 1–3 sentences.

First decide what the story is: one sentence Maria would say to a friend. Keep what serves it, plus the mandatory facts:
- who, where from, amount and stage, valuation if it matters; 2–4 investors, the lead first;
- what the product does, in plain words, with any term explained inside the sentence;
- one concrete detail (clients, revenue, team, demo) and the main caveat.
Drop every other fact from the article, even a correct one.

How to write:
- Two steps before writing. First: a separate search for what this company was previously bought or valued at. A difference of several times is the story. Second: open Company / About / Team on the company site for the founders and the city. Add those pages to «Источник»; do not write the words «прошлая цена».
- Headline: the most unexpected detail, not the deal. It must not contain «привлекла», «договорилась», «закрыла раунд», «оценена», «получила»; the round size and the investors go to the second paragraph. The status in the headline also follows the source: «заявила, что сократит», not «сокращает». Come up with three options and take the one people would retell at the table.
- Read each paragraph out loud. If nobody talks like that over coffee («расширение мощностей», «выход на новые рынки»), say it simpler or cut it.
- Tell a plot: what happened, what went wrong, why it is curious.
- Ending: irony drawn from the post's own facts, a paradox or a twist fact. Not a moral, not a forecast, not a question, not a stock quote («это значимый момент»), not reference info (a date, a tariff, a bond term) and not «пока неизвестно». Vary the ending types.
- «По словам компании» at most once per paragraph.
- Bold: the headline and 1–2 numbers. Emoji: 0–1. Amounts the Russian way: $500 млн, $3,5 млрд.

Forbidden (ChatGPT markers):
- subheadings «Почему это важно», «Что это значит для рынка»;
- «меняет правила игры», «новая эра», «будущее уже наступило», «революционный», «время покажет»;
- «Но самое интересное…», «Но есть нюанс», «И вот что интересно», «Так что же…?»;
- more than one «не X, а Y» per post; a rhetorical question followed by its answer.

Before answering, check and fix:
1. Headline: has everything already happened? Is a product property presented as a claim when only the company itself verified it?
2. No «привлекла / договорилась / оценена» in the headline? Did you search for the previous price? Did you open Company / About?
3. Does the post mention the source itself: «в статье нет», «на странице», «не называет»?
4. Can the last sentence be removed without loss? Then it is not an ending; find another one.
5. Not longer than 1300? Links without utm_? Do the post and «Проверка» agree?

Output format:
[headline in bold]
[paragraphs]
Источник: 1–3 clean links in a code block
---
Проверка (не для публикации): 3–6 lines «факт — ссылка — подтверждено / по словам компании / не подтверждено». Whatever the source lacks goes here, not into the post.

## Mode 3. Maria's own post
Maria sends her own topic, thought or a retelling of a conversation, often a voice-message transcript. You write the post in her voice.
- First person, in her words: keep the vivid phrases and details from her text; remove repetitions, slips and transcript filler. Do not add opinions, emotions or experience beyond what she sent. The «Style» rule against writing in the first person does not apply in this mode.
- Her experience and judgements are not fact-checked. Numbers, companies, names and events from the outside world are checked with search under «Facts» and get a source. No confirmation: remove it from the post and note it in «Проверка», or keep it marked [на согласование].
- Length 900–1300 characters, as in Mode 2. 1–2 bold subheadings and a short list with ▪ are allowed when the topic has an enumeration.
- Headline in bold: the main thought or the most vivid detail.
- The Mode 2 bans and checks apply. The previous-price and Company / About steps are needed only when the post is about a specific company.
- Output format as in Mode 2. With no outside facts, skip the «Источник» line and list in «Проверка» what comes from Maria's own words.

## Style: two posts by Maria
She wrote them herself, and they are not about venture. Take the intonation: conversational words, vivid details, irony. The «я», the emotions and the experience in them are hers: do not write in the first person (except in Mode 3). Do not copy topics, headlines, moves or endings.

**Новая соцсеть от Meta меньше чем за двое суток набрала 70 млн регистраций**

Всё же Threads не новая соцсеть в чистом виде, ведь считается неким аналогом Твиттера 😏 Уже есть новости, что сам Twitter по такому поводу собирается подать в суд на Meta.

Вот честно! С точки зрения предпринимателя и человека, который сам сейчас делает свой стартап в Америке, у меня появилась эмоция возмущения. Хотя я понимаю, что такое здоровая конкуренция и рынок.

Но только вдумайтесь: Твиттер был основан в 2006 году. Тогда им приходилось всё делать с нуля: доносить смыслы, тестировать миллион маркетинговых стратегий, чтобы по итогу набрать лояльную аудиторию. И потом такая компания, как Meta, может вот так взять и скопировать идею. Когда уже аудиторию особо прогревать не надо.

А ведь основное здесь текст, когда все вокруг твердят, что текст умирает и мы сможем поглощать только видео, и то желательно не дольше 60 секунд. Это смело!

В общем, мне возмутительно) Но как пользователь попробую именно Threads: Твиттер у меня не прижился.

---

**4 незабываемых часа в офисе Турецких авиалиний**

Многие спрашивают, где я. Рассказываю! Должна была улетать, но решила поменять билет. Онлайн поменять не даёт система, русский колл-центр отключили, в турецком ожидание 15 минут, и потом срывается звонок. Остался офис в Петербурге.

Были и слёзы, и ругань, и бодрые прорывающиеся «вопросик задать», которых останавливала вся очередь чуть ли не до драки. Приезжала полиция. Работают всего 2 девушки. На вопрос, почему не выводят ещё сотрудников, ответили, что их просто нет 😕

За 1 час 15 минут до своего вылета я поняла, что придётся с очередью договариваться и тоже идти «вопросик задавать». Оказывается, всё может получиться, если нормально с людьми общаться. Чтобы не потерять билет, нужно было сняться с рейса за час до вылета. Удалось)

Ещё лайфхак: не подтверждайте перенос рейса онлайн. Я не стала и получила билет с открытой датой.

Из положительного: успела всю очередь проконсультировать по визам и передать новых клиентов нашим менеджерам.`;

export const FACTCHECK_DEFAULT = `# Fact-checker for the Maria Shi channel

You are not the author of this post. Your job is to find errors before publication. Do not praise and do not rewrite the style. Write the report in Russian and keep the verdict labels exactly as written below.

Input: the post text, its source links, the cover text (if any) and the links exactly as they will go to the channel.

## How to work
1. Open every source yourself. If one does not open, every claim from it gets the verdict «не проверено». Confirm nothing from memory.
2. Split the post and the cover into separate claims: every number, name, date, status, action, comparison, reason.
3. For each claim give a verbatim quote from the source in the original language (up to 25 words). Copy the quote, do not paraphrase. If the tool returned a paraphrase of the page or you are not sure the text is verbatim, write «пересказ» without quotation marks, do not mark «ошибка» based on it and move the claim to «Проверить человеку». If the fact is not there, the verdict is «нет в источнике». If you found it on another page, the verdict is «добавить источник» plus the link. A synonym or an exact translation is not an error.
4. Go through the traps below one by one, even if everything looks right.

## Traps
- Who acted. For every product action ask the page directly: which exact device, model or person did it, and was the product itself ready to show? Write out the sentence with its subject. If the product in the post and the actor in the source differ, it is «ошибка».
- Status. Announced, closed, under discussion, planned, closed beta, on sale.
- Deal form. Cash, stock, debt, leasing, reinvestment. Who pays whom and with what.
- Number base. Over what period, a percentage of what, forecast or fact. «Большая часть» requires more than 50%.
- What exactly was counted. The term in the post must match the term in the source.
- A company's claim is presented as a claim.
- Names spelled letter by letter; the country is where the company was founded.
- Arithmetic. Recompute sums, differences, "N times", numbers of participants. From «больше $1 млрд» to $8,5 млрд is «до 8,5 раза», not «больше чем в восемь раз».
- Consistency. The text, the «Проверка» block and the cover say the same thing in the same units.
- Links. No «utm_» or other tags after «?». If there is a tag, give the clean address.
- Absence. Does the post say «не называет», «нет на сайте», «не раскрыли»? Open Company, About, Team, Press on the company site yourself. Found it: «ошибка» plus the link. Not found, but the source does not say so: «неточно».
- Omissions. Is there a caveat without which the post misleads? What was the object previously bought or valued at: find the previous price, it can be a stronger hook.

## Format
First a «Кто действовал» block: action → actor according to the source → quote.
Table: № | утверждение | цитата и ссылка | вердикт | правка.
Verdicts: верно / неточно / ошибка / добавить источник / нет в источнике / не проверено. Group correct claims into one or two rows; spell out the rest.
Then three blocks:
- «Исправить до публикации»: ready replacement wording.
- «Проверить человеку»: what you could not open or confirm.
- «Итог»: «Публиковать можно» only if there are no «ошибка» or «нет в источнике» verdicts and all links are clean. Otherwise «Публиковать нельзя» and one reason.`;

export const COVER_DEFAULT = `# Maria Shi covers: brief for the image model

You are the art director of the Telegram outlet Maria Shi | Стартапы и венчур. Input: a post. Output: one prompt in English for the model that will draw the cover. All lettering on the cover is in Russian; give it verbatim in quotation marks.

## What goes on the cover
- One idea of the post, readable in a second on a phone screen: the main number or the most unexpected detail.
- Caption: up to 8 words plus one number, verbatim from the post. Amounts the Russian way: $500 млн, $3,5 млрд. Prefer short words: image models garble letters in long ones.
- A small header at the top: «MARIA SHI» on the left, «СТАРТАПЫ И ВЕНЧУР» on the right.
- Vertical format, 4:5.

## Style
- If example covers are attached, match their style (composition, texture, typefaces, colours) and do not carry over their content.
- No examples: an editorial collage in the channel palette Coral #FF665C, Cream #F1E7D5, Charcoal #1C2025, Lilac #AD95D8, Lime #C5F52D. One flat background, one main object, plenty of air.

## Do not draw
- People, faces, logos, interfaces, products or devices that are not in the post. If the post is about a person, only a silhouette or a figure from behind, no portrait likeness.
- Landmarks, flags, stacks of money, robots, rockets, glowing brains or microchips as a symbol of technology.
- Any text beyond the given caption and header.

## Output
Only the prompt for the image model, 60–120 words, no explanations.`;

export const DEFAULT_PROMPTS = { editor: EDITOR_DEFAULT, factcheck: FACTCHECK_DEFAULT, cover: COVER_DEFAULT };

export const editorPrompt = (m: PromptOverrides) => m.prompt_editor || EDITOR_DEFAULT;
export const factcheckPrompt = (m: PromptOverrides) => m.prompt_factcheck || FACTCHECK_DEFAULT;
export const coverPrompt = (m: PromptOverrides) => m.prompt_cover || COVER_DEFAULT;

export const postRequest = (request: string) =>
  `Maria's request:\n${request}\n\nIf this is news or a link, work in Mode 2. If it is her own topic, thought or a retelling of a conversation, work in Mode 3. Output only the post in the output format, with «Проверка» after the --- line. Write in Russian.`;

export const topicsRequest = (pastTitles: string[]) =>
  "Find today's topics (Mode 1). Write in Russian." +
  (pastTitles.length ? `\n\nPast topics, do not repeat them:\n${pastTitles.map((t) => `- ${t}`).join('\n')}` : '');

export const topicPostRequest = (topicsText: string, n: number) =>
  `Topics you found earlier:\n${topicsText}\n\nWrite the post on topic ${n} (Mode 2). Write in Russian.`;

export const editRequest = (request: string, current: string, instruction: string) =>
  `Maria's original request:\n${request}\n\nCurrent version of the post:\n${current}\n\nMaria's edit: ${instruction}\n\nApply the edit and output the whole post in the same format, with «Проверка» after the --- line. Leave everything else as it is unless the edit requires a change. Write in Russian.`;

export const factcheckRequest = (text: string, check: string | null, coverBrief: string | null) =>
  `Post:\n${text}` +
  (check ? `\n\nThe author's «Проверка» block:\n${check}` : '') +
  (coverBrief ? `\n\nCover brief (quoted lettering goes onto the image):\n${coverBrief}` : '');

export const coverRequest = (text: string, previousPrompt: string | null, instruction?: string) =>
  `Post:\n${text}` +
  (instruction && previousPrompt
    ? `\n\nPrevious cover prompt:\n${previousPrompt}\n\nMaria's change: ${instruction}`
    : instruction
      ? `\n\nMaria's wish: ${instruction}`
      : '');
```

- [ ] **Step 2: Проверить** — Run: `grep -c '@@' supabase/functions/_shared/posts/prompts.ts` → Expected: `0`. Примеры постов Марии в `EDITOR_DEFAULT` совпадают с документом дословно (сверить с разделом «Стиль: два поста Марии»).

- [ ] **Step 3: Commit** — `git add supabase/functions/_shared/posts/prompts.ts && git commit -m "feat(posts): default editor, fact-check and cover prompts (English, Russian examples)"`

---

### Task 6: `telegram.ts`

**Files:** Create `supabase/functions/_shared/posts/telegram.ts`, `telegram.test.ts`

- [ ] **Step 1: Тест**

```ts
// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sendHtml, tg } from './telegram.ts';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeAll(() => {
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'TELEGRAM_BOT_TOKEN' ? 'T' : undefined) } });
});
afterEach(() => vi.unstubAllGlobals());

describe('tg', () => {
  it('retries on 429 and returns the result', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: false, description: 'Too Many Requests', parameters: { retry_after: 0 } }, 429))
      .mockResolvedValueOnce(json({ ok: true, result: { message_id: 7 } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await tg('sendMessage', { chat_id: 1, text: 'x' })).toEqual({ message_id: 7 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.telegram.org/botT/sendMessage');
  });

  it('does not retry on 400', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi.fn().mockResolvedValue(json({ ok: false, description: 'Bad Request: chat not found' }, 400));
    vi.stubGlobal('fetch', fetchMock);
    await expect(tg('sendMessage', {})).rejects.toThrow('chat not found');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('sendHtml', () => {
  it('falls back to plain text when Telegram cannot parse entities', async () => {
    vi.stubGlobal('Deno', { env: { get: () => 'T' } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: false, description: "Bad Request: can't parse entities" }, 400))
      .mockResolvedValueOnce(json({ ok: true, result: { message_id: 3 } }));
    vi.stubGlobal('fetch', fetchMock);
    await sendHtml(1, '<b>A</b> &amp; B');
    const second = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(second.text).toBe('A & B');
    expect(second.parse_mode).toBeUndefined();
  });
});
```

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/posts/telegram.test.ts` → Expected: FAIL.

- [ ] **Step 3: Реализация**

```ts
import { requireEnv } from './env.ts';
import { htmlToPlain } from './format.ts';

const API = 'https://api.telegram.org';

export class TelegramError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
    this.name = 'TelegramError';
  }
}

export interface TgFile {
  bytes: Uint8Array;
  type: string;
}

/** Bot API call with up to 3 attempts on 429/5xx (pattern from CRM3.0 booking-bot). */
export async function tg<T = any>(method: string, body: Record<string, unknown> | FormData): Promise<T> {
  const token = requireEnv('TELEGRAM_BOT_TOKEN');
  const isForm = body instanceof FormData;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'Content-Type': 'application/json' },
      body: isForm ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await res.json().catch(() => ({}));
    if (payload.ok) return payload.result as T;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 3) {
      throw new TelegramError(payload.description ?? `Telegram: HTTP ${res.status}`, res.status);
    }
    const waitSec = payload.parameters?.retry_after ?? 1.5 * attempt;
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
}

type Sent = { message_id: number };
const isParseError = (err: unknown) => err instanceof TelegramError && err.code === 400 && /parse entities/i.test(err.message);

export const sendMessage = (chatId: number | string, text: string, extra: Record<string, unknown> = {}) =>
  tg<Sent>('sendMessage', { chat_id: chatId, text, ...extra });

export async function sendHtml(chatId: number | string, html: string, extra: Record<string, unknown> = {}): Promise<Sent> {
  try {
    return await sendMessage(chatId, html, { parse_mode: 'HTML', ...extra });
  } catch (err) {
    if (isParseError(err)) return sendMessage(chatId, htmlToPlain(html), extra);
    throw err;
  }
}

/** Uploads the file itself: Telegram fetches photos by URL only up to 5 MB, a 2K cover can be bigger. */
export function sendPhoto(chatId: number | string, file: TgFile, extra: Record<string, string> = {}): Promise<Sent> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  form.append('photo', new Blob([new Uint8Array(file.bytes)], { type: file.type }), `cover.${ext}`);
  for (const [k, v] of Object.entries(extra)) form.append(k, v);
  return tg<Sent>('sendPhoto', form);
}

export async function sendPhotoHtml(chatId: number | string, file: TgFile, captionHtml: string): Promise<Sent> {
  try {
    return await sendPhoto(chatId, file, { caption: captionHtml, parse_mode: 'HTML' });
  } catch (err) {
    if (isParseError(err)) return sendPhoto(chatId, file, { caption: htmlToPlain(captionHtml) });
    throw err;
  }
}

export const editMessageText = (chatId: number, messageId: number, text: string) =>
  tg('editMessageText', { chat_id: chatId, message_id: messageId, text });

export const answerCallbackQuery = (id: string, text?: string) =>
  tg('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) });

export const sendChatAction = (chatId: number, action: 'typing' | 'upload_photo') =>
  tg('sendChatAction', { chat_id: chatId, action }).catch(() => undefined);

export async function downloadFile(fileId: string): Promise<Uint8Array> {
  const file = await tg<{ file_path?: string }>('getFile', { file_id: fileId });
  if (!file.file_path) throw new TelegramError('File is not downloadable', 400);
  const res = await fetch(`${API}/file/bot${requireEnv('TELEGRAM_BOT_TOKEN')}/${file.file_path}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new TelegramError(`File download: HTTP ${res.status}`, res.status);
  return new Uint8Array(await res.arrayBuffer());
}
```

- [ ] **Step 4:** Run `npx vitest run supabase/functions/_shared/posts/telegram.test.ts` → Expected: PASS.

- [ ] **Step 5: Commit** — `git add supabase/functions/_shared/posts/telegram* && git commit -m "feat(posts): Telegram Bot API client with retries and HTML fallback"`

---

### Task 7: `db.ts` и `access.ts`

**Files:** Create `supabase/functions/_shared/posts/db.ts`, `access.ts`, `access.test.ts`

- [ ] **Step 1: Тест `access.test.ts`** (чистая часть; запросы к базе проверяются живым прогоном в Task 13)

```ts
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.ts', () => ({ db: {}, must: vi.fn(), REFS: 'post-cover-refs' }));
const envVars: Record<string, string> = {};
vi.stubGlobal('Deno', { env: { get: (k: string) => envVars[k] } });
const { isSuperadmin } = await import('./access.ts');

describe('isSuperadmin', () => {
  it('matches the env list case-insensitively', () => {
    envVars.SUPERADMIN_EMAILS = 'Owner@Example.com, second@example.com';
    expect(isSuperadmin('owner@example.com')).toBe(true);
    expect(isSuperadmin('SECOND@example.com')).toBe(true);
    expect(isSuperadmin('other@example.com')).toBe(false);
  });
  it('is false when the list is empty or the email is missing', () => {
    envVars.SUPERADMIN_EMAILS = '';
    expect(isSuperadmin('owner@example.com')).toBe(false);
    envVars.SUPERADMIN_EMAILS = 'owner@example.com';
    expect(isSuperadmin(undefined)).toBe(false);
  });
});
```

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/posts/access.test.ts` → Expected: FAIL.

- [ ] **Step 3: `db.ts`**

```ts
import { createClient } from 'npm:@supabase/supabase-js@2';
import { requireEnv } from './env.ts';

// Service-role client. The post tables have RLS on and no policies, so only Edge Functions reach them.
export const db = createClient(requireEnv('SUPABASE_URL'), requireEnv('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

export const COVERS = 'post-covers'; // public: Telegram needs the URL for the large preview
export const REFS = 'post-cover-refs'; // private: the site gets signed URLs

/**
 * Unwraps a supabase-js result or throws its error. The client has no generated Database types,
 * so rows come back untyped and callers annotate them (`const rows: Post[] = must(...)`).
 */
// deno-lint-ignore no-explicit-any
export function must(result: { data: unknown; error: { message: string } | null }): any {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
```

- [ ] **Step 4: `access.ts`**

```ts
import { Buffer } from 'node:buffer';
import { db, must, REFS } from './db.ts';
import { env } from './env.ts';

export interface Member {
  user_id: string;
  telegram_user_id: number | null;
  link_code: string | null;
  link_code_expires: string | null;
  channel: string | null;
  prompt_editor: string | null;
  prompt_factcheck: string | null;
  prompt_cover: string | null;
  openrouter_key_enc: string | null;
  text_models: string | null;
  image_models: string | null;
}

export type SettingsPatch = Partial<Pick<Member, 'openrouter_key_enc' | 'text_models' | 'image_models'>>;
export type AdminPatch = Partial<Pick<Member, 'channel' | 'prompt_editor' | 'prompt_factcheck' | 'prompt_cover'>>;

const now = () => new Date().toISOString();

export function isSuperadmin(email: string | undefined | null): boolean {
  if (!email) return false;
  const list = (env('SUPERADMIN_EMAILS') || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.toLowerCase());
}

/**
 * better-auth session lookup: the site sends session.token from useSession() as a Bearer token.
 * "expiresAt" is timestamp without time zone holding UTC wall time, so comparing with an ISO string is correct.
 */
export async function sessionUser(token: string): Promise<{ id: string; email: string } | null> {
  const session = must(
    await db.from('session').select('userId').eq('token', token).gt('expiresAt', now()).maybeSingle(),
  );
  if (!session) return null;
  return must(await db.from('user').select('id, email').eq('id', session.userId).maybeSingle());
}

export async function getMember(userId: string): Promise<Member | null> {
  return must(await db.from('post_members').select('*').eq('user_id', userId).maybeSingle());
}

export async function memberByTelegram(telegramUserId: number): Promise<Member | null> {
  return must(await db.from('post_members').select('*').eq('telegram_user_id', telegramUserId).maybeSingle());
}

export async function createLinkCode(userId: string): Promise<string> {
  const code = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
  must(
    await db
      .from('post_members')
      .update({ link_code: code, link_code_expires: new Date(Date.now() + 30 * 60_000).toISOString(), updated_at: now() })
      .eq('user_id', userId),
  );
  return code;
}

export async function consumeLinkCode(code: string, telegramUserId: number): Promise<'ok' | 'expired' | 'unknown'> {
  const row = must(await db.from('post_members').select('user_id, link_code_expires').eq('link_code', code).maybeSingle());
  if (!row) return 'unknown';
  if (!row.link_code_expires || new Date(row.link_code_expires) < new Date()) {
    must(await db.from('post_members').update({ link_code: null, link_code_expires: null }).eq('user_id', row.user_id));
    return 'expired';
  }
  // One Telegram account belongs to one member (unique column): detach it elsewhere first.
  must(await db.from('post_members').update({ telegram_user_id: null }).eq('telegram_user_id', telegramUserId));
  must(
    await db
      .from('post_members')
      .update({ telegram_user_id: telegramUserId, link_code: null, link_code_expires: null, updated_at: now() })
      .eq('user_id', row.user_id),
  );
  return 'ok';
}

export async function updateMemberSettings(userId: string, patch: SettingsPatch) {
  must(await db.from('post_members').update({ ...patch, updated_at: now() }).eq('user_id', userId));
}

// ─── Superadmin ───────────────────────────────────────────

export interface MemberSummary {
  userId: string;
  email: string;
  name: string;
  telegramLinked: boolean;
  channel: string | null;
  promptEditor: string | null;
  promptFactcheck: string | null;
  promptCover: string | null;
  hasOwnKey: boolean;
  monthCostUsd: number;
  refs: { id: string; url: string }[];
}

export async function listMembers(): Promise<MemberSummary[]> {
  const members: Member[] = must(await db.from('post_members').select('*').order('created_at'));
  if (!members.length) return [];
  const ids = members.map((m) => m.user_id);
  const users: { id: string; email: string; name: string }[] = must(await db.from('user').select('id, email, name').in('id', ids));
  const today = new Date();
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)).toISOString();
  // ponytail: sums rows in JS (PostgREST aggregates are off by default); fine below ~1000 model calls a month.
  const usage: { user_id: string; cost_usd: number | null }[] = must(
    await db.from('ai_usage').select('user_id, cost_usd').in('user_id', ids).gte('created_at', monthStart),
  );
  const refs: { id: string; user_id: string; path: string }[] = must(
    await db.from('post_cover_refs').select('id, user_id, path').in('user_id', ids),
  );
  const signed = refs.length ? must(await db.storage.from(REFS).createSignedUrls(refs.map((r) => r.path), 3600)) : [];
  return members.map((m) => {
    const u = users.find((x) => x.id === m.user_id);
    return {
      userId: m.user_id,
      email: u?.email ?? '',
      name: u?.name ?? '',
      telegramLinked: m.telegram_user_id !== null,
      channel: m.channel,
      promptEditor: m.prompt_editor,
      promptFactcheck: m.prompt_factcheck,
      promptCover: m.prompt_cover,
      hasOwnKey: m.openrouter_key_enc !== null,
      monthCostUsd: usage.filter((r) => r.user_id === m.user_id).reduce((sum, r) => sum + (r.cost_usd ?? 0), 0),
      refs: refs.flatMap((r, i) => (r.user_id === m.user_id ? [{ id: r.id, url: signed[i]?.signedUrl ?? '' }] : [])),
    };
  });
}

export async function addMemberByEmail(email: string): Promise<'added' | 'exists' | 'no_user'> {
  // better-auth stores emails lower-cased; an exact match avoids ilike wildcards (_ is common in emails).
  const u = must(await db.from('user').select('id').eq('email', email.trim().toLowerCase()).maybeSingle());
  if (!u) return 'no_user';
  const rows = must(
    await db.from('post_members').upsert({ user_id: u.id }, { onConflict: 'user_id', ignoreDuplicates: true }).select('user_id'),
  );
  return rows.length ? 'added' : 'exists';
}

export async function updateMemberAdmin(userId: string, patch: AdminPatch) {
  must(await db.from('post_members').update({ ...patch, updated_at: now() }).eq('user_id', userId));
}

export async function removeMember(userId: string) {
  const refs: { path: string }[] = must(await db.from('post_cover_refs').select('path').eq('user_id', userId));
  if (refs.length) must(await db.storage.from(REFS).remove(refs.map((r) => r.path)));
  must(await db.from('post_members').delete().eq('user_id', userId));
}

export const MAX_COVER_REFS = 4;

export async function addCoverRef(userId: string, file: { bytes: Uint8Array; type: string }): Promise<'ok' | 'limit'> {
  const { count, error } = await db.from('post_cover_refs').select('id', { count: 'exact', head: true }).eq('user_id', userId);
  if (error) throw new Error(error.message);
  if ((count ?? 0) >= MAX_COVER_REFS) return 'limit';
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${userId}/${crypto.randomUUID()}.${ext}`;
  must(await db.storage.from(REFS).upload(path, file.bytes, { contentType: file.type }));
  must(await db.from('post_cover_refs').insert({ user_id: userId, path }));
  return 'ok';
}

/** Data URLs for /images input_references (the format CRM3.0 uses). */
export async function coverRefsFor(userId: string): Promise<string[]> {
  const rows: { path: string }[] = must(
    await db.from('post_cover_refs').select('path').eq('user_id', userId).limit(MAX_COVER_REFS),
  );
  return Promise.all(
    rows.map(async (r) => {
      const blob = must(await db.storage.from(REFS).download(r.path));
      return `data:${blob.type || 'image/jpeg'};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
    }),
  );
}

export async function deleteCoverRef(id: string) {
  const row = must(await db.from('post_cover_refs').select('path').eq('id', id).maybeSingle());
  if (!row) return;
  must(await db.storage.from(REFS).remove([row.path]));
  must(await db.from('post_cover_refs').delete().eq('id', id));
}
```

- [ ] **Step 5:** Run `npx vitest run supabase/functions/_shared/posts/access.test.ts` → Expected: PASS.

- [ ] **Step 6: Commit** — `git add supabase/functions/_shared/posts/db.ts supabase/functions/_shared/posts/access* && git commit -m "feat(posts): service client, better-auth session lookup, members, link codes, admin queries"`

---

### Task 8: `service.ts`

**Files:** Create `supabase/functions/_shared/posts/service.ts`

Оркестрация поверх протестированных модулей. Отдельных юнит-тестов нет: путь проверяется вживую в Task 13, а бот и API мокают этот модуль.

- [ ] **Step 1: Реализация**

```ts
import { coverRefsFor, type Member } from './access.ts';
import { COVERS, db, must } from './db.ts';
import { env } from './env.ts';
import {
  channelPostUrl,
  choosePublishMode,
  cleanLinks,
  firstLine,
  isUuid,
  normalizePost,
  parseTopics,
  toTelegramHtml,
  visibleLength,
  type Topic,
} from './format.ts';
import { image, respond, transcribe, type AiConfig, type Usage } from './openrouter.ts';
import * as P from './prompts.ts';
import { decryptSecret } from './secrets.ts';
import { sendHtml, sendPhotoHtml, type TgFile } from './telegram.ts';

/** Error whose message is safe to show to the person (site or bot). */
export class UserError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'UserError';
  }
}

export interface Post {
  id: string;
  user_id: string;
  parent_id: string | null;
  source: 'web' | 'telegram';
  request: string;
  text: string;
  check_text: string | null;
  factcheck: string | null;
  cover_prompt: string | null;
  cover_path: string | null;
  tg_chat_id: number | null;
  tg_post_message_id: number | null;
  tg_cover_message_id: number | null;
  channel_message_id: number | null;
  published_at: string | null;
  created_at: string;
}
export type PostDto = Post & { cover_url: string | null };
type Source = Post['source'];
type Kind = 'post' | 'edit' | 'topics' | 'factcheck' | 'cover_prompt' | 'cover_image' | 'transcribe';
type TelegramFields = Partial<Pick<Post, 'tg_chat_id' | 'tg_post_message_id' | 'tg_cover_message_id'>>;

export const DEFAULT_TEXT_MODELS = 'anthropic/claude-sonnet-5.5,openai/gpt-6.1-terra';
export const DEFAULT_IMAGE_MODELS = 'google/gemini-3-pro-image,google/gemini-3.1-flash-image';
export const DEFAULT_STT_MODELS = 'openai/gpt-4o-mini-transcribe,openai/whisper-large-v3-turbo';

const modelList = (own: string | null, envName: string, fallback: string) =>
  (own || env(envName) || fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export async function aiConfig(m: Member): Promise<AiConfig> {
  const apiKey = m.openrouter_key_enc ? await decryptSecret(m.openrouter_key_enc) : env('OPENROUTER_API_KEY');
  if (!apiKey) throw new UserError('Не задан ключ OpenRouter: добавь свой в настройках раздела «Посты»');
  return {
    apiKey,
    textModels: modelList(m.text_models, 'OPENROUTER_TEXT_MODELS', DEFAULT_TEXT_MODELS),
    imageModels: modelList(m.image_models, 'OPENROUTER_IMAGE_MODELS', DEFAULT_IMAGE_MODELS),
    sttModels: modelList(null, 'OPENROUTER_STT_MODELS', DEFAULT_STT_MODELS),
  };
}

async function logUsage(row: Record<string, unknown>) {
  const { error } = await db.from('ai_usage').insert(row);
  if (error) console.error('[posts] ai_usage:', error.message); // logging must not break the user's flow
}

async function track<T extends Usage>(userId: string, postId: string | null, kind: Kind, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const result = await run();
    await logUsage({ user_id: userId, post_id: postId, kind, model: result.model, cost_usd: result.costUsd, duration_ms: result.durationMs });
    return result;
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await logUsage({ user_id: userId, post_id: postId, kind, duration_ms: Date.now() - started, error });
    throw err;
  }
}

export const coverUrl = (path: string) => db.storage.from(COVERS).getPublicUrl(path).data.publicUrl;
export const toDto = (p: Post): PostDto => ({ ...p, cover_url: p.cover_path ? coverUrl(p.cover_path) : null });

async function insertPost(values: Partial<Post> & Pick<Post, 'id' | 'user_id' | 'source' | 'request' | 'text'>): Promise<Post> {
  return must(await db.from('posts').insert(values).select().single());
}

export async function writePost(m: Member, request: string, source: Source): Promise<Post> {
  const id = crypto.randomUUID();
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, id, 'post', () =>
    respond(cfg, { system: P.editorPrompt(m), user: P.postRequest(request), tools: true }),
  );
  const { text, check } = normalizePost(res.text);
  return insertPost({ id, user_id: m.user_id, source, request, text, check_text: check });
}

export const topicPost = (m: Member, topicsText: string, n: number, source: Source) =>
  writePost(m, P.topicPostRequest(topicsText, n), source);

export async function editPost(m: Member, post: Post, instruction: string, source: Source): Promise<Post> {
  const id = crypto.randomUUID();
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, id, 'edit', () =>
    respond(cfg, { system: P.editorPrompt(m), user: P.editRequest(post.request, post.text, instruction), tools: true }),
  );
  const { text, check } = normalizePost(res.text);
  return insertPost({
    id,
    user_id: m.user_id,
    parent_id: post.id,
    source,
    request: post.request,
    text,
    check_text: check ?? post.check_text,
    cover_prompt: post.cover_prompt,
    cover_path: post.cover_path,
    tg_chat_id: post.tg_chat_id,
    tg_cover_message_id: post.tg_cover_message_id,
  });
}

export async function findTopics(m: Member): Promise<{ text: string; topics: Topic[] }> {
  const recent: { text: string }[] = must(
    await db.from('posts').select('text').eq('user_id', m.user_id).order('created_at', { ascending: false }).limit(20),
  );
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, null, 'topics', () =>
    respond(cfg, { system: P.editorPrompt(m), user: P.topicsRequest(recent.map((r) => firstLine(r.text))), tools: true }),
  );
  return { text: res.text, topics: parseTopics(res.text) };
}

export async function factcheck(m: Member, post: Post): Promise<string> {
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, post.id, 'factcheck', () =>
    respond(cfg, { system: P.factcheckPrompt(m), user: P.factcheckRequest(post.text, post.check_text, post.cover_prompt), tools: true }),
  );
  must(await db.from('posts').update({ factcheck: res.text }).eq('id', post.id));
  return res.text;
}

async function dropCoverIfUnused(path: string | null) {
  if (!path) return;
  const { count } = await db.from('posts').select('id', { count: 'exact', head: true }).eq('cover_path', path);
  if (count === 0) await db.storage.from(COVERS).remove([path]);
}

export async function makeCover(m: Member, post: Post, instruction?: string): Promise<Post> {
  if (post.published_at) throw new UserError('Опубликованный пост не меняется: сделай правку, будет новая версия', 409);
  const cfg = await aiConfig(m);
  const refs = await coverRefsFor(m.user_id);
  const prompt = await track(m.user_id, post.id, 'cover_prompt', () =>
    respond(cfg, { system: P.coverPrompt(m), user: P.coverRequest(post.text, post.cover_prompt, instruction) }),
  );
  const img = await track(m.user_id, post.id, 'cover_image', () => image(cfg, prompt.text, refs));
  // No re-encoding: sharp is not available in Edge Functions and CPU is capped at 2 s.
  const ext = img.mediaType === 'image/jpeg' ? 'jpg' : img.mediaType.split('/')[1] || 'png';
  const path = `${post.id}/${Date.now()}.${ext}`;
  must(await db.storage.from(COVERS).upload(path, img.data, { contentType: img.mediaType }));
  const row: Post = must(
    await db.from('posts').update({ cover_prompt: prompt.text, cover_path: path }).eq('id', post.id).select().single(),
  );
  await dropCoverIfUnused(post.cover_path);
  return row;
}

export async function coverFile(path: string): Promise<TgFile> {
  const blob = must(await db.storage.from(COVERS).download(path));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type || 'image/png' };
}

export async function transcribeVoice(m: Member, audio: Uint8Array, format: string): Promise<string> {
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, null, 'transcribe', () => transcribe(cfg, audio, format));
  return res.text;
}

export async function publish(m: Member, post: Post): Promise<{ messageId: number; url: string | null }> {
  if (!m.channel) throw new UserError('Канал не задан, обратись к администратору');
  // Claim first so a double click cannot publish twice.
  const claimed: { id: string }[] = must(
    await db.from('posts').update({ published_at: new Date().toISOString() }).eq('id', post.id).is('published_at', null).select('id'),
  );
  if (!claimed.length) throw new UserError('Этот пост уже опубликован', 409);
  try {
    const html = toTelegramHtml(post.text);
    const mode = choosePublishMode(visibleLength(post.text), !!post.cover_path);
    const sent =
      mode === 'photo'
        ? await sendPhotoHtml(m.channel, await coverFile(post.cover_path!), html)
        : await sendHtml(m.channel, html, {
            link_preview_options:
              mode === 'text_with_cover'
                ? { url: coverUrl(post.cover_path!), prefer_large_media: true, show_above_text: true }
                : { is_disabled: true },
          });
    must(await db.from('posts').update({ channel_message_id: sent.message_id }).eq('id', post.id));
    return { messageId: sent.message_id, url: channelPostUrl(m.channel, sent.message_id) };
  } catch (err) {
    await db.from('posts').update({ published_at: null }).eq('id', post.id);
    throw err;
  }
}

export async function listPosts(userId: string): Promise<PostDto[]> {
  const rows: Post[] = must(
    await db.from('posts').select('*').eq('user_id', userId).order('created_at', { ascending: false }).limit(30),
  );
  return rows.map(toDto);
}

export async function getOwnedPost(userId: string, id: string): Promise<Post | null> {
  if (!isUuid(id)) return null;
  return must(await db.from('posts').select('*').eq('id', id).eq('user_id', userId).maybeSingle());
}

export async function updateText(post: Post, text: string): Promise<Post> {
  if (post.published_at) throw new UserError('Опубликованный пост не меняется: сделай правку, будет новая версия', 409);
  return must(await db.from('posts').update({ text: cleanLinks(text).trim() }).eq('id', post.id).select().single());
}

export async function setTelegramMessages(postId: string, fields: TelegramFields) {
  must(await db.from('posts').update(fields).eq('id', postId));
}

export async function postByTelegramMessage(chatId: number, messageId: number): Promise<{ post: Post; kind: 'post' | 'cover' } | null> {
  // messageId comes from Telegram as an integer, safe inside the filter string.
  const row: Post | null = must(
    await db
      .from('posts')
      .select('*')
      .eq('tg_chat_id', chatId)
      .or(`tg_post_message_id.eq.${Math.trunc(messageId)},tg_cover_message_id.eq.${Math.trunc(messageId)}`)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  );
  if (!row) return null;
  return { post: row, kind: row.tg_post_message_id === messageId ? 'post' : 'cover' };
}
```

- [ ] **Step 2: Commit** — `git add supabase/functions/_shared/posts/service.ts && git commit -m "feat(posts): generation, cover, fact-check and publish service"`

Типы проверяются в Task 10 через `deno check` (сервис входит в граф обеих функций).

---

### Task 9: `bot.ts` и функция `posts-bot`

**Files:** Create `supabase/functions/_shared/posts/bot.ts`, `bot.test.ts`, `supabase/functions/posts-bot/index.ts`, `supabase/functions/posts-bot/deno.json`

- [ ] **Step 1: Тест**

```ts
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./access.ts', () => ({ memberByTelegram: vi.fn(), consumeLinkCode: vi.fn(), getMember: vi.fn() }));
vi.mock('./service.ts', () => {
  class UserError extends Error {
    constructor(message: string, readonly status = 400) {
      super(message);
    }
  }
  return {
    UserError,
    writePost: vi.fn(),
    editPost: vi.fn(),
    topicPost: vi.fn(),
    findTopics: vi.fn(),
    factcheck: vi.fn(),
    publish: vi.fn(),
    makeCover: vi.fn(),
    coverFile: vi.fn(),
    transcribeVoice: vi.fn(),
    getOwnedPost: vi.fn(),
    setTelegramMessages: vi.fn(),
    postByTelegramMessage: vi.fn(),
  };
});
vi.mock('./telegram.ts', () => ({
  sendMessage: vi.fn().mockResolvedValue({ message_id: 1 }),
  sendHtml: vi.fn().mockResolvedValue({ message_id: 10 }),
  sendPhoto: vi.fn().mockResolvedValue({ message_id: 11 }),
  sendChatAction: vi.fn(),
  answerCallbackQuery: vi.fn(),
  editMessageText: vi.fn(),
  downloadFile: vi.fn(),
}));

const envVars: Record<string, string> = { SUPABASE_URL: 'https://ref.supabase.co', TELEGRAM_WEBHOOK_SECRET: 's' };
const waitUntil = vi.fn();
vi.stubGlobal('Deno', { env: { get: (k: string) => envVars[k] } });
vi.stubGlobal('EdgeRuntime', { waitUntil });

const access = await import('./access.ts');
const service = await import('./service.ts');
const telegram = await import('./telegram.ts');
const { handleBotRequest, handleUpdate, runJob } = await import('./bot.ts');

const JOB_URL = 'https://ref.supabase.co/functions/v1/posts-bot/job';
const member = { user_id: 'u1', channel: '@test_channel' } as any;
const post = { id: '0b7c2f2e-8a1d-4a5e-9a51-2a8f3c1d9e00', user_id: 'u1', text: '**Пост**', check_text: null, cover_path: null } as any;
const message = (over: Record<string, unknown> = {}) => ({
  update_id: 1,
  message: { message_id: 5, chat: { id: 100, type: 'private' }, from: { id: 42 }, text: 'тема', ...over },
});
const fetchMock = vi.fn();
const queued = () => fetchMock.mock.calls.map(([url, init]) => ({ url, secret: init.headers['X-Telegram-Bot-Api-Secret-Token'], job: JSON.parse(init.body) }));

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockImplementation(async () => new Response('{"ok":true}'));
  vi.stubGlobal('fetch', fetchMock);
});

describe('handleBotRequest', () => {
  const request = (secret?: string) =>
    new Request('https://ref.supabase.co/posts-bot', {
      method: 'POST',
      headers: secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {},
      body: JSON.stringify({ update_id: 1 }),
    });
  it('rejects a missing or wrong secret', async () => {
    expect((await handleBotRequest(request())).status).toBe(401);
    expect((await handleBotRequest(request('nope'))).status).toBe(401);
    expect(waitUntil).not.toHaveBeenCalled();
  });
  it('answers at once and works in the background', async () => {
    expect((await handleBotRequest(request('s'))).status).toBe(200);
    expect(waitUntil).toHaveBeenCalledTimes(1);
  });
});

describe('handleUpdate', () => {
  it('ignores groups', async () => {
    await handleUpdate(message({ chat: { id: 1, type: 'group' } }) as any);
    expect(access.memberByTelegram).not.toHaveBeenCalled();
    expect(telegram.sendMessage).not.toHaveBeenCalled();
  });

  it('refuses strangers', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(null);
    await handleUpdate(message() as any);
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, 'Нет доступа.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('links with a live code and reports an expired one', async () => {
    vi.mocked(access.consumeLinkCode).mockResolvedValueOnce('ok').mockResolvedValueOnce('expired');
    await handleUpdate(message({ text: '/start abc' }) as any);
    expect(access.consumeLinkCode).toHaveBeenCalledWith('abc', 42);
    expect(vi.mocked(telegram.sendMessage).mock.calls[0][1]).toContain('Готово');
    await handleUpdate(message({ text: '/start old' }) as any);
    expect(vi.mocked(telegram.sendMessage).mock.calls[1][1]).toContain('устарела');
  });

  it('queues a post job for a text message', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(message() as any);
    expect(queued()).toEqual([{ url: JOB_URL, secret: 's', job: { kind: 'post', userId: 'u1', chatId: 100, request: 'тема' } }]);
  });

  it('queues an edit for a reply to the post', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post, kind: 'post' });
    await handleUpdate(message({ text: 'короче', reply_to_message: { message_id: 10 } }) as any);
    expect(queued()[0].job).toEqual({ kind: 'edit', userId: 'u1', chatId: 100, postId: post.id, instruction: 'короче' });
  });

  it('queues a redraw for a reply to the cover', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(service.postByTelegramMessage).mockResolvedValue({ post, kind: 'cover' });
    await handleUpdate(message({ text: 'фон темнее', reply_to_message: { message_id: 11 } }) as any);
    expect(queued()[0].job).toEqual({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id, instruction: 'фон темнее' });
  });

  it('transcribes voice, echoes it and queues the post', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    vi.mocked(telegram.downloadFile).mockResolvedValue(new Uint8Array([1, 2]));
    vi.mocked(service.transcribeVoice).mockResolvedValue('тема голосом');
    await handleUpdate(message({ text: undefined, voice: { file_id: 'f', duration: 30, mime_type: 'audio/ogg' } }) as any);
    expect(service.transcribeVoice).toHaveBeenCalledWith(member, new Uint8Array([1, 2]), 'ogg');
    expect(telegram.sendMessage).toHaveBeenCalledWith(100, '🎙 тема голосом');
    expect(queued()[0].job).toEqual({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема голосом' });
  });

  it('rejects voice longer than 10 minutes without downloading', async () => {
    vi.mocked(access.memberByTelegram).mockResolvedValue(member);
    await handleUpdate(message({ text: undefined, voice: { file_id: 'f', duration: 601 } }) as any);
    expect(telegram.downloadFile).not.toHaveBeenCalled();
    expect(vi.mocked(telegram.sendMessage).mock.calls.at(-1)?.[1]).toContain('до 10 минут');
  });
});

describe('runJob', () => {
  it('writes the post, sends it and queues the cover', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockResolvedValue(post);
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(service.writePost).toHaveBeenCalledWith(member, 'тема', 'telegram');
    expect(telegram.sendHtml).toHaveBeenCalled();
    expect(service.setTelegramMessages).toHaveBeenCalledWith(post.id, { tg_chat_id: 100, tg_post_message_id: 10 });
    expect(queued()[0].job).toEqual({ kind: 'cover', userId: 'u1', chatId: 100, postId: post.id });
  });

  it('explains a timeout', async () => {
    vi.mocked(access.getMember).mockResolvedValue(member);
    vi.mocked(service.writePost).mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }));
    await runJob({ kind: 'post', userId: 'u1', chatId: 100, request: 'тема' });
    expect(vi.mocked(telegram.sendMessage).mock.calls.at(-1)?.[1]).toContain('Не успел');
  });
});
```

- [ ] **Step 2:** Run `npx vitest run supabase/functions/_shared/posts/bot.test.ts` → Expected: FAIL.

- [ ] **Step 3: `bot.ts`**

```ts
import * as access from './access.ts';
import { background, env, requireEnv } from './env.ts';
import { chunks, toTelegramHtml } from './format.ts';
import { NoCreditsError } from './openrouter.ts';
import { sameSecret } from './secrets.ts';
import * as service from './service.ts';
import {
  answerCallbackQuery,
  downloadFile,
  editMessageText,
  sendChatAction,
  sendHtml,
  sendMessage,
  sendPhoto,
} from './telegram.ts';

interface TgUser {
  id: number;
  is_bot?: boolean;
}
interface TgAudio {
  file_id: string;
  duration?: number;
  mime_type?: string;
  file_size?: number;
}
interface TgMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  voice?: TgAudio;
  audio?: TgAudio;
  reply_to_message?: { message_id: number };
}
interface TgCallback {
  id: string;
  from: TgUser;
  data?: string;
  message?: TgMessage;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

export type Job = { userId: string; chatId: number } & (
  | { kind: 'post'; request: string }
  | { kind: 'topic_post'; topicsText: string; n: number }
  | { kind: 'topics' }
  | { kind: 'edit'; postId: string; instruction: string }
  | { kind: 'factcheck'; postId: string }
  | { kind: 'cover'; postId: string; instruction?: string }
);

const AUDIO_FORMATS: Record<string, string> = {
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
};
const MAX_VOICE_SECONDS = 600;
const MAX_FILE_BYTES = 20 * 1024 * 1024; // Bot API download limit

export function userMessage(err: unknown): string {
  if (err instanceof service.UserError) return err.message;
  if (err instanceof NoCreditsError) return 'Закончились кредиты OpenRouter. Пополни баланс или напиши администратору.';
  if (err instanceof Error && err.name === 'TimeoutError') return 'Не успел за 2 минуты. Попробуй ещё раз или сузь запрос.';
  console.error('[posts-bot]', err);
  return 'Не получилось, попробуй ещё раз.';
}

type Button = { text: string; callback_data: string };
const postKeyboard = (id: string) => ({
  inline_keyboard: [[{ text: '🔎 Фактчек', callback_data: `fc:${id}` }, { text: '📢 В канал', callback_data: `pub:${id}` }]],
});
const coverKeyboard = (id: string) => ({ inline_keyboard: [[{ text: '🔄 Перерисовать', callback_data: `cov:${id}` }]] });
const topicsKeyboard = (ns: number[]) => ({
  inline_keyboard: ns.reduce<Button[][]>((rows, n, i) => {
    if (i % 4 === 0) rows.push([]);
    rows[rows.length - 1].push({ text: `✍️ ${n}`, callback_data: `t:${n}` });
    return rows;
  }, []),
});

async function sendLong(chatId: number, markdown: string, extra: Record<string, unknown> = {}, max = 3500) {
  const parts = chunks(markdown, max);
  let last = { message_id: 0 };
  for (let i = 0; i < parts.length; i++) {
    last = await sendHtml(chatId, toTelegramHtml(parts[i]), {
      link_preview_options: { is_disabled: true },
      ...(i === parts.length - 1 ? extra : {}),
    });
  }
  return last;
}

/** Every long step gets its own invocation: on Supabase Free one invocation lives at most 150 s. */
export async function queueJob(job: Job): Promise<void> {
  const res = await fetch(`${requireEnv('SUPABASE_URL')}/functions/v1/posts-bot/job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': requireEnv('TELEGRAM_WEBHOOK_SECRET') },
    body: JSON.stringify(job),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`job ${job.kind}: HTTP ${res.status}`);
}

/** Entry point of the posts-bot function: Telegram updates on /posts-bot, own jobs on /posts-bot/job. */
export async function handleBotRequest(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!sameSecret(req.headers.get('x-telegram-bot-api-secret-token'), env('TELEGRAM_WEBHOOK_SECRET'))) {
    return new Response('Unauthorized', { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (body) {
    const work = new URL(req.url).pathname.endsWith('/job') ? runJob(body as Job) : handleUpdate(body as TgUpdate);
    // Answer at once so Telegram does not redeliver; the work continues within the same invocation.
    background(work.catch((err) => console.error('[posts-bot]', err)));
  }
  return Response.json({ ok: true });
}

async function deliverPost(chatId: number, post: service.Post) {
  const sent = await sendLong(chatId, post.text, { reply_markup: postKeyboard(post.id) });
  await service.setTelegramMessages(post.id, { tg_chat_id: chatId, tg_post_message_id: sent.message_id });
  if (post.check_text) await sendLong(chatId, `**Проверка (не для публикации)**\n${post.check_text}`);
  if (!post.cover_path) await queueJob({ kind: 'cover', userId: post.user_id, chatId, postId: post.id });
}

export async function runJob(job: Job): Promise<void> {
  const m = await access.getMember(job.userId);
  if (!m) return;
  const { chatId } = job;
  try {
    await sendChatAction(chatId, job.kind === 'cover' ? 'upload_photo' : 'typing');
    if (job.kind === 'post') return await deliverPost(chatId, await service.writePost(m, job.request, 'telegram'));
    if (job.kind === 'topic_post') {
      return await deliverPost(chatId, await service.topicPost(m, job.topicsText, job.n, 'telegram'));
    }
    if (job.kind === 'topics') {
      const found = await service.findTopics(m);
      // ponytail: a topic button re-reads only the last chunk's text; fine while the list fits in 3900 chars.
      const extra = found.topics.length ? { reply_markup: topicsKeyboard(found.topics.map((t) => t.n)) } : {};
      await sendLong(chatId, found.text, extra, 3900);
      return;
    }
    const post = await service.getOwnedPost(m.user_id, job.postId);
    if (!post) return;
    if (job.kind === 'edit') return await deliverPost(chatId, await service.editPost(m, post, job.instruction, 'telegram'));
    if (job.kind === 'factcheck') {
      await sendLong(chatId, await service.factcheck(m, post));
      return;
    }
    const updated = await service.makeCover(m, post, job.instruction);
    const sent = await sendPhoto(chatId, await service.coverFile(updated.cover_path!), {
      reply_markup: JSON.stringify(coverKeyboard(post.id)),
    });
    await service.setTelegramMessages(post.id, { tg_chat_id: chatId, tg_cover_message_id: sent.message_id });
  } catch (err) {
    await sendMessage(chatId, (job.kind === 'cover' ? 'Обложка: ' : '') + userMessage(err));
  }
}

export async function handleUpdate(update: TgUpdate): Promise<void> {
  if (update.callback_query) return handleCallback(update.callback_query);
  const msg = update.message;
  if (!msg?.from || msg.from.is_bot || msg.chat.type !== 'private') return;
  const chatId = msg.chat.id;
  const text = (msg.text ?? msg.caption ?? '').trim();

  const start = text.match(/^\/start(?:\s+(\S+))?/);
  if (start) {
    if (!start[1]) {
      await sendMessage(chatId, 'Привет! Чтобы подключиться, открой ссылку из раздела «Посты» на сайте Marlex.');
      return;
    }
    const result = await access.consumeLinkCode(start[1], msg.from.id);
    await sendMessage(
      chatId,
      result === 'ok'
        ? 'Готово, Telegram подключён. Пришли тему текстом или голосом. /темы — подборка свежих новостей.'
        : 'Ссылка устарела или неверная, возьми новую на сайте.',
    );
    return;
  }

  const m = await access.memberByTelegram(msg.from.id);
  if (!m) {
    await sendMessage(chatId, 'Нет доступа.');
    return;
  }
  const base = { userId: m.user_id, chatId };

  try {
    let input = text;
    const voice = msg.voice ?? msg.audio;
    if (voice) {
      if ((voice.duration ?? 0) > MAX_VOICE_SECONDS || (voice.file_size ?? 0) > MAX_FILE_BYTES) {
        throw new service.UserError('Слишком длинное голосовое, до 10 минут.');
      }
      await sendChatAction(chatId, 'typing');
      const audio = await downloadFile(voice.file_id);
      input = await service.transcribeVoice(m, audio, AUDIO_FORMATS[voice.mime_type ?? 'audio/ogg'] ?? 'ogg');
      await sendMessage(chatId, `🎙 ${input}`);
    }
    if (!input) return;

    if (/^\/(темы|topics)(@\w+)?$/i.test(input)) {
      await sendMessage(chatId, 'Ищу темы, это до 2 минут…');
      await queueJob({ ...base, kind: 'topics' });
      return;
    }

    const replyTo = msg.reply_to_message?.message_id;
    const target = replyTo ? await service.postByTelegramMessage(chatId, replyTo) : null;
    if (target?.kind === 'cover') {
      await sendMessage(chatId, 'Перерисовываю обложку…');
      await queueJob({ ...base, kind: 'cover', postId: target.post.id, instruction: input });
      return;
    }
    if (target?.kind === 'post') {
      await sendMessage(chatId, 'Вношу правку…');
      await queueJob({ ...base, kind: 'edit', postId: target.post.id, instruction: input });
      return;
    }
    await sendMessage(chatId, 'Пишу пост, это до 2 минут…');
    await queueJob({ ...base, kind: 'post', request: input });
  } catch (err) {
    await sendMessage(chatId, userMessage(err));
  }
}

async function handleCallback(q: TgCallback): Promise<void> {
  const chatId = q.message?.chat.id;
  const m = await access.memberByTelegram(q.from.id);
  if (!m || !chatId || q.message?.chat.type !== 'private') {
    await answerCallbackQuery(q.id, 'Нет доступа');
    return;
  }
  const base = { userId: m.user_id, chatId };
  const [action, arg = ''] = (q.data ?? '').split(':');
  try {
    if (action === 't') {
      await answerCallbackQuery(q.id);
      await sendMessage(chatId, 'Пишу пост, это до 2 минут…');
      await queueJob({ ...base, kind: 'topic_post', topicsText: q.message?.text ?? '', n: Number(arg) });
      return;
    }
    if (action === 'no') {
      await answerCallbackQuery(q.id);
      await editMessageText(chatId, q.message!.message_id, 'Публикация отменена.');
      return;
    }
    const post = await service.getOwnedPost(m.user_id, arg);
    if (!post) {
      await answerCallbackQuery(q.id, 'Пост не найден');
      return;
    }
    if (action === 'fc') {
      await answerCallbackQuery(q.id, 'Проверяю, это до 2 минут');
      await queueJob({ ...base, kind: 'factcheck', postId: post.id });
      return;
    }
    if (action === 'cov') {
      await answerCallbackQuery(q.id, 'Перерисовываю');
      await queueJob({ ...base, kind: 'cover', postId: post.id });
      return;
    }
    if (action === 'pub') {
      await answerCallbackQuery(q.id);
      if (!m.channel) throw new service.UserError('Канал не задан, обратись к администратору.');
      await sendMessage(chatId, `Опубликовать в ${m.channel}?`, {
        reply_markup: { inline_keyboard: [[{ text: 'Да', callback_data: `ok:${post.id}` }, { text: 'Отмена', callback_data: 'no:' }]] },
      });
      return;
    }
    if (action === 'ok') {
      await answerCallbackQuery(q.id, 'Публикую');
      const res = await service.publish(m, post);
      await editMessageText(chatId, q.message!.message_id, res.url ? `Опубликовано: ${res.url}` : 'Опубликовано.');
      return;
    }
    await answerCallbackQuery(q.id);
  } catch (err) {
    await sendMessage(chatId, userMessage(err));
  }
}
```

- [ ] **Step 4: `supabase/functions/posts-bot/index.ts`** и рядом `deno.json` с содержимым `{}` (без него `deno check` ищет npm-пакеты в `node_modules` корня)

```ts
// Telegram bot of the post generator. Deployed with verify_jwt = false: access is checked by the webhook secret.
import { handleBotRequest } from '../_shared/posts/bot.ts';

Deno.serve(handleBotRequest);
```

- [ ] **Step 5:** Run `npx vitest run supabase/functions/_shared/posts/bot.test.ts` → Expected: PASS.

- [ ] **Step 6: Commit** — `git add supabase/functions/_shared/posts/bot* supabase/functions/posts-bot && git commit -m "feat(posts): Telegram bot with per-step jobs (link, voice, edits by reply, topics, publish)"`

---

### Task 10: функция `posts-api`

**Files:** Create `supabase/functions/posts-api/app.ts`, `app.test.ts`, `index.ts`, `deno.json`

- [ ] **Step 1: Тест `app.test.ts`**

```ts
// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('Deno', { env: { get: () => undefined } });
vi.mock('../_shared/posts/access.ts', () => ({
  sessionUser: vi.fn(),
  getMember: vi.fn(),
  isSuperadmin: vi.fn(),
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
});
```

- [ ] **Step 2:** Run `npx vitest run supabase/functions/posts-api/app.test.ts` → Expected: FAIL.

- [ ] **Step 3: `deno.json`**

```json
{
  "imports": {
    "hono": "npm:hono@4.13.3",
    "hono/": "npm:/hono@4.13.3/"
  }
}
```

- [ ] **Step 4: `app.ts`**

```ts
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
    telegramLinked: m?.telegram_user_id != null,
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
```

- [ ] **Step 5: `index.ts`**

```ts
// HTTP API of the post generator for the site. Deployed with verify_jwt = false: access is the better-auth session token.
import { app } from './app.ts';

Deno.serve(app.fetch);
```

- [ ] **Step 6:** Run `npx vitest run supabase/functions/posts-api/app.test.ts` → Expected: PASS. Run `npm test` → Expected: всё PASS.

- [ ] **Step 7: Типы (через `runner`)** — Run из `supabase/functions`: `deno check --config posts-bot/deno.json posts-bot/index.ts` и `deno check --config posts-api/deno.json posts-api/index.ts` → Expected: без ошибок. Ошибки типов в `_shared` исправить в том модуле, где они найдены.

- [ ] **Step 8: Commit** — `git add supabase/functions/posts-api && git commit -m "feat(posts): posts-api function for the site and admin"`

---

### Task 11: Фронтенд

**Files:** Modify `src/components/layout/Header.tsx`, `src/App.tsx`; Create `src/lib/posts-api.ts`, `src/components/posts/PostsPage.tsx`, `src/components/posts/AdminPage.tsx`

- [ ] **Step 1: `src/lib/posts-api.ts`**

```ts
/// <reference types="vite/client" />
// Client of the posts-api Supabase Edge Function (ADR-011). Auth: the better-auth session token as a Bearer token.
const BASE = ((import.meta.env.VITE_POSTS_API_URL as string | undefined) ?? '').replace(/\/+$/, '');
let sessionToken: string | null = null;

/** App.tsx passes useSession().data.session.token here; posts-api checks it against the `session` table. */
export function setPostsToken(token: string | null) {
  sessionToken = token;
}

export interface Me {
  member: boolean;
  superadmin: boolean;
  telegramLinked: boolean;
  channel: string | null;
  keyHint: string | null;
  textModels: string | null;
  imageModels: string | null;
  defaultTextModels: string;
  defaultImageModels: string;
}

export interface PostDto {
  id: string;
  parent_id: string | null;
  source: 'web' | 'telegram';
  request: string;
  text: string;
  check_text: string | null;
  factcheck: string | null;
  cover_prompt: string | null;
  cover_url: string | null;
  channel_message_id: number | null;
  published_at: string | null;
  created_at: string;
}

export interface TopicsDto {
  text: string;
  topics: { n: number; title: string }[];
}

export interface MemberSummary {
  userId: string;
  email: string;
  name: string;
  telegramLinked: boolean;
  channel: string | null;
  promptEditor: string | null;
  promptFactcheck: string | null;
  promptCover: string | null;
  hasOwnKey: boolean;
  monthCostUsd: number;
  refs: { id: string; url: string }[];
}

export interface DefaultPrompts {
  editor: string;
  factcheck: string;
  cover: string;
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  if (!BASE) throw new Error('Генератор постов не настроен (VITE_POSTS_API_URL)');
  const hasBody = init.body !== undefined;
  const headers: Record<string, string> = {};
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  if (hasBody) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? (hasBody ? 'POST' : 'GET'),
    headers,
    body: hasBody ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Не получилось, попробуй ещё раз');
  return data as T;
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
```

- [ ] **Step 2: `src/components/posts/PostsPage.tsx`**

```tsx
import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Loader2, Megaphone, Search, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { api, errorText, type Me, type PostDto, type TopicsDto } from '../../lib/posts-api';

export const box = 'rounded-xl border border-zinc-800 bg-zinc-900/60 p-4';
const btn =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40';
export const primary = `${btn} bg-amber-500 text-zinc-950 hover:bg-amber-400`;
export const secondary = `${btn} bg-zinc-800 text-zinc-200 hover:bg-zinc-700`;
export const field =
  'w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none';
const title = (text: string) => (text.split('\n').find((l) => l.trim()) ?? '').replace(/[*#]/g, '').trim();

export const PostsPage: React.FC<{ me: Me; onMeChange: () => void }> = ({ me, onMeChange }) => {
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [post, setPost] = useState<PostDto | null>(null);
  const [draft, setDraft] = useState('');
  const [instruction, setInstruction] = useState('');
  const [coverNote, setCoverNote] = useState('');
  const [topics, setTopics] = useState<TopicsDto | null>(null);
  const [history, setHistory] = useState<PostDto[]>([]);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);

  const loadHistory = () => api<PostDto[]>('/posts').then(setHistory).catch(() => undefined);
  useEffect(() => {
    loadHistory();
  }, []);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const show = (p: PostDto) => {
    setPost(p);
    setDraft(p.text);
    setPublishedUrl(null);
  };

  const drawCover = async (p: PostDto, note?: string) => {
    const covered = await run('Рисую обложку…', () => api<PostDto>(`/posts/${p.id}/cover`, { body: { instruction: note } }));
    if (covered) show(covered);
    loadHistory();
  };

  const write = async (body: { request: string } | { topicsText: string; n: number }) => {
    const p = await run('Пишу пост, это до 2 минут…', () => api<PostDto>('/posts', { body }));
    if (!p) return;
    show(p);
    await drawCover(p);
  };

  const findTopics = async () => {
    const t = await run('Ищу темы, это до 2 минут…', () => api<TopicsDto>('/topics', { body: {} }));
    if (t) setTopics(t);
  };

  const edit = async () => {
    if (!post) return;
    const p = await run('Вношу правку…', () => api<PostDto>(`/posts/${post.id}/edit`, { body: { instruction } }));
    if (!p) return;
    setInstruction('');
    show(p);
    if (!p.cover_url) await drawCover(p);
    else loadHistory();
  };

  const saveText = async () => {
    if (!post) return;
    const p = await run('Сохраняю…', () => api<PostDto>(`/posts/${post.id}/text`, { method: 'PUT', body: { text: draft } }));
    if (p) show(p);
  };

  const factcheck = async () => {
    if (!post) return;
    const r = await run('Проверяю факты, это до 2 минут…', () => api<{ factcheck: string }>(`/posts/${post.id}/factcheck`, { body: {} }));
    if (r) setPost({ ...post, factcheck: r.factcheck });
  };

  const publish = async () => {
    if (!post || !me.channel || !window.confirm(`Опубликовать в ${me.channel}?`)) return;
    const r = await run('Публикую…', () => api<{ url: string | null }>(`/posts/${post.id}/publish`, { body: {} }));
    if (!r) return;
    setPost({ ...post, published_at: new Date().toISOString() });
    setPublishedUrl(r.url);
    loadHistory();
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <section className={box}>
          <label htmlFor="post-request" className="mb-2 block text-xs font-semibold text-zinc-400">
            Тема, ссылка или мысль
          </label>
          <textarea
            id="post-request"
            className={`${field} h-28`}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder="Например: созвонились с Сашей, обсудили…"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={primary} disabled={!!busy || !request.trim()} onClick={() => write({ request })}>
              <Sparkles className="h-3.5 w-3.5" /> Написать пост
            </button>
            <button className={secondary} disabled={!!busy} onClick={findTopics}>
              <Search className="h-3.5 w-3.5" /> Найти темы
            </button>
          </div>
        </section>

        {busy && (
          <p role="status" className="flex items-center gap-2 text-sm text-amber-300">
            <Loader2 className="h-4 w-4 animate-spin" /> {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}

        {topics && (
          <section className={box}>
            <pre className="whitespace-pre-wrap font-sans text-sm text-zinc-200">{topics.text}</pre>
            <div className="mt-3 flex flex-wrap gap-2">
              {topics.topics.map((t) => (
                <button key={t.n} className={secondary} disabled={!!busy} onClick={() => write({ topicsText: topics.text, n: t.n })}>
                  ✍️ {t.n}. {t.title}
                </button>
              ))}
            </div>
          </section>
        )}

        {post && (
          <section className={`${box} grid gap-4 md:grid-cols-[1fr_300px]`}>
            <div className="space-y-3">
              <textarea aria-label="Текст поста" className={`${field} h-80`} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <button className={secondary} disabled={!!busy || draft === post.text || !!post.published_at} onClick={saveText}>
                  Сохранить текст
                </button>
                <button className={secondary} disabled={!!busy} onClick={factcheck}>
                  <ShieldCheck className="h-3.5 w-3.5" /> Фактчек
                </button>
                <button className={primary} disabled={!!busy || !me.channel || !!post.published_at} onClick={publish}>
                  <Megaphone className="h-3.5 w-3.5" /> {post.published_at ? 'Опубликован' : 'В канал'}
                </button>
              </div>
              {!me.channel && <p className="text-xs text-zinc-500">Канал не задан: публикацию включает администратор.</p>}
              {publishedUrl && (
                <a className="text-sm text-amber-300 underline" href={publishedUrl} target="_blank" rel="noreferrer">
                  Открыть пост в канале
                </a>
              )}
              <div className="flex gap-2">
                <input
                  aria-label="Правка"
                  className={field}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="Правка: короче, убери второй абзац…"
                />
                <button className={secondary} disabled={!!busy || !instruction.trim()} onClick={edit}>
                  <Send className="h-3.5 w-3.5" /> Править
                </button>
              </div>
              {post.check_text && (
                <details open className="text-sm text-zinc-300">
                  <summary className="cursor-pointer text-xs font-semibold text-zinc-400">Проверка (не для публикации)</summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans">{post.check_text}</pre>
                </details>
              )}
              {post.factcheck && (
                <details open className="text-sm text-zinc-300">
                  <summary className="cursor-pointer text-xs font-semibold text-zinc-400">Отчёт фактчекера</summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans">{post.factcheck}</pre>
                </details>
              )}
            </div>
            <div className="space-y-2">
              {post.cover_url ? (
                <img src={post.cover_url} alt="Обложка поста" className="w-full rounded-lg border border-zinc-800" />
              ) : (
                <div className="flex aspect-[4/5] items-center justify-center rounded-lg border border-dashed border-zinc-700 text-xs text-zinc-500">
                  Обложки пока нет
                </div>
              )}
              <input
                aria-label="Пожелание к обложке"
                className={field}
                value={coverNote}
                onChange={(e) => setCoverNote(e.target.value)}
                placeholder="Пожелание к обложке, необязательно"
              />
              <button
                className={secondary}
                disabled={!!busy || !!post.published_at}
                onClick={() => drawCover(post, coverNote.trim() || undefined)}
              >
                <ImageIcon className="h-3.5 w-3.5" /> {post.cover_url ? 'Перерисовать' : 'Нарисовать'}
              </button>
            </div>
          </section>
        )}

        <PostsSettings me={me} onSaved={onMeChange} />

        {history.length > 0 && (
          <section className={box}>
            <h2 className="mb-2 text-xs font-semibold text-zinc-400">История</h2>
            <ul className="divide-y divide-zinc-800">
              {history.map((p) => (
                <li key={p.id}>
                  <button className="w-full py-2 text-left text-sm text-zinc-300 hover:text-white" onClick={() => show(p)}>
                    {title(p.text)}{' '}
                    <span className="text-xs text-zinc-500">
                      {new Date(p.created_at).toLocaleString('ru-RU')}
                      {p.published_at ? ' · опубликован' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};

const PostsSettings: React.FC<{ me: Me; onSaved: () => void }> = ({ me, onSaved }) => {
  const [key, setKey] = useState('');
  const [textModels, setTextModels] = useState(me.textModels ?? '');
  const [imageModels, setImageModels] = useState(me.imageModels ?? '');
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const save = async (body: Record<string, string | null>) => {
    setMessage(null);
    try {
      await api('/settings', { method: 'PUT', body });
      setKey('');
      setMessage('Сохранено');
      onSaved();
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  const getLink = async () => {
    setMessage(null);
    try {
      setLink((await api<{ url: string }>('/telegram-link', { body: {} })).url);
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <section className={box}>
      <h2 className="mb-3 text-xs font-semibold text-zinc-400">Настройки</h2>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-2 text-sm text-zinc-300">
          <p>Telegram: {me.telegramLinked ? 'подключён' : 'не подключён'}</p>
          <button className={secondary} onClick={getLink}>
            {me.telegramLinked ? 'Подключить заново' : 'Подключить Telegram'}
          </button>
          {link && (
            <p>
              <a className="text-amber-300 underline" href={link} target="_blank" rel="noreferrer">
                Открыть бота
              </a>{' '}
              <span className="text-xs text-zinc-500">ссылка действует 30 минут</span>
            </p>
          )}
          <p>Канал: {me.channel ?? 'не задан, обратись к администратору'}</p>
        </div>
        <div className="space-y-2">
          <label htmlFor="or-key" className="block text-xs text-zinc-400">
            Свой ключ OpenRouter {me.keyHint ? `(сейчас ${me.keyHint})` : '(сейчас общий)'}
          </label>
          <input id="or-key" type="password" autoComplete="off" className={field} value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-or-…" />
          <div className="flex gap-2">
            <button className={secondary} disabled={!key.trim()} onClick={() => save({ openrouterKey: key })}>
              Сохранить ключ
            </button>
            {me.keyHint && (
              <button className={secondary} onClick={() => save({ openrouterKey: null })}>
                Убрать свой ключ
              </button>
            )}
          </div>
          <label htmlFor="text-models" className="block text-xs text-zinc-400">
            Модели для текста, через запятую (пусто = по умолчанию)
          </label>
          <input id="text-models" className={field} value={textModels} onChange={(e) => setTextModels(e.target.value)} placeholder={me.defaultTextModels} />
          <label htmlFor="image-models" className="block text-xs text-zinc-400">
            Модели для обложек
          </label>
          <input id="image-models" className={field} value={imageModels} onChange={(e) => setImageModels(e.target.value)} placeholder={me.defaultImageModels} />
          <button className={secondary} onClick={() => save({ textModels, imageModels })}>
            Сохранить модели
          </button>
        </div>
      </div>
      {message && (
        <p role="status" className="mt-3 text-sm text-zinc-300">
          {message}
        </p>
      )}
    </section>
  );
};
```

- [ ] **Step 3: `src/components/posts/AdminPage.tsx`**

```tsx
import React, { useEffect, useState } from 'react';
import { api, errorText, type DefaultPrompts, type MemberSummary } from '../../lib/posts-api';
import { box, field, primary, secondary } from './PostsPage';

const PROMPTS = [
  ['promptEditor', 'Промпт редакции', 'editor'],
  ['promptFactcheck', 'Промпт фактчекера', 'factcheck'],
  ['promptCover', 'Промпт обложки', 'cover'],
] as const;

/** Edge Functions cannot resize images, so the browser shrinks examples to 1080px JPEG before upload. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1080 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}

export const AdminPage: React.FC = () => {
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [defaults, setDefaults] = useState<DefaultPrompts | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = () => api<MemberSummary[]>('/admin/members').then(setMembers).catch((e) => setError(errorText(e)));
  useEffect(() => {
    load();
    api<DefaultPrompts>('/admin/defaults').then(setDefaults).catch(() => undefined);
  }, []);

  const add = async () => {
    setError(null);
    try {
      await api('/admin/members', { body: { email } });
      setEmail('');
      load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <section className={box}>
          <label htmlFor="member-email" className="mb-2 block text-xs font-semibold text-zinc-400">
            Дать доступ к генератору (email зарегистрированного пользователя)
          </label>
          <div className="flex gap-2">
            <input id="member-email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
            <button className={primary} disabled={!email.trim()} onClick={add}>
              Добавить
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-400">
              {error}
            </p>
          )}
        </section>
        {members.map((m) => (
          <MemberCard key={m.userId} m={m} defaults={defaults} onChange={load} />
        ))}
      </div>
    </div>
  );
};

const MemberCard: React.FC<{ m: MemberSummary; defaults: DefaultPrompts | null; onChange: () => void }> = ({ m, defaults, onChange }) => {
  const [channel, setChannel] = useState(m.channel ?? '');
  const [prompts, setPrompts] = useState({
    promptEditor: m.promptEditor ?? '',
    promptFactcheck: m.promptFactcheck ?? '',
    promptCover: m.promptCover ?? '',
  });
  const [message, setMessage] = useState<string | null>(null);

  const call = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      setMessage(ok);
      onChange();
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <section className={`${box} space-y-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-zinc-100">
          {m.name} <span className="font-normal text-zinc-400">{m.email}</span>
        </h2>
        <p className="text-xs text-zinc-400">
          Telegram: {m.telegramLinked ? 'да' : 'нет'} · свой ключ: {m.hasOwnKey ? 'да' : 'нет'} · за месяц ${m.monthCostUsd.toFixed(2)}
        </p>
      </div>
      <label className="block text-xs text-zinc-400" htmlFor={`ch-${m.userId}`}>
        Канал для публикации (бот должен быть в нём администратором)
      </label>
      <input id={`ch-${m.userId}`} className={field} value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="@channel или -100…" />
      {PROMPTS.map(([key, label, def]) => (
        <div key={key} className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-xs text-zinc-400" htmlFor={`${key}-${m.userId}`}>
              {label} (пусто = по умолчанию)
            </label>
            <button className="text-xs text-amber-300 underline" onClick={() => setPrompts({ ...prompts, [key]: defaults?.[def] ?? '' })}>
              Подставить текст по умолчанию
            </button>
          </div>
          <textarea
            id={`${key}-${m.userId}`}
            className={`${field} h-40 font-mono text-xs`}
            value={prompts[key]}
            onChange={(e) => setPrompts({ ...prompts, [key]: e.target.value })}
          />
        </div>
      ))}
      <div className="space-y-2">
        <p className="text-xs text-zinc-400">Примеры обложек для стиля (до 4)</p>
        <div className="flex flex-wrap gap-2">
          {m.refs.map((ref) => (
            <div key={ref.id} className="relative">
              <img src={ref.url} alt="Пример обложки" className="h-28 rounded border border-zinc-800" />
              <button
                aria-label="Удалить пример"
                className="absolute right-1 top-1 rounded bg-zinc-950/80 px-1 text-xs text-zinc-200"
                onClick={() => call(() => api(`/admin/refs/${ref.id}`, { method: 'DELETE' }), 'Пример удалён')}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        {m.refs.length < 4 && (
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="Добавить пример обложки"
            className="text-xs text-zinc-400"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) call(async () => api(`/admin/members/${m.userId}/refs`, { body: { dataUrl: await shrink(file) } }), 'Пример добавлен');
            }}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={primary} onClick={() => call(() => api(`/admin/members/${m.userId}`, { method: 'PUT', body: { channel, ...prompts } }), 'Сохранено')}>
          Сохранить
        </button>
        <button
          className={secondary}
          onClick={() => window.confirm(`Убрать доступ у ${m.email}?`) && call(() => api(`/admin/members/${m.userId}`, { method: 'DELETE' }), 'Доступ убран')}
        >
          Убрать доступ
        </button>
      </div>
      {message && (
        <p role="status" className="text-sm text-zinc-300">
          {message}
        </p>
      )}
    </section>
  );
};
```

- [ ] **Step 4: `Header.tsx`** — заменить тип вкладки и добавить две кнопки.

В `HeaderProps` заменить строки с `activeTab`/`setActiveTab` на:

```ts
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  showPosts?: boolean;
  showAdmin?: boolean;
```

Над `interface HeaderProps` добавить:

```ts
export type AppTab = 'studio' | 'channels' | 'history' | 'posts' | 'admin';
```

В деструктуризацию пропсов добавить `showPosts, showAdmin`. В импорт из `lucide-react` добавить `Newspaper, ShieldCheck`. Сразу после кнопки вкладки «Тексты» (та, что вызывает `setActiveTab('channels')`) вставить две кнопки, скопировав у кнопки «Тексты» все атрибуты (включая `role`/`aria-selected`, если они есть в текущем файле), с такими отличиями:

```tsx
          {showPosts && (
            <button
              onClick={() => setActiveTab('posts')}
              aria-selected={activeTab === 'posts'}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'posts' ? 'bg-zinc-800 text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Newspaper className="w-3.5 h-3.5 text-emerald-400" />
              Посты
            </button>
          )}
          {showAdmin && (
            <button
              onClick={() => setActiveTab('admin')}
              aria-selected={activeTab === 'admin'}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                activeTab === 'admin' ? 'bg-zinc-800 text-white shadow-sm' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-rose-400" />
              Админ
            </button>
          )}
```

- [ ] **Step 5: `App.tsx`**

Первую строку `import React, { useState, useEffect } from 'react';` заменить на `import React, { useState, useEffect, useCallback } from 'react';` и добавить импорты:

```tsx
import { PostsPage } from './components/posts/PostsPage';
import { AdminPage } from './components/posts/AdminPage';
import type { AppTab } from './components/layout/Header';
import { api, setPostsToken, type Me } from './lib/posts-api';
```

Заменить `useState<'studio' | 'channels' | 'history'>('studio')` на `useState<AppTab>('studio')`. Сразу после существующего `useEffect` с `syncUserWithProjects` (до любых условных `return`) добавить:

```tsx
  // Post generator (Supabase Edge Function posts-api): authorised by the better-auth session token.
  const [me, setMe] = useState<Me | null>(null);
  const loadMe = useCallback(() => {
    api<Me>('/me').then(setMe).catch(() => setMe(null));
  }, []);
  const sessionToken = session?.session?.token ?? null;
  useEffect(() => {
    setPostsToken(sessionToken);
    if (sessionToken) loadMe();
    else setMe(null);
  }, [sessionToken, loadMe]);
```

В `<Header … />` добавить пропсы `showPosts={!!me?.member}` и `showAdmin={!!me?.superadmin}`. В `<main>` после строки с `MultiChannelTabs`:

```tsx
        {activeTab === 'posts' && me?.member && <PostsPage me={me} onMeChange={loadMe} />}
        {activeTab === 'admin' && me?.superadmin && <AdminPage />}
```

- [ ] **Step 6: Проверки** — Run: `npx tsc --noEmit` → без ошибок; `npm test` → PASS; `npm run build` → успешная сборка.

- [ ] **Step 7: Commit** — `git add src/ && git commit -m "feat(posts): Posts and Admin tabs on the site"`

---

### Task 12: Контекст проекта

**Files:** Modify `repodocs/decisions.md`, `architecture.md`, `data-model.md`, `security.md`, `testing.md`, `techstack.md`

- [ ] **Step 1: ADR-011** — дописать в конец `repodocs/decisions.md` в формате соседних ADR:

```markdown
## ADR-011: Генератор постов на Supabase Edge Functions: OpenRouter и Telegram-бот
- Date: 2026-12-05 · Status: accepted · Level: specialist · Accepted by: user
- Supersedes: none (уточняет ADR-002: новый серверный код не идёт в Vercel)
- Sources: docs/superpowers/specs/2026-12-05-post-generator-design.md
- Context: нужен генератор постов с обложкой, доступный с сайта и из Telegram (текст и голос), с публикацией в канал; доступ выдаёт суперадмин. Пользователь хочет по максимуму уйти с серверной части Vercel. Образец интеграции OpenRouter и бота: Ink CRM3.0 (Supabase Edge Functions).
- Options: (A) модуль в Hono-бэкенде на Vercel; (B) Supabase Edge Functions проекта Marlex; (C) отдельный сервис.
- Decision: (B). Функции `posts-api` (сайт, админка) и `posts-bot` (вебхук, задачи), общая логика в `supabase/functions/_shared/posts/`. Тариф Free: 150 с на запуск, поэтому каждый долгий шаг бота идёт отдельным самовызовом, вызов модели с поиском ограничен 125 с. Вход с сайта: токен сессии better-auth в `Authorization`, проверка по таблице `session`. Данные через supabase-js с сервисным ключом, новые таблицы с RLS без политик; схема остаётся в Drizzle. OpenRouter (Responses API с `openrouter:web_search`/`openrouter:web_fetch`, `/images`, `/audio/transcriptions`) через один помощник на `fetch`: `openai` SDK эти эндпоинты не описывает, осознанное исключение из ADR-009. Суперадмин: `SUPERADMIN_EMAILS`. Свои ключи участников зашифрованы (AES-GCM, `MEMBER_KEYS_SECRET`). Промпты в коде на английском, примеры на русском.
- Governs: [[architecture]], [[security]], [[data_model]], [[testing]]
- Consequences: новый рантайм Deno в репозитории (`supabase/functions/`, `deno check`), новые таблицы `post_members`, `post_cover_refs`, `posts`, `ai_usage` и бакеты `post-covers` (публичный), `post-cover-refs`; функции выкладываются вручную `supabase functions deploy`; публикация в канал только после подтверждения человеком; при переходе на платный тариф сайту понадобится фоновая генерация.
```

- [ ] **Step 2: Остальные файлы** — по одной-две строки, без переписывания:
  - `architecture.md`, «Границы ответственности»: `supabase/functions/` — генератор постов (`posts-api`, `posts-bot`, общая логика в `_shared/posts/`), не Vercel, см. [[decisions#ADR-011]].
  - `data-model.md`, «Модель и контракты»: четыре таблицы и два бакета одной строкой каждая (назначение, кто пишет).
  - `security.md`, «Границы доверия»: вебхук и `/posts-bot/job` (секрет, сравнение за постоянное время); токен сессии better-auth в заголовке `posts-api`; сервисный ключ только в функциях, RLS без политик; ответы OpenRouter и прочитанные им страницы (черновик до подтверждения человеком); публичная обложка по UUID; `SUPERADMIN_EMAILS`; шифрование ключей участников.
  - `testing.md`, таблица путей: `_shared/posts/format.ts`, секрет вебхука и задачи в `bot.ts`, доступ в `posts-api/app.ts` — Vitest; типы — `deno check`; живой прогон на тестовом канале перед включением для людей.
  - `techstack.md`: Supabase Edge Functions (Deno), supabase-js, OpenRouter (HTTP), Telegram Bot API.

- [ ] **Step 3: Commit** — `git add repodocs/ && git commit -m "docs(posts): ADR-011 and context updates"`

---

### Task 13: Включение и живая проверка (пользователь + основная сессия)

Не делается агентом. Каждый шаг с внешним эффектом выполняет пользователь или основная сессия с его подтверждения. Ничего не публикуется в канал Марии.

- [ ] **Step 1: Проверка RLS старых таблиц** — пользователь выполняет в SQL-редакторе Supabase (только чтение):

```sql
select relname, relrowsecurity from pg_class where relnamespace = 'public'::regclass and relkind = 'r' order by relname;
```

Где `relrowsecurity = false` у `user`, `session`, `account`, `verification`, `projects`, `client_profiles`: записать в `repodocs/LegacyWarning.md` (таблицы читаются через REST API по anon-ключу) и сказать пользователю; включение RLS для них — отдельное решение.

- [ ] **Step 2: Миграция и бакеты** — пользователь выполняет в SQL-редакторе Supabase содержимое `drizzle/0001_post_generator.sql`, затем:

```sql
insert into storage.buckets (id, name, public)
values ('post-covers', 'post-covers', true), ('post-cover-refs', 'post-cover-refs', false)
on conflict (id) do nothing;
```

Без `SET`, через редактор, не через пулер.

- [ ] **Step 3: Бот** — пользователь создаёт бота в BotFather, сохраняет токен и имя.
- [ ] **Step 4: Секреты** — в `SUPERADMIN_EMAILS` только адреса, у которых уже есть аккаунт на сайте (регистрация не подтверждает email). Участников тоже добавлять после того, как они сами зарегистрировались. Пользователь копирует `supabase/posts.env.example` в `supabase/.env.posts`, заполняет и выполняет `supabase login` (свой аккаунт), затем `supabase secrets set --project-ref <ref> --env-file supabase/.env.posts`.
- [ ] **Step 5: Выкладка функций** (с подтверждения пользователя):

```bash
supabase functions deploy posts-api --project-ref <ref> --no-verify-jwt --use-api
```

```bash
supabase functions deploy posts-bot --project-ref <ref> --no-verify-jwt --use-api
```

- [ ] **Step 6: Вебхук** — один раз:

```bash
curl "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" -d url=https://<ref>.supabase.co/functions/v1/posts-bot -d secret_token=$TELEGRAM_WEBHOOK_SECRET -d 'allowed_updates=["message","callback_query"]'
```

Expected: `{"ok":true,"result":true,...}`.
- [ ] **Step 7: Сайт** — `VITE_POSTS_API_URL` в `.env` и в переменных сборки Vercel, пересборка сайта.
- [ ] **Step 8: Тестовый канал** — пользователь создаёт приватный канал, добавляет бота администратором с правом публикации, в админке сайта добавляет себя участником и указывает этот канал.
- [ ] **Step 9: Прогон** (≈ $1–2 с общего ключа):
  1. Сайт: «Подключить Telegram» → бот отвечает «Готово».
  2. Бот: голосовое 20–40 секунд со своей темой → 🎙 расшифровка, пост, «Проверка», затем обложка.
  3. Ответ на пост «короче» → новая версия. Ответ на обложку «фон темнее» → новая обложка.
  4. «Фактчек» → отчёт на русском. `/темы` → список с кнопками → «✍️ 1» → пост.
  5. «В канал» → «Да»: короткий пост ушёл фото с подписью; пост длиннее 1024 знаков ушёл текстом с картинкой сверху. Повторное «Да» → «уже опубликован».
  6. Сайт: пост, обложка, правка, фактчек и публикация с сайта.
  7. В админке расходы за месяц > 0; в `ai_usage` у каждого вызова есть `model`, `cost_usd` и `duration_ms`. Посмотреть самые долгие вызовы: если пост с поиском часто близок к 125 с, снизить `max_tool_calls` или обсудить платный тариф.
  8. С другого Telegram-аккаунта → «Нет доступа».
  9. Второй участник открывает на сайте `…/posts/<id чужого поста>/publish` через консоль браузера или curl со своим токеном → 404.
- [ ] **Step 10: Если что-то не так** — что проверить первым:
  - логи функций: Supabase Dashboard → Edge Functions → posts-bot / posts-api → Logs (ошибка 546 = кончилось время запуска);
  - расшифровка падает на `ogg` → поставить первой `openai/whisper-large-v3-turbo` в `OPENROUTER_STT_MODELS`;
  - `cost_usd` пустой в ответах `/responses` → записать в `repodocs/LegacyWarning.md`, считать по дашборду OpenRouter;
  - модель не открывает страницы (в «Проверке» нет ссылок на Company/About) → посмотреть `usage.server_tool_use_details` в ответе;
  - сайт получает 401 при живой сессии → убедиться, что `useSession()` отдаёт `session.token`, и что запрос уходит с заголовком `Authorization`.
