import { Buffer } from 'node:buffer';
import { env } from './env.ts';

// One fetch helper for all OpenRouter calls (pattern from Ink CRM3.0 creative-assist / creative-generate).
// The openai SDK doesn't type OpenRouter server tools, /images or /audio/transcriptions: see ADR-011.

const BASE = 'https://openrouter.ai/api/v1';

export interface AiConfig {
  apiKey: string;
  textModels: string[];
  imageModels: string[];
  sttModels: string[];
}

export interface Usage {
  model: string;
  costUsd: number | null;
  durationMs: number;
}

export class OpenRouterError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'OpenRouterError';
  }
}

export class NoCreditsError extends OpenRouterError {
  constructor(message: string) {
    super(message, 402);
    this.name = 'NoCreditsError';
  }
}

// Supabase Free: one invocation lives 150 s. Each budget below covers ALL fallback models of one call,
// so a slow failure on the first model leaves the second only the rest of the budget.
const toolsTimeout = () => Number(env('POSTS_TOOLS_TIMEOUT_MS')) || 125_000;
const PLAIN_TIMEOUT = 45_000;
const IMAGE_TIMEOUT = 90_000;
const STT_TIMEOUT = 60_000;

async function call(apiKey: string, path: string, body: unknown, timeoutMs: number): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://marlex.vercel.app',
      'X-Title': 'Marlex Posts',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const payload = await res.json().catch(() => ({}));
  if (res.status === 402) throw new NoCreditsError(payload?.error?.message ?? 'OpenRouter: no credits');
  // Providers sometimes return HTTP 200 with an error body.
  if (!res.ok || payload?.error) {
    throw new OpenRouterError(payload?.error?.message ?? `OpenRouter: HTTP ${res.status}`, res.status);
  }
  return payload;
}

const MIN_ATTEMPT_MS = 10_000;

async function withFallback<T>(models: string[], budgetMs: number, run: (model: string, timeoutMs: number) => Promise<T>): Promise<T> {
  const deadline = Date.now() + budgetMs;
  let last: unknown = new OpenRouterError('No models configured', 500);
  for (const model of models) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs < MIN_ATTEMPT_MS) break; // not enough time left for another model
    try {
      return await run(model, timeoutMs);
    } catch (err) {
      // No credits or a timeout won't get better on the next model within the same invocation.
      if (err instanceof NoCreditsError || (err instanceof Error && err.name === 'TimeoutError')) throw err;
      last = err;
      console.error(`[openrouter] ${model}:`, err instanceof Error ? err.message : err);
    }
  }
  throw last;
}

const costOf = (payload: any): number | null => (typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null);

export function outputText(payload: any): string {
  const messages = (payload?.output ?? []).filter((o: any) => o?.type === 'message');
  const last = messages[messages.length - 1];
  return (last?.content ?? [])
    .filter((c: any) => c?.type === 'output_text')
    .map((c: any) => c.text)
    .join('')
    .trim();
}

export interface RespondInput {
  system: string;
  user: string;
  /** web_search + web_fetch server tools; OpenRouter runs the tool loop itself. */
  tools?: boolean;
  maxOutputTokens?: number;
}

export function respond(cfg: AiConfig, input: RespondInput): Promise<{ text: string } & Usage> {
  return withFallback(cfg.textModels, input.tools ? toolsTimeout() : PLAIN_TIMEOUT, async (model, timeoutMs) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/responses',
      {
        model,
        input: [
          { type: 'message', role: 'system', content: [{ type: 'input_text', text: input.system }] },
          { type: 'message', role: 'user', content: [{ type: 'input_text', text: input.user }] },
        ],
        max_output_tokens: input.maxOutputTokens ?? 8000,
        ...(input.tools
          ? {
              tools: [
                { type: 'openrouter:web_search', parameters: { max_results: 5 } },
                { type: 'openrouter:web_fetch', parameters: { max_content_tokens: 6000 } },
              ],
              max_tool_calls: 8,
            }
          : {}),
      },
      timeoutMs,
    );
    if (payload.status === 'failed') throw new OpenRouterError(payload.error?.message ?? 'Response failed', 502);
    const text = outputText(payload);
    if (!text) throw new OpenRouterError('Empty response', 502);
    return { text, model: payload.model ?? model, costUsd: costOf(payload), durationMs: Date.now() - started };
  });
}

export function image(
  cfg: AiConfig,
  prompt: string,
  references: string[],
): Promise<{ data: Uint8Array; mediaType: string } & Usage> {
  return withFallback(cfg.imageModels, IMAGE_TIMEOUT, async (model, timeoutMs) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/images',
      {
        model,
        prompt,
        n: 1,
        aspect_ratio: '4:5',
        resolution: '1K', // Telegram shows covers at ~1280 px; 2K files reach 5 MB, too heavy for link previews and Free storage
        ...(references.length ? { input_references: references.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}),
      },
      timeoutMs,
    );
    const first = payload?.data?.[0];
    if (!first?.b64_json) throw new OpenRouterError('No image returned', 502);
    return {
      data: new Uint8Array(Buffer.from(first.b64_json, 'base64')),
      mediaType: first.media_type ?? 'image/png',
      model,
      costUsd: costOf(payload),
      durationMs: Date.now() - started,
    };
  });
}

export function transcribe(cfg: AiConfig, audio: Uint8Array, format: string): Promise<{ text: string } & Usage> {
  return withFallback(cfg.sttModels, STT_TIMEOUT, async (model, timeoutMs) => {
    const started = Date.now();
    const payload = await call(
      cfg.apiKey,
      '/audio/transcriptions',
      { model, language: 'ru', input_audio: { data: Buffer.from(audio).toString('base64'), format } },
      timeoutMs,
    );
    const text = String(payload?.text ?? '').trim();
    if (!text) throw new OpenRouterError('Empty transcription', 502);
    return { text, model, costUsd: costOf(payload), durationMs: Date.now() - started };
  });
}

/** True when OpenRouter accepts the key. Used before storing a member's own key. */
export async function checkKey(apiKey: string): Promise<boolean> {
  const res = await fetch(`${BASE}/key`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}
