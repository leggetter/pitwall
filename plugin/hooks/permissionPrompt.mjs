#!/usr/bin/env node
// pitwall's permission hook (W263, spike 027). Claude Code runs it on PermissionRequest, beside its own
// dialog: it sends the prompt to the running pitwall (POST /hooks/permission), waits for your click on the
// page, and prints that allow or deny. The first answer wins, the page's or the terminal's.
//
// What it sends, to the server server.json names, with the hook token: the session id, a sub-agent's id when
// one asks, the tool's name, its whole input, and a random number. Nothing else of its input: not the
// suggested rules, the working directory or the transcript's path. pitwall keeps them in memory only while
// the prompt waits.
//
// It never allows by default. It prints a decision only for a 200 whose proof, an HMAC over this request's
// own random number and the answer, was made with the answer key in hook-token.json. No request carries that
// key, so a listener that isn't pitwall, on server.json's port after a crash, can't answer. Everything else
// (no pitwall, a refused or dropped connection, a 204, any other answer, its own timeout, a bug) prints
// nothing and exits 0, which leaves Claude Code's dialog to decide.
//
// Not sent: a question or a plan (LEFT_TO_THE_TERMINAL), which ask for more than yes or no; an input over
// INPUT_MAX_BYTES; and any call of a `claude -p` or SDK run, where nobody sees a dialog and Claude Code would
// wait for this hook before it denies the call.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';
import { isMain, isRecord, readAnswerKey, readInput, runningPitwall } from './common.mjs';

/** PERMISSION_INPUT_MAX_BYTES, HOOK_PERMISSION_PATH and NOT_FOR_THE_PAGE on the server; a test keeps each the same. */
export const INPUT_MAX_BYTES = 64 * 1024;
export const PERMISSION_PATH = '/hooks/permission';
export const LEFT_TO_THE_TERMINAL = new Set(['AskUserQuestion', 'ExitPlanMode']);
/** How long it waits: past pitwall's own limit (580 s), under its timeout in hooks.json (600 s). */
export const WAIT_MS = 590_000;
const ANSWER_MAX_BYTES = 1024;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What the model reads as the reason when you press Deny. */
export const DENY_MESSAGE = 'The user denied this in pitwall.';

/**
 * What to send for the hook's input, without the random number, or undefined for a prompt left to the terminal.
 * @param {string} inputText
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ session_id: string, agent_id?: string, tool_name: string, tool_input: Record<string, unknown> } | undefined}
 */
export function askOf(inputText, env) {
  try {
    if ((env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk')) return undefined;
    const input = JSON.parse(inputText);
    if (!isRecord(input) || input.hook_event_name !== 'PermissionRequest') return undefined;
    const { session_id: sessionId, agent_id: agentId, tool_name: name, tool_input: toolInput } = input;
    if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return undefined;
    if (typeof name !== 'string' || LEFT_TO_THE_TERMINAL.has(name) || !isRecord(toolInput)) return undefined;
    if (agentId !== undefined && typeof agentId !== 'string') return undefined;
    if (Buffer.byteLength(JSON.stringify(toolInput), 'utf8') > INPUT_MAX_BYTES) return undefined;
    return { session_id: sessionId, ...(agentId === undefined ? {} : { agent_id: agentId }), tool_name: name, tool_input: toolInput };
  } catch {
    return undefined;
  }
}

/**
 * The decision in pitwall's answer, or undefined unless its proof is for `nonce`, this answer and `key`.
 * @param {string} text
 * @param {string} nonce
 * @param {string} key
 * @returns {'allow' | 'deny' | undefined}
 */
export function decisionOf(text, nonce, key) {
  try {
    const answer = JSON.parse(text);
    if (!isRecord(answer) || typeof answer.proof !== 'string') return undefined;
    const { behavior, proof } = answer;
    if (behavior !== 'allow' && behavior !== 'deny') return undefined;
    const expected = createHmac('sha256', key).update(`pitwall-permission-answer\n${nonce}\n${behavior}`, 'utf8').digest();
    const presented = Buffer.from(proof, 'base64url');
    return presented.length === expected.length && timingSafeEqual(presented, expected) ? behavior : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Posts `body` and resolves to a 200's text, or undefined for anything else. node:http, since fetch gives up
 * on an answer that takes over 300 s. Never rejects.
 * @param {string} url
 * @param {string} token
 * @param {string} body
 * @param {number} waitMs
 * @returns {Promise<string | undefined>}
 */
function post(url, token, body, waitMs) {
  return new Promise((resolve) => {
    const req = request(
      `${url}${PERMISSION_PATH}`,
      { method: 'POST', agent: false, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body, 'utf8') } },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        let size = 0;
        res.on('data', (/** @type {Buffer} */ chunk) => {
          size += chunk.length;
          if (size > ANSWER_MAX_BYTES) finish(undefined);
          else chunks.push(chunk);
        });
        res.once('end', () => finish(res.statusCode === 200 && res.complete ? Buffer.concat(chunks).toString('utf8') : undefined));
        res.once('error', () => finish(undefined));
        res.once('close', () => finish(undefined));
      },
    );
    const timer = setTimeout(() => finish(undefined), waitMs);
    /** @param {string | undefined} text */
    function finish(text) {
      clearTimeout(timer);
      resolve(text);
      req.destroy();
    }
    req.on('error', () => finish(undefined));
    req.once('close', () => finish(undefined));
    req.end(body);
  });
}

/**
 * What to print for the input: your answer as the hook's decision, or undefined for nothing. Never rejects.
 * @param {string} inputText
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean, waitMs?: number }} [deps]
 * @returns {Promise<string | undefined>}
 */
export async function runHook(inputText, env, deps = {}) {
  try {
    const ask = askOf(inputText, env);
    if (ask === undefined) return undefined;
    const pitwall = runningPitwall(env, deps);
    const key = pitwall === undefined ? undefined : readAnswerKey(pitwall.tokenFile, pitwall.url);
    if (pitwall === undefined || key === undefined) return undefined;
    const nonce = randomBytes(32).toString('base64url');
    const text = await post(pitwall.url, pitwall.token, JSON.stringify({ ...ask, nonce }), deps.waitMs ?? WAIT_MS);
    const behavior = text === undefined ? undefined : decisionOf(text, nonce, key);
    if (behavior === undefined) return undefined;
    // Only the decision: never a changed input, and never a rule for later calls.
    const decision = behavior === 'allow' ? { behavior } : { behavior, message: DENY_MESSAGE };
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
  } catch {
    return undefined;
  }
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
