// Answering a session's permission prompt from the page (W263, spike 027).
//
//   POST /hooks/permission      the plugin's PermissionRequest hook (plugin/hooks/permissionPrompt.mjs) asks,
//                               and the request is held until you answer. hookEvents.ts' checks in the same
//                               order (Host, any Origin 403, POST, the hook token, JSON), a body of at most
//                               PERMISSION_BODY_MAX_BYTES, else 413; the fields of parseAsk(), else 400; a
//                               session the index lists, else 404; a free place, else 429. No rate limit:
//                               the caps bound it, so a burst of other events never refuses a prompt.
//                               200 { behavior, proof } after your click, and 204 for every other end:
//                               Claude Code's own dialog, which is on screen all along, then decides.
//   POST permissionAnswerPath() your click, under /api/*, so server.ts has checked Host, Origin and the
//                               apiKey: { behavior: 'allow' | 'deny' }, nothing else. 404 when that prompt
//                               isn't waiting in that session.
//
// Who can allow: only answer(), which only the /api route calls. The hook token asks and can't answer, the
// page's token is refused for any POST, and the supervisor's MCP tools have no way here (D4).
//
// What a hook says is only a claim, since every session's hook shares one token (W264's security review):
//
// - The id is the server's own, random, for one held connection. A click answers that connection alone, so
//   no other hook's request, earlier or later, can get it, and an id is dropped before its answer is sent.
// - A prompt shows only while Claude Code itself lists the named session as waiting on a permission prompt.
//   A `claude -p` run is never listed so: with nobody to ask, Claude Code denies its call once the hook ends,
//   which it does within WAITING_GRACE_MS.
// - The prompt says whether the session's own transcript (or its sub-agent's) has a call with that tool and
//   exactly that input, and no result yet. It can't be a condition: Claude Code writes the call within about
//   0.1 s or not until the prompt is answered, 17 times in 27 (2.1.357). It gives the hook no tool_use_id, so
//   the transcript's own is the one a prompt is held to, and one call is never held to two prompts.
// - So a program with the hook token can put up a card of its own while a session waits. An Allow on it goes
//   to that program's connection only, with a proof for its nonce only: the real hook takes neither.
//
// When it goes, unanswered: the call has a result, the session no longer waits (two listings running, since
// one can fall between two prompts), it left the list or ended, the hook's connection closed, HOLD_MS
// passed, or pitwall closes. None of them is ever an allow.
//
// Everything is in memory, gone with the prompt, and never logged: not in the diagnostics, a recap's input
// or what the supervisor reads, which all come from the snapshot below this view.
import { createHmac } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isSafeAgentId, type Indexer, type RecentCall, type RecentCalls } from '../index/index.js';
import {
  HOOK_PERMISSION_PATH,
  PERMISSION_INPUT_MAX_BYTES,
  permissionAnswerPath,
  type IndexSnapshot,
  type PermissionAnswer,
  type PermissionAnswerResult,
  type PermissionPrompt,
  type SessionSummary,
} from '../shared/protocol.js';
import { LOOKUP_ERRORS } from './actions.js';
import { hookChecks, HOOK_SESSION_ID } from './hookEvents.js';
import { randomSecret } from './security.js';
import { findSession, resolveSession } from './sessions.js';
import type { SnapshotView } from './snapshotLinks.js';
import { createDecoratedView } from './snapshotRecaps.js';

/** The most a hook's body may hold: the input, and room for the rest. */
export const PERMISSION_BODY_MAX_BYTES = PERMISSION_INPUT_MAX_BYTES + 2048;

/** The most prompts held at once, for one session and in all. Parallel calls and sub-agents can each show one. */
export const PERMISSION_SESSION_MAX = 8;
export const PERMISSION_TOTAL_MAX = 32;

/** The deepest input held: a deeper one would overflow the stack of whatever serialises the snapshot. */
export const PERMISSION_INPUT_DEPTH_MAX = 64;

/** How long a prompt waits for its call to reach the transcript before it shows without it, and how often it's looked for. */
export const VERIFY_MS = 1_000;
export const VERIFY_STEP_MS = 250;

