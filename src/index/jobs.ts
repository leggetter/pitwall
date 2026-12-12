// The job-file adapter (W69, spike 007). A background job's
// `<configDir>/jobs/<shortId>/state.json` holds Claude Code's own one-line `needs`: what the job is
// waiting on you for. It's internal, and documented as not stable, so everything that reads it
// lives here and fails soft: a file that's missing, unreadable, malformed, too big, or written for
// another session is 'unknown', never an exception. `claude agents --json` doesn't carry the line
// (spike 007, finding 2).
//
// Only a regular file in a real folder directly under the jobs folder is read: the job's folder may
// not be a symlink, and the file is opened with O_NOFOLLOW and O_NONBLOCK, so a symlink, a FIFO or a
// device there is 'unknown' at once and can't hold up a poll.
//
// What's taken, and nothing else:
//   sessionId  must equal the row's, or the file is 'unknown'
//   needs      a string, trimmed, its control characters, bidi marks and terminal escapes removed,
//              cut to 200;
//              absent, null or empty is 'none', and so is the start placeholder, "send a prompt to
//              start", which a resumed session shows though it asked nothing (spike 006, finding 2)
//   children   W170: the one pull request it links, when its `pr` children name exactly one, each
//              `href` exactly `https://github.com/<owner>/<name>/pull/<n>` (prRefOfUrl()). Claude
//              Code lists the PRs a job made or touched there, `{ kind: "pr", id, href }`, and a
//              long-running one can list dozens, so with more than one none is taken: pitwall can't
//              tell which one it waits on. Anything else there, or a malformed entry, is left out
//              without making the file 'unknown': the line on what it needs still counts.
//              W225: every PR there too (prsOf()), which the index gives the session as strong
//              'linked' links, so a job that carries on after /clear keeps the PRs its earlier
//              session opened: Claude Code's list is the job's, not one session's.
//   intent     W241: the job's first prompt as Claude Code keeps it, the same across /clear, and
//   detail     its one-line status, each a string made plain (plainLine()) and cut to INTENT_MAX and
//              DETAIL_MAX, or left out. Only for the supervisor's search (list_sessions' query), as
//              untrusted text, never shown or sent anywhere else; whatever else is there, or a
//              non-string, leaves them out without making the file 'unknown'.
//
// And, for a resume's card only (W129, the re-review's L1), readSavedPermission(): the permission
// mode in the job's `respawnFlags`, the flags Claude Code saved when the job started and wakes it
// with on `claude --resume` ("woke session <id> with its saved options", spike 011). An array of
// strings, such as `["--name", "n", "--permission-mode", "plan", "--model", "haiku"]` (W129, checked
// live on Claude Code 2.1.316): `--permission-mode <mode>` or `--permission-mode=<mode>` is taken
// when it's one of Claude Code's mode names, `--dangerously-skip-permissions` reads as
// bypassPermissions, and anything else is 'unknown', never shown.
//
// And, for Clear and continue on a blocked job (W254, spike 025), replyWait(): whether the job's turn
// ended asking you something, so its input box is what a keystroke reaches, or it is at a dialog.
// 'reply' only when the file is the session's and says all of: `state` "blocked" (a permission prompt
// or an AskUserQuestion dialog leaves it "working", inside the turn), `tempo` "blocked", a `needsAsk`
// object (Claude Code's record of the question the turn ended with), and no `block` (an
// AskUserQuestion dialog's questions). 'dialog' when `state` is "working" or there is a `block`;
// anything else, or a file that can't be used, is 'unknown'. Only those field names and values are read.
//
// And, for the session row and the Session view (W238), worktree: a job that called `EnterWorktree`
// keeps `worktreePath` beside the `cwd` it started in, and `/clear` keeps both, so every later context
// of the job is pinned to that worktree. Both must be absolute paths with no control characters, at
// most PATH_MAX long, and different once normalized; otherwise nothing is taken. Never checked against
// the row's session id: the pin is the job's, across /clear, as `children` is.

