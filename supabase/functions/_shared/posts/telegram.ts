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
    }).catch((err) => {
      throw redacted(err, token);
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

/** Deno puts the request URL, bot token included, into network error messages, and those end up in logs. */
function redacted(err: unknown, token: string): TelegramError {
  const message = err instanceof Error ? err.message : String(err);
  return new TelegramError(message.replaceAll(token, '<token>'), 0);
}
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

export const editMessageText = (chatId: number, messageId: number, text: string, extra: Record<string, unknown> = {}) =>
  tg('editMessageText', { chat_id: chatId, message_id: messageId, text, ...extra });

/** Whether a Telegram user is in the group now. Any error (bot removed, chat gone) reads as "no": shared posts fail closed. */
export async function isChatMember(chatId: number, userId: number): Promise<boolean> {
  try {
    const m = await tg<{ status: string; is_member?: boolean }>('getChatMember', { chat_id: chatId, user_id: userId });
    return ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && !!m.is_member);
  } catch (err) {
    console.error('[posts] getChatMember', chatId, err);
    return false;
  }
}

export const answerCallbackQuery = (id: string, text?: string) =>
  tg('answerCallbackQuery', { callback_query_id: id, ...(text ? { text } : {}) });

export const sendChatAction = (chatId: number, action: 'typing' | 'upload_photo') =>
  tg('sendChatAction', { chat_id: chatId, action }).catch(() => undefined);

export async function downloadFile(fileId: string): Promise<Uint8Array> {
  const file = await tg<{ file_path?: string }>('getFile', { file_id: fileId });
  if (!file.file_path) throw new TelegramError('File is not downloadable', 400);
  const token = requireEnv('TELEGRAM_BOT_TOKEN');
  const res = await fetch(`${API}/file/bot${token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) }).catch((err) => {
    throw redacted(err, token);
  });
  if (!res.ok) throw new TelegramError(`File download: HTTP ${res.status}`, res.status);
  return new Uint8Array(await res.arrayBuffer());
}
