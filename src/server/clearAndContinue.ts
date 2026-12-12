// Clear and continue (W168, spike 014): a hand-off from a background job, carried on in the same job.
// pitwall types `/clear` into the job through its own `claude attach` PTY, waits until `claude agents
// --json` lists the job with a new session id, then types the hand-off's prompt as a bracketed paste, so
// a multi-line prompt arrives as one message. The job, its name and its PRs are kept. Nothing runs
// until you click Clear and continue on the card.
//
//   POST clearAndContinuePath(id)   body: { key } as JSON, the proposal the card showed
//                                   answers: ClearAndContinueResult
//     200  { ok: true, sessionId }: the job's new session id; the prompt was typed
//     200  { ok: true, started }: W238, the job is pinned to a worktree, so nothing was typed into it and a
//          new background session started in the folder it started in, with the prompt (startInStartFolder());
//          the hand-off is settled as started under that session's name, and the old job is left running
//     400, 404, 503  from resolveSession(); 400 also when the body isn't { key }
//     409  it isn't a hand-off from a running background job now, the text isn't one pitwall types,
//          or the job changed under it (it vanished, started working, or stopped listing a worker); for
//          W238 also: the hand-off already started a new session, the job's worktree pin isn't the one the
//          card was drawn from (either way), or the folder it started in fails spawn's checks
//     413, 415  as the spin-off check's
//     429  another Clear and continue is running, or (W238) spawn's limit
//     502  claude couldn't be run, or `claude agents --json` failed
//     504  the PTY wasn't ready, or the job didn't list a new session id in time. The prompt was
//          not typed; `/clear` may have run. For W238, `claude --bg` timed out; a 502 or 504 after which
//          the new session may have started settles the hand-off as started all the same
//   POST continuedPath(id)          body: { shortId }   answers: ContinuedResult
//     the page tells pitwall which session it just started from a hand-off card's Start, so the lineage
//     log gets a `continue` line (LineageStore.expectContinue()). Only a short id this pitwall started
//     a moment ago is taken.
//
// What is typed is the card's own prompt, from the snapshot, never the request's: refused when it
// starts with `/` or `!` (a slash command or a shell line in Claude Code's input), or has a control,
// zero-width, bidi or other invisible character (hiddenCharacter(), W163's rule, so the paste's own end
// marker, which starts with ESC, can't be in it), or is blank or over SPAWN_PROMPT_MAX. The PTY is this
// server's own, for the job clicked, one at a time, and killed afterwards on every path. It's never
// opened for a job that has no worker (attaching would restart it) or is working or at a dialog (the
// input would go to a turn or the dialog, not the prompt), and the typing stops, without the prompt, at
// the first thing that isn't as expected.
//
// A blocked job is typed into only when it waits on your reply (W254, spike 025): a turn that ended by
// asking you something, as most hand-offs do. Both must say so, read again before every keystroke group:
// the listing (blocked, idle, no waitingFor: listingWaitsOnReply()) and the job's state.json, through the
// jobs adapter (readReplyWait(): 'reply'). A permission prompt or another dialog, a running task, or a
// file that can't be read refuses. Bracketed paste is no help here: spike 025 saw it on at a dialog too.
//
// A done and idle job is typed into only when its state.json says no task runs or is queued (W232's
// review): Claude Code lists a job whose turn ended as idle while a Monitor still runs, and the Monitor can
// start a turn while pitwall types. The rule is clearVerdict() in src/shared/handoff.ts, which the index
// also puts on the snapshot for the hand-off's card. W262 lets Monitors alone through once the turn has
// ended (Claude Code lists that job done or blocked, and busy): the Monitor keeps running across the /clear,
// and if its event starts a turn while pitwall types, the per-key checks below stop before the next key.
//
// The job's input box is emptied first (W260): every `claude attach` client on a job shares one input box
// (W217's spike), so a draft left in it, from pitwall's Terminal tab or any terminal attached to the job,
// would sit in front of `/clear` and the job would get `<draft>/clear` as one line. One Ctrl+C empties the
// whole input on Claude Code 2.1.345, one line or many and wherever the cursor is, and on an empty prompt
// only arms "ctrl+c again to detach" (W260's spike). A second Ctrl+C from any client on the job within
// the window (it detached at 500 ms apart and not at 800 ms) detaches the one that pressed it into Claude
// Code's agent view, where typed text would go to other sessions, so pitwall presses it once and waits
// past that window.
//
// Before every keystroke group pitwall reads the job again, and then, in the same tick as the write, its
// own PTY (W260's review): the output must have been quiet for quietMs (a new turn paints within about
// 25 ms), or pitwall waits for quiet and reads everything again; the newest terminal title must not be a
// working spinner (isWorkingTitle()) or the agent view's (isAgentViewTitle(), W258's check); and the PTY
// must not have left the job's screen since it was ready (the alternate screen ended, or Claude Code's
// detach marker), which also covers a detach that shows a folder-trust prompt and sets no title.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AgentRow, AgentsSource } from '../index/agents.js';
import { isRecord } from '../index/guards.js';
import { readJobClearState, type JobClearState, type JobWorktree } from '../index/jobs.js';
import { isAgentViewTitle, isWorkingTitle } from '../shared/agentView.js';
import { clearVerdict, isOwnHandoff, listingWaitsOnReply, typedPromptProblem } from '../shared/handoff.js';
import {
  clearAndContinuePath,
  continuedPath,
  type ClearAndContinueResult,
  type ContinuedResult,
  type IndexSnapshot,
  type NewSessionStarted,
  type SessionSummary,
  type SpinOff,
  type WorktreePin,
} from '../shared/protocol.js';
import { childEnvironment } from './command.js';
import { LOOKUP_ERRORS, validateSpawnRequest, type SpawnRunner } from './actions.js';
import type { LineageStore } from './lineage.js';
import type { PtyProcess, PtySpawner } from './pty.js';
import type { RecentSpawns } from './recentSpawns.js';
import type { SpinOffStore } from './spinOffs.js';
import { resolveSession } from './sessions.js';