import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import type { InFlight } from '../shared/handoff.js';
import { PERMISSION_MODES, type JobPr, type JobTasks, type PermissionModeName, type SavedPermission } from '../shared/protocol.js';
import { isRecord } from './guards.js';
import { prRefOfUrl } from './prLinks.js';
import { plainLine } from './text.js';
import { defaultConfigDir, isSessionUuid } from './transcripts.js';

/**
 * What a job's file says it needs, the one PR it links, if it links just one (W170), and every PR it
 * links, when it links any (W225).
 */
export type JobNeeds =
  /** Claude Code's line, as plain text, at most NEEDS_MAX characters. */
  | { kind: 'needs'; text: string; pr?: JobPr; prs?: JobPr[] }
  /** The file was read and asks nothing: no line, an empty one, or the start placeholder. */
  | { kind: 'none'; pr?: JobPr; prs?: JobPr[] }
  /** The file couldn't be used: missing, unreadable, malformed, too big, or another session's. */
  | { kind: 'unknown' };

/** The most `children` entries looked at: Claude Code's are a few, and dozens for a long-running job. */
export const CHILDREN_MAX = 500;

export interface JobReaderOptions {
  /** The directory holding one folder per job. Default `<configDir>/jobs`, `~/.claude/jobs` unless `$CLAUDE_CONFIG_DIR` is set. */
  jobsDir?: string;
  /** Milliseconds since the epoch, to tell how recently a file changed. Default `Date.now`. */
  now?: () => number;
}

export interface JobReader {
  /**
   * What the job `shortId` needs, from its `state.json`, checked against the row's `sessionId`. A
   * file whose size and mtime haven't changed since the last read isn't parsed again, unless it
   * changed in the last CACHE_SETTLE_MS, when a same-size rewrite could share its mtime. Never rejects.
   */
  read(shortId: string, sessionId: string): Promise<JobNeeds>;
  /**
   * The job's file, read and cached as read() reads it (W245): the session ids it names, and what it
   * needs for any one of them, so the index opens each job's file once a poll whichever session it
   * shows the row under. Undefined when the file can't be used. Never rejects. Optional, so a
   * stand-in can leave it out: the index then lists every job under the id `claude agents` gives.
   */
  state?(shortId: string): Promise<JobState | undefined>;
  /** Forgets every job not in `shortIds`. */
  retain(shortIds: ReadonlySet<string>): void;
}

/** A job's own words in its `state.json` (W241), for the supervisor's search only: untrusted text. */
export interface JobText {
  /** `intent`: the job's first prompt, as Claude Code keeps it across /clear. */
  intent?: string;
  /** `detail`: the job's one-line status. */
  detail?: string;
}

/** Where a job that entered a worktree works now and where it started (W238): both absolute, never equal. */
export interface JobWorktree {
  /** `worktreePath`: the worktree `EnterWorktree` moved the job into, kept across /clear. */
  path: string;
  /** `cwd`: the folder the job started in. */
  startedIn: string;
}

/** The longest path taken from a `state.json` (W238): macOS's PATH_MAX. */
export const PATH_MAX = 1024;

/** A job's `state.json`, parsed once (W245). */
export interface JobState {
  /** `sessionId` and `resumeSessionId`, as parseJobSessionIds() takes them; undefined when `sessionId` isn't a UUID. */
  ids?: JobSessionIds;
  /** `intent` and `detail` (W241), when either is a non-empty string. */
  text?: JobText;
  /** `worktreePath` and the `cwd` it started in (W238), when the job is in a worktree that isn't where it started. */
  worktree?: JobWorktree;
  /** What the file says the job needs, for the session `sessionId`, as parseJobState() reads it. */
  needs(sessionId: string): JobNeeds;
  /** Whether the job waits on your reply or at a dialog, for the session `sessionId` (W254), as replyWaitOf() reads it. */
  replyWait?(sessionId: string): ReplyWait;
  /** The tasks the job still runs, for the session `sessionId` (W232), as jobTasksOf() reads them. */
  tasks?(sessionId: string): JobTasks | undefined;
  /** Whether a task runs or is queued, for the session `sessionId` (W232), as inFlightOf() reads it. */
  inFlight?(sessionId: string): InFlight;
}

