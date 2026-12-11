// The automatic Clear and continue (W217 option A): when a background job's thread is set to `auto` and
// the job has handed off with its own `Continues session <id>.` block or W210's word-for-word quote,
// pitwall runs Clear and continue with no click, through the click's own checks (checkClearable()) and
// runner (W168, W232, W254, W260), on the server, so it works with no page open.
//
// For each proposal, once (its session id and key, "handled" from then on):
//
//   1. pitwall first sees it with the thread's mode `auto`, and waits AUTO_CONTINUE_DELAY_MS, so a person
//      watching can read the card and switch the thread to Ask. A switch during the wait stops it.
//   2. Then, on its next look (every AUTO_CONTINUE_POLL_MS), it reads again, in this order: the mode, through lineage lines pitwall
//      saw happen only (HandoffModeStore.effective() over LineageStore.observedBack(), the setting's
//      review, must-dos 1 and 2); the proposal not settled (W212); checkClearable(), the route's checks;
//      the snapshot's clearVerdict() is `ok`; and the cap. A verdict that isn't `ok` (a Monitor runs, a
//      turn runs, a dialog waits) or the runner busy with another clear waits for a later snapshot; any
//      other refusal ends it for that proposal.
//   3. The runner reads the job again before every keystroke group, as for a click.
//
// The cap: at most AUTO_CONTINUE_CAP automatic continues in a row per thread. The count is carried by the
// session id each continue moved the job to, so it belongs to that chain only, and starts again when a
// person steps in: a prompt or a message from pitwall's relay in that session (SessionSummary.attendedAt)
// more than AUTO_CONTINUE_GRACE_MS after the continue, since the continue's own typed prompt is one too,
// or a click of Clear and continue, whose new session has no count. At the cap the card stays, as for Ask.
//
// Kept across restarts in $PITWALL_HOME/auto-continues.json, 0600: the handled proposals and the counts,
// session ids, keys, times, outcomes and counts only, at most AUTO_CONTINUES_MAX of each, oldest dropped.
// A file over AUTO_CONTINUES_MAX_BYTES, not the user's, group- or world-writable, or not valid is read as
// empty. Why kept: a proposal skipped (switched to Ask, at the cap) would otherwise be typed after a
// restart, and a restart would reset the cap. A continued one can't be typed again anyway: its session
// id is gone from the listing once the job clears. Fails soft: a failed write keeps memory for the run.
//
// Every continue, failure and skip goes to the diagnostics log (W165) as an `auto` line: ids, keys and
// fixed words. A skip is written once per proposal and reason.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../index/guards.js';
import { isSessionUuid } from '../index/transcripts.js';
import { isOwnHandoff } from '../shared/handoff.js';
import type { AutoContinueNote, IndexSnapshot, SessionSummary, SpinOff } from '../shared/protocol.js';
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
/** How often the trigger reads the newest snapshot: the index polls every 5 s, so 2 s adds little wait. */
export const AUTO_CONTINUE_POLL_MS = 2_000;
/** A prompt this soon after an automatic continue is the continue's own, not a person's. */
export const AUTO_CONTINUE_GRACE_MS = 60_000;
export const AUTO_CONTINUES_FILE = 'auto-continues.json';
/** The most handled proposals, and counts, kept. */
export const AUTO_CONTINUES_MAX = 500;
/** A larger file isn't read: 1,000 entries take about 120 KiB. */
export const AUTO_CONTINUES_MAX_BYTES = 256 * 1024;
/** How long the page is told a session was continued automatically, for its toast. */
const CONTINUED_NOTE_MS = 60 * 60 * 1000;
const CONTINUED_NOTES_MAX = 50;

const HOWS = ['continued', 'failed', 'skipped', 'capped', 'clicked'] as const;
type How = (typeof HOWS)[number];
interface Handled {
  how: How;
  at: number;
}
interface Streak {
  n: number;
  at: number;
}

const KEY = /^[0-9a-f]{16}$/;
const handledKey = (sessionId: string, key: string) => `${sessionId}:${key}`;

/** The state in `file`, or empty when it's missing, too large, not ours or not valid. */
export function readAutoContinues(file: string): { handled: Map<string, Handled>; streaks: Map<string, Streak> } {
  const handled = new Map<string, Handled>();
  const streaks = new Map<string, Streak>();
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0 || stat.size > AUTO_CONTINUES_MAX_BYTES) return { handled, streaks };
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    const body: unknown = JSON.parse(buffer.subarray(0, read).toString('utf8'));
    if (!isRecord(body) || body.v !== 1 || !isRecord(body.handled) || !isRecord(body.streaks)) return { handled, streaks };
    const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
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
  } catch {
    // Missing, unreadable or not JSON: nothing handled.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return { handled, streaks };
}

