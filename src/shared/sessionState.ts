// How a session's state and badges are decided (W178), in one place for the page and the server. The
// page draws the badges (web/src/sessions.ts and the components re-export these); the server's why_state
// tool (src/server/whyState.ts) explains them from this same code, so the two can't disagree. Pure, and
// no text from a session beyond what the badge's label carries.
import { CONTEXT_LIMIT_DEFAULT, contextHighOf, type RecapWaitingOn, type SessionSummary } from './protocol.js';
import { isOwnHandoff } from './handoff.js';
import { indexNeedsYou, isBusy, keepsOwnNeeds, needsAttention } from './needsYou.js';

/**
 * A session that needs you, by the index, but that you flagged as not needing you (W153), for what
 * it needs now: the server sets `flagged` only while that holds. Its row keeps its badge, outlined,
 * and says "You flagged this", with its flag toggle pressed.
 */
export function isFlagged(session: SessionSummary): boolean {
  return indexNeedsYou(session) && session.flagged !== undefined;
}

/**
 * A session that needs you, by the index, but that you snoozed (W154): its row keeps its badge,
 * outlined, and says until when, with its snooze toggle pressed.
 */
export function isSnoozed(session: SessionSummary): boolean {
  return indexNeedsYou(session) && session.snoozed !== undefined;
}

/**
 * A flag (W153) or a snooze (W154) has set it aside: it needs you, by the index, but not by you. Its
 * row is quiet and its badge outlined, whatever its status, which it keeps.
 */
export function isSetAside(session: SessionSummary): boolean {
  return isFlagged(session) || isSnoozed(session);
}

/**
 * Why it's back in Needs you after a snooze ended by itself (W154, SessionSummary.snoozeEnded), while
 * it needs you and the server still says so: its time was up, a turn you didn't start woke it, or
 * a PR it owns had something new, 'pr' (W199).
 */
export function snoozeBack(session: SessionSummary): 'time' | 'woken' | 'pr' | undefined {
  // 'pr' (W199) is back through the PR, whether or not the session needs you itself.
  if (session.snoozeEnded?.why === 'pr') return session.snoozed === undefined && !session.finished && !session.ended ? 'pr' : undefined;
  return needsAttention(session) ? session.snoozeEnded?.why : undefined;
}

/**
 * How a badge looks (docs/design-system.md, 4: Badges): solid is for "needs you" only, everything
 * else is subtle, in a tone, or outline.
 */
export type BadgeLook = 'solid-warning' | 'subtle-warning' | 'subtle-info' | 'subtle-neutral' | 'subtle-success' | 'subtle-danger' | 'outline';

/** What a session waits on, other than nothing, as line 2 and the badges say it. */
export const WAITING_ON_TEXT: Readonly<Record<Exclude<RecapWaitingOn, 'nothing'>, string>> = {
  you: 'Waiting on you',
  CI: 'Waiting on CI',
  'another session': 'Waiting on another session',
  'someone else': 'Waiting on someone else',
};

/** What a session waits on when it isn't you or nothing (W170). */
export type WaitingElsewhere = Exclude<RecapWaitingOn, 'you' | 'nothing'>;

/**
 * What a session's current recap, pitwall's, says it waits on, when that's CI, someone else or another
 * session: never you or nothing, and never from a recap older than its latest turn (stale), from Claude
 * Code's, which says nothing of what it waits on, or for an ended session.
 */
export function waitingElsewhere(session: SessionSummary): WaitingElsewhere | undefined {
  const recap = session.recap;
  if (!recap || recap.stale || recap.source !== 'pitwall' || session.ended) return undefined;
  return recap.waitingOn === 'you' || recap.waitingOn === 'nothing' ? undefined : recap.waitingOn;
}

/**
 * A session whose newest message is its own hand-off (W210, a hand-off shows as Handed off): it handed
 * itself over to free up context, and carries on after /clear, in the same job or a new session. The
 * server sets SessionSummary.spinOff to such a proposal while the message is the newest and no prompt has
 * come since: from a `spin-off` block that starts with its own "Continues session <id>." line (W168), or
 * from its recap's quote of a hand-off written by hand, which appears word for word in the message
 * (source 'recap', src/recaps/handoff.ts). A prompt of yours, or the job's new session id, ends it. Never
 * an ended session, and its card in Needs you (not the row's own need) is what puts it there.
 */