/** Waits and limits, in milliseconds. The defaults are spike 014's measurements, with room. */
export interface ClearTimings {
  /** Attach output must have been quiet this long before anything is typed (spike 014: 0.75 s). */
  quietMs: number;
  /** The most to wait for that. */
  readyMaxMs: number;
  /** Between typing `/clear` and Enter, and between the paste and Enter (spike 014: 300 ms). */
  enterGapMs: number;
  /** The most to wait for the new session id (spike 014: 1.6 s). */
  clearMaxMs: number;
  /** Between two reads of `claude agents --json`. */
  pollMs: number;
  /** Between the new session id and the paste (spike 014: 500 ms). */
  settleMs: number;
  /** After Enter, before the PTY is closed, so the prompt has gone in. */
  afterPromptMs: number;
  /**
   * After the Ctrl+C that empties the input, before anything else is typed (W260's spike: a second Ctrl+C
   * from any client detached at 500 ms apart and not at 800 ms; two Escs opened rewind at 700 ms and not at 1 s).
   */
  emptyWaitMs: number;
}

export const CLEAR_TIMINGS: ClearTimings = {
  quietMs: 1000,
  readyMaxMs: 15_000,
  enterGapMs: 300,
  clearMaxMs: 30_000,
  pollMs: 250,
  settleMs: 500,
  afterPromptMs: 1500,
  emptyWaitMs: 1500,
};

/** Terminal sizes for the PTY: the attach socket's own range, a plain size. */
const COLS = 120;
const ROWS = 40;
/** How long the PTY has to exit after SIGHUP before it gets SIGKILL, as attach.ts has it. */
const KILL_GRACE_MS = 3000;
/** A short id `claude attach` can take as one argument. */
const SAFE_SHORT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Bracketed paste on: the terminal program asks for it with this escape sequence. */
const BRACKETED_PASTE_ON = '\u001b[?2004h';
const PASTE_START = '\u001b[200~';
const PASTE_END = '\u001b[201~';
/** Ctrl+C: empties the job's whole input box (W260). Sent once per run, never twice: a second detaches. */
export const EMPTY_INPUT = '\u0003';
/** The longest unfinished title sequence carried from one chunk of output to the next. */
const TITLE_CARRY_MAX = 1024;
/**
 * The PTY has left the job's screen (W260's review): the alternate screen ended, which `claude attach` does
 * on a detach, or Claude Code's own detach marker, an APC sequence.
 */
const LEFT_MARKERS = ['\u001b[?1049l', '\u001b_cc-detach-msg;'];
const LEFT_TAIL = Math.max(...LEFT_MARKERS.map((marker) => marker.length)) - 1;

/**
 * The terminal titles (OSC 0 and 2) set in `data`, read on from `carry`, the unfinished end of the chunk
 * before; returns the carry for the next chunk. A sequence longer than TITLE_CARRY_MAX is dropped.
 */
export function readTitles(carry: string, data: string): { titles: string[]; carry: string } {
  const joined = carry + data;
  const titles: string[] = [];
  let end = 0;
  for (const match of joined.matchAll(/\u001b\][02];([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g)) {
    titles.push(match[1]!);
    end = match.index + match[0].length;
  }
  const rest = joined.slice(end);
  // A title whose rest is in the next chunk: from its last start, with no terminator yet, or only the ESC of
  // its ESC `\` (W260's review). Otherwise the end may be the start of one: ESC, ESC ], ESC ]0 or ESC ]2.
  const start = Math.max(rest.lastIndexOf('\u001b]0;'), rest.lastIndexOf('\u001b]2;'));
  const open = start === -1 ? '' : rest.slice(start);
  const unfinished = /^\u001b\][02];[^\u0007\u001b]*\u001b?$/.test(open) ? open : (/\u001b(?:\][02]?)?$/.exec(rest)?.[0] ?? '');
  return { titles, carry: unfinished.length <= TITLE_CARRY_MAX ? unfinished : '' };
}

/** The job a Clear and continue is for, from the snapshot's summary of the session that proposed it. */
export interface ClearJob {
  sessionId: string;
  shortId: string;
  cwd: string;
}

export type ClearOutcome =
  | { ok: true; sessionId: string; started?: undefined }
  /** W238: the job is pinned to a worktree, so a new session started in the folder it started in; nothing was typed. */
  | { ok: true; started: NewSessionStarted; sessionId?: undefined }
  | { ok: false; status: 409 | 429 | 502 | 504; error: string; typed?: true };

/**
 * What startInFolder() answers: the session it started, or why not, and whether a session may have started
 * all the same. Nothing is typed into the job either way.
 */
export type StartInFolderOutcome = { ok: true; started: NewSessionStarted } | { ok: false; status: 409 | 429 | 502 | 504; error: string; mayHaveStarted?: true };

