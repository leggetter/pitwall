import os from 'node:os';
import { readRecentCalls, type RecentCalls } from './recentCalls.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  type ConversationPage,
  type IndexSnapshot,
  type PrLink,
  type RelayAlert,
  type RelayExchange,
  type RelayOff,
  type SourceHealth,
  type SubagentList,
} from '../shared/protocol.js';
import { createAgentsSource, listedSessionIds, type AgentRow, type AgentsResult, type AgentsSource } from './agents.js';
import { ConversationCursorError, readConversationPage, RelayAddressBook, type ConversationReadOptions } from './conversation.js';
import { createEndedScanner, type EndedScanner, type EndedSession } from './ended.js';
import { oneLine } from './exec.js';
import { createGroupResolver, groupLabel, type GroupResolver } from './grouping.js';
import { clearVerdict } from '../shared/handoff.js';
import { createDaemonLogReader, type DaemonLogReader, type DaemonSettle } from './daemonLog.js';
import { createJobReader, type JobNeeds, type JobReader, type JobState, type JobText } from './jobs.js';
import { inspectCwd, matchRoot, resolveRoots, type Realpath } from './roots.js';
import { createSubagentTracker, isSafeAgentId, type SubagentLabels, type SubagentTracker } from './subagents.js';
import { buildGroups, isFinished, restartHolds, toSessionSummary, type PlacedSession } from './summaries.js';
import { createTranscriptReader, isSafeSessionId, readNewestEntries, type AwaySummary, type TranscriptInfo, type TranscriptReader } from './transcripts.js';
import { createStopNoteStore, type StopNoteStore } from './stopNotes.js';
import { createWorkedInScanner, type WorkedInScanner } from './workedIn.js';

export { isSafeSessionId } from './transcripts.js';
export { isSafeAgentId } from './subagents.js';
export { ConversationCursorError, isWellFormedCursor } from './conversation.js';
export type { AgentRow } from './agents.js';
export type { RecentCall, RecentCalls } from './recentCalls.js';
export type { AwaySummary } from './transcripts.js';

/**
 * What the index read of a listed session's transcript on a poll that the snapshot doesn't carry,
 * for M5's recaps (src/recaps/): IndexerOptions.sessionFacts.
 */
export interface SessionFacts {
  /** Its transcript, which the recap engine reads its first prompt and compaction summary from (recapSources.ts). */
  file?: string;
  /** Whether its last turn has ended, by W69's rule (TranscriptInfo.turnEnded). */
  turnEnded?: boolean;
  /** Claude Code's newest recap of it (TranscriptInfo.awaySummary). */
  awaySummary?: AwaySummary;
  /** The end of its newest assistant message, with no prompt since (TranscriptInfo.assistantEnding, W210): the recap engine's word-for-word check of a hand-off. */
  assistantEnding?: string;
}

export interface IndexerOptions {
  /** Absolute paths. The indexer resolves them with realpath. */
  roots: string[];
  /** Poll interval in milliseconds. Default `DEFAULT_POLL_INTERVAL_MS`, 5000. */
  intervalMs?: number;
  /** Path or name of the claude binary. Default 'claude'. */
  claudeBin?: string;
  /**
   * True for a `claude agents` row to leave out of every snapshot: pitwall's
   * own relay session (W11, D8), which lists as interactive. A hook that
   * throws keeps the row.
   */
  exclude?: (row: AgentRow) => boolean;
  /** The latest message relayed to a session (W11), shown as its summary's `relay`. A hook that throws adds nothing. */
  relayExchange?: (sessionId: string) => RelayExchange | undefined;
  /** The latest thing the relay tried that nobody asked for (D8), shown as the snapshot's `relayAlert`. A hook that throws adds nothing. */
  relayAlert?: () => RelayAlert | undefined;
  /** Why pitwall stopped using its relay for this run (D8), shown as the snapshot's `relayOff`. A hook that throws adds nothing. */
  relayOff?: () => RelayOff | undefined;
  /**
   * The relay's session name, RELAY_NAME (D8), passed in: a session's SendMessage calls to it show in
   * its conversation as 'to-pitwall' entries (W46). Without it, they stay tool calls.
   */
  relayName?: string;
  /**
   * The supervisor's session name, SUPERVISOR_NAME (D4), passed in: a session's SendMessage calls to
   * it show as 'to-pitwall' entries with `recipient: 'supervisor'`, and Claude Code's refusal of one
   * in pitwall's words (W138). Without it, they stay tool calls and the refusal a generic notice.
   */
  supervisorName?: string;
  /**
   * Called after each poll whose `claude agents` listing succeeded, before the snapshot's listeners,
   * with what the index read of each listed session's transcript that the snapshot doesn't carry
   * (SessionFacts), by session id: for M5's recap engine. A hook that throws is ignored.
   */
  sessionFacts?: (facts: ReadonlyMap<string, SessionFacts>) => void;
  /**
   * Called on each poll whose `claude agents` listing succeeded, with the listing less pitwall's own
   * rows (`exclude`): for session lineage (W167), which tells a `/clear` from the same background job
   * listing a new session id. A hook that throws is ignored.
   */
  listing?: (result: Extract<AgentsResult, { ok: true }>) => void;
  /**
   * Where pitwall's own Stop notes are kept across restarts (W268, stopNotes.ts), such as
   * `$PITWALL_HOME/stop-notes.json`. Without it, they're kept in memory for the run, as W252 had them.
   */
  stopNotesFile?: string;
}

/** A session's own words the snapshot doesn't carry (W241), for the supervisor's search: untrusted text. */
export interface SessionFindText {
  /** The main transcript's first prompt. */
  firstPrompt?: string;
  /** A background job's first prompt, as its `state.json` keeps it across /clear. */
  jobIntent?: string;
  /** A background job's one-line status, from its `state.json`. */
  jobStatus?: string;
}

