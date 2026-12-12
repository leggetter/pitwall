// Spin-off proposals (W163; docs/design-system.md, 4: Spin-off proposals): a session proposes a new
// session (SessionSummary.spinOff), and you start it. Each proposal is a card in Needs you, naming the
// session that asked, with its folder, its name and the whole prompt (SpinOffCards.tsx), and counts
// wherever Needs you counts: its item's badge, the root tabs' and the page title.
//
// - Start asks the server to check the proposal (checkSpinOff(), spinOffPath()), by spawn_session's
//   checks, then opens New session filled in with what it checked, to read and change before it runs.
//   Nothing starts without New session's own Start session.
// - Dismiss takes the card away; so does starting it. Since W212 the server keeps both
//   ($PITWALL_HOME/spin-offs.json, src/server/spinOffs.ts) and marks the proposal `settled` on the
//   snapshot, so every page agrees, and it also settles a proposal when a session with its name and
//   folder began after it, however it was started. A new proposal from the same session, with another
//   key, shows again. The browser's pitwall.spinOffs.v1, "<session id>:<key>" entries (the key a hash
//   of the block, never its text), is read once and sent to the server, then emptied.
// - The index clears a proposal when the session's next turn ends without one, or a prompt comes.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { endsWithBackslash, isOwnHandoff } from '../../src/shared/handoff.js';
import { clearAndContinuePath, continuedPath, conversationSpinOffPath, SPIN_OFF_MIGRATE_MAX, SPIN_OFF_MIGRATE_PATH, spinOffPath, spinOffSettlePath, type AutoContinueNote, type ClearAndContinueResult, type JobTasks, type NewSessionStarted, type SessionGroup, type SessionSummary, type SpinOff, type SpinOffCheck } from '../../src/shared/protocol.js';
import type { ApiClient } from './api.js';
import { browserStorage, type StorageSource } from './groupState.js';
import { plainText, shortenHome } from './format.js';
import { activityMs } from './sessions.js';
import { worktreePinOf } from './worktreePin.js';
import { sessionNeedsYou, type Work } from './work.js';

export const SPIN_OFFS_KEY = 'pitwall.spinOffs.v1';

/** The most dismissals kept: a few weeks of proposals, at about 55 bytes each. */
export const SPIN_OFFS_CAP = 200;

/** A session id, a colon and a 16-hex key: longer isn't one. */
const MAX_ENTRY_LENGTH = 300;

/** A proposal and the session that made it, as Needs you lists them. */
export interface ListedSpinOff {
  session: SessionSummary;
  spinOff: SpinOff;
}

/** How a dismissal is stored: the session's id and the proposal's key. */
export const spinOffId = (sessionId: string, key: string): string => `${sessionId}:${key}`;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isEntry = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= MAX_ENTRY_LENGTH;

function capped(entries: readonly string[]): string[] {
  const unique = [...new Set(entries)];
  return unique.length > SPIN_OFFS_CAP ? unique.slice(unique.length - SPIN_OFFS_CAP) : unique;
}

/** The dismissed proposals, oldest first: none when nothing is stored, storage throws, or the value isn't version 1's shape. */
export function readDismissed(storage: StorageSource = browserStorage): string[] {
  try {
    const raw = storage()?.getItem(SPIN_OFFS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.v !== 1 || !Array.isArray(parsed.dismissed)) return [];
    return capped((parsed.dismissed as unknown[]).filter(isEntry));
  } catch {
    return [];
  }
}

export interface DismissedSpinOffs {
  /** Settled in this page since it loaded, ahead of the server's word on the snapshot: "<session id>:<key>". */
  set: ReadonlySet<string>;
  /** Dismiss the proposal: it goes at once, and the server keeps it, so every page agrees (W212). */
  dismiss: (sessionId: string, key: string) => void;
  /** The proposal was started from its card: as dismiss, but kept as started. */
  start: (sessionId: string, key: string) => void;
}

/**
 * The proposals settled from this page, and a way to settle one (W212). The server keeps each Start and
 * Dismiss ($PITWALL_HOME/spin-offs.json) and marks the proposal `settled` on the snapshot, which is what
 * every page, on every port, goes by; `set` only covers the moment before the snapshot says so. The
 * dismissals the browser kept before W212 are sent to the server once, then emptied here.
 */
