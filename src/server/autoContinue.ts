// The automatic Clear and continue (W217 option A): when a background job's thread is set to `auto` and
// the job has handed off with its own `Continues session <id>.` block, pitwall runs Clear and continue
// with no click, through the click's own checks (checkClearable()) and runner (W168, W232, W254, W260),
// on the server, so it works with no page open. A recap-quoted hand-off (W210) is never typed with no
// click: its card says only a click continues it (the xhigh review's H1).
//
// For each proposal, once (its session id and key, "handled" from then on):
//
//   1. pitwall first sees it with the thread's mode `auto`, and the proposal is newer than the moment
//      `auto` applied (HandoffModeStore.autoSince(): the thread's own choice counts any pending hand-off;
//      all of pitwall's counts only one newer than this run's start or the override's switch to `auto`,
//      the review's M1). It waits AUTO_CONTINUE_DELAY_MS, so a person watching can read the card and
//      switch the thread to Ask. A switch during the wait stops it.
//   2. Then, on its next look (every AUTO_CONTINUE_POLL_MS), it reads again, in this order: the files
//      another pitwall on the same home may have written (handoff-modes.json, auto-continues.json, M3);
//      the session from the newest snapshot, with the same proposal key, unsettled and not handled (M2);
//      the mode, through lineage lines pitwall saw happen only (HandoffModeStore.effective() over
//      LineageStore.observedBack(), the setting's review, must-dos 1 and 2); checkClearable(), the
//      route's checks; the snapshot's clearVerdict() is `ok`; the cap and the daily limit. A verdict that
//      isn't `ok` (a Monitor runs, a turn runs, a dialog waits) or the runner busy with another clear
//      waits for a later snapshot; any other refusal ends it for that proposal.
//   3. The runner reads the job again before every keystroke group, as for a click.
//
// One pitwall per home runs it (M3): the one holding $PITWALL_HOME/auto-continue.lock, made with O_EXCL
// and holding its pid, taken over when that pid is gone, read again on every look, and removed on close.
//
// The cap: at most AUTO_CONTINUE_CAP automatic continues in a row per thread. The count is carried by the
// session id each continue moved the job to, so it belongs to that chain only, and starts again when a
// person steps in: a prompt typed into that session (SessionSummary.typedAt, never a relay or peer
// message) more than AUTO_CONTINUE_GRACE_MS after the continue, since the continue's own typed prompt is
// one too; a message pitwall's relay sent it, as the server recorded it (relayed()), never a message whose
// sender is named like the relay; or a click of Clear and continue, whose new session has no count. At
// the cap the card stays, as for Ask. And at most AUTO_CONTINUE_DAILY_LIMIT runs across all threads in any
// 24 hours, failed runs included (L3).
//
// Kept across restarts in $PITWALL_HOME/auto-continues.json, 0600: the handled proposals, the counts and
// the day's run times, session ids, keys, times, outcomes and counts only, at most AUTO_CONTINUES_MAX of
// each, oldest dropped. A file over AUTO_CONTINUES_MAX_BYTES, not the user's, group- or world-writable, or
// not valid is read as empty. Read and merged before each write and each run, so two pitwalls on one home
// don't drop each other's marks. Why kept: a proposal skipped (switched to Ask, at the cap) would
// otherwise be typed after a restart, and a restart would reset the cap. A failed run marks its session,
// so no later proposal of it is typed with no click (L4). Fails soft: a failed write keeps memory for the run.
//
// Every continue, failure and skip goes to the diagnostics log (W165) as an `auto` line: ids, keys and
// fixed words. A skip is written once per proposal and reason.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, unlinkSync, lutimesSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../index/guards.js';
import { isSessionUuid } from '../index/transcripts.js';
import { isHandoffOf, isOwnHandoff } from '../shared/handoff.js';
import { handoffModeOf, type AutoContinueNote, type IndexSnapshot, type SessionSummary } from '../shared/protocol.js';
import { checkClearable, type ClearAndContinue } from './clearAndContinue.js';
import type { AutoSkip, DiagnosticsLog } from './diagnostics.js';
import type { HandoffModeStore } from './handoffMode.js';
import { ensureLaunchDir } from './launch.js';
import type { LineageStore } from './lineage.js';
import { createDecoratedView } from './snapshotRecaps.js';
import type { SnapshotView } from './snapshotLinks.js';