/** How a run may end (W238). */
export interface RunOptions {
  /**
   * Present only for a person's click: a job pinned to a worktree then carries on in a new session in the
   * folder it started in, and this is told the session, inside the run's hold, before the next run can
   * start. Without it a pinned job is refused (the automatic continue, W217, passes none). Told `undefined`
   * when the start failed in a way that may still have started a session (a `claude --bg` timeout, a
   * signal, no id reported: the security review's L2), so the hand-off is settled and not started twice.
   */
  newSession?: (started: NewSessionStarted | undefined) => void;
  /**
   * The pin the card was drawn from (the snapshot's `worktreePin`, `null` for none), for a click: the card
   * says which of the two a click does, so a job whose pin differs now, either way, is refused with nothing
   * done (the security review's L1, as W218's `leadName` check). Undefined skips the check.
   */
  expectPin?: WorktreePin | null;
}

/** Said when the job's pin isn't the one the card showed (the security review's L1). */
export const PIN_CHANGED = 'The job’s worktree changed since the card was drawn. Look again before continuing.';

/** Whether two pins are the same: both none, or the same worktree and start folder. */
function samePin(a: JobWorktree | WorktreePin | null | undefined, b: JobWorktree | WorktreePin | null | undefined): boolean {
  if (a === undefined || a === null || b === undefined || b === null) return (a ?? null) === (b ?? null);
  return a.path === b.path && a.startedIn === b.startedIn;
}

/** Said when a pinned job's continue has no click behind it. */
export const PINNED_NO_CLICK = 'This job is pinned to a worktree, so pitwall carries it on only in a new session, and only on your click. Nothing was typed.';

export interface ClearAndContinueOptions {
  spawnPty: PtySpawner;
  claudeBin?: string;
  env?: NodeJS.ProcessEnv;
  /** The server's token, which childEnvironment() scrubs out of the PTY's environment. */
  token: string;
  /** `claude agents --json --all`, as attach.ts re-reads it. */
  agents: Pick<AgentsSource, 'list'>;
  /** Where the clear is recorded (W167): the same store the listing's diff writes. */
  lineage?: Pick<LineageStore, 'record'>;
  /**
   * What a blocked job waits on (W254) and whether a task runs (W232), from one read of its state.json.
   * Default readJobClearState() on Claude Code's jobs folder.
   */
  jobState?: (shortId: string, sessionId: string) => Promise<JobClearState>;
  timings?: Partial<ClearTimings>;
  /**
   * W238: starts a new background session in `startedIn`, the folder a job pinned to a worktree started in,
   * with `prompt`, under spawn's checks and limits (src/server/server.ts gives it the spawn runner). Without
   * it, a pinned job is refused.
   */
  startInFolder?: (job: ClearJob, startedIn: string, prompt: string) => Promise<StartInFolderOutcome>;
  /** Tests pass a fake clock and sleep. Defaults: Date.now and setTimeout. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ClearAndContinue {
  run(job: ClearJob, prompt: string, how?: RunOptions): Promise<ClearOutcome>;
  /** Server shutdown: a run in flight types nothing further and kills its PTY; later runs are refused. */
  close(): Promise<void>;
}

export { typedPromptProblem };