export function useDismissedSpinOffs(api: ApiClient | undefined, storage: StorageSource = browserStorage): DismissedSpinOffs {
  const [entries, setEntries] = useState<ReadonlySet<string>>(() => new Set(readDismissed(storage)));

  useEffect(() => {
    if (api === undefined) return;
    const old = readDismissed(storage);
    if (old.length === 0) return;
    let live = true;
    void api.post(SPIN_OFF_MIGRATE_PATH, { dismissed: old.slice(-SPIN_OFF_MIGRATE_MAX) }).then(
      (result) => {
        if (!live || result.kind !== 'ok') return;
        try {
          storage()?.setItem(SPIN_OFFS_KEY, JSON.stringify({ v: 1, dismissed: [] }));
        } catch {
          // Blocked: it's sent again next time, which the server takes as nothing new.
        }
      },
    );
    return () => {
      live = false;
    };
  }, [api, storage]);

  const settle = useCallback(
    (sessionId: string, key: string, how: 'started' | 'dismissed') => {
      setEntries((current) => new Set(current).add(spinOffId(sessionId, key)));
      // A dismissal the server didn't take brings the card back; a start stays hidden (the server's matcher is the backstop).
      if (api === undefined) return;
      void api.post(spinOffSettlePath(sessionId), { key, how }).then((result) => {
        if (result.kind === 'ok' || how === 'started') return;
        setEntries((current) => {
          const next = new Set(current);
          next.delete(spinOffId(sessionId, key));
          return next;
        });
      });
    },
    [api],
  );
  const dismiss = useCallback((sessionId: string, key: string) => settle(sessionId, key, 'dismissed'), [settle]);
  const start = useCallback((sessionId: string, key: string) => settle(sessionId, key, 'started'), [settle]);
  return useMemo(() => ({ set: entries, dismiss, start }), [entries, dismiss, start]);
}

/**
 * The groups' proposals that wait on you, each session once, newest activity first: not dismissed,
 * and not a stale session's, which the index never gives one anyway.
 */
export function openSpinOffs(groups: readonly Pick<SessionGroup, 'sessions'>[], dismissed: ReadonlySet<string>): ListedSpinOff[] {
  const seen = new Set<string>();
  const listed: ListedSpinOff[] = [];
  for (const group of groups) {
    for (const session of group.sessions) {
      if (seen.has(session.sessionId)) continue;
      seen.add(session.sessionId);
      const { spinOff } = session;
      if (spinOff === undefined || spinOff.settled !== undefined || session.stale || dismissed.has(spinOffId(session.sessionId, spinOff.key))) continue;
      listed.push({ session, spinOff });
    }
  }
  return listed.sort((a, b) => activityMs(b.session) - activityMs(a.session));
}

/**
 * How many of `listed` add to a Needs you count: not a proposal whose session already counts there
 * as a row that needs you, so each session counts once (W163). Its card still shows.
 */
export function spinOffCount(listed: readonly ListedSpinOff[], work: Work): number {
  return listed.filter(({ session }) => !sessionNeedsYou(session, work)).length;
}

/** What a check came to: New session's prefill, or why not, in pitwall's words. */
export type SpinOffOutcome = { kind: 'checked'; cwd: string; name?: string; prompt: string; reportsBack?: true } | { kind: 'failed'; error: string };

export const SPIN_OFF_UNEXPECTED = "pitwall didn't check the proposal: it didn't answer as expected.";

function asCheck(body: unknown): SpinOffCheck | undefined {
  if (!isRecord(body)) return undefined;
  if (body.ok === false && typeof body.error === 'string') return { ok: false, error: body.error };
  if (body.ok !== true || typeof body.cwd !== 'string' || typeof body.prompt !== 'string') return undefined;
  if (body.name !== undefined && typeof body.name !== 'string') return undefined;
  return { ok: true, cwd: body.cwd, prompt: body.prompt, ...(typeof body.name === 'string' ? { name: body.name } : {}), ...(body.reportsBack === true ? { reportsBack: true as const } : {}) };
}