/**
 * How long pitwall waits after it first sees an `auto` thread's hand-off: long enough to read the card's
 * heading and pick Ask in the View header's menu, short beside a hand-off cycle of minutes to hours.
 */
export const AUTO_CONTINUE_DELAY_MS = 30_000;
/**
 * The most automatic continues in a row per thread. Each one follows a session that filled its context, so
 * three is a long unattended run of real work, while a hand-off prompt that makes the next session hand off
 * at once stops after three, not a week's usage later.
 */
export const AUTO_CONTINUE_CAP = 3;
/**
 * The most automatic runs across all threads in any 24 hours, failed ones included (the review's L3). The
 * cap per thread starts again on a typed prompt or a click, so it alone doesn't bound a day; 20 is several
 * threads' long unattended runs (each a session that filled its context), while a set of threads that
 * hand off at once, or an instruction riding hand-offs, stops well short of a week's usage.
 */
export const AUTO_CONTINUE_DAILY_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How often the trigger reads the newest snapshot: the index polls every 5 s, so 2 s adds little wait. */
export const AUTO_CONTINUE_POLL_MS = 2_000;
/** A prompt this soon after an automatic continue is the continue's own, not a person's. */
export const AUTO_CONTINUE_GRACE_MS = 60_000;
export const AUTO_CONTINUES_FILE = 'auto-continues.json';
/** The lock that lets one pitwall per home run the automatic continue (M3). Holds that pitwall's pid. */
export const AUTO_CONTINUE_LOCK_FILE = 'auto-continue.lock';
/** How often the lock's holder touches it, so its mtime says a pitwall still runs it (W217 option A's re-review). */
export const AUTO_CONTINUE_LOCK_TOUCH_MS = 30_000;
/** A lock untouched this long whose pid still runs: that process may not be a pitwall (a reused pid), so it's reported once. */
export const AUTO_CONTINUE_LOCK_STALE_MS = 5 * 60_000;
/** The most handled proposals, and counts, kept. */
export const AUTO_CONTINUES_MAX = 500;
/** A larger file isn't read: 1,000 entries take about 120 KiB. */
export const AUTO_CONTINUES_MAX_BYTES = 256 * 1024;
/** How long the page is told a session was continued automatically, or that a run failed, for its toast. */
const CONTINUED_NOTE_MS = 60 * 60 * 1000;
const CONTINUED_NOTES_MAX = 50;

const HOWS = ['continued', 'failed', 'skipped', 'capped', 'limited', 'clicked'] as const;
type How = (typeof HOWS)[number];
interface Handled {
  how: How;
  at: number;
}
interface Streak {
  n: number;
  at: number;
}
interface AutoState {
  handled: Map<string, Handled>;
  streaks: Map<string, Streak>;
  /** The times of the runs in the last 24 hours, for the daily limit. */
  day: number[];
}

