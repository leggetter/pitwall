// The recap engine (M5, W110; spike 010; W121): a short `claude -p` call per session that sums up
// why it was started and where it is now, and lists its to-dos in order, each with who it waits on,
// kept in memory and, since W132, on disk (store.ts), so a restart doesn't make them all again.
//
// Which sessions, and when:
//
//   automatically   a listed session whose process is running (`alive`), not ended or finished, with
//                   a readable transcript, once its turn has ended (the transcript's turn mark, as
//                   W69 reads it, SessionFacts.turnEnded; Claude Code's status when the transcript
//                   has none) and it's been idle since activity newer than its last recap's
//                   `throughAt`: RECAP_DEBOUNCE_MS for its first recap, RECAP_UPDATE_DEBOUNCE_MS for
//                   an update (W132), or RECAP_DONE_DEBOUNCE_MS (30 seconds) for either when it's a
//                   background job that has handed back, its state `done` (or `working` with its turn
//                   marked ended) with its process alive (jobDone(), W162, W225, W257), once its previous
//                   call (started, succeeded or not, or a refresh) is RECAP_DEBOUNCE_MS old, so at most one
//                   every 5 minutes (waitAfterTurn()). pitwall's own sessions
//                   (the relay, recap calls) are never listed, and sub-agents aren't sessions in the snapshot
//   for its PR      a listed session that has finished or ended, isn't stale, has a readable
//                   transcript and owns an open PR that needs you (prOwner(), prNeedsAttention(), as
//                   the page's Needs you counts it, W106), by the PR list start() is given (W128):
//                   a recap of its latest activity, so it says what's left while it sits in Needs
//                   you, and none again until its transcript changes. No turn check: none runs
//   once finished   a background job that finished in state `done` within the last 7 days (keepsOwnNeeds(),
//                   W252's review), with a readable transcript: as for its PR, a recap of its latest activity
//                   once, when it has none or its recap is older than that activity, so its row's Turn ended
//                   gives way to what the recap says; the done job's wait (waitAfterTurn()), so at most one
//                   call every 5 minutes; a failure waits for new activity. Older ones show Done, unrecapped
//   on demand       refresh(), for any listed session with a transcript, ended ones included
//
// At most two calls at a time. Each session is queued at most once: on-demand requests first, then
// automatic ones, each in the order they came, and automatic ones that come together newest
// activity first. RECAP_DAILY_BUDGET calls per local day, counted when a call starts: once it's
// spent, nothing automatic runs until midnight, and refresh() answers 'spent'. A call that fails
// isn't tried again automatically for the same activity for RETRY_AFTER_FAILURE_MS, and after
// PAUSE_AFTER_FAILURES failures in a row nothing automatic runs for a while, so a broken `claude`
// can't spend the day's budget.
//
// Kept recaps (W132, store.ts): each recap pitwall makes, and each `throughAt` moved on without a
// call, is written to `$PITWALL_HOME/recap-store/<session id>.json`, and they're loaded when the
// engine is made, so a session whose transcript hasn't moved past its recap's `throughAt` isn't
// recapped again after a restart, a finished one for its PR included. A kept recap is dropped when
// its session, listed in an earlier snapshot of this run, leaves a snapshot whose listing worked, and
// at load once it's older than RECAP_KEEP_MS. With `--no-recaps` there's no engine, so nothing is
// read or written.
//
// The call is an update (the previous recap and the turns since) when there's a previous recap and
// turns since it, else a first recap (src/recaps/input.ts). Activity with no turn the input shows,
// such as a tool's result, moves the recap's `throughAt` on without a call. Since W150 (the recap
// strip gives the picture) a first recap reads more of the transcript, up to PLAN_TURNS_CAP, and a
// previous recap without W150's goal, working on and plan, or a compaction summary newer than the
// previous recap's `throughAt`, makes the call a first recap, so the picture is read again. So does,
// since W172 (the plan is part of the recap), a previous recap that names a plan but has none of its
// items, one stored from W150 until W172 (prompt.ts lacksPlanItems()): it keeps showing the plan's
// line alone until the session's next activity, which recaps it from the start, so the list appears
// soon without a call of its own. Both calls also name the session's PRs from the PR list start() is given
// (input.ts sessionPrs()), which runs no gh of its own, and since W189 (recaps a cold reader can act
// on) the session's name, its group's label and your messages through it; a previous recap without
// W189's done makes the call a first recap too.
//
// A wait with an exit (W243): a session whose recap waits on someone else or CI gets no new turns
// while it waits, so nothing above would recap it again, and its "Waiting on someone else" stayed
// after the review it waited on came in. When its PRs' state (prsStateKey(): open, merged or closed,
// checks of yours, review decision, reviewers asked, never a title) changes from what its latest call
// saw, it's due an update with no new turns, which says so, gives the session's newest reply, which
// says what comes next (W243's review), and asks only for what the PRs change: what it waits on and
// its to-dos. One call per change, inside the day's budget.
//
// A steady title (W190): an update, or a first recap redone over a previous one (after a compaction,
// say), whose transcript holds none of your messages since the previous
// recap's `throughAt` keeps the previous title, whatever the model answered (keepsTitle()), so a
// message from another session, a task notification or the session's own turns can't move it. The
// prompt asks the model to keep it too, unless your messages moved the goal.
//
// The call runs from one fixed 0700 directory, `$PITWALL_HOME/recap`, with recapArgs() and
// recapEnvironment() (prompt.ts), no shell and a timeout, once `claude --version` says it's at
// least MIN_RECAP_CLAUDE_VERSION. While it runs, Claude Code lists it in `claude agents --json`
// and it binds a messaging socket (spike 010, finding 1), so isOwn() leaves it out of the index, as
// isRelay() does the relay: by its directory, its name and its pid.
//
// What the snapshot shows (decorate()): each session's recap (RecapSummary: what it waits on, its
// title, how many to-dos are yours and the first of them), its title from the recap, and Needs you's
// 'recap' reason (protocol.ts NeedsYou), with that first to-do for you, when the recap is current,
// says it's waiting on you, and no earlier reason holds; never for a working, stale or finished
// session, but for a job that finished `done` (W252), which keeps it.
// Before pitwall's first recap of a session, and while the day's budget is spent, Claude Code's own
// `away_summary` stands in for it (source 'claude-code'), which never sets Needs you.
//
// W123's plan status, a call of its own made when you asked, is gone since W172: the recap carries
// the plan's items and how it changed, from the same input on the same model.
import type { LeadResumes } from '../server/leadResumes.js';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Indexer, SessionFacts } from '../index/index.js';
import { runFile } from '../index/exec.js';
import { createRecapSourceReader, type RecapPrompt, type RecapSourceReader } from '../index/recapSources.js';
import { titleText } from '../index/transcripts.js';
import {
  RECAP_DAILY_BUDGET,
  RECAP_DEBOUNCE_MS,
  RECAP_DONE_DEBOUNCE_MS,
  RECAP_FIELD_MAX,
  RECAP_UPDATE_DEBOUNCE_MS,
  PLAN_TURNS_CAP,
  prNeedsAttention,
  prOwner,
  type IndexSnapshot,
  type PullRequestList,
  type PullRequestRef,
  type NeedsYou,
  type RecapHealth,
  type RecapSummary,
  type SessionRecap,
  type SessionSummary,
  type SpinOff,
  type WorkChoice,
} from '../shared/protocol.js';
import { pitwallHome } from '../server/launch.js';
import { modelRejectedMessage } from '../server/work.js';
import { checkClaudeVersion, prepareRelayDir } from '../server/relay.js';
import { recapHandoff } from './handoff.js';
import { keepsOwnNeeds } from '../shared/needsYou.js';
import { budgetFile, type BudgetStore } from './budget.js';
import { runRecapCall, spawnRecapChild, type CallOutcome, type RecapSpawner } from './call.js';
import { recapStoreDir, type RecapStore } from './store.js';
import { firstRecapInput, linkedRead, prListSure, prsStateKey, sessionPrs, TurnCollector, unlistedLinks, updateRecapInput, type PredecessorRecap, type RelayMessages, type SessionPrs } from './input.js';
import {
  MIN_RECAP_CLAUDE_VERSION,
  parseEnvelope,
  hasPicture,
  lacksPlanItems,
  leadTodo,
  readRecapAnswer,
  todoOf,
  RECAP_REFUSALS,
  type RecapRepair,
  plainField,
  RECAP_DIR_NAME,
  RECAP_NAME,
  recapArgs,
  recapEnvironment,
  type RecapAnswer,
} from './prompt.js';

