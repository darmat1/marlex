import * as access from './access.ts';
import { background, env, requireEnv } from './env.ts';
import { checkMessage, chunks, costLine, toTelegramHtml, usd } from './format.ts';
import { addressedText, botIdFromToken, displayName, isAccessCommand, isTopicsCommand, parseAccessReply, withQuotedMaterial } from './group.ts';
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
  first_name?: string;
  last_name?: string;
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
  reply_to_message?: { message_id: number; from?: TgUser; text?: string; caption?: string };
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
  | { kind: 'cover'; postId: string; instruction?: string; costMessageId?: number }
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
const botName = () => requireEnv('TELEGRAM_BOT_USERNAME');
const botId = () => botIdFromToken(requireEnv('TELEGRAM_BOT_TOKEN'));
const siteUrl = () => env('SITE_URL') || 'https://marlex.vercel.app/app';
const GROUP_TYPES = new Set(['group', 'supergroup']);
const LOGIN_CODE = /^[0-9a-f]{20}$/;

export function userMessage(err: unknown): string {
  if (err instanceof service.UserError) return err.message;
  if (err instanceof NoCreditsError) {
    // OpenRouter reserves credits for every running request, so parallel jobs can hit 402 with money left.
    return /in-flight/i.test(err.message)
      ? 'OpenRouter не хватило баланса на несколько запросов сразу. Подожди минуту и попробуй ещё раз.'
      : 'Закончились кредиты OpenRouter. Пополни баланс или напиши администратору.';
  }
  if (err instanceof Error && err.name === 'TimeoutError') return 'Не успел за 2 минуты. Попробуй ещё раз или сузь запрос.';
  console.error('[posts-bot]', err);
  return 'Не получилось, попробуй ещё раз.';
}

type Button = { text: string; callback_data: string };
const postKeyboard = (id: string) => ({
  inline_keyboard: [
    [
      { text: '🎨 Обложка', callback_data: `cov:${id}` },
      { text: '📢 В канал', callback_data: `pub:${id}` },
    ],
  ],
});
/** The cover as a large preview above the post text: one message, like the channel post (see publish). */
const coverPreview = (path: string) => ({ url: service.coverUrl(path), prefer_large_media: true, show_above_text: true });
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

/** «Всего за пост» footer; a failed lookup must not stop the delivery. */
async function costFooter(post: Pick<service.Post, 'id' | 'parent_id'>): Promise<string> {
  try {
    return costLine(await service.postCost(post));
  } catch (err) {
    console.error('[posts-bot] cost', err);
    return '';
  }
}

// The post goes out exactly as the channel will show it; buttons, «Проверка» and the cost sit in the next message.
// Covers are drawn only from its button (~$0.15 each): drafts Ksyusha drops should not pay for one.
// bind = false: a preview only; replies and the cover stay with the chat the post lives in.
export async function deliverPost(chatId: number, post: service.Post, bind = true) {
  const sent = await sendLong(chatId, post.text, post.cover_path ? { link_preview_options: coverPreview(post.cover_path) } : {});
  // A post delivered to a group is shared: every member and her agent see it (ADR-013).
  if (bind) {
    await service.setTelegramMessages(post.id, {
      tg_chat_id: chatId,
      tg_post_message_id: sent.message_id,
      ...(chatId < 0 ? { shared_chat_id: chatId } : {}),
    });
  }
  const info = checkMessage(post.check_text, await costFooter(post)) || 'Пост готов.';
  await sendLong(chatId, info, { reply_markup: postKeyboard(post.id) });
}