/** The most task kinds kept, and a kind's shape: Claude Code's are short snake_case names. */
export const JOB_KINDS_MAX = 8;
const KIND = /^[a-z][a-z0-9_]{0,31}$/;
/** A count above this isn't a count Claude Code would write. */
const TASKS_MAX = 999;

/**
 * What a blocked job waits on (W254, spike 025): 'reply' when its turn ended asking you something, so a
 * keystroke reaches its input box; 'dialog' when it's at a permission prompt or another dialog, where a
 * keystroke could answer it; 'unknown' when the file can't say. Only 'reply' lets pitwall type.
 */
export type ReplyWait = 'reply' | 'dialog' | 'unknown';

/** The longest `needs` line kept, as NeedsYou.text says. */
export const NEEDS_MAX = 200;
/** The most of a job's `intent` and `detail` kept for the supervisor's search (W241). */
export const INTENT_MAX = 2_000;
export const DETAIL_MAX = 300;
/** A bigger `state.json` is 'unknown': Claude Code's are a few hundred bytes. */
export const JOB_FILE_MAX_BYTES = 256 * 1024;
/** Claude Code's line for a job that was started with no prompt, as a resumed session is. Not an ask. */
export const START_PLACEHOLDER = 'send a prompt to start';

/**
 * A file changed this recently is parsed again whatever the cache says: a rewrite of the same size
 * within one mtime tick would otherwise look unchanged.
 */
export const CACHE_SETTLE_MS = 2000;

/** Read-only, without following a symlink at the file, and without waiting on a FIFO's writer. 0 where a flag doesn't exist. */
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** A short id that's safe as one folder name: never empty, `.` or `..`, and no separator. */
const SAFE_SHORT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UNKNOWN: JobNeeds = { kind: 'unknown' };
const NONE: JobNeeds = { kind: 'none' };

interface Cached {
  file: string;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  state: JobState;
}

/**
 * The job's latest session (W228). After `/clear` Claude Code keeps the job's first session id in
 * `sessionId` and writes the current one to `resumeSessionId`, so the latest is `resumeSessionId` when
 * it is a canonical session UUID (isSessionUuid(), the rule parseJobSessionIds() uses too), otherwise `sessionId`. The job's first session, once resumed, matches nothing.
 */
export function latestSessionIdOf(state: Record<string, unknown>): unknown {
  const resumed = state.resumeSessionId;
  if (typeof resumed === 'string' && isSessionUuid(resumed)) return resumed;
  return state.sessionId;
}

/** What a `state.json`'s text says the job's saved permission mode is, for the session `sessionId`. Pure; never throws. */
export function parseSavedPermission(text: string, sessionId: string): SavedPermission {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'unknown' };
  }
  if (!isRecord(parsed) || latestSessionIdOf(parsed) !== sessionId) return { kind: 'unknown' };
  const flags = parsed.respawnFlags;
  if (!Array.isArray(flags) || flags.length > 200 || !flags.every((flag) => typeof flag === 'string')) return { kind: 'unknown' };
  let found: PermissionModeName | undefined;
  let unknown = false;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i] as string;
    let value: string | undefined;
    if (flag === '--dangerously-skip-permissions') value = 'bypassPermissions';
    else if (flag === '--permission-mode') value = flags[++i] ?? '';
    else if (flag.startsWith('--permission-mode=')) value = flag.slice('--permission-mode='.length);
    else continue;
    if (!(PERMISSION_MODES as readonly string[]).includes(value)) {
      unknown = true;
      continue;
    }
    // Skipping permissions wins over any mode beside it.
    if (found !== 'bypassPermissions') found = value as PermissionModeName;
  }
  // Bypassed wins whatever else is there, an unknown mode included, so its warning never drops (#133's re-check).
  if (found === 'bypassPermissions') return { kind: 'mode', mode: found };
  if (unknown) return { kind: 'unknown' };
  return found === undefined ? { kind: 'unset' } : { kind: 'mode', mode: found };
}