export function isHandedOff(session: SessionSummary): boolean {
  // A failed or stopped job isn't handed off: Clear and continue would refuse it (W210's review, F6).
  if (session.state === 'failed' || session.state === 'stopped') return false;
  return session.ended !== true && !session.stale && isOwnHandoff(session.sessionId, session.spinOff);
}

/**
 * A background job that Claude Code calls done, whose newest reply no recap of pitwall's has read
 * yet (W249): it has no recap, Claude Code's away_summary in its place (which says nothing of what's
 * left), or one older than its newest activity (stale, as the engine sets it from `throughAt`). Claude
 * Code's `done` means the job ended its turn and handed back, not that the work is finished, so until a
 * recap has read that reply pitwall can't tell Done from a question or a step for you. A running job,
 * or since W252 one that finished `done` (keepsOwnNeeds()): its process ending says nothing of its
 * reply either, and one that exits before its recap went straight to a green Done (W249's review).
 * Never a stopped, failed or ended one. With `--no-recaps` no recap is ever made, so it stays so.
 */
export function isTurnEnded(session: SessionSummary): boolean {
  if (session.state !== 'done' || session.ended === true) return false;
  if (!(session.alive && !session.finished) && !keepsOwnNeeds(session)) return false;
  const recap = session.recap;
  return recap === undefined || recap.source !== 'pitwall' || recap.stale === true;
}

/** The session states the badges tell apart, as in the Badges table. */
export type SessionStatus =
  | 'waiting'
  | 'blocked'
  | 'restarted'
  | 'asked'
  | 'recap'
  | 'blocked-stale'
  | 'failed'
  | 'handed-off'
  | 'waiting-on'
  | 'turn-ended'
  | 'done'
  | 'stopped'
  | 'ended'
  | 'not-running'
  | 'busy'
  | 'working'
  | 'idle'
  | 'unknown';

export interface StatusBadge {
  status: SessionStatus;
  /** The visible text, in sentence case, such as "Waiting: permission prompt". */
  label: string;
  look: BadgeLook;
  /** An 8 px status dot before the label: busy and working. */
  dot?: boolean;
  /** Flagged (W153) or snoozed (W154): outlined, whatever its status, which it keeps, as its label does. */
  setAside?: true;
}

/**
 * Why it needs you first, by NeedsYou's reason (W69): the solid badges are for those alone. Then the
 * session's state or status.
 * - 'prompt': "Waiting: *reason*", as Claude Code gives waitingFor.
 * - 'claude-code' and 'blocked': "Blocked". The job's own line is on the row's line 2.
 * - 'restarted': "Waiting for your prompt".
 * - 'asked': "Asked you", subtle, as before W69.
 * - 'handed-off': "Handed off", subtle (W225), as below.
 * - 'recap': "Waiting on you", subtle as Asked you is (M5, W111): its current recap says it's waiting
 *   on you, as a job Claude Code calls done can be (Phil, 2026-10-29). It takes Done's place. A session
 *   that is also busy (W174) keeps Busy's 8 px dot before the label.
 * A session whose newest message is its own hand-off shows "Handed off", subtle and warning, in Done's
 * place, as a session whose newest message hands it over to free up context isn't done (W210; Phil,
 * 2026-11-24: "we're just handing over to free up context"). Its card in Needs you offers Clear and continue.
 * A job Claude Code calls done whose current recap says it waits on someone else, on CI or on another
 * session shows "Waiting on someone else", "Waiting on CI" or "Waiting on another session" in Done's
 * place, subtle and neutral, never needing you (W170): "it's still marked as DONE" (Phil, 2026-11-09).
 * A running job Claude Code calls done whose newest reply no recap of pitwall's has read yet shows "Turn
 * ended", subtle and neutral, in Done's place (W249, isTurnEnded()): Claude Code's done means it ended its
 * turn, and the reply may ask you something or promise more work (Phil, 2026-12-09: "it clearly wasn't
 * done"). Once a recap has read it, the recap decides, as above; Done is left for a recap that names no
 * one. A job that finished `done` (W252) is read the same way: its question or its recap's to-do for
 * you keeps it in Needs you, and with no recap that has read its last reply it shows Turn ended.
 * A blocked job that needs nothing of you shows as its process does: idle, with no badge in the list
 * and "Idle" in the session view, or Busy, or Not running. A stale one keeps its "Blocked" text,
 * outlined. A finished session shows its state (stopped or failed) even when it asked
 * something; its row shows that separately, as an outline badge. Not a job that finished `done` (W252), above. An ended interactive session
 * (W67), whose process has exited, shows Ended, as a stopped one shows Stopped: it has no status or
 * state.
 *
 * One flagged (W153) or snoozed (W154) keeps its badge's text, outlined, as a stale blocked job's is:
 * solid is for needing you only.
 */
