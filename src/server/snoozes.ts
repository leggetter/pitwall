// Snooze (W154): Needs you is right about a session, but not now. Phil, 2026-11-06: "'later' means I
// actually don't want to prioritize this now, which is really a snooze." It replaces W88's Not needed
// now, which the browser kept (web/src/notNeeded.ts, gone). A flag (W153, flags.ts) is the other
// action: Needs you is wrong.
//
// A snooze is for a time, 1 hour, 3 hours, tomorrow or next week, which the page works out in your
// time zone and sends as `until`, or Later, with no `until`. While it holds, the snapshot carries
// `snoozed` on the session and the web UI leaves it out of Needs you and every count, as it does a
// flagged one. It ends:
//
//   - when `until` passes ('time'): a timer here tells the views, so it ends at the next decorate(),
//     which comes with the next poll while a page or the supervisor reads the snapshot, and otherwise
//     when one next does;
//   - when the session is woken ('woken'): its `wokenAt`, the newest turn something other than you
//     started (a message from another session, a sub-agent's report, a background task's
//     notification; never one you typed or pitwall's relay sent), is after the snooze. Not W88's rule,
//     where a change in what it needs brought it back, since a recap rewording the same to-do would
//     wake every Later (settled with Phil, 2026-11-06);
//   - when a PR the session owns has something new, or another starts to need you ('pr', W199): at
//     snooze time the store records each owned PR that needs you, with its stateHash and redHash
//     (W188), `heldPrs`; while they're unchanged those PRs don't keep the row in Needs you
//     (needsYou.ts, prHeldBy()), and one that changes, or a PR that wasn't there, ends it (prWakeOf()).
//     Phil, 2026-11-24: "Snoozed items should never be 'needs me' unless something has triggered
//     that after the snooze." Only once the PR list has loaded, or a snooze would end on the list's
//     first fetch;
//   - when you take it off, or start or join a turn in it: its `attendedAt` (a prompt, or a message
//     from pitwall's relay, which you sent or approved) is after the snooze. Then nothing is said:
//     you've been there, so a need it shows after that is a new one, not the one you snoozed.
//
// `at` is when you snoozed it, or the time of the snapshot you snoozed from if that's earlier, so a
// wake that arrived after that snapshot was made, which the page couldn't show yet, still counts.
//
// One that ended by itself leaves `snoozeEnded` on the session for SNOOZE_ENDED_SHOWN_MS, so its row
// can say "Snooze ended" or "Woken: a new turn". A snooze on a session listed as ended or finished is
// dropped: it can't need you again without a resume, which is a turn you start.
//
//   POST snoozePath(id)    body: SnoozeRequest as JSON                answers: SnoozeResult
//     200  { ok: true, snoozed }
//     400, 404, 503  from resolveSession(); 400 also when the body isn't a SnoozeRequest, or `until`
//          isn't in the future or is more than SNOOZE_MAX_MS away
//     409  it doesn't need you now, or has ended or finished
//     413  the body is over SNOOZE_BODY_MAX_BYTES
//     415  the body isn't `Content-Type: application/json`
//
//   POST unsnoozePath(id)  no body                                    answers: SnoozeResult
//     200  { ok: true }: the snooze is gone, if there was one
//     400, 404, 503  from resolveSession()
//
// Both are POSTs, so the /api/* middleware in server.ts has already required the apiKey and this
// server's Origin. Nothing is sent to the session.
//
// Kept in $PITWALL_HOME/snoozes.json, 0600, written whole by rename on each change: each session's id,
// when it was snoozed, until when, and the ends still shown. Never session content. Read back at start
// as untrusted: a regular file of this user's, not a link, not writable by group or others, at most
// SNOOZE_FILE_MAX_BYTES; each entry checked, anything else skipped. Writing fails soft: the snooze
// holds in memory for this run.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isRecord } from '../index/guards.js';
import { isSafeSessionId } from '../index/index.js';
import {
  GITHUB_OWNER_PATTERN,
  GITHUB_REPO_NAME_PATTERN,
  PR_STATE_HASH_PATTERN,
  SNOOZE_ENDED_SHOWN_MS,
  SNOOZE_MAX_MS,
  snoozePath,
  unsnoozePath,
  type IndexSnapshot,
  type PullRequestSummary,
  type SessionSnooze,
  type SessionSummary,
  type SnoozeEnded,
  type SnoozeHeldPr,
  type SnoozeResult,
} from '../shared/protocol.js';
import { ownedPrsBySession, prNeedKind, prWakeOf } from '../shared/needsYou.js';
import type { PrSource } from '../prs/index.js';
import { ensureLaunchDir } from './launch.js';
import type { SnapshotView } from './snapshotLinks.js';
import { createDecoratedView } from './snapshotRecaps.js';
import { resolveSession } from './sessions.js';

