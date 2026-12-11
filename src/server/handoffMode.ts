// The hand-off mode (W217): what pitwall does once a session has handed off. `ask` (option B, the
// default) offers the Terminal tab's Clear context and resume; `auto` (option A) runs Clear and continue
// with no click (src/server/autoContinue.ts), and offers the bar too; `off` leaves the session's hand-off
// card only. Phil, 2026-12-01: set for all of pitwall, and overridden per conversation thread.
//
//   "handoffMode": "ask"
//
// All of pitwall's: pitwall's own default, HANDOFF_MODE_DEFAULT; the config file's `handoffMode` (D24);
// and the app's override from Preferences, which the server keeps for its run, as W246's context limits.
//
// One thread's: a choice kept by the thread's first session id, found by walking the session's lineage
// back (W167) along lines pitwall saw happen only (LineageStore.observedBack()), so a /clear, which gives
// the job a new session id, keeps it. Kept across restarts in
//
//   $PITWALL_HOME/handoff-modes.json, 0600: { "v": 1, "threads": { "<session id>": { "mode", "at" } | { "cleared": true, "at" } } }
//
// Session ids, a mode and a time only. A cleared choice is kept as a marker with its own time, so a
// choice another pitwall on the same home still holds, older, can't bring it back. At most
// HANDOFF_THREADS_MAX entries, the oldest going first; a file over HANDOFF_THREADS_MAX_BYTES, not ours,
// or not 0600-safe is read as empty, and each entry is checked again when it's read. Written by a new
// file and a rename, after reading the file again and merging it per thread, the newer `at` winning, so
// two pitwalls on one home never drop each other's choices (W217 option A's re-review). Fails soft: a
// failed write keeps the choice in memory for this run, and reload() keeps it while it's newer.
//
//   GET  HANDOFF_MODE_PATH     HandoffModeSettings
//   POST HANDOFF_MODE_PATH     a HandoffModeUpdate; answers HandoffModeSettings, or 400 { error }
//   POST HANDOFF_THREAD_PATH   a HandoffThreadUpdate for a listed session; answers HandoffThreadSettings, or 400, 404 or 500 (not saved) { error }
//
// All under /api/*, so the server's checks come first (server.ts): Host, then Origin, then the token or
// the apiKey, and for POST, the apiKey and an Origin.
//
// Lineage lines pitwall inferred (backfill(), from a job's files) never count in the walk (W217 option A,
// the setting's review): a session that can write its job's state.json could otherwise join another
// thread and take its `auto`, or have setThread() delete another thread's choice. The cost: a /clear made
// while pitwall wasn't running, which only backfill() records, starts a thread of its own. What the page
// shows and what the automatic continue acts on are the same walk, so the two can't disagree.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isRecord } from '../index/guards.js';
import { isSessionUuid } from '../index/transcripts.js';
import {
  HANDOFF_MODE_DEFAULT,
  HANDOFF_MODE_PATH,
  HANDOFF_MODES,
  HANDOFF_THREAD_PATH,
  isHandoffMode,
  type HandoffMode,
  type HandoffModeSettings,
  type HandoffThreadSettings,
  type IndexSnapshot,
} from '../shared/protocol.js';
import { ensureLaunchDir } from './launch.js';
import type { LineageStore } from './lineage.js';
import { createDecoratedView } from './snapshotRecaps.js';
import type { SnapshotView } from './snapshotLinks.js';

export const HANDOFF_THREADS_FILE = 'handoff-modes.json';
/** The most threads with a choice of their own; past it the oldest choice goes. */
export const HANDOFF_THREADS_MAX = 500;
/** A file larger than this isn't read: 500 entries take about 50 KiB. */
export const HANDOFF_THREADS_MAX_BYTES = 128 * 1024;

const MODE_PROBLEM = `must be one of ${HANDOFF_MODES.map((mode) => JSON.stringify(mode)).join(', ')}`;

/** Checks `handoffMode` from the config file. `fail` throws, naming the key. Never quotes the value (D24). */
export function parseHandoffMode(value: unknown, key: string, fail: (key: string, message: string) => never): HandoffMode {
  return isHandoffMode(value) ? value : fail(key, MODE_PROBLEM);
}