/**
 * The saved permission mode of the background job `shortId`, from its `state.json`, checked against
 * `sessionId`, read as read() reads, without a cache: only for a resume's card. Never rejects.
 */
export async function readSavedPermission(shortId: string, sessionId: string, options: Pick<JobReaderOptions, 'jobsDir'> = {}): Promise<SavedPermission> {
  const text = await readJobFile(options.jobsDir ?? path.join(defaultConfigDir(), 'jobs'), shortId);
  return text === undefined ? { kind: 'unknown' } : parseSavedPermission(text, sessionId);
}

/** The first and the latest session id a job's `state.json` names (W167). */
export interface JobSessionIds {
  /** `sessionId`: the first. */
  first: string;
  /** `resumeSessionId`: the latest. Left out when the file has none, or it isn't a UUID. */
  latest?: string;
}

/**
 * The session ids a `state.json`'s text names, for the lineage backfill (W167): `sessionId`, and
 * `resumeSessionId` when it is another UUID. Both must be canonical UUIDs, since they become file
 * names (isSessionUuid()); anything else is undefined. Pure; never throws.
 */
export function parseJobSessionIds(text: string): JobSessionIds | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return jobSessionIdsOf(parsed);
}

/** parseJobSessionIds() on a parsed file. */
function jobSessionIdsOf(parsed: unknown): JobSessionIds | undefined {
  if (!isRecord(parsed) || typeof parsed.sessionId !== 'string' || !isSessionUuid(parsed.sessionId)) return undefined;
  const latest = parsed.resumeSessionId;
  if (typeof latest !== 'string' || !isSessionUuid(latest) || latest === parsed.sessionId) return { first: parsed.sessionId };
  return { first: parsed.sessionId, latest };
}

/** The session ids of the background job `shortId`, from its `state.json`, read as read() reads, without a cache. Never rejects. */
export async function readJobSessionIds(shortId: string, options: Pick<JobReaderOptions, 'jobsDir'> = {}): Promise<JobSessionIds | undefined> {
  const text = await readJobFile(options.jobsDir ?? path.join(defaultConfigDir(), 'jobs'), shortId);
  return text === undefined ? undefined : parseJobSessionIds(text);
}