/** What Claude Code lists a session as waiting for while it shows a permission prompt; a question or a plan is `input needed`. */
export const PERMISSION_WAIT = 'permission prompt';

/** How long Claude Code may take to list the session as waiting, before the prompt is let go. */
export const WAITING_GRACE_MS = 10_000;

/** How long a click waits for a fresh listing, before it goes on what the last one said. */
export const LISTING_MS = 4_000;

/** How long a prompt is held in all: under the hook's own timeout, 600 s in hooks.json, so pitwall ends it first. */
export const HOLD_MS = 580_000;

/**
 * Tools whose dialog asks for more than yes or no: a question's answers, and how to go on from a plan.
 * An allow alone would answer them wrongly, so they stay in the terminal. The hook leaves them out too.
 */
export const NOT_FOR_THE_PAGE: ReadonlySet<string> = new Set(['AskUserQuestion', 'ExitPlanMode']);

const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,200}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

export interface PermissionAsk {
  sessionId: string;
  agentId?: string;
  toolName: string;
  input: Record<string, unknown>;
  /** The hook's own, random, for this one request: the answer's proof covers it. */
  nonce: string;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Whether `value`, parsed JSON, nests at most `max` deep. */
function withinDepth(value: unknown, max: number): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (max === 0) return false;
  return Object.values(value).every((each) => withinDepth(each, max - 1));
}

/** The request in `value`, or undefined when a field isn't one of the shapes above. Other fields are ignored. */
export function parseAsk(value: unknown): PermissionAsk | undefined {
  if (!isPlainRecord(value)) return undefined;
  const { session_id: sessionId, agent_id: agentId, tool_name: toolName, tool_input: input, nonce } = value;
  if (typeof sessionId !== 'string' || !HOOK_SESSION_ID.test(sessionId)) return undefined;
  if (agentId !== undefined && (typeof agentId !== 'string' || !isSafeAgentId(agentId))) return undefined;
  if (typeof toolName !== 'string' || !TOOL_NAME.test(toolName) || NOT_FOR_THE_PAGE.has(toolName)) return undefined;
  if (!isPlainRecord(input) || !withinDepth(input, PERMISSION_INPUT_DEPTH_MAX)) return undefined;
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) return undefined;
  return { sessionId, toolName, input, nonce, ...(agentId === undefined ? {} : { agentId }) };
}

/** Whether two parsed JSON values are the same: every key and value, whatever the keys' order, which Claude Code changes between the hook and the transcript. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((each, i) => sameJson(each, b[i]));
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]));
}

/** Whether Claude Code lists the session as waiting on a permission prompt. */
const isWaiting = (row: SessionSummary | undefined) => row?.status === 'waiting' && row.waitingFor === PERMISSION_WAIT;

/** Whether `call` is what `ask` asks to run: that tool, with exactly that input. */
const isCallOf = (call: RecentCall, ask: Pick<PermissionAsk, 'toolName' | 'input'>) => call.name === ask.toolName && sameJson(call.input, ask.input);

/**
 * The pending call the request is for: this tool, this input, no result, not already held to another
 * prompt. Only of the newest message with a call, and its first: parallel calls prompt in order, and an
 * older message's call with no result was left behind by a turn that was cut off (the security review's F3).
 */
export function pendingCall(recent: RecentCalls, ask: Pick<PermissionAsk, 'toolName' | 'input'>, taken: ReadonlySet<string>): string | undefined {
  const newest = recent.calls.at(-1);
  return recent.calls.find((call) => call.messageId === newest?.messageId && !recent.answered.has(call.id) && !taken.has(call.id) && isCallOf(call, ask))?.id;
}

/** Proves to the hook that this run of pitwall answered its request: only a holder of the answer key, which no request carries, can make it. */
export function answerProof(answerKey: string, nonce: string, behavior: PermissionAnswer['behavior']): string {
  return createHmac('sha256', answerKey).update(`pitwall-permission-answer\n${nonce}\n${behavior}`, 'utf8').digest('base64url');
}