const KEY = /^[0-9a-f]{16}$/;
const handledKey = (sessionId: string, key: string) => `${sessionId}:${key}`;
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Reads at most `max` bytes of a regular file of ours that only we can write, or undefined. Never follows a link. */
function readOwnFile(file: string, max: number): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0 || stat.size > max) return undefined;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    return buffer.subarray(0, read).toString('utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The state in `file`, or empty when it's missing, too large, not ours or not valid. */
export function readAutoContinues(file: string): AutoState {
  const handled = new Map<string, Handled>();
  const streaks = new Map<string, Streak>();
  const day: number[] = [];
  try {
    const text = readOwnFile(file, AUTO_CONTINUES_MAX_BYTES);
    if (text === undefined) return { handled, streaks, day };
    const body: unknown = JSON.parse(text);
    if (!isRecord(body) || body.v !== 1 || !isRecord(body.handled) || !isRecord(body.streaks)) return { handled, streaks, day };
    const marks: [string, Handled][] = [];
    for (const [id, entry] of Object.entries(body.handled)) {
      const [sessionId, key, ...rest] = id.split(':');
      if (rest.length > 0 || sessionId === undefined || !isSessionUuid(sessionId) || key === undefined || !KEY.test(key)) continue;
      if (!isRecord(entry) || !(HOWS as readonly unknown[]).includes(entry.how) || !time(entry.at)) continue;
      marks.push([id, { how: entry.how as How, at: entry.at }]);
    }
    for (const [id, entry] of marks.sort((a, b) => a[1].at - b[1].at).slice(-AUTO_CONTINUES_MAX)) handled.set(id, entry);
    const counts: [string, Streak][] = [];
    for (const [id, entry] of Object.entries(body.streaks)) {
      if (!isSessionUuid(id) || !isRecord(entry) || !time(entry.at) || typeof entry.n !== 'number' || !Number.isSafeInteger(entry.n) || entry.n < 1 || entry.n > 1000) continue;
      counts.push([id, { n: entry.n, at: entry.at }]);
    }
    for (const [id, entry] of counts.sort((a, b) => a[1].at - b[1].at).slice(-AUTO_CONTINUES_MAX)) streaks.set(id, entry);
    if (Array.isArray(body.day)) day.push(...body.day.filter(time).slice(-AUTO_CONTINUES_MAX));
  } catch {
    // Not JSON: nothing handled.
  }
  return { handled, streaks, day };
}

/** Whether process `pid` runs: signal 0 checks without sending one. EPERM means it runs as someone else. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The pid in a lock file, or undefined when it's missing, not ours or not a pid. */
function lockPid(file: string): number | undefined {
  const text = readOwnFile(file, 64);
  if (text === undefined || !/^\d{1,10}\n?$/.test(text)) return undefined;
  const pid = Number.parseInt(text, 10);
  return pid > 0 ? pid : undefined;
}

/** The lock file's mtime, or undefined when it can't be read; never follows a link. */
function lockTouchedAt(file: string): number | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    return fstatSync(fd).mtimeMs;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export interface AutoContinueOptions {
  /** The snapshots the routes check against: the trigger reads the newest on each change. */
  snapshots: Pick<SnapshotView, 'latest'>;
  modes: Pick<HandoffModeStore, 'effective' | 'autoSince' | 'reload'>;
  lineage: Pick<LineageStore, 'observedBack'> | undefined;
  runner: Pick<ClearAndContinue, 'run'>;
  log?: Pick<DiagnosticsLog, 'auto'> & Partial<Pick<DiagnosticsLog, 'autoLock'>>;
  /**
   * The lock is held by a running process that hasn't touched it for AUTO_CONTINUE_LOCK_STALE_MS, which may
   * not be a pitwall (a reused pid): its pid, or undefined once that's over. For Preferences' hand-off row.
   */
  onLockStuck?: (pid: number | undefined) => void;
  /** pitwall's home. Without one, the state is held in memory only, and no lock is taken. */
  home?: string;
  delayMs?: number;
  cap?: number;
  /** The most runs in any 24 hours. Default AUTO_CONTINUE_DAILY_LIMIT. */
  dailyLimit?: number;
  now?: () => number;
  /** How often it looks. Default AUTO_CONTINUE_POLL_MS. */
  pollMs?: number;
  /** This process's id, for the lock. Tests pass another to stand for a second pitwall. */
  pid?: number;
}

export class AutoContinue {
  readonly #options: AutoContinueOptions;
  readonly #delay: number;
  readonly #cap: number;
  readonly #dailyLimit: number;
  readonly #now: () => number;
  readonly #pid: number;
  readonly #file: string | undefined;
  readonly #lockFile: string | undefined;
  readonly #home: string | undefined;
  #handled: Map<string, Handled>;
  #streaks: Map<string, Streak>;
  #day: number[];
  /** Proposals waiting out the delay, or for a verdict: when each may go. */
  readonly #pending = new Map<string, number>();
  /** Skips already logged, `<handled key>:<reason>`, so a wait writes one line. */
  readonly #logged = new Set<string>();
  /** Sessions a continue moved a job to, for the page's toast. */
  readonly #continued = new Map<string, { from: string; at: number; inRow: number }>();
  /** Failed runs, by the job's short id, so the note shows on the job whatever its session id now (L2). */
  readonly #failed = new Map<string, { from: string; at: number }>();
  /** When pitwall's relay last sent each session a message, as the server recorded it (L3). */
  readonly #relayed = new Map<string, number>();
  /** The run in flight: its session and the job's short id, for the page to hold the Terminal tab's keys (L1). */
  #inFlight: { from: string; shortId: string } | undefined;
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #running = false;
  #locked = false;
  /** When this pitwall last touched the lock it holds (Date.now()). */
  #touchedAt = -Infinity;
  /** The pid of a lock's holder that runs but hasn't touched it for AUTO_CONTINUE_LOCK_STALE_MS, reported once. */
  #stuckHolder: number | undefined;
  #closed = false;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: AutoContinueOptions) {
    this.#options = options;
    this.#delay = options.delayMs ?? AUTO_CONTINUE_DELAY_MS;
    this.#cap = options.cap ?? AUTO_CONTINUE_CAP;
    this.#dailyLimit = options.dailyLimit ?? AUTO_CONTINUE_DAILY_LIMIT;
    this.#now = options.now ?? Date.now;
    this.#pid = options.pid ?? process.pid;
    this.#home = options.home === undefined ? undefined : path.resolve(options.home);
    this.#file = this.#home === undefined ? undefined : path.join(this.#home, AUTO_CONTINUES_FILE);
    this.#lockFile = this.#home === undefined ? undefined : path.join(this.#home, AUTO_CONTINUE_LOCK_FILE);
    const read = this.#file === undefined ? { handled: new Map<string, Handled>(), streaks: new Map<string, Streak>(), day: [] } : readAutoContinues(this.#file);
    this.#handled = read.handled;
    this.#streaks = read.streaks;
    this.#day = read.day;
  }

  /**
   * Looks at the newest snapshot every pollMs. A timer, not a subscription to the snapshots, so it holds no
   * listener on the index (the WebSocket's own subscribe and unsubscribe stay the only ones).
   */
  start(): void {
    if (this.#closed) return;
    this.#timer ??= setInterval(() => void this.check(), this.#options.pollMs ?? AUTO_CONTINUE_POLL_MS);
    this.#timer.unref();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    if (this.#locked && this.#lockFile !== undefined && lockPid(this.#lockFile) === this.#pid) {
      try {
        unlinkSync(this.#lockFile);
      } catch {
        // Gone already.
      }
    }
    this.#locked = false;
  }

  /** Whether this pitwall holds its home's lock, and so runs the automatic continue. True with no home. */
  holdsLock(): boolean {
    if (this.#lockFile === undefined || this.#home === undefined) return true;
    if (this.#closed) return false;
    // Read again every look: a pitwall that took over a lock it thought stale has the file now.
    if (this.#locked) {
      if (lockPid(this.#lockFile) === this.#pid) return this.#held();
      this.#locked = false;
    }
    if (this.#createLock()) return this.#held();
    const holder = lockPid(this.#lockFile);
    if (holder === this.#pid) {
      this.#locked = true;
      return this.#held();
    }
    // Held by a running process: not ours to run. A pid reused by another program keeps it off, which fails
    // safe, but it's reported once (the re-review): a lock its holder hasn't touched in AUTO_CONTINUE_LOCK_STALE_MS.
    if (holder !== undefined && pidAlive(holder)) {
      const touched = lockTouchedAt(this.#lockFile);
      this.#stuck(touched !== undefined && Date.now() - touched > AUTO_CONTINUE_LOCK_STALE_MS ? holder : undefined);
      return false;
    }
    // Stale (its pitwall is gone) or not valid: removed only if it still says the same, then taken once.
    if (lockPid(this.#lockFile) !== holder) return false;
    try {
      unlinkSync(this.#lockFile);
    } catch {
      return false;
    }
    return this.#createLock();
  }

  /** This pitwall holds the lock: touches it every AUTO_CONTINUE_LOCK_TOUCH_MS, so its mtime says it runs. */
  #held(): true {
    this.#stuck(undefined);
    const now = Date.now();
    if (now - this.#touchedAt >= AUTO_CONTINUE_LOCK_TOUCH_MS) {
      try {
        // lutimes: a link swapped in after the pid read is touched itself, never its target (W217's last check).
        lutimesSync(this.#lockFile!, now / 1000, now / 1000);
        this.#touchedAt = now;
      } catch {
        // Gone or not ours: the next look reads it again.
      }
    }
    return true;
  }

  /** Reports a stuck lock's holder once, to the diagnostics log and Preferences, and that it's over. */
  #stuck(holder: number | undefined): void {
    if (holder === this.#stuckHolder) return;
    this.#stuckHolder = holder;
    if (holder !== undefined) this.#options.log?.autoLock?.({ holder });
    try {
      this.#options.onLockStuck?.(holder);
    } catch {
      // Never stops a look.
    }
  }

  #createLock(): boolean {
    try {
      ensureLaunchDir(this.#home!);
      const fd = openSync(this.#lockFile!, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        writeSync(fd, `${this.#pid}\n`);
      } finally {
        closeSync(fd);
      }
      this.#locked = true;
      this.#touchedAt = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  /** A person clicked Clear and continue on `sessionId`'s proposal: the trigger leaves it to the click. */
  clicked(sessionId: string): void {
    const key = this.#sessionOf(sessionId)?.spinOff?.key;
    if (key === undefined) return;
    this.#pending.delete(handledKey(sessionId, key));
    this.#mark(sessionId, key, 'clicked');
  }

  /** pitwall's relay sent `sessionId` a message (the page's or a flag's): a person stepped in, so its count in a row starts again (L3). */
  relayed(sessionId: string): void {
    this.#relayed.set(sessionId, this.#now());
    while (this.#relayed.size > AUTO_CONTINUES_MAX) this.#relayed.delete(this.#relayed.keys().next().value!);
  }

  /** Looks at the newest snapshot: starts each new `auto` hand-off's wait, and runs those whose wait is over. */
  async check(): Promise<void> {
    if (this.#closed) return;
    if (!this.holdsLock()) {
      // Another pitwall on this home runs it: nothing waits here.
      if (this.#pending.size > 0) {
        this.#pending.clear();
        this.#changed();
      }
      return;
    }
    const snapshot = this.#options.snapshots.latest();
    if (snapshot === undefined) return;
    const now = this.#now();
    const seen = new Set<string>();
    const due: Array<{ sessionId: string; key: string }> = [];
    for (const session of snapshot.groups.flatMap((group) => group.sessions)) {
      const proposal = session.spinOff;
      // Only the session's own block (H1): a recap-quoted hand-off waits for a click.
      // A recap-quoted one whose quote starts with the session's own line too (the re-review).
      if (session.kind !== 'background' || proposal?.kind !== 'proposal' || proposal.source === 'recap' || !isHandoffOf(session.sessionId, proposal.prompt)) continue;
      const id = handledKey(session.sessionId, proposal.key);
      if (this.#handled.has(id) || this.#sessionFailed(session.sessionId)) continue;
      seen.add(id);
      const waiting = this.#pending.get(id);
      if (this.#mode(session) !== 'auto') {
        // `ask` and `off` do nothing at all; a switch during the wait ends it for this proposal.
        if (waiting !== undefined) this.#skip(session.sessionId, proposal.key, 'mode', true);
        continue;
      }
      // W238 (security review's L3): a job pinned to a worktree carries on only on a click, so it never gets a
      // countdown that #act() would then skip. Checked here as well as there, before anything is queued.
      if (session.worktreePin !== undefined) {
        this.#skip(session.sessionId, proposal.key, 'pinned', true);
        continue;
      }
      if (waiting === undefined) {
        // Older than the moment `auto` applied (M1): left for a click, and logged once.
        if (!this.#newEnough(session)) {
          this.#skip(session.sessionId, proposal.key, 'old', false);
          continue;
        }
        this.#pending.set(id, now + this.#delay);
        this.#changed();
      } else if (waiting <= now) due.push({ sessionId: session.sessionId, key: proposal.key });
    }
    // A proposal that has gone (a newer message, the session left the list) is no longer waited on.
    for (const id of [...this.#pending.keys()]) {
      if (seen.has(id)) continue;
      this.#pending.delete(id);
      this.#changed();
    }
    // One at a time: the runner takes one Clear and continue at once, and each reads its own session again.
    for (const { sessionId, key } of due) {
      if (this.#running || this.#closed) break;
      await this.#act(sessionId, key);
    }
  }

  /** `snapshot` with each session's AutoContinueNote: its wait, its proposal held, a run in flight or failed, or that it was continued. */
  decorate(snapshot: IndexSnapshot): IndexSnapshot {
    const now = this.#now();
    let any = false;
    const groups = snapshot.groups.map((group) => {
      let changed = false;
      const sessions = group.sessions.map((session) => {
        const note = this.#noteOf(session, now, snapshot);
        if (note === undefined) return session;
        changed = true;
        return { ...session, autoContinue: note };
      });
      if (!changed) return group;
      any = true;
      return { ...group, sessions };
    });
    return any ? { ...snapshot, groups } : snapshot;
  }

  version(): number {
    return this.#version;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #noteOf(session: SessionSummary, now: number, snapshot: IndexSnapshot): AutoContinueNote | undefined {
    const shortId = session.shortId;
    if (shortId !== undefined && this.#inFlight?.shortId === shortId) return { kind: 'running', from: this.#inFlight.from };
    const failed = shortId === undefined ? undefined : this.#failed.get(shortId);
    if (failed !== undefined && now - failed.at < CONTINUED_NOTE_MS) return { kind: 'failed', from: failed.from, at: new Date(failed.at).toISOString() };
    const proposal = session.spinOff;
    const key = proposal?.key;
    if (key !== undefined) {
      const id = handledKey(session.sessionId, key);
      const waiting = this.#pending.get(id);
      if (waiting !== undefined) return { kind: 'waiting', key, at: new Date(Math.max(waiting, now)).toISOString() };
      const how = this.#handled.get(id)?.how;
      if (how === 'capped') return { kind: 'held', key, cap: this.#cap };
      if (how === 'limited') return { kind: 'held', key, cap: this.#dailyLimit, perDay: true };
      // `auto`, but a recap-quoted hand-off: the card says only a click continues it (H1). The mode as the
      // snapshot carries it (the hand-off mode's view, under this one), so a switch redraws it.
      if (session.kind === 'background' && proposal?.kind === 'proposal' && proposal.source === 'recap' && isOwnHandoff(session.sessionId, proposal) && handoffModeOf(session, snapshot.handoffMode) === 'auto') {
        return { kind: 'manual', key };
      }
    }
    const continued = this.#continued.get(session.sessionId);
    if (continued !== undefined && now - continued.at < CONTINUED_NOTE_MS) return { kind: 'continued', from: continued.from, at: new Date(continued.at).toISOString(), inRow: continued.inRow };
    return undefined;
  }

  /** The mode that applies to `session` now, through observed lineage lines only. */
  #mode(session: SessionSummary) {
    return this.#options.modes.effective(session.sessionId, this.#options.lineage);
  }

  /**
   * Whether `session`'s hand-off is newer than the moment `auto` applied to it (M1): the time of the
   * assistant entry holding its block (SpinOff's `at`), not lastActivityAt, which a later /model, /compact
   * or task notification moves while the proposal stays (the re-review). With no time, it isn't.
   */
  #newEnough(session: SessionSummary): boolean {
    const since = this.#options.modes.autoSince(session.sessionId, this.#options.lineage);
    if (since === undefined) return false;
    if (since === -Infinity) return true;
    const proposal = session.spinOff;
    const at = proposal?.kind === 'proposal' && proposal.at !== undefined ? Date.parse(proposal.at) : Number.NaN;
    return Number.isFinite(at) && at > since;
  }

  #sessionOf(sessionId: string): SessionSummary | undefined {
    return this.#options.snapshots.latest()?.groups.flatMap((group) => group.sessions).find((session) => session.sessionId === sessionId);
  }

  /** Whether an automatic run into `sessionId` has failed: no later proposal of it is typed with no click (L4). */
  #sessionFailed(sessionId: string): boolean {
    const prefix = `${sessionId}:`;
    for (const [id, entry] of this.#handled) if (entry.how === 'failed' && id.startsWith(prefix)) return true;
    return false;
  }

  async #act(sessionId: string, key: string): Promise<void> {
    const id = handledKey(sessionId, key);
    // Another pitwall on this home may have handled it, or changed the thread's mode (M3).
    this.#sync();
    this.#options.modes.reload();
    // From the newest snapshot, never the one the wait started from (M2).
    const session = this.#sessionOf(sessionId);
    const proposal = session?.spinOff;
    if (this.#handled.has(id) || this.#sessionFailed(sessionId) || session === undefined || proposal?.key !== key) {
      if (this.#pending.delete(id)) this.#changed();
      return;
    }
    // Read again at the moment it acts (must-do 2): the mode, then the route's checks.
    if (this.#mode(session) !== 'auto') return this.#skip(sessionId, key, 'mode', true);
    if (proposal.settled !== undefined) return this.#skip(sessionId, key, 'settled', true);
    if (proposal.kind !== 'proposal' || proposal.source === 'recap' || !isHandoffOf(sessionId, proposal.prompt)) return this.#skip(sessionId, key, 'recap', true);
    if (!this.#newEnough(session)) return this.#skip(sessionId, key, 'old', true);
    // No recap re-check: only the session's own block gets here.
    const checked = checkClearable(session, key, undefined);
    if (!checked.ok) return this.#skip(sessionId, key, checked.reason, true);
    if (session.clearVerdict !== 'ok') return this.#skip(sessionId, key, 'verdict', false, session.clearVerdict);
    // W238: a job pinned to a worktree carries on only in a new session, and only on your click: a new job in
    // another folder is a person's call, and the old job keeps running, so a skip is final for this hand-off.
    if (session.worktreePin !== undefined) return this.#skip(sessionId, key, 'pinned', true);
    const streak = this.#streaks.get(sessionId);
    const now = this.#now();
    const inRow = streak !== undefined && !this.#steppedIn(session, streak.at) ? streak.n : 0;
    if (inRow >= this.#cap) {
      this.#pending.delete(id);
      this.#mark(sessionId, key, 'capped');
      this.#options.log?.auto({ sessionId, key, outcome: 'skipped', reason: 'cap', inRow: this.#cap });
      return;
    }
    this.#day = this.#day.filter((at) => now - at < DAY_MS);
    if (this.#day.length >= this.#dailyLimit) {
      this.#pending.delete(id);
      this.#mark(sessionId, key, 'limited');
      this.#options.log?.auto({ sessionId, key, outcome: 'skipped', reason: 'daily' });
      return;
    }
    this.#running = true;
    this.#inFlight = { from: sessionId, shortId: checked.job.shortId };
    this.#day.push(now);
    this.#changed();
    try {
      // No newSession: the runner refuses a job pinned since the snapshot (W238), as PINNED_NO_CLICK.
      const outcome = await this.#options.runner.run(checked.job, checked.prompt);
      // Never, without newSession; said as a final skip rather than a continue if it ever did.
      if (outcome.ok && outcome.started !== undefined) return this.#skip(sessionId, key, 'pinned', true);
      if (outcome.ok) {
        this.#pending.delete(id);
        const at = this.#now();
        this.#streaks.set(outcome.sessionId, { n: inRow + 1, at });
        this.#trim(this.#streaks);
        this.#continued.set(outcome.sessionId, { from: sessionId, at, inRow: inRow + 1 });
        while (this.#continued.size > CONTINUED_NOTES_MAX) this.#continued.delete(this.#continued.keys().next().value!);
        this.#mark(sessionId, key, 'continued');
        this.#options.log?.auto({ sessionId, key, outcome: 'continued', to: outcome.sessionId, inRow: inRow + 1 });
      } else if (outcome.status === 429) {
        // Another Clear and continue runs: try again on a later snapshot. Not a run for the daily limit.
        this.#day.pop();
        this.#skip(sessionId, key, 'busy', false);
      } else {
        // Never retried, for this proposal or the session (L4): `/clear` may have been typed, and a person should look.
        this.#pending.delete(id);
        this.#failed.set(checked.job.shortId, { from: sessionId, at: this.#now() });
        while (this.#failed.size > CONTINUED_NOTES_MAX) this.#failed.delete(this.#failed.keys().next().value!);
        this.#mark(sessionId, key, 'failed');
        this.#options.log?.auto({ sessionId, key, outcome: 'failed', status: outcome.status });
      }
    } finally {
      this.#running = false;
      this.#inFlight = undefined;
      this.#write();
      this.#changed();
    }
  }

  /**
   * Whether a person stepped into `session` since the continue at `at` (L3): a prompt typed more than the
   * grace after it, since the continue's own prompt is typed too, or a message pitwall's relay sent it.
   * A message that only names its sender like the relay doesn't count: SessionSummary.attendedAt does.
   */
  #steppedIn(session: SessionSummary, at: number): boolean {
    const typed = session.typedAt === undefined ? Number.NaN : Date.parse(session.typedAt);
    if (typed > at + AUTO_CONTINUE_GRACE_MS) return true;
    return (this.#relayed.get(session.sessionId) ?? -Infinity) > at;
  }

  /** Logs a skip once per proposal and reason; `final` ends it for that proposal. */
  #skip(sessionId: string, key: string, reason: AutoSkip, final: boolean, verdict?: SessionSummary['clearVerdict']): void {
    const id = handledKey(sessionId, key);
    const once = `${id}:${reason}:${verdict ?? ''}`;
    if (!this.#logged.has(once)) {
      this.#logged.add(once);
      if (this.#logged.size > AUTO_CONTINUES_MAX * 4) this.#logged.delete(this.#logged.values().next().value!);
      this.#options.log?.auto({ sessionId, key, outcome: 'skipped', reason, ...(verdict === undefined ? {} : { verdict }) });
    }
    if (!final) return;
    this.#pending.delete(id);
    this.#mark(sessionId, key, 'skipped');
  }

  #mark(sessionId: string, key: string, how: How): void {
    this.#handled.set(handledKey(sessionId, key), { how, at: this.#now() });
    this.#trim(this.#handled);
    this.#write();
    this.#changed();
  }

  #trim(map: Map<string, { at: number }>): void {
    while (map.size > AUTO_CONTINUES_MAX) {
      let oldest: string | undefined;
      let at = Infinity;
      for (const [id, entry] of map) if (entry.at < at) [oldest, at] = [id, entry.at];
      if (oldest === undefined) break;
      map.delete(oldest);
    }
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

  /** Merges the file's state into memory: what another pitwall on this home marked counts here too (M3). */
  #sync(): void {
    if (this.#file === undefined) return;
    const read = readAutoContinues(this.#file);
    let changed = false;
    for (const [id, entry] of read.handled) {
      const mine = this.#handled.get(id);
      if (mine === undefined || (mine.at < entry.at && mine.how !== entry.how)) {
        this.#handled.set(id, entry);
        changed = true;
      }
    }
    for (const [id, entry] of read.streaks) {
      const mine = this.#streaks.get(id);
      if (mine === undefined || mine.at < entry.at) this.#streaks.set(id, entry);
    }
    const day = new Set(this.#day);
    for (const at of read.day) if (!day.has(at)) this.#day.push(at);
    this.#day.sort((a, b) => a - b);
    this.#trim(this.#handled);
    this.#trim(this.#streaks);
    if (changed) this.#changed();
  }

  #write(): void {
    if (this.#file === undefined || this.#home === undefined) return;
    this.#sync();
    const now = this.#now();
    this.#day = this.#day.filter((at) => now - at < DAY_MS).slice(-AUTO_CONTINUES_MAX);
    const temporary = `${this.#file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      ensureLaunchDir(this.#home);
      const body = { v: 1, handled: Object.fromEntries(this.#handled), streaks: Object.fromEntries(this.#streaks), day: this.#day };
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

/** `source`'s snapshots with each session's AutoContinueNote, for the hand-off cards and the toast. */
export function createAutoContinueView(source: Pick<SnapshotView, 'latest' | 'subscribe'>, trigger: AutoContinue): SnapshotView {
  return createDecoratedView(source, {
    decorate: (snapshot) => trigger.decorate(snapshot),
    version: () => trigger.version(),
    subscribe: (listener) => trigger.subscribe(listener),
  });
}