/** What the engine reads from the index. */
export type RecapIndex = Pick<Indexer, 'latest' | 'subscribe' | 'conversation'>;

/** What the engine reads of your open PRs (src/prs, PrSource): for a finished session's recap (W128), and each input's PRs (W150). */
export interface RecapPrs {
  latest(): PullRequestList;
  subscribe(listener: (list: PullRequestList) => void): () => void;
}

/** refresh()'s answer, which the route turns into a status (src/server/recapRoutes.ts). */
export type RefreshResult =
  /** Queued, or already queued: the recap arrives in the snapshot. */
  | { kind: 'queued' }
  /** pitwall has no transcript of it to read. */
  | { kind: 'no-transcript' }
  /** The day's budget is spent: Retry-After is midnight. */
  | { kind: 'spent'; retryAfterSeconds: number }
  /** A call for it is already running. */
  | { kind: 'running'; retryAfterSeconds: number }
  | { kind: 'closed' };

export interface RecapEngine {
  /**
   * Starts scheduling from the index's snapshots, and from the PR list when given, which a finished
   * session's recap needs (W128). Once; the server calls it when it's listening.
   */
  start(index: RecapIndex, prs?: RecapPrs): void;
  /** The index's sessionFacts hook: what it read of each session's transcript on its latest poll. */
  observe(facts: ReadonlyMap<string, SessionFacts>): void;
  /**
   * True for a `claude agents` row that is a recap call: by its pid while it runs, by its directory,
   * or by its name when the row started under OWN_NAME_MS ago. For the index's `exclude`.
   */
  isOwn(row: { name: string; cwd: string; pid?: number | undefined; startedAt?: string | undefined }): boolean;
  /** Asks for a recap of `session` now (POST recapRefreshPath()). Never throws. */
  refresh(session: SessionSummary): RefreshResult;
  /** The session's recap as GET recapPath() answers it, or undefined when there's none. */
  recap(session: SessionSummary): SessionRecap | undefined;
  /**
   * The hand-off the session's recap quotes (W210), worked out now from the recap and the end of its
   * newest assistant message: the proposal decorate() would give it, or undefined. For the route that
   * types it (clearAndContinue.ts), which refuses a card whose message has changed since.
   */
  handoffOf(session: SessionSummary): SpinOff | undefined;
  /** `session` as the snapshot carries it: with its recap, its title from the recap and Needs you's 'recap' reason. The same object when there's no recap. */
  decorate(session: SessionSummary): SessionSummary;
  /** How recaps are doing today (IndexSnapshot.recaps). */
  health(): RecapHealth;
  /** Changes whenever decorate() or health() could answer differently for the same snapshot. */
  version(): number;
  /** Called when a recap lands, a call fails or the day turns. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /**
   * The PRs that sessions waiting on someone else link (W255): each one's strong links with a
   * number (input.ts unlistedLinks(), without a list), for the PR poller to read by number those its
   * fresh searches don't list. Not filtered against the previous poll's list, so a PR that drops out
   * of a search is read by number in the same poll. Empty before start() and with no PR list. Never throws.
   */
  linkedPrs(): PullRequestRef[];
  /** Stops scheduling, drops what's queued and stops running calls. Resolves within about 3 seconds. */
  close(): Promise<void>;
}

export interface RecapEngineOptions {
  /** Default 'claude'. */
  claudeBin?: string;
  /** Default RECAP_MODEL. */
  model?: string;
  /** The model and effort for each call, read as it starts (W119's WorkStore). Wins over `model`. */
  work?: () => WorkChoice;
  /** Default `$PITWALL_HOME/recap`, or `~/.pitwall/recap`. Created 0700, and nothing is written to it. */
  dir?: string;
  /** What the call's environment is made from, before recapEnvironment(). Default process.env, read at each call. */
  env?: NodeJS.ProcessEnv;
  spawn?: RecapSpawner;
  /** What `claude --version` prints. Default: runs it. Rejects when it can't. */
  claudeVersion?: () => Promise<string>;
  /** Default createRecapSourceReader(). */
  sources?: RecapSourceReader;
  /** Creates the directory if needed, checks it's safe, and returns its realpath. Throws when it isn't safe. */
  prepareDir?: (dir: string) => string;
  /** Milliseconds since the epoch. */
  now?: () => number;
  /** How long a session with no recap waits after its turn ends. Default RECAP_DEBOUNCE_MS. */
  debounceMs?: number;
  /** How long a session with a recap waits after its turn ends for an update. Default RECAP_UPDATE_DEBOUNCE_MS. */
  updateDebounceMs?: number;
  /** How long a background job that has handed back waits after its turn ends (W257). Default RECAP_DONE_DEBOUNCE_MS. */
  doneDebounceMs?: number;
  /** Default RECAP_DAILY_BUDGET. */
  budget?: number;
  /** Default 2. */
  maxConcurrent?: number;
  /** How long a call may run. Default 60 seconds; spike 010's took 3 to 7. */
  timeoutMs?: number;
  /**
   * pitwall's relay (D8): its name, and whether it sent a message, by the message's id. Its messages
   * are the user's own (finding 4), when the id says so.
   */
  relay?: RelayMessages;
  /** pitwall's record of the leads it resumed with a notice (W269's review, L1): such a prompt is labelled pitwall's. */
  leadResumes?: Pick<LeadResumes, 'matches'>;
  /** Where the day's count is kept. Default `recap-budget.json` beside `dir`, in pitwall's home (budget.ts). */
  budgetStore?: BudgetStore;
  /** Where recaps are kept across restarts (W132). Default `recap-store/` beside `dir`, in pitwall's home (store.ts). */
  recapStore?: RecapStore;
  /** How many conversation pages a recap reads at most. Default 8; a first recap twice it, an update four times (W152). */
  maxPages?: number;
  /** Default: console.error with a `pitwall: recaps:` prefix. Never given session content. */
  log?: (message: string) => void;
  /** Frame ids, for tests. */
  randomId?: () => string;
  /**
   * The session `sessionId` continues, from the lineage log (W167), or undefined. Its last recap of
   * pitwall's own goes into this session's first recap as data. Never given session content.
   */
  predecessorOf?: (sessionId: string) => string | undefined;
  /**
   * What became of the session's spin-off proposal (W212): started, as which session when known, or
   * dismissed. The input says so, so the recap drops the to-do to start it. A hook that throws says nothing.
   */
  startedSpinOff?: (session: SessionSummary, snapshot: IndexSnapshot) => { how: 'started' | 'dismissed'; name?: string } | undefined;
  /**
   * Told the proposer's session id when its proposal is settled or found started (W212). The engine
   * recaps that session again, within the debounce and the daily budget, since a recap made before
   * the settle still lists starting it as a to-do.
   */
  spinOffSettled?: { subscribe(listener: (sessionId: string) => void): () => void };
}

