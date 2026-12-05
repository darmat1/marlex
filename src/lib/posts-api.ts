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
