// The hook route (W264), POST /hooks/event: its checks, what it reads, its rate, and what an event does to the
// snapshot (an early poll, never a state of its own). A stand-in indexer; no claude, no real session.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Indexer } from '../index/index.js';
import { HOOK_NOTICES_PATH, WS_PATH, type IndexSnapshot, type ServerMessage, type SessionSummary } from '../shared/protocol.js';
import { pitwallOrigin, proofFor } from '../test/proof.js';
import { HOOK_EVENT_MAX_BODY_BYTES, HOOK_EVENT_PATH, HOOK_EVENT_RATE_MAX, parseHookEvent, wantsPoll, type HookEvent } from './hookEvents.js';
import type { RunningServer } from './index.js';
import { startServerWithInternals } from './server.js';

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';
const HOOK_TOKEN = 'made-up-hook-token-0123456789abcdefghijklmno';
const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const LISTED = '0f0e0d0c-0b0a-4000-8000-000000000001';
const OTHER = '0f0e0d0c-0b0a-4000-8000-000000000002';
const UNLISTED = '0f0e0d0c-0b0a-4000-8000-0000000000ff';

let tmp: string;
let webRoot: string;
beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'pitwall-test-hooks-'));
  webRoot = join(tmp, 'web');
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>pitwall</title>');
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const session = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: id,
  name: `pitwall-test-${id.slice(-4)}`,
  kind: 'interactive',
  cwd: '/made-up/work/repo',
  pid: 4000,
  alive: true,
  status: 'busy',
  startedAt: new Date(NOW - 3_600_000).toISOString(),
  stale: false,
  finished: false,
  transcript: 'ok',
  lastActivityAt: new Date(NOW - 60_000).toISOString(),
  ...extra,
});

/** A stand-in indexer whose pollSoon() counts, and, when `next` is set, publishes it as the new snapshot. */
function fakeIndexer(sessions: SessionSummary[]) {
  const snap = (list: SessionSummary[]): IndexSnapshot => ({
    generatedAt: new Date(NOW).toISOString(),
    roots: ['/made-up/work'],
    groups: [{ key: '/made-up/work/repo', label: 'repo', kind: 'git', root: '/made-up/work', sessions: list }],
    source: { ok: true },
  });
  let snapshot = snap(sessions);
  const listeners = new Set<(s: IndexSnapshot) => void>();
  const state = { polls: 0, next: undefined as SessionSummary[] | undefined };
  const indexer: Indexer = {
    latest: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    conversation: async () => undefined,
    subagents: async () => undefined,
    subagentConversation: async () => undefined,
    pollSoon: () => {
      state.polls += 1;
      if (state.next !== undefined) {
        snapshot = snap(state.next);
        state.next = undefined;
        for (const listener of listeners) listener(snapshot);
      }
    },
    noteRestart: () => {},
    turnState: async () => 'unknown',
    runningSubagents: async () => undefined,
    stop: () => {},
  };
  return { indexer, state };
}

const running: RunningServer[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

async function start(sessions = [session(LISTED), session(OTHER)], settleMs = 60_000) {
  const { indexer, state } = fakeIndexer(sessions);
  const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0 }, { hookToken: HOOK_TOKEN, hookEvents: { now: () => NOW, settleMs } });
  running.push(server);
  return { server, state };
}

