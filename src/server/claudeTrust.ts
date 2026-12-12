// Whether Claude Code trusts a folder, read from its own config (W198). Internal to Claude Code, so
// this is its one adapter, and it fails soft: anything it can't read or doesn't recognise is 'unknown',
// which the callers treat as saying nothing.
//
// - The config is `$CLAUDE_CONFIG_DIR/.claude.json`, or `~/.claude.json`, whose `projects` map has an
//   entry per folder with `hasTrustDialogAccepted`.
// - Trust in a folder covers the plain folders below it (spike 020, finding 4), so `true` on the folder
//   or any folder above it reads as 'trusted'. A `false` isn't evidence either way: Claude Code writes
//   one for a folder that inherited trust. So 'untrusted' means no `true` on the folder or above it.
// - Advisory only. pitwall never writes trust, and never decides from this whether to start a session:
//   Claude Code's own answer to the start is the check (spike 020). It's for a notice before that.

import { open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type FolderTrust = 'trusted' | 'untrusted' | 'unknown';

/** The most of the config it reads: a larger file is 'unknown'. */
export const CLAUDE_CONFIG_MAX_BYTES = 32 * 1024 * 1024;

/** Claude Code's config file: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR;
  return dir !== undefined && dir !== '' && path.isAbsolute(dir) ? path.join(dir, '.claude.json') : path.join(home, '.claude.json');
}

/** The folder and each folder above it, nearest first. */
function selfAndParents(folder: string): string[] {
  const out: string[] = [];
  let current = path.resolve(folder);
  for (;;) {
    out.push(current);
    const parent = path.dirname(current);
    if (parent === current) return out;
    current = parent;
  }
}

/** From the config's text: whether `folder`, or a folder above it, is trusted. */
export function trustFromConfig(text: string, folder: string): FolderTrust {
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return 'unknown';
  }
  if (typeof config !== 'object' || config === null) return 'unknown';
  const projects = (config as Record<string, unknown>).projects;
  if (typeof projects !== 'object' || projects === null || Array.isArray(projects)) return 'unknown';
  for (const dir of selfAndParents(folder)) {
    if (!Object.hasOwn(projects, dir)) continue;
    const entry = (projects as Record<string, unknown>)[dir];
    if (typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>).hasTrustDialogAccepted === true) return 'trusted';
  }
  return 'untrusted';
}

/** Whether Claude Code trusts `folder`, read from `file` (default claudeConfigFile()). Never rejects. */
export async function readFolderTrust(folder: string, file: string = claudeConfigFile()): Promise<FolderTrust> {
  try {
    const handle = await open(file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > CLAUDE_CONFIG_MAX_BYTES) return 'unknown';
      return trustFromConfig(await handle.readFile('utf8'), folder);
    } finally {
      await handle.close();
    }
  } catch {
    return 'unknown';
  }
}