/** A job's `state.json` as text, by read()'s rules, or undefined when it can't be used. */
async function readJobFile(jobsDir: string, shortId: string): Promise<string | undefined> {
  if (!SAFE_SHORT_ID.test(shortId)) return undefined;
  const folder = path.join(jobsDir, shortId);
  let handle: FileHandle;
  try {
    if (!(await lstat(folder)).isDirectory()) return undefined;
    handle = await open(path.join(folder, 'state.json'), OPEN_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > JOB_FILE_MAX_BYTES) return undefined;
    return await handle.readFile('utf8');
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function createJobReader(options: JobReaderOptions = {}): JobReader {
  const jobsDir = options.jobsDir ?? path.join(defaultConfigDir(), 'jobs');
  const now = options.now ?? Date.now;
  const cache = new Map<string, Cached>();

  async function load(shortId: string): Promise<JobState | undefined> {
    if (!SAFE_SHORT_ID.test(shortId)) return undefined;
    const folder = path.join(jobsDir, shortId);
    const file = path.join(folder, 'state.json');
    let handle: FileHandle;
    try {
      // The job's folder itself, not where a symlink there points; the jobs folder may be a symlink.
      if (!(await lstat(folder)).isDirectory()) throw new Error('not a folder');
      handle = await open(file, OPEN_FLAGS);
    } catch {
      cache.delete(shortId);
      return undefined;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > JOB_FILE_MAX_BYTES) {
        cache.delete(shortId);
        return undefined;
      }
      const cached = cache.get(shortId);
      if (
        cached !== undefined &&
        cached.file === file &&
        cached.dev === info.dev &&
        cached.ino === info.ino &&
        cached.size === info.size &&
        cached.mtimeMs === info.mtimeMs &&
        now() - info.mtimeMs >= CACHE_SETTLE_MS
      ) {
        return cached.state;
      }
      const state = jobStateOf(await handle.readFile('utf8'));
      cache.set(shortId, { file, dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, state });
      return state;
    } catch {
      cache.delete(shortId);
      return undefined;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  return {
    async read(shortId, sessionId) {
      return (await load(shortId))?.needs(sessionId) ?? UNKNOWN;
    },
    state: load,
    retain(shortIds) {
      for (const id of cache.keys()) if (!shortIds.has(id)) cache.delete(id);
    },
  };
}

/** What a `state.json`'s text says a blocked job waits on, for the session `sessionId` (W254). Pure; never throws. */
export function parseReplyWait(text: string, sessionId: string): ReplyWait {
  try {
    return replyWaitOf(JSON.parse(text), sessionId);
  } catch {
    return 'unknown';
  }
}

/**
 * What the background job `shortId` waits on, from its `state.json`, read as read() reads, without a
 * cache, so each keystroke's check sees the file as it is then. Never rejects: unusable is 'unknown'.
 */
export async function readReplyWait(shortId: string, sessionId: string, options: Pick<JobReaderOptions, 'jobsDir'> = {}): Promise<ReplyWait> {
  const text = await readJobFile(options.jobsDir ?? path.join(defaultConfigDir(), 'jobs'), shortId);
  return text === undefined ? 'unknown' : parseReplyWait(text, sessionId);
}

/** What Clear and continue reads from a job's `state.json` (W232): what a blocked job waits on, and its tasks. */
export interface JobClearState {
  replyWait: ReplyWait;
  inFlight: InFlight;
  /**
   * The job's pin to a worktree (W238), from the same read: Clear and continue on a pinned job starts a new
   * session in the folder it started in instead of typing /clear, since the cleared job would stay in the worktree.
   */
  worktree?: JobWorktree;
}

/** parseReplyWait(), inFlightOf() and jobWorktreeOf() on one read of a `state.json`'s text. Pure; never throws. */
export function parseJobClearState(text: string, sessionId: string): JobClearState {
  try {
    const parsed: unknown = JSON.parse(text);
    const worktree = jobWorktreeOf(parsed);
    return { replyWait: replyWaitOf(parsed, sessionId), inFlight: inFlightOf(parsed, sessionId), ...(worktree === undefined ? {} : { worktree }) };
  } catch {
    return { replyWait: 'unknown', inFlight: 'unknown' };
  }
}

/**
 * What the background job `shortId` waits on and whether a task runs, from one read of its `state.json`
 * without a cache, as readReplyWait() reads, so each keystroke group's check sees the file as it is then
 * (W232). Never rejects: unusable is 'unknown' for both.
 */
export async function readJobClearState(shortId: string, sessionId: string, options: Pick<JobReaderOptions, 'jobsDir'> = {}): Promise<JobClearState> {
  const text = await readJobFile(options.jobsDir ?? path.join(defaultConfigDir(), 'jobs'), shortId);
  return text === undefined ? { replyWait: 'unknown', inFlight: 'unknown' } : parseJobClearState(text, sessionId);
}

/** parseReplyWait() on a parsed file. */
function replyWaitOf(parsed: unknown, sessionId: string): ReplyWait {
  if (!isRecord(parsed) || latestSessionIdOf(parsed) !== sessionId) return 'unknown';
  const hasBlock = parsed.block !== undefined && parsed.block !== null;
  if (parsed.state === 'working' || hasBlock || isDialogNeeds(parsed.needs)) return 'dialog';
  // W262: a Monitor alone, nothing queued, doesn't stop a reply wait; clearVerdict() still reads inFlightOf().
  if (parsed.state === 'blocked' && parsed.tempo === 'blocked' && isRecord(parsed.needsAsk) && (nothingInFlight(parsed.inFlight) || onlyMonitors(parsed.inFlight))) return 'reply';
  return 'unknown';
}

/** Spike 025: a permission prompt's `needs` starts `approve `, an AskUserQuestion dialog's `answer`. Defence in depth beside `state` and `block`. */
function isDialogNeeds(needs: unknown): boolean {
  return typeof needs === 'string' && (needs.startsWith('approve ') || needs.startsWith('answer'));
}

/**
 * True when `inFlight` is absent, or says no task is running and none is queued: a task in flight (a Monitor,
 * a background shell) can start a turn while pitwall types. Any other shape is not nothing.
 */
function nothingInFlight(inFlight: unknown): boolean {
  if (inFlight === undefined || inFlight === null) return true;
  if (!isRecord(inFlight) || inFlight.tasks !== 0) return false;
  return inFlight.queued === undefined || inFlight.queued === 0;
}

/**
 * True when `inFlight` says only Monitors run and nothing is queued (W262): `tasks` a whole number from 1 to
 * TASKS_MAX, `queued` absent or 0, `kinds` a non-empty list of `monitor` and nothing else (Claude Code lists
 * each kind once: 3 local agents are `kinds: ["local_agent"]`), and `drainableMonitors` 0, no other key, and no more kinds than tasks. In
 * Claude Code 2.1.345 and 2.1.346, `drainableMonitors` was above 0 only beside an `artifact_watch` (173 jobs'
 * files, 2026-12-11) and is undocumented, so a job with any is left to refuse. Any other shape is false.
 */
function onlyMonitors(inFlight: unknown): boolean {
  if (!isRecord(inFlight)) return false;
  // Only the four keys Claude Code 2.1.345 and 2.1.346 write: an unknown one may say a turn is coming (W262 review).
  if (Object.keys(inFlight).some((key) => !IN_FLIGHT_KEYS.has(key))) return false;
  const { tasks, queued, kinds, drainableMonitors } = inFlight;
  if (!Number.isInteger(tasks) || (tasks as number) < 1 || (tasks as number) > TASKS_MAX) return false;
  if (queued !== undefined && queued !== 0) return false;
  // Every Monitor-only file seen has it, at 0 (90 of 223 on 2026-12-11); absent is a shape not seen, so it refuses.
  if (drainableMonitors !== 0) return false;
  return Array.isArray(kinds) && kinds.length > 0 && kinds.length <= (tasks as number) && kinds.every((kind) => kind === 'monitor');
}

const IN_FLIGHT_KEYS = new Set(['tasks', 'queued', 'kinds', 'drainableMonitors']);

/**
 * Whether a parsed `state.json` says a task runs or is queued, for the session `sessionId` (W232): 'none'
 * when `inFlight` is absent, or its `tasks` is 0 and `queued` is absent or 0, as nothingInFlight() takes it;
 * 'monitors' when only Monitors run, nothing is queued and `tempo` says the turn ended (`idle` or `blocked`,
 * W262); 'monitor-turn' when only Monitors run and `tempo` is `active`, since then a Monitor's event has
 * started a turn; 'some' when other counts are whole numbers above 0; 'unknown' for another session's file
 * or any other shape.
 */
function inFlightOf(parsed: unknown, sessionId: string): InFlight {
  if (!isRecord(parsed) || latestSessionIdOf(parsed) !== sessionId) return 'unknown';
  if (nothingInFlight(parsed.inFlight)) return 'none';
  if (onlyMonitors(parsed.inFlight)) {
    // A dialog sits inside an open turn as state working, tempo blocked (spike 025), so working is a turn, whatever
    // the tempo (W262 review).
    if (parsed.state === 'working') return 'monitor-turn';
    if (parsed.tempo === 'idle' || parsed.tempo === 'blocked') return 'monitors';
    return parsed.tempo === 'active' ? 'monitor-turn' : 'unknown';
  }
  if (!isRecord(parsed.inFlight)) return 'unknown';
  const { tasks, queued } = parsed.inFlight;
  const positive = (value: unknown): boolean => Number.isInteger(value) && (value as number) > 0;
  const whole = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 0;
  return whole(tasks) && (queued === undefined || whole(queued)) && (positive(tasks) || positive(queued)) ? 'some' : 'unknown';
}

/** What a `state.json`'s text says the job still runs, for the session `sessionId` (W232). Pure; never throws. */
export function parseJobTasks(text: string, sessionId: string): JobTasks | undefined {
  try {
    return jobTasksOf(JSON.parse(text), sessionId);
  } catch {
    return undefined;
  }
}

/**
 * The tasks a parsed `state.json` says run or wait, or undefined when none do or the file can't say:
 * another session's file, no `inFlight`, or counts that aren't whole numbers in range. Kinds that aren't
 * well-formed names are left out, so the count can be more than the kinds.
 */
function jobTasksOf(parsed: unknown, sessionId: string): JobTasks | undefined {
  if (!isRecord(parsed) || latestSessionIdOf(parsed) !== sessionId || !isRecord(parsed.inFlight)) return undefined;
  const { tasks, queued, kinds } = parsed.inFlight;
  const count = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= TASKS_MAX ? (value as number) : undefined);
  const running = count(tasks);
  const waiting = queued === undefined ? 0 : count(queued);
  if (running === undefined || waiting === undefined || running + waiting === 0) return undefined;
  const names = Array.isArray(kinds) ? kinds.filter((kind): kind is string => typeof kind === 'string' && KIND.test(kind)).slice(0, JOB_KINDS_MAX) : [];
  return {
    running,
    ...(waiting > 0 ? { queued: waiting } : {}),
    kinds: names,
    ...(parsed.tempo === 'idle' || parsed.tempo === 'blocked' ? { turnEnded: true as const } : {}),
  };
}

/** A `state.json`'s text, parsed once: its ids, and its needs for one session at a time, kept for the next read. Never throws. */
export function jobStateOf(text: string): JobState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { needs: () => UNKNOWN, replyWait: () => 'unknown', tasks: () => undefined, inFlight: () => 'unknown' };
  }
  const ids = jobSessionIdsOf(parsed);
  const own = jobTextOf(parsed);
  const worktree = jobWorktreeOf(parsed);
  let last: { sessionId: string; needs: JobNeeds } | undefined;
  return {
    ...(ids === undefined ? {} : { ids }),
    ...(own === undefined ? {} : { text: own }),
    ...(worktree === undefined ? {} : { worktree }),
    needs(sessionId) {
      if (last?.sessionId !== sessionId) last = { sessionId, needs: jobNeedsOf(parsed, sessionId) };
      return last.needs;
    },
    replyWait: (sessionId) => replyWaitOf(parsed, sessionId),
    tasks: (sessionId) => jobTasksOf(parsed, sessionId),
    inFlight: (sessionId) => inFlightOf(parsed, sessionId),
  };
}

