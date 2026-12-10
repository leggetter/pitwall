// The context limits in the plugin's hooks (W246): the running pitwall's setting, from its server file,
// read as untrusted, with a session's PITWALL_HANDOFF_THRESHOLD and PITWALL_SUBAGENT_THRESHOLD still
// beating it. Made-up transcripts and a made-up "pitwall running" only (pluginHookKit.ts).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CONTEXT_LIMIT_DEFAULT, CONTEXT_LIMIT_MAX, CONTEXT_LIMIT_MIN } from '../shared/protocol.js';
import * as note from '../../plugin/hooks/sessionNote.mjs';
import { runHook as runGuard } from '../../plugin/hooks/subagentGuard.mjs';
import { assistant, makeKit, runScript, sessionFile, subagent, usage, userLine, type Kit } from './pluginHookKit.js';

const HANDOFF = fileURLToPath(new URL('../../plugin/hooks/handoffNudge.mjs', import.meta.url));
const GUARD = fileURLToPath(new URL('../../plugin/hooks/subagentGuard.mjs', import.meta.url));
const NUDGE = fileURLToPath(new URL('../../plugin/hooks/subagentNudge.mjs', import.meta.url));
const NOTE = fileURLToPath(new URL('../../plugin/hooks/sessionNote.mjs', import.meta.url));
const AGENT = 'a65f915610a93f47e';
/** No limit from the environment unless a test gives one: the session running the tests may set both. */
const NO_ENV = { PITWALL_HANDOFF_THRESHOLD: '', PITWALL_SUBAGENT_THRESHOLD: '' };

let kit: Kit;
let n = 0;
beforeAll(async () => {
  kit = await makeKit('limits');
});
afterAll(async () => {
  await kit.close();
});
beforeEach(() => kit.setContextLimits(undefined));