export function createClearAndContinue(options: ClearAndContinueOptions): ClearAndContinue {
  const timings: ClearTimings = { ...CLEAR_TIMINGS, ...options.timings };
  const claudeBin = options.claudeBin ?? 'claude';
  const jobState = options.jobState ?? ((shortId: string, sessionId: string) => readJobClearState(shortId, sessionId));
  const now = options.now ?? Date.now;
  const baseSleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** A sleep that ends early on close() and then stops the run. */
  const sleep = async (ms: number): Promise<void> => {
    if (aborted) throw new Aborted(ABORTED);
    await Promise.race([baseSleep(ms), new Promise<void>((resolve) => (wake = resolve))]);
    if (aborted) throw new Aborted(ABORTED);
  };
  // One at a time, server-wide: each holds a PTY and a job's input.
  let running = false;
  // Server shutdown (F4): set by close(), which also wakes any sleep and kills the PTY of a run in flight.
  let aborted = false;
  let wake: (() => void) | undefined;
  let killNow: (() => void) | undefined;
  let current: Promise<unknown> | undefined;
  const ABORTED = 'pitwall is closing, so Clear and continue stopped.';
  class Aborted extends Error {}

  /** What has gone into the job so far, said at the end of an error. Only these two leave `typed` unset. */
  const NOTHING_TYPED = 'Nothing was typed.';
  const ONLY_EMPTIED = 'pitwall had emptied the job’s input box with Ctrl+C and typed nothing else.';
  const fail = (status: 409 | 429 | 502 | 504, error: string, typed?: true): ClearOutcome => ({ ok: false, status, error, ...(typed === true ? { typed } : {}) });
  /** Said when the check right after pitwall's Ctrl+C finds a turn or a dialog (W260's review). */
  const INTERRUPTED = 'pitwall’s Ctrl+C may have interrupted a turn that had just started: check the job.';

  /**
   * How far a run has got, for its errors: `typed` says what has gone into the job, `left` says it instead
   * when pitwall's PTY has left the job's screen and the last keys may have gone there, not to the job.
   */
  interface Stage {
    typed: string;
    hasTyped: boolean;
    left?: string;
    /** Before any key: a moved session id means the card is out of date. */
    before?: true;
    /** Right after the Ctrl+C: a turn or a dialog found now may be one the Ctrl+C interrupted. */
    afterEmpty?: true;
  }
  const START: Stage = { typed: NOTHING_TYPED, hasTyped: false, before: true };
  const EMPTIED: Stage = { typed: ONLY_EMPTIED, hasTyped: false, afterEmpty: true };
  const CLEAR_TYPED: Stage = {
    typed: '“/clear” was typed but not run: check the job’s input box.',
    hasTyped: true,
    left: '“/clear” was typed without Enter, maybe into that screen and not the job: check the job’s input box.',
  };
  const CLEARED: Stage = { typed: '/clear ran; the prompt was not typed.', hasTyped: true };
  const PASTED: Stage = {
    typed: 'The prompt was pasted but not sent: check the job’s input box.',
    hasTyped: true,
    left: 'The prompt was pasted, maybe into that screen and not the job, and not sent: check the job’s input box.',
  };
  const refusal = (stage: Stage, why: string, status: 409 | 502 | 504 = 409): ClearOutcome => fail(status, `${why} ${stage.typed}`, stage.hasTyped ? true : undefined);

  /** The job's row in a fresh listing, or why not. */
  const readRow = async (job: ClearJob): Promise<{ row: AgentRow } | { gone: true } | { error: string }> => {
    const listing = await options.agents.list();
    if (!listing.ok) return { error: 'pitwall couldn’t read claude agents --json.' };
    const rows = listing.rows.filter((row) => row.kind === 'background' && row.shortId === job.shortId);
    return rows.length === 1 ? { row: rows[0]! } : { gone: true };
  };

  /**
   * Why pitwall won't type into `row` now, or undefined when it may: clearVerdict(), from the listing row and
   * one fresh read of the job's state.json. An allowlist: done and idle, or blocked waiting on its reply
   * (W254), and either way no task running or queued (W232) but Monitors once the turn has ended (W262). A missing or unknown state, a turn, a dialog,
   * a task, a file that can't be read and a failed job all refuse.
   */
  const readState = (shortId: string, sessionId: string): Promise<JobClearState> =>
    jobState(shortId, sessionId).catch((): JobClearState => ({ replyWait: 'unknown', inFlight: 'unknown' }));
  const notTypeable = (row: AgentRow, read: JobClearState): { why: string; turn: boolean } | undefined => {
    const verdict = clearVerdict({ state: row.state, status: row.status, waitingFor: row.waitingFor, ...read });
    const no = (why: string, turn = false) => ({ why, turn });
    switch (verdict) {
      case 'ok':
        return undefined;
      case 'working':
        return no('The job is still working,', true);
      case 'tasks':
        // Listed working: a turn may have started, maybe one pitwall's Ctrl+C interrupted (W262).
        return no(row.state === 'blocked' ? 'The job is waiting for you but still running a task that could start a turn,' : 'The job still runs a task, such as a Monitor, that could start a turn,', row.state === 'working');
      case 'dialog':
        return no('The job is waiting for you at a prompt or dialog, not its input box,', true);
      case 'unconfirmed':
        if (listingWaitsOnReply(row)) return no('The job is waiting for you, but pitwall couldn’t confirm it’s at its input box and not a dialog,');
        return no(row.state === 'done' ? 'pitwall couldn’t confirm from the job’s state.json that no task is running,' : `The job is waiting for you (${row.status ?? 'no status'}),`);
      case 'not-idle':
        return no(`The job is not idle (${row.state ?? 'no state'}, ${row.status ?? 'no status'}),`);
    }
  };

  /**
   * The job's row if it is still the idle job pitwall means to type into: the single background row
   * with this short id, the expected session id, a worker, and notTypeable() says nothing against it.
   * `stage` says in the error what has gone in so far.
   */
  const idleRow = async (job: ClearJob, sessionId: string, stage: Stage): Promise<{ row: AgentRow; worktree?: JobWorktree } | { outcome: ClearOutcome }> => {
    const read = await readRow(job);
    const refuse = (why: string): { outcome: ClearOutcome } => ({ outcome: refusal(stage, why) });
    if ('error' in read) return { outcome: refusal(stage, read.error, 502) };
    if ('gone' in read) return refuse('The job isn’t listed any more.');
    const row = read.row;
    if (row.sessionId !== sessionId) return refuse(stage.before ? 'That job has moved on to another session since the card was drawn. Read its new state first.' : 'The job’s session id isn’t the one pitwall expected.');
    if (row.pid === undefined) return refuse('The job has no running process, and attaching to it would restart it.');
    const state = await readState(job.shortId, sessionId);
    const no = notTypeable(row, state);
    if (no !== undefined) return refuse(`${no.why} so pitwall stopped before the next keystroke.${no.turn && stage.afterEmpty ? ` ${INTERRUPTED}` : ''}`);
    return state.worktree === undefined ? { row } : { row, worktree: state.worktree };
  };

  const run = async (job: ClearJob, prompt: string, how: RunOptions = {}): Promise<ClearOutcome> => {
    const problem = typedPromptProblem(prompt);
    if (problem !== undefined) return fail(409, problem);
    if (!SAFE_SHORT_ID.test(job.shortId)) return fail(409, 'This session has no id that claude attach can use.');
    if (aborted) return fail(409, ABORTED);
    if (running) return fail(429, 'Another Clear and continue is running. Try again in a moment.');
    running = true;
    let pty: PtyProcess | undefined;
    let exited = false;
    let killTimer: NodeJS.Timeout | undefined;
    try {
      // 1. The job as it is now: a worker, and not in a turn or waiting on a dialog.
      const first = await idleRow(job, job.sessionId, START);
      if ('outcome' in first) return first.outcome;
      const before = first.row;

      // The security review's L1: the click is for what the card showed, pinned or not, so a pin that differs
      // now, either way, stops here before anything is started or typed.
      if (how.expectPin !== undefined && !samePin(first.worktree, how.expectPin)) return fail(409, `${PIN_CHANGED} ${NOTHING_TYPED}`);

      // W238: a job pinned to a worktree would stay there after /clear, so on a click it carries on in a new
      // session in the folder it started in, from this same read of its state.json, never the page's word.
      // Inside the one-at-a-time hold, so two clicks can't start two sessions.
      if (first.worktree !== undefined) {
        if (how.newSession === undefined || options.startInFolder === undefined) return fail(409, PINNED_NO_CLICK);
        const started = await options.startInFolder(job, first.worktree.startedIn, prompt);
        if (!started.ok) {
          // A session may have started (the security review's L2): settled anyway, so a second click can't
          // start a duplicate. The card's Start new session… is still there if nothing did.
          if (started.mayHaveStarted === true) how.newSession(undefined);
          return fail(started.status, `${started.error} ${NOTHING_TYPED}${started.mayHaveStarted === true ? ' pitwall won’t start it again from this card.' : ''}`);
        }
        how.newSession(started.started);
        return { ok: true, started: started.started };
      }

      // 2. The server's own PTY, for this job only.
      let lastData = now();
      let seen = false;
      let tail = '';
      let bracketed = false;
      let title = '';
      let titleCarry = '';
      // Set once the job is ready to type into; from then on, leaving its screen stops the run (W260's review).
      let watching = false;
      let left = false;
      let leftTail = '';
      try {
        const cwd = existsSync(before.cwd) ? before.cwd : homedir();
        pty = options.spawnPty(claudeBin, ['attach', job.shortId], {
          cols: COLS,
          rows: ROWS,
          cwd,
          env: { ...childEnvironment(options.env ?? process.env, options.token), FORCE_HYPERLINK: '1' },
          name: 'xterm-256color',
        });
      } catch (error) {
        return fail(502, `Couldn't start claude attach: ${(error as Error).message}`);
      }
      const started = pty;
      killNow = () => {
        try {
          started.kill();
        } catch {
          // Already gone.
        }
      };
      started.onData((data) => {
        seen = true;
        lastData = now();
        const joined = tail + data;
        if (joined.includes(BRACKETED_PASTE_ON)) bracketed = true;
        tail = joined.slice(-BRACKETED_PASTE_ON.length);
        const leaving = leftTail + data;
        if (watching && LEFT_MARKERS.some((marker) => leaving.includes(marker))) left = true;
        leftTail = leaving.slice(-LEFT_TAIL);
        const read = readTitles(titleCarry, data);
        titleCarry = read.carry;
        if (read.titles.length > 0) title = read.titles.at(-1)!;
      });
      /**
       * Why pitwall won't type now, from its own PTY: attach ended, it left the job's screen or shows the
       * agent view (W260), or the job's title says a turn runs (W260's review).
       */
      const ptyProblem = (stage: Stage): ClearOutcome | undefined => {
        if (exited) return refusal(stage, '`claude attach` ended before pitwall could type the next keystroke.');
        if (left || isAgentViewTitle(title)) {
          const said = stage.left ?? stage.typed;
          return fail(409, `pitwall’s terminal left the job’s screen for Claude Code’s list of sessions or another screen, which a second Ctrl+C from a terminal attached to the job does, so pitwall stopped. ${said}`, stage.hasTyped ? true : undefined);
        }
        if (isWorkingTitle(title)) {
          return refusal(stage, `The job’s terminal title says it is working (${[...title.trimStart()][0]}), so pitwall stopped before the next keystroke.${stage.afterEmpty ? ` ${INTERRUPTED}` : ''}`);
        }
        return undefined;
      };
      started.onExit(() => {
        exited = true;
      });
      /**
       * Types `keys` once the job is still typeable (idleRow()), its PTY still on the job's screen
       * (ptyProblem()) and the output quiet for quietMs. The quiet is checked again after the reads, in the
       * same tick as the write, so output that arrived during them (a turn starting) sends it back to
       * waiting and reading again (W260's review).
       */
      const typeWhenQuiet = async (keys: string, sessionId: string, stage: Stage): Promise<ClearOutcome | undefined> => {
        const quietBy = now() + timings.readyMaxMs;
        for (;;) {
          while (now() - lastData < timings.quietMs) {
            const problem = ptyProblem(stage);
            if (problem !== undefined) return problem;
            if (now() >= quietBy) return refusal(stage, 'The job’s terminal didn’t go quiet in time for pitwall to type the next keystroke.', 504);
            await sleep(timings.pollMs);
          }
          const check = await idleRow(job, sessionId, stage);
          if ('outcome' in check) return check.outcome;
          const problem = ptyProblem(stage);
          if (problem !== undefined) return problem;
          if (now() - lastData >= timings.quietMs) {
            started.write(keys);
            return undefined;
          }
        }
      };

      // 3. Ready to type: the output has been quiet, and the job's input takes a bracketed paste.
      const readyBy = now() + timings.readyMaxMs;
      while (!(seen && now() - lastData >= timings.quietMs)) {
        if (exited) return fail(409, '`claude attach` ended before pitwall could type. Nothing was typed.');
        if (now() >= readyBy) return fail(504, 'The job didn’t settle in time for pitwall to type into it. Nothing was typed.');
        await sleep(timings.pollMs);
      }
      if (exited) return fail(409, '`claude attach` ended before pitwall could type. Nothing was typed.');
      if (!bracketed) return fail(409, 'The job’s terminal didn’t turn on bracketed paste, so pitwall can’t type a multi-line prompt as one message. Nothing was typed.');
      watching = true;

      // 4. Empty the input box (W260): one Ctrl+C, then a wait past the window in which a second Ctrl+C,
      // from any client on the job, would detach this one. The job is read again before it, as before
      // every keystroke group, so a job that started a turn meanwhile isn't interrupted.
      const notEmptied = await typeWhenQuiet(EMPTY_INPUT, job.sessionId, START);
      if (notEmptied !== undefined) return notEmptied;
      await sleep(timings.emptyWaitMs);

      // 5. /clear, then Enter as its own write. The job is read again before each keystroke group, so a
      // job that turned to a dialog meanwhile gets no Enter (a dialog's default is Yes).
      const notClear = await typeWhenQuiet('/clear', job.sessionId, EMPTIED);
      if (notClear !== undefined) return notClear;
      await sleep(timings.enterGapMs);
      const notEnter = await typeWhenQuiet('\r', job.sessionId, CLEAR_TYPED);
      if (notEnter !== undefined) return notEnter;

      // 6. Wait for the same job to list a new session id, with a worker.
      const clearBy = now() + timings.clearMaxMs;
      let after: AgentRow | undefined;
      let misses = 0;
      while (after === undefined) {
        if (exited) return fail(409, '`claude attach` ended after /clear was typed, so the prompt was not typed. Check the job.');
        if (left || isAgentViewTitle(title)) return fail(409, 'pitwall’s terminal left the job’s screen after /clear and Enter were typed, so the prompt was not typed. Check whether /clear ran in the job.', true);
        if (now() >= clearBy) return fail(504, 'The job didn’t list a new session id in time, so the prompt was not typed. /clear may or may not have run: check the job.');
        await sleep(timings.pollMs);
        const next = await readRow(job);
        if ('error' in next) continue;
        if ('gone' in next) {
          // Two listings in a row, so one odd read doesn't end it.
          misses += 1;
          if (misses >= 2) return fail(409, 'The job disappeared from the list after /clear, so the prompt was not typed.');
          continue;
        }
        misses = 0;
        // Taken only when typeable too: a new id on a job that is working or at a dialog is read again, not typed into.
        if (next.row.sessionId !== job.sessionId && next.row.pid !== undefined && notTypeable(next.row, await readState(job.shortId, next.row.sessionId)) === undefined) after = next.row;
      }

      // 7. The prompt, bracketed, then Enter.
      await sleep(timings.settleMs);
      if (exited) return fail(409, '`claude attach` ended after /clear, so the prompt was not typed. The job has a new session; check it.');
      const newId = after.sessionId;
      const notPaste = await typeWhenQuiet(`${PASTE_START}${prompt}${PASTE_END}`, newId, CLEARED);
      if (notPaste !== undefined) return notPaste;
      await sleep(timings.enterGapMs);
      const notSent = await typeWhenQuiet('\r', newId, PASTED);
      if (notSent !== undefined) return notSent;
      await sleep(timings.afterPromptMs);

      // The listing already gave both ids; the live diff may have recorded the clear first, and then this adds nothing.
      options.lineage?.record({ from: job.sessionId, to: after.sessionId, how: 'clear', job: job.shortId, cwd: after.cwd });
      return { ok: true, sessionId: after.sessionId };
    } catch (error) {
      if (error instanceof Aborted) return fail(409, error.message);
      return fail(502, `Clear and continue stopped: ${(error as Error).message}`);
    } finally {
      // Closed on every path: SIGHUP detaches (the job keeps running, spike 014), SIGKILL if it lingers.
      if (pty !== undefined && !exited) {
        const closing = pty;
        try {
          closing.kill();
        } catch {
          // Already gone.
        }
        killTimer = setTimeout(() => {
          try {
            closing.kill('SIGKILL');
          } catch {
            // Already gone.
          }
        }, KILL_GRACE_MS);
        killTimer.unref();
        closing.onExit(() => clearTimeout(killTimer));
      }
      running = false;
      killNow = undefined;
    }
  };

  return {
    run: (job, prompt, how) => {
      const promise = run(job, prompt, how);
      current = promise;
      return promise;
    },
    async close() {
      aborted = true;
      wake?.();
      killNow?.();
      await current?.catch(() => undefined);
    },
  };
}

