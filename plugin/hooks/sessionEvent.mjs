#!/usr/bin/env node
// pitwall's state hook (W264, spike 027). Claude Code runs it, in the background (`async: true` in
// hooks.json), on UserPromptSubmit (a turn started), Notification of the types permission_prompt,
// elicitation_dialog and idle_prompt (a prompt or a question is on screen), PostToolUse (a call ran, so a
// prompt before it was answered) and Stop (the turn ended). It tells the running pitwall at once, so pitwall
// polls Claude Code now instead of at its next 5-second poll. pitwall sets no state from it.
//
// What it sends, to POST /hooks/event on the server server.json names, with the hook token from
// hook-token.json beside it (common.mjs' postSessionEvent()): the session id, the event's name, a
// Notification's type and the time. Never the prompt, the tool's name, input or output, the notification's
// message or the last reply, which are in its input too.
//
// It runs in every session on the machine, so it trusts nothing and fails soft and quiet: no pitwall, a
// stale or untrusted server.json, no token, a refused connection, a non-2xx answer or the 2 s abort all
// mean no output and exit 0, never a message on stderr.
import { isMain, isRecord, postSessionEvent, readInput } from './common.mjs';

const EVENTS = new Set(['UserPromptSubmit', 'Notification', 'PostToolUse', 'Stop']);
const NOTIFICATION_TYPES = new Set(['permission_prompt', 'elicitation_dialog', 'idle_prompt']);
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The event to send for the hook's input, or undefined for one this hook doesn't send.
 * @param {string} inputText
 * @returns {{ sessionId: string, event: string, notificationType?: string } | undefined}
 */
export function eventOf(inputText) {
  try {
    const input = JSON.parse(inputText);
    if (!isRecord(input)) return undefined;
    const { session_id: sessionId, hook_event_name: event, notification_type: type } = input;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined;
    if (typeof event !== 'string' || !EVENTS.has(event)) return undefined;
    if (event !== 'Notification') return { sessionId, event };
    return typeof type === 'string' && NOTIFICATION_TYPES.has(type) ? { sessionId, event, notificationType: type } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sends the input's event, if any. Resolves to the answer's status or undefined; never rejects, never prints.
 * @param {string} inputText
 * @param {NodeJS.ProcessEnv} env
 * @param {Parameters<typeof postSessionEvent>[2]} [deps]
 */
export async function runHook(inputText, env, deps = {}) {
  const event = eventOf(inputText);
  return event === undefined ? undefined : postSessionEvent(event, env, deps);
}

if (isMain(import.meta.url)) {
  try {
    await runHook(await readInput(), process.env);
  } catch {
    // Fail soft: nothing printed, exit 0.
  }
  process.exitCode = 0;
}
