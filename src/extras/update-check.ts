// Standardized 24h cached update check against GitHub Releases.
// Opt out with AGENTBRIDGE_NO_UPDATE_CHECK=1. Never throws or blocks long.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface UpdateStatus {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
  checked_at: number;
  error?: string;
}

const DEFAULT_REPO = 'rodolfonobrega/agentbridge';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function parseSemver(v: string): [number, number, number] | null {
  const core = v.trim().replace(/^[vV]/, '').split(/[-+]/)[0] || '';
  const parts = core.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length < 1 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (!l || !c) return false;
  for (let i = 0; i < 3; i++) {
    if (l[i] !== c[i]) return l[i] > c[i];
  }
  return false;
}

function isDisabled(): boolean {
  const v = process.env.AGENTBRIDGE_NO_UPDATE_CHECK ?? '';
  return v !== '' && v !== '0' && v.toLowerCase() !== 'false';
}

function cachePath(): string {
  const base = process.env.AGENTBRIDGE_HOME || join(homedir(), '.agentbridge');
  return join(base, 'update-check.json');
}

export async function checkForUpdates(
  currentVersion: string,
  opts: { repo?: string; force?: boolean } = {},
): Promise<UpdateStatus> {
  const repo = opts.repo ?? DEFAULT_REPO;
  const releaseUrl = `https://github.com/${repo}/releases/latest`;
  if (isDisabled() && !opts.force) {
    return {
      current_version: currentVersion,
      latest_version: null,
      update_available: false,
      release_url: releaseUrl,
      checked_at: Math.floor(Date.now() / 1000),
      error: 'disabled by AGENTBRIDGE_NO_UPDATE_CHECK',
    };
  }

  const file = cachePath();
  if (!opts.force) {
    try {
      const cached = JSON.parse(readFileSync(file, 'utf8')) as UpdateStatus;
      if (
        cached.current_version === currentVersion &&
        Date.now() - cached.checked_at * 1000 < CACHE_TTL_MS
      ) {
        return cached;
      }
    } catch {
      // Cache missing or unreadable; refresh below.
    }
  }

  const now = Math.floor(Date.now() / 1000);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { 'User-Agent': `agentbridge/${currentVersion}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) {
      return {
        current_version: currentVersion,
        latest_version: null,
        update_available: false,
        release_url: releaseUrl,
        checked_at: now,
        error: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as { tag_name?: string; html_url?: string };
    const latest = typeof json.tag_name === 'string' ? json.tag_name.replace(/^[vV]/, '') : null;
    const status: UpdateStatus = {
      current_version: currentVersion,
      latest_version: latest,
      update_available: latest ? isNewerVersion(latest, currentVersion) : false,
      release_url: typeof json.html_url === 'string' ? json.html_url : releaseUrl,
      checked_at: now,
    };
    try {
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, JSON.stringify(status, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore cache write errors.
    }
    return status;
  } catch (err) {
    return {
      current_version: currentVersion,
      latest_version: null,
      update_available: false,
      release_url: releaseUrl,
      checked_at: now,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
