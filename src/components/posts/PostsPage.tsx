import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Loader2, Megaphone, Search, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { api, errorText, type Me, type PostDto, type TopicsDto } from '../../lib/posts-api';

export const box = 'rounded-xl border border-zinc-800 bg-zinc-900/60 p-4';
const btn =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40';
export const primary = `${btn} bg-amber-500 text-zinc-950 hover:bg-amber-400`;
export const secondary = `${btn} bg-zinc-800 text-zinc-200 hover:bg-zinc-700`;
export const field =
  'w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500 focus:outline-none';
const title = (text: string) => (text.split('\n').find((l) => l.trim()) ?? '').replace(/[*#]/g, '').trim();

export const PostsPage: React.FC<{ me: Me; onMeChange: () => void }> = ({ me, onMeChange }) => {
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [post, setPost] = useState<PostDto | null>(null);
  const [draft, setDraft] = useState('');
  const [instruction, setInstruction] = useState('');
  const [coverNote, setCoverNote] = useState('');
  const [topics, setTopics] = useState<TopicsDto | null>(null);
  const [history, setHistory] = useState<PostDto[]>([]);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);

  const loadHistory = () => api<PostDto[]>('/posts').then(setHistory).catch(() => undefined);
  useEffect(() => {
    loadHistory();
  }, []);

  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(errorText(e));
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  const show = (p: PostDto) => {
    setPost(p);
    setDraft(p.text);
    setPublishedUrl(null);
  };

  const drawCover = async (p: PostDto, note?: string) => {
    const covered = await run('Рисую обложку…', () => api<PostDto>(`/posts/${p.id}/cover`, { body: { instruction: note } }));
    if (covered) show(covered);
    loadHistory();
  };

  const write = async (body: { request: string } | { topicsText: string; n: number }) => {
    const p = await run('Пишу пост, это до 2 минут…', () => api<PostDto>('/posts', { body }));
    if (!p) return;
    show(p);
    await drawCover(p);
  };

  const findTopics = async () => {
    const t = await run('Ищу темы, это до 2 минут…', () => api<TopicsDto>('/topics', { body: {} }));
    if (t) setTopics(t);
  };

  const edit = async () => {
    if (!post) return;
    const p = await run('Вношу правку…', () => api<PostDto>(`/posts/${post.id}/edit`, { body: { instruction } }));
    if (!p) return;
    setInstruction('');
    show(p);
    if (!p.cover_url) await drawCover(p);
    else loadHistory();
  };

  const saveText = async () => {
    if (!post) return;
    const p = await run('Сохраняю…', () => api<PostDto>(`/posts/${post.id}/text`, { method: 'PUT', body: { text: draft } }));
    if (p) show(p);
  };

  const factcheck = async () => {
    if (!post) return;
    const r = await run('Проверяю факты, это до 2 минут…', () => api<{ factcheck: string }>(`/posts/${post.id}/factcheck`, { body: {} }));
    if (r) setPost({ ...post, factcheck: r.factcheck });
  };

  const publish = async () => {
    if (!post || !me.channel || !window.confirm(`Опубликовать в ${me.channel}?`)) return;
    const r = await run('Публикую…', () => api<{ url: string | null }>(`/posts/${post.id}/publish`, { body: {} }));
    if (!r) return;
    setPost({ ...post, published_at: new Date().toISOString() });
    setPublishedUrl(r.url);
    loadHistory();
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-5xl space-y-4 p-6">
        <section className={box}>
          <label htmlFor="post-request" className="mb-2 block text-xs font-semibold text-zinc-400">
            Тема, ссылка или мысль
          </label>
          <textarea
            id="post-request"
            className={`${field} h-28`}
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder="Например: созвонились с Сашей, обсудили…"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button className={primary} disabled={!!busy || !request.trim()} onClick={() => write({ request })}>
              <Sparkles className="h-3.5 w-3.5" /> Написать пост
            </button>
            <button className={secondary} disabled={!!busy} onClick={findTopics}>
              <Search className="h-3.5 w-3.5" /> Найти темы
            </button>
          </div>
        </section>

        {busy && (
          <p role="status" className="flex items-center gap-2 text-sm text-amber-300">
            <Loader2 className="h-4 w-4 animate-spin" /> {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}

        {topics && (
          <section className={box}>
            <pre className="whitespace-pre-wrap font-sans text-sm text-zinc-200">{topics.text}</pre>
            <div className="mt-3 flex flex-wrap gap-2">
              {topics.topics.map((t) => (
                <button key={t.n} className={secondary} disabled={!!busy} onClick={() => write({ topicsText: topics.text, n: t.n })}>
                  ✍️ {t.n}. {t.title}
                </button>
              ))}
            </div>
          </section>
        )}

        {post && (
          <section className={`${box} grid gap-4 md:grid-cols-[1fr_300px]`}>
            <div className="space-y-3">
              <textarea aria-label="Текст поста" className={`${field} h-80`} value={draft} onChange={(e) => setDraft(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                <button className={secondary} disabled={!!busy || draft === post.text || !!post.published_at} onClick={saveText}>
                  Сохранить текст
                </button>
                <button className={secondary} disabled={!!busy} onClick={factcheck}>
                  <ShieldCheck className="h-3.5 w-3.5" /> Фактчек
                </button>
                <button className={primary} disabled={!!busy || !me.channel || !!post.published_at} onClick={publish}>
                  <Megaphone className="h-3.5 w-3.5" /> {post.published_at ? 'Опубликован' : 'В канал'}
                </button>
              </div>
              {!me.channel && <p className="text-xs text-zinc-500">Канал не задан: публикацию включает администратор.</p>}
              {publishedUrl && (
                <a className="text-sm text-amber-300 underline" href={publishedUrl} target="_blank" rel="noreferrer">
                  Открыть пост в канале
                </a>
              )}
              <div className="flex gap-2">
                <input
                  aria-label="Правка"
                  className={field}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="Правка: короче, убери второй абзац…"
                />
                <button className={secondary} disabled={!!busy || !instruction.trim()} onClick={edit}>
                  <Send className="h-3.5 w-3.5" /> Править
                </button>
              </div>
              {post.check_text && (
                <details open className="text-sm text-zinc-300">
                  <summary className="cursor-pointer text-xs font-semibold text-zinc-400">Проверка (не для публикации)</summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans">{post.check_text}</pre>
                </details>
              )}
              {post.factcheck && (
                <details open className="text-sm text-zinc-300">
                  <summary className="cursor-pointer text-xs font-semibold text-zinc-400">Отчёт фактчекера</summary>
                  <pre className="mt-2 whitespace-pre-wrap font-sans">{post.factcheck}</pre>
                </details>
              )}
            </div>
            <div className="space-y-2">
              {post.cover_url ? (
                <img src={post.cover_url} alt="Обложка поста" className="w-full rounded-lg border border-zinc-800" />
              ) : (
                <div className="flex aspect-[4/5] items-center justify-center rounded-lg border border-dashed border-zinc-700 text-xs text-zinc-500">
                  Обложки пока нет
                </div>
              )}
              <input
                aria-label="Пожелание к обложке"
                className={field}
                value={coverNote}
                onChange={(e) => setCoverNote(e.target.value)}
                placeholder="Пожелание к обложке, необязательно"
              />
              <button
                className={secondary}
                disabled={!!busy || !!post.published_at}
                onClick={() => drawCover(post, coverNote.trim() || undefined)}
              >
                <ImageIcon className="h-3.5 w-3.5" /> {post.cover_url ? 'Перерисовать' : 'Нарисовать'}
              </button>
            </div>
          </section>
        )}

        <PostsSettings me={me} onSaved={onMeChange} />

        {history.length > 0 && (
          <section className={box}>
            <h2 className="mb-2 text-xs font-semibold text-zinc-400">История</h2>
            <ul className="divide-y divide-zinc-800">
              {history.map((p) => (
                <li key={p.id}>
                  <button className="w-full py-2 text-left text-sm text-zinc-300 hover:text-white" onClick={() => show(p)}>
                    {title(p.text)}{' '}
                    <span className="text-xs text-zinc-500">
                      {new Date(p.created_at).toLocaleString('ru-RU')}
                      {p.published_at ? ' · опубликован' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
};

const PostsSettings: React.FC<{ me: Me; onSaved: () => void }> = ({ me, onSaved }) => {
  const [key, setKey] = useState('');
  const [textModels, setTextModels] = useState(me.textModels ?? '');
  const [imageModels, setImageModels] = useState(me.imageModels ?? '');
  const [link, setLink] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const save = async (body: Record<string, string | null>) => {
    setMessage(null);
    try {
      await api('/settings', { method: 'PUT', body });
      setKey('');
      setMessage('Сохранено');
      onSaved();
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  const getLink = async () => {
    setMessage(null);
    try {
      setLink((await api<{ url: string }>('/telegram-link', { body: {} })).url);
    } catch (e) {
      setMessage(errorText(e));
    }
  };

  return (
    <section className={box}>
      <h2 className="mb-3 text-xs font-semibold text-zinc-400">Настройки</h2>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="space-y-2 text-sm text-zinc-300">
          <p>Telegram: {me.telegramLinked ? 'подключён' : 'не подключён'}</p>
          <button className={secondary} onClick={getLink}>
            {me.telegramLinked ? 'Подключить заново' : 'Подключить Telegram'}
          </button>
          {link && (
            <p>
              <a className="text-amber-300 underline" href={link} target="_blank" rel="noreferrer">
                Открыть бота
              </a>{' '}
              <span className="text-xs text-zinc-500">ссылка действует 30 минут</span>
            </p>
          )}
          <p>Канал: {me.channel ?? 'не задан, обратись к администратору'}</p>
        </div>
        <div className="space-y-2">
          <label htmlFor="or-key" className="block text-xs text-zinc-400">
            Свой ключ OpenRouter {me.keyHint ? `(сейчас ${me.keyHint})` : '(сейчас общий)'}
          </label>
          <input id="or-key" type="password" autoComplete="off" className={field} value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-or-…" />
          <div className="flex gap-2">
            <button className={secondary} disabled={!key.trim()} onClick={() => save({ openrouterKey: key })}>
              Сохранить ключ
            </button>
            {me.keyHint && (
              <button className={secondary} onClick={() => save({ openrouterKey: null })}>
                Убрать свой ключ
              </button>
            )}
          </div>
          <label htmlFor="text-models" className="block text-xs text-zinc-400">
            Свои модели для текста, через запятую (работают только со своим ключом; пусто = по умолчанию)
          </label>
          <input id="text-models" className={field} value={textModels} onChange={(e) => setTextModels(e.target.value)} placeholder={me.defaultTextModels} />
          <label htmlFor="image-models" className="block text-xs text-zinc-400">
            Модели для обложек
          </label>
          <input id="image-models" className={field} value={imageModels} onChange={(e) => setImageModels(e.target.value)} placeholder={me.defaultImageModels} />
          <button className={secondary} onClick={() => save({ textModels, imageModels })}>
            Сохранить модели
          </button>
        </div>
      </div>
      {message && (
        <p role="status" className="mt-3 text-sm text-zinc-300">
          {message}
        </p>
      )}
    </section>
  );
};
