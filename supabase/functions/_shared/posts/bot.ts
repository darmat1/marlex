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
  if (!post.cover_path) {
    await queueJob({ kind: 'cover', userId: post.user_id, chatId, postId: post.id }).catch((err) =>
      sendMessage(chatId, 'Обложка: ' + userMessage(err)),
    );
  }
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
