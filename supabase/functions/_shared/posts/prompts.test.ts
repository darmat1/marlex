import { describe, expect, it } from 'vitest';
import { coverRequest } from './prompts.ts';

describe('coverRequest', () => {
  it('leaves the style to attached examples', () => {
    expect(coverRequest('Пост', null, undefined, 2)).toContain('2 example covers are attached');
    expect(coverRequest('Пост', null)).not.toContain('example covers are attached');
  });
});
