import { coverRefsFor, telegramIdOf, type Member } from './access.ts';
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
import { isChatMember, sendHtml, sendPhotoHtml, type TgFile } from './telegram.ts';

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
  source: 'web' | 'telegram' | 'agent';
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
  shared_chat_id: number | null;
  created_at: string;
}
export type PostDto = Post & { cover_url: string | null };
type Source = Post['source'];
type Kind = 'post' | 'edit' | 'topics' | 'factcheck' | 'cover_prompt' | 'cover_image' | 'transcribe';
type TelegramFields = Partial<Pick<Post, 'tg_chat_id' | 'tg_post_message_id' | 'tg_cover_message_id' | 'shared_chat_id'>>;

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
    // Own model lists only with an own key: the shared key pays for the default models only.
    textModels: modelList(m.openrouter_key_enc ? m.text_models : null, 'OPENROUTER_TEXT_MODELS', DEFAULT_TEXT_MODELS),
    imageModels: modelList(m.openrouter_key_enc ? m.image_models : null, 'OPENROUTER_IMAGE_MODELS', DEFAULT_IMAGE_MODELS),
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
    shared_chat_id: post.shared_chat_id,
  });
}

export async function findTopics(m: Member): Promise<{ text: string; topics: Topic[]; costUsd: number | null }> {
  const recent: { text: string }[] = must(
    await db.from('posts').select('text').eq('user_id', m.user_id).order('created_at', { ascending: false }).limit(20),
  );
  const cfg = await aiConfig(m);
  const res = await track(m.user_id, null, 'topics', () =>
    respond(cfg, { system: P.editorPrompt(m), user: P.topicsRequest(recent.map((r) => firstLine(r.text))), tools: true }),
  );
  return { text: res.text, topics: parseTopics(res.text), costUsd: res.costUsd };
}

/** Spent on a post and all its earlier versions: an edit is a new row whose parent_id points back. */
export async function postCost(post: Pick<Post, 'id' | 'parent_id'>): Promise<{ usd: number; unpriced: number }> {
  const ids = [post.id];
  // ponytail: one query per version; edit chains stay a handful long.
  for (let parent = post.parent_id; parent && ids.length < 30; ) {
    ids.push(parent);
    const row: { parent_id: string | null } | null = must(await db.from('posts').select('parent_id').eq('id', parent).maybeSingle());
    parent = row?.parent_id ?? null;
  }
  const rows: { cost_usd: number | null; error: string | null }[] = must(
    await db.from('ai_usage').select('cost_usd, error').in('post_id', ids),
  );
  const ok = rows.filter((r) => !r.error);
  return { usd: ok.reduce((sum, r) => sum + (r.cost_usd ?? 0), 0), unpriced: ok.filter((r) => r.cost_usd == null).length };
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
    respond(cfg, { system: P.coverPrompt(m), user: P.coverRequest(post.text, post.cover_prompt, instruction, refs.length) }),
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
  let sent: { message_id: number };
  try {
    const html = toTelegramHtml(post.text);
    const mode = choosePublishMode(visibleLength(post.text), !!post.cover_path);
    sent =
      mode === 'photo'
        ? await sendPhotoHtml(m.channel, await coverFile(post.cover_path!), html)
        : await sendHtml(m.channel, html, {
            link_preview_options:
              mode === 'text_with_cover'
                ? { url: coverUrl(post.cover_path!), prefer_large_media: true, show_above_text: true }
                : { is_disabled: true },
          });
  } catch (err) {
    await db.from('posts').update({ published_at: null }).eq('id', post.id);
    throw err;
  }
  // The post is live now: a failed bookkeeping write must not un-claim it, or a retry publishes it twice.
  const { error } = await db.from('posts').update({ channel_message_id: sent.message_id }).eq('id', post.id);
  if (error) console.error('[posts] channel_message_id:', error.message);
  return { messageId: sent.message_id, url: channelPostUrl(m.channel, sent.message_id) };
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

/** A post the caller may act on from this chat: their own, or any post the bot delivered to this chat (group work). */
export async function postForChat(userId: string, id: string, chatId: number): Promise<Post | null> {
  if (!isUuid(id)) return null;
  const post: Post | null = must(await db.from('posts').select('*').eq('id', id).maybeSingle());
  return post && (post.user_id === userId || post.tg_chat_id === chatId) ? post : null;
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

/** Posts a member's agent may see: her own, and shared ones from groups she is in now. See ADR-013. */
// ponytail: loads all visible posts (hundreds at two members); the memory part moves search into SQL with pgvector.
export async function visiblePosts(userId: string): Promise<Post[]> {
  if (!/^[\w-]+$/.test(userId)) return []; // the id goes into a PostgREST filter string
  const rows: Post[] = must(
    await db.from('posts').select('*').or(`user_id.eq.${userId},shared_chat_id.not.is.null`).order('created_at', { ascending: false }).limit(2000),
  );
  const groups = await groupsOf(userId, rows.filter((p) => p.user_id !== userId).map((p) => p.shared_chat_id!));
  return rows.filter((p) => p.user_id === userId || groups.has(p.shared_chat_id!));
}

/** Which of these Telegram groups the member is in now; Telegram decides, so leaving a group hides its posts. */
// ponytail: one getChatMember per group per call; cache per request if the number of groups grows.
export async function groupsOf(userId: string, chatIds: number[]): Promise<Set<number>> {
  const unique = [...new Set(chatIds)];
  const telegramId = unique.length ? await telegramIdOf(userId) : null;
  if (!telegramId) return new Set();
  const inside = await Promise.all(unique.map((chat) => isChatMember(chat, telegramId)));
  return new Set(unique.filter((_, i) => inside[i]));
}

/** A draft or a new version from a member's agent (MCP). Like an edit in the bot, a version keeps the author, cover and group. */
export async function saveAgentVersion(callerId: string, raw: string, request: string | undefined, parent: Post | null): Promise<Post> {
  const { text, check } = normalizePost(raw);
  if (!text) throw new UserError('Пустой текст поста');
  return insertPost({
    id: crypto.randomUUID(),
    user_id: parent?.user_id ?? callerId,
    parent_id: parent?.id ?? null,
    source: 'agent',
    request: request?.trim() || parent?.request || '',
    text,
    check_text: check ?? parent?.check_text ?? null,
    cover_prompt: parent?.cover_prompt ?? null,
    cover_path: parent?.cover_path ?? null,
    tg_chat_id: parent?.tg_chat_id ?? null,
    tg_cover_message_id: parent?.tg_cover_message_id ?? null,
    shared_chat_id: parent?.shared_chat_id ?? null,
  });
}

export async function saveFactcheck(postId: string, report: string) {
  must(await db.from('posts').update({ factcheck: report }).eq('id', postId));
}

/** Makes every version of a post visible to all members (sent to the team group). */
export async function shareChain(ids: string[], chatId: number) {
  must(await db.from('posts').update({ shared_chat_id: chatId }).in('id', ids));
}
