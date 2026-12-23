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
// two the same), then only the sentences that follow noticeLine()'s grammar (acceptable()), at most LINES_MAX
// of them, from an answer of at most TEXT_MAX characters with no hidden character (hasHidden(), the server's
// hiddenCharacter() rules). A worker's name is quotableName()'s class only, and a link only to the port
// hook-token.json's URL names. Anything else is dropped, or the whole answer is, so a listener that isn't
// pitwall can't add its own words beyond what a real worker's name could say (W269's review and re-review, L2).
//
// It runs in every session on the machine, so it trusts nothing and fails soft and quiet: no pitwall, no
// notices, a refused connection, a non-200 answer or the 2 s abort all mean no output and exit 0.
import { fetchLeadNotices, isMain, isRecord, readInput } from './common.mjs';

export const CONTEXT_LEAD_IN =
  "pitwall's automatic notice about your workers, not a message from your user. It isn't part of your user's message and answers none of your questions. Since your last reply:";
export const TEXT_MAX = 8000;
/** The most sentences an answer may have: PROMPT_NOTICE_LINES_MAX in src/server/leadNotices.ts, kept the same by a test. More, and none is taken. */
export const LINES_MAX = 20;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// What src/shared/hiddenText.ts' hiddenCharacter() refuses (controls, format characters such as the bidi
// controls, zero-width characters and the tag characters U+E0000 to U+E007F, U+2028 and U+2029, lone
// surrogates and every other default-ignorable, the variation selectors among them), and what a lead's name
// can't have besides (private use, unassigned, a space other than U+0020). pitwall writes none of them.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Co}\p{Cn}]|(?! )\p{Zs}/u;
/** Emoji and text presentation selectors, allowed straight after a character that shows, as in ⚠️ (hiddenCharacter()'s one exception). */
const PRESENTATION = new Set([0xfe0e, 0xfe0f]);

/**
 * True when `text` has a character hasHidden() refuses: HIDDEN's, but U+FE0E or U+FE0F straight after a
 * character that shows.
 * @param {string} text
 */
export function hasHidden(text) {
  /** @type {string | undefined} */
  let previous;
  for (const char of text) {
    if (HIDDEN.test(char)) {
      const shows = previous !== undefined && (previous.codePointAt(0) ?? 0) > 0x20 && !HIDDEN.test(previous);
      if (!(PRESENTATION.has(char.codePointAt(0) ?? 0) && shows)) return true;
    }
    previous = char;
  }
  return false;
}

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
// noticeLine()'s grammar (W269's review, L2): who, the optional ids, then one of its fixed endings. A name is
// quotableName()'s: 1 to 100 letters, numbers, marks, emoji, spaces, `.`, `_` and `-` (leadBrief.ts'
// LEAD_NAME_CHARACTER), at least one a letter or number, none unassigned (W269's re-review, L2: the hook took
// any character but a quote, `<`, `>` and its old hidden list). A test keeps it in step with quotableName().
const NAME_CHARACTER = '(?:(?!\\p{Cn})[\\p{L}\\p{N}\\p{M}\\p{Extended_Pictographic} ._-])';
// Not U+FE0E or U+FE0F first: hasHidden() allows one after the opening quote, but quotableName() reads the name
// alone, where it follows nothing that shows (the fresh re-review's nit).
export const NAME = `(?![\\ufe0e\\ufe0f])(?=${NAME_CHARACTER}*?[\\p{L}\\p{N}])${NAME_CHARACTER}{1,100}`;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** @param {number} port */
const who = (port) => `(?:A worker|Worker "${NAME}")(?: \\([0-9a-f]{8}(?:, http://127\\.0\\.0\\.1:${port}/\\?session=${UUID})?\\))?`;
const ENDING = [
  `(?:started|now reports to you)(?:${WAIT})?\\.`,
  `is waiting on your user for (?:${WAITING_WORDS.map(escape).join('|')})\\.`,
  `(?:finished|failed|was stopped|ended)(?: without a report to you|; its newest report to you was at [0-2][0-9]:[0-5][0-9])(?:${WAIT})?\\.`,
].join('|');
/** @param {number} port */
const line = (port) => new RegExp(`${who(port)} (?:${ENDING})`, 'gu');

/**
 * The text to add for what pitwall answered, or undefined: its lead-in, then only the sentences that follow
 * noticeLine()'s grammar, with links only to `port`, the port hook-token.json's URL names; anything else in
 * the answer is dropped. Undefined for an answer over TEXT_MAX, with a hidden character anywhere, or with more
 * than LINES_MAX sentences (W269's review and re-review, L2: a listener that isn't pitwall, on server.json's
 * port after a crash, could answer anything).
 * @param {unknown} text
 * @param {unknown} port
 * @returns {string | undefined}
 */
export function acceptable(text, port) {
  if (typeof text !== 'string' || text.length > TEXT_MAX || !text.startsWith(`${CONTEXT_LEAD_IN} `) || hasHidden(text)) return undefined;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  const lines = [...text.slice(CONTEXT_LEAD_IN.length + 1).matchAll(line(port))].map((match) => match[0]);
  return lines.length === 0 || lines.length > LINES_MAX ? undefined : [CONTEXT_LEAD_IN, ...lines].join(' ');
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
  const answer = await fetchLeadNotices(sessionId, env, deps);
  const text = answer === undefined ? undefined : acceptable(answer.text, answer.port);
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