export interface Indexer {
  /** The latest snapshot, or undefined before the first poll completes. */
  latest(): IndexSnapshot | undefined;
  /**
   * The rows of the last `claude agents --json --all` that succeeded, unfiltered: sessions outside
   * the roots and pitwall's own included, which the snapshot leaves out. For the supervisor's
   * recipient gate (W120). Undefined before the first. Optional, so a stand-in can leave it out.
   */
  liveRows?(): readonly AgentRow[] | undefined;
  /** Called with every new snapshot. Returns an unsubscribe function. */
  subscribe(listener: (snapshot: IndexSnapshot) => void): () => void;
  /**
   * One page of a session's conversation, read from its transcript backwards:
   * the newest page, or the one before the `before` cursor. Undefined for a
   * session not in the latest snapshot, and for one with no transcript. Reads
   * at most about 8 MiB per page. Rejects with ConversationCursorError for a
   * cursor that's malformed ('invalid') or made for another version of the
   * file ('stale'), and never for anything else.
   */
  conversation(sessionId: string, before?: string): Promise<ConversationPage | undefined>;
  /**
   * The sub-agents of a session in the latest snapshot (W76), read afresh from its `subagents`
   * folder and what's new in its transcripts: running ones first, then the newest started, at most
   * SUBAGENTS_MAX. Undefined for a session not in the latest snapshot; an empty list for one with
   * no transcript or no sub-agents. Never rejects.
   */
  subagents(sessionId: string): Promise<SubagentList | undefined>;
  /**
   * One page of a sub-agent's own transcript (W76), as conversation() reads a session's: newest
   * first, with `before` cursors, and the page's sessionId the session's. Undefined for a session
   * not in the latest snapshot, and for an agent id that isn't one of the session's sub-agents by
   * a fresh listing of its folder. A sub-agent listed only by its meta file so far has an empty
   * page. Rejects with ConversationCursorError as conversation() does, and never for anything else.
   */
  subagentConversation(sessionId: string, agentId: string, before?: string): Promise<ConversationPage | undefined>;
  /**
   * A session in the latest snapshot's own words that the snapshot doesn't carry (W241), for the
   * supervisor's search only, all untrusted: its main transcript's first prompt (the worked-in scanner's),
   * and a background job's `intent` and `detail` (the job adapter's). Undefined for a session not
   * listed. Optional, so a stand-in can leave it out. Never throws.
   */
  findText?(sessionId: string): SessionFindText | undefined;
  /**
   * Whether a session in the latest snapshot had transcript entries from `fromMs` to `toMs` (W241),
   * to the worked-in scanner's ten minutes; undefined until it has been scanned. Never throws.
   */
  activeIn?(sessionId: string, fromMs: number, toMs: number): boolean | undefined;
  /**
   * The transcript file the index found for a session in the latest snapshot (W247): the transcript
   * reader's, which locate() found by the session's id, or the ended scanner's, named by a UUID. For the
   * supervisor's search_transcripts only. Undefined for a session not listed or with none. Never throws.
   */
  transcriptFile?(sessionId: string): string | undefined;
  /**
   * The newest tool calls and results in a listed session's transcript, or in its sub-agent's (W263), read
   * afresh: what a permission prompt is checked against. Undefined for a session not listed, a sub-agent
   * that isn't its own, and a transcript that can't be read. Optional, so a stand-in can leave it out. Never rejects.
   */
  recentCalls?(sessionId: string, agentId?: string): Promise<RecentCalls | undefined>;
  /**
   * Polls again as soon as it can: now, or straight after the poll that's running. For a change
   * pitwall made itself, such as resuming an ended session, so the snapshot shows it within a poll
   * rather than up to an interval later. Never throws.
   */
  pollSoon(): void;
  /**
   * Records that you resumed the session, or confirmed a restart of it, at `atMs`, milliseconds
   * since the epoch, and polls soon. Until its transcript has a prompt newer than that, it needs you
   * with NeedsYou's 'restarted', unless it's stale or finished. Kept in memory only, so it ends when
   * pitwall does, and dropped once the session is no longer listed. An unsafe id or a time that
   * isn't finite is ignored. Never throws.
   */
  noteRestart(sessionId: string, atMs: number): void;
  /**
   * Records that pitwall's Stop ended the session's job (W252), and polls soon. `claude stop` leaves a
   * job Claude Code calls `done` at `done`, so while its process stays gone the index lists it as
   * `stopped`, and it leaves Needs you as a stopped job does. Kept across restarts in the deps'
   * `stopNotes` (W268), or in memory for the run without one; dropped once a process started after `atMs`
   * runs it again (a resume), its transcript has activity after it, or it's no longer listed. An unsafe id is ignored. Never throws.
   */
  noteStopped?(sessionId: string, atMs: number): void;
  /**
   * Whether a running session's turn has ended, read afresh from its transcript's newest entries
   * by W69's rule (TranscriptInfo.turnEnded), for End session's idle check (W90, spike 005):
   * 'ended', 'running', or 'unknown' when the session isn't in the latest snapshot, has no
   * transcript pitwall has found, or its newest entries record no turn's end, as from an older
   * Claude Code or a turn longer than the window read. Reads the file once, outside the poll's own
   * reads. Never rejects.
   */
  turnState(sessionId: string): Promise<TurnState>;
  /**
   * How many of a session's sub-agents are running, by a scan that starts now
   * (SubagentTracker.runningFresh()), for End session's idle check (W90). Unlike subagents(), which
   * shows an empty list when it can't read them, this is undefined when it can't say: the session
   * isn't in the latest snapshot, there's no sub-agent tracker, or the scan couldn't read what it
   * needed. End counts undefined as working. Never rejects.
   */
  runningSubagents(sessionId: string): Promise<number | undefined>;
  stop(): void;
}