export function statusBadge(session: SessionSummary): StatusBadge {
  const badge = needsBadge(session);
  return isSetAside(session) ? { ...badge, look: 'outline', setAside: true } : badge;
}

function needsBadge(session: SessionSummary): StatusBadge {
  if (session.ended) return { status: 'ended', label: 'Ended', look: 'subtle-neutral' };
  const reason = session.waitingFor ? `: ${session.waitingFor}` : '';
  switch (indexNeedsYou(session) ? session.needsYou?.reason : undefined) {
    case 'prompt':
      return { status: 'waiting', label: `Waiting${reason}`, look: 'solid-warning' };
    case 'claude-code':
    case 'blocked':
      return { status: 'blocked', label: `Blocked${reason}`, look: 'solid-warning' };
    case 'restarted':
      return { status: 'restarted', label: 'Waiting for your prompt', look: 'solid-warning' };
    case 'handed-off':
      // Needs you since W225; the same badge isHandedOff() gives below.
      return { status: 'handed-off', label: 'Handed off', look: 'subtle-warning' };
    case 'asked':
      return { status: 'asked', label: 'Asked you', look: 'subtle-warning' };
    case 'recap':
      // At work too (W174): the busy dot stays, so a session that is busy and waits on you shows both.
      return { status: 'recap', label: 'Waiting on you', look: 'subtle-warning', ...(isBusy(session) ? { dot: true } : {}) };
  }
  // A stale blocked job keeps its "Blocked" text but loses the attention styling.
  if (session.state === 'blocked' && session.stale) return { status: 'blocked-stale', label: `Blocked${reason}`, look: 'outline' };
  if (session.state === 'failed') return { status: 'failed', label: 'Failed', look: 'subtle-danger' };
  // Handed off (W210): not done, whatever Claude Code's state says: it carries on after /clear.
  if (isHandedOff(session)) return { status: 'handed-off', label: 'Handed off', look: 'subtle-warning' };
  if (session.state === 'done') {
    // Claude Code calls it done, but its recap says it waits on someone else, CI or another session (W170).
    const waiting = waitingElsewhere(session);
    if (waiting !== undefined) return { status: 'waiting-on', label: WAITING_ON_TEXT[waiting], look: 'subtle-neutral' };
    // Its turn ended, and no recap has read its newest reply yet (W249): neutral, since it may be done or may ask you something.
    if (isTurnEnded(session)) return { status: 'turn-ended', label: 'Turn ended', look: 'subtle-neutral' };
    return { status: 'done', label: 'Done', look: 'subtle-success' };
  }
  if (session.state === 'stopped') return { status: 'stopped', label: 'Stopped', look: 'subtle-neutral' };
  if (!session.alive) return { status: 'not-running', label: 'Not running', look: 'outline' };
  if (session.status === 'busy') return { status: 'busy', label: 'Busy', look: 'subtle-info', dot: true };
  // Blocked, though its context says it needs nothing of you, as a resumed session's "send a prompt to start": idle.
  if (session.status === 'idle' || session.state === 'blocked') return { status: 'idle', label: 'Idle', look: 'subtle-neutral' };
  if (session.state === 'working') return { status: 'working', label: 'Working', look: 'subtle-info', dot: true };
  return { status: 'unknown', label: 'Unknown', look: 'subtle-neutral' };
}

export type ContextLevel = 'ok' | 'warn' | 'high';

/** How loud the context badge is (W133): over the hand-off limit warn, over twice it high (W246). */
export function contextLevel(tokens: number, limit: number = CONTEXT_LIMIT_DEFAULT): ContextLevel {
  if (tokens > contextHighOf(limit)) return 'high';
  if (tokens > limit) return 'warn';
  return 'ok';
}