interface Held {
  id: string;
  ask: PermissionAsk;
  at: number;
  /** The call in the transcript it's held to, once found. */
  callId?: string;
  /** The same calls that had a result already when the transcript was first read: an earlier turn's, not this one. */
  before?: ReadonlySet<string>;
  /** It has been looked for in the transcript for long enough to show without it. */
  looked: boolean;
  /** Claude Code has listed the session as waiting on a permission prompt since it came. */
  waited: boolean;
  /** The last listing had it no longer waiting. */
  missed: boolean;
  reading: boolean;
  timers: Set<ReturnType<typeof setTimeout>>;
  settle: (behavior: PermissionAnswer['behavior'] | undefined) => void;
}

export interface PermissionPromptsOptions {
  indexer: Pick<Indexer, 'latest' | 'subscribe' | 'pollSoon' | 'recentCalls'>;
  now?: () => number;
  verifyMs?: number;
  verifyStepMs?: number;
  graceMs?: number;
  holdMs?: number;
  listingMs?: number;
}

export interface PermissionPrompts {
  /**
   * Holds `ask` until it's answered or goes: 'full' when there's no place for it, else the end, undefined
   * for none, and cancel(), for when its connection closes.
   */
  hold(ask: PermissionAsk): 'full' | { answered: Promise<PermissionAnswer['behavior'] | undefined>; cancel(): void };
  /** Your click. 'gone' when that prompt isn't waiting in that session, or has been answered in the terminal. */
  answer(sessionId: string, id: string, behavior: PermissionAnswer['behavior']): Promise<'answered' | 'gone'>;
  decorate(snapshot: IndexSnapshot): IndexSnapshot;
  version(): number;
  subscribe(listener: () => void): () => void;
  /** Lets every prompt go unanswered, and holds no more. */
  close(): void;
}

