// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

vi.mock('./db.ts', () => ({ db: {}, must: vi.fn(), REFS: 'post-cover-refs' }));
const envVars: Record<string, string> = {};
vi.stubGlobal('Deno', { env: { get: (k: string) => envVars[k] } });
const { isSuperadmin } = await import('./access.ts');

describe('isSuperadmin', () => {
  it('matches the env list case-insensitively', () => {
    envVars.SUPERADMIN_EMAILS = 'Owner@Example.com, second@example.com';
    expect(isSuperadmin('owner@example.com')).toBe(true);
    expect(isSuperadmin('SECOND@example.com')).toBe(true);
    expect(isSuperadmin('other@example.com')).toBe(false);
  });
  it('is false when the list is empty or the email is missing', () => {
    envVars.SUPERADMIN_EMAILS = '';
    expect(isSuperadmin('owner@example.com')).toBe(false);
    envVars.SUPERADMIN_EMAILS = 'owner@example.com';
    expect(isSuperadmin(undefined)).toBe(false);
  });
});