interface ThreadChoice {
  mode: HandoffMode;
  at: number;
}

/** A thread's entry: its choice, or, with no `mode`, a cleared choice's marker. */
interface ThreadEntry {
  mode?: HandoffMode;
  at: number;
}

/** The choices in `file`, from its newest HANDOFF_THREADS_MAX entries, or none when it's missing, too large, not ours or not valid. */
export function readHandoffThreads(file: string): Map<string, ThreadChoice> {
  const choices = new Map<string, ThreadChoice>();
  for (const [id, entry] of readHandoffThreadsFile(file) ?? []) if (entry.mode !== undefined) choices.set(id, { mode: entry.mode, at: entry.at });
  return choices;
}

/**
 * The newest HANDOFF_THREADS_MAX of `entries`, oldest first. Over the bound, cleared-choice markers go before
 * any real choice, oldest first, so set-then-clear on other threads never pushes out a thread's Ask (W217's
 * last check).
 */
function newest(entries: Iterable<[string, ThreadEntry]>): Map<string, ThreadEntry> {
  const sorted = [...entries].sort((a, b) => a[1].at - b[1].at);
  let over = sorted.length - HANDOFF_THREADS_MAX;
  if (over <= 0) return new Map(sorted);
  const kept = sorted.filter(([, entry]) => entry.mode !== undefined || over-- <= 0);
  return new Map(kept.slice(-HANDOFF_THREADS_MAX));
}

/** `mine` and `theirs` merged per thread, the newer `at` winning, `theirs` on a tie; the newest HANDOFF_THREADS_MAX. */
function mergeThreads(mine: Map<string, ThreadEntry>, theirs: Map<string, ThreadEntry>): Map<string, ThreadEntry> {
  const merged = new Map(theirs);
  for (const [id, entry] of mine) {
    const other = merged.get(id);
    if (other === undefined || entry.at > other.at) merged.set(id, entry);
  }
  return newest(merged);
}

const sameThreads = (a: Map<string, ThreadEntry>, b: Map<string, ThreadEntry>): boolean =>
  a.size === b.size &&
  [...a].every(([id, entry]) => {
    const other = b.get(id);
    return other !== undefined && other.mode === entry.mode && other.at === entry.at;
  });