/** Indexer.turnState()'s answer. */
export type TurnState = 'ended' | 'running' | 'unknown';

/** Everything the poller depends on, so tests can replace any of it. */
export interface IndexerDeps {
  agents: AgentsSource;
  groups: GroupResolver;
  transcripts: TranscriptReader;
  /** Default `fs.promises.realpath`. */
  realpath?: Realpath;
  /** Milliseconds since the epoch. */
  now: () => number;
  /** For group labels outside their root, shown with `~`. */
  home: string;
  /** How many sessions are resolved and read at the same time. */
  concurrency: number;
  /**
   * The repos each session worked in (workedIn.ts), read synchronously on every poll, which never
   * waits for a scan. Without one, no session has workedIn.
   */
  workedIn?: WorkedInScanner;
  /**
   * The interactive sessions that have ended (ended.ts), read synchronously on every poll, which
   * never waits for a scan. A scan that finds a different set makes the index poll soon. Without
   * one, none are listed.
   */
  ended?: EndedScanner;
  /**
   * What each background job's `state.json` says it needs (jobs.ts), read on every poll for the
   * background rows that haven't finished. Without one, no job's file is read, and a blocked job
   * needs you as it did before W69 (NeedsYou's 'blocked').
   */
  jobs?: JobReader;
  /**
   * Each session's sub-agents (subagents.ts, W76): their running count, read synchronously on every
   * poll, which never waits for a scan; their list and transcripts; and the labels conversation
   * pages give their entries. A scan that changes a running count makes the index poll soon.
   * Without one, no session has subagentsRunning, and every list is empty.
   */
  subagents?: SubagentTracker;
  /**
   * pitwall's own Stop notes on disk (W268, stopNotes.ts): loaded when the index starts, saved when they
   * change. Without one, they're kept in memory for the run.
   */
  stopNotes?: StopNoteStore;
  /**
   * How each background job's process last ended, from Claude Code's daemon log (W268, daemonLog.ts),
   * read on every poll: a `done` job with no process that `claude stop` ended, from pitwall or a terminal,
   * is listed as `stopped`. Without one, only pitwall's own Stop is known.
   */
  daemonLog?: DaemonLogReader;
  /** Waits `ms`: the short wait for the daemon's log after a job loses its process (W268). Default setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * How long a poll waits for the daemon's log to say how a job ended, once the job has lost its process
 * since the last poll and the log has no end for it yet, and how often it reads the log meanwhile (W268's
 * live check, Claude Code 2.1.357): `claude stop` takes the pid out of the listing about 0.8 s before the
 * log writes `bg settled <id> (killed)`, so a poll between the two listed the job `done`, and W267 (a lead
 * hears when its worker starts, waits on you, or finishes) could tell a lead its worker finished just after
 * the lead stopped it. A lead's `claude stop` fires its PostToolUse hook, whose sooner poll (W264) lands in
 * that gap. Waiting holds back the whole poll, so it's short and only for a job that has just ended.
 */
export const DAEMON_SETTLE_WAIT_MS = 2_000;
export const DAEMON_SETTLE_STEP_MS = 250;

/**
 * Polls `claude agents --json --all` every `intervalMs`, keeps the sessions whose
 * cwd is under a root, groups them by repo and adds what their transcripts
 * say. Interactive sessions that have ended, which `claude agents` no longer
 * lists, are added from their transcripts (ended.ts). The first poll starts
 * straight away. Polls never overlap: a tick that comes while one is still
 * running is skipped, and pollSoon() runs one straight after. Listeners hear
 * about every completed poll, changed or not, including one whose source
 * failed, so a quiet but healthy index can be told apart from a stuck one by
 * `generatedAt`.
 */
export function startIndexer(options: IndexerOptions): Indexer {
  const now = Date.now;
  return createIndexer(options, {
    agents: createAgentsSource(options.claudeBin === undefined ? {} : { claudeBin: options.claudeBin }),
    groups: createGroupResolver({ now }),
    transcripts: createTranscriptReader({ now }),
    workedIn: createWorkedInScanner({ now }),
    ended: createEndedScanner({ now }),
    jobs: createJobReader(),
    subagents: createSubagentTracker({ now }),
    daemonLog: createDaemonLogReader(),
    ...(options.stopNotesFile === undefined ? {} : { stopNotes: createStopNoteStore(options.stopNotesFile) }),
    now,
    home: os.homedir(),
    concurrency: 8,
  });
}

/** `startIndexer` with its dependencies passed in. */
export function createIndexer(options: IndexerOptions, deps: IndexerDeps): Indexer {
  const intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const listeners = new Set<(snapshot: IndexSnapshot) => void>();
  let latest: IndexSnapshot | undefined;
  /** The last successful listing's rows, unfiltered (liveRows()). */
  let liveRows: readonly AgentRow[] | undefined;
  /** Each listed background job's `intent` and `detail` (W241), by the session id it's shown under, from the latest poll. */
  let jobTexts = new Map<string, JobText>();
  /** The session ids in `latest`: the only ones conversation() answers for. */
  let current = new Set<string>();
  /** Where the relay's messages came from, per transcript, for the conversation's 'to-pitwall' entries. */
  const relayBook = options.relayName === undefined ? undefined : new RelayAddressBook(options.relayName);
  /** The same for the supervisor's messages (W138). */
  const supervisorBook = options.supervisorName === undefined ? undefined : new RelayAddressBook(options.supervisorName);
  let running = false;
  let stopped = false;
  /** pollSoon() was called while a poll ran: poll again once it's done. */
  let soon = false;
  /** Session id to when you resumed it or confirmed its restart, in this run (noteRestart). */
  const restarts = new Map<string, number>();
  /** Session ids whose job pitwall's Stop ended (noteStopped, W252), kept across restarts in deps.stopNotes (W268). */
  const stops = new Map<string, number>(calls(() => deps.stopNotes?.load(deps.now()), undefined) ?? []);
  /** Short ids of the background jobs the last poll listed with a process, to see one that has just ended (W268). */
  const alive = new Set<string>();
  /** What deps.stopNotes last held, so it's written only when the notes change. */
  let savedStops = stopsKey(stops);
  const saveStops = () => {
    const key = stopsKey(stops);
    if (key === savedStops || deps.stopNotes === undefined) return;
    // A failed write keeps the notes in memory and tries again on the next change.
    if (calls(() => deps.stopNotes?.save(stops, deps.now()), false)) savedStops = key;
  };

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      let snapshot: IndexSnapshot;
      let facts: Map<string, SessionFacts> | undefined;
      let rows: readonly AgentRow[] | undefined;
      let texts: Map<string, JobText> | undefined;
      try {
        ({ snapshot, facts, rows, jobTexts: texts } = await poll(options, deps, latest, restarts, stops, alive));
      } catch (err) {
        // poll() handles every expected failure itself; this guards against bugs.
        const message = oneLine(err instanceof Error ? err.message : String(err));
        snapshot = {
          generatedAt: new Date(deps.now()).toISOString(),
          roots: latest?.roots ?? [],
          groups: latest?.groups ?? [],
          source: { ok: false, error: `index poll failed: ${message}` },
        };
      }
      if (stopped) return;
      saveStops();
      const alert = calls(() => options.relayAlert?.(), undefined);
      if (alert !== undefined) snapshot.relayAlert = alert;
      const off = calls(() => options.relayOff?.(), undefined);
      if (off !== undefined) snapshot.relayOff = off;
      if (facts !== undefined) {
        const told = facts;
        calls(() => options.sessionFacts?.(told), undefined);
      }
      latest = snapshot;
      if (rows !== undefined) liveRows = rows;
      if (texts !== undefined) jobTexts = texts;
      current = new Set(snapshot.groups.flatMap((group) => group.sessions.map((session) => session.sessionId)));
      relayBook?.retain(current);
      supervisorBook?.retain(current);
      for (const listener of [...listeners]) {
        try {
          listener(snapshot);
        } catch (err) {
          console.error('pitwall: an index listener threw:', err);
        }
      }
    } finally {
      running = false;
      if (soon && !stopped) {
        soon = false;
        void tick();
      }
    }
  }

  function pollSoon(): void {
    if (stopped) return;
    if (running) soon = true;
    else void tick();
  }

  const timer = setInterval(() => void tick(), intervalMs);
  // A scan that found sessions newly ended, or no longer ended, shows at the next poll: make that one soon.
  const unsubscribeEnded = deps.ended?.subscribe(pollSoon);
  // Likewise a sub-agent scan that changed a session's running count.
  const unsubscribeSubagents = deps.subagents?.subscribe(pollSoon);
  void tick();

  /** The labels for a session's conversation entries (W76), or none when they can't be had. */
  async function labelsOf(sessionId: string): Promise<SubagentLabels | undefined> {
    try {
      return await deps.subagents?.labels(sessionId);
    } catch {
      return undefined;
    }
  }

  return {
    latest: () => latest,
    liveRows: () => liveRows,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async conversation(sessionId, before) {
      if (!current.has(sessionId)) return undefined;
      const file = transcriptFile(deps, sessionId);
      if (file === undefined) return undefined;
      const subagents = await labelsOf(sessionId);
      return readPage(file, sessionId, before, {
        ...(relayBook === undefined ? {} : { relay: relayBook }),
        ...(supervisorBook === undefined ? {} : { supervisor: supervisorBook }),
        ...(subagents === undefined ? {} : { subagents }),
      });
    },
    findText(sessionId) {
      if (!current.has(sessionId)) return undefined;
      try {
        const firstPrompt = deps.workedIn?.firstPrompt?.(sessionId);
        const job = jobTexts.get(sessionId);
        return {
          ...(firstPrompt === undefined ? {} : { firstPrompt }),
          ...(job?.intent === undefined ? {} : { jobIntent: job.intent }),
          ...(job?.detail === undefined ? {} : { jobStatus: job.detail }),
        };
      } catch {
        return undefined;
      }
    },
    transcriptFile(sessionId) {
      if (!current.has(sessionId)) return undefined;
      try {
        return transcriptFile(deps, sessionId);
      } catch {
        return undefined;
      }
    },
    activeIn(sessionId, fromMs, toMs) {
      if (!current.has(sessionId)) return undefined;
      try {
        return deps.workedIn?.activeIn?.(sessionId, fromMs, toMs);
      } catch {
        return undefined;
      }
    },
    async subagents(sessionId) {
      if (!current.has(sessionId)) return undefined;
      const empty: SubagentList = { sessionId, subagents: [], truncated: false };
      try {
        return (await deps.subagents?.list(sessionId)) ?? empty;
      } catch {
        return empty;
      }
    },
    async subagentConversation(sessionId, agentId, before) {
      if (!current.has(sessionId) || !isSafeAgentId(agentId) || deps.subagents === undefined) return undefined;
      let found: { file?: string } | undefined;
      try {
        found = await deps.subagents.transcript(sessionId, agentId);
      } catch {
        return undefined;
      }
      if (found === undefined) return undefined;
      // Listed by its meta file, with no transcript yet: nothing to page, and no page to be before.
      if (found.file === undefined) return before === undefined ? { sessionId, entries: [] } : undefined;
      const subagents = await labelsOf(sessionId);
      return readPage(found.file, sessionId, before, { sidechain: true, noFollow: true, ...(subagents === undefined ? {} : { subagents }) });
    },
    async recentCalls(sessionId, agentId) {
      if (!current.has(sessionId)) return undefined;
      try {
        if (agentId === undefined) {
          const file = transcriptFile(deps, sessionId);
          return file === undefined ? undefined : await readRecentCalls(file, false);
        }
        if (!isSafeAgentId(agentId)) return undefined;
        const file = (await deps.subagents?.transcript(sessionId, agentId))?.file;
        return file === undefined ? undefined : await readRecentCalls(file, true);
      } catch {
        return undefined;
      }
    },
    pollSoon,
    async turnState(sessionId) {
      if (!current.has(sessionId)) return 'unknown';
      const file = deps.transcripts.transcriptFile(sessionId);
      if (file === undefined) return 'unknown';
      try {
        const turnEnded = (await readNewestEntries(file))?.info.turnEnded;
        return turnEnded === true ? 'ended' : turnEnded === false ? 'running' : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    async runningSubagents(sessionId) {
      if (!current.has(sessionId) || deps.subagents === undefined) return undefined;
      try {
        return await deps.subagents.runningFresh(sessionId);
      } catch {
        return undefined;
      }
    },
    noteStopped(sessionId, atMs) {
      if (stopped || !isSafeSessionId(sessionId) || !Number.isFinite(atMs)) return;
      stops.set(sessionId, atMs);
      saveStops();
      pollSoon();
    },
    noteRestart(sessionId, atMs) {
      if (stopped || !isSafeSessionId(sessionId) || !Number.isFinite(atMs)) return;
      restarts.set(sessionId, atMs);
      pollSoon();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      listeners.clear();
      unsubscribeEnded?.();
      unsubscribeSubagents?.();
      deps.workedIn?.stop();
      deps.ended?.stop();
      deps.subagents?.stop();
    },
  };
}

/**
 * One page of a transcript, for conversation() and subagentConversation(): the newest page is tried
 * twice, in case the file shrank while it was read. Rejects only with ConversationCursorError.
 */
async function readPage(file: string, sessionId: string, before: string | undefined, options: ConversationReadOptions): Promise<ConversationPage | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await readConversationPage(file, sessionId, before, options))?.page;
    } catch (err) {
      if (err instanceof ConversationCursorError) throw err;
      if (before !== undefined) return undefined;
    }
  }
  return undefined;
}

