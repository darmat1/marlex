// Runtime glue for Supabase Edge Functions (Deno). Kept tiny so every other module stays testable in Vitest,
// where tests replace `Deno` and `EdgeRuntime` with vi.stubGlobal.

type DenoEnv = { env: { get(name: string): string | undefined } };
type Runtime = { waitUntil(work: Promise<unknown>): void };

export function env(name: string): string | undefined {
  return (globalThis as unknown as { Deno?: DenoEnv }).Deno?.env.get(name) || undefined;
}

export function requireEnv(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** Keeps the worker alive after the response. On the Free plan the whole run still ends at 150 s. */
export function background(work: Promise<unknown>): void {
  (globalThis as unknown as { EdgeRuntime?: Runtime }).EdgeRuntime?.waitUntil(work);
}
