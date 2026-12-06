// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { addressedText, botIdFromToken, displayName, isAccessCommand, isTopicsCommand, parseAccessReply, withQuotedMaterial } from './group.ts';

const BOT = 'marlextest_bot';
const BOT_ID = 777;

describe('addressedText', () => {
  it('ignores group chatter', () => expect(addressedText({ text: 'привет всем' }, BOT, BOT_ID)).toBeNull());
  it('strips the mention, any case', () => expect(addressedText({ text: '@MarlexTest_Bot  тема про ИИ' }, BOT, BOT_ID)).toEqual({ text: 'тема про ИИ', mentioned: true }));
  it('reads captions', () => expect(addressedText({ caption: 'вот @marlextest_bot' }, BOT, BOT_ID)).toEqual({ text: 'вот', mentioned: true }));
  it('accepts replies to the bot without mention', () =>
    expect(addressedText({ text: 'короче', reply_to_message: { from: { id: BOT_ID } } }, BOT, BOT_ID)).toEqual({ text: 'короче', mentioned: false }));
  it('voice reply to the bot gives empty text, not null', () =>
    expect(addressedText({ reply_to_message: { from: { id: BOT_ID } } }, BOT, BOT_ID)).toEqual({ text: '', mentioned: false }));
  it('a reply to someone else is not addressed', () =>
    expect(addressedText({ text: 'да', reply_to_message: { from: { id: 5 } } }, BOT, BOT_ID)).toBeNull());
  it('does not match a longer username', () => expect(addressedText({ text: '@marlextest_bot2 тема' }, BOT, BOT_ID)).toBeNull());
  it('keeps commands addressed to the bot', () => expect(addressedText({ text: '/темы@marlextest_bot' }, BOT, BOT_ID)).toEqual({ text: '/темы', mentioned: true }));
});

describe('commands', () => {
  it.each(['выдай доступ', 'Создай учётки', 'дай доступ ребятам', 'открой аккаунты'])('access: %s', (t) => expect(isAccessCommand(t)).toBe(true));
  it.each(['напиши пост про доступ к воде', 'выдай пост', 'тема'])('not access: %s', (t) => expect(isAccessCommand(t)).toBe(false));
  it.each(['темы', '/темы', '/topics', '/темы@marlextest_bot'])('topics: %s', (t) => expect(isTopicsCommand(t)).toBe(true));
  it('topics needs the whole text', () => expect(isTopicsCommand('темы для поста')).toBe(false));
});

describe('parseAccessReply', () => {
  it('name and email', () => expect(parseAccessReply('Мария Ши, Maria@Example.com', 'tg')).toEqual({ name: 'Мария Ши', email: 'maria@example.com' }));
  it('email first, trailing dot', () => expect(parseAccessReply('anna@ex.io — Анна-Мария.', 'tg')).toEqual({ name: 'Анна-Мария.', email: 'anna@ex.io' }));
  it('falls back to the Telegram name', () => expect(parseAccessReply('petr@ex.io', 'Пётр Петров')).toEqual({ name: 'Пётр Петров', email: 'petr@ex.io' }));
  it('no email', () => expect(parseAccessReply('Мария Ши', 'tg')).toBeNull());
});

describe('misc', () => {
  it('bot id from token', () => expect(botIdFromToken('777:AAbb')).toBe(777));
  it('display name', () => expect(displayName({ id: 1, first_name: 'Мария', last_name: 'Ши' })).toBe('Мария Ши'));
});

describe('withQuotedMaterial', () => {
  it('quote is the material, note is the task', () =>
    expect(withQuotedMaterial('акцент на цифрах', 'Стартап X привлёк $5 млн')).toBe(
      'Material from the chat (a quoted message):\n"""\nСтартап X привлёк $5 млн\n"""\n\nTask: акцент на цифрах',
    ));
  it('default task without a note', () => expect(withQuotedMaterial('', 'текст')).toContain('Task: Write a post based on this material.'));
});