/** A session's transcript: the reader's for a listed session, the ended scanner's for an ended one. */
function transcriptFile(deps: IndexerDeps, sessionId: string): string | undefined {
  return deps.transcripts.transcriptFile(sessionId) ?? deps.ended?.file(sessionId);
}

async function poll(
  options: IndexerOptions,
  deps: IndexerDeps,
  previous: IndexSnapshot | undefined,
  restarts: Map<string, number>,
  stops: Map<string, number> = new Map(),
  alive: Set<string> = new Set(),
): Promise<{ snapshot: IndexSnapshot; facts?: Map<string, SessionFacts>; rows?: readonly AgentRow[]; jobTexts?: Map<string, JobText> }> {
  const resolvedRoots = await resolveRoots(options.roots, deps.realpath);
  const result = await deps.agents.list();
  const nowMs = deps.now();
  const generatedAt = new Date(nowMs).toISOString();
  /** A note stoppedHere() drops for the job's own reason, which the notes file mustn't bring back (W268). */
  const forgetStop = (sessionId: string, atMs: number) => calls(() => deps.stopNotes?.forget(sessionId, atMs), undefined);

  if (!result.ok) {
    // Keep the last known sessions, flagged by the source error, rather than
    // blanking the list because one call failed.
    const source: SourceHealth = { ok: false, error: result.error };
    return { snapshot: { generatedAt, roots: resolvedRoots, groups: previous?.groups ?? [], source } };
  }
  const facts = new Map<string, SessionFacts>();
  const jobTexts = new Map<string, JobText>();
  // W268: how each job's process last ended, by the daemon's log; none when there's no reader or it fails.
  let settles = await settlesOf(deps.daemonLog);
  // A job that lost its process since the last poll, with no end in the log yet: wait a little for the log.
  const justEnded = result.rows.filter(
    (row) => row.kind === 'background' && row.state === 'done' && row.pid === undefined && row.shortId !== undefined && alive.has(row.shortId),
  );
  const unsettled = () => justEnded.some((row) => !settledSince(row, settles));
  for (let waited = 0; deps.daemonLog !== undefined && waited < DAEMON_SETTLE_WAIT_MS && unsettled(); waited += DAEMON_SETTLE_STEP_MS) {
    await (deps.sleep ?? sleep)(DAEMON_SETTLE_STEP_MS);
    settles = await settlesOf(deps.daemonLog);
  }
  alive.clear();
  for (const row of result.rows) if (row.kind === 'background' && row.pid !== undefined && row.shortId !== undefined) alive.add(row.shortId);

  // Every session `claude agents --all` lists, those left out below included, and those in rows
  // parseAgentRows() skipped, such as one with an unknown kind (W81): none of them has ended.
  const listed = listedSessionIds(result);
  const rows = result.rows.filter((row) => !calls(() => options.exclude?.(row), false));
  // Session lineage (W167): the listing without pitwall's own rows, before anything is placed. A hook that throws is ignored.
  // It gets the ids `claude agents` lists, as Claude Code's CLI does, not the latest ones shown below (W245).
  calls(() => options.listing?.({ ...result, rows }), undefined);
  // The latest sessions tried for a stopped job, found or not, kept in the transcript reader so a
  // missing one isn't searched for on every poll (W245).
  const tried = new Set<string>();
  const placed = await mapLimit(rows, deps.concurrency, async (listedRow): Promise<PlacedSession | undefined> => {
    const { path: cwd, missing } = await inspectCwd(listedRow.cwd, deps.realpath);
    const root = matchRoot(cwd, resolvedRoots);
    if (root === undefined) return undefined;
    // A cwd that has gone fails `git -C`, so it groups as a plain directory.
    const [group, { row: foundRow, transcript, state }] = await Promise.all([
      deps.groups.resolve(cwd),
      (async () => {
        const state = await readJobState(deps, listedRow);
        const latest = latestSessionOf(listedRow, state);
        // Never onto an id the listing already gives another row, such as a copy resumed under the
        // latest id: two rows with one id would let Stop or Remove on one reach the other (W245's review, M1).
        if (latest !== undefined && !listed.has(latest)) {
          tried.add(latest);
          // Only once its transcript is found, as locate() finds one: never from a path in state.json.
          const read = await deps.transcripts.read(latest, [listedRow.cwd, cwd]);
          if (read.transcript !== 'missing') return { row: { ...listedRow, sessionId: latest }, transcript: read, state };
        }
        return { row: listedRow, transcript: await deps.transcripts.read(listedRow.sessionId, [listedRow.cwd, cwd]), state };
      })(),
    ]);
    const row = stoppedElsewhere(stoppedHere(stops, foundRow, listedRow.sessionId, transcript.lastActivityAt, forgetStop), settles, transcript.lastActivityAt);
    const job = await readJob(deps, row, state);
    if (state?.text !== undefined) jobTexts.set(row.sessionId, state.text);
    const restartedAtMs = restarts.get(row.sessionId);
    const summary = toSessionSummary(row, transcript, nowMs, {
      cwdMissing: missing,
      ...(job === undefined ? {} : { job }),
      ...(restartedAtMs === undefined ? {} : { restartedAtMs }),
    });
    // W232, W254: whether Clear and continue may type into a running job now, by the server's rule, and the
    // tasks it still runs, so the hand-off's card can say why it waits. The server reads both again on the click.
    if (summary.alive && row.kind === 'background') {
      summary.clearVerdict = clearVerdict({
        state: row.state,
        status: row.status,
        waitingFor: row.waitingFor,
        replyWait: state?.replyWait?.(row.sessionId) ?? 'unknown',
        inFlight: state?.inFlight?.(row.sessionId) ?? 'unknown',
      });
      const tasks = state?.tasks?.(row.sessionId);
      if (tasks !== undefined) summary.jobTasks = tasks;
    }
    // W238: a job that entered a worktree stays in it across /clear; the row and the Session view say so.
    if (row.kind === 'background' && state?.worktree !== undefined) summary.worktreePin = { path: state.worktree.path, startedIn: state.worktree.startedIn };
    if (row.sessionId !== listedRow.sessionId) summary.listedSessionId = listedRow.sessionId;
    // A prompt since the restart ends its wait for good, even if the transcript can't be read later.
    if (restartedAtMs !== undefined && !restartHolds(restartedAtMs, transcript)) restarts.delete(row.sessionId);
    const relay = calls(() => options.relayExchange?.(row.sessionId), undefined);
    if (relay !== undefined) summary.relay = relay;
    facts.set(row.sessionId, factsOf(deps.transcripts.transcriptFile(row.sessionId), transcript));
    return { root, group, summary };
  });

  const live = placed.filter((p): p is PlacedSession => p !== undefined);
  // A job shown under its latest session is listed, as far as ended sessions go: never an ended row too.
  for (const p of live) listed.add(p.summary.sessionId);
  deps.transcripts.retain(new Set([...live.map((p) => p.summary.sessionId), ...tried]));
  deps.jobs?.retain(new Set(rows.flatMap((row) => (row.shortId === undefined ? [] : [row.shortId]))));
  const kept = [...live, ...(await placeEnded(listed, resolvedRoots, options, deps, nowMs, facts))];
  deps.groups.prune();
  // W200: the git repo each session started in, so a mention can own a PR inside the PR's repo (prOwner()).
  for (const p of kept) if (p.group.kind === 'git') p.summary.repoKey = p.group.key;
  addWorkedIn(kept, resolvedRoots, deps);
  addSubagentsRunning(kept, deps);
  // A restart is noted only for a session in the snapshot, so one no longer listed won't come back.
  const keptIds = new Set(kept.map((p) => p.summary.sessionId));
  for (const id of restarts.keys()) if (!keptIds.has(id)) restarts.delete(id);
  // Not forgotten in the notes file: a pitwall with other roots doesn't list the job, so the one that does
  // keeps its note (W268's review).
  for (const id of stops.keys()) if (!keptIds.has(id)) stops.delete(id);

  for (const id of facts.keys()) if (!keptIds.has(id)) facts.delete(id);

  return { snapshot: { generatedAt, roots: resolvedRoots, groups: buildGroups(kept, deps.home), source: { ok: true } }, facts, rows: result.rows, jobTexts };
}