/** What a `state.json`'s text says the job needs, for the session `sessionId`. Pure; never throws. */
export function parseJobState(text: string, sessionId: string): JobNeeds {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return UNKNOWN;
  }
  return jobNeedsOf(parsed, sessionId);
}

/** A parsed file's `intent` and `detail` (W241), plain and cut; undefined when neither is a non-empty string. */
export function jobTextOf(parsed: unknown): JobText | undefined {
  if (!isRecord(parsed)) return undefined;
  const intent = typeof parsed.intent === 'string' ? plainLine(parsed.intent, INTENT_MAX) : '';
  const detail = typeof parsed.detail === 'string' ? plainLine(parsed.detail, DETAIL_MAX) : '';
  if (intent === '' && detail === '') return undefined;
  return { ...(intent === '' ? {} : { intent }), ...(detail === '' ? {} : { detail }) };
}

/**
 * A parsed file's `worktreePath` and `cwd` (W238), or undefined unless both are absolute paths with no
 * control characters, at most PATH_MAX long, and differ once normalized. Pure; never throws.
 */
export function jobWorktreeOf(parsed: unknown): JobWorktree | undefined {
  if (!isRecord(parsed)) return undefined;
  const worktree = absolutePath(parsed.worktreePath);
  const startedIn = absolutePath(parsed.cwd);
  if (worktree === undefined || startedIn === undefined) return undefined;
  if (path.resolve(worktree) === path.resolve(startedIn)) return undefined;
  // A worktree with no last folder name, such as `/`, has nothing for the page to name, and worktreePinOf()
  // (web/src/worktreePin.ts) drops it by this same rule, so the server and the page agree (security review's L1).
  if ((worktree.replace(/\/+$/, '').split('/').pop() ?? '') === '') return undefined;
  return { path: worktree, startedIn };
}

