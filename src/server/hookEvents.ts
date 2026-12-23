// The hook route (W264): the pitwall plugin's state hooks (plugin/hooks/sessionEvent.mjs) tell this
// server at once that a session started a turn, is showing a prompt, ran a tool call or ended its turn,
// so the snapshot doesn't wait up to a whole poll for it (spike 027).
//
//   POST /hooks/event   outside /api/*, so neither the page's token nor its apiKey is taken here:
//                       Host is exactly 127.0.0.1:<port>, as for every route (server.ts, before routing);
//                       any Origin header, 403: a browser sends one with a cross-origin POST, a hook none;
//                       not POST, 405; Authorization `Bearer <hook token>`, compared in constant time, else 401;
//                       Content-Type application/json, else 415; at most HOOK_EVENT_MAX_BODY_BYTES, else 413;
//                       { session_id, event, notification_type?, at } checked, else 400; a session the
//                       index doesn't list, 404; an event that would ask for a poll when its session has
//                       already asked for HOOK_EVENT_RATE_MAX in HOOK_EVENT_RATE_WINDOW_MS, 429; else 204.
//
// The rate limit counts only the events that ask for a poll (W264's security review, L1): it exists to bound
// the polls one session's hook can cause, and an event that asks for none costs a parse and a lookup. Counting
// every event let a busy session's tool calls, each a PostToolUse that changes nothing, use up the budget, so
// the permission_prompt Notification after them got 429 and Needs you waited for the next poll. Now a burst of
// tool calls never counts, and a process holding the token can keep a session at 429 only by making pitwall
// poll it at the limit's rate; at worst a refused event waits for the ordinary poll, as without the hooks.
//
//   POST /hooks/notices (W269) the plugin's prompt hook (plugin/hooks/leadNotices.mjs) asks for the lead notices
//                       waiting for the session it runs in, to add to its next prompt: the same checks as
//                       /hooks/event, in the same order; { session_id } checked, else 400; a session the index
//                       doesn't list, 404; more than HOOK_EVENT_RATE_MAX asks for one session in
//                       HOOK_EVENT_RATE_WINDOW_MS, 429; else 200 with { text } when there are notices, each
//                       handed over once (LeadNotices.takeForPrompt()), or 204. Only that session's own, and
//                       only pitwall's fixed words about a marked lead's own workers.
//
// The hook token is this run's own (server.ts makes it, like the apiKey), new at each start, written only
// to `$PITWALL_HOME/hook-token.json` (0600, serverFile.ts) beside server.json, which never holds it. It
// lets a hook say something happened, and, since W269, take the lead notices waiting for a session's next
// prompt (POST /hooks/notices: pitwall's fixed words about a marked lead's own workers, emptied as they're
// read). Nothing else: no /api/* route takes it.
//
// What an event does: it never sets a session's state. It only asks the index to poll now, and once more
// HOOK_EVENT_SETTLE_MS later, when the session's row in the latest snapshot doesn't already show what the
// event says, so Needs you and the row's state come from Claude Code's own list and the transcript, by the
// rules every poll uses (src/shared/needsYou.ts). A forged or mistimed event can cost a poll, never a
// wrong state. Only the four fields above are read; the hook sends no prompt, tool input or reply, and
// anything else in a body is ignored, never kept or logged.
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Indexer } from '../index/index.js';
import { HOOK_NOTICES_PATH, type SessionSummary } from '../shared/protocol.js';
import { isBusy } from '../shared/needsYou.js';
import { bearerToken, tokensMatch } from './security.js';

export const HOOK_EVENT_PATH = '/hooks/event';

/** The most a hook's body may hold. The hook's own is under 200 bytes. */
export const HOOK_EVENT_MAX_BODY_BYTES = 1024;

/** At most this many events that ask for a poll, for one session, in HOOK_EVENT_RATE_WINDOW_MS; more get 429. Events that ask for none aren't counted. */
export const HOOK_EVENT_RATE_MAX = 30;
export const HOOK_EVENT_RATE_WINDOW_MS = 10_000;

/** The second poll after an event, for a hook that ran a moment before Claude Code's own list changed. */
export const HOOK_EVENT_SETTLE_MS = 1500;

