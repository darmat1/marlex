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
): { text: string; mentioned: boolean } | null {
  const raw = msg.text ?? msg.caption ?? '';
  // Usernames are ASCII, so \b and (?!\w) behave; the lookahead stops @bot from matching @bot2.
  const mention = new RegExp(`@${escapeRe(botUsername)}(?!\\w)`, 'gi');
  const mentioned = raw.search(mention) !== -1;
  if (!mentioned && msg.reply_to_message?.from?.id !== botId) return null;
  return { text: raw.replace(mention, ' ').replace(/\s+/g, ' ').trim(), mentioned };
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

/**
 * Request for a post written from a quoted chat message: the quote is the material, the user's note is the task.
 * English wrapper by project rule (technical prompts in English); the material and the note stay as written.
 */
export function withQuotedMaterial(note: string, quoted: string): string {
  return `Material from the chat (a quoted message):\n"""\n${quoted}\n"""\n\nTask: ${note || 'Write a post based on this material.'}`;
}