/** The file's name in pitwall's home. */
export const SNOOZE_FILE_NAME = 'snoozes.json';
/** The most snoozes held at once, and ends shown; past it the oldest goes, as flags do. */
export const SNOOZES_HELD_MAX = 500;
/** About 120 bytes an entry, so 1,000 entries fit with room. */
export const SNOOZE_FILE_MAX_BYTES = 256 * 1024;
/** A SnoozeRequest is a few dozen bytes. */
export const SNOOZE_BODY_MAX_BYTES = 4 * 1024;
/** setTimeout's longest delay; a longer wait is made in steps. */
const TIMER_MAX_MS = 2 ** 31 - 1;

interface StoredSnooze extends SessionSnooze {
  id: string;
}

interface StoredEnd extends SnoozeEnded {
  id: string;
}

export interface SnoozeStoreOptions {
  /** pitwall's home. Without one, snoozes are held in memory only. */
  home?: string;
  now?: () => Date;
  /** Your open PRs (W199), for the PRs a snooze holds and what ends it. Without it, a snooze holds none. */
  prs?: Pick<PrSource, 'latest' | 'subscribe'>;
  /** For tests: a stand-in for setTimeout and clearTimeout. */
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
  /**
   * Whether the session's newest prompt, at `atMs`, may be the notice pitwall resumed a lead with (W269's
   * review, L1, LeadResumes.inWindow()): then it isn't a turn you started, and doesn't end the snooze.
   */
  pitwallPrompt?: (sessionId: string, atMs: number) => boolean;
}

const DEFAULT_TIMERS = {
  set: (fn: () => void, ms: number): unknown => {
    const handle = setTimeout(fn, ms);
    handle.unref();
    return handle;
  },
  clear: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
};

/** The most PRs one snooze holds. */
const HELD_PRS_MAX = 20;

const ms = (iso: string | undefined): number => (iso === undefined ? NaN : Date.parse(iso));

/** The snoozes held, their file, their timer and the snapshot's decoration. */
export class SnoozeStore {
  readonly #file: string | undefined;
  readonly #home: string | undefined;
  readonly #now: () => Date;
  readonly #timers: NonNullable<SnoozeStoreOptions['timers']>;
  readonly #prs: SnoozeStoreOptions['prs'];
  readonly #snoozes = new Map<string, SessionSnooze>();
  readonly #ended = new Map<string, SnoozeEnded>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #timer: unknown;
  #closed = false;
  #offPrs: (() => void) | undefined;