/** An event older than this, or this far ahead of the server's clock, is taken but changes nothing. */
export const HOOK_EVENT_MAX_AGE_MS = 30_000;
export const HOOK_EVENT_MAX_SKEW_MS = 5_000;

/** The events a hook may send, and the Notification types among them. */
export const HOOK_EVENTS = ['UserPromptSubmit', 'Notification', 'PostToolUse', 'Stop'] as const;
export type HookEventName = (typeof HOOK_EVENTS)[number];
export const HOOK_NOTIFICATION_TYPES = ['permission_prompt', 'elicitation_dialog', 'idle_prompt'] as const;
export type HookNotificationType = (typeof HOOK_NOTIFICATION_TYPES)[number];

/** A session id as Claude Code gives it: a UUID, lower case. */
export const HOOK_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface HookEvent {
  sessionId: string;
  event: HookEventName;
  notificationType?: HookNotificationType;
  /** When the hook ran, ms since the epoch. */
  at: number;
}

/** The event in `value`, or undefined when any of its four fields isn't one of the shapes above. Other fields are ignored. */
export function parseHookEvent(value: unknown): HookEvent | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { session_id: sessionId, event, notification_type: type, at } = value as Record<string, unknown>;
  if (typeof sessionId !== 'string' || !HOOK_SESSION_ID.test(sessionId)) return undefined;
  if (!(HOOK_EVENTS as readonly unknown[]).includes(event)) return undefined;
  if (typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0) return undefined;
  const parsed: HookEvent = { sessionId, event: event as HookEventName, at };
  if (event === 'Notification') {
    if (!(HOOK_NOTIFICATION_TYPES as readonly unknown[]).includes(type)) return undefined;
    parsed.notificationType = type as HookNotificationType;
  } else if (type !== undefined) return undefined;
  return parsed;
}

/** Whether the row shows a prompt or a question for you: Claude Code's status, or the index's reason. */
const showsWaiting = (row: SessionSummary) => row.status === 'waiting' || row.needsYou?.reason === 'prompt';

/**
 * Whether a poll could change what `row` shows, given the event: false when the row already shows it, so a
 * busy session's tool calls don't each cost a poll.
 */
export function wantsPoll(event: HookEvent, row: SessionSummary): boolean {
  switch (event.event) {
    // A turn started: the row may still show it waiting, or done.
    case 'UserPromptSubmit':
      return !isBusy(row) || showsWaiting(row) || row.needsYou !== undefined;
    // A prompt or a question is on screen.
    case 'Notification':
      return !showsWaiting(row);
    // A call ran: only news when the row still shows a prompt, which has now been answered.
    case 'PostToolUse':
      return showsWaiting(row);
    // The turn ended: the row may still show it at work.
    case 'Stop':
      return isBusy(row) || row.turnEnded !== true;
  }
}

export interface HookEventOptions {
  /** This run's hook token. */
  token: string;
  /** The notices waiting for a lead's next prompt, taken (W269); undefined when none, or none are kept. */
  notices?: (sessionId: string) => string | undefined;
  indexer: Pick<Indexer, 'latest' | 'pollSoon'>;
  now?: () => number;
  settleMs?: number;
}

export interface HookEventHandle {
  /** Cancels a settle poll still waiting. */
  close(): void;
}

const refuse = (c: Context, status: 400 | 401 | 403 | 404 | 405 | 413 | 415 | 429) => {
  c.header('Cache-Control', 'no-store');
  return c.body(null, status);
};

/** Every hook route's checks, in this order: no Origin, POST, the hook token, JSON (the header above). W263's route has them too. */
export function hookChecks(token: string) {
  return async (c: Context, next: () => Promise<void>) => {
    if (c.req.header('origin') !== undefined) return refuse(c, 403);
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST');
      return refuse(c, 405);
    }
    const presented = bearerToken(c.req.header('authorization'));
    const match = tokensMatch(presented ?? '', token);
    if (presented === undefined || !match) return refuse(c, 401);
    if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return refuse(c, 415);
    await next();
    return undefined;
  };
}