/** SessionFacts from a session's transcript file and what was read of it. */
function factsOf(file: string | undefined, transcript: TranscriptInfo): SessionFacts {
  const facts: SessionFacts = {};
  if (file !== undefined) facts.file = file;
  if (transcript.turnEnded !== undefined) facts.turnEnded = transcript.turnEnded;
  if (transcript.awaySummary !== undefined) facts.awaySummary = { ...transcript.awaySummary };
  if (transcript.assistantEnding !== undefined) facts.assistantEnding = transcript.assistantEnding;
  return facts;
}

/**
 * The interactive sessions that have ended (ended.ts), as the last scan found them, less any this
 * poll's `claude agents --all` lists, so a session is never both. Hands the scanner this poll's
 * listing, which starts a scan without waiting for it. Each is placed as a listed session is: its
 * start directory's realpath under a root, its group, and toSessionSummary with SummaryExtras.ended,
 * kind 'interactive' and no process. Nothing here can fail the poll.
 */
async function placeEnded(
  listed: ReadonlySet<string>,
  roots: readonly string[],
  options: IndexerOptions,
  deps: IndexerDeps,
  nowMs: number,
  facts: Map<string, SessionFacts>,
): Promise<PlacedSession[]> {
  const scanner = deps.ended;
  if (scanner === undefined) return [];
  let sessions: EndedSession[];
  try {
    scanner.track(listed, roots);
    sessions = scanner.sessions(listed, nowMs);
  } catch {
    return [];
  }
  const placed = await mapLimit(sessions, deps.concurrency, async (ended): Promise<PlacedSession | undefined> => {
    // sessions() leaves out what `listed` names; this keeps "never both" true whatever the scanner does.
    if (listed.has(ended.sessionId)) return undefined;
    const row: AgentRow = { sessionId: ended.sessionId, name: ended.name, kind: 'interactive', cwd: ended.cwd, startedAt: ended.startedAt };
    if (calls(() => options.exclude?.(row), false)) return undefined;
    // Afresh, as for a listed session: the scan's root check may be a scan old.
    const { path: cwd, missing } = await inspectCwd(ended.cwd, deps.realpath);
    const root = matchRoot(cwd, roots);
    if (root === undefined) return undefined;
    const group = await deps.groups.resolve(cwd);
    const summary = toSessionSummary(row, ended.transcript, nowMs, { cwdMissing: missing, ended: true });
    const relay = calls(() => options.relayExchange?.(ended.sessionId), undefined);
    if (relay !== undefined) summary.relay = relay;
    facts.set(ended.sessionId, factsOf(ended.file, ended.transcript));
    return { root, group, summary };
  });
  return placed.filter((p): p is PlacedSession => p !== undefined);
}