const sessionId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
/** A fresh state folder, so each run nudges as if for the first time. */
const stateDir = () => {
  const dir = path.join(kit.tmp, `state-${++n}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};
const told = (stdout: string): string => (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext?: string; permissionDecisionReason?: string } }).hookSpecificOutput.additionalContext ?? '';

/** The hand-off hook on a session whose last call carried `context`, with `env` added. */
function handoff(context: number, env: Record<string, string> = {}) {
  const id = sessionId();
  const transcript = sessionFile(kit.tmp, `h-${id}`, [userLine, assistant('m1', usage(2, context - 2, 0))]);
  return runScript(HANDOFF, { session_id: id, transcript_path: transcript, cwd: kit.tmp, hook_event_name: 'Stop', stop_hook_active: false }, { ...NO_ENV, PITWALL_HOME: kit.home, PITWALL_HANDOFF_STATE_DIR: stateDir(), ...env });
}

/** The guard on a SendMessage to a finished sub-agent at `context`, with `env` added. */
function guard(context: number, env: Record<string, string> = {}) {
  const transcript = sessionFile(kit.tmp, `g-${++n}`, ['{}']);
  subagent(transcript, AGENT, { context, meta: { finished: true } });
  const input = { session_id: sessionId(), transcript_path: transcript, cwd: kit.tmp, hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to: AGENT, recipient_kind: 'agent', message: 'made up' } };
  return runScript(GUARD, input, { ...NO_ENV, PITWALL_HOME: kit.home, ...env });
}

/** The sub-agent nudge on a sub-agent's tool call at `context`, with `env` added. */
function nudge(context: number, env: Record<string, string> = {}) {
  const id = sessionId();
  const transcript = sessionFile(kit.tmp, `s-${id}`, ['{}']);
  subagent(transcript, AGENT, { context, meta: {} });
  const input = { session_id: id, transcript_path: transcript, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {}, tool_response: { stdout: 'made up' }, agent_id: AGENT };
  return runScript(NUDGE, input, { ...NO_ENV, PITWALL_HOME: kit.home, PITWALL_HANDOFF_STATE_DIR: stateDir(), ...env });
}

describe("the plugin's copy of the default and range", () => {
  it('matches the protocol', () => {
    expect([note.CONTEXT_LIMIT_DEFAULT, note.CONTEXT_LIMIT_MIN, note.CONTEXT_LIMIT_MAX]).toEqual([CONTEXT_LIMIT_DEFAULT, CONTEXT_LIMIT_MIN, CONTEXT_LIMIT_MAX]);
  });
});

describe("readServer()'s context limits", () => {
  const read = (contextLimits: unknown) => {
    kit.setContextLimits(contextLimits);
    return note.readServer(path.join(kit.home, 'server.json'))?.contextLimits;
  };

  it('takes whole numbers in range', () => {
    expect(read({ handoff: 400_000, subagents: CONTEXT_LIMIT_MIN })).toEqual({ handoff: 400_000, subagents: CONTEXT_LIMIT_MIN });
  });

  it('gives the default for each one missing, out of range or not a whole number, and keeps the rest of the file', () => {
    expect(read(undefined)).toEqual({ handoff: CONTEXT_LIMIT_DEFAULT, subagents: CONTEXT_LIMIT_DEFAULT });
    expect(read({ handoff: 10, subagents: CONTEXT_LIMIT_MAX + 1 })).toEqual({ handoff: CONTEXT_LIMIT_DEFAULT, subagents: CONTEXT_LIMIT_DEFAULT });
    expect(read({ handoff: '400000', subagents: 300_000.5 })).toEqual({ handoff: CONTEXT_LIMIT_DEFAULT, subagents: CONTEXT_LIMIT_DEFAULT });
    expect(read({ handoff: -400_000, subagents: null })).toEqual({ handoff: CONTEXT_LIMIT_DEFAULT, subagents: CONTEXT_LIMIT_DEFAULT });
    expect(read([400_000])).toEqual({ handoff: CONTEXT_LIMIT_DEFAULT, subagents: CONTEXT_LIMIT_DEFAULT });
    expect(read({ handoff: 300_000, subagents: 'lots' })).toEqual({ handoff: 300_000, subagents: CONTEXT_LIMIT_DEFAULT });
  });
});

describe('the hand-off hook', () => {
  it("uses pitwall's hand-off limit", () => {
    kit.setContextLimits({ handoff: 60_000, subagents: 300_000 });
    expect(told(handoff(70_000).stdout)).toMatch(/about 70K tokens, past the 60K/);
    expect(handoff(55_000).stdout).toBe('');
  });

  it('falls back to 200K for a value out of range', () => {
    kit.setContextLimits({ handoff: 1000, subagents: 1000 });
    expect(handoff(70_000).stdout).toBe('');
    expect(told(handoff(210_000).stdout)).toMatch(/past the 200K/);
  });

  it('lets PITWALL_HANDOFF_THRESHOLD beat the setting', () => {
    kit.setContextLimits({ handoff: 60_000, subagents: 60_000 });
    expect(handoff(70_000, { PITWALL_HANDOFF_THRESHOLD: '100000' }).stdout).toBe('');
    expect(told(handoff(110_000, { PITWALL_HANDOFF_THRESHOLD: '100000' }).stdout)).toMatch(/past the 100K/);
  });
});

describe('the SendMessage guard', () => {
  const denied = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput;

  it("uses pitwall's sub-agent limit, not the hand-off one", () => {
    kit.setContextLimits({ handoff: 900_000, subagents: 60_000 });
    expect(denied(guard(70_000).stdout)).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: expect.stringMatching(/past the 60K/) });
    expect(guard(55_000).stdout).toBe('');
  });

  it('falls back to 200K for a value out of range', () => {
    kit.setContextLimits({ handoff: 60_000, subagents: 5_000_000 });
    expect(guard(250_000).stdout).not.toBe('');
    expect(guard(150_000).stdout).toBe('');
  });

  it('lets PITWALL_SUBAGENT_THRESHOLD beat the setting', () => {
    kit.setContextLimits({ handoff: 60_000, subagents: 60_000 });
    expect(guard(70_000, { PITWALL_SUBAGENT_THRESHOLD: '400000' }).stdout).toBe('');
  });
});

describe('the guard, before any connection', () => {
  it("doesn't connect to pitwall's port under the limit its server file names", async () => {
    kit.setContextLimits({ handoff: 200_000, subagents: 400_000 });
    const transcript = sessionFile(kit.tmp, `g-${++n}`, ['{}']);
    subagent(transcript, AGENT, { context: 300_000, meta: { finished: true } });
    const input = JSON.stringify({ session_id: sessionId(), transcript_path: transcript, cwd: kit.tmp, hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_input: { to: AGENT, recipient_kind: 'agent', message: 'made up' } });
    const asked: number[] = [];
    const deps = { alive: () => true, listening: async (port: number) => (asked.push(port), true) };
    expect(await runGuard(input, { ...NO_ENV, PITWALL_HOME: kit.home }, deps)).toBeUndefined();
    expect(asked).toEqual([]);
    kit.setContextLimits({ handoff: 200_000, subagents: 250_000 });
    expect(await runGuard(input, { ...NO_ENV, PITWALL_HOME: kit.home }, deps)).toMatch(/"deny"/);
    expect(asked).toHaveLength(1);
  });
});

describe('the sub-agent nudge', () => {
  it("uses pitwall's sub-agent limit, and the variable beats it", () => {
    kit.setContextLimits({ handoff: 900_000, subagents: 60_000 });
    expect(told(nudge(70_000).stdout)).toMatch(/past 60K/);
    expect(nudge(70_000, { PITWALL_SUBAGENT_THRESHOLD: '400000' }).stdout).toBe('');
  });
});

describe('the session note', () => {
  const start = (env: Record<string, string> = {}) => runScript(NOTE, { session_id: '0f8e2c1a-3b4d-4e5f-8a9b-0c1d2e3f4a5b', hook_event_name: 'SessionStart' }, { ...NO_ENV, PITWALL_HOME: kit.home, ...env });

  it("names the sub-agent limit the guard refuses past: pitwall's, or the variable's", () => {
    kit.setContextLimits({ handoff: 400_000, subagents: 400_000 });
    expect(told(start().stdout)).toMatch(/pitwall refuses that past 400K tokens of its context\./);
    expect(told(start({ PITWALL_SUBAGENT_THRESHOLD: '1000000' }).stdout)).toMatch(/past 1M tokens/);
    kit.setContextLimits(undefined);
    expect(told(start().stdout)).toMatch(/past 200K tokens/);
  });
});