export function createPermissionPrompts(options: PermissionPromptsOptions): PermissionPrompts {
  const { indexer } = options;
  const now = options.now ?? Date.now;
  const verifyMs = options.verifyMs ?? VERIFY_MS;
  const stepMs = options.verifyStepMs ?? VERIFY_STEP_MS;
  const graceMs = options.graceMs ?? WAITING_GRACE_MS;
  const held = new Map<string, Held>();
  const listeners = new Set<() => void>();
  let version = 0;
  let closed = false;

  const changed = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  const shown = (each: Held) => (each.callId !== undefined || each.looked) && each.waited;
  const after = (each: Held, ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      each.timers.delete(timer);
      run();
    }, ms);
    timer.unref?.();
    each.timers.add(timer);
  };
  const recentCalls = async (each: Held): Promise<RecentCalls | undefined> => {
    try {
      return await indexer.recentCalls?.(each.ask.sessionId, each.ask.agentId);
    } catch {
      return undefined;
    }
  };

  /**
   * Looks for its call in the transcript, and lets it go once that call has a result: it was answered in the
   * terminal, or its turn was interrupted. A call written only then, with its result, counts too.
   */
  const read = async (each: Held, afresh = false): Promise<void> => {
    if (each.reading && !afresh) return;
    each.reading = true;
    const recent = await recentCalls(each);
    each.reading = false;
    if (held.get(each.id) !== each || recent === undefined) return;
    if (each.callId !== undefined) {
      if (recent.answered.has(each.callId)) each.settle(undefined);
      return;
    }
    const answered = recent.calls.filter((call) => recent.answered.has(call.id) && isCallOf(call, each.ask)).map((call) => call.id);
    each.before ??= new Set(answered);
    if (answered.some((id) => each.before?.has(id) !== true)) return each.settle(undefined);
    const taken = new Set([...held.values()].flatMap((other) => (other.callId === undefined ? [] : [other.callId])));
    const callId = pendingCall(recent, each.ask, taken);
    if (callId === undefined) return;
    each.callId = callId;
    if (shown(each)) changed();
  };

  /** Looks for its call until it's there, or until `verifyMs` after it came: then it shows without it. */
  const verify = async (each: Held): Promise<void> => {
    await read(each);
    if (held.get(each.id) !== each || each.callId !== undefined) return;
    if (now() - each.at < verifyMs) return after(each, stepMs, () => void verify(each));
    each.looked = true;
    if (shown(each)) changed();
  };

  /**
   * Whether `sessionId` still waits, by a listing that began after now: undefined when none comes in time, or
   * Claude Code's own list failed. The next listing may have begun before now, so its "waiting" isn't taken,
   * only the one's after it (the second review's N2); a "no longer waiting" is.
   */
  const stillWaiting = (sessionId: string): Promise<boolean | undefined> =>
    new Promise((resolve) => {
      let first = true;
      const done = (waiting: boolean | undefined) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(waiting);
      };
      const timer = setTimeout(() => done(undefined), options.listingMs ?? LISTING_MS);
      const unsubscribe = indexer.subscribe((snapshot) => {
        const waiting = snapshot.source.ok ? isWaiting(findSession(snapshot, sessionId)) : undefined;
        if (!first || waiting === false) return done(waiting);
        first = false;
        indexer.pollSoon();
      });
      indexer.pollSoon();
    });

  /** What a listing says of it: waiting, or no longer, or not there. */
  const look = (each: Held, row: SessionSummary | undefined): void => {
    if (row === undefined || row.finished || row.ended === true) return each.settle(undefined);
    if (isWaiting(row)) {
      each.missed = false;
      if (!each.waited) {
        each.waited = true;
        if (shown(each)) changed();
      }
    } else if (each.waited) {
      if (each.missed) return each.settle(undefined);
      // Between two prompts the session can be listed as busy for a moment: look once more, at once.
      each.missed = true;
      indexer.pollSoon();
    }
    void read(each);
  };

  /** Follows the listings only while a prompt is held. */
  let off: (() => void) | undefined;
  const follow = () => {
    off ??= indexer.subscribe((snapshot) => {
      for (const each of [...held.values()]) look(each, findSession(snapshot, each.ask.sessionId));
    });
  };
  const unfollow = () => {
    if (held.size > 0) return;
    off?.();
    off = undefined;
  };

  return {
    hold(ask) {
      const mine = [...held.values()].filter((each) => each.ask.sessionId === ask.sessionId).length;
      if (closed || held.size >= PERMISSION_TOTAL_MAX || mine >= PERMISSION_SESSION_MAX) return 'full';
      let resolve!: (behavior: PermissionAnswer['behavior'] | undefined) => void;
      const answered = new Promise<PermissionAnswer['behavior'] | undefined>((done) => (resolve = done));
      const each: Held = {
        id: randomSecret(),
        ask,
        at: now(),
        waited: false,
        missed: false,
        looked: false,
        reading: false,
        timers: new Set(),
        settle: (behavior) => {
          // Dropped first, so it can end only once, one way.
          if (!held.delete(each.id)) return;
          unfollow();
          for (const timer of each.timers) clearTimeout(timer);
          resolve(behavior);
          if (shown(each)) changed();
        },
      };
      held.set(each.id, each);
      follow();
      after(each, options.holdMs ?? HOLD_MS, () => each.settle(undefined));
      after(each, graceMs, () => {
        if (!each.waited) each.settle(undefined);
      });
      void verify(each);
      // The listing says it's waiting a moment after the hook starts: ask each second until it does.
      const poll = () => {
        if (each.waited) return;
        indexer.pollSoon();
        after(each, 1000, poll);
      };
      poll();
      return { answered, cancel: () => each.settle(undefined) };
    },
    async answer(sessionId, id, behavior) {
      const each = held.get(id);
      if (each === undefined || each.ask.sessionId !== sessionId || !shown(each)) return 'gone';
      // A fresh listing and a fresh read, so a prompt you have just answered in the terminal doesn't read as
      // answered here. While another prompt keeps the session waiting, a call you allowed there is told only
      // by its result, so the card says the first answer counts even while it's up.
      const waiting = await stillWaiting(sessionId);
      if (held.get(id) !== each || waiting === false) return 'gone';
      await read(each, true);
      if (held.get(id) !== each) return 'gone';
      each.settle(behavior);
      indexer.pollSoon();
      return 'answered';
    },
    decorate(snapshot) {
      const bySession = new Map<string, PermissionPrompt[]>();
      for (const each of held.values()) {
        if (!shown(each)) continue;
        const { sessionId, toolName, input, agentId } = each.ask;
        const prompt: PermissionPrompt = { id: each.id, at: new Date(each.at).toISOString(), toolName, input, inTranscript: each.callId !== undefined, ...(agentId === undefined ? {} : { subagent: true }) };
        bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), prompt]);
      }
      if (bySession.size === 0) return snapshot;
      const add = (session: SessionSummary): SessionSummary => {
        const permissionPrompts = bySession.get(session.sessionId);
        return permissionPrompts === undefined ? session : { ...session, permissionPrompts };
      };
      return { ...snapshot, groups: snapshot.groups.map((group) => ({ ...group, sessions: group.sessions.map(add) })) };
    },
    version: () => version,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed = true;
      for (const each of [...held.values()]) each.settle(undefined);
    },
  };
}

