// Tools of posts-mcp for the members' own agents (ADR-013). The agent writes, edits and fact-checks on its own
// subscription; the server keeps drafts, draws covers on OpenRouter and talks to Telegram only on command.
import { Buffer } from 'node:buffer';
import { getMember, telegramIdOf, type Member } from './access.ts';
import { deliverPost, showCoverInTelegram, userMessage } from './bot.ts';
import { env } from './env.ts';
import { channelPostUrl, costLine, firstLine } from './format.ts';
import type { Caller } from './mcp-auth.ts';
import * as P from './prompts.ts';
import * as service from './service.ts';

type Post = service.Post;
type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type ToolResult = { content: Content[]; isError?: boolean; [key: string]: unknown };

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });

/** Runs a tool; errors come back as the bot's Russian messages (UserError, OpenRouter balance, timeouts). */
export async function run(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (err) {
    return { content: [{ type: 'text', text: userMessage(err) }], isError: true };
  }
}

/** Version chains, oldest first. A version whose parent the caller cannot see starts its own chain. */
export function chains(posts: Post[]): Post[][] {
  const byId = new Map(posts.map((p) => [p.id, p]));
  const groups = new Map<string, Post[]>();
  for (const p of posts) {
    let root = p;
    for (let i = 0; i < 100 && root.parent_id && byId.has(root.parent_id); i++) root = byId.get(root.parent_id)!;
    groups.set(root.id, [...(groups.get(root.id) ?? []), p]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => a.created_at.localeCompare(b.created_at)));
}

const latest = (chain: Post[]) => chain[chain.length - 1];
const status = (p: Post) => (p.published_at ? 'опубликован' : 'черновик');
const scope = (p: Post) => (p.shared_chat_id ? 'общий' : 'личный');
const day = (iso: string) => iso.slice(0, 10);

/** The chain holding this version. Someone else's private post reads as "not found", so its existence stays hidden. */
async function chainOf(c: Caller, id: string) {
  const chain = chains(await service.visiblePosts(c.userId)).find((ch) => ch.some((p) => p.id === id));
  if (!chain) throw new service.UserError('Пост не найден', 404);
  return { chain, post: latest(chain), stale: latest(chain).id !== id };
}

/** Covers and publishing go on the author's key and channel, as in the group. */
async function authorOf(c: Caller, post: Post): Promise<Member> {
  const m = post.user_id === c.userId ? c.member : await getMember(post.user_id);
  if (!m) throw new service.UserError('Автор поста больше не участник генератора');
  return m;
}

export async function houseStyle(c: Caller): Promise<ToolResult> {
  return text(
    [
      '## Правила поста',
      P.editorPrompt(c.member),
      '## Правила фактчека',
      P.factcheckPrompt(c.member),
      '## Правила обложки (рисует сервер через make_cover, от тебя нужны только пожелания человека)',
      P.coverPrompt(c.member),
      '## Формат для save_post',
      'Текст поста, затем строка `---` и блок «Проверка (не для публикации):» с источниками и сомнениями. Сервер отделит проверку от поста.',
    ].join('\n\n'),
  );
}

export async function findPosts(
  c: Caller,
  a: { query?: string; status?: 'draft' | 'published' | 'all'; limit?: number },
): Promise<ToolResult> {
  const q = a.query?.trim().toLowerCase();
  const hit = (p: Post) => !q || p.text.toLowerCase().includes(q) || p.request.toLowerCase().includes(q);
  const wanted = (p: Post) => (a.status === 'draft' ? !p.published_at : a.status === 'published' ? !!p.published_at : true);
  const found = chains(await service.visiblePosts(c.userId))
    .filter((ch) => ch.some(hit) && wanted(latest(ch)))
    .sort((x, y) => latest(y).created_at.localeCompare(latest(x).created_at))
    .slice(0, a.limit ?? 10);
  if (!found.length) return text('Ничего не нашёл.');
  return text(
    found
      .map((ch) => {
        const p = latest(ch);
        const tags = [p.id, day(p.created_at), status(p), scope(p), p.cover_path ? 'с обложкой' : 'без обложки', `версий: ${ch.length}`];
        return `${tags.join(' · ')}\n${firstLine(p.text)}`;
      })
      .join('\n\n'),
  );
}

