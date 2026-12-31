// Agents that just hit a rate or usage limit, so the next fallback chain in this process skips them.
// In memory only: a long-lived process (MCP bridge, proxy, library host) benefits; a one-shot CLI call does not.

const MAX_MS = 60 * 60_000;
const QUOTA_MS = 10 * 60_000;
const SHORT_MS = 60_000;

const until = new Map<string, number>();

/** One agent, model and account: a different env means a different login. */
export const cooldownKey = (agent: string, model: string | undefined, env: Record<string, string> | undefined): string =>
  JSON.stringify([agent.toLowerCase(), model ?? '', Object.entries(env || {}).sort()]);

export function markLimited(key: string, retryAfterMs?: number, kind?: string): void {
  const ms = Math.min(MAX_MS, retryAfterMs ?? (kind === 'quota' ? QUOTA_MS : SHORT_MS));
  if (ms > 0) until.set(key, Date.now() + ms);
}

/** Milliseconds left, 0 when the agent may be tried. AGENTBRIDGE_COOLDOWN=0 turns the memory off. */
export function cooldownLeft(key: string): number {
  if (process.env.AGENTBRIDGE_COOLDOWN === '0') return 0;
  const left = (until.get(key) ?? 0) - Date.now();
  if (left > 0) return left;
  until.delete(key);
  return 0;
}

export const clearCooldown = (key: string): void => void until.delete(key);
export const clearCooldowns = (): void => until.clear();