/** Puts the post's cover into the Telegram message the bot delivered, if there is one (MCP make_cover). */
export async function showCoverInTelegram(post: service.Post): Promise<boolean> {
  if (!post.tg_chat_id || !post.tg_post_message_id || !post.cover_path) return false;
  await editMessageText(post.tg_chat_id, post.tg_post_message_id, toTelegramHtml(post.text), {
    parse_mode: 'HTML',
    link_preview_options: coverPreview(post.cover_path),
  });
  return true;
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
      const text = found.costUsd != null ? `${found.text}\n\n💰 Подборка тем: ${usd(found.costUsd)}` : found.text;
      await sendLong(chatId, text, extra, 3900);
      return;
    }
    const post = await service.getOwnedPost(m.user_id, job.postId);
    if (!post) return;
    if (job.kind === 'edit') return await deliverPost(chatId, await service.editPost(m, post, job.instruction, 'telegram'));
    const updated = await service.makeCover(m, post, job.instruction);
    const cost = await costFooter(post);
    if (updated.tg_chat_id === chatId && updated.tg_post_message_id) {
      try {
        await editMessageText(chatId, updated.tg_post_message_id, toTelegramHtml(updated.text), {
          parse_mode: 'HTML',
          link_preview_options: coverPreview(updated.cover_path!),
        });
        if (job.costMessageId) {
          const info = checkMessage(updated.check_text, cost) || 'Пост готов.';
          await editMessageText(chatId, job.costMessageId, toTelegramHtml(info), { parse_mode: 'HTML', reply_markup: postKeyboard(post.id) }).catch(
            (err) => console.error('[posts-bot] cost edit', err),
          );
        }
        return;
      } catch (err) {
        console.error('[posts-bot] cover into post', err); // fall through: send the cover on its own
      }
    }
    const sent = await sendPhoto(chatId, await service.coverFile(updated.cover_path!), {
      reply_markup: JSON.stringify(coverKeyboard(post.id)),
      ...(cost ? { caption: cost } : {}),
    });
    await service.setTelegramMessages(post.id, { tg_chat_id: chatId, tg_cover_message_id: sent.message_id });
  } catch (err) {
    if (job.kind === 'cover') await sendMessage(chatId, 'Обложка: ' + userMessage(err), { reply_markup: coverKeyboard(job.postId) });
    else await sendMessage(chatId, userMessage(err));
  }
}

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
  // Someone can start a sign-in and send the link to a victim; the warning makes that phishing harder.
  await sendMessage(chatId, `Войти на сайт Marlex как ${u.name}?\nНажми «Войти», только если ты сам сейчас начал вход на сайте.`, {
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

async function handlePrivateStart(msg: TgMessage, payload?: string) {
  const chatId = msg.chat.id;
  const login = payload?.match(/^login_([0-9a-f]{20})$/);
  if (login) return await startLogin(chatId, msg.from!.id, login[1]);
  if (!payload || payload === 'hi') {
    const m = await access.memberByTelegram(msg.from!.id);
    if (!m) {
      await sendMessage(chatId, 'Привет! Доступ выдаёт администратор.');
      return;
    }
    const u = await access.userByTelegram(msg.from!.id);
    const name = u?.name || displayName(msg.from!);
    const hello = name ? `Привет, ${name}!` : 'Привет!';
    await sendMessage(chatId, `${hello} Пришли тему текстом или голосом. темы — подборка свежих новостей.`);
    return;
  }
  const result = await access.consumeLinkCode(payload, msg.from!.id);
  await sendMessage(
    chatId,
    result === 'ok'
      ? 'Готово, Telegram подключён. Пришли тему текстом или голосом. /темы — подборка свежих новостей.'
      : 'Ссылка устарела или неверная, возьми новую на сайте.',
  );
}

export async function handleUpdate(update: TgUpdate): Promise<void> {
  if (update.callback_query) return handleCallback(update.callback_query);
  const msg = update.message;
  if (!msg?.from || msg.from.is_bot) return;
  const isGroup = GROUP_TYPES.has(msg.chat.type);
  if (!isGroup && msg.chat.type !== 'private') return;
  const chatId = msg.chat.id;

  let text: string;
  if (isGroup) {
    const addressed = addressedText(msg, botName(), botId());
    if (addressed === null) return;
    text = addressed.text;
    if (/^\/start\b/.test(text)) return; // /start@bot in a group is not a topic
    try {
      const replyTo = msg.reply_to_message?.message_id;
      const invite = replyTo ? await access.inviteStatus(chatId, replyTo) : null;
      if (invite) return await handleAccessReply(msg, text, invite);
      // Without a mention only a reply to a post or cover is meant for the bot; replies to its other messages are people talking.
      if (!addressed.mentioned && !(replyTo && (await service.postByTelegramMessage(chatId, replyTo)))) return;
      if (isAccessCommand(text)) return await handleAccessCommand(msg);
    } catch (err) {
      await sendMessage(chatId, userMessage(err));
      return;
    }
  } else {
    text = (msg.text ?? msg.caption ?? '').trim();
    const start = text.match(/^\/start(?:\s+(\S+))?/);
    if (start) {
      try {
        await handlePrivateStart(msg, start[1]);
      } catch (err) {
        await sendMessage(chatId, userMessage(err));
      }
      return;
    }
    if (isAccessCommand(text)) {
      await sendMessage(chatId, 'Это делается в группе: отметь меня там.');
      return;
    }
  }

  const m = await access.memberByTelegram(msg.from.id);
  if (!m) {
    await sendMessage(chatId, 'Нет доступа. Попроси админа выдать доступ.');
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
    // A reply to someone's message (not the bot's) brings that message in as material for a new post.
    const quotedMsg = msg.reply_to_message;
    const quoted = quotedMsg && quotedMsg.from?.id !== botId() ? (quotedMsg.text ?? quotedMsg.caption ?? '').trim() : '';
    if (!input && !quoted) return;

    if (isTopicsCommand(input)) {
      await sendMessage(chatId, 'Ищу темы, это до 2 минут…');
      await queueJob({ ...base, kind: 'topics' });
      return;
    }

    const replyTo = msg.reply_to_message?.message_id;
    const target = replyTo ? await service.postByTelegramMessage(chatId, replyTo) : null;
    // Edits run on the author's settings and key; without this the job would stop silently in runJob.
    if (target && target.post.user_id !== m.user_id && !(await access.getMember(target.post.user_id))) {
      throw new service.UserError('Автор поста больше не участник.');
    }
    if (target?.kind === 'cover') {
      await sendMessage(chatId, 'Перерисовываю обложку…');
      await queueJob({ userId: target.post.user_id, chatId, kind: 'cover', postId: target.post.id, instruction: input });
      return;
    }
    if (target?.kind === 'post') {
      await sendMessage(chatId, 'Вношу правку…');
      await queueJob({ userId: target.post.user_id, chatId, kind: 'edit', postId: target.post.id, instruction: input });
      return;
    }
    await sendMessage(chatId, 'Пишу пост, это до 2 минут…');
    await queueJob({ ...base, kind: 'post', request: quoted ? withQuotedMaterial(input, quoted) : input });
  } catch (err) {
    await sendMessage(chatId, userMessage(err));
  }
}

async function handleCallback(q: TgCallback): Promise<void> {
  const [action, arg = ''] = (q.data ?? '').split(':');
  const chatId = q.message?.chat.id;
  const chatType = q.message?.chat.type;
  if (action === 'lok' || action === 'lno') {
    try {
      await handleLoginDecision(q, action === 'lok', arg);
    } catch (err) {
      if (chatId) await sendMessage(chatId, userMessage(err));
    }
    return;
  }

  const m = await access.memberByTelegram(q.from.id);
  if (!m || !chatId || (chatType !== 'private' && !GROUP_TYPES.has(chatType ?? ''))) {
    await answerCallbackQuery(q.id, 'Нет доступа');
    return;
  }
  const requesterBase = { userId: m.user_id, chatId };
  try {
    if (action === 'fc') {
      // Factcheck runs only in the member's own agent over MCP (their subscription): via OpenRouter it cost more than the post.
      await answerCallbackQuery(q.id, 'Фактчек теперь делает твой агент через MCP, по подписке.');
      return;
    }
    if (action === 't') {
      await answerCallbackQuery(q.id);
      await sendMessage(chatId, 'Пишу пост, это до 2 минут…');
      await queueJob({ ...requesterBase, kind: 'topic_post', topicsText: q.message?.text ?? '', n: Number(arg) });
      return;
    }
    if (action === 'no') {
      await answerCallbackQuery(q.id);
      await editMessageText(chatId, q.message!.message_id, 'Публикация отменена.');
      return;
    }
    const post = await service.postForChat(m.user_id, arg, chatId);
    if (!post) {
      await answerCallbackQuery(q.id, 'Пост не найден');
      return;
    }
    const author = post.user_id === m.user_id ? m : await access.getMember(post.user_id);
    if (!author) {
      await answerCallbackQuery(q.id);
      throw new service.UserError('Автор поста больше не участник.');
    }
    const base = { userId: author.user_id, chatId };
    if (action === 'cov') {
      await answerCallbackQuery(q.id, post.cover_path ? 'Перерисовываю' : 'Рисую обложку');
      // The button sits under «Проверка» with the cost; old posts carry it on the post or cover message instead.
      const fromInfo = q.message!.message_id !== post.tg_post_message_id && q.message!.message_id !== post.tg_cover_message_id;
      await queueJob({ ...base, kind: 'cover', postId: post.id, ...(fromInfo ? { costMessageId: q.message!.message_id } : {}) });
      return;
    }
    if (action === 'pub') {
      await answerCallbackQuery(q.id);
      if (!author.channel) throw new service.UserError('Канал не задан, обратись к администратору.');
      await sendMessage(chatId, `Опубликовать в ${author.channel}?`, {
        reply_markup: { inline_keyboard: [[{ text: 'Да', callback_data: `ok:${post.id}` }, { text: 'Отмена', callback_data: 'no:' }]] },
      });
      return;
    }
    if (action === 'ok') {
      await answerCallbackQuery(q.id, 'Публикую');
      const res = await service.publish(author, post);
      await editMessageText(chatId, q.message!.message_id, res.url ? `Опубликовано: ${res.url}` : 'Опубликовано.');
      return;
    }
    await answerCallbackQuery(q.id);
  } catch (err) {
    await sendMessage(chatId, userMessage(err));
  }
}