/** Asks the server to check `sessionId`'s proposal `key` before New session opens with it. Never rejects. */
export async function checkSpinOff(api: ApiClient, sessionId: string, key: string, from: 'snapshot' | 'conversation' = 'snapshot'): Promise<SpinOffOutcome> {
  // 'conversation' (W209): a block in the Conversation tab, which the server finds in the transcript.
  const result = await api.post(from === 'conversation' ? conversationSpinOffPath(sessionId) : spinOffPath(sessionId), { key });
  if (result.kind === 'unauthorized') return { kind: 'failed', error: "pitwall didn't accept the page's key. Reload the page." };
  const body = asCheck(result.body);
  if (body === undefined) return { kind: 'failed', error: SPIN_OFF_UNEXPECTED };
  if (!body.ok) return { kind: 'failed', error: body.error };
  return { kind: 'checked', cwd: body.cwd, prompt: body.prompt, ...(body.name === undefined ? {} : { name: body.name }), ...(body.reportsBack === true ? { reportsBack: true as const } : {}) };
}

/** The card's heading: the session that asked, by name. */
export const spinOffTitle = (name: string): string => `${name} proposes a new session`;

/** A hand-off card's heading (W210): the session that handed off, by name. */
export const handoffTitle = (name: string): string => `${name} handed off to free up context`;

/** A continuation's heading when Clear and continue is on offer (W217): it carries on in the same job. */
export const continuationTitle = (name: string): string => `${name} handed off, and can carry on in the same job`;

/** What Start does, under the heading. */
export const SPIN_OFF_NOTE = 'Start opens New session filled in with this, to read and change before it runs. Nothing starts until you start it there.';

/** Under the heading of one pitwall couldn't read: why, then what to do. */
export const SPIN_OFF_UNREADABLE = "pitwall found a proposal it won't show:";
export const SPIN_OFF_UNREADABLE_NEXT = 'Open the session to read it, or ask it to propose it again.';

// --- A worker that reports back (W218 piece 3) ------------------------------------------------------

/** What a card says about a block's `reports-back: yes`: undefined for a plain spin-off or a hand-off, else which of the three it comes to. */
export type WorkerCardNote = { kind: 'worker' } | { kind: 'not-a-lead' } | { kind: 'unconfirmed-lead' } | { kind: 'is-a-worker' };

/**
 * Whether the proposal asks for a worker of the session that proposed it, and whether that session can
 * have one (it is a lead you set, by `lead.trusted`). The server decides again when it starts: the
 * lead is always the proposing session, resolved through its trusted tree, never a name in the block.
 */
export function workerCardNote(sessionId: string, spinOff: SpinOff, state: LeadState): WorkerCardNote | undefined {
  if (spinOff.kind !== 'proposal' || spinOff.reportsBack !== true || isOwnHandoff(sessionId, spinOff)) return undefined;
  return { kind: workerStartKind(state) };
}

/**
 * Which of the four a proposing session comes to, for a block that asks for a worker. AppShell decides it
 * once, when Start is clicked, and keeps it (the security review's F2), so the dialog doesn't change under
 * what's typed if the lead is unmarked or drops out while it's open.
 */
export function workerStartKind(state: LeadState): WorkerCardNote['kind'] {
  if (state.isWorker) return 'is-a-worker';
  if (state.trustedLead) return 'worker';
  return state.unconfirmedLead ? 'unconfirmed-lead' : 'not-a-lead';
}

/** Why Start begins a plain session for a block that asked to report back, after the proposing session's name (the plain New session's warning). */
export const WORKER_NOT_STARTED: Record<Exclude<WorkerCardNote['kind'], 'worker'>, string> = {
  'not-a-lead': 'isn’t a lead you set, so it can’t have workers. Choose Make lead on it first',
  'unconfirmed-lead': 'shows as a lead, but you haven’t confirmed it, so it can’t have workers yet. Choose Confirm as lead on it first',
  'is-a-worker': 'is a worker, so it can’t have workers',
};

// W239: a card whose proposing session isn't a lead you set offers to make it one, or confirm it, and start
// the worker in the same click. A worker proposer keeps the plain Start only (W218's one level).

/** Whether a card offers W239's action: only for a session that could be a lead (not a worker, not a lead you set already). */
export const offersLeadAndStart = (kind: WorkerCardNote['kind'] | undefined): kind is LeadAndStartKind => kind === 'not-a-lead' || kind === 'unconfirmed-lead';
export type LeadAndStartKind = 'not-a-lead' | 'unconfirmed-lead';

