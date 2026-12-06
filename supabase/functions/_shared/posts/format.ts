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

/** «Проверка» as one chat message: our bold heading (the model's own heading line is dropped) and the cost. */
export function checkMessage(check: string | null, cost: string): string {
  const body = (check ?? '').replace(CHECK_LINE, '').trim();
  return [body && `**Проверка (не для публикации)**\n${body}`, cost].filter(Boolean).join('\n\n');
}
const CHECK_LINE = /^\s*[*_#\s]*Проверка[^:\n]*:?[*_]*[ \t]*\n?/i;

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

/** Dollars the Russian way: $0,31; under a cent shows as <$0,01. */
export function usd(n: number): string {
  return n < 0.005 ? '<$0,01' : `$${n.toFixed(2).replace('.', ',')}`;
}

/** Footer for the bot's reports: what the post (with all its versions) has cost so far. */
export function costLine(cost: { usd: number; unpriced: number }): string {
  const tail = cost.unpriced ? ` (и ${cost.unpriced} выз. без цены)` : '';
  return `💰 Всего за пост: ${usd(cost.usd)}${tail}`;
}