export function registerHookEvents(app: Hono, options: HookEventOptions): HookEventHandle {
  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? HOOK_EVENT_SETTLE_MS;
  /** Per session: the times of its events that asked for a poll, in the window. Only listed sessions get an entry, and old ones go. */
  const recent = new Map<string, number[]>();
  let settle: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  /** True while the session is under its rate; counts this event. */
  const allow = (sessionId: string, at: number): boolean => {
    const since = at - HOOK_EVENT_RATE_WINDOW_MS;
    for (const [id, times] of recent) {
      const kept = times.filter((t) => t > since);
      if (kept.length === 0) recent.delete(id);
      else recent.set(id, kept);
    }
    const times = recent.get(sessionId) ?? [];
    if (times.length >= HOOK_EVENT_RATE_MAX) return false;
    times.push(at);
    recent.set(sessionId, times);
    return true;
  };

  const poll = () => {
    if (closed) return;
    options.indexer.pollSoon();
    // One settle poll at a time, HOOK_EVENT_SETTLE_MS after the last event that asked for a poll: the live
    // check saw Claude Code still list a session busy 0.2 s after its Stop hook ran.
    if (settle !== undefined) clearTimeout(settle);
    settle = setTimeout(() => {
      settle = undefined;
      if (!closed) options.indexer.pollSoon();
    }, settleMs);
    settle.unref?.();
  };

  const checks = hookChecks(options.token);
  app.use(HOOK_EVENT_PATH, checks);
  app.use(HOOK_NOTICES_PATH, checks);

  /** Per session: the times it asked for its notices, in the window (W269). */
  const asked = new Map<string, number[]>();
  app.post(HOOK_NOTICES_PATH, bodyLimit({ maxSize: HOOK_EVENT_MAX_BODY_BYTES, onError: (c) => refuse(c, 413) }), async (c) => {
    let value: unknown;
    try {
      value = JSON.parse(await c.req.text());
    } catch {
      return refuse(c, 400);
    }
    const sessionId = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>).session_id : undefined;
    if (typeof sessionId !== 'string' || !HOOK_SESSION_ID.test(sessionId)) return refuse(c, 400);
    const listed = options.indexer.latest()?.groups.some((group) => group.sessions.some((session) => session.sessionId === sessionId)) ?? false;
    if (!listed) return refuse(c, 404);
    const at = now();
    for (const [id, times] of asked) {
      const kept = times.filter((t) => t > at - HOOK_EVENT_RATE_WINDOW_MS);
      if (kept.length === 0) asked.delete(id);
      else asked.set(id, kept);
    }
    const times = asked.get(sessionId) ?? [];
    if (times.length >= HOOK_EVENT_RATE_MAX) return refuse(c, 429);
    times.push(at);
    asked.set(sessionId, times);
    const text = options.notices?.(sessionId);
    c.header('Cache-Control', 'no-store');
    return text === undefined ? c.body(null, 204) : c.json({ text });
  });

  app.post(HOOK_EVENT_PATH, bodyLimit({ maxSize: HOOK_EVENT_MAX_BODY_BYTES, onError: (c) => refuse(c, 413) }), async (c) => {
    let value: unknown;
    try {
      value = JSON.parse(await c.req.text());
    } catch {
      return refuse(c, 400);
    }
    const event = parseHookEvent(value);
    if (event === undefined) return refuse(c, 400);
    const row = options.indexer
      .latest()
      ?.groups.flatMap((group) => group.sessions)
      .find((session) => session.sessionId === event.sessionId);
    if (row === undefined) return refuse(c, 404);
    const at = now();
    const fresh = event.at >= at - HOOK_EVENT_MAX_AGE_MS && event.at <= at + HOOK_EVENT_MAX_SKEW_MS;
    if (fresh && wantsPoll(event, row)) {
      // Only an event that asks for a poll counts toward the rate (L1, above).
      if (!allow(event.sessionId, at)) return refuse(c, 429);
      poll();
    }
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });

  return {
    close() {
      closed = true;
      if (settle !== undefined) clearTimeout(settle);
      settle = undefined;
    },
  };
}