/** The action's label: Confirm as lead for a session shown as a lead you haven't confirmed (W218 piece 3's F3), else Make lead. */
export const leadAndStartLabel = (kind: 'not-a-lead' | 'unconfirmed-lead'): string => (kind === 'unconfirmed-lead' ? 'Confirm as lead and start worker…' : 'Make lead and start worker…');

/** How long the card waits for the list to show the session as a lead you set after the mark took, before it says so. */
export const LEAD_WAIT_MS = 10_000;

/** The mark took but the list didn't show it in LEAD_WAIT_MS: nothing opened. */
export const leadNotShownText = (name: string): string => `pitwall made ${name} a lead, but the list hasn’t shown it yet, so nothing opened. Choose Start a worker… on it once it shows as a lead.`;

/** The server's check no longer says the block asks to report back: no lead made, nothing opened. */
export const LEAD_NOT_ASKED = 'pitwall’s check found the proposal no longer asks to report back, so it made no lead. Start begins a plain session.';

/** What a card needs to know about the proposing session: whether it is a lead you set (`lead.trusted`), or a worker. */
export interface LeadState {
  trustedLead: boolean;
  isWorker: boolean;
  /** It shows as a lead, but you haven't confirmed it (`lead.trusted` isn't true): its menu offers Confirm as lead. */
  unconfirmedLead: boolean;
}

/** `session`'s LeadState, from the snapshot. */
export const leadStateOf = (session: Pick<SessionSummary, 'lead' | 'workerOf'> | undefined): LeadState => ({
  trustedLead: session?.lead?.trusted === true,
  isWorker: session?.workerOf !== undefined,
  unconfirmedLead: session?.lead !== undefined && session.lead.trusted !== true,
});

// --- Clear and continue (W168) -----------------------------------------------------------------------

/**
 * Whether the card for `session`'s proposal offers Clear and continue: it's that session's own hand-off (its
 * prompt starts with "Continues session <its id>."), and the session is a running background job. Whether
 * the button is on now is clearWaitReason()'s, from the snapshot's clearVerdict: a job that is working, runs a task or sits at a dialog shows
 * it off, with the reason (W232). The server checks all of it again, from its own snapshot, a fresh listing
 * and the job's state.json.
 */
export function canClearAndContinue(session: SessionSummary, spinOff: SpinOff): boolean {
  return spinOff.kind === 'proposal' && isOwnHandoff(session.sessionId, spinOff) && !endsWithBackslash(spinOff.prompt) && sessionCanContinue(session);
}

/**
 * Why Clear and continue can't type into `session` now, or undefined when it can (W232): the snapshot's
 * clearVerdict, the server's own rule (clearVerdict() in src/shared/handoff.ts), in words, with the tasks it
 * still runs from jobTasks. A snapshot with no verdict is taken as one pitwall can't confirm.
 */
export function clearWaitReason(session: Pick<SessionSummary, 'state' | 'status' | 'clearVerdict' | 'jobTasks'>): string | undefined {
  const tasks = session.jobTasks;
  switch (session.clearVerdict ?? 'unconfirmed') {
    case 'ok':
      return undefined;
    case 'tasks':
      if (tasks === undefined) return session.state === 'blocked' ? 'The job is waiting for you, but it still runs a task.' : 'The job still runs a task, such as a Monitor.';
      // Listed working though state.json says the turn ended with only Monitors: the listing is the reason (W262 review).
      if (tasks.turnEnded === true && session.state === 'working' && tasks.kinds?.every((kind) => kind === 'monitor') === true) return 'Claude Code still lists the job as working, so pitwall waits for it to settle.';
      return tasks.turnEnded === true ? `The job’s turn has ended, but it ${jobTasksText(tasks)}.` : `The job ${jobTasksText(tasks)}.`;
    case 'working':
      return 'The job is working on a turn.';
    case 'dialog':
      return 'The job is waiting for you at a prompt or dialog, so answer it in the job first.';
    case 'unconfirmed':
      return 'pitwall can’t confirm that the job is idle and at its input box.';
    case 'not-idle':
      return `The job isn’t idle: Claude Code lists it as ${session.state ?? 'no state'} and ${session.status ?? 'no status'}.`;
  }
}