export interface AutoContinueOptions {
  /** The snapshots the routes check against: the trigger reads the newest on each change. */
  snapshots: Pick<SnapshotView, 'latest'>;
  modes: Pick<HandoffModeStore, 'effective'>;
  lineage: Pick<LineageStore, 'observedBack'> | undefined;
  runner: Pick<ClearAndContinue, 'run'>;
  /** W210's re-check of a recap-quoted hand-off (RecapEngine.handoffOf()). Without it none is typed. */
  recapHandoff?: (session: SessionSummary) => SpinOff | undefined;
  log?: Pick<DiagnosticsLog, 'auto'>;
  /** pitwall's home. Without one, the state is held in memory only. */
  home?: string;
  delayMs?: number;
  cap?: number;
  now?: () => number;
  /** How often it looks. Default AUTO_CONTINUE_POLL_MS. */
  pollMs?: number;
}

export class AutoContinue {
  readonly #options: AutoContinueOptions;
  readonly #delay: number;
  readonly #cap: number;
  readonly #now: () => number;
  readonly #file: string | undefined;
  readonly #home: string | undefined;
  readonly #handled: Map<string, Handled>;
  readonly #streaks: Map<string, Streak>;
  /** Proposals waiting out the delay, or for a verdict: when each may go. */
  readonly #pending = new Map<string, number>();
  /** Skips already logged, `<handled key>:<reason>`, so a wait writes one line. */
  readonly #logged = new Set<string>();
  /** Sessions a continue moved a job to, for the page's toast. */
  readonly #continued = new Map<string, { from: string; at: number; inRow: number }>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  #running = false;
  #closed = false;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: AutoContinueOptions) {
    this.#options = options;
    this.#delay = options.delayMs ?? AUTO_CONTINUE_DELAY_MS;
    this.#cap = options.cap ?? AUTO_CONTINUE_CAP;
    this.#now = options.now ?? Date.now;
    this.#home = options.home === undefined ? undefined : path.resolve(options.home);
    this.#file = this.#home === undefined ? undefined : path.join(this.#home, AUTO_CONTINUES_FILE);
    const read = this.#file === undefined ? { handled: new Map(), streaks: new Map() } : readAutoContinues(this.#file);
    this.#handled = read.handled;
    this.#streaks = read.streaks;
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
  }

  /** A person clicked Clear and continue on `sessionId`'s proposal: the trigger leaves it to the click. */
  clicked(sessionId: string): void {
    const key = this.#options.snapshots.latest()?.groups.flatMap((group) => group.sessions).find((session) => session.sessionId === sessionId)?.spinOff?.key;
    if (key === undefined) return;
    this.#pending.delete(handledKey(sessionId, key));
    this.#mark(sessionId, key, 'clicked');
  }

  /** Looks at the newest snapshot: starts each new `auto` hand-off's wait, and runs those whose wait is over. */
  async check(): Promise<void> {
    if (this.#closed) return;
    const snapshot = this.#options.snapshots.latest();
    if (snapshot === undefined) return;
    const now = this.#now();
    const seen = new Set<string>();
    const due: SessionSummary[] = [];
    for (const session of snapshot.groups.flatMap((group) => group.sessions)) {
      const proposal = session.spinOff;
      if (session.kind !== 'background' || proposal === undefined || !isOwnHandoff(session.sessionId, proposal)) continue;
      const id = handledKey(session.sessionId, proposal.key);
      if (this.#handled.has(id)) continue;
      seen.add(id);
      const waiting = this.#pending.get(id);
      if (this.#mode(session) !== 'auto') {
        // `ask` and `off` do nothing at all; a switch during the wait ends it for this proposal.
        if (waiting !== undefined) this.#skip(session.sessionId, proposal.key, 'mode', true);
        continue;
      }
      if (waiting === undefined) {
        this.#pending.set(id, now + this.#delay);
        this.#changed();
      } else if (waiting <= now) due.push(session);
    }
    // A proposal that has gone (a newer message, the session left the list) is no longer waited on.
    for (const id of [...this.#pending.keys()]) {
      if (seen.has(id)) continue;
      this.#pending.delete(id);
      this.#changed();
    }
    // One at a time: the runner takes one Clear and continue at once, and each reads its own session again.
    for (const session of due) {
      if (this.#running || this.#closed) break;
      await this.#act(session);
    }
  }

  /** `snapshot` with each session's AutoContinueNote: its wait, its proposal held at the cap, or that it was continued. */
  decorate(snapshot: IndexSnapshot): IndexSnapshot {
    if (this.#pending.size === 0 && this.#continued.size === 0 && ![...this.#handled.values()].some((entry) => entry.how === 'capped')) return snapshot;
    const now = this.#now();
    let any = false;
    const groups = snapshot.groups.map((group) => {
      let changed = false;
      const sessions = group.sessions.map((session) => {
        const note = this.#noteOf(session, now);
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

  #noteOf(session: SessionSummary, now: number): AutoContinueNote | undefined {
    const key = session.spinOff?.key;
    if (key !== undefined) {
      const id = handledKey(session.sessionId, key);
      const waiting = this.#pending.get(id);
      if (waiting !== undefined) return { kind: 'waiting', key, at: new Date(Math.max(waiting, now)).toISOString() };
      if (this.#handled.get(id)?.how === 'capped') return { kind: 'held', key, cap: this.#cap };
    }
    const continued = this.#continued.get(session.sessionId);
    if (continued !== undefined && now - continued.at < CONTINUED_NOTE_MS) return { kind: 'continued', from: continued.from, at: new Date(continued.at).toISOString(), inRow: continued.inRow };
    return undefined;
  }

  /** The mode that applies to `session` now, through observed lineage lines only. */
  #mode(session: SessionSummary) {
    return this.#options.modes.effective(session.sessionId, this.#options.lineage);
  }

  async #act(session: SessionSummary): Promise<void> {
    const proposal = session.spinOff!;
    const { sessionId } = session;
    const id = handledKey(sessionId, proposal.key);
    // Read again at the moment it acts (must-do 2): the mode, then the route's checks.
    if (this.#mode(session) !== 'auto') return this.#skip(sessionId, proposal.key, 'mode', true);
    if (proposal.settled !== undefined) return this.#skip(sessionId, proposal.key, 'settled', true);
    const checked = checkClearable(session, proposal.key, this.#options.recapHandoff);
    if (!checked.ok) return this.#skip(sessionId, proposal.key, checked.reason, true);
    if (session.clearVerdict !== 'ok') return this.#skip(sessionId, proposal.key, 'verdict', false, session.clearVerdict);
    const streak = this.#streaks.get(sessionId);
    const attended = session.attendedAt === undefined ? Number.NaN : Date.parse(session.attendedAt);
    const inRow = streak !== undefined && !(attended > streak.at + AUTO_CONTINUE_GRACE_MS) ? streak.n : 0;
    if (inRow >= this.#cap) {
      this.#pending.delete(id);
      this.#mark(sessionId, proposal.key, 'capped');
      this.#options.log?.auto({ sessionId, key: proposal.key, outcome: 'skipped', reason: 'cap', inRow: this.#cap });
      return;
    }
    this.#running = true;
    try {
      const outcome = await this.#options.runner.run(checked.job, checked.prompt);
      if (outcome.ok) {
        this.#pending.delete(id);
        const at = this.#now();
        this.#streaks.set(outcome.sessionId, { n: inRow + 1, at });
        this.#trim(this.#streaks);
        this.#continued.set(outcome.sessionId, { from: sessionId, at, inRow: inRow + 1 });
        while (this.#continued.size > CONTINUED_NOTES_MAX) this.#continued.delete(this.#continued.keys().next().value!);
        this.#mark(sessionId, proposal.key, 'continued');
        this.#options.log?.auto({ sessionId, key: proposal.key, outcome: 'continued', to: outcome.sessionId, inRow: inRow + 1 });
      } else if (outcome.status === 429) {
        // Another Clear and continue runs: try again on a later snapshot.
        this.#skip(sessionId, proposal.key, 'busy', false);
      } else {
        // Never retried: `/clear` may have been typed, and a person should look.
        this.#pending.delete(id);
        this.#mark(sessionId, proposal.key, 'failed');
        this.#options.log?.auto({ sessionId, key: proposal.key, outcome: 'failed', status: outcome.status });
      }
    } finally {
      this.#running = false;
    }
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

  #write(): void {
    if (this.#file === undefined || this.#home === undefined) return;
    const temporary = `${this.#file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      ensureLaunchDir(this.#home);
      const body = { v: 1, handled: Object.fromEntries(this.#handled), streaks: Object.fromEntries(this.#streaks) };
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