  readonly #pitwallPrompt: SnoozeStoreOptions['pitwallPrompt'];
  constructor(options: SnoozeStoreOptions = {}) {
    this.#home = options.home === undefined ? undefined : path.resolve(options.home);
    this.#file = this.#home === undefined ? undefined : path.join(this.#home, SNOOZE_FILE_NAME);
    this.#now = options.now ?? (() => new Date());
    this.#pitwallPrompt = options.pitwallPrompt;
    this.#timers = options.timers ?? DEFAULT_TIMERS;
    this.#prs = options.prs;
    const stored = this.#file === undefined ? { snoozes: [], ended: [] } : readSnoozeFile(this.#file, this.#now());
    for (const { id, ...snooze } of stored.snoozes) this.#snoozes.set(id, snooze);
    for (const { id, ...end } of stored.ended) if (!this.#snoozes.has(id)) this.#ended.set(id, end);
    this.#cap();
    this.#schedule();
    // A new PR list can end a snooze that holds PRs, or a PR's end once that PR stops needing you, so the views decorate again on each.
    this.#offPrs = options.prs?.subscribe(() => {
      const holds = [...this.#snoozes.values()].some((snooze) => snooze.heldPrs !== undefined);
      if (holds || [...this.#ended.values()].some((end) => end.why === 'pr')) this.#changed();
    });
  }

  /**
   * Snoozes `sessionId` until `until`, or, without it, until it's woken. Replaces a snooze it had.
   * `seenAt` is the time of the snapshot it was snoozed from; `at` is that, if it's earlier than now.
   */
  snooze(sessionId: string, until?: Date, seenAt?: string, session?: SessionSummary, everyone: readonly SessionSummary[] = []): SessionSnooze {
    const now = this.#now().getTime();
    const seen = ms(seenAt);
    const at = new Date(seen < now ? seen : now).toISOString();
    const heldPrs = session === undefined ? undefined : this.#heldNow(session, everyone);
    const snooze: SessionSnooze = { at, ...(until === undefined ? {} : { until: until.toISOString() }), ...(heldPrs === undefined ? {} : { heldPrs }) };
    this.#snoozes.delete(sessionId);
    this.#snoozes.set(sessionId, snooze);
    this.#ended.delete(sessionId);
    this.#cap();
    this.#saved();
    return snooze;
  }

  /**
   * The PRs `session` owns that need you now and have a stateHash (W199), or undefined while the PR
   * list hasn't loaded, so the snooze holds none and ends on none. A PR with no hash isn't held.
   */
  #heldNow(session: SessionSummary, everyone: readonly SessionSummary[]): SnoozeHeldPr[] | undefined {
    const list = this.#prs?.latest();
    if (list === undefined || list.fetchedAt === undefined) return undefined;
    const owned = ownedPrsBySession(everyone.some((each) => each.sessionId === session.sessionId) ? everyone : [...everyone, session], list.prs).get(session.sessionId) ?? [];
    return owned
      .filter((pr) => prNeedKind(pr) !== undefined && pr.stateHash !== undefined)
      .slice(0, HELD_PRS_MAX)
      .map((pr) => ({ key: `${pr.repo}#${pr.number}`, stateHash: pr.stateHash!, ...(pr.redHash === undefined ? {} : { redHash: pr.redHash }) }));
  }

  /** Takes `sessionId`'s snooze off, and any end still shown. False when it had neither. */
  unsnooze(sessionId: string): boolean {
    const had = this.#snoozes.delete(sessionId);
    const shown = this.#ended.delete(sessionId);
    if (!had && !shown) return false;
    this.#saved();
    return true;
  }

  /**
   * `snapshot` with `snoozed` on each snoozed session, and `snoozeEnded` on each whose snooze ended by
   * itself in the last SNOOZE_ENDED_SHOWN_MS. A snooze whose time is up, or whose session was woken
   * after it, ends here; one whose session is listed as ended or finished is dropped. One whose
   * session isn't listed stays, since a failed poll can empty the list. A copy when any session changed.
   */
  decorate(snapshot: IndexSnapshot): IndexSnapshot {
    if (this.#snoozes.size === 0 && this.#ended.size === 0) return snapshot;
    const now = this.#now().getTime();
    let dirty = this.#expire(now);
    let changed = false;
    // Which PR each session owns depends on the others, so it's worked out once, and only for a snooze that holds PRs.
    let owned: Map<string, PullRequestSummary[]> | undefined;
    const ownedBy = (sessionId: string) => {
      if (owned === undefined) {
        const list = this.#prs?.latest();
        owned = list?.fetchedAt === undefined ? new Map() : ownedPrsBySession(snapshot.groups.flatMap((group) => group.sessions), list.prs);
      }
      return owned.get(sessionId);
    };
    const groups = snapshot.groups.map((group) => {
      let groupChanged = false;
      const sessions = group.sessions.map((session) => {
        const id = session.sessionId;
        const snooze = this.#snoozes.get(id);
        if (snooze !== undefined) {
          if (session.finished || session.ended === true) {
            this.#snoozes.delete(id);
            dirty = true;
            return session;
          }
          const why = endOf(snooze, session, now, this.#pitwallPrompt);
          const pr = why === undefined && snooze.heldPrs !== undefined ? prWakeOf(session, snooze, ownedBy(id)) : undefined;
          if (why === undefined && pr === undefined) {
            groupChanged = true;
            return { ...session, snoozed: { ...snooze } };
          }
          if (why === 'attended') {
            this.#snoozes.delete(id);
            dirty = true;
            return session;
          }
          // Not #changed(): this view already says so, and the next one has nothing to add.
          this.#snoozes.delete(id);
          this.#ended.set(id, { at: new Date(now).toISOString(), why: why ?? 'pr', ...(pr === undefined ? {} : { pr }) });
          dirty = true;
        }
        const end = this.#ended.get(id);
        if (end === undefined) return session;
        // A PR's end shows only while that PR still needs you, as a time or woken end shows only while the
        // session needs you (snoozeBack()); with no PR list yet, as after a restart, it stays (W199's review, F1).
        if (end.why === 'pr' && end.pr !== undefined && this.#prs?.latest()?.fetchedAt !== undefined) {
          const ref = end.pr.ref;
          const still = (ownedBy(id) ?? []).some((owned) => `${owned.repo}#${owned.number}` === ref && prNeedKind(owned) !== undefined);
          if (!still) {
            this.#ended.delete(id);
            dirty = true;
            return session;
          }
        }
        groupChanged = true;
        return { ...session, snoozeEnded: { ...end } };
      });
      if (!groupChanged) return group;
      changed = true;
      return { ...group, sessions };
    });
    if (dirty) {
      this.#cap();
      this.#write();
      this.#schedule();
    }
    return changed ? { ...snapshot, groups } : snapshot;
  }

  /** Changes whenever decorate() could answer differently for the same snapshot. */
  version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Stops the timer. The snoozes stay on disk for the next run. */
  close(): void {
    this.#closed = true;
    this.#offPrs?.();
    this.#offPrs = undefined;
    if (this.#timer !== undefined) this.#timers.clear(this.#timer);
    this.#timer = undefined;
  }

  /**
   * Drops the ends shown long enough, and the timed snoozes whose end would have been: those of a
   * session no longer listed, which decorate() never sees. True when one went.
   */
  #expire(now: number): boolean {
    let dropped = false;
    for (const [id, snooze] of this.#snoozes) {
      if (snooze.until !== undefined && ms(snooze.until) + SNOOZE_ENDED_SHOWN_MS <= now) {
        this.#snoozes.delete(id);
        dropped = true;
      }
    }
    for (const [id, end] of this.#ended) {
      if (ms(end.at) + SNOOZE_ENDED_SHOWN_MS <= now) {
        this.#ended.delete(id);
        dropped = true;
      }
    }
    return dropped;
  }

  #cap(): void {
    while (this.#snoozes.size > SNOOZES_HELD_MAX) this.#snoozes.delete(this.#snoozes.keys().next().value!);
    while (this.#ended.size > SNOOZES_HELD_MAX) this.#ended.delete(this.#ended.keys().next().value!);
  }

  /** After a change of yours: written, the timer set again, and every view told. */
  #saved(): void {
    this.#write();
    this.#schedule();
    this.#changed();
  }

  #changed(): void {
    this.#version += 1;
    for (const listener of [...this.#listeners]) listener();
  }

  /**
   * The timer, set for the next snooze's time or the next end to stop showing, whichever comes first,
   * of those still ahead. One already due ends at the next decorate(), which every poll makes while a
   * page or the supervisor reads the snapshot, so the timer never spins on it.
   */
  #schedule(): void {
    if (this.#timer !== undefined) this.#timers.clear(this.#timer);
    this.#timer = undefined;
    if (this.#closed) return;
    const now = this.#now().getTime();
    let next = Infinity;
    const consider = (at: number) => {
      if (at > now) next = Math.min(next, at);
    };
    for (const snooze of this.#snoozes.values()) if (snooze.until !== undefined) consider(ms(snooze.until));
    for (const end of this.#ended.values()) consider(ms(end.at) + SNOOZE_ENDED_SHOWN_MS);
    if (!Number.isFinite(next)) return;
    this.#timer = this.#timers.set(() => {
      this.#timer = undefined;
      // The views decorate again with the new time, which ends what's due; then the next one's timer.
      this.#changed();
      this.#schedule();
    }, Math.min(next - now, TIMER_MAX_MS));
  }

  /** The file, written whole by rename. Fails soft. */
  #write(): void {
    if (this.#file === undefined || this.#home === undefined) return;
    const body = {
      v: 1,
      snoozes: [...this.#snoozes].map(([id, snooze]) => ({ id, ...snooze })),
      ended: [...this.#ended].map(([id, end]) => ({ id, ...end })),
    };
    const temporary = `${this.#file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      ensureLaunchDir(this.#home);
      writeFileSync(temporary, `${JSON.stringify(body)}\n`, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.#file);
    } catch {
      try {
        unlinkSync(temporary);
      } catch {
        // Never written.
      }
    }
  }
}

/**
 * Why `snooze` has ended at `now` for `session`, or undefined while it holds. 'attended', a turn you
 * started or joined since, ends it with nothing said, and comes first: you've been there.
 */
function endOf(
  snooze: SessionSnooze,
  session: SessionSummary,
  now: number,
  pitwallPrompt?: (sessionId: string, atMs: number) => boolean,
): SnoozeEnded['why'] | 'attended' | undefined {
  const attended = ms(session.attendedAt);
  if (attended > ms(snooze.at) && pitwallPrompt?.(session.sessionId, attended) !== true) return 'attended';
  if (ms(session.wokenAt) > ms(snooze.at)) return 'woken';
  if (snooze.until !== undefined && ms(snooze.until) <= now) return 'time';
  return undefined;
}

const isTime = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));

const KEY_PATTERN = new RegExp(`^${GITHUB_OWNER_PATTERN}/${GITHUB_REPO_NAME_PATTERN}#[1-9][0-9]{0,8}$`);
const HASH_PATTERN = new RegExp(`^${PR_STATE_HASH_PATTERN}$`);
const PR_NEEDS: readonly string[] = ['review-requested', 'checks-failing', 'conflicts', 'changes-requested'];

/** The PRs a snooze holds, made again from the fields that check out; undefined when `value` isn't a list or has none that do. */
function readHeldPrs(value: unknown): SnoozeHeldPr[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const held: SnoozeHeldPr[] = [];
  for (const entry of value.slice(0, HELD_PRS_MAX) as unknown[]) {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !KEY_PATTERN.test(entry.key)) continue;
    if (typeof entry.stateHash !== 'string' || !HASH_PATTERN.test(entry.stateHash)) continue;
    if (entry.redHash !== undefined && (typeof entry.redHash !== 'string' || !HASH_PATTERN.test(entry.redHash))) continue;
    held.push({ key: entry.key, stateHash: entry.stateHash, ...(entry.redHash === undefined ? {} : { redHash: entry.redHash }) });
  }
  // An array with nothing valid in it is still a snooze made with the list loaded: what it held can't be told, so it holds nothing.
  return held;
}

function readEndPr(value: unknown): SnoozeEnded['pr'] {
  if (!isRecord(value) || typeof value.ref !== 'string' || !KEY_PATTERN.test(value.ref)) return undefined;
  if (typeof value.need !== 'string' || !PR_NEEDS.includes(value.need)) return undefined;
  return { ref: value.ref, need: value.need as NonNullable<SnoozeEnded['pr']>['need'] };
}

/**
 * The snoozes and ends in the file at `file` that check out; none when there's no file or it can't be
 * trusted: not a regular file of this user's, a link, writable by group or others, or over
 * SNOOZE_FILE_MAX_BYTES. A time after `now` is read as `now`, and an `until` more than SNOOZE_MAX_MS
 * after its `at` as that, so an edited file can't snooze a session for longer than the routes allow,
 * or one no wake could end.
 */
export function readSnoozeFile(file: string, now: Date = new Date()): { snoozes: StoredSnooze[]; ended: StoredEnd[] } {
  const nowMs = now.getTime();
  const notAfterNow = (iso: string): string => (Date.parse(iso) > nowMs ? now.toISOString() : iso);
  const none = { snoozes: [], ended: [] };
  let fd: number | undefined;
  let value: unknown;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0 || stat.size > SNOOZE_FILE_MAX_BYTES) return none;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    value = JSON.parse(buffer.subarray(0, read).toString('utf8'));
  } catch {
    return none;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  if (!isRecord(value) || value.v !== 1) return none;
  const snoozes: StoredSnooze[] = [];
  const ended: StoredEnd[] = [];
  for (const entry of Array.isArray(value.snoozes) ? (value.snoozes as unknown[]) : []) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !isSafeSessionId(entry.id) || !isTime(entry.at)) continue;
    if (entry.until !== undefined && !isTime(entry.until)) continue;
    const at = notAfterNow(entry.at);
    const longest = Date.parse(at) + SNOOZE_MAX_MS;
    const until = entry.until === undefined ? undefined : Date.parse(entry.until) > longest ? new Date(longest).toISOString() : entry.until;
    const heldPrs = readHeldPrs(entry.heldPrs);
    snoozes.push({ id: entry.id, at, ...(until === undefined ? {} : { until }), ...(heldPrs === undefined ? {} : { heldPrs }) });
  }
  for (const entry of Array.isArray(value.ended) ? (value.ended as unknown[]) : []) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !isSafeSessionId(entry.id) || !isTime(entry.at)) continue;
    if (entry.why !== 'time' && entry.why !== 'woken' && entry.why !== 'pr') continue;
    const pr = entry.why === 'pr' ? readEndPr(entry.pr) : undefined;
    if (entry.why === 'pr' && pr === undefined) continue;
    ended.push({ id: entry.id, at: notAfterNow(entry.at), why: entry.why, ...(pr === undefined ? {} : { pr }) });
  }
  return { snoozes, ended };
}

/** `source`'s snapshots with each snoozed session's `snoozed`, and `snoozeEnded` while it's shown. */
export function createSnoozeView(source: Pick<SnapshotView, 'latest' | 'subscribe'>, store: SnoozeStore): SnapshotView {
  return createDecoratedView(source, { decorate: (snapshot) => store.decorate(snapshot), version: () => store.version(), subscribe: (listener) => store.subscribe(listener) });
}

/** The SnoozeRequest in `body`, or why it isn't one. `until` checked against `now`. */
export function validateSnoozeRequest(body: unknown, now: Date): { ok: true; until?: Date } | { ok: false; error: string } {
  if (!isRecord(body)) return { ok: false, error: 'The body must be a JSON object.' };
  for (const key of Object.keys(body)) if (key !== 'until') return { ok: false, error: 'The body has a field pitwall doesn’t know.' };
  if (body.until === undefined) return { ok: true };
  if (!isTime(body.until)) return { ok: false, error: 'Say when the snooze ends as a time, or leave it out for Later.' };
  const until = new Date(body.until);
  if (until.getTime() <= now.getTime()) return { ok: false, error: 'That time has passed. Choose a later one.' };
  if (until.getTime() - now.getTime() > SNOOZE_MAX_MS) return { ok: false, error: 'A snooze can last at most 31 days.' };
  return { ok: true, until };
}

const SNOOZE_ROUTE = decodeURIComponent(snoozePath(':sessionId'));
const UNSNOOZE_ROUTE = decodeURIComponent(unsnoozePath(':sessionId'));

const LOOKUP_ERRORS = {
  400: 'That is not a valid session id.',
  404: "That session isn't in pitwall's list.",
  503: "pitwall hasn't listed the sessions yet. Try again in a moment.",
} as const;

export interface SnoozeRouteSources {
  /** The snapshot the page sees, or one under it with `needsYou`, `ended` and `finished`. */
  snapshots: Pick<SnapshotView, 'latest'>;
  store: SnoozeStore;
  now?: () => Date;
}

/** Adds the snooze routes. Call it after the /api/* checks and before the /api/* catch-all. */
export function registerSnoozes(app: Hono, sources: SnoozeRouteSources): void {
  const now = sources.now ?? (() => new Date());
  const answer = (c: Context, result: SnoozeResult, status: 200 | 400 | 404 | 409 | 413 | 415 | 503) => {
    c.header('Cache-Control', 'no-store');
    return c.json(result, status);
  };

  app.post(
    SNOOZE_ROUTE,
    bodyLimit({ maxSize: SNOOZE_BODY_MAX_BYTES, onError: (c) => answer(c, { ok: false, error: 'The request is too large.' }, 413) }),
    async (c) => {
      const lookup = resolveSession(sources.snapshots, c.req.param('sessionId'));
      if (!lookup.ok) return answer(c, { ok: false, error: LOOKUP_ERRORS[lookup.status] }, lookup.status);
      const type = c.req.header('content-type') ?? '';
      if (!/^application\/json\s*(;|$)/i.test(type)) return answer(c, { ok: false, error: 'Send the request as application/json.' }, 415);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return answer(c, { ok: false, error: "The body isn't valid JSON." }, 400);
      }
      const request = validateSnoozeRequest(body, now());
      if (!request.ok) return answer(c, { ok: false, error: request.error }, 400);
      const { session } = lookup;
      if (session.finished || session.ended === true) return answer(c, { ok: false, error: "It has finished, so there's nothing to snooze." }, 409);
      if (session.needsYou === undefined) return answer(c, { ok: false, error: "It doesn't need you now, so there's nothing to snooze." }, 409);
      const snoozed = sources.store.snooze(
        session.sessionId,
        request.until,
        sources.snapshots.latest()?.generatedAt,
        session,
        sources.snapshots.latest()?.groups.flatMap((group) => group.sessions),
      );
      return answer(c, { ok: true, snoozed }, 200);
    },
  );

  app.post(UNSNOOZE_ROUTE, (c) => {
    const lookup = resolveSession(sources.snapshots, c.req.param('sessionId'));
    if (!lookup.ok) return answer(c, { ok: false, error: LOOKUP_ERRORS[lookup.status] }, lookup.status);
    sources.store.unsnooze(lookup.session.sessionId);
    return answer(c, { ok: true }, 200);
  });
}