/**
 * Beside an enabled Clear and continue when the job still runs only Monitors (W262): they keep running across
 * the /clear, so their events reach the cleared session. Undefined otherwise, including a job with any other
 * task or a queued prompt, whose button is off anyway.
 */
export function clearKeepsNote(session: Pick<SessionSummary, 'clearVerdict' | 'jobTasks'>): string | undefined {
  const tasks = session.jobTasks;
  if (session.clearVerdict !== 'ok' || tasks === undefined || tasks.running < 1 || (tasks.queued ?? 0) > 0) return undefined;
  if (tasks.kinds.length === 0 || !tasks.kinds.every((kind) => kind === 'monitor')) return undefined;
  return tasks.running === 1
    ? 'The job’s Monitor keeps running after /clear, and its events go to the cleared session.'
    : `The job’s ${tasks.running} Monitors keep running after /clear, and their events go to the cleared session.`;
}

/**
 * What Start new session… does on a continuation's card, said where Clear and continue is off or failed (W217,
 * 2026-12-09): a second session on the same work, with this job left running, not a way round the wait. On
 * 2026-12-09 Start new session… on a hand-off's card left Phil with two sessions on one piece of work.
 */
export const SECOND_SESSION_NOTE = 'Start new session… would start a second session on this same work while this job keeps running.';

/** Under a disabled Clear and continue (W232): the reason, then what to do. */
export const clearWaitNote = (reason: string): string => `${reason} Clear and continue works once the job is idle or waiting on your reply. ${SECOND_SESSION_NOTE}`;

/** After Clear and continue failed: the server's reason, then what Start new session… would do instead. */
export const clearFailedNote = (error: string): string => `${error} ${SECOND_SESSION_NOTE}`;

/**
 * What a job's tasks keep it doing, as the rest of a sentence that starts "The job" (W232): "still runs 1 monitor
 * and 1 artifact watch" when there is one kind per task, else the count and the kinds, "still runs 3 tasks
 * (monitor, background shell)", and any queued ones, "and has 2 tasks queued", or alone, "has 1 task queued".
 */
