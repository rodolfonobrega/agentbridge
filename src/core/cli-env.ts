// Environment settings every headless run of a CLI wants. A value the user set always wins.
import os from 'node:os';
import path from 'node:path';

/** agy updates itself in the background; on Windows that can open a console window that takes focus. */
export function agyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: env.AGY_CLI_DISABLE_AUTO_UPDATE ?? 'true' };
}

/**
 * OpenCode 2.3+ runs shell commands through a helper (opencode-pty) that can fail on Windows with
 * "opencode-pty request timed out" (anomalyco/opencode#73031). Pointing it at a path that cannot exist
 * makes OpenCode start the command directly. Ignored by older versions and by other agents.
 */
export function openCodeEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env;
  const own = env.OPENCODE_PTY_BIN ?? process.env.OPENCODE_PTY_BIN;
  return { ...env, OPENCODE_PTY_BIN: own ?? path.join(os.devNull, 'agentbridge-no-pty') };
}