/** `source`'s snapshots with the prompts the page can answer: the last view, so nothing on the server reads their inputs. */
export function createPermissionView(source: Pick<SnapshotView, 'latest' | 'subscribe'>, prompts: PermissionPrompts): SnapshotView {
  return createDecoratedView(source, prompts);
}

const ANSWER_ROUTE = decodeURIComponent(permissionAnswerPath(':sessionId', ':promptId'));

/** What the page says when the prompt isn't waiting any more. */
export const PROMPT_GONE = "It's no longer waiting here: it was answered in the terminal or another tab, or its time in pitwall ran out. If the session still waits, answer it in its terminal.";

export function registerPermissionPrompts(
  app: Hono,
  options: { hookToken: string; answerKey: string; indexer: Pick<Indexer, 'latest'>; prompts: PermissionPrompts },
): void {
  const { indexer, prompts } = options;
  app.use(HOOK_PERMISSION_PATH, hookChecks(options.hookToken));
  app.post(HOOK_PERMISSION_PATH, bodyLimit({ maxSize: PERMISSION_BODY_MAX_BYTES, onError: (c) => c.body(null, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store');
    let value: unknown;
    try {
      value = JSON.parse(await c.req.text());
    } catch {
      return c.body(null, 400);
    }
    const ask = parseAsk(value);
    if (ask === undefined) return c.body(null, 400);
    if (!resolveSession(indexer, ask.sessionId).ok) return c.body(null, 404);
    const holding = prompts.hold(ask);
    if (holding === 'full') return c.body(null, 429);
    // The hook went: killed at its timeout, or with its session.
    const response = (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing;
    response?.once('close', holding.cancel);
    if (response?.destroyed === true) holding.cancel();
    const behavior = await holding.answered;
    if (behavior === undefined) return c.body(null, 204);
    return c.json({ behavior, proof: answerProof(options.answerKey, ask.nonce, behavior) });
  });

  app.post(ANSWER_ROUTE, bodyLimit({ maxSize: 1024, onError: (c) => c.json({ ok: false, error: 'That answer is too long.' } satisfies PermissionAnswerResult, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const answer = (result: PermissionAnswerResult, status: 200 | 400 | 404 | 415 | 503) => c.json(result, status);
    if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return answer({ ok: false, error: 'The answer has to be JSON.' }, 415);
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      body = undefined;
    }
    if (!isPlainRecord(body) || Object.keys(body).length !== 1 || (body.behavior !== 'allow' && body.behavior !== 'deny')) {
      return answer({ ok: false, error: 'The answer has to be allow or deny.' }, 400);
    }
    const lookup = resolveSession(indexer, c.req.param('sessionId'));
    if (!lookup.ok) return answer({ ok: false, error: LOOKUP_ERRORS[lookup.status] }, lookup.status);
    const outcome = await prompts.answer(lookup.session.sessionId, c.req.param('promptId') ?? '', body.behavior);
    return outcome === 'answered' ? answer({ ok: true }, 200) : answer({ ok: false, error: PROMPT_GONE }, 404);
  });
}