export function jobTasksText(tasks: JobTasks): string {
  const words = (kind: string) => kind.replace(/_/g, ' ');
  const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : /(s|sh|ch|x)$/.test(noun) ? 'es' : 's'}`;
  const and = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
  let running = '';
  if (tasks.running > 0 && tasks.kinds.length === tasks.running) {
    const counts = new Map<string, number>();
    for (const kind of tasks.kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    running = and([...counts].map(([kind, n]) => plural(n, words(kind))));
  } else if (tasks.running > 0) {
    const kinds = [...new Set(tasks.kinds)].map(words);
    running = `${plural(tasks.running, 'task')}${kinds.length > 0 ? ` (${kinds.join(', ')})` : ''}`;
  }
  const queued = tasks.queued ?? 0;
  const waiting = queued > 0 ? `has ${plural(queued, 'task')} queued` : '';
  if (running === '') return waiting;
  return waiting === '' ? `still runs ${running}` : `still runs ${running} and ${waiting}`;
}

/** Whether `session` is a running background job, the one kind Clear and continue can type into (W168). */
export const sessionCanContinue = (session: Pick<SessionSummary, 'kind' | 'shortId' | 'alive' | 'ended' | 'stale'>): boolean =>
  session.kind === 'background' && session.shortId !== undefined && session.alive && session.ended !== true && !session.stale;

/**
 * Whether the hand-off's `folder` isn't the folder the job runs in (W217), when the page can tell: both are
 * absolute, and differ once a trailing slash is ignored. A `~` path it can't resolve, so it says nothing.
 */
export function folderDiffers(jobFolder: string | undefined, folder: string): boolean {
  if (jobFolder === undefined || !jobFolder.startsWith('/') || !folder.startsWith('/')) return false;
  const bare = (path: string) => (path.length > 1 ? path.replace(/\/+$/, '') : path);
  return bare(jobFolder) !== bare(folder);
}

/** Whether the proposal is `session`'s own hand-off, whatever kind of session it is. */
export const isHandoffProposal = (session: Pick<SessionSummary, 'sessionId'>, spinOff: SpinOff): boolean => isOwnHandoff(session.sessionId, spinOff);

export type ClearOutcome = { kind: 'cleared'; sessionId: string } | { kind: 'started'; started: NewSessionStarted } | { kind: 'failed'; error: string };

export const CLEAR_UNEXPECTED = "pitwall didn't answer Clear and continue as expected.";

/** Asks the server to clear the job and type the hand-off's prompt (clearAndContinuePath()). Never rejects. */
export async function clearAndContinue(api: ApiClient, sessionId: string, key: string): Promise<ClearOutcome> {
  const result = await api.post(clearAndContinuePath(sessionId), { key });
  if (result.kind === 'unauthorized') return { kind: 'failed', error: "pitwall didn't accept the page's key. Reload the page." };
  const body = result.body as ClearAndContinueResult | undefined;
  if (isRecord(body) && body.ok === true && 'sessionId' in body && typeof body.sessionId === 'string') return { kind: 'cleared', sessionId: body.sessionId };
  // W238: a job pinned to a worktree carried on in a new session where it started.
  if (isRecord(body) && body.ok === true && 'started' in body && isRecord(body.started)) {
    const { shortId, name, cwd } = body.started;
    if (typeof shortId === 'string' && typeof name === 'string' && typeof cwd === 'string') return { kind: 'started', started: { shortId, name, cwd } };
  }
  if (isRecord(body) && body.ok === false && typeof body.error === 'string') return { kind: 'failed', error: body.error };
  return { kind: 'failed', error: CLEAR_UNEXPECTED };
}

/** Tells the server which session was just started from `fromSessionId`'s hand-off, for the lineage log. Best effort. */
export async function noteContinued(api: ApiClient, fromSessionId: string, shortId: string): Promise<void> {
  try {
    await api.post(continuedPath(fromSessionId), { shortId });
  } catch {
    // The link is a convenience; the session has started.
  }
}

/** What a hand-off card says Clear and continue does, under the heading. */
export const SPIN_OFF_CLEAR_NOTE =
  'Carries on the same piece of work in the same job. Clear and continue types /clear into this job, then the prompt below as one message. The job, its name and its pull requests stay. Nothing runs until you click it. Start new session… starts a separate one instead.';
/** Under a continuation whose `folder` isn't the job's (W217): Clear and continue still runs, in the job's own folder. */
export const SPIN_OFF_FOLDER_NOTE =
  "The job stays in its own folder, not the one this hand-off names. Clear and continue still runs there; the prompt's paths are in full, so the work finds its files.";
/** Under a hand-off pitwall's recap found in the session's last message (W210), rather than its own block. */
export const SPIN_OFF_RECAP_NOTE =
  "pitwall's recap picked this prompt out of the session's last message. Check it's the hand-off before you click.";
/** What the hand-off card's Start does, beside Clear and continue. */
export const SPIN_OFF_HANDOFF_START_NOTE = 'Start opens New session filled in with this, to start a separate session instead. End session on the old one is yours to do.';
// --- A job pinned to a worktree (W238) -----------------------------------------------------------------

/** Clear and continue's label on a job pinned to a worktree: it starts a new session instead of clearing this one. */
export const PINNED_CONTINUE_LABEL = 'Continue in a new session';

/**
 * What Clear and continue does for a job pinned to a worktree, on the cards and as the bar's tip, or undefined
 * when the job isn't pinned: where the new session starts, in full, since the button has no room for a path.
 */
export function pinnedContinueNote(session: Pick<SessionSummary, 'worktreePin'>): string | undefined {
  const pin = worktreePinOf(session);
  if (pin === undefined) return undefined;
  return `This job is pinned to worktree ${pin.name}, and a /clear would keep it there. Continue in a new session starts a new background session in ${pin.startedIn}, where the job started, with the prompt below, and links it as this job's continuation. This job is left as it is: End session… on it is yours to do.`;
}

/** Once a pinned job's hand-off has started its new session: the toast, the Conversation tab's card and the bar. */
export const startedInFolderText = (from: string, started: NewSessionStarted): string =>
  `Started ${plainText(started.name)} in ${plainText(shortenHome(started.cwd))}, continuing ${from}. ${from} is left as it was.`;

/** The toast once a job is cleared and has its prompt. */
export const clearedText = (name: string) => `Cleared ${name} and sent it the prompt. It carries on as the same job.`;

