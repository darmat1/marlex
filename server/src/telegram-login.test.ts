// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db/index.js', () => ({ db: {} }));
const { pollStatus } = await import('./telegram-login.js');

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const now = new Date('2026-12-05T12:00:00Z');
const row = (over: Partial<{ status: string; secretHash: string; expiresAt: Date }> = {}) => ({
  status: 'pending',
  secretHash: hash('s3cret'),
  expiresAt: new Date('2026-12-05T12:05:00Z'),
  ...over,
});

describe('pollStatus', () => {
  it('unknown request', () => expect(pollStatus(undefined, 's3cret', now)).toBe('invalid'));
  it('wrong secret', () => expect(pollStatus(row(), 'nope', now)).toBe('invalid'));
  it('pending', () => expect(pollStatus(row(), 's3cret', now)).toBe('pending'));
  it('approved', () => expect(pollStatus(row({ status: 'approved' }), 's3cret', now)).toBe('approved'));
  it('denied wins over expiry', () =>
    expect(pollStatus(row({ status: 'denied', expiresAt: new Date('2026-12-05T11:00:00Z') }), 's3cret', now)).toBe('denied'));
  it('used is invalid', () => expect(pollStatus(row({ status: 'used' }), 's3cret', now)).toBe('invalid'));
  it('expired', () => expect(pollStatus(row({ expiresAt: new Date('2026-12-05T11:59:59Z') }), 's3cret', now)).toBe('expired'));
});
