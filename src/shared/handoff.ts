// A hand-off (W168): the `handoff` skill's last step proposes a new session as a spin-off block (W163)
// whose prompt starts with this line, naming the session it carries on from. Pure, no Node or DOM, so
// the server and the web UI use the same rule.

import { describeCodePoint, hiddenCharacter } from './hiddenText.js';
import { SPAWN_PROMPT_MAX, type ClearVerdict, type SpinOff } from './protocol.js';

/** The line a hand-off's prompt starts with. */
export const continuesLine = (sessionId: string): string => `Continues session ${sessionId}.`;

/**
 * Whether `prompt` is the hand-off of session `sessionId`: it starts with that session's own
 * continuesLine(). A proposal that names another session, or none, is an ordinary spin-off and
 * gets Start only.
 */
export function isHandoffOf(sessionId: string, prompt: string): boolean {
  const line = continuesLine(sessionId);
  if (!prompt.startsWith(line)) return false;
  const next = prompt[line.length];
  return next === undefined || next === '\n' || next === ' ';
}

/**
 * Whether the last non-whitespace character of `prompt` is a backslash. Typed into Claude Code's input,
 * backslash then Enter is its newline escape, so such a prompt would sit unsent (W168's review, F2).
 */
export const endsWithBackslash = (prompt: string): boolean => prompt.trimEnd().endsWith('\\');

/**
 * Whether `spinOff` is `sessionId`'s own hand-off (W168, W210): a proposal that starts with its own
 * continuesLine(), or one the server took from the session's recap (source 'recap'), which it only sets
 * for the session's own newest message. A proposal that names another session is an ordinary spin-off.
 */
export function isOwnHandoff(sessionId: string, spinOff: SpinOff | undefined): boolean {
  return spinOff?.kind === 'proposal' && (spinOff.source === 'recap' || isHandoffOf(sessionId, spinOff.prompt));
}

/**
 * Why `prompt` can't be typed into a job, in pitwall's words, or undefined when it can. The hidden
 * character rule is W163's own (hiddenCharacter()), not a second one. Shared by Clear and continue
 * (src/server/clearAndContinue.ts), which checks it again before each run, and by a recap's hand-off
 * (src/recaps/handoff.ts, W210), which keeps nothing that fails it.
 */
export function typedPromptProblem(prompt: string): string | undefined {
  if (prompt.trim() === '') return 'The prompt is empty.';
  if (prompt.length > SPAWN_PROMPT_MAX) return `The prompt is over ${SPAWN_PROMPT_MAX.toLocaleString('en-US')} characters.`;
  const hidden = hiddenCharacter(prompt);
  if (hidden !== undefined) return `The prompt has a character that doesn’t show as itself on screen (${describeCodePoint(hidden.codePoint)}), so pitwall won’t type it.`;
  const first = prompt.trimStart()[0];
  if (first === '/') return 'The prompt starts with /, so Claude Code would run it as a slash command. Start a new session instead.';
  if (first === '!') return 'The prompt starts with !, so Claude Code would run it as a shell line. Start a new session instead.';
  if (endsWithBackslash(prompt)) return 'The prompt ends with \\, which Claude Code reads with Enter as a new line, so it would sit unsent in the input box. Start a new session instead.';
  return undefined;
}

/**
 * Whether `claude agents --json` lists a job as waiting on your reply, not at a dialog (W254, spike 025):
 * state blocked with status idle and no `waitingFor`. A permission prompt or an AskUserQuestion dialog is
 * listed blocked with status waiting and a `waitingFor`; busy means a task, such as a Monitor, is still
 * running and could start a turn. Half the rule: the job's `state.json` must say so too (readReplyWait()).
 */
export const listingWaitsOnReply = (row: { state?: string; status?: string; waitingFor?: string }): boolean =>
  row.state === 'blocked' && row.status === 'idle' && row.waitingFor === undefined;

/**
 * What a job's `state.json` says about its tasks (W232): 'none' when `inFlight` is absent, or says no task
 * runs and none is queued; 'monitors' when only Monitors run, nothing is queued and its `tempo` says the turn
 * has ended (W262); 'monitor-turn' when only Monitors run and a turn is active, one a Monitor's event started;
 * 'some' for any other task running or queued; 'unknown' when the file can't be read, is another session's,
 * or `inFlight` has any other shape.
 */
export type InFlight = 'none' | 'monitors' | 'monitor-turn' | 'some' | 'unknown';

/** What clearVerdict() reads: the job's listing row, and what its `state.json` says. */
export interface ClearCheck {
  /** From `claude agents --json`. */
  state?: string | undefined;
  status?: string | undefined;
  waitingFor?: string | undefined;
  /** What a blocked job waits on, from `state.json` (readReplyWait()); only a 'reply' lets pitwall type into a blocked job. */
  replyWait: 'reply' | 'dialog' | 'unknown';
  inFlight: InFlight;
}

/**
 * Whether Clear and continue may type into a running background job now (W232, W254, W262), and if not, why:
 * the one rule, which the server applies from fresh reads before each keystroke group and the index puts on
 * the snapshot for the hand-off's card. An allowlist: a job done and idle, or blocked on its reply (the
 * listing and `state.json` both say so), with no task running or queued, since a background shell, an agent
 * or an artifact watch can start a turn while pitwall types. Tasks are checked first: a job whose turn has
 * ended is still listed working while its tasks run, and they are what it waits for.
 *
 * W262: Monitors alone don't refuse once the turn has ended (`inFlight` 'monitors'). Claude Code lists such a
 * job `busy`, not `idle`, so `busy` counts as idle only then. A Monitor's event can still start a turn while
 * pitwall types; the server's per-key checks (quiet output, no spinner title, this verdict read again) stop
 * it then, and 'monitor-turn' is that turn, so 'working'.
 */
export function clearVerdict(check: ClearCheck): ClearVerdict {
  if (check.inFlight === 'some') return 'tasks';
  if (check.inFlight === 'monitor-turn') return 'working';
  // Listed working though state.json says the turn ended with only Monitors: the two disagree, so refuse, and say what runs.
  if (check.state === 'working') return check.inFlight === 'monitors' ? 'tasks' : 'working';
  // Monitors' ended turn must not be a dialog the listing hasn't caught up with: pitwall's Enter would answer it
  // (W262 review). state.json's own word wins here, before the done branch can say ok.
  if (check.inFlight === 'monitors' && (check.replyWait === 'dialog' || check.waitingFor !== undefined)) return 'dialog';
  const settled = check.inFlight === 'none' || check.inFlight === 'monitors';
  const status = check.status === 'busy' && check.inFlight === 'monitors' ? 'idle' : check.status;
  if (check.state === 'done' && status === 'idle') return settled ? 'ok' : 'unconfirmed';
  if (listingWaitsOnReply({ state: check.state, status, waitingFor: check.waitingFor })) {
    // readReplyWait() says 'reply' only when nothing but Monitors is in flight, so the tasks need no second look here.
    if (check.replyWait === 'reply') return settled ? 'ok' : 'unconfirmed';
    return check.replyWait === 'dialog' ? 'dialog' : 'unconfirmed';
  }
  if (check.state === 'blocked') {
    // A dialog first: Monitors alone can leave a job at a permission prompt listed busy (W262).
    if (check.status === 'waiting' || check.waitingFor !== undefined) return 'dialog';
    if (check.status === 'busy') return 'tasks';
    return 'unconfirmed';
  }
  return 'not-idle';
}
