import { useEffect, useState } from 'react';
import { authClient } from '../../lib/auth-client';

// Consent screen of the OAuth provider (ADR-013): a member lets her own agent (Claude, ChatGPT) work in Marlex for her.
// better-auth sends the browser here with a signed query; the oauthProviderClient plugin sends it back with the answer.
export function OAuthConsent() {
  const query = new URLSearchParams(window.location.search);
  const clientId = query.get('client_id') ?? '';
  // Anyone can register a client and call it "Claude": the site the answer goes back to is what tells them apart.
  const returnHost = URL.canParse(query.get('redirect_uri') ?? '') ? new URL(query.get('redirect_uri')!).host : '';
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    authClient
      .$fetch<{ client_name?: string }>('/oauth2/public-client', { query: { client_id: clientId } })
      .then(({ data }) => setName(data?.client_name || 'Агент'));
  }, [clientId]);

  const answer = async (accept: boolean) => {
    setBusy(true);
    setError('');
    const { data, error: err } = await authClient.$fetch<{ url?: string }>('/oauth2/consent', {
      method: 'POST',
      body: { accept },
    });
    // better-auth's redirect plugin usually navigates already; this covers a response it skips.
    if (data?.url) return window.location.assign(data.url);
    setBusy(false);
    setError(err?.message || 'Не получилось, попробуй ещё раз');
  };

  return (
    <div className="fixed inset-0 z-50 bg-zinc-950 flex items-center justify-center p-4 font-sans">
      <div className="w-full max-w-md bg-zinc-900/90 border border-zinc-800 rounded-3xl p-8 shadow-2xl">
        <h1 className="text-xl font-bold text-white mb-3">Доступ для агента</h1>
        <p className="text-sm text-zinc-300 mb-6">
          Разрешить <b>{name || '…'}</b> работать с Marlex от твоего имени? Агент сможет читать твои и общие посты,
          сохранять черновики, рисовать обложки за счёт твоего ключа OpenRouter и публиковать в канал по твоей команде.
        </p>
        {returnHost && (
          <p className="text-xs text-zinc-400 mb-6">
            После ответа вернёмся на <b>{returnHost}</b>. Разрешай, только если подключаешь агента на этом сайте.
          </p>
        )}
        {error && <p className="text-sm text-red-400 mb-4">{error}</p>}
        <div className="flex gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => answer(true)}
            className="flex-1 rounded-xl bg-amber-500 px-4 py-2.5 font-semibold text-zinc-950 disabled:opacity-50"
          >
            Разрешить
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => answer(false)}
            className="flex-1 rounded-xl border border-zinc-700 px-4 py-2.5 text-zinc-200 disabled:opacity-50"
          >
            Отказать
          </button>
        </div>
      </div>
    </div>
  );
}