// Control characters, line and paragraph separators, zero-width and invisible characters, bidi marks and a BOM (W238 review): a path with any of them is left out, not cleaned.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;

function absolutePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > PATH_MAX) return undefined;
  if (!path.isAbsolute(value) || CONTROL.test(value)) return undefined;
  return value;
}

/** parseJobState() on a parsed file. */
function jobNeedsOf(parsed: unknown, sessionId: string): JobNeeds {
  if (!isRecord(parsed) || latestSessionIdOf(parsed) !== sessionId) return UNKNOWN;
  const needs = parsed.needs;
  if (needs !== undefined && needs !== null && typeof needs !== 'string') return UNKNOWN;
  const pr = onlyPrOf(parsed.children);
  const prs = prsOf(parsed.children);
  const withPr = { ...(pr === undefined ? {} : { pr }), ...(prs.length === 0 ? {} : { prs }) };
  const line = typeof needs === 'string' ? needsText(needs) : '';
  if (line === '' || line.toLowerCase() === START_PLACEHOLDER) return pr === undefined && prs.length === 0 ? NONE : { kind: 'none', ...withPr };
  return { kind: 'needs', text: line, ...withPr };
}

/**
 * The one PR a job's `children` link (W170): the `pr` entries' `href`s, when every one that is a PR
 * URL names the same PR. Undefined for none, for more than one, and for anything that isn't an array.
 * An entry of another kind, or a `pr` entry whose `href` isn't a PR URL, is passed over.
 */
