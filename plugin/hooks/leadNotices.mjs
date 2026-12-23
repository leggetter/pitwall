#!/usr/bin/env node
// pitwall's prompt hook for leads (W269). Claude Code runs it on UserPromptSubmit, before the prompt goes to
// the model, and waits for it (not async, unlike sessionEvent.mjs, since only a hook that finishes can add
// context). It asks the running pitwall for the lead notices waiting for this session (POST /hooks/notices,
// common.mjs' fetchLeadNotices()) and adds them to the prompt as `additionalContext`: "Since your last
// reply: your worker … started." Each notice is handed over once, and only to the session it is for: the id
// is Claude Code's, from the hook's input.
//
// What it sends: the session id, nothing else; never the prompt. What it adds: pitwall's own lead-in for it
// (CONTEXT_LEAD_IN, the same words as LEAD_NOTICE_CONTEXT_LEAD_IN in src/shared/protocol.ts; a test keeps the
// two the same), then only the sentences that follow noticeLine()'s grammar (acceptable()), from an answer of
// at most TEXT_MAX characters with no control, bidi or other hidden character. Anything else is dropped, so a
// listener that isn't pitwall can't add its own words (W269's review, L2).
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

/** What a worker waits on, in pitwall's words: waitingWords() in src/server/leadNotices.ts, kept the same by a test. */
export const WAITING_WORDS = [
  'a permission prompt',
  'a dialog',
  'a question on its screen',
  'a sandbox request',
  'a prompt on its screen',
  'the question at the end of its last message',
  'its hand-off, to clear and continue it',
  'what Claude Code says it needs',
  "a next step pitwall's recap gives as your user's",
  'its next prompt, since pitwall resumed or restarted it',
  'your user, since Claude Code says it is blocked',
  'something pitwall cannot name',
];
/** @param {string} text */
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const WAIT = `, and is waiting on your user for (?:${WAITING_WORDS.map(escape).join('|')})`;
// noticeLine()'s grammar (W269's review, L2): who, the optional ids, then one of its fixed endings. A name has
// no quote, `<`, `>` or hidden character and at most 100 characters, as quotableName() allows.
const NAME = `[^"<>\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff\\ufff9-\\ufffb]{1,100}`;
const WHO = `(?:A worker|Worker "${NAME}")(?: \\([0-9a-f]{8}(?:, http://127\\.0\\.0\\.1:[0-9]{1,5}/\\?session=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\\))?`;
const ENDING = [
  `(?:started|now reports to you)(?:${WAIT})?\\.`,
  `is waiting on your user for (?:${WAITING_WORDS.map(escape).join('|')})\\.`,
  `(?:finished|failed|was stopped|ended) (?:without a report to you|; its newest report to you was at [0-2][0-9]:[0-5][0-9])(?:${WAIT})?\\.`,
].join('|');
const LINE = new RegExp(`${WHO} (?:${ENDING})`, 'gu');

/**
 * The text to add for what pitwall answered, or undefined: its lead-in, then only the sentences that follow
 * noticeLine()'s grammar, within TEXT_MAX; anything else in the answer is dropped (W269's review, L2: a
 * listener that isn't pitwall, on server.json's port after a crash, could answer anything).
 * @param {unknown} text
 * @returns {string | undefined}
 */
export function acceptable(text) {
  if (typeof text !== 'string' || text.length > TEXT_MAX || !text.startsWith(`${CONTEXT_LEAD_IN} `) || HIDDEN.test(text)) return undefined;
  const lines = [...text.slice(CONTEXT_LEAD_IN.length + 1).matchAll(LINE)].map((match) => match[0]);
  return lines.length === 0 ? undefined : [CONTEXT_LEAD_IN, ...lines].join(' ');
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
  const text = acceptable(await fetchLeadNotices(sessionId, env, deps));
  if (text === undefined) return undefined;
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
