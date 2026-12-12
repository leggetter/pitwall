// Whether Claude Code trusts a folder, read from its own config (W198). Internal to Claude Code, so
// this is its one adapter, and it fails soft: anything it can't read or doesn't recognise is 'unknown',
// which the callers treat as saying nothing.
//
// - The config is `$CLAUDE_CONFIG_DIR/.claude.json`, or `~/.claude.json`, whose `projects` map has an
//   entry per folder with `hasTrustDialogAccepted`.
// - Trust in a folder covers the plain folders below it (spike 020, finding 4), so `true` on the folder
//   or any folder above it reads as 'trusted', up to the nearest git repository's root: a repository
//   inside a trusted folder doesn't inherit its trust, and trust given in a repository's subfolder is
//   the repository root's (the security review's L1, 2026-12-12). So the walk stops at the first folder
//   with a `.git`, file or folder, and repoRootOf() says which repository a trust prompt would cover. A `false` isn't evidence either way: Claude Code writes
//   one for a folder that inherited trust. So 'untrusted' means no `true` on the folder or above it.
// - Advisory only. pitwall never writes trust, and never decides from this whether to start a session:
//   Claude Code's own answer to the start is the check (spike 020). It's for a notice before that.

import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type FolderTrust = 'trusted' | 'untrusted' | 'unknown';

/** The most of the config it reads: a larger file is 'unknown'. */
export const CLAUDE_CONFIG_MAX_BYTES = 32 * 1024 * 1024;

/**
 * Claude Code's config file: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. Undefined for a
 * relative `CLAUDE_CONFIG_DIR`, which Claude Code reads from its own working directory, not pitwall's,
 * so pitwall can't tell which file it is (the review's L5): the trust is then 'unknown'.
 */
export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string | undefined {
  const dir = env.CLAUDE_CONFIG_DIR;
  if (dir === undefined || dir === '') return path.join(home, '.claude.json');
  return path.isAbsolute(dir) ? path.join(dir, '.claude.json') : undefined;
}

/**
 * The folder's realpath, as Claude Code sees it through `--add-dir` (the review's L2): a symlink in a
 * parent, such as a symlinked home, would otherwise make the config's entry for the real path miss. For
 * a folder that doesn't exist yet, its parent's realpath and its own name; failing that, as given.
 */
export async function realFolder(folder: string): Promise<string> {
  const resolved = path.resolve(folder);
  try {
    return await realpath(resolved);
  } catch {
    try {
      return path.join(await realpath(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  }
}

/** The root of the git repository `folder` is in: the nearest folder, itself included, with a `.git`. Undefined when none. */
export async function repoRootOf(folder: string): Promise<string | undefined> {
  for (const dir of selfAndParents(folder)) {
    try {
      await lstat(path.join(dir, '.git'));
      return dir;
    } catch {
      // No .git here, or it can't be read: carry on up.
    }
  }
  return undefined;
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

/**
 * From the config's text: whether `folder`, or a folder above it up to `boundary`, the repository root
 * repoRootOf() found, is trusted. With no boundary, every folder above it counts.
 */
export function trustFromConfig(text: string, folder: string, boundary?: string): FolderTrust {
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return 'unknown';
  }
  if (typeof config !== 'object' || config === null) return 'unknown';
  const projects = (config as Record<string, unknown>).projects;
  if (typeof projects !== 'object' || projects === null || Array.isArray(projects)) return 'unknown';
  const last = boundary === undefined ? undefined : path.resolve(boundary);
  for (const dir of selfAndParents(folder)) {
    const entry = Object.hasOwn(projects, dir) ? (projects as Record<string, unknown>)[dir] : undefined;
    if (typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>).hasTrustDialogAccepted === true) return 'trusted';
    if (dir === last) break;
  }
  return 'untrusted';
}

/**
 * Whether Claude Code trusts `folder`, read from `file` (default claudeConfigFile()), within its git
 * repository when it's in one. Never rejects. The file opens without blocking, so a FIFO there can't
 * hang the read, and the handle's own stat must show a regular file (the review's L3). It follows a
 * symlink, without O_NOFOLLOW: a dotfiles manager links `~/.claude.json` from a repository, which is
 * legitimate, and the stat on the handle checks what the link leads to.
 */
export async function readFolderTrust(folder: string, file: string | undefined = claudeConfigFile()): Promise<FolderTrust> {
  if (file === undefined) return 'unknown';
  try {
    const repo = await repoRootOf(folder);
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > CLAUDE_CONFIG_MAX_BYTES) return 'unknown';
      return trustFromConfig(await handle.readFile('utf8'), folder, repo);
    } finally {
      await handle.close();
    }
  } catch {
    return 'unknown';
  }
}
