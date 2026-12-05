// @vitest-environment node
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { decryptSecret, encryptSecret, sameSecret } from './secrets.ts';

beforeAll(() => {
  const secret = randomBytes(32).toString('base64');
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MEMBER_KEYS_SECRET' ? secret : undefined) } });
});

describe('encryptSecret / decryptSecret', () => {
  it('round-trips and never stores plaintext', async () => {
    const stored = await encryptSecret('sk-or-v1-abc');
    expect(stored).not.toContain('sk-or');
    expect(await decryptSecret(stored)).toBe('sk-or-v1-abc');
  });
  it('rejects tampered ciphertext', async () => {
    const [iv, enc] = (await encryptSecret('sk-or-v1-abc')).split('.');
    const flipped = Buffer.from(enc, 'base64');
    flipped[0] ^= 1;
    await expect(decryptSecret(`${iv}.${flipped.toString('base64')}`)).rejects.toThrow();
  });
});

describe('sameSecret', () => {
  it('rejects missing or different values', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('abc', 'abcd')).toBe(false);
    expect(sameSecret(undefined, 'abc')).toBe(false);
    expect(sameSecret('abc', undefined)).toBe(false);
  });
});
