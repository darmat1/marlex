import React, { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { authClient } from '../../lib/auth-client';

type Started = { code: string; secret: string; url: string; expiresIn: number };
type Poll = { status: 'invalid' | 'pending' | 'denied' | 'expired' | 'ok' };

/** Sign-in through the bot: open the link, press «Войти» in Telegram, this page picks up the session. */
export const TelegramLogin: React.FC = () => {
  const [req, setReq] = useState<(Started & { until: number }) | null>(null);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const start = async () => {
    setMessage(null);
    setStarting(true);
    const electronApi = (window as any).electronAPI;
    // Open the tab inside the click so popup blockers allow it; the URL arrives after the fetch.
    const tab = electronApi?.openExternalUrl ? null : window.open('', '_blank');
    if (tab) tab.opener = null;
    try {
      const { data } = await authClient.$fetch<Started>('/telegram/start', { method: 'POST', body: {} }); // better-auth rejects a POST without a JSON body
      if (!data?.url) {
        tab?.close();
        return setMessage('Не удалось начать вход, попробуй ещё раз.');
      }
      if (electronApi?.openExternalUrl) electronApi.openExternalUrl(data.url);
      else if (tab) tab.location.href = data.url;
      setReq({ ...data, until: Date.now() + data.expiresIn * 1000 });
    } catch {
      tab?.close();
      setMessage('Не удалось начать вход, попробуй ещё раз.');
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => {
    if (!req) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const { data } = await authClient.$fetch<Poll>('/telegram/poll', {
          method: 'POST',
          body: { code: req.code, secret: req.secret },
        });
        if (stopped) return;
        // Signing in for an agent (OAuth): the poll answers with a redirect and the client plugin is already navigating.
        if ((data as { redirect?: boolean } | null)?.redirect) return;
        if (data?.status === 'ok') return window.location.reload();
        if (data?.status === 'denied') {
          setReq(null);
          return setMessage('Вход отклонён в Telegram.');
        }
        if (data?.status === 'expired' || data?.status === 'invalid' || Date.now() > req.until) {
          setReq(null);
          return setMessage('Время вышло, начни вход заново.');
        }
      } catch {
        if (stopped) return;
        if (Date.now() > req.until) {
          setReq(null);
          return setMessage('Время вышло, начни вход заново.');
        }
      }
      timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [req]);

  return (
    <div className="flex flex-col">
      {!req ? (
        <button
          type="button"
          onClick={start}
          disabled={starting}
          className="w-full py-2.5 px-3 rounded-xl bg-zinc-950 border border-zinc-800 hover:border-amber-500/50 text-zinc-200 hover:text-white font-semibold text-xs flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
        >
          <Send className="w-3.5 h-3.5 text-amber-400" />
          <span>{starting ? 'Открываем Telegram...' : 'Войти через Telegram'}</span>
        </button>
      ) : (
        <div className="flex flex-col gap-2.5 p-3 rounded-xl bg-zinc-950 border border-zinc-800">
          <a
            href={req.url}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full py-2.5 px-3 rounded-xl bg-amber-500/15 border border-amber-500/40 hover:bg-amber-500/25 text-amber-300 font-bold text-xs flex items-center justify-center gap-2 transition-colors"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Открыть Telegram</span>
          </a>
          <div className="flex items-center justify-between gap-2 text-xs text-zinc-400">
            <span>Жду подтверждения: нажми «✅ Войти» в боте. Telegram не открылся? Кнопка выше.</span>
            <button
              type="button"
              onClick={() => setReq(null)}
              className="text-zinc-400 hover:text-zinc-200 underline underline-offset-2 cursor-pointer shrink-0"
            >
              Отмена
            </button>
          </div>
        </div>
      )}
      {message && (
        <p role="status" className="mt-2 text-xs text-center text-red-400">
          {message}
        </p>
      )}
    </div>
  );
};