/** A failed call isn't tried again automatically, for the same activity, sooner than this. */
export const RETRY_AFTER_FAILURE_MS = 30 * 60_000;
/** After this many failures in a row, automatic recaps pause. */
export const PAUSE_AFTER_FAILURES = 3;
/** The first pause, doubling with each failure after that, up to PAUSE_MAX_MS. */
export const PAUSE_BASE_MS = 5 * 60_000;
export const PAUSE_MAX_MS = 60 * 60_000;
/** How soon `claude --version` is asked again after it said too old, or couldn't be run. */
const VERSION_RETRY_MS = 10 * 60_000;
/**
 * A row named RECAP_NAME is a recap call's only while it's this young: a call lives at most about
 * 62 seconds (its timeout, then SIGKILL), so a session of yours that takes the name is hidden for at
 * most this long, never for its life (W110's review).
 */
export const OWN_NAME_MS = 2 * 60_000;

interface Job {
  sessionId: string;
  /** Asked for with refresh(). */
  demand: boolean;
  /** Due only because a waiting session's PRs changed on GitHub (W243): an update with no new turns. */
  prs?: true;
}

interface Running {
  /** Set once its process has a pid. */
  pid?: number;
  done: Promise<void>;
}

/** A local day, for the budget: midnight to midnight. */
function dayKey(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/** Seconds from `ms` to the next local midnight, at least 1. */
export function secondsToMidnight(ms: number): number {
  const date = new Date(ms);
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
  return Math.max(1, Math.ceil((midnight - ms) / 1000));
}

function parseMs(at: string | undefined): number {
  const ms = at === undefined ? NaN : Date.parse(at);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * Whether an update keeps the previous recap's title (W190): your messages are known, and none came
 * in after the previous recap's `throughAt`. `prompts` are the ones promptTextOf() accepts, so a
 * message from another session, a peer or a task notification isn't one. A message with no time
 * can't be shown to be newer, so it doesn't count; with no list of messages at all (the read
 * failed) nothing is known, so the model's title stands.
 */
export function keepsTitle(prompts: readonly RecapPrompt[] | undefined, throughAt: string): boolean {
  if (prompts === undefined) return false;
  const through = parseMs(throughAt);
  if (Number.isNaN(through)) return false;
  return !prompts.some((prompt) => prompt.at !== undefined && parseMs(prompt.at) > through);
}

/** Whether a title says nothing the name doesn't, as the index judges Claude Code's (summaries.ts). */
function sameTitle(title: string, name: string): boolean {
  const shown = titleText(title).toLowerCase();
  return shown === '' || shown === titleText(name).toLowerCase();
}

/** The session with this id in the snapshot, and its group's label, the repo a recap names (W189). */
function findSessionAndRepo(snapshot: IndexSnapshot | undefined, sessionId: string): { session: SessionSummary; repo: string } | undefined {
  for (const group of snapshot?.groups ?? []) for (const session of group.sessions) if (session.sessionId === sessionId) return { session, repo: group.label };
  return undefined;
}

/** True for a session pitwall recaps by itself: its process runs, and it hasn't ended or finished. */
export function recapsAutomatically(session: SessionSummary): boolean {
  return session.alive && session.ended !== true && !session.finished;
}

/**
 * The sessions that own an open PR that needs you (W128), by id: each such PR's owner (prOwner()),
 * over every session in the snapshot, as the page's Needs you counts them (web/src/work.ts).
 */
export function ownersNeedingYou(snapshot: IndexSnapshot, list: PullRequestList | undefined): Set<string> {
  const owners = new Set<string>();
  const needing = (list?.prs ?? []).filter(prNeedsAttention);
  if (needing.length === 0) return owners;
  const linked = snapshot.groups.flatMap((group) => group.sessions).filter((session) => session.prLinks !== undefined && session.prLinks.length > 0);
  for (const pr of needing) {
    const owner = prOwner(pr, linked);
    if (owner !== undefined) owners.add(owner.sessionId);
  }
  return owners;
}

/**
 * True for a session whose recap waits on someone else or CI (W243): what a change to its PRs on
 * GitHub, such as an approval, CI finishing or a merge, may end. It hasn't ended, and pitwall recaps it:
 * its process runs, or it finished and isn't stale.
 */
export function waitsOnItsPrs(session: SessionSummary, recap: SessionRecap | undefined): boolean {
  if (recap === undefined || recap.source !== 'pitwall' || session.ended === true) return false;
  if (recap.waitingOn !== 'someone else' && recap.waitingOn !== 'CI') return false;
  return recapsAutomatically(session) || (session.finished && !session.stale);
}

/** True for a finished session pitwall recaps once per activity (W128): not stale, and it owns an open PR that needs you. */
export function recapsForItsPr(session: SessionSummary, owners: ReadonlySet<string>): boolean {
  return session.finished && !session.stale && owners.has(session.sessionId);
}

export function createRecapEngine(options: RecapEngineOptions = {}): RecapEngine {
  const claudeBin = options.claudeBin ?? 'claude';
  const dir = path.resolve(options.dir ?? path.join(pitwallHome(), RECAP_DIR_NAME));
  const spawn = options.spawn ?? spawnRecapChild;
  const claudeVersion =
    options.claudeVersion ??
    (() => runFile(claudeBin, ['--version'], { cwd: os.tmpdir(), timeoutMs: 10_000, ...(options.env === undefined ? {} : { env: options.env }) }));
  const sources = options.sources ?? createRecapSourceReader();
  const prepareDir = options.prepareDir ?? prepareRelayDir;
  const now = options.now ?? Date.now;
  const debounceMs = options.debounceMs ?? RECAP_DEBOUNCE_MS;
  const updateDebounceMs = options.updateDebounceMs ?? RECAP_UPDATE_DEBOUNCE_MS;
  const doneDebounceMs = options.doneDebounceMs ?? RECAP_DONE_DEBOUNCE_MS;
  const budget = options.budget ?? RECAP_DAILY_BUDGET;
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2);
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxPages = Math.max(1, options.maxPages ?? 8);
  const log = options.log ?? ((message: string) => console.error(`pitwall: recaps: ${message}`));
  const store = options.budgetStore ?? budgetFile(path.dirname(dir), log);
  const kept = options.recapStore ?? recapStoreDir(path.dirname(dir), log);

  let index: RecapIndex | undefined;
  let unsubscribe: (() => void) | undefined;
  let unsubscribePrs: (() => void) | undefined;
  let unsubscribeSettled: (() => void) | undefined;
  let prSource: RecapPrs | undefined;
  let closed = false;
  let changes = 0;
  const listeners = new Set<() => void>();
  /** pitwall's recaps, by session id: source 'pitwall', never `stale`, which is worked out when shown. Loaded from `kept` (W132). */
  const recaps = loadKept();
  /** Sessions listed in a snapshot of this run whose listing worked: one that leaves such a snapshot has left for good. */
  let seen = new Set<string>();
  /** What the index read on its latest poll. */
  let facts: ReadonlyMap<string, SessionFacts> = new Map();
  /** Sessions whose latest call failed: for what activity, and when. */
  const failures = new Map<string, { throughMs: number; atMs: number }>();
  /**
   * When each listed session's latest recap call started, automatic or a refresh, whether it went on to
   * succeed or fail (W257's review): waitAfterTurn() throttles a done job on it as well as on its
   * recap's `at`, which only a success sets. In memory, like `failures`: after a restart a job's recap
   * may be called once sooner than 5 minutes after a call that failed before it, which a restart's
   * rarity makes cheap, and keeping it on disk would add a write per call for that one case.
   */
  const callStarts = new Map<string, number>();
  /**
   * W243: for a session whose recap waits on someone else or CI, its PRs as the latest call saw them,
   * or as they were when pitwall first saw it waiting (a recap kept from an earlier run), with
   * prsStateKey(). A change from these makes it due an update with no new turns. In memory only: a
   * change while pitwall wasn't running isn't seen until the next one, or the session's next turn.
   */
  const prsSeen = new Map<string, { key: string; prs: SessionPrs | undefined; read: string }>();
  const demandQueue: Job[] = [];
  const autoQueue: Job[] = [];
  const running = new Map<string, Running>();
  /** Calls started today: their processes have been spawned, or are about to be. */
  let day = dayKey(now());
  let calls = 0;
  let costUsd = 0;
  let lastError: string | undefined;
  /** When lastError was set, for RecapHealth.errorAt. */
  let lastErrorAt: number | undefined;
  let failuresInRow = 0;
  let pausedUntil = 0;
  /** Set once `claude --version` has said it's new enough; until then, when to ask again. */
  let versionOk = false;
  let versionRetryAt = 0;
  let versionError: string | undefined;
  /** Recap calls' pids while they run, and the directory's paths, for isOwn(). */
  const pids = new Set<number>();
  const dirs = new Set<string>([dir]);
  addRealpath(dir);
  /** Aborted by close(), which stops the calls that are running. */
  const closing = new AbortController();
  sync();

  /** The recaps kept on disk (W132), with what couldn't be used counted in the log, never shown. */
  /** W167: the recap of the session `sessionId` continues, for a first recap's input, or nothing. A throwing hook adds nothing. */
  function predecessorOf(sessionId: string): { predecessor: PredecessorRecap } | Record<string, never> {
    let from: string | undefined;
    try {
      from = options.predecessorOf?.(sessionId);
    } catch {
      return {};
    }
    const recap = from === undefined || from === sessionId ? undefined : recaps.get(from);
    return recap === undefined ? {} : { predecessor: { title: recap.title, summary: recap.summary, at: recap.at } };
  }

  function loadKept(): Map<string, SessionRecap> {
    const loaded = kept.load(now());
    // Counts only, never a recap's text. Neither line says a session is recapped now: it gets a new one
    // only once it's idle with its process running, or its view opens (W229).
    if (loaded.otherVersion > 0) {
      const one = loaded.otherVersion === 1;
      log(`${loaded.otherVersion} kept recap${one ? ' is' : 's are'} from another version of pitwall, so ${one ? "it isn't" : "they aren't"} used; ${one ? 'that session gets a new recap' : 'each of those sessions gets a new one'} when it's next recapped, not at startup.`);
    }
    if (loaded.ignored > 0) {
      const one = loaded.ignored === 1;
      log(`ignored ${loaded.ignored} kept recap${one ? '' : 's'} pitwall couldn't use; ${one ? 'that session gets a new recap' : 'each of those sessions gets a new one'} when it's next recapped, not at startup.`);
    }
    return loaded.recaps;
  }

  /** Sets the session's recap, in memory and on disk. */
  function keep(sessionId: string, recap: SessionRecap): void {
    recaps.set(sessionId, recap);
    kept.save(sessionId, recap);
  }

  function addRealpath(candidate: string): void {
    try {
      dirs.add(realpathSync(candidate));
    } catch {
      // Not created yet.
    }
  }

  function changed(): void {
    changes++;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        log(`a listener threw: ${(error as Error).message}`);
      }
    }
  }

  /** Starts a new day's count at local midnight. True when it did. */
  function rollDay(): boolean {
    const today = dayKey(now());
    if (today === day) return false;
    day = today;
    calls = 0;
    costUsd = 0;
    changes++;
    return true;
  }

  /** Calls started or about to start, against the budget. */
  function spent(): boolean {
    rollDay();
    return calls >= budget;
  }

  /** Takes in the day's count on file, which another pitwall on this home, or an earlier run, may have raised. */
  function sync(): void {
    rollDay();
    const kept = store.read();
    if (kept === undefined || kept.day !== day) return;
    if (kept.calls > calls || kept.costUsd > costUsd) changes++;
    calls = Math.max(calls, kept.calls);
    costUsd = Math.max(costUsd, kept.costUsd);
  }

  function save(): void {
    store.write({ day, calls, costUsd: Math.round(costUsd * 1e6) / 1e6 });
  }

  // ---------------------------------------------------------------- scheduling

  function queued(sessionId: string): Job | undefined {
    return demandQueue.find((job) => job.sessionId === sessionId) ?? autoQueue.find((job) => job.sessionId === sessionId);
  }

  /** Whether the snapshot's `session` is due an automatic recap now. */
  function due(session: SessionSummary, nowMs: number, owners: ReadonlySet<string>): boolean {
    // Once per activity, with no turn check: a finished session for its PR (W128), or a job that finished
    // `done` within 7 days (W252's review), whose row shows Turn ended until a recap reads its last reply.
    const once = !recapsAutomatically(session) && (recapsForItsPr(session, owners) || keepsOwnNeeds(session));
    if ((!once && !recapsAutomatically(session)) || session.transcript !== 'ok') return false;
    const activity = parseMs(session.lastActivityAt);
    if (Number.isNaN(activity)) return false;
    const previous = recaps.get(session.sessionId);
    if (previous !== undefined && activity <= parseMs(previous.throughAt)) return false;
    const failed = failures.get(session.sessionId);
    // A finished session gets no new activity, so a call that keeps failing would retry every
    // RETRY_AFTER_FAILURE_MS all day (#130's review): for one, a failure waits for new activity, or a refresh.
    if (failed !== undefined && failed.throughMs >= activity && (once || nowMs - failed.atMs < RETRY_AFTER_FAILURE_MS)) return false;
    if (nowMs - activity < waitAfterTurn(session, previous, nowMs)) return false;
    // A finished session has no turn running, whatever its transcript's last mark says.
    return once || turnOver(session);
  }

  /**
   * Whether a session that waits on someone else or CI, with nothing new in its transcript since its
   * recap, has PRs that changed on GitHub since the recap saw them (W243). The first time pitwall sees
   * one waiting without having made its recap this run, what its PRs are now is taken as what the recap
   * saw, without a call. Its turn has ended: a running turn's recap comes when it ends.
   */
  function prsChanged(session: SessionSummary): boolean {
    const previous = recaps.get(session.sessionId);
    if (!waitsOnItsPrs(session, previous) || session.transcript !== 'ok' || previous === undefined) return false;
    const activity = parseMs(session.lastActivityAt);
    if (Number.isNaN(activity) || activity > parseMs(previous.throughAt)) return false;
    if (!session.finished && !turnOver(session)) return false;
    // A failed or cut-short search drops PRs that are still open: wait for a list that can say.
    if (!prListSure(prSource?.latest())) return false;
    const seenBefore = prsSeen.get(session.sessionId);
    const prs = prsOf(session, seenBefore?.prs);
    const key = prsStateKey(prs);
    const read = readOf(session);
    // A PR no search lists, read by number for the first time since the recap (W255), was there all
    // along: what it is now is what the recap saw, as at a first sighting.
    const before = new Set(seenBefore?.read.split(' ') ?? []);
    if (seenBefore === undefined || (read !== '' && read.split(' ').some((each) => !before.has(each)))) {
      prsSeen.set(session.sessionId, { key, prs, read });
      return false;
    }
    if (read !== seenBefore.read) prsSeen.set(session.sessionId, { ...seenBefore, read });
    return key !== seenBefore.key;
  }

  /** Which of the session's PRs no search lists the latest read by number has asked for (W255, input.ts linkedRead()). Fails soft. */
  function readOf(session: SessionSummary): string {
    try {
      return linkedRead(session.prLinks, prSource?.latest());
    } catch {
      return '';
    }
  }

  /**
   * A background job that says `done` while its process is alive (W162); due() checks its turn has ended.
   * A finished job's last message often asks you to act, and the out-of-date recap can't say so
   * (needsYouOf()), so its recap shouldn't wait for the 15 minutes meant for sessions that take a
   * turn every few minutes, nor, since W257, the 5 (waitAfterTurn()). So too a `working` one whose transcript marks its turn ended (W225): a
   * plugin's monitor keeps a job `working` after its turn (spike 007, finding 6), and on 2026-11-27 one
   * that had handed off with a question open waited 15 minutes for its update. A `blocked` job, and a
   * `working` one with no mark, keep the long wait.
   */
  function jobDone(session: SessionSummary): boolean {
    if (session.kind !== 'background' || !session.alive) return false;
    return session.state === 'done' || (session.state === 'working' && facts.get(session.sessionId)?.turnEnded === true);
  }

  /**
   * How long `session` must be idle after its turn ends before it's due. A first recap 5 minutes after
   * the turn ends; an update, which a recap stands in for meanwhile, 15 (W132). A background job that
   * has handed back (jobDone(), W162, W225) takes no turn until you answer, so batching its turns buys
   * nothing: 30 seconds, first recap or update (W257), and its row's "Turn ended" (W249) gives way to
   * what the recap says. Only once its previous call is RECAP_DEBOUNCE_MS old, though, else the 5
   * minutes: so it's due 30 seconds after the turn ends or 5 minutes after the previous call, whichever
   * is later, and never later than 5 minutes after the turn ends, as before. The previous call is the
   * later of the recap's `at` and when this run last started a call for it (callStarts), so a call
   * that failed counts too, with or without a recap before it (W257's review). A job that keeps waking
   * itself (a background task's result, a monitor's event) and handing back is recapped at most once
   * every 5 minutes, as one that woke every 6 minutes already was, whether its calls succeed or not.
   */
  function waitAfterTurn(session: SessionSummary, previous: SessionRecap | undefined, nowMs: number): number {
    // A job that finished `done` within 7 days (W252's review) has handed back for good: the same wait.
    if (jobDone(session) || keepsOwnNeeds(session)) {
      const recapAt = previous === undefined ? Number.NaN : parseMs(previous.at);
      const started = callStarts.get(session.sessionId);
      const lastCall = Math.max(Number.isNaN(recapAt) ? -Infinity : recapAt, started ?? -Infinity);
      return nowMs - lastCall >= debounceMs ? doneDebounceMs : debounceMs;
    }
    return previous === undefined ? debounceMs : updateDebounceMs;
  }

  /** The turn has ended: by the transcript's mark, or, when it has none, by Claude Code's status. */
  function turnOver(session: SessionSummary): boolean {
    const turnEnded = facts.get(session.sessionId)?.turnEnded;
    if (turnEnded !== undefined) return turnEnded;
    return session.status !== 'busy' && session.status !== 'waiting' && session.state !== 'working';
  }

  /** Working, for Needs you: the transcript says its turn runs, or, with no mark, Claude Code says it's busy. */
  function working(session: SessionSummary): boolean {
    const turnEnded = facts.get(session.sessionId)?.turnEnded;
    if (turnEnded !== undefined) return !turnEnded;
    return session.status === 'busy' || session.state === 'working';
  }

  function schedule(snapshot: IndexSnapshot): void {
    if (closed) return;
    if (rollDay()) changed();
    sources.retain(new Set([...facts.values()].flatMap((each) => (each.file === undefined ? [] : [each.file]))));
    // A failed listing keeps the last sessions, or has none at start: nothing is forgotten by it (W132).
    if (!snapshot.source.ok) return pump();
    const listed = new Set<string>();
    for (const group of snapshot.groups) for (const session of group.sessions) listed.add(session.sessionId);
    // Only listed sessions' failures are kept: one that comes back later starts again.
    for (const id of failures.keys()) if (!listed.has(id)) failures.delete(id);
    for (const id of callStarts.keys()) if (!listed.has(id)) callStarts.delete(id);
    for (const id of prsSeen.keys()) if (!listed.has(id)) prsSeen.delete(id);
    // A recap is forgotten, in memory and on disk, once its session was listed this run and has left.
    // A kept one whose session isn't listed yet waits: another pitwall on this home may list it, under
    // other roots, and this one may later. RECAP_KEEP_MS bounds what waits (store.ts).
    for (const id of seen) {
      if (listed.has(id)) continue;
      recaps.delete(id);
      kept.remove(id);
    }
    seen = listed;
    const nowMs = now();
    if (!spent() && nowMs >= pausedUntil) {
      const owners = ownersNeedingYou(snapshot, prSource?.latest());
      const candidates: SessionSummary[] = [];
      const forPrs: SessionSummary[] = [];
      for (const group of snapshot.groups) {
        for (const session of group.sessions) {
          if (running.has(session.sessionId) || queued(session.sessionId) !== undefined) continue;
          if (due(session, nowMs, owners)) candidates.push(session);
          else if (prsChanged(session)) forPrs.push(session);
        }
      }
      candidates.sort((a, b) => parseMs(b.lastActivityAt) - parseMs(a.lastActivityAt));
      for (const session of candidates) autoQueue.push({ sessionId: session.sessionId, demand: false });
      for (const session of forPrs) autoQueue.push({ sessionId: session.sessionId, demand: false, prs: true });
    }
    pump();
  }

  function pump(): void {
    while (!closed && running.size < maxConcurrent) {
      const job = demandQueue.shift() ?? autoQueue.shift();
      if (job === undefined) return;
      if (spent()) {
        // Nothing more today. What's queued is dropped: an on-demand request was answered while the budget lasted.
        demandQueue.length = 0;
        autoQueue.length = 0;
        return;
      }
      if (!job.demand && now() < pausedUntil) {
        autoQueue.length = 0;
        continue;
      }
      start(job);
    }
  }

  function start(job: Job): void {
    const entry: Running = { done: Promise.resolve() };
    running.set(job.sessionId, entry);
    entry.done = run(job, entry)
      .catch((error: unknown) => {
        log(`a recap failed unexpectedly: ${error instanceof Error ? error.message : String(error)}`);
        fail(job.sessionId, NaN, 'pitwall hit an unexpected error while making a recap.', 'setup');
      })
      .finally(() => {
        running.delete(job.sessionId);
        if (entry.pid !== undefined) pids.delete(entry.pid);
        pump();
      });
  }

  /**
   * No recap came of a job: hold off on that session for the same activity, and say why, in
   * pitwall's words. 'call': a call that ran and failed, shown as RecapHealth's error, and counted
   * towards the pause. 'setup': pitwall couldn't make the call, which spent nothing, shown but not
   * counted. 'quiet': nothing to recap, only remembered.
   */
  function fail(sessionId: string, throughMs: number, reason: string, kind: 'call' | 'setup' | 'quiet'): void {
    if (!Number.isNaN(throughMs)) failures.set(sessionId, { throughMs, atMs: now() });
    if (kind === 'quiet') return;
    lastError = reason;
    lastErrorAt = now();
    if (kind === 'call') {
      failuresInRow++;
      if (failuresInRow >= PAUSE_AFTER_FAILURES) {
        const pause = Math.min(PAUSE_MAX_MS, PAUSE_BASE_MS * 2 ** (failuresInRow - PAUSE_AFTER_FAILURES));
        pausedUntil = now() + pause;
        log(`${failuresInRow} recap calls failed in a row, so automatic recaps pause for ${Math.round(pause / 60_000)} minutes. Last: ${reason}`);
      } else {
        log(reason);
      }
    } else {
      log(reason);
    }
    changed();
  }

  // ---------------------------------------------------------------- one recap

  async function run(job: Job, entry: Running): Promise<void> {
    const source = index;
    if (source === undefined) return;
    const found = findSessionAndRepo(source.latest(), job.sessionId);
    if (found === undefined) return;
    const { session, repo } = found;
    const startedActivity = parseMs(session.lastActivityAt);
    const file = facts.get(job.sessionId)?.file;
    if (file === undefined || session.transcript !== 'ok') {
      return fail(job.sessionId, startedActivity, "pitwall couldn't find this session's transcript, so it couldn't make a recap.", 'quiet');
    }

    const previous = recaps.get(job.sessionId);
    const read = await sources.read(file);
    // A first recap when there's no previous one, nothing since it, no picture in it (W150), a plan
    // line without its items (W172), no done (W189), or a compaction since it, after which the picture
    // is read again (W150). The store keeps none from before W189, so only the first two happen now.
    const compactedSince = previous !== undefined && read.compaction?.at !== undefined && parseMs(read.compaction.at) > parseMs(previous.throughAt);
    // An update made only because the session's PRs changed (W243): nothing new in the transcript since the recap.
    const forPrs = job.prs === true && previous !== undefined && startedActivity <= parseMs(previous.throughAt);
    const update =
      previous !== undefined &&
      (forPrs || !(startedActivity <= parseMs(previous.throughAt))) &&
      hasPicture(previous) &&
      !lacksPlanItems(previous) &&
      previous.done !== undefined &&
      !compactedSince;
    if (job.prs === true && (!forPrs || !update)) {
      // New activity since it was queued, which the next due() recaps, or a recap an update can't revise.
      const prs = prsOf(session, prsSeen.get(job.sessionId)?.prs);
      prsSeen.set(job.sessionId, { key: prsStateKey(prs), prs, read: readOf(session) });
      return;
    }
    const resumes = options.leadResumes;
    const collector = new TurnCollector({
      ...(options.relay === undefined ? {} : { relay: options.relay }),
      ...(resumes === undefined ? {} : { pitwallPrompt: (text: string, at: string | undefined) => resumes.matches(job.sessionId, text, at) }),
      ...(update ? { after: previous.throughAt } : { cap: PLAN_TURNS_CAP }),
    });
    // A first recap reads PLAN_TURNS_CAP of turns, three times an update's, so up to twice its pages.
    // An update reads back to the previous recap for your lines past its cap (W152), up to four times
    // its pages; one with less since the previous recap stops there.
    if (!forPrs) await collectTurns(source, job.sessionId, collector, update ? 4 * maxPages : 2 * maxPages);
    if (closed) return;
    const throughMs = forPrs ? parseMs(previous.throughAt) : Math.max(Number.isNaN(startedActivity) ? 0 : startedActivity, collector.newestMs ?? 0);

    if (update && !forPrs && collector.turns === 0) {
      // New activity, but no turn the input would show: the recap still holds, through it.
      keep(job.sessionId, { ...previous, throughAt: new Date(throughMs).toISOString() });
      return changed();
    }
    if (!update && collector.turns === 0 && read.firstPrompt === undefined) {
      return fail(job.sessionId, throughMs, 'This session has nothing pitwall can recap yet.', 'quiet');
    }
    const seenBefore = prsSeen.get(job.sessionId);
    const prs = prsOf(session, seenBefore?.prs);
    const withPrs = prs === undefined ? {} : { prs };
    // Seen before the call, so one that fails isn't made again until they change again (W243).
    prsSeen.set(job.sessionId, { key: prsStateKey(prs), prs, read: readOf(session) });
    // With none to name now, as when a search was cut short, an update for them would say nothing new.
    if (forPrs && prs === undefined) return;
    // What the session said comes next, for an update with no turns to show it (W243's review).
    const latestReply = forPrs ? await newestReply(source, job.sessionId) : undefined;
    if (closed) return;
    // Who the session is and your messages through it (W189), in both kinds of call.
    const about = { name: session.name, repo, ...(read.prompts === undefined ? {} : { prompts: read.prompts }), ...proposalOf(session) };
    const input = update
      ? updateRecapInput(
          {
            ...about,
            ...(read.firstPrompt === undefined ? {} : { firstPrompt: read.firstPrompt }),
            previous: answerOf(previous),
            turns: collector.text(),
            ...withPrs,
            ...(forPrs ? { prsChanged: true as const } : {}),
            ...(latestReply === undefined ? {} : { latestReply }),
          },
          options.randomId,
        )
      : firstRecapInput(
          {
            ...about,
            ...predecessorOf(job.sessionId),
            ...(read.firstPrompt === undefined ? {} : { firstPrompt: read.firstPrompt }),
            ...(read.awaySummary === undefined ? {} : { awaySummary: read.awaySummary }),
            ...(read.compaction === undefined ? {} : { compaction: read.compaction }),
            turns: collector.text(),
            ...withPrs,
          },
          options.randomId,
        );

    let cwd: string;
    try {
      cwd = prepareDir(dir);
      dirs.add(cwd);
    } catch {
      return fail(job.sessionId, throughMs, `pitwall couldn't prepare its folder for recap calls, ${dir}.`, 'setup');
    }
    const version = await checkVersion();
    if (closed) return;
    if (version !== undefined) return fail(job.sessionId, throughMs, version, 'setup');
    // Counted on file too, so a restart or another pitwall on this home shares the day's budget.
    sync();
    if (spent()) return;
    calls++;
    callStarts.set(job.sessionId, now());
    changes++;
    save();
    const outcome = await runRecapCall({
      claudeBin,
      args: recapArgs(options.work?.() ?? (options.model === undefined ? {} : { model: options.model })),
      cwd,
      env: recapEnvironment(options.env ?? process.env),
      input,
      timeoutMs,
      spawn,
      onPid(pid) {
        entry.pid = pid;
        pids.add(pid);
      },
      signal: closing.signal,
    });
    if (outcome.kind === 'stopped') return;
    const result = readOutcome(outcome);
    if (result.costUsd !== undefined) {
      sync();
      costUsd += result.costUsd;
      save();
    }
    if (!result.ok) return fail(job.sessionId, throughMs, result.reason, 'call');
    // What pitwall repaired in the answer rather than refuse it (W126): which repair, never the answer.
    if (result.repaired !== undefined && result.repaired.length > 0) log(`a recap answer was repaired (${result.repaired.join(', ')}).`);
    const at = now();
    // The previous title stays unless one of your messages has come in since the previous recap (W190).
    // A first recap redone over a previous one, after a compaction for example, keeps it the same way.
    const steady = previous !== undefined && previous.title !== '' && keepsTitle(read.prompts, previous.throughAt);
    keep(job.sessionId, {
      ...result.answer,
      ...(steady ? { title: previous.title } : {}),
      at: new Date(at).toISOString(),
      throughAt: new Date(throughMs).toISOString(),
      source: 'pitwall',
    });
    failures.delete(job.sessionId);
    failuresInRow = 0;
    pausedUntil = 0;
    lastError = undefined;
    lastErrorAt = undefined;
    changed();
  }

  /** What became of the session's proposal (W212), for the input's session info, or nothing. */
  function proposalOf(session: SessionSummary): { proposal: string } | Record<string, never> {
    if (session.spinOff === undefined || options.startedSpinOff === undefined) return {};
    try {
      const snapshot = index?.latest();
      const settled = snapshot === undefined ? undefined : options.startedSpinOff(session, snapshot);
      if (settled === undefined) return {};
      return { proposal: settled.how === 'started' ? `already started${settled.name === undefined ? '' : ` as the session named ${settled.name}`}` : 'dismissed by the user, so it will not be started' };
    } catch {
      return {};
    }
  }

  /** The session's PRs for an input (W150): its strong links matched with the latest PR list, or none. */
  function prsOf(session: SessionSummary, earlier?: SessionPrs): SessionPrs | undefined {
    try {
      return sessionPrs(session.prLinks, prSource?.latest(), earlier);
    } catch {
      return undefined;
    }
  }

  /** The latest turns, newest first through the conversation's pages, until the collector is done. Fails soft. */
  async function collectTurns(source: RecapIndex, sessionId: string, collector: TurnCollector, pages = maxPages): Promise<void> {
    let before: string | undefined;
    for (let page = 0; page < pages && !collector.done; page++) {
      let read;
      try {
        read = await source.conversation(sessionId, before);
      } catch {
        break;
      }
      if (read === undefined) break;
      for (let i = read.entries.length - 1; i >= 0; i--) if (!collector.add(read.entries[i]!)) break;
      if (read.before === undefined) {
        collector.finish();
        return;
      }
      before = read.before;
    }
    // Out of pages, or a page that couldn't be read, with older turns left: an update marks it (W152).
    collector.finish(true);
  }

  /**
   * The session's newest reply with text, as a turn's line reads it (W243's review), from up to two of
   * the conversation's newest pages. Undefined for none, or a page that can't be read: fails soft.
   */
  async function newestReply(source: RecapIndex, sessionId: string): Promise<{ at?: string; text: string } | undefined> {
    let before: string | undefined;
    for (let page = 0; page < 2; page++) {
      let read;
      try {
        read = await source.conversation(sessionId, before);
      } catch {
        return undefined;
      }
      if (read === undefined) return undefined;
      for (let i = read.entries.length - 1; i >= 0; i--) {
        const entry = read.entries[i]!;
        if ((entry.kind === 'assistant' || entry.kind === 'to-pitwall') && entry.text.trim() !== '') {
          return { ...(entry.at === undefined ? {} : { at: entry.at }), text: entry.text };
        }
      }
      if (read.before === undefined) return undefined;
      before = read.before;
    }
    return undefined;
  }

  /** Undefined when Claude Code is new enough, else why not, in pitwall's words. */
  async function checkVersion(): Promise<string | undefined> {
    if (versionOk) return undefined;
    if (now() < versionRetryAt && versionError !== undefined) return versionError;
    let output: string;
    try {
      output = await claudeVersion();
    } catch {
      versionRetryAt = now() + VERSION_RETRY_MS;
      versionError = "pitwall couldn't run claude --version, so it made no recap.";
      return versionError;
    }
    const checked = checkClaudeVersion(output, MIN_RECAP_CLAUDE_VERSION);
    if (checked.ok) {
      versionOk = true;
      versionError = undefined;
      return undefined;
    }
    versionRetryAt = now() + VERSION_RETRY_MS;
    const which = checked.version === undefined ? "pitwall couldn't read which version this is" : `this is ${checked.version}`;
    versionError = `Recaps need Claude Code ${MIN_RECAP_CLAUDE_VERSION} or later, and ${which}.`;
    return versionError;
  }

  // ---------------------------------------------------------------- what's shown

  /**
   * The recap shown for `session`, with `stale` worked out: pitwall's; or Claude Code's away_summary
   * in its place, for a session pitwall recaps by itself, before pitwall's first recap of it, or
   * while the day's budget is spent and pitwall's is out of date and older than the away_summary.
   */
  function shown(session: SessionSummary): SessionRecap | undefined {
    const ours = recaps.get(session.sessionId);
    const away = recapsAutomatically(session) ? facts.get(session.sessionId)?.awaySummary : undefined;
    const activity = parseMs(session.lastActivityAt);
    const isStale = (recap: SessionRecap) => !Number.isNaN(activity) && activity > parseMs(recap.throughAt);
    let chosen = ours;
    if (away !== undefined && (ours === undefined || (isStale(ours) && spent() && parseMs(away.at) > parseMs(ours.throughAt)))) {
      const text = plainField(away.text, RECAP_FIELD_MAX);
      // A summary only, with no to-dos (W121): Claude Code's says where it is, never what's left.
      if (text !== '') chosen = { summary: text, todos: [], waitingOn: 'nothing', title: '', at: away.at, throughAt: away.at, source: 'claude-code' };
    }
    if (chosen === undefined) return undefined;
    return isStale(chosen) ? { ...chosen, stale: true } : { ...chosen };
  }

  function summaryOf(recap: SessionRecap): RecapSummary {
    const yours = recap.todos.filter((todo) => todo.owner === 'you');
    const summary: RecapSummary = { waitingOn: recap.waitingOn, title: recap.title, forYou: yours.length, at: recap.at, source: recap.source };
    // Your step that's due, as Needs you says it (W166), else your first one the session didn't only
    // offer (W173's review), else your first.
    const next = yourNext(recap) ?? (yours.find((todo) => todo.optional !== true) ?? yours[0])?.text;
    if (next !== undefined) summary.next = next;
    if (recap.stale === true) summary.stale = true;
    return summary;
  }

  /**
   * Your step that's due now, for Needs you's 'recap' reason. Two ways:
   * - Your step is the next one, the first to-do someone other than the session owns, and the recap
   *   says it waits on you. Not a later to-do of yours behind someone else's (W146).
   * - Your first to-do that doesn't follow an earlier one (`after: false`), whatever the recap says it
   *   waits on (dueNow()): W166 for a job Claude Code calls done, which takes no other turn until you
   *   prompt it, and W174 for any other session.
   */
  function yourNext(full: SessionRecap): string | undefined {
    return leadYours(full) ?? dueNow(full);
  }

  /** The recap without the to-dos of yours the session only offered (W173), which never put it in Needs you. Only yours: an offered step of someone else's ahead of yours still keeps yours behind it (W173's review). */
  function withoutOffered(full: SessionRecap): SessionRecap {
    return { ...full, todos: full.todos.filter((todo) => todo.owner !== 'you' || todo.optional !== true) };
  }

  /** Your step when it's the next one and the recap says it waits on you (W146). */
  function leadYours(full: SessionRecap): string | undefined {
    const recap = withoutOffered(full);
    const lead = leadTodo(recap.todos);
    return lead?.owner === 'you' && recap.waitingOn === 'you' ? lead.text : undefined;
  }

  /**
   * Your first to-do that follows no other, so it's due now whatever the lead to-do is (W166, W174): a
   * step of the session's, CI's or someone else's ahead of it doesn't hide it. Phil, 2026-11-09: a session
   * showed Busy while two of his steps sat behind CI's. Whatever `waitingOn` says, another session
   * included: Phil, 2026-11-18, "Waiting on you" means there's an action you can take now that moves the
   * session on. Not from a recap made before W166, which doesn't say which to-dos follow others.
   */
  function dueNow(full: SessionRecap): string | undefined {
    const recap = withoutOffered(full);
    if (recap.todos.some((todo) => todo.after === undefined)) return undefined;
    return recap.todos.find((todo) => todo.owner === 'you' && todo.after === false)?.text;
  }

  /** Needs you's 'recap' reason, when it holds and no earlier reason does (NeedsYou's order). */
  function needsYouOf(session: SessionSummary, recap: SessionRecap): NeedsYou | undefined {
    // A job that finished `done` keeps its recap's to-do for you (W252, keepsOwnNeeds()); other finished sessions don't.
    if (recap.source !== 'pitwall' || recap.stale === true || session.stale || (session.finished && !keepsOwnNeeds(session))) return undefined;
    // While its turn runs, only a step that is due whatever it waits on counts (W174): the session may be
    // about to ask you itself, so a waitingOn of 'you' alone isn't enough, as before.
    const next = working(session) ? dueNow(recap) : yourNext(recap);
    if (next === undefined || next === '') return undefined;
    const reason = session.needsYou?.reason;
    // A hand-off's reason gives no step (W225), so the recap's to-do for you takes its place, as for these two.
    if (reason !== undefined && reason !== 'restarted' && reason !== 'blocked' && reason !== 'handed-off') return undefined;
    return { reason: 'recap', text: next };
  }

  /** Queues a recap for the session now, as the page's refresh does. */
  function refreshSession(session: SessionSummary): RefreshResult {
    if (closed) return { kind: 'closed' };
    sync();
    if (session.transcript !== 'ok' || facts.get(session.sessionId)?.file === undefined) return { kind: 'no-transcript' };
    if (running.has(session.sessionId)) return { kind: 'running', retryAfterSeconds: 5 };
    if (spent()) return { kind: 'spent', retryAfterSeconds: secondsToMidnight(now()) };
    const automatic = autoQueue.findIndex((job) => job.sessionId === session.sessionId);
    if (automatic !== -1) autoQueue.splice(automatic, 1);
    if (!demandQueue.some((job) => job.sessionId === session.sessionId)) demandQueue.push({ sessionId: session.sessionId, demand: true });
    pump();
    return { kind: 'queued' };
  }

  return {
    start(given, prs) {
      if (index !== undefined || closed) return;
      index = given;
      unsubscribe = given.subscribe((snapshot) => schedule(snapshot));
      if (prs !== undefined) {
        prSource = prs;
        // A new PR list can make a finished session due (W128): scheduled again from the index's latest.
        unsubscribePrs = prs.subscribe(() => {
          const latest = given.latest();
          if (latest !== undefined) schedule(latest);
        });
      }
      unsubscribeSettled = options.spinOffSettled?.subscribe((sessionId) => {
        try {
          const found = given.latest()?.groups.flatMap((group) => group.sessions).find((each) => each.sessionId === sessionId);
          if (found !== undefined) refreshSession(found);
        } catch {
          // A recap that can't be queued now is made at the next change.
        }
      });
      const latest = given.latest();
      if (latest !== undefined) schedule(latest);
    },
    observe(given) {
      facts = given;
    },
    isOwn(row) {
      if (row.pid !== undefined && pids.has(row.pid)) return true;
      if (dirs.has(path.resolve(row.cwd))) return true;
      if (row.name !== RECAP_NAME) return false;
      const started = parseMs(row.startedAt);
      return !Number.isNaN(started) && now() - started < OWN_NAME_MS;
    },
    refresh: refreshSession,
    recap(session) {
      return shown(session);
    },
    handoffOf(session) {
      // The same check, from the current recap and facts, for the route that types it.
      // `session` is a decorated one, so its own recap-sourced proposal is set aside before the check.
      const { spinOff, ...rest } = session;
      const plain = spinOff?.kind === 'proposal' && spinOff.source === 'recap' ? rest : session;
      return recapHandoff(plain, shown(session), facts.get(session.sessionId)?.assistantEnding);
    },
    decorate(session) {
      const recap = shown(session);
      if (recap === undefined) return session;
      const decorated: SessionSummary = { ...session, recap: summaryOf(recap) };
      // pitwall's title, even while Claude Code's away_summary stands in for its recap.
      const title = recaps.get(session.sessionId)?.title;
      if (title !== undefined && !sameTitle(title, session.name)) {
        decorated.title = title;
        decorated.titleSource = 'pitwall';
      }
      const needsYou = needsYouOf(session, recap);
      if (needsYou !== undefined) decorated.needsYou = needsYou;
      // A hand-off written by hand (W210), as the card for a spin-off block's is.
      const handoff = recapHandoff(session, recap, facts.get(session.sessionId)?.assistantEnding);
      if (handoff !== undefined) decorated.spinOff = handoff;
      return decorated;
    },
    health() {
      rollDay();
      const health: RecapHealth = { calls, budget, costUsd: Math.round(costUsd * 1e6) / 1e6 };
      if (lastError !== undefined) {
        health.error = lastError;
        if (lastErrorAt !== undefined) health.errorAt = new Date(lastErrorAt).toISOString();
      }
      return health;
    },
    version() {
      rollDay();
      return changes;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    linkedPrs() {
      try {
        const list = prSource?.latest();
        const snapshot = index?.latest();
        if (list === undefined || snapshot === undefined) return [];
        const refs: PullRequestRef[] = [];
        for (const session of snapshot.groups.flatMap((group) => group.sessions)) {
          const recap = recaps.get(session.sessionId);
          // Only a wait on a person (W255): a wait on CI of a PR that isn't yours isn't in its key (W243's review).
          if (recap?.waitingOn !== 'someone else' || !waitsOnItsPrs(session, recap)) continue;
          // Without the list: the poller filters against this poll's searches (W255's review).
          refs.push(...unlistedLinks(session.prLinks, undefined));
        }
        return refs;
      } catch {
        return [];
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribePrs?.();
      unsubscribeSettled?.();
      listeners.clear();
      demandQueue.length = 0;
      autoQueue.length = 0;
      closing.abort();
      const done: Promise<unknown>[] = [...running.values()].map((each) => each.done);
      await Promise.race([Promise.all(done), new Promise((resolve) => setTimeout(resolve, 3000).unref())]);
    },
  };
}

/** A stored recap's answer fields, for an update's input: W150's goal, working on and plan when it has them, W189's done, and W172's plan items and changes. */
function answerOf(recap: SessionRecap): RecapAnswer {
  const answer: RecapAnswer = { summary: recap.summary, todos: recap.todos.map(todoOf), waitingOn: recap.waitingOn, title: recap.title };
  if (hasPicture(recap)) Object.assign(answer, { goal: recap.goal, workingOn: recap.workingOn, plan: recap.plan });
  if (recap.done !== undefined) answer.done = recap.done;
  if (recap.planItems !== undefined) answer.planItems = recap.planItems.map(({ text, state }) => ({ text, state }));
  if (recap.planChanges !== undefined) answer.planChanges = recap.planChanges;
  if (recap.topics !== undefined) answer.topics = [...recap.topics];
  return answer;
}

/** What a call's process gave: a recap, or why not, in pitwall's words, with its cost when it reported one. */
export function readOutcome(
  outcome: Exclude<CallOutcome, { kind: 'stopped' }>,
): { ok: true; answer: RecapAnswer; repaired?: RecapRepair[]; costUsd?: number } | { ok: false; reason: string; costUsd?: number } {
  switch (outcome.kind) {
    case 'spawn-error':
      return { ok: false, reason: outcome.notFound ? "claude wasn't found, so pitwall couldn't make a recap." : "pitwall couldn't start claude for a recap." };
    case 'timeout':
      return { ok: false, reason: "The recap call didn't finish in time, so pitwall stopped it." };
    case 'too-large':
      return { ok: false, reason: 'The recap call printed far more than a recap, so pitwall stopped it.' };
    case 'exit': {
      const envelope = parseEnvelope(outcome.stdout);
      const cost = envelope.costUsd === undefined ? {} : { costUsd: envelope.costUsd };
      // A refused model exits 1, with a result that says so (W119): pitwall's words for that, not the exit code.
      if (!envelope.ok && envelope.reason === modelRejectedMessage('recaps')) return { ok: false, reason: envelope.reason, ...cost };
      if (outcome.code !== 0) {
        const how = outcome.code === null ? `was stopped by ${outcome.signal ?? 'a signal'}` : `exited with code ${outcome.code}`;
        return { ok: false, reason: `The recap call ${how}.`, ...cost };
      }
      if (!envelope.ok) return { ok: false, reason: envelope.reason, ...cost };
      // The reason is the check that refused the answer, in pitwall's words, never the answer itself (W126).
      const reading = readRecapAnswer(envelope.text);
      return reading.ok ? { ok: true, answer: reading.answer, repaired: reading.repaired, ...cost } : { ok: false, reason: RECAP_REFUSALS[reading.refusal], ...cost };
    }
  }
}