// --- A pinned job's continue (W238) ------------------------------------------------------------------

/**
 * The runner's startInFolder() for the server: a new background session in `startedIn` with the hand-off's
 * prompt, through spawn's own checks (validateSpawnRequest(): the folder must still be a directory under a
 * root, by its real path, with no control or bidi character; the prompt's rules) and spawn's runner, so its
 * limits, the defaults for sessions' model and effort (W119) and the plugin dir (W197) are a New session's.
 * No name, so Claude Code names it: the old job keeps running under its own.
 */
export function startInStartFolder(deps: { spawner: Pick<SpawnRunner, 'start'>; roots: () => readonly string[] | undefined }): NonNullable<ClearAndContinueOptions['startInFolder']> {
  return async (_job, startedIn, prompt) => {
    const roots = deps.roots();
    if (roots === undefined) return { ok: false, status: 409, error: 'pitwall hasn’t read its roots yet.' };
    const valid = await validateSpawnRequest({ cwd: startedIn, prompt }, roots);
    if (!valid.ok) return { ok: false, status: 409, error: `pitwall won’t start a session where this job started: ${valid.error}` };
    const outcome = await deps.spawner.start(valid.spawn);
    const result = outcome.result;
    if (!result.ok) {
      const status = outcome.status === 429 || outcome.status === 502 || outcome.status === 504 ? outcome.status : 409;
      return { ok: false, status, error: result.error, ...(outcome.mayHaveStarted === true ? { mayHaveStarted: true as const } : {}) };
    }
    return { ok: true, started: { shortId: result.shortId, name: result.name, cwd: valid.spawn.cwd } };
  };
}