/**
 * Hands the scanner this poll's sessions, which queues their scans without waiting for them, and
 * adds what earlier scans found to their summaries: the repos each worked in, each labelled as its
 * group is or would be, with the root that group sits under or would (W42), and its PR links (W94).
 * It never moves a session: the snapshot lists each only where it started (W39), and the web UI
 * groups it by the viewer's Group sessions by, in Preferences (W59). A session seen for the first
 * time has no workedIn or prLinks until a later poll. Nothing here can fail the poll.
 */
/** The transcript's links, then the job file's 'linked' ones (W225) for PRs it has no 'linked' link to. */
export function withJobLinks(transcript: PrLink[], job: readonly PrLink[] | undefined): PrLink[] {
  if (job === undefined || job.length === 0) return transcript;
  const has = new Set(transcript.filter((link) => link.kind === 'linked').map((link) => `${link.repo}#${link.number}`));
  return [...transcript, ...job.filter((link) => !has.has(`${link.repo}#${link.number}`))];
}

function addWorkedIn(kept: PlacedSession[], roots: readonly string[], deps: IndexerDeps): void {
  const scanner = deps.workedIn;
  if (scanner === undefined) return;
  try {
    scanner.track(
      kept.map(({ root, group, summary }) => ({
        sessionId: summary.sessionId,
        file: transcriptFile(deps, summary.sessionId),
        // A session started in no repo has the root's group or a directory's, which no repo matches.
        startKey: group.kind === 'git' ? group.key : root,
      })),
      roots,
    );
    for (const { summary } of kept) {
      const repos = scanner.workedIn(summary.sessionId);
      // The label buildGroups would give the repo's group, and the root that group would sit under,
      // which the web UI needs to list the session under a repo with no group (W42).
      if (repos !== undefined && repos.length > 0) {
        summary.workedIn = repos.map(({ key, root, calls, changes, lastAt }) => ({ key, label: groupLabel(key, root, deps.home), root, calls, changes, lastAt }));
      }
      // Copies, so a snapshot never shares the scanner's objects. The job file's links (W225) stay, after the
      // transcript's, for the PRs the transcript has no 'linked' link to.
      const links = scanner.prLinks(summary.sessionId);
      if (links !== undefined && links.length > 0) summary.prLinks = withJobLinks(links.map((link) => ({ ...link })), summary.prLinks);
    }
  } catch {
    // What was added stays, and the poll goes on: a scanner failure only leaves workedIn and prLinks out.
  }
}