function request(port: number, path: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const event = (extra: Record<string, unknown> = {}) => ({ session_id: LISTED, event: 'Notification', notification_type: 'permission_prompt', at: NOW, ...extra });
/** A POST as the hook sends one: the hook token, JSON, no Origin. */
const post = (port: number, body: unknown = event(), headers: Record<string, string> = {}) =>
  request(port, HOOK_EVENT_PATH, 'POST', { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json', ...headers }, typeof body === 'string' ? body : JSON.stringify(body));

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

describe('the hook route’s checks', () => {
  it('takes the hook token and nothing else: not the page’s token, not the apiKey, not a wrong one, not none', async () => {
    const { server, state } = await start();
    const apiKey = await apiKeyOf(server.port);
    expect((await post(server.port)).status).toBe(204);
    for (const authorization of [`Bearer ${TOKEN}`, `Bearer ${apiKey}`, `Bearer ${HOOK_TOKEN}x`, 'Bearer ', HOOK_TOKEN]) {
      expect((await post(server.port, event(), { authorization })).status).toBe(401);
    }
    expect((await request(server.port, HOOK_EVENT_PATH, 'POST', { 'content-type': 'application/json' }, JSON.stringify(event()))).status).toBe(401);
    expect(state.polls).toBe(1);
  });

  it('refuses any Origin, the server’s own included, before the token', async () => {
    const { server, state } = await start();
    for (const origin of [pitwallOrigin(server.port), 'https://example.com', 'null']) {
      expect((await post(server.port, event(), { origin })).status).toBe(403);
    }
    expect(state.polls).toBe(0);
  });

  it('refuses a Host that isn’t 127.0.0.1:<port>, as every route does', async () => {
    const { server } = await start();
    expect((await post(server.port, event(), { host: `localhost:${server.port}` })).status).toBe(403);
    expect((await post(server.port, event(), { host: 'evil.example' })).status).toBe(403);
  });

  it('takes POST only, JSON only, and at most 1 KiB', async () => {
    const { server, state } = await start();
    expect((await request(server.port, HOOK_EVENT_PATH, 'GET', { authorization: `Bearer ${HOOK_TOKEN}` })).status).toBe(405);
    expect((await post(server.port, event(), { 'content-type': 'text/plain' })).status).toBe(415);
    const padded = JSON.stringify({ ...event(), pad: 'x'.repeat(HOOK_EVENT_MAX_BODY_BYTES) });
    expect((await post(server.port, padded)).status).toBe(413);
    expect((await post(server.port, '{not json')).status).toBe(400);
    expect(state.polls).toBe(0);
  });

  it('refuses a malformed event: an odd session id, an unknown event or type, a type on another event, a bad time', async () => {
    const { server, state } = await start();
    for (const bad of [
      event({ session_id: '../../x' }),
      event({ session_id: LISTED.toUpperCase() }),
      event({ event: 'PermissionRequest' }),
      event({ event: 'PreToolUse', notification_type: undefined }),
      event({ notification_type: 'auth_success' }),
      { session_id: LISTED, event: 'Notification', at: NOW },
      { session_id: LISTED, event: 'Stop', notification_type: 'idle_prompt', at: NOW },
      event({ at: 'now' }),
      event({ at: -1 }),
      [],
    ]) {
      expect((await post(server.port, bad)).status).toBe(400);
    }
    expect(state.polls).toBe(0);
  });

  it('answers 404 for a session the index doesn’t list, and polls nothing', async () => {
    const { server, state } = await start();
    expect((await post(server.port, event({ session_id: UNLISTED }))).status).toBe(404);
    expect(state.polls).toBe(0);
  });

  it('ignores every field but the four: the prompt, tool input and last reply change nothing and aren’t echoed', async () => {
    const { server, state } = await start();
    const result = await post(server.port, event({ prompt: 'P', tool_input: { command: 'rm -rf /' }, last_assistant_message: 'M', status: 'idle', needsYou: { reason: 'prompt' } }));
    expect(result).toEqual({ status: 204, body: '' });
    expect(state.polls).toBe(1);
  });

  it(`rate-limits each session to ${HOOK_EVENT_RATE_MAX} events that ask for a poll in 10 s, apart from the others`, async () => {
    const { server } = await start();
    for (let i = 0; i < HOOK_EVENT_RATE_MAX; i++) expect((await post(server.port, event({ event: 'Stop', notification_type: undefined }))).status).toBe(204);
    expect((await post(server.port, event())).status).toBe(429);
    expect((await post(server.port, event({ session_id: OTHER }))).status).toBe(204);
  });

  it('never counts events that ask for no poll: a burst of tool calls doesn’t refuse the prompt after it (security review, L1)', async () => {
    // The reviewer's case: a busy session's PostToolUse events, each 204 with no poll, then its permission_prompt.
    const { server, state } = await start();
    for (let i = 0; i < HOOK_EVENT_RATE_MAX * 3; i++) expect((await post(server.port, event({ event: 'PostToolUse', notification_type: undefined }))).status).toBe(204);
    // Stale events ask for no poll either, so they don't count.
    for (let i = 0; i < HOOK_EVENT_RATE_MAX; i++) expect((await post(server.port, event({ at: NOW - 31_000 }))).status).toBe(204);
    expect(state.polls).toBe(0);
    expect((await post(server.port, event())).status).toBe(204);
    expect(state.polls).toBe(1);
  });

  it('takes an event older than 30 s, or ahead of the clock, but polls nothing for it', async () => {
    const { server, state } = await start();
    expect((await post(server.port, event({ at: NOW - 31_000 }))).status).toBe(204);
    expect((await post(server.port, event({ at: NOW + 60_000 }))).status).toBe(204);
    expect(state.polls).toBe(0);
  });

  it('is never reachable through /api/*', async () => {
    const { server } = await start();
    expect((await request(server.port, `/api${HOOK_EVENT_PATH}`, 'POST', { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json' }, JSON.stringify(event()))).status).toBe(401);
  });
});

describe('what an event does', () => {
  it('a prompt on screen: the next snapshot, from the poll it asks for, puts the session in Needs you at once', async () => {
    const { server, state } = await start([session(LISTED, { status: 'busy' })]);
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}${WS_PATH}`, { origin: pitwallOrigin(server.port) });
    const snapshots: IndexSnapshot[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on('message', (data) => {
        const message = JSON.parse(String(data)) as ServerMessage;
        if (message.type === 'challenge') ws.send(JSON.stringify({ type: 'auth', proof: proofFor(TOKEN, message.nonce, pitwallOrigin(server.port)) }));
        else if (message.type === 'snapshot') {
          snapshots.push(message.snapshot);
          if (snapshots.length === 1) resolve();
        }
      });
      ws.on('error', reject);
    });
    // What Claude Code's own list says once the dialog shows; the event itself carries none of it.
    state.next = [session(LISTED, { status: 'waiting', waitingFor: 'permission prompt', needsYou: { reason: 'prompt' } })];
    const second = new Promise<IndexSnapshot>((resolve) => ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type === 'snapshot') resolve(message.snapshot);
    }));
    expect((await post(server.port)).status).toBe(204);
    const after = await second;
    ws.close();
    expect(state.polls).toBe(1);
    expect(after.groups[0]?.sessions[0]).toMatchObject({ sessionId: LISTED, status: 'waiting', needsYou: { reason: 'prompt' } });
  });

  it('polls once more after the settle wait, once for a burst of events', async () => {
    const { server, state } = await start([session(LISTED, { status: 'busy' })], 50);
    expect((await post(server.port)).status).toBe(204);
    expect((await post(server.port)).status).toBe(204);
    expect(state.polls).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(state.polls).toBe(3);
  });

  it('polls nothing when the row already shows what the event says', async () => {
    const { server, state } = await start([session(LISTED, { status: 'waiting', needsYou: { reason: 'prompt' } }), session(OTHER, { status: 'busy' })]);
    // Already waiting: a Notification is no news.
    expect((await post(server.port)).status).toBe(204);
    // A busy session's tool call is no news either.
    expect((await post(server.port, event({ session_id: OTHER, event: 'PostToolUse', notification_type: undefined }))).status).toBe(204);
    expect(state.polls).toBe(0);
  });
});

describe('parseHookEvent() and wantsPoll()', () => {
  const at = NOW;
  const parsed = (e: Omit<HookEvent, 'sessionId' | 'at'>): HookEvent => ({ sessionId: LISTED, at, ...e });

  it('keeps only the four fields', () => {
    expect(parseHookEvent({ session_id: LISTED, event: 'Stop', at, prompt: 'x' })).toEqual({ sessionId: LISTED, event: 'Stop', at });
    expect(parseHookEvent({ session_id: LISTED, event: 'Notification', notification_type: 'idle_prompt', at })).toEqual({ sessionId: LISTED, event: 'Notification', notificationType: 'idle_prompt', at });
    expect(parseHookEvent(null)).toBeUndefined();
  });

  it('asks for a poll only when the row could change', () => {
    const busy = session(LISTED, { status: 'busy' });
    const idle = session(LISTED, { status: 'idle', turnEnded: true });
    const waiting = session(LISTED, { status: 'waiting', needsYou: { reason: 'prompt' } });
    expect(wantsPoll(parsed({ event: 'UserPromptSubmit' }), busy)).toBe(false);
    expect(wantsPoll(parsed({ event: 'UserPromptSubmit' }), idle)).toBe(true);
    expect(wantsPoll(parsed({ event: 'UserPromptSubmit' }), waiting)).toBe(true);
    expect(wantsPoll(parsed({ event: 'Notification', notificationType: 'permission_prompt' }), busy)).toBe(true);
    expect(wantsPoll(parsed({ event: 'Notification', notificationType: 'idle_prompt' }), waiting)).toBe(false);
    expect(wantsPoll(parsed({ event: 'PostToolUse' }), busy)).toBe(false);
    expect(wantsPoll(parsed({ event: 'PostToolUse' }), waiting)).toBe(true);
    expect(wantsPoll(parsed({ event: 'Stop' }), busy)).toBe(true);
    expect(wantsPoll(parsed({ event: 'Stop' }), idle)).toBe(false);
  });
});

describe('the notices route (W269)', () => {
  /** A stand-in for LeadNotices.takeForPrompt(): LISTED has one notice, handed over once. */
  async function startWithNotices() {
    const { indexer, state } = fakeIndexer([session(LISTED), session(OTHER)]);
    const pending = new Map([[LISTED, 'the notice']]);
    const asked: string[] = [];
    const notices = (id: string) => {
      asked.push(id);
      const text = pending.get(id);
      pending.delete(id);
      return text;
    };
    const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0 }, { hookToken: HOOK_TOKEN, hookEvents: { now: () => NOW, settleMs: 60_000, notices } });
    running.push(server);
    return { server, state, asked };
  }
  const ask = (port: number, body: unknown = { session_id: LISTED }, headers: Record<string, string> = {}) =>
    request(port, HOOK_NOTICES_PATH, 'POST', { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json', ...headers }, typeof body === 'string' ? body : JSON.stringify(body));

  it("hands over the session's own notices once, then 204, and never another session's", async () => {
    const { server, state, asked } = await startWithNotices();
    const first = await ask(server.port);
    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ text: 'the notice' });
    expect((await ask(server.port)).status).toBe(204);
    expect((await ask(server.port, { session_id: OTHER })).status).toBe(204);
    expect(asked).toEqual([LISTED, LISTED, OTHER]);
    // It asks the index for nothing.
    expect(state.polls).toBe(0);
  });

  it("takes the same checks as /hooks/event: the hook token only, no Origin, POST, JSON, a listed session's id, a small body, a rate", async () => {
    const { server, asked } = await startWithNotices();
    const apiKey = await apiKeyOf(server.port);
    for (const authorization of [`Bearer ${TOKEN}`, `Bearer ${apiKey}`, `Bearer ${HOOK_TOKEN}x`, 'Bearer ']) {
      expect((await ask(server.port, { session_id: LISTED }, { authorization })).status).toBe(401);
    }
    expect((await ask(server.port, { session_id: LISTED }, { origin: pitwallOrigin(server.port) })).status).toBe(403);
    expect((await request(server.port, HOOK_NOTICES_PATH, 'GET', { authorization: `Bearer ${HOOK_TOKEN}` })).status).toBe(405);
    expect((await ask(server.port, { session_id: LISTED }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await ask(server.port, { session_id: 'not-a-session' })).status).toBe(400);
    expect((await ask(server.port, 'not json')).status).toBe(400);
    expect((await ask(server.port, { session_id: UNLISTED })).status).toBe(404);
    expect((await ask(server.port, { session_id: LISTED, pad: 'x'.repeat(HOOK_EVENT_MAX_BODY_BYTES) })).status).toBe(413);
    expect(asked).toEqual([]);
    for (let i = 0; i < HOOK_EVENT_RATE_MAX; i += 1) expect([200, 204]).toContain((await ask(server.port, { session_id: OTHER })).status);
    expect((await ask(server.port, { session_id: OTHER })).status).toBe(429);
    // Another session's own budget.
    expect((await ask(server.port)).status).toBe(200);
  });
});
