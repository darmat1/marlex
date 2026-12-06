import { Buffer } from 'node:buffer';
import { db, must, REFS } from './db.ts';
import { env } from './env.ts';

export interface Member {
  user_id: string;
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

export interface TelegramUser {
  id: string;
  email: string;
  name: string;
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

export async function userByTelegram(telegramId: number): Promise<TelegramUser | null> {
  return must(await db.from('user').select('id, email, name').eq('telegram_id', telegramId).maybeSingle());
}

export async function memberByTelegram(telegramId: number): Promise<Member | null> {
  const u = await userByTelegram(telegramId);
  return u ? getMember(u.id) : null;
}

/** The member's own chat with the bot (her Telegram id), or null when Telegram is not linked. */
export async function telegramIdOf(userId: string): Promise<number | null> {
  const row = must(await db.from('user').select('telegram_id').eq('id', userId).maybeSingle());
  return row?.telegram_id ?? null;
}

export async function telegramLinked(userId: string): Promise<boolean> {
  const u = must(await db.from('user').select('telegram_id').eq('id', userId).maybeSingle());
  return u?.telegram_id != null;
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
  // One Telegram account belongs to one user (unique column): detach it elsewhere first.
  must(await db.from('user').update({ telegram_id: null }).eq('telegram_id', telegramUserId).neq('id', row.user_id));
  must(await db.from('user').update({ telegram_id: telegramUserId, updatedAt: now() }).eq('id', row.user_id));
  must(
    await db
      .from('post_members')
      .update({ link_code: null, link_code_expires: null, updated_at: now() })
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
  const users: { id: string; email: string; name: string; telegram_id: number | null }[] = must(
    await db.from('user').select('id, email, name, telegram_id').in('id', ids),
  );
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
      telegramLinked: u?.telegram_id != null,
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

/** Registered users who are not members yet, for the admin picker. */
// ponytail: loads every user; fine for a handful, add search/pagination if the site grows.
export async function listCandidates(): Promise<{ id: string; email: string; name: string }[]> {
  const members: { user_id: string }[] = must(await db.from('post_members').select('user_id'));
  const taken = new Set(members.map((m) => m.user_id));
  const users: { id: string; email: string; name: string }[] = must(await db.from('user').select('id, email, name').order('createdAt'));
  return users.filter((u) => !taken.has(u.id));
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

// ─── Group invites & Telegram login ───────────────────────

const INVITE_TTL_MS = 7 * 86_400_000;

export async function createInvite(chatId: number, messageId: number, createdBy: string) {
  must(
    await db.from('telegram_invites').insert({
      chat_id: chatId,
      message_id: messageId,
      created_by: createdBy,
      expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
    }),
  );
}

/** null when the message is not an invite. */
export async function inviteStatus(chatId: number, messageId: number): Promise<'active' | 'expired' | null> {
  const row = must(
    await db.from('telegram_invites').select('expires_at').eq('chat_id', chatId).eq('message_id', messageId).maybeSingle(),
  );
  if (!row) return null;
  return new Date(row.expires_at) > new Date() ? 'active' : 'expired';
}

async function ensureMember(userId: string) {
  must(await db.from('post_members').upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true }));
}

export type GrantResult = { kind: 'created' | 'existing'; name: string } | { kind: 'email_taken' } | { kind: 'email_forbidden' };

/**
 * Account for a person who answered an invite. Never attaches the Telegram id to an existing account found by email:
 * anyone could type someone else's email and then sign in to that account through Telegram.
 */
export async function grantFromTelegram(telegramId: number, name: string, email: string): Promise<GrantResult> {
  const linked = await userByTelegram(telegramId);
  if (linked) {
    await ensureMember(linked.id);
    return { kind: 'existing', name: linked.name };
  }
  if (isSuperadmin(email)) return { kind: 'email_forbidden' };
  const taken = must(await db.from('user').select('id').eq('email', email).maybeSingle());
  if (taken) return { kind: 'email_taken' };
  const id = crypto.randomUUID();
  // better-auth columns are timestamp without time zone holding UTC wall time; an ISO string stores exactly that.
  const ts = now();
  must(await db.from('user').insert({ id, name, email, emailVerified: false, telegram_id: telegramId, createdAt: ts, updatedAt: ts }));
  await ensureMember(id);
  return { kind: 'created', name };
}

export async function loginRequest(code: string): Promise<{ status: string; expires_at: string } | null> {
  return must(await db.from('telegram_login_requests').select('status, expires_at').eq('code', code).maybeSingle());
}

/** One conditional update, so a request is decided once and never after it expired. */
export async function decideLogin(code: string, userId: string, approve: boolean): Promise<boolean> {
  const rows: unknown[] = must(
    await db
      .from('telegram_login_requests')
      .update({ status: approve ? 'approved' : 'denied', user_id: approve ? userId : null })
      .eq('code', code)
      .eq('status', 'pending')
      .gt('expires_at', now())
      .select('code'),
  );
  return rows.length > 0;
}