/** The entries in `file`, markers included, or undefined when it's missing, too large, not ours or not valid. */
function readHandoffThreadsFile(file: string): Map<string, ThreadEntry> | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0 || stat.size > HANDOFF_THREADS_MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    const body: unknown = JSON.parse(buffer.subarray(0, read).toString('utf8'));
    if (!isRecord(body) || body.v !== 1 || !isRecord(body.threads)) return undefined;
    const entries: [string, ThreadEntry][] = [];
    for (const [id, entry] of Object.entries(body.threads)) {
      if (!isSessionUuid(id) || !isRecord(entry) || typeof entry.at !== 'number' || !Number.isFinite(entry.at)) continue;
      if (isHandoffMode(entry.mode)) entries.push([id, { mode: entry.mode, at: entry.at }]);
      else if (entry.cleared === true) entries.push([id, { at: entry.at }]);
    }
    return newest(entries);
  } catch {
    // Missing, unreadable or not JSON: no choices.
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export interface HandoffModeStoreOptions {
  /** The config file's `handoffMode`, checked (LoadedConfig.handoffMode). */
  config?: HandoffMode;
  /** The config file's path, when one was read. */
  configFile?: string;
  /** pitwall's home. Without one, thread choices are held in memory only. */
  home?: string;
  now?: () => number;
  /** When this run started, from which the config file's `auto` applies (W217 option A's review, M1). Default: now. */
  startedAt?: number;
}

export type HandoffUpdateResult<T> = { ok: true; settings: T } | { ok: false; error: string };

export class HandoffModeStore {
  readonly #config: HandoffMode | undefined;
  readonly #configFile: string | undefined;
  readonly #home: string | undefined;
  readonly #file: string | undefined;
  readonly #now: () => number;
  #override: HandoffMode | undefined;
  #threads: Map<string, ThreadEntry>;
  /** Since when all of pitwall's `auto` applies: this run's start, or when the override last made it `auto` (W217 option A's review, M1). */
  #globalAutoAt: number;
  /** The pid AutoContinue reports holds its lock and may not be a pitwall (the re-review). */
  #autoLockHeldBy: number | undefined;
  readonly #listeners = new Set<() => void>();
  #version = 0;

  constructor(options: HandoffModeStoreOptions = {}) {
    this.#config = options.config;
    this.#configFile = options.configFile;
    this.#home = options.home === undefined ? undefined : path.resolve(options.home);
    this.#file = this.#home === undefined ? undefined : path.join(this.#home, HANDOFF_THREADS_FILE);
    this.#now = options.now ?? Date.now;
    this.#threads = this.#file === undefined ? new Map() : (readHandoffThreadsFile(this.#file) ?? new Map());
    this.#globalAutoAt = options.startedAt ?? Date.now();
  }

  /**
   * Reads the threads' choices again from the file, so a choice another pitwall on the same home made
   * counts (W217 option A's review, M3), merged per thread: one of this pitwall's newer than the file's,
   * such as one whose write failed, stays (the re-review). Kept as they are when the file is missing or not valid.
   */
  reload(): void {
    if (this.#file === undefined) return;
    const read = readHandoffThreadsFile(this.#file);
    if (read === undefined) return;
    const merged = mergeThreads(this.#threads, read);
    if (sameThreads(merged, this.#threads)) return;
    this.#threads = merged;
    this.#changed();
  }

  /**
   * For an automatic continue (W217 option A's review, M1): undefined unless `auto` applies to
   * `sessionId`; -Infinity when it's the thread's own choice, so any hand-off pending in it counts,
   * since choosing `auto` for one thread while its hand-off waits is a deliberate choice for it; else
   * the time all of pitwall's `auto` began to apply, so only a hand-off newer than that is acted on.
   */
  autoSince(sessionId: string, lineage: Pick<LineageStore, 'observedBack'> | undefined): number | undefined {
    const thread = this.threadMode(sessionId, lineage);
    if (thread !== undefined) return thread === 'auto' ? -Infinity : undefined;
    return this.mode() === 'auto' ? this.#globalAutoAt : undefined;
  }

  /** All of pitwall's: the override, else the config file's, else `ask`. */
  mode(): HandoffMode {
    return this.#override ?? this.#config ?? HANDOFF_MODE_DEFAULT;
  }

  settings(): HandoffModeSettings {
    return {
      builtIn: HANDOFF_MODE_DEFAULT,
      ...(this.#config === undefined ? {} : { config: this.#config }),
      ...(this.#override === undefined ? {} : { override: this.#override }),
      effective: this.mode(),
      ...(this.#configFile === undefined ? {} : { configFile: this.#configFile }),
      ...(this.#autoLockHeldBy === undefined ? {} : { autoLockHeldBy: this.#autoLockHeldBy }),
    };
  }

  /** AutoContinue's onLockStuck: the pid holding its lock that may not be a pitwall, or undefined. */
  setAutoLockHeldBy(pid: number | undefined): void {
    this.#autoLockHeldBy = pid;
  }

  /** Replaces the override with `body`'s, a HandoffModeUpdate, once it passes the check. */
  update(body: unknown): HandoffUpdateResult<HandoffModeSettings> {
    if (!isRecord(body) || !Object.hasOwn(body, 'override') || Object.keys(body).length !== 1) return { ok: false, error: 'The body must be { "override": "ask" | "auto" | "off" | null }.' };
    const next = body.override;
    if (next !== null && !isHandoffMode(next)) return { ok: false, error: `"override" ${MODE_PROBLEM}, or null.` };
    const before = this.mode();
    this.#override = next ?? undefined;
    if (this.mode() !== before) {
      if (this.mode() === 'auto') this.#globalAutoAt = this.#now();
      this.#changed();
    }
    return { ok: true, settings: this.settings() };
  }

  /** The thread `sessionId` belongs to: its first session id, by `lineage`'s chain back. */
  threadOf(sessionId: string, lineage: Pick<LineageStore, 'observedBack'> | undefined): string {
    return this.#chainBack(sessionId, lineage).at(-1) ?? sessionId;
  }

  /** The choice of `sessionId`'s thread: the nearest one walking back, the session itself first. */
  threadMode(sessionId: string, lineage: Pick<LineageStore, 'observedBack'> | undefined): HandoffMode | undefined {
    if (this.#threads.size === 0) return undefined;
    for (const id of this.#chainBack(sessionId, lineage)) {
      const mode = this.#threads.get(id)?.mode;
      if (mode !== undefined) return mode;
    }
    return undefined;
  }

  /** What applies to `sessionId`: its thread's choice, else all of pitwall's. */
  effective(sessionId: string, lineage: Pick<LineageStore, 'observedBack'> | undefined): HandoffMode {
    return this.threadMode(sessionId, lineage) ?? this.mode();
  }

  /**
   * Sets `sessionId`'s thread's choice, kept by the thread's first session id, or clears it with `null`.
   * Any choice kept by another session of the same chain goes, so a thread has one. The chain is the
   * observed one only, so a choice across an inferred link is never deleted (the review's must-do 3).
   * The file is read and merged first, so another pitwall's newer choices stay (the re-review); a cleared
   * choice leaves a marker. Each new entry is later than the one it replaces, so it wins the next merge.
   */
  setThread(
    sessionId: string,
    mode: HandoffMode | null,
    lineage: Pick<LineageStore, 'observedBack'> | undefined,
  ): HandoffThreadSettings & { saveFailed?: true } {
    const chain = this.#chainBack(sessionId, lineage);
    const thread = chain.at(-1) ?? sessionId;
    const read = this.#file === undefined ? undefined : readHandoffThreadsFile(this.#file);
    const before = this.#threads;
    const next = read === undefined ? new Map(before) : mergeThreads(before, read);
    const now = this.#now();
    const after = (id: string) => Math.max(now, (next.get(id)?.at ?? -Infinity) + 1);
    let changed = false;
    for (const id of chain) {
      if (next.get(id)?.mode === undefined || (id === thread && mode !== null)) continue;
      next.set(id, { at: after(id) });
      changed = true;
    }
    if (mode !== null) {
      next.set(thread, { mode, at: after(thread) });
      changed = true;
    }
    this.#threads = changed ? newest(next) : next;
    const saved = changed ? this.#write() : true;
    if (changed || !sameThreads(before, this.#threads)) this.#changed();
    return { thread, ...(mode === null ? {} : { mode }), effective: this.effective(sessionId, lineage), ...(saved ? {} : { saveFailed: true as const }) };
  }

  /** `snapshot` with `handoffMode`, all of pitwall's, and each session's that isn't `ask` with no choice of its own; itself when all is `ask`. */
  decorate(snapshot: IndexSnapshot, lineage: Pick<LineageStore, 'observedBack'> | undefined): IndexSnapshot {
    const global = this.mode();
    let any = false;
    const groups = snapshot.groups.map((group) => {
      let changed = false;
      const sessions = group.sessions.map((session) => {
        const thread = this.threadMode(session.sessionId, lineage);
        const effective = thread ?? global;
        if (thread === undefined && effective === HANDOFF_MODE_DEFAULT) return session;
        changed = true;
        return { ...session, handoffMode: { effective, ...(thread === undefined ? {} : { thread }) } };
      });
      if (!changed) return group;
      any = true;
      return { ...group, sessions };
    });
    // Left as it is when nothing applies but pitwall's own `ask`, as before W217.
    if (!any && global === HANDOFF_MODE_DEFAULT) return snapshot;
    return { ...snapshot, groups: any ? groups : snapshot.groups, handoffMode: global };
  }

  version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The session itself, then each it continues along observed lines, nearest first. */
  #chainBack(sessionId: string, lineage: Pick<LineageStore, 'observedBack'> | undefined): string[] {
    return lineage === undefined ? [sessionId] : [sessionId, ...lineage.observedBack(sessionId)];
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch {
        // One listener's failure never stops another.
      }
    }
  }

  /** Saves the threads; false when the file couldn't be written, so the route can say so (W217's last check). */
  #write(): boolean {
    if (this.#file === undefined || this.#home === undefined) return true;
    const threads: Record<string, { mode: HandoffMode; at: number } | { cleared: true; at: number }> = {};
    for (const [id, entry] of this.#threads) threads[id] = entry.mode === undefined ? { cleared: true, at: entry.at } : { mode: entry.mode, at: entry.at };
    const temporary = `${this.#file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      ensureLaunchDir(this.#home);
      writeFileSync(temporary, `${JSON.stringify({ v: 1, threads })}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.#file);
      return true;
    } catch {
      try {
        unlinkSync(temporary);
      } catch {
        // Never written.
      }
      return false;
    }
  }
}

/** `source`'s snapshots with the hand-off mode, all of pitwall's and each session's. Over lineage, so a /clear finds its thread's choice. */
export function createHandoffModeView(source: Pick<SnapshotView, 'latest' | 'subscribe'>, store: HandoffModeStore, lineage: LineageStore): SnapshotView {
  return createDecoratedView(source, {
    decorate: (snapshot) => store.decorate(snapshot, lineage),
    // Both only go up, so their sum changes whenever either does.
    version: () => store.version() + lineage.version(),
    subscribe: (listener) => {
      const offStore = store.subscribe(listener);
      const offLineage = lineage.subscribe(listener);
      return () => {
        offStore();
        offLineage();
      };
    },
  });
}

/** The longest POST body: a mode and a session id fit well under 1 KiB. */
const MAX_BODY_BYTES = 1024;

export interface HandoffModeRouteOptions {
  store: HandoffModeStore;
  lineage: LineageStore | undefined;
  /** True for a session pitwall lists now. */
  isListed: (sessionId: string) => boolean;
}

/** GET and POST HANDOFF_MODE_PATH, and POST HANDOFF_THREAD_PATH. Call it after the /api/* checks. */
export function registerHandoffMode(app: Hono, { store, lineage, isListed }: HandoffModeRouteOptions): void {
  const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'The request is too large.' }, 413) });
  const readBody = async (c: Context): Promise<{ ok: true; body: unknown } | { ok: false; status: 400 | 415; error: string }> => {
    if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return { ok: false, status: 415, error: 'Send the request as application/json.' };
    try {
      return { ok: true, body: await c.req.json() };
    } catch {
      return { ok: false, status: 400, error: "The body isn't valid JSON." };
    }
  };
  app.get(HANDOFF_MODE_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(store.settings());
  });
  app.post(HANDOFF_MODE_PATH, limit, async (c) => {
    c.header('Cache-Control', 'no-store');
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const result = store.update(read.body);
    return result.ok ? c.json(result.settings) : c.json({ error: result.error }, 400);
  });
  app.post(HANDOFF_THREAD_PATH, limit, async (c) => {
    c.header('Cache-Control', 'no-store');
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = read.body;
    if (!isRecord(body) || typeof body.sessionId !== 'string' || !Object.hasOwn(body, 'mode') || Object.keys(body).length !== 2) {
      return c.json({ error: 'The body must be { "sessionId": "<id>", "mode": "ask" | "auto" | "off" | null }.' }, 400);
    }
    if (body.mode !== null && !isHandoffMode(body.mode)) return c.json({ error: `"mode" ${MODE_PROBLEM}, or null.` }, 400);
    if (!isSessionUuid(body.sessionId)) return c.json({ error: "That isn't a session id." }, 400);
    if (!isListed(body.sessionId)) return c.json({ error: "That session isn't in pitwall's list." }, 404);
    // An unsaved choice is an error: another pitwall on this home reads the file, not this one's memory, and
    // could type into a thread the page shows as Ask (W217's last check).
    const { saveFailed, ...settings } = store.setThread(body.sessionId, body.mode, lineage);
    return saveFailed ? c.json({ error: "pitwall couldn't save this thread's hand-off mode. Try again." }, 500) : c.json(settings);
  });
}
