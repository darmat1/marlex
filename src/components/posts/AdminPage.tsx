import React, { useEffect, useState } from 'react';
import { api, errorText, type DefaultPrompts, type MemberSummary } from '../../lib/posts-api';
import { box, field, primary, secondary } from './PostsPage';

const PROMPTS = [
  ['promptEditor', 'Промпт редакции', 'editor'],
  ['promptFactcheck', 'Промпт фактчекера', 'factcheck'],
  ['promptCover', 'Промпт обложки', 'cover'],
] as const;

/** Edge Functions cannot resize images, so the browser shrinks examples to 1080px JPEG before upload. */
async function shrink(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1080 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.88);
}

export const AdminPage: React.FC = () => {
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [defaults, setDefaults] = useState<DefaultPrompts | null>(null);
  const [users, setUsers] = useState<{ id: string; email: string; name: string }[]>([]);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<MemberSummary[]>('/admin/members').then(setMembers).catch((e) => setError(errorText(e)));
    api<typeof users>('/admin/users').then(setUsers).catch((e) => setError(errorText(e)));
  };
  useEffect(() => {
    load();
    api<DefaultPrompts>('/admin/defaults').then(setDefaults).catch(() => undefined);
  }, []);

  const add = async () => {
    setError(null);
    try {
      await api('/admin/members', { body: { email } });
      setEmail('');
      load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <section className={box}>
          <label htmlFor="member-email" className="mb-2 block text-xs font-semibold text-zinc-400">
            Дать доступ к генератору
          </label>
          <div className="flex gap-2">
            <select id="member-email" className={field} value={email} onChange={(e) => setEmail(e.target.value)} disabled={!users.length}>
              <option value="">{users.length ? 'Выбери пользователя' : 'Все зарегистрированные уже добавлены'}</option>
              {users.map((u) => (
                <option key={u.id} value={u.email}>
                  {u.name ? `${u.name} · ${u.email}` : u.email}
                </option>
              ))}
            </select>
            <button className={primary} disabled={!email.trim()} onClick={add}>
              Добавить
            </button>
          </div>
          {error && (
            <p role="alert" className="mt-2 text-sm text-red-400">
              {error}
            </p>
          )}
        </section>
        {members.map((m) => (
          <MemberCard key={m.userId} m={m} defaults={defaults} onChange={load} />
        ))}
      </div>
    </div>
  );
};

const MemberCard: React.FC<{ m: MemberSummary; defaults: DefaultPrompts | null; onChange: () => void }> = ({ m, defaults, onChange }) => {
  const [channel, setChannel] = useState(m.channel ?? '');
  const [prompts, setPrompts] = useState({
    promptEditor: m.promptEditor ?? '',
    promptFactcheck: m.promptFactcheck ?? '',
    promptCover: m.promptCover ?? '',
  });
  const [message, setMessage] = useState<string | null>(null);

  const call = async (fn: () => Promise<unknown>, ok: string) => {
    setMessage(null);
    try {
      await fn();
      setMessage(ok);
      onChange();
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <section className={`${box} space-y-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-zinc-100">
          {m.name} <span className="font-normal text-zinc-400">{m.email}</span>
        </h2>
        <p className="text-xs text-zinc-400">
          Telegram: {m.telegramLinked ? 'да' : 'нет'} · свой ключ: {m.hasOwnKey ? 'да' : 'нет'} · за месяц ${m.monthCostUsd.toFixed(2)}
        </p>
      </div>
      <label className="block text-xs text-zinc-400" htmlFor={`ch-${m.userId}`}>
        Канал для публикации (бот должен быть в нём администратором)
      </label>
      <input id={`ch-${m.userId}`} className={field} value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="@channel или -100…" />
      <div className="space-y-2">
        <p className="text-xs text-zinc-400">Примеры обложек: бот повторит их стиль, но не содержание (до 4 картинок)</p>
        <div className="flex flex-wrap gap-2">
          {m.refs.map((ref) => (
            <div key={ref.id} className="relative">
              <img src={ref.url} alt="Пример обложки" className="h-28 rounded border border-zinc-800" />
              <button
                aria-label="Удалить пример"
                className="absolute right-1 top-1 rounded bg-zinc-950/80 px-1 text-xs text-zinc-200"
                onClick={() => call(() => api(`/admin/refs/${ref.id}`, { method: 'DELETE' }), 'Пример удалён')}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
        {m.refs.length < 4 && (
          <label className={`${secondary} inline-block cursor-pointer`}>
            + Загрузить картинку
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) call(async () => api(`/admin/members/${m.userId}/refs`, { body: { dataUrl: await shrink(file) } }), 'Пример добавлен');
              }}
            />
          </label>
        )}
      </div>
      {PROMPTS.map(([key, label, def]) => (
        <div key={key} className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-xs text-zinc-400" htmlFor={`${key}-${m.userId}`}>
              {label} (пусто = по умолчанию)
            </label>
            <button className="text-xs text-amber-300 underline" onClick={() => setPrompts({ ...prompts, [key]: defaults?.[def] ?? '' })}>
              Подставить текст по умолчанию
            </button>
          </div>
          <textarea
            id={`${key}-${m.userId}`}
            className={`${field} h-40 font-mono text-xs`}
            value={prompts[key]}
            onChange={(e) => setPrompts({ ...prompts, [key]: e.target.value })}
          />
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <button className={primary} onClick={() => call(() => api(`/admin/members/${m.userId}`, { method: 'PUT', body: { channel, ...prompts } }), 'Сохранено')}>
          Сохранить
        </button>
        <button
          className={secondary}
          onClick={() => window.confirm(`Убрать доступ у ${m.email}?`) && call(() => api(`/admin/members/${m.userId}`, { method: 'DELETE' }), 'Доступ убран')}
        >
          Убрать доступ
        </button>
      </div>
      {message && (
        <p role="status" className="text-sm text-zinc-300">
          {message}
        </p>
      )}
    </section>
  );
};