/**
 * Every status the badges tell apart, as a record so that a new SessionStatus is a compile error here
 * until it has its rule, and docs/states.md's coverage test (src/shared/states.test.ts) until it's
 * explained. The rule is pitwall's own fixed words: why the status holds, in the order statusBadge() checks.
 */
export const STATUS_RULES: Readonly<Record<SessionStatus, string>> = {
  ended: 'An interactive session whose process has exited (ended is set). Checked first: an ended session has no other status.',
  waiting: "Claude Code shows a prompt (status waiting) and the index says it needs you for reason 'prompt'. The label adds what it waits for.",
  blocked: "The index says it needs you for reason 'claude-code' (the job's own line) or 'blocked' (blocked, and pitwall couldn't read why).",
  restarted: "You resumed or restarted it in this run of pitwall and no prompt has been sent since (Needs you reason 'restarted').",
  asked: "Its last turn ended by asking you something (Needs you reason 'asked').",
  recap: "Its current recap says it's waiting on you (Needs you reason 'recap'). A busy session keeps Busy's dot.",
  'blocked-stale': 'Claude Code says blocked, nothing needs you, and it has had no activity for over 7 days (stale). Outlined.',
  failed: "Claude Code's background state is failed.",
  'handed-off': "Its newest message is its own hand-off (spinOff is its own, from a `Continues session <id>.` block or its recap's word-for-word quote), whatever Claude Code's state, but not failed or stopped. It carries on after /clear, so it isn't done. It is in Needs you itself (reason 'handed-off', W225), with its card, until your next prompt, the job's new session id, or the proposal is started or dismissed.",
  'waiting-on': "Claude Code says done, but pitwall's own current recap says it waits on CI, another session or someone else.",
  'turn-ended': "Claude Code's background state is done, its process is running or it finished by itself (not stopped, failed or ended), but no recap of pitwall's has read its newest reply: there is none (as with --no-recaps), only Claude Code's away_summary, or it is older than the newest activity. Claude Code's done means the turn ended, not that the work is finished.",
  done: "Claude Code's background state is done, nothing it asked or its recap's to-do for you holds, and a recap of pitwall's has read its newest reply and doesn't say it waits on anyone else, whether its process runs or has ended.",
  stopped: "Claude Code's background state is stopped, or pitwall's Stop ended a job Claude Code still calls done (claude stop leaves a done job at done). A stopped job never needs you itself.",
  'not-running': 'Its process is not alive, and it is not done, failed or stopped.',
  busy: "Claude Code's process status is busy.",
  working: "Claude Code's background state is working, while the process is alive and not busy or idle.",
  idle: "Claude Code's process status is idle, or blocked with nothing needed from you. No badge in the list; 'Idle' in the session view.",
  unknown: 'None of the rules above holds.',
};

/** Every status in STATUS_RULES, in the order statusBadge() checks them. */
export const SESSION_STATUSES = Object.keys(STATUS_RULES) as SessionStatus[];

/** Why a session needs you itself, by NeedsYou.reason (protocol.ts), as fixed words. */
export const NEEDS_YOU_RULES: Readonly<Record<NonNullable<SessionSummary['needsYou']>['reason'], string>> = {
  prompt: 'Claude Code is showing a prompt (status waiting); waitingFor says which.',
  'claude-code': "A background job's own line on what it needs, from its state.json.",
  asked: 'Its last turn ended by asking you something.',
  'handed-off': 'Its last turn ended with its own hand-off, so it waits for you to clear and continue it, until the proposal is started or dismissed.',
  recap: "Its recap, made after its newest activity, says it's waiting on you.",
  restarted: 'You resumed or restarted it in this run of pitwall and no prompt has been sent since.',
  blocked: "Claude Code says blocked and pitwall couldn't read why. Kept so a question is never hidden.",
};

/** Why a PR a session owns puts it in Needs you, by PrNeedKind (needsYou.ts), as fixed words. */
export const PR_NEED_RULES = {
  'review-requested': 'Your review is asked for on the PR.',
  'checks-failing': "The PR's checks are failing.",
  conflicts: 'The PR has merge conflicts.',
  'changes-requested': 'A reviewer requested changes on the PR.',
} as const;