// --- The routes ------------------------------------------------------------------------------------

/** The most a request's body can be: `{ "key": "<16 hex>" }` or `{ "shortId": "<id>" }` with room to spare. */
export const CLEAR_BODY_MAX_BYTES = 256;

const KEY = /^[0-9a-f]{16}$/;
const JOB_ID = /^[0-9a-f]{8}$/;

const CLEAR_ROUTE = decodeURIComponent(clearAndContinuePath(':sessionId'));
const CONTINUED_ROUTE = decodeURIComponent(continuedPath(':sessionId'));

export interface ClearRouteSources {
  snapshots: { latest(): IndexSnapshot | undefined };
  runner: ClearAndContinue;
  /** The short ids this pitwall started a moment ago (actions.ts). */
  spawned?: Pick<RecentSpawns, 'has'>;
  lineage?: Pick<LineageStore, 'expectContinue'>;
  /**
   * W210: the session's hand-off from its recap, worked out again now from the recap and the transcript's
   * newest assistant message (RecapEngine.handoffOf()). A proposal with source 'recap' is typed only
   * when this gives the same key and prompt, so a message that has changed since the snapshot was
   * drawn is refused. Without it, no recap-sourced proposal is typed.
   */
  recapHandoff?: (session: SessionSummary) => SpinOff | undefined;
  /** Told the session id of each click that passes the checks (W217 option A: a click resets the count in a row). */
  onClick?: (sessionId: string) => void;
  /**
   * W238: the settled hand-offs. A pinned job's continue settles its hand-off as started, with the new
   * session's name, so the card says so and a second click is refused rather than starting a second session.
   */
  spinOffs?: Pick<SpinOffStore, 'settle' | 'isStarted'>;
}