export function onlyPrOf(children: unknown): JobPr | undefined {
  if (!Array.isArray(children) || children.length > CHILDREN_MAX) return undefined;
  let found: JobPr | undefined;
  for (const child of children) {
    if (!isRecord(child) || child.kind !== 'pr') continue;
    const ref = prRefOfUrl(child.href);
    if (ref === undefined) continue;
    if (found !== undefined && (found.repo !== ref.repo || found.number !== ref.number)) return undefined;
    found = { repo: ref.repo, number: ref.number };
  }
  return found;
}

/**
 * Every PR a job's `children` link (W225), each once, in the file's order: the `pr` entries whose
 * `href` is a PR URL (prRefOfUrl()). Empty for none and for anything that isn't an array, or one
 * longer than CHILDREN_MAX, as onlyPrOf() reads it. Other entries are passed over.
 */
export function prsOf(children: unknown): JobPr[] {
  if (!Array.isArray(children) || children.length > CHILDREN_MAX) return [];
  const found = new Map<string, JobPr>();
  for (const child of children) {
    if (!isRecord(child) || child.kind !== 'pr') continue;
    const ref = prRefOfUrl(child.href);
    if (ref !== undefined) found.set(`${ref.repo}#${ref.number}`, { repo: ref.repo, number: ref.number });
  }
  return [...found.values()];
}

/** Claude Code's line as plain text: escapes and control characters removed, on one line, trimmed, at most NEEDS_MAX. */
export function needsText(raw: string): string {
  return plainLine(raw, NEEDS_MAX);
}