/**
 * Hands the sub-agent tracker this poll's sessions, which queues scans of the live ones without
 * waiting for them, and adds each live session's running count from earlier scans, when it's at
 * least 1 (SessionSummary.subagentsRunning). A session seen for the first time has none until its
 * first scan, which makes the index poll soon. Nothing here can fail the poll.
 */
function addSubagentsRunning(kept: PlacedSession[], deps: IndexerDeps): void {
  const tracker = deps.subagents;
  if (tracker === undefined) return;
  try {
    tracker.track(
      kept.map(({ summary }) => ({
        sessionId: summary.sessionId,
        file: transcriptFile(deps, summary.sessionId),
        alive: summary.alive,
        ...(summary.pid === undefined ? {} : { pid: summary.pid }),
        startedAt: summary.startedAt,
      })),
    );
    for (const { summary } of kept) {
      // Read for every session, so the tracker knows what the snapshot shows: 0 for one not alive.
      const running = tracker.running(summary.sessionId);
      if (summary.alive && running >= 1) summary.subagentsRunning = running;
    }
  } catch {
    // What was added stays, and the poll goes on.
  }
}

/**
 * The row as the index lists it once pitwall's Stop ended its job (W252, Indexer.noteStopped()): `claude
 * stop` leaves a `done` job at `done`, which keepsOwnNeeds() would read as a job that ended by itself, so
 * while its process stays gone it's `stopped`. A process started after the stop (a resume; the listing's
 * `startedAt` is its start) drops the note; one listed with an older start is the stopped one still exiting.
 * So does transcript activity after the stop (`lastActivityAt`, W252's review): the job took a turn since,
 * so the stop no longer says what it left for you. Each note dropped for one of these reasons goes to
 * `forget`, so the notes file doesn't bring it back (W268); a note pruned because the job isn't listed doesn't.
 */