/** Why checkClearable() refused, as a fixed word for the diagnostics log (W217 option A). */
export type ClearRefusal = 'none' | 'changed' | 'unreadable' | 'not-running' | 'not-own' | 'recap-changed';

/**
 * The checks Clear and continue makes on the snapshot's proposal before it types anything, the click's
 * and the automatic continue's alike (W217 option A): `key` is the session's proposal now, a readable one,
 * from a running background job, its own hand-off (`Continues session <its id>.`), and a recap-quoted
 * one (W210) is worked out again now and matches. The runner then checks the job again from fresh reads.
 */
export function checkClearable(
  session: SessionSummary,
  key: string,
  recapHandoff: ((session: SessionSummary) => SpinOff | undefined) | undefined,
): { ok: true; job: ClearJob; prompt: string } | { ok: false; error: string; reason: ClearRefusal } {
  const proposal = session.spinOff;
  if (proposal === undefined) return { ok: false, reason: 'none', error: 'That session doesn’t propose a new session now.' };
  if (proposal.key !== key) return { ok: false, reason: 'changed', error: 'That session has proposed something else since. Read its new proposal first.' };
  if (proposal.kind !== 'proposal') return { ok: false, reason: 'unreadable', error: proposal.problem };
  // From the resolved summary, never the route parameter.
  if (session.kind !== 'background' || session.shortId === undefined || session.ended === true || session.stale) {
    return { ok: false, reason: 'not-running', error: 'Clear and continue is for a running background session. Start a new session instead.' };
  }
  if (!isOwnHandoff(session.sessionId, proposal)) {
    return { ok: false, reason: 'not-own', error: 'That proposal isn’t a hand-off from this session: its prompt doesn’t start with “Continues session” and this session’s id.' };
  }
  // A hand-off from the recap (W210) is worked out again, now, from the transcript: the text typed is the
  // server's own, word for word in the session's newest message as it is this moment, never the request's.
  if (proposal.source === 'recap') {
    const current = recapHandoff?.(session);
    if (current?.kind !== 'proposal' || current.key !== proposal.key || current.prompt !== proposal.prompt) {
      return { ok: false, reason: 'recap-changed', error: 'That session’s newest message has changed since the card was drawn. Read its new state first.' };
    }
  }
  return { ok: true, job: { sessionId: session.sessionId, shortId: session.shortId, cwd: session.cwd }, prompt: proposal.prompt };
}