export async function getPost(c: Caller, a: { id: string }): Promise<ToolResult> {
  const { chain, post, stale } = await chainOf(c, a.id);
  const author = post.channel_message_id ? await getMember(post.user_id) : null;
  const link = author?.channel && post.channel_message_id ? channelPostUrl(author.channel, post.channel_message_id) : null;
  return text(
    [
      stale && 'Это старая версия, показываю последнюю.',
      `id: ${post.id} · ${status(post)} · ${scope(post)}${link ? ` · ${link}` : ''}`,
      `Запрос: ${post.request || '(нет)'}`,
      `Текст:\n${post.text}`,
      post.check_text && `Проверка:\n${post.check_text}`,
      post.factcheck && `Фактчек:\n${post.factcheck}`,
      post.cover_path ? `Обложка: ${service.coverUrl(post.cover_path)}` : 'Обложки нет.',
      `Версии, старые сверху:\n${chain.map((p) => `${p.id} · ${day(p.created_at)} · ${firstLine(p.text)}`).join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

export async function savePost(c: Caller, a: { text: string; request?: string; post_id?: string }): Promise<ToolResult> {
  const parent = a.post_id ? (await chainOf(c, a.post_id)).post : null;
  const saved = await service.saveAgentVersion(c.userId, a.text, a.request, parent);
  return text(parent ? `Сохранил новую версию: ${saved.id}` : `Сохранил черновик: ${saved.id}`);
}

export async function saveFactcheck(c: Caller, a: { post_id: string; report: string }): Promise<ToolResult> {
  const { post } = await chainOf(c, a.post_id);
  await service.saveFactcheck(post.id, a.report.trim());
  return text(`Фактчек сохранён к версии ${post.id}`);
}

export async function makeCover(c: Caller, a: { post_id: string; wish?: string }): Promise<ToolResult> {
  const { post } = await chainOf(c, a.post_id);
  const updated = await service.makeCover(await authorOf(c, post), post, a.wish?.trim() || undefined);
  const inTelegram = await showCoverInTelegram(updated).catch((err) => {
    console.error('[posts-mcp] cover in telegram', err);
    return false;
  });
  const file = await service.coverFile(updated.cover_path!);
  const lines = [
    `Обложка: ${service.coverUrl(updated.cover_path!)}`,
    inTelegram ? 'В Telegram картинка тоже обновлена.' : '',
    costLine(await service.postCost(updated)),
  ];
  return {
    content: [
      { type: 'image', data: Buffer.from(file.bytes).toString('base64'), mimeType: file.type },
      { type: 'text', text: lines.filter(Boolean).join('\n') },
    ],
  };
}

export async function sharePost(c: Caller, a: { post_id: string; to: 'preview' | 'group' }): Promise<ToolResult> {
  const { chain, post } = await chainOf(c, a.post_id);
  if (a.to === 'preview') {
    const chatId = await telegramIdOf(c.userId);
    if (!chatId) throw new service.UserError('Привяжи Telegram, чтобы получать превью');
    // A preview must not take the post away from the chat it lives in (the group, or another member's chat).
    await deliverPost(chatId, post, !post.tg_chat_id || post.tg_chat_id === chatId);
    return text('Отправил превью тебе в личку с ботом.');
  }
  // A post that lives in a group goes back there; a new draft goes to the team group.
  const group = post.shared_chat_id ?? Number(env('POSTS_TEAM_CHAT_ID'));
  if (!group) throw new service.UserError('Общая группа не настроена, напиши администратору');
  await deliverPost(group, post);
  await service.shareChain(chain.map((p) => p.id), group);
  return text(post.shared_chat_id ? 'Отправил пост в его группу.' : 'Отправил пост в общую группу, теперь он общий.');
}

export async function publishPost(c: Caller, a: { post_id: string; confirm: true }): Promise<ToolResult> {
  if (a.confirm !== true) throw new service.UserError('Нужно явное «публикуй» от человека: confirm = true');
  const { post, stale } = await chainOf(c, a.post_id);
  if (stale) throw new service.UserError(`Есть более новая версия ${post.id}: покажи её человеку и публикуй её`, 409);
  if (post.published_at) throw new service.UserError('Пост уже опубликован', 409);
  if (!post.cover_path) throw new service.UserError('Сначала обложка: вызови make_cover');
  const { url } = await service.publish(await authorOf(c, post), post);
  return text(url ? `Опубликовано: ${url}` : 'Опубликовано.');
}