export function stoppedHere(stops: Map<string, number>, row: AgentRow, listedId: string, lastActivityAt?: string, forget?: (sessionId: string, atMs: number) => void): AgentRow {
  const id = stops.has(row.sessionId) ? row.sessionId : stops.has(listedId) ? listedId : undefined;
  if (id === undefined) return row;
  const stoppedAt = stops.get(id) ?? 0;
  const activity = lastActivityAt === undefined ? Number.NaN : Date.parse(lastActivityAt);
  const drop = () => {
    stops.delete(id);
    forget?.(id, stoppedAt);
  };
  if (Number.isFinite(activity) && activity > stoppedAt) {
    drop();
    return row;
  }
  if (row.pid !== undefined) {
    const started = Date.parse(row.startedAt);
    if (!Number.isFinite(started) || started > stoppedAt) drop();
    return row;
  }
  return row.state === 'done' ? { ...row, state: 'stopped' } : row;
}

/**
 * The row as the index lists it once `claude stop` ended its job, from pitwall or a terminal (W268), by
 * the daemon's log (daemonLog.ts): a background job Claude Code lists as `done`, with no process, whose
 * last end since its latest start (the listing's `startedAt`) is `killed` is `stopped`, so it leaves Needs
 * you as a stopped job does. Not when its transcript has activity after that end: the stop no longer says
 * what it left for you. One that ended any other way, such as the daemon's idle exit, stays `done` and
 * keeps its own Needs you reasons (W252).
 */
export function stoppedElsewhere(row: AgentRow, settles: ReadonlyMap<string, DaemonSettle>, lastActivityAt?: string): AgentRow {
  if (row.kind !== 'background' || row.state !== 'done' || row.pid !== undefined || row.shortId === undefined) return row;
  const settle = settles.get(row.shortId);
  if (settle?.how !== 'killed') return row;
  const started = Date.parse(row.startedAt);
  if (Number.isFinite(started) && settle.atMs < started) return row;
  const activity = lastActivityAt === undefined ? Number.NaN : Date.parse(lastActivityAt);
  if (Number.isFinite(activity) && activity > settle.atMs) return row;
  return { ...row, state: 'stopped' };
}

/** The daemon's log has an end for `row`'s job since its latest start (the listing's `startedAt`). */
function settledSince(row: AgentRow, settles: ReadonlyMap<string, DaemonSettle>): boolean {
  const settle = row.shortId === undefined ? undefined : settles.get(row.shortId);
  if (settle === undefined) return false;
  const started = Date.parse(row.startedAt);
  return !Number.isFinite(started) || settle.atMs >= started;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function settlesOf(reader: DaemonLogReader | undefined): Promise<ReadonlyMap<string, DaemonSettle>> {
  try {
    return (await reader?.settles()) ?? new Map();
  } catch {
    return new Map();
  }
}

/** The notes as one string, to tell whether they changed. */
function stopsKey(stops: ReadonlyMap<string, number>): string {
  return [...stops].map(([id, at]) => `${id}=${at}`).sort().join(',');
}

/**
 * What a background row's job file says it needs, for one that hasn't finished: a finished session
 * never needs you, so its file isn't read. Undefined with no reader, for an interactive row, and for
 * a row with no short id.
 */
async function readJob(deps: IndexerDeps, row: AgentRow, state: JobState | undefined): Promise<JobNeeds | undefined> {
  if (deps.jobs === undefined || row.kind !== 'background' || row.shortId === undefined) return undefined;
  if (isFinished({ kind: row.kind, alive: row.pid !== undefined, pid: row.pid, state: row.state })) return undefined;
  try {
    // The file this poll already read, when the reader gives it; read() otherwise, as a stand-in's is.
    return state !== undefined ? state.needs(row.sessionId) : await deps.jobs.read(row.shortId, row.sessionId);
  } catch {
    return { kind: 'unknown' };
  }
}

/** A background row's job file, read once a poll through the reader's cache (W245). Undefined when there's none to read. */
async function readJobState(deps: IndexerDeps, row: AgentRow): Promise<JobState | undefined> {
  if (deps.jobs?.state === undefined || row.kind !== 'background' || row.shortId === undefined) return undefined;
  try {
    return await deps.jobs.state(row.shortId);
  } catch {
    return undefined;
  }
}

/**
 * The latest session of a job `claude agents` lists under its first (W245): a stopped job that was
 * `/clear`ed is listed under state.json's `sessionId`, a running one under its `resumeSessionId`.
 * Undefined unless the row's id is the file's first and the file names a different latest, both
 * canonical UUIDs (parseJobSessionIds()). Its transcript must still be found before the row moves.
 */
export function latestSessionOf(row: AgentRow, state: JobState | undefined): string | undefined {
  const ids = state?.ids;
  if (ids?.latest === undefined || ids.first !== row.sessionId || ids.latest === row.sessionId) return undefined;
  return ids.latest;
}

/** A hook's answer, or `fallback` when it throws or answers nothing, so one bad hook can't break a poll. */
function calls<T>(hook: () => T | undefined, fallback: T): T {
  try {
    return hook() ?? fallback;
  } catch {
    return fallback;
  }
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}