export function registerClearAndContinue(app: Hono, sources: ClearRouteSources): void {
  const clearAnswer = (c: Context, result: ClearAndContinueResult, status: 200 | 400 | 404 | 409 | 413 | 415 | 429 | 502 | 503 | 504) => {
    c.header('Cache-Control', 'no-store');
    return c.json(result, status);
  };
  const continuedAnswer = (c: Context, result: ContinuedResult, status: 200 | 400 | 404 | 409 | 413 | 415 | 503) => {
    c.header('Cache-Control', 'no-store');
    return c.json(result, status);
  };
  const tooLarge = { onError: (c: Context) => c.json({ ok: false, error: 'The request is too large.' }, 413) };

  /** The JSON body as a record with exactly `field`, or why not. */
  const readBody = async (c: Context, field: string): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; error: string; status: 400 | 415 }> => {
    const type = c.req.header('content-type') ?? '';
    if (!/^application\/json\s*(;|$)/i.test(type)) return { ok: false, error: 'Send the request as application/json.', status: 415 };
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return { ok: false, error: "The body isn't valid JSON.", status: 400 };
    }
    if (!isRecord(body) || Object.keys(body).length !== 1 || typeof body[field] !== 'string') return { ok: false, error: `The body must be { ${field} }.`, status: 400 };
    return { ok: true, value: body };
  };

  app.post(CLEAR_ROUTE, bodyLimit({ maxSize: CLEAR_BODY_MAX_BYTES, onError: (c) => clearAnswer(c, { ok: false, error: 'The request is too large.' }, 413) }), async (c) => {
    const lookup = resolveSession(sources.snapshots, c.req.param('sessionId'));
    if (!lookup.ok) return clearAnswer(c, { ok: false, error: LOOKUP_ERRORS[lookup.status] }, lookup.status);
    const body = await readBody(c, 'key');
    if (!body.ok) return clearAnswer(c, { ok: false, error: body.error }, body.status);
    const key = body.value.key as string;
    if (!KEY.test(key)) return clearAnswer(c, { ok: false, error: 'The body must be { key }, the proposal’s key.' }, 400);
    const { session } = lookup;
    const checked = checkClearable(session, key, sources.recapHandoff);
    if (!checked.ok) return clearAnswer(c, { ok: false, error: checked.error }, 409);
    // W238: a pinned job's hand-off already carried on in a new session is never started twice. Checked in the
    // same tick as run() takes its hold, and settled inside that hold, so no second click gets between.
    if (sources.spinOffs?.isStarted(session.sessionId, key) === true || session.spinOff?.settled?.how === 'started') {
      return clearAnswer(c, { ok: false, error: 'That hand-off has already been started as a new session.' }, 409);
    }
    // A person's click: the thread's count of automatic continues in a row starts again (W217 option A).
    sources.onClick?.(session.sessionId);
    const outcome = await sources.runner.run(checked.job, checked.prompt, {
      // The security review's L1: the pin the card was drawn from, from the resolved snapshot, never the body.
      expectPin: session.worktreePin ?? null,
      // W238: a pinned job carried on in a new session in the folder it started in. The new job continues this
      // session in lineage once a listing names it, as a hand-off card's Start does (continuedPath()). With no
      // session (a start that may have worked, L2), settled as started with no name, and nothing to link.
      newSession: (started) => {
        sources.spinOffs?.settle(session.sessionId, key, 'started', started === undefined ? undefined : { name: started.name });
        if (started === undefined) return;
        if (sources.lineage?.expectContinue(started.shortId, session.sessionId) !== true) {
          console.warn(`pitwall: couldn't note ${started.shortId} as continuing ${session.sessionId}.`);
        }
      },
    });
    if (outcome.ok && outcome.started !== undefined) return clearAnswer(c, { ok: true, started: outcome.started }, 200);
    if (outcome.ok) return clearAnswer(c, { ok: true, sessionId: outcome.sessionId }, 200);
    return clearAnswer(c, { ok: false, error: outcome.error, ...(outcome.typed === true ? { typed: true as const } : {}) }, outcome.status);
  });

  app.post(CONTINUED_ROUTE, bodyLimit({ maxSize: CLEAR_BODY_MAX_BYTES, ...tooLarge }), async (c) => {
    const lookup = resolveSession(sources.snapshots, c.req.param('sessionId'));
    if (!lookup.ok) return continuedAnswer(c, { ok: false, error: LOOKUP_ERRORS[lookup.status] }, lookup.status);
    const body = await readBody(c, 'shortId');
    if (!body.ok) return continuedAnswer(c, { ok: false, error: body.error }, body.status);
    const shortId = body.value.shortId as string;
    if (!JOB_ID.test(shortId)) return continuedAnswer(c, { ok: false, error: 'The body must be { shortId }, a job’s short id.' }, 400);
    // Only for a session that proposes its own hand-off now, so the link can't name just any session.
    const proposed = lookup.session.spinOff;
    if (!isOwnHandoff(lookup.session.sessionId, proposed)) {
      return continuedAnswer(c, { ok: false, error: 'That session doesn’t propose a hand-off now, so pitwall won’t link a session to it.' }, 409);
    }
    // Only a session this pitwall started a moment ago, so the page can't link two sessions that merely exist.
    if (sources.spawned?.has(shortId) !== true || sources.lineage === undefined) {
      return continuedAnswer(c, { ok: false, error: 'pitwall didn’t start that session a moment ago, so it won’t link it.' }, 409);
    }
    if (!sources.lineage.expectContinue(shortId, lookup.session.sessionId)) {
      return continuedAnswer(c, { ok: false, error: 'pitwall couldn’t note that link.' }, 409);
    }
    return continuedAnswer(c, { ok: true }, 200);
  });
}