// --- The automatic Clear and continue (W217 option A) --------------------------------------------------

const clock = (iso: string): string => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? 'shortly' : `at ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
};

/** The hand-off card's line for `note`, the server's AutoContinueNote, when it is about the card's proposal `key`. No countdown for a `recap`-quoted one (the re-review). */
export function autoContinueCardNote(note: AutoContinueNote | undefined, key: string, recap = false): string | undefined {
  if (note?.kind === 'waiting' && note.key === key && !recap) return `Continues automatically ${clock(note.at)}: this thread's hand-off mode is Automatic. To stop it, pick Ask under Hand-off for this thread in the Session view's actions menu.`;
  if (note?.kind === 'held' && note.key === key && note.perDay === true) return `Not continued automatically: pitwall has continued ${note.cap} sessions with no click in the last 24 hours, its daily limit. Clear and continue it yourself.`;
  if (note?.kind === 'held' && note.key === key) return `Not continued automatically: pitwall has already continued this thread ${note.cap} times in a row with no message from you. Clear and continue it yourself, or send it a message first.`;
  if (note?.kind === 'manual' && note.key === key) return AUTO_MANUAL_NOTE;
  return undefined;
}

/** Why an `auto` thread's recap-quoted hand-off (W210) waits for a click (the xhigh review's H1). */
export const AUTO_MANUAL_NOTE = "Continues automatically only from the session's own hand-off block. pitwall's recap picked this prompt, so it waits for your click.";

/** The bar's countdown, beside its Ask button, while an `auto` thread's hand-off waits (the review's L1). */
export const autoBarText = (at: string) => `Continues automatically ${clock(at)}`;
/** The bar's button that switches this thread to Ask, which stops the wait. */
export const AUTO_ASK_LABEL = 'Ask instead';
export const AUTO_ASK_TIP = "Sets this thread's hand-off mode to Ask, so pitwall waits for your click.";

/** The warning toast when an automatic continue failed (L2): it isn't tried again for that session. */
export const autoFailedText = (name: string) => `pitwall couldn't continue ${name} automatically. It may have typed /clear without the prompt: open its Terminal tab and check it. It won't be tried again with no click.`;

/** The toast once pitwall has continued a session with no click. */
export const autoContinuedText = (name: string, inRow: number) => `Cleared ${name} and sent it its hand-off automatically, with no click (${inRow} in a row). It carries on as the same job.`;
/** How recent a continue must be for a page that has just loaded to toast it. */
export const AUTO_CONTINUED_TOAST_MS = 10 * 60 * 1000;

// --- The Terminal tab's bar (W217 option B) -----------------------------------------------------------

/** Beside the button, once the session has handed off and Clear and continue can type into it. */
export const HANDED_OFF_LABEL = 'Handed off';
/** The bar's button: Clear and continue, named for what it does to the job you're watching (Phil, 2026-12-01). */
export const CLEAR_RESUME_LABEL = 'Clear context and resume';
/** The button's tooltip, before its shortcut. */
export const CLEAR_RESUME_TIP = 'Types /clear into this job, then its hand-off prompt as one message. The job, its name and its pull requests stay.';
/** Under the bar while the button is off (W232's reason, the cards' clearWaitReason()). */
export const clearResumeWaitNote = (reason: string): string => `${reason} Clear context and resume works once the job is idle or waiting on your reply.`;
/** In the button's place once the server has cleared the job, until the view follows it (W230). */
export const CLEARED_BAR_TEXT = 'Cleared and sent the prompt';

// --- The Conversation tab's card (W209) --------------------------------------------------------------

/**
 * The parameter a link a terminal can open carries, beside ?session= (W209): `spinoff=latest` opens that
 * session's Conversation tab at its newest spin-off card. It only navigates: Start on the card, and New
 * session's own Start after it, are still the clicks that start anything. Any other value is ignored.
 */
export const SPIN_OFF_LINK_PARAM = 'spinoff';

/** Whether `search` is a link to `sessionId`'s newest spin-off card: ?session=<sessionId>&spinoff=latest. */
export function wantsLatestSpinOff(search: string, sessionId: string): boolean {
  const params = new URLSearchParams(search);
  return params.get(SPIN_OFF_LINK_PARAM) === 'latest' && params.get('session') === sessionId;
}
