import { pgTable, text, timestamp, boolean, bigint, integer, serial, uuid, doublePrecision, primaryKey, type AnyPgColumn } from 'drizzle-orm/pg-core';

// 1. Better Auth Tables for PostgreSQL
export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('emailVerified').notNull().default(false),
  image: text('image'),
  // Not a better-auth field: the posts bot and Telegram sign-in find people by it. better-auth leaves it alone.
  telegramId: bigint('telegram_id', { mode: 'number' }).unique(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
});

export const session = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expiresAt').notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
});

export const account = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  userId: text('userId')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt'),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt'),
  scope: text('scope'),
  password: text('password'),
  issuer: text('issuer'),
  createdAt: timestamp('createdAt').notNull().defaultNow(),
  updatedAt: timestamp('updatedAt').notNull().defaultNow(),
});

export const verification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt').notNull(),
  createdAt: timestamp('createdAt').defaultNow(),
  updatedAt: timestamp('updatedAt').defaultNow(),
});

// 2. Marlex Content & Projects Tables
export const clientProfiles = pgTable('client_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  instagramHandle: text('instagram_handle'),
  telegramChannel: text('telegram_channel'),
  linkedInUrl: text('linkedin_url'),
  threadsHandle: text('threads_handle'),
  defaultBgColor: text('default_bg_color').default('#9B6140'),
  defaultAccentColor: text('default_accent_color').default('#D1B852'),
  defaultFont: text('default_font').default('Source Sans 3'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  clientProfileId: text('client_profile_id').references(() => clientProfiles.id, { onDelete: 'set null' }),
  title: text('title').notNull(),
  rawInput: text('raw_input'),
  slidesJson: text('slides_json').notNull(), // JSON string of SlideItem[]
  telegramPost: text('telegram_post'),
  linkedInPost: text('linkedin_post'),
  threadsJson: text('threads_json'), // JSON string of string[]
  status: text('status').default('draft'), // draft | approved | published
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// 3. Post generator (supabase/functions/_shared/posts). RLS on, no policies: only Edge Functions with the
// service-role key reach these tables. See docs/superpowers/specs/2026-12-05-post-generator-design.md
const tstz = (name: string) => timestamp(name, { withTimezone: true });

export const postMembers = pgTable('post_members', {
  userId: text('user_id').primaryKey().references(() => user.id, { onDelete: 'cascade' }),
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

/** Sign-in through the bot: the site holds the secret, the bot approves the code (see server/src/telegram-login.ts). */
export const telegramLoginRequests = pgTable('telegram_login_requests', {
  code: text('code').primaryKey(),
  secretHash: text('secret_hash').notNull(),
  status: text('status').notNull().default('pending'), // pending | approved | denied | used
  userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  expiresAt: tstz('expires_at').notNull(),
  createdAt: tstz('created_at').notNull().defaultNow(),
}).enableRLS();

/** Bot messages in a group that people answer with name and email to get an account. */
export const telegramInvites = pgTable(
  'telegram_invites',
  {
    chatId: bigint('chat_id', { mode: 'number' }).notNull(),
    messageId: integer('message_id').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    expiresAt: tstz('expires_at').notNull(),
    createdAt: tstz('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.chatId, t.messageId] })],
).enableRLS();
