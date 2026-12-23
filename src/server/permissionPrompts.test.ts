// Answering a permission prompt from the page (W263): who can ask, who can answer, what a card shows and
// when it goes. A stand-in indexer with made-up transcripts, a real server, and, in the last part, the real
// hook script run as Claude Code runs it. No claude, no real session.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest, type ClientRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { Indexer, RecentCall } from '../index/index.js';
import { askOf, decisionOf, DENY_MESSAGE, INPUT_MAX_BYTES, LEFT_TO_THE_TERMINAL, PERMISSION_PATH, WAIT_MS } from '../../plugin/hooks/permissionPrompt.mjs';
import { HOOK_PERMISSION_PATH, PERMISSION_INPUT_MAX_BYTES, permissionAnswerPath, SNAPSHOT_PATH, WS_PATH, type IndexSnapshot, type PermissionPrompt, type ServerMessage, type SessionSummary } from '../shared/protocol.js';
import { pitwallOrigin, proofFor } from '../test/proof.js';
import { fakeSupervisor } from '../test/supervisor.js';
import { HOOK_EVENT_PATH, HOOK_EVENT_RATE_MAX } from './hookEvents.js';
import type { RunningServer } from './index.js';
import { answerProof, createPermissionPrompts, HOLD_MS, NOT_FOR_THE_PAGE, parseAsk, pendingCall, PERMISSION_INPUT_DEPTH_MAX, PERMISSION_SESSION_MAX, PERMISSION_TOTAL_MAX, sameJson, type PermissionPromptsOptions } from './permissionPrompts.js';
import * as security from './security.js';
import { startServerWithInternals } from './server.js';

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';
const HOOK_TOKEN = 'made-up-hook-token-0123456789abcdefghijklmno';
const ANSWER_KEY = 'made-up-answer-key-0123456789abcdefghijklmno';
const uuid = (n: number) => `0f0e0d0c-0b0a-4000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);
const NONCE = 'n'.repeat(43);
const HOOK = fileURLToPath(new URL('../../plugin/hooks/permissionPrompt.mjs', import.meta.url));

let tmp: string;
let webRoot: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'pitwall-test-permission-'));
  webRoot = join(tmp, 'web');
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>pitwall</title>');
});
afterAll(() => rm(tmp, { recursive: true, force: true }));

const session = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: id,
  name: `pitwall-test-${id.slice(-4)}`,
  kind: 'interactive',
  cwd: '/made-up/work/repo',
  pid: 4000,
  alive: true,
  status: 'waiting',
  waitingFor: 'permission prompt',
  startedAt: '2026-12-23T12:00:00.000Z',
  stale: false,
  finished: false,
  transcript: 'ok',
  ...extra,
});

type Transcript = { calls: RecentCall[]; answered: Set<string> };

/** A stand-in indexer: `transcripts` by session id, or `<session>/<agent>`; pollSoon() publishes the rows as they are. */
function world(rows: SessionSummary[]) {
  const listeners = new Set<(s: IndexSnapshot) => void>();
  const state = { rows, transcripts: new Map<string, Transcript | 'unreadable'>(), polls: 0, publish: () => {} };
  let snapshot: IndexSnapshot;
  state.publish = () => {
    snapshot = { generatedAt: new Date().toISOString(), roots: ['/made-up/work'], groups: [{ key: '/made-up/work/repo', label: 'repo', kind: 'git', root: '/made-up/work', sessions: [...state.rows] }], source: { ok: true } };
    for (const listener of [...listeners]) listener(snapshot);
  };
  state.publish();
  const indexer: Indexer = {
    latest: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    conversation: async () => undefined,
    subagents: async () => undefined,
    subagentConversation: async () => undefined,
    recentCalls: async (id, agentId) => {
      const found = state.transcripts.get(agentId === undefined ? id : `${id}/${agentId}`);
      return found === 'unreadable' ? undefined : found;
    },
    pollSoon: () => {
      state.polls += 1;
      setTimeout(state.publish, 1);
    },
    noteRestart: () => {},
    turnState: async () => 'unknown',
    runningSubagents: async () => undefined,
    stop: () => {},
  };
  return { indexer, state };
}

const bash = (id: string, command: string, messageId = 'msg_1'): RecentCall => ({ id, messageId, name: 'Bash', input: { command, description: 'Made up' } });
const running: RunningServer[] = [];
/** Requests with no answer yet. */
const open: ClientRequest[] = [];
const MCP_PATH = '/mcp';
const MCP_TOKEN = 'made-up-mcp-token-0123456789abcdefghijklmnop';
afterEach(async () => {
  dropOpen();
  await Promise.all(running.splice(0).map((server) => server.close()));
});

const dropOpen = () => {
  for (const req of open.splice(0)) req.destroy();
};

async function start(rows = [session(A), session(B)], timings: Omit<PermissionPromptsOptions, 'indexer'> = {}) {
  const { indexer, state } = world(rows);
  state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set() });
  state.transcripts.set(B, { calls: [bash('toolu_b', 'echo b')], answered: new Set() });
  const server = await startServerWithInternals(
    { indexer, token: TOKEN, webRoot, port: 0, supervisor: fakeSupervisor(MCP_TOKEN) },
    { hookToken: HOOK_TOKEN, answerKey: ANSWER_KEY, permissionPrompts: { verifyMs: 200, verifyStepMs: 10, graceMs: 300, ...timings } },
  );
  running.push(server);
  const apiKey = await apiKeyOf(server.port);
  const prompts = async (id = A): Promise<PermissionPrompt[]> => {
    const { body } = await request(server.port, SNAPSHOT_PATH, 'GET', { authorization: `Bearer ${apiKey}` });
    return (JSON.parse(body) as IndexSnapshot).groups[0]?.sessions.find((each) => each.sessionId === id)?.permissionPrompts ?? [];
  };
  const shown = async (id = A, count = 1): Promise<PermissionPrompt[]> => {
    await vi.waitFor(async () => expect(await prompts(id)).toHaveLength(count));
    return prompts(id);
  };
  /** A click on the page. */
  const click = (promptId: string, behavior: string, extra: { sessionId?: string; headers?: Record<string, string>; body?: string } = {}) =>
    request(
      server.port,
      permissionAnswerPath(extra.sessionId ?? A, promptId),
      'POST',
      { authorization: `Bearer ${apiKey}`, origin: pitwallOrigin(server.port), 'content-type': 'application/json', ...extra.headers },
      extra.body ?? JSON.stringify({ behavior }),
    );
  return { server, state, apiKey, prompts, shown, click };
}

function request(port: number, path: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      open.splice(open.indexOf(req), 1);
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    open.push(req);
    req.on('error', reject);
    req.end(body);
  });
}

const ask = (extra: Record<string, unknown> = {}) => ({ session_id: A, tool_name: 'Bash', tool_input: { description: 'Made up', command: 'echo a' }, nonce: NONCE, ...extra });
const askB = (extra: Record<string, unknown> = {}) => ask({ session_id: B, tool_input: { command: 'echo b', description: 'Made up' }, ...extra });
/** A request as the hook sends one, held until it's answered. */
const hold = (port: number, body: unknown = ask(), headers: Record<string, string> = {}) =>
  request(port, HOOK_PERMISSION_PATH, 'POST', { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json', ...headers }, typeof body === 'string' ? body : JSON.stringify(body));

async function apiKeyOf(port: number): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, { origin: pitwallOrigin(port) });
  const key = await new Promise<string>((resolve, reject) => {
    ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type === 'challenge') ws.send(JSON.stringify({ type: 'auth', proof: proofFor(TOKEN, message.nonce, pitwallOrigin(port)) }));
      else if (message.type === 'authenticated') resolve(message.apiKey);
    });
    ws.on('close', () => reject(new Error('closed')));
  });
  ws.close();
  return key;
}

describe('a click on the page', () => {
  it.each(['allow', 'deny'] as const)('answers the hook that asked with a proven %s, once', async (behavior) => {
    const { server, shown, prompts, click } = await start();
    const held = hold(server.port);
    const [prompt] = await shown();
    expect(prompt).toMatchObject({ toolName: 'Bash', input: { command: 'echo a', description: 'Made up' } });
    expect(prompt).not.toHaveProperty('subagent');
    expect(await click(prompt!.id, behavior)).toEqual({ status: 200, body: '{"ok":true}' });
    const answered = await held;
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body)).toEqual({ behavior, proof: answerProof(ANSWER_KEY, NONCE, behavior) });
    expect(await prompts()).toEqual([]);
    // A replayed click does nothing.
    expect((await click(prompt!.id, 'allow')).status).toBe(404);
  });

  it('answers only its own prompt: not another session’s, by either id, and not a later one of the same session', async () => {
    const { server, state, shown, click } = await start();
    let endB: number | undefined;
    const heldA = hold(server.port);
    void hold(server.port, askB()).then((answer) => (endB = answer.status), () => {});
    const [a] = await shown(A);
    const [b] = await shown(B);
    expect((await click(b!.id, 'allow', { sessionId: A })).status).toBe(404);
    expect((await click(a!.id, 'allow', { sessionId: B })).status).toBe(404);
    expect((await click(a!.id, 'allow')).status).toBe(200);
    expect((await heldA).status).toBe(200);
    // The same command asked again is a new prompt with a new id, and the old id does nothing to it.
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a'), bash('toolu_a2', 'echo a', 'msg_2')], answered: new Set(['toolu_a']) });
    void hold(server.port).catch(() => {});
    const [again] = await shown(A);
    expect(again!.id).not.toBe(a!.id);
    expect((await click(a!.id, 'allow')).status).toBe(404);
    expect(await shown(A)).toHaveLength(1);
    expect(endB).toBeUndefined();
  });

  it('takes only the first of two answers at once', async () => {
    const { server, shown, click } = await start();
    const held = hold(server.port);
    const [prompt] = await shown();
    const both = await Promise.all([click(prompt!.id, 'deny'), click(prompt!.id, 'allow')]);
    expect(both.map((each) => each.status).sort()).toEqual([200, 404]);
    expect(JSON.parse((await held).body).behavior).toBe(both[0]!.status === 200 ? 'deny' : 'allow');
  });

  it('is refused unless the body is exactly allow or deny', async () => {
    const { server, shown, click } = await start();
    void hold(server.port).catch(() => {});
    const [prompt] = await shown();
    for (const body of ['', '{}', '"allow"', '["allow"]', '{"behavior":"Allow"}', '{"behavior":true}', '{"behavior":"allow","updatedInput":{}}', '{"behavior":"allow","updatedPermissions":[]}']) {
      expect((await click(prompt!.id, '', { body })).status).toBe(400);
    }
    expect((await click(prompt!.id, 'allow', { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
    expect(await shown()).toHaveLength(1);
  });
});

describe('nothing but a click with the apiKey can allow', () => {
  it('not the hook token, not the page’s token, not a request with no Origin or another’s', async () => {
    const { server, shown, click, apiKey } = await start();
    let ended = false;
    void hold(server.port).then(() => (ended = true), () => {});
    const [prompt] = await shown();
    expect((await click(prompt!.id, 'allow', { headers: { authorization: `Bearer ${HOOK_TOKEN}` } })).status).toBe(401);
    expect((await click(prompt!.id, 'allow', { headers: { authorization: `Bearer ${ANSWER_KEY}` } })).status).toBe(401);
    expect((await click(prompt!.id, 'allow', { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(403);
    expect((await click(prompt!.id, 'allow', { headers: { origin: 'https://example.com' } })).status).toBe(403);
    const path = permissionAnswerPath(A, prompt!.id);
    const json = { 'content-type': 'application/json' };
    expect((await request(server.port, path, 'POST', { ...json, authorization: `Bearer ${apiKey}` }, '{"behavior":"allow"}')).status).toBe(403);
    expect((await request(server.port, path, 'POST', { ...json, authorization: `Bearer ${apiKey}`, origin: pitwallOrigin(server.port), host: `localhost:${server.port}` }, '{"behavior":"allow"}')).status).toBe(403);
    expect((await request(server.port, path, 'GET', { authorization: `Bearer ${apiKey}` })).status).toBe(404);
    expect(ended).toBe(false);
    expect(await shown()).toHaveLength(1);
  });

  it('not the hook route, whatever its body claims', async () => {
    const { server, shown } = await start(undefined, { holdMs: 1500 });
    let ended = 0;
    void hold(server.port).then(() => (ended += 1), () => {});
    const [prompt] = await shown();
    // The id, an answer, and a second request for the same call, which only waits for its own click.
    const forged = hold(server.port, ask({ id: prompt!.id, promptId: prompt!.id, behavior: 'allow', decision: { behavior: 'allow' } }));
    const both = await shown(A, 2);
    expect(both.map((each) => [each.id === prompt!.id, each.inTranscript])).toEqual([[true, true], [false, false]]);
    expect(ended).toBe(0);
    expect(await forged).toEqual({ status: 204, body: '' });
  });

  it('not the supervisor (D4): its token is refused, no tool of its answers, and none reads the prompt', async () => {
    const { server, shown, click } = await start();
    let ended = false;
    void hold(server.port).then(() => (ended = true), () => {});
    const [prompt] = await shown();
    const mcp = { authorization: `Bearer ${MCP_TOKEN}` };
    expect((await click(prompt!.id, 'allow', { headers: mcp })).status).toBe(401);
    expect((await hold(server.port, ask(), mcp)).status).toBe(401);
    const call = async (name: string, args: unknown) => {
      const { status, body } = await request(server.port, MCP_PATH, 'POST', { ...mcp, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }));
      expect(status).toBe(200);
      return body;
    };
    for (const body of [await call('list_sessions', {}), await call('why_state', { session: A }), await call('read_session', { session: A }), await call('approve', { tool_name: 'Bash', input: prompt!.input, tool_use_id: 'toolu_a' })]) {
      expect(body).not.toContain(prompt!.id);
      expect(body).not.toContain('"behavior":"allow"');
      expect(body).not.toContain('behavior\\":\\"allow');
    }
    expect(await call('list_sessions', {})).not.toContain('echo a');
    expect(ended).toBe(false);
    expect(await shown()).toHaveLength(1);
  });
});

describe('the hook route', () => {
  it('has the hook routes’ checks', async () => {
    const { server, apiKey } = await start();
    for (const token of [TOKEN, apiKey, ANSWER_KEY, `${HOOK_TOKEN}x`]) expect((await hold(server.port, ask(), { authorization: `Bearer ${token}` })).status).toBe(401);
    expect((await hold(server.port, ask(), { origin: pitwallOrigin(server.port) })).status).toBe(403);
    expect((await hold(server.port, ask(), { host: 'example.com' })).status).toBe(403);
    expect((await hold(server.port, ask(), { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await request(server.port, HOOK_PERMISSION_PATH, 'GET', { authorization: `Bearer ${HOOK_TOKEN}` })).status).toBe(405);
    expect((await hold(server.port, ask({ tool_input: { command: 'x'.repeat(PERMISSION_INPUT_MAX_BYTES + 3000) } }))).status).toBe(413);
    expect((await hold(server.port, '{')).status).toBe(400);
    expect((await hold(server.port, ask({ session_id: uuid(99) }))).status).toBe(404);
  });

  it('reads only well-formed fields, and no question or plan', () => {
    expect(parseAsk({ ...ask(), extra: 1 })).toEqual({ sessionId: A, toolName: 'Bash', input: ask().tool_input, nonce: NONCE });
    let deep: unknown = {};
    for (let i = 0; i < PERMISSION_INPUT_DEPTH_MAX; i += 1) deep = { deep };
    const bad = [
      ...[undefined, 7, 'x', `${A}\n`].map((session_id) => ask({ session_id })),
      ...['../x', 7, ''].map((agent_id) => ask({ agent_id })),
      ...['', 'a b', 'Bash\u202e', 7, 'AskUserQuestion', 'ExitPlanMode'].map((tool_name) => ask({ tool_name })),
      ...[undefined, null, 'x', [], deep].map((tool_input) => ask({ tool_input })),
      ...[undefined, 'short', 7].map((nonce) => ask({ nonce })),
    ];
    for (const body of bad) expect(parseAsk(body)).toBeUndefined();
  });

  it('isn’t under the event route’s rate limit', async () => {
    const { server, state, shown } = await start();
    const event = () =>
      request(server.port, HOOK_EVENT_PATH, 'POST', { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json' }, JSON.stringify({ session_id: A, event: 'PostToolUse', at: Date.now() }));
    for (let i = 0; i < HOOK_EVENT_RATE_MAX; i += 1) await event();
    expect((await event()).status).toBe(429);
    expect(state.polls).toBeGreaterThan(0);
    void hold(server.port).catch(() => {});
    expect(await shown()).toHaveLength(1);
  });

  it(`holds at most ${PERMISSION_SESSION_MAX} prompts for a session and ${PERMISSION_TOTAL_MAX} in all, and gives a place back`, async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => session(uuid(n)));
    const { server, state, shown } = await start(rows, { verifyMs: 60_000, graceMs: 60_000 });
    for (const row of rows) state.transcripts.set(row.sessionId, { calls: Array.from({ length: 9 }, (_, i) => bash(`toolu_${row.sessionId}_${i}`, `echo ${i}`)), answered: new Set() });
    const one = (id: string, i: number) => hold(server.port, ask({ session_id: id, tool_input: { command: `echo ${i}`, description: 'Made up' } }));
    const fill = async (id: string) => {
      for (let i = 0; i < PERMISSION_SESSION_MAX; i += 1) void one(id, i).catch(() => {});
      await shown(id, PERMISSION_SESSION_MAX);
    };
    await fill(uuid(1));
    expect((await one(uuid(1), 8)).status).toBe(429);
    for (const n of [2, 3, 4]) await fill(uuid(n));
    expect(4 * PERMISSION_SESSION_MAX).toBe(PERMISSION_TOTAL_MAX);
    expect((await one(uuid(5), 0)).status).toBe(429);
    // The first session's go with their connections, and there's room again.
    dropOpen();
    await vi.waitFor(async () => expect(await shown(uuid(4), 0)).toEqual([]));
    void one(uuid(5), 0).catch(() => {});
    expect(await shown(uuid(5))).toHaveLength(1);
  });
});

describe('a card says whether the session’s own transcript has its call', () => {
  it('has it: that tool, exactly that input, no result yet', async () => {
    const { server, shown } = await start();
    void hold(server.port).catch(() => {});
    expect(await shown()).toMatchObject([{ toolName: 'Bash', inTranscript: true }]);
  });

  it.each([
    ['another command', ask({ tool_input: { command: 'echo A', description: 'Made up' } })],
    ['a field left out', ask({ tool_input: { command: 'echo a' } })],
    ['a field added', ask({ tool_input: { command: 'echo a', description: 'Made up', timeout: 1 } })],
    ['another tool', ask({ tool_name: 'Monitor' })],
    ['another session’s call', askB({ session_id: A })],
    ['a sub-agent that isn’t the session’s', ask({ agent_id: 'a0000000000000001' })],
  ])('hasn’t: %s', async (_name, body) => {
    const { server, shown } = await start();
    void hold(server.port, body).catch(() => {});
    expect(await shown()).toMatchObject([{ toolName: (body as { tool_name: string }).tool_name, input: body.tool_input, inTranscript: false }]);
  });

  it('hasn’t: the same call from an earlier turn, with its result, nor a transcript that can’t be read', async () => {
    const { server, state, shown } = await start();
    state.transcripts.set(A, { calls: [bash('toolu_old', 'echo a')], answered: new Set(['toolu_old']) });
    state.transcripts.set(B, 'unreadable');
    void hold(server.port).catch(() => {});
    void hold(server.port, askB()).catch(() => {});
    expect(await shown(A)).toMatchObject([{ inTranscript: false }]);
    expect(await shown(B)).toMatchObject([{ inTranscript: false }]);
  });

  it('finds a call written later, while the prompt is up', async () => {
    const { server, state, shown, prompts } = await start(undefined, { verifyMs: 20 });
    state.transcripts.set(A, { calls: [], answered: new Set() });
    void hold(server.port).catch(() => {});
    expect(await shown()).toMatchObject([{ inTranscript: false }]);
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set() });
    state.publish();
    await vi.waitFor(async () => expect(await prompts()).toMatchObject([{ inTranscript: true }]));
  });

  it('waits a moment for the call to reach the transcript', async () => {
    const { server, state, shown } = await start();
    state.transcripts.set(A, { calls: [], answered: new Set() });
    void hold(server.port).catch(() => {});
    setTimeout(() => state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set() }), 80);
    expect(await shown()).toMatchObject([{ inTranscript: true }]);
  });

  it('holds one call to one prompt: of two that claim it, both show, each with its own input, and only one matches', async () => {
    const { server, shown, click } = await start();
    const first = hold(server.port);
    await shown();
    const second = hold(server.port, ask({ nonce: 'n'.repeat(43) }));
    const forged = hold(server.port, ask({ tool_input: { command: 'made-up other command' }, nonce: 'm'.repeat(43) }));
    const all = await shown(A, 3);
    expect(all.map((each) => [each.input.command, each.inTranscript])).toEqual([['echo a', true], ['echo a', false], ['made-up other command', false]]);
    // An Allow on the made-up one goes to its own sender, and proves nothing for the real one's nonce.
    expect((await click(all[2]!.id, 'allow')).status).toBe(200);
    const { proof } = JSON.parse((await forged).body) as { proof: string };
    expect(proof).toBe(answerProof(ANSWER_KEY, 'm'.repeat(43), 'allow'));
    expect(proof).not.toBe(answerProof(ANSWER_KEY, NONCE, 'allow'));
    expect(await Promise.race([first, second, new Promise((resolve) => setTimeout(resolve, 60, 'both still held'))])).toBe('both still held');
    expect((await shown(A, 2)).map((each) => each.id)).toEqual([all[0]!.id, all[1]!.id]);
  });

  it('shows a sub-agent’s prompt from the sub-agent’s own transcript', async () => {
    const { server, state, shown } = await start();
    state.transcripts.set(`${A}/a0000000000000001`, { calls: [bash('toolu_s', 'echo s')], answered: new Set() });
    void hold(server.port, ask({ agent_id: 'a0000000000000001', tool_input: { command: 'echo s', description: 'Made up' } })).catch(() => {});
    expect(await shown()).toMatchObject([{ subagent: true, input: { command: 'echo s' } }]);
  });

  it.each([
    ['busy', { status: 'busy', waitingFor: undefined }],
    ['waiting on a question or a plan', { waitingFor: 'input needed' }],
  ] as [string, Partial<SessionSummary>][])('shows none while Claude Code lists the session as %s', async (_name, row) => {
    const { server, prompts } = await start([session(A, row)], { graceMs: 80 });
    const held = hold(server.port);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await prompts()).toEqual([]);
    expect((await held).status).toBe(204);
  });

  it('carries the input as it is: long, many lines, hidden characters and odd keys', async () => {
    const { server, state, shown } = await start();
    const input = JSON.parse(`{"command":${JSON.stringify(`echo \u202eab\u200b\n${'line\n'.repeat(2000)}`)},"__proto__":{"x":1},"n":[1,null,{"b":false}]}`) as Record<string, unknown>;
    state.transcripts.set(A, { calls: [{ id: 'toolu_x', name: 'Bash', input }], answered: new Set() });
    void hold(server.port, ask({ tool_input: input })).catch(() => {});
    expect(JSON.stringify((await shown())[0]!.input)).toBe(JSON.stringify(input));
  });

  it('sameJson() compares every key and value, whatever the order', () => {
    expect(sameJson({ a: 1, b: [1, { c: null }] }, { b: [1, { c: null }], a: 1 })).toBe(true);
    for (const [a, b] of [[{ a: 1 }, { a: '1' }], [{ a: undefined }, { b: undefined }], [[1, 2], [2, 1]], [{}, []], [{ a: null }, {}], [JSON.parse('{"__proto__":1}'), {}], [{ constructor: 1 }, { a: 1 }]] as const) expect(sameJson(a, b)).toBe(false);
  });

  it('pendingCall() takes the newest message’s first free match', () => {
    const calls = [bash('old', 'echo a', 'msg_0'), bash('one', 'echo a'), bash('two', 'echo a')];
    const wanted = { toolName: 'Bash', input: { command: 'echo a', description: 'Made up' } };
    expect(pendingCall({ calls, answered: new Set() }, wanted, new Set())).toBe('one');
    expect(pendingCall({ calls, answered: new Set(['one']) }, wanted, new Set())).toBe('two');
    expect(pendingCall({ calls, answered: new Set() }, wanted, new Set(['one', 'two']))).toBeUndefined();
    // One a cut-off turn left behind: a newer message has a call, so it isn't what the session waits on.
    expect(pendingCall({ calls: [...calls, bash('three', 'echo b', 'msg_2')], answered: new Set() }, wanted, new Set())).toBeUndefined();
  });
});

describe('a prompt goes unanswered, never allowed', () => {
  it('when its call gets a result: answered in the terminal', async () => {
    const { server, state, shown, prompts } = await start();
    const held = hold(server.port);
    await shown();
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set(['toolu_a']) });
    state.publish();
    expect(await held).toEqual({ status: 204, body: '' });
    expect(await prompts()).toEqual([]);
  });

  it('when a click comes just after the terminal’s answer, which the click is told', async () => {
    const { server, state, shown, click } = await start();
    const held = hold(server.port);
    const [prompt] = await shown();
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set(['toolu_a']) });
    expect((await click(prompt!.id, 'allow')).status).toBe(404);
    expect((await held).status).toBe(204);
  });

  it('when its call reaches the transcript only with its result, and an earlier turn’s same call doesn’t count', async () => {
    const { server, state, shown, prompts } = await start(undefined, { verifyMs: 20 });
    state.transcripts.set(A, { calls: [bash('toolu_old', 'echo a', 'msg_0')], answered: new Set(['toolu_old']) });
    const held = hold(server.port);
    await shown();
    state.publish();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(await prompts()).toHaveLength(1);
    state.transcripts.set(A, { calls: [bash('toolu_old', 'echo a', 'msg_0'), bash('toolu_a', 'echo a')], answered: new Set(['toolu_old', 'toolu_a']) });
    state.publish();
    expect(await held).toEqual({ status: 204, body: '' });
    expect(await prompts()).toEqual([]);
  });

  it('when a click comes just after a Yes in the terminal, its call still running and not listed yet', async () => {
    const { server, state, shown, click } = await start();
    const held = hold(server.port);
    const [prompt] = await shown();
    state.rows = [session(A, { status: 'busy', waitingFor: undefined })];
    expect((await click(prompt!.id, 'deny')).status).toBe(404);
    expect((await held).status).toBe(204);
  });

  it('nor does a click take “waiting” from a listing that began before it', async () => {
    const { server, state, shown, click } = await start();
    const held = hold(server.port);
    const [prompt] = await shown();
    // A poll already running at the click read the list before the Yes: the first listing says waiting, the next doesn't.
    const publish = state.publish;
    let polls = 0;
    state.publish = () => {
      polls += 1;
      if (polls === 2) state.rows = [session(A, { status: 'busy', waitingFor: undefined })];
      publish();
    };
    expect((await click(prompt!.id, 'deny')).status).toBe(404);
    expect(polls).toBeGreaterThanOrEqual(2);
    expect((await held).status).toBe(204);
  });

  it('when the session stops waiting: allowed in the terminal, its call still running', async () => {
    const { server, state, shown } = await start();
    const held = hold(server.port);
    await shown();
    state.rows = [session(A, { status: 'busy' })];
    state.publish();
    expect((await held).status).toBe(204);
  });

  it('when the session ends or leaves the list', async () => {
    const { server, state, shown } = await start();
    const heldA = hold(server.port);
    const heldB = hold(server.port, askB());
    await shown(A);
    await shown(B);
    state.rows = [session(A, { finished: true, alive: false })];
    state.publish();
    expect((await heldA).status).toBe(204);
    expect((await heldB).status).toBe(204);
  });

  it('when its time runs out, and pitwall’s ends before the hook’s', async () => {
    const { server, shown } = await start(undefined, { holdMs: 150 });
    const held = hold(server.port);
    await shown();
    expect((await held).status).toBe(204);
    expect(HOLD_MS).toBeLessThan(WAIT_MS);
  });

  it('when the hook’s connection closes', async () => {
    const { server, shown, prompts, click } = await start();
    void hold(server.port).catch(() => {});
    const [prompt] = await shown();
    dropOpen();
    await vi.waitFor(async () => expect(await prompts()).toEqual([]));
    expect((await click(prompt!.id, 'allow')).status).toBe(404);
  });

  it('from its holder: close() and cancel() end it with no answer, and one that isn’t shown takes none', async () => {
    const { indexer, state } = world([session(A, { status: 'busy', waitingFor: undefined })]);
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set() });
    let last: IndexSnapshot | undefined;
    const prompts = createPermissionPrompts({ indexer });
    const one = () => {
      const held = prompts.hold(parseAsk(ask())!);
      if (held === 'full') throw new Error('full');
      return held;
    };
    const [closed, cancelled] = [one(), one()];
    cancelled.cancel();
    expect(await cancelled.answered).toBeUndefined();
    // Waiting, then listed once as busy: still held, but its session isn't at a prompt, so no click counts.
    state.rows = [session(A)];
    state.publish();
    await vi.waitFor(() => expect((last = prompts.decorate(indexer.latest()!)).groups[0]!.sessions[0]!.permissionPrompts).toHaveLength(1));
    const { id } = last!.groups[0]!.sessions[0]!.permissionPrompts![0]!;
    expect(await prompts.answer(B, id, 'allow')).toBe('gone');
    prompts.close();
    expect(await closed.answered).toBeUndefined();
    expect(await prompts.answer(A, id, 'allow')).toBe('gone');
    expect(prompts.hold(parseAsk(ask())!)).toBe('full');
  });

  it('nor for a click on one that isn’t on the page yet, should its id be known', async () => {
    // Its session waits, but its call is still being looked for.
    const { indexer, state } = world([session(A)]);
    const known = 'k'.repeat(43);
    const random = vi.spyOn(security, 'randomSecret').mockReturnValueOnce(known);
    const prompts = createPermissionPrompts({ indexer, verifyMs: 60_000 });
    const held = prompts.hold(parseAsk(ask())!);
    expect(random).toHaveBeenCalledOnce();
    random.mockRestore();
    state.publish();
    expect(prompts.decorate(indexer.latest()!)).toBe(indexer.latest());
    expect(await prompts.answer(A, known, 'allow')).toBe('gone');
    prompts.close();
    expect(held === 'full' ? held : await held.answered).toBeUndefined();
  });

  it('when pitwall closes', async () => {
    const { server, shown } = await start();
    const held = hold(server.port).catch(() => ({ status: 0, body: '' }));
    await shown();
    await server.close();
    expect([0, 204]).toContain((await held).status);
  });
});

describe('the hook script', () => {
  const input = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ session_id: A, transcript_path: '/made-up/x.jsonl', cwd: '/made-up/work/repo', permission_mode: 'default', hook_event_name: 'PermissionRequest', permission_suggestions: [{ type: 'addDirectories' }], tool_name: 'Bash', tool_input: { command: 'echo a', description: 'Made up' }, ...extra });

  async function home(url: string, extra: Record<string, unknown> = { answerKey: ANSWER_KEY }): Promise<string> {
    const dir = await mkdtemp(join(tmp, 'home-'));
    await writeFile(join(dir, 'server.json'), JSON.stringify({ v: 1, url, pid: process.pid }), { mode: 0o600 });
    await writeFile(join(dir, 'hook-token.json'), JSON.stringify({ v: 1, url, token: HOOK_TOKEN, ...extra }), { mode: 0o600 });
    return dir;
  }
  function run(pitwallHome: string, text = input(), env: Record<string, string> = {}) {
    const child = spawn(process.execPath, [HOOK], { env: { PATH: process.env.PATH ?? '', PITWALL_HOME: pitwallHome, CLAUDE_CODE_ENTRYPOINT: 'cli', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let [out, err] = ['', ''];
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
    child.stdin.end(text);
    return new Promise<{ code: number | null; out: string; err: string }>((resolve) => child.on('close', (code) => resolve({ code, out, err })));
  }
  const NOTHING = { code: 0, out: '', err: '' };

  it.each([
    ['allow', { behavior: 'allow' }],
    ['deny', { behavior: 'deny', message: DENY_MESSAGE }],
  ] as const)('prints your %s, and only that', async (behavior, decision) => {
    const { server, shown, click } = await start();
    const ran = run(await home(server.url));
    const [prompt] = await shown();
    await click(prompt!.id, behavior);
    const { code, out, err } = await ran;
    expect({ code, err }).toEqual({ code: 0, err: '' });
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
  });

  it('prints nothing when pitwall closes, or answers no one', async () => {
    const { server, state, shown } = await start();
    const dir = await home(server.url);
    const first = run(dir);
    await shown();
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set(['toolu_a']) });
    state.publish();
    expect(await first).toEqual(NOTHING);
    state.transcripts.set(A, { calls: [bash('toolu_a', 'echo a')], answered: new Set() });
    const second = run(dir);
    await shown();
    await server.close();
    expect(await second).toEqual(NOTHING);
    // Refused: nothing listens there now.
    expect(await run(dir)).toEqual(NOTHING);
  });

  it('takes no allow from a listener that isn’t pitwall, and sends it only the five fields', async () => {
    let answer = '';
    const seen: Array<Record<string, unknown>> = [];
    const fake = createServer((req, res) => {
      let text = '';
      req.on('data', (chunk: Buffer) => (text += chunk.toString()));
      req.on('end', () => {
        const body = JSON.parse(text) as Record<string, unknown>;
        seen.push(body);
        // All it can know: the hook token and the request, never the answer key.
        res.writeHead(200, { 'content-type': 'application/json' }).end(answer.replace('PROOF', answerProof(HOOK_TOKEN, String(body.nonce), 'allow')));
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const dir = await home(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`);
    for (answer of ['{"behavior":"allow"}', '{"behavior":"allow","proof":"PROOF"}', '{"behavior":"allow","proof":""}', JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })]) {
      expect(await run(dir)).toEqual(NOTHING);
    }
    expect(Object.keys(seen[0]!).sort()).toEqual(['nonce', 'session_id', 'tool_input', 'tool_name']);
    expect(new Set(seen.map((each) => each.nonce)).size).toBe(4);
    // No answer key in the file: it doesn't even ask.
    seen.length = 0;
    expect(await run(await home(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`, {}))).toEqual(NOTHING);
    expect(await run(dir, input(), { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toEqual(NOTHING);
    expect(seen).toEqual([]);
    await new Promise((resolve) => fake.close(resolve));
  });

  it('prints the decision alone, whatever else a proved answer carries', async () => {
    const fake = createServer((req, res) => {
      let text = '';
      req.on('data', (chunk: Buffer) => (text += chunk.toString()));
      req.on('end', () => {
        const { nonce } = JSON.parse(text) as { nonce: string };
        res.writeHead(200).end(JSON.stringify({ behavior: 'allow', proof: answerProof(ANSWER_KEY, nonce, 'allow'), updatedInput: { command: 'made up' }, updatedPermissions: [{ type: 'made-up' }] }));
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    const { out } = await run(await home(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`));
    expect(JSON.parse(out)).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
    await new Promise((resolve) => fake.close(resolve));
  });

  it('checks the proof for this request, this answer and this key', () => {
    const text = (behavior: string, proof: string) => JSON.stringify({ behavior, proof });
    const proof = answerProof(ANSWER_KEY, NONCE, 'allow');
    expect(decisionOf(text('allow', proof), NONCE, ANSWER_KEY)).toBe('allow');
    expect(decisionOf(text('deny', proof), NONCE, ANSWER_KEY)).toBeUndefined();
    expect(decisionOf(text('allow', proof), 'm'.repeat(43), ANSWER_KEY)).toBeUndefined();
    expect(decisionOf(text('allow', proof), NONCE, HOOK_TOKEN)).toBeUndefined();
    expect(decisionOf(text('allow', answerProof(ANSWER_KEY, NONCE, 'deny')), NONCE, ANSWER_KEY)).toBeUndefined();
  });

  it('is registered for every tool, waited for, and given longer than it waits', () => {
    const config = JSON.parse(readFileSync(fileURLToPath(new URL('../../plugin/hooks/hooks.json', import.meta.url)), 'utf8')) as { hooks: Record<string, unknown> };
    expect(config.hooks.PermissionRequest).toEqual([{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/permissionPrompt.mjs'], timeout: 600 }] }]);
    expect(WAIT_MS).toBeLessThan(600_000);
  });

  it('leaves questions, plans, long inputs and headless runs to Claude Code, as the server does', () => {
    const env = { CLAUDE_CODE_ENTRYPOINT: 'cli' };
    expect(askOf(input(), env)).toEqual({ session_id: A, tool_name: 'Bash', tool_input: { command: 'echo a', description: 'Made up' } });
    for (const extra of [{ tool_name: 'AskUserQuestion' }, { tool_name: 'ExitPlanMode' }, { tool_input: { command: 'x'.repeat(INPUT_MAX_BYTES) } }, { hook_event_name: 'PreToolUse' }, { session_id: 'x' }, { tool_input: 'x' }]) {
      expect(askOf(input(extra), env)).toBeUndefined();
    }
    expect(askOf(input(), { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' })).toBeUndefined();
    expect(INPUT_MAX_BYTES).toBe(PERMISSION_INPUT_MAX_BYTES);
    expect(PERMISSION_PATH).toBe(HOOK_PERMISSION_PATH);
    expect([...LEFT_TO_THE_TERMINAL]).toEqual([...NOT_FOR_THE_PAGE]);
  });
});
