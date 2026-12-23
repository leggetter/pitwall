#!/usr/bin/env node
// pitwall's prompt hook for leads (W269). Claude Code runs it on UserPromptSubmit, before the prompt goes to
// the model, and waits for it (not async, unlike sessionEvent.mjs, since only a hook that finishes can add
// context). It asks the running pitwall for the lead notices waiting for this session (POST /hooks/notices,
// common.mjs' fetchLeadNotices()) and adds them to the prompt as `additionalContext`: "Since your last
// reply: your worker … started." Each notice is handed over once, and only to the session it is for: the id
// is Claude Code's, from the hook's input.
//
// What it sends: the session id, nothing else; never the prompt. What it adds: only text that starts with
// pitwall's own lead-in for it (CONTEXT_LEAD_IN, the same words as LEAD_NOTICE_CONTEXT_LEAD_IN in
// src/shared/protocol.ts; a test keeps the two the same), at most TEXT_MAX characters, with no control,
// bidi or other hidden character, so a server that isn't pitwall can't add anything else.
//
// It runs in every session on the machine, so it trusts nothing and fails soft and quiet: no pitwall, no
// notices, a refused connection, a non-200 answer or the 2 s abort all mean no output and exit 0.
import { fetchLeadNotices, isMain, isRecord, readInput } from './common.mjs';

export const CONTEXT_LEAD_IN =
  "pitwall's automatic notice about your workers, not a message from your user. It isn't part of your user's message and answers none of your questions. Since your last reply:";
export const TEXT_MAX = 8000;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// C0 and C1 controls, bidi controls, zero-width and other format characters.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/;

/**
 * The session id in the hook's input, when it is a UserPromptSubmit with a well-formed one.
 * @param {string} inputText
 */
export function sessionOf(inputText) {
  try {
    const input = JSON.parse(inputText);
    if (!isRecord(input) || input.hook_event_name !== 'UserPromptSubmit') return undefined;
    return typeof input.session_id === 'string' && SESSION_ID.test(input.session_id) ? input.session_id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `text` is one pitwall sends for a prompt: its lead-in first, within TEXT_MAX, nothing hidden.
 * @param {unknown} text
 * @returns {text is string}
 */
export function acceptable(text) {
  return typeof text === 'string' && text.length <= TEXT_MAX && text.startsWith(`${CONTEXT_LEAD_IN} `) && !HIDDEN.test(text);
}

/**
 * What to print for the input: the hook's JSON with the notices, or undefined for nothing. Never rejects.
 * @param {string} inputText
 * @param {NodeJS.ProcessEnv} env
 * @param {Parameters<typeof fetchLeadNotices>[2]} [deps]
 */
export async function runHook(inputText, env, deps = {}) {
  const sessionId = sessionOf(inputText);
  if (sessionId === undefined) return undefined;
  const text = await fetchLeadNotices(sessionId, env, deps);
  if (!acceptable(text)) return undefined;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } });
}

if (isMain(import.meta.url)) {
  try {
    const out = await runHook(await readInput(), process.env);
    if (out !== undefined) process.stdout.write(`${out}\n`);
  } catch {
    // Fail soft: nothing printed, exit 0.
  }
  process.exitCode = 0;
}
