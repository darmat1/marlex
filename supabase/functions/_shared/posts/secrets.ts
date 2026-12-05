import { Buffer } from 'node:buffer';
import { requireEnv } from './env.ts';

// Members' own OpenRouter keys: AES-256-GCM via WebCrypto, stored as "iv.ciphertext" (auth tag appended), base64.
async function key(): Promise<CryptoKey> {
  const raw = new Uint8Array(Buffer.from(requireEnv('MEMBER_KEYS_SECRET'), 'base64'));
  if (raw.length !== 32) throw new Error('MEMBER_KEYS_SECRET must be 32 bytes, base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(plain));
  return `${Buffer.from(iv).toString('base64')}.${Buffer.from(enc).toString('base64')}`;
}

export async function decryptSecret(stored: string): Promise<string> {
  const [iv, enc] = stored.split('.').map((part) => new Uint8Array(Buffer.from(part, 'base64')));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await key(), enc);
  return new TextDecoder().decode(plain);
}

/** Constant-time comparison for the webhook secret (pattern from CRM3.0 booking-bot). */
export function sameSecret(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected || given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
