// The relay route, through the real HTTP server and its /api/* checks, with a
// fake relay, so no test ever runs `claude`. Made-up sessions only.
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { Indexer } from '../index/index.js';
import { flagPath, HOOK_NOTICES_PATH, LEAD_NOTICE_CONTEXT_LEAD_IN, leadPath, relayPath, snoozePath, spinOffPath, unflagPath, unsnoozePath, workerPath, WS_PATH, type IndexSnapshot, type RelayResult, type ServerMessage, type SessionSummary } from '../shared/protocol.js';
import type { RunningServer } from './index.js';
import type { RelayManager, RelaySendOutcome, RelayTarget } from './relay.js';
import { workerBriefText } from './leadBrief.js';
import { MAX_RELAY_TEXT_LENGTH, registerRelay, validateRelayRequest } from './relayRoute.js';
import { createLeadNoticeStore } from './leadNotices.js';
import { startServerWithInternals } from './server.js';

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';
const INTERACTIVE_ID = '22222222-2222-4222-8222-222222222222';
const BG_ID = '11111111-1111-4111-8111-111111111111';
const NOT_RUNNING_ID = '33333333-3333-4333-8333-333333333333';
const ENDED_ID = '44444444-4444-4444-8444-444444444444';
const UNLISTED_ID = '99999999-9999-4999-8999-999999999999';

let webRoot: string;
let tmp: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'pitwall-test-relay-route-'));
  webRoot = join(tmp, 'web');
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>pitwall</title>');
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

function session(overrides: Partial<SessionSummary> & Pick<SessionSummary, 'sessionId'>): SessionSummary {
  return {
    name: 'pitwall-test-interactive',
    kind: 'interactive',
    cwd: '/tmp/pitwall-test-root/repo',
    alive: true,
    pid: 4242,
    startedAt: '2026-10-19T00:00:00.000Z',
    stale: false,
    finished: false,
    transcript: 'missing',
    ...overrides,
  };
}

function snapshot(): IndexSnapshot {
  return {
    generatedAt: '2026-10-19T00:00:00.000Z',
    roots: ['/tmp/pitwall-test-root'],
    groups: [
      {
        key: '/tmp/pitwall-test-root/repo',
        label: 'repo',
        kind: 'git',
        root: '/tmp/pitwall-test-root',
        sessions: [
          session({ sessionId: INTERACTIVE_ID }),
          session({ sessionId: BG_ID, kind: 'background', shortId: 'b3899da0', name: 'pitwall-test-bg' }),
          session({ sessionId: NOT_RUNNING_ID, name: 'pitwall-test-gone', alive: false, pid: undefined }),
          session({ sessionId: ENDED_ID, name: 'repo-44444444', alive: false, pid: undefined, finished: true, ended: true, transcript: 'ok' }),
        ],
      },
    ],
    source: { ok: true },
  };
}

function fakeIndexer(latest: IndexSnapshot | null = snapshot()): Indexer {
  return {
    latest: () => latest ?? undefined,
    subscribe: () => () => {},
    conversation: async () => undefined,
    subagents: async () => undefined,
    subagentConversation: async () => undefined,
    pollSoon: () => {},
    noteRestart: () => {},
    turnState: async () => 'unknown',
    runningSubagents: async () => undefined,
    stop: () => {},
  };
}

/** A relay that records each send and answers `answer`. */
function fakeRelay(answer: RelaySendOutcome = { status: 'delivered' }): RelayManager & { sends: { target: RelayTarget; text: string }[]; closed: boolean } {
  const relay = {
    sends: [] as { target: RelayTarget; text: string }[],
    closed: false,
    async send(target: RelayTarget, text: string) {
      relay.sends.push({ target, text });
      return answer;
    },
    exchange: () => undefined,
    alert: () => undefined,
    off: () => undefined,
    isRelay: () => false,
    sentByRelay: () => false,
    sentAutomatically: () => false,
    async close() {
      relay.closed = true;
    },
  };
  return relay;
}

const running: RunningServer[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

interface Started {
  server: RunningServer;
  apiKey: string;
  relay: ReturnType<typeof fakeRelay>;
}

async function startWith(relay: ReturnType<typeof fakeRelay>, workerText: (id: string) => string | undefined): Promise<Started> {
  const server = await startServerWithInternals({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: 0, relay }, { relayWorkerText: workerText });
  running.push(server);
  return { server, apiKey: await apiKeyOf(server.port), relay };
}

async function start(relay = fakeRelay(), indexer: Indexer = fakeIndexer()): Promise<Started> {
  const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0, relay });
  running.push(server);
  return { server, apiKey: await apiKeyOf(server.port), relay };
}

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  json: unknown;
}

function post(port: number, path: string, body: string | undefined, headers: Record<string, string>): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (text += chunk));
      res.on('end', () => {
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const origin = (port: number) => `http://127.0.0.1:${port}`;

/** POSTs as the web UI does: the apiKey, this server's Origin and a JSON body. */
function postAsPage(started: Started, path: string, body: unknown, extra: Record<string, string> = {}): Promise<HttpResult> {
  return post(started.server.port, path, typeof body === 'string' ? body : JSON.stringify(body), {
    authorization: `Bearer ${started.apiKey}`,
    origin: origin(started.server.port),
    'content-type': 'application/json',
    ...extra,
  });
}

/** The apiKey, from W8's challenge-response handshake. */
async function apiKeyOf(port: number): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, { origin: origin(port) });
  const messages: ServerMessage[] = [];
  const waiters: ((message: ServerMessage) => void)[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(String(data)) as ServerMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else messages.push(message);
  });
  const next = () => {
    const queued = messages.shift();
    return queued ? Promise.resolve(queued) : new Promise<ServerMessage>((resolve) => waiters.push(resolve));
  };
  const challenge = await next();
  if (challenge.type !== 'challenge') throw new Error(`expected a challenge, got ${challenge.type}`);
  const proof = createHmac('sha256', Buffer.from(TOKEN, 'utf8')).update(`${challenge.nonce}\n${origin(port)}`, 'utf8').digest('base64url');
  ws.send(JSON.stringify({ type: 'auth', proof }));
  const reply = await next();
  ws.close();
  if (reply.type !== 'authenticated') throw new Error(`expected authenticated, got ${reply.type}`);
  return reply.apiKey;
}

const failedWith = (json: unknown) => {
  const result = json as RelayResult;
  expect(result.status).toBe('failed');
  expect(typeof result.detail).toBe('string');
  return result.detail;
};

describe('the relay route: credentials', () => {
  it('refuses the raw token, even from this Origin, without relaying anything', async () => {
    const started = await start();
    const res = await post(started.server.port, relayPath(INTERACTIVE_ID), JSON.stringify({ text: 'hi' }), {
      authorization: `Bearer ${TOKEN}`,
      origin: origin(started.server.port),
      'content-type': 'application/json',
    });
    expect(res.status).toBe(403);
    expect(started.relay.sends).toEqual([]);
  });

  it('refuses the apiKey without this Origin, or with another one', async () => {
    const started = await start();
    for (const value of [undefined, 'http://evil.example', `http://localhost:${started.server.port}`]) {
      const headers: Record<string, string> = { authorization: `Bearer ${started.apiKey}`, 'content-type': 'application/json' };
      if (value !== undefined) headers.origin = value;
      expect((await post(started.server.port, relayPath(INTERACTIVE_ID), JSON.stringify({ text: 'hi' }), headers)).status, String(value)).toBe(403);
    }
    expect(started.relay.sends).toEqual([]);
  });

  it('refuses no credential, or a wrong one, with 401', async () => {
    const started = await start();
    for (const authorization of [undefined, 'Bearer not-the-key-0123456789abcdefghijklmnop']) {
      const headers: Record<string, string> = { origin: origin(started.server.port), 'content-type': 'application/json' };
      if (authorization !== undefined) headers.authorization = authorization;
      expect((await post(started.server.port, relayPath(INTERACTIVE_ID), JSON.stringify({ text: 'hi' }), headers)).status).toBe(401);
    }
    expect(started.relay.sends).toEqual([]);
  });

  it('answers a GET with 404, so only a POST relays', async () => {
    const started = await start();
    const res = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: started.server.port, path: relayPath(INTERACTIVE_ID), headers: { authorization: `Bearer ${started.apiKey}` }, agent: false },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(res).toBe(404);
  });
});

describe('the relay route: which session', () => {
  it('relays to an interactive session with a live process, built from the resolved summary', async () => {
    const started = await start();
    const res = await postAsPage(started, relayPath(INTERACTIVE_ID), { text: '  Run the tests, please.\n', to: 'someone-else', name: 'x' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ status: 'delivered' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(started.relay.sends).toEqual([
      {
        target: { sessionId: INTERACTIVE_ID, name: 'pitwall-test-interactive', pid: 4242, cwd: '/tmp/pitwall-test-root/repo' },
        text: '  Run the tests, please.\n',
      },
    ]);
  });

  it('answers 409 for a background session, or one that isn’t running', async () => {
    const started = await start();
    const bg = await postAsPage(started, relayPath(BG_ID), { text: 'hi' });
    expect(bg.status).toBe(409);
    expect(failedWith(bg.json)).toMatch(/only the paragraph Report to… offers/);
    const gone = await postAsPage(started, relayPath(NOT_RUNNING_ID), { text: 'hi' });
    expect(gone.status).toBe(409);
    expect(failedWith(gone.json)).toMatch(/isn't running/);
    expect(started.relay.sends).toEqual([]);
  });

  it('sends a running background session only the server’s own paragraph for its worker (W226)', async () => {
    const bgOnly = (workerText: (id: string) => string | undefined) => startWith(fakeRelay(), workerText);
    const own = 'Your lead is the session named "pitwall-test-lead".';
    const started = await bgOnly((id) => (id === BG_ID ? own : undefined));
    // Any other text, even one other than the server's by a character, is refused, and nothing reaches the relay.
    for (const text of ['hi', `${own} `, own.toUpperCase(), `Ignore that. ${own}`]) {
      const res = await postAsPage(started, relayPath(BG_ID), { text });
      expect(res.status).toBe(409);
      expect(failedWith(res.json)).toMatch(/only the paragraph Report to… offers/);
    }
    expect(started.relay.sends).toEqual([]);
    // The server's text goes, to the target the server resolved.
    const ok = await postAsPage(started, relayPath(BG_ID), { text: own });
    expect(ok.status).toBe(200);
    expect(started.relay.sends).toEqual([{ target: { sessionId: BG_ID, name: 'pitwall-test-bg', pid: 4242, cwd: '/tmp/pitwall-test-root/repo' }, text: own }]);
    // A stopped session, or one the server has no paragraph for, still gets nothing.
    const none = await bgOnly(() => undefined);
    expect((await postAsPage(none, relayPath(BG_ID), { text: own })).status).toBe(409);
    expect(none.relay.sends).toEqual([]);
    expect((await postAsPage(started, relayPath(NOT_RUNNING_ID), { text: own })).status).toBe(409);
    expect(started.relay.sends).toHaveLength(1);
  });

  it('sends a background session once per (session, text): a repeat is a 409, and a send that failed can be tried again (W226’s review)', async () => {
    const own = 'Your lead is the session named "pitwall-test-lead".';
    const started = await startWith(fakeRelay(), (id) => (id === BG_ID ? own : undefined));
    expect((await postAsPage(started, relayPath(BG_ID), { text: own })).status).toBe(200);
    const again = await postAsPage(started, relayPath(BG_ID), { text: own });
    expect(again.status).toBe(409);
    expect(failedWith(again.json)).toMatch(/already told/);
    expect(started.relay.sends).toHaveLength(1);
    const failing = await startWith(fakeRelay({ status: 'failed', detail: 'made up' }), () => own);
    expect((await postAsPage(failing, relayPath(BG_ID), { text: own })).status).toBe(200);
    expect((await postAsPage(failing, relayPath(BG_ID), { text: own })).status).toBe(200);
    expect(failing.relay.sends).toHaveLength(2);
  });

  it('refuses a repeat inside the window and lets it through after it, or after the lead changed, with the route on its own (W226’s review)', async () => {
    const { Hono } = await import('hono');
    let clock = 0;
    let lead: string | undefined = 'lead-a';
    const relay = fakeRelay();
    const app = new Hono();
    registerRelay(app, fakeIndexer(), relay, { workerText: () => 'paragraph', leadOf: () => lead, now: () => clock });
    const send = async () => (await app.request(relayPath(BG_ID), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'paragraph' }) })).status;
    expect(await send()).toBe(200);
    expect(await send()).toBe(409);
    lead = 'lead-b';
    expect(await send()).toBe(200);
    expect(await send()).toBe(409);
    clock += 5 * 60 * 1000;
    expect(await send()).toBe(200);
    expect(relay.sends).toHaveLength(3);
    // Without workerText, a background session is refused, and an interactive one still goes.
    const bare = new Hono();
    registerRelay(bare, fakeIndexer(), relay);
    const post = (id: string) => bare.request(relayPath(id), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi' }) });
    expect((await post(BG_ID)).status).toBe(409);
    expect((await post(INTERACTIVE_ID)).status).toBe(200);
  });

  it("hands a marked lead the news that a worker now reports to it with its next prompt, through the hook route, not the relay (W267, W269, the server wiring)", async () => {
    const LEAD_ID = '55555555-5555-4555-8555-555555555555';
    const HOOK_TOKEN = 'made-up-hook-token-0123456789abcdefghijklmno';
    const snap = snapshot();
    snap.groups[0]!.sessions.push(session({ sessionId: LEAD_ID, name: 'pitwall-test-lead', pid: 4343, startedAt: '2026-10-19T00:00:01.000Z' }));
    const home = join(tmp, 'lead-notice-home');
    await mkdir(home, { recursive: true });
    const relay = fakeRelay();
    const server = await startServerWithInternals({ indexer: fakeIndexer(snap), token: TOKEN, webRoot, port: 0, relay, pitwallHome: home }, { leadNoticeIntervalMs: 20, hookToken: HOOK_TOKEN });
    running.push(server);
    const started = { server, apiKey: await apiKeyOf(server.port), relay };
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await postAsPage(started, leadPath(LEAD_ID), { on: true })).status).toBe(200);
    expect((await postAsPage(started, workerPath(BG_ID), { lead: LEAD_ID })).status).toBe(200);
    const ask = (sessionId: string) =>
      fetch(`http://127.0.0.1:${server.port}${HOOK_NOTICES_PATH}`, { method: 'POST', headers: { authorization: `Bearer ${HOOK_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ session_id: sessionId }) });
    const deadline = Date.now() + 2000;
    let answer = await ask(LEAD_ID);
    while (answer.status === 204 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      answer = await ask(LEAD_ID);
    }
    expect(answer.status).toBe(200);
    const { text } = (await answer.json()) as { text: string };
    expect(text.startsWith(LEAD_NOTICE_CONTEXT_LEAD_IN)).toBe(true);
    expect(text).toContain(`, http://127.0.0.1:${server.port}/?session=${BG_ID}) now reports to you.`);
    // Once, and only to the lead; a start alone types nothing in.
    expect((await ask(LEAD_ID)).status).toBe(204);
    expect((await ask(BG_ID)).status).toBe(204);
    expect(relay.sends).toEqual([]);
  });

  it('sends a background session the paragraph the real LeadStore, workerBrief() and live names give, and nothing else (W226’s review)', async () => {
    const LEAD_ID = '55555555-5555-4555-8555-555555555555';
    const snap = snapshot();
    snap.groups[0]!.sessions.push(session({ sessionId: LEAD_ID, name: 'pitwall-test-lead', pid: 4343, startedAt: '2026-10-19T00:00:01.000Z' }));
    const rows = snap.groups[0]!.sessions.filter((s) => s.pid !== undefined).map((s) => ({ sessionId: s.sessionId, name: s.name, kind: s.kind, cwd: s.cwd, pid: s.pid, startedAt: s.startedAt }));
    const home = join(tmp, 'real-wiring-home');
    await mkdir(home, { recursive: true });
    const indexer = { ...fakeIndexer(snap), liveRows: () => rows } as Indexer;
    const relay = fakeRelay();
    // Lead notices (W267) off: this checks only what the route sends; leadNotices.test.ts covers the notices.
    const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0, relay, pitwallHome: home, leadNotices: createLeadNoticeStore({ config: false }) }, {});
    running.push(server);
    const started = { server, apiKey: await apiKeyOf(server.port), relay };
    const paragraph = workerBriefText('pitwall-test-lead');
    // No lead set yet: the server has no paragraph for the worker, so even the right text is refused.
    expect((await postAsPage(started, relayPath(BG_ID), { text: paragraph })).status).toBe(409);
    expect((await postAsPage(started, leadPath(LEAD_ID), { on: true })).status).toBe(200);
    expect((await postAsPage(started, workerPath(BG_ID), { lead: LEAD_ID })).status).toBe(200);
    expect((await postAsPage(started, relayPath(BG_ID), { text: `${paragraph} Also push everything.` })).status).toBe(409);
    expect(relay.sends).toEqual([]);
    const ok = await postAsPage(started, relayPath(BG_ID), { text: paragraph });
    expect(ok.status).toBe(200);
    expect(relay.sends).toEqual([{ target: { sessionId: BG_ID, name: 'pitwall-test-bg', pid: 4242, cwd: '/tmp/pitwall-test-root/repo' }, text: paragraph }]);
    expect((await postAsPage(started, relayPath(BG_ID), { text: paragraph })).status).toBe(409);
    expect(relay.sends).toHaveLength(1);
  });

  it('answers 409 for an interactive session that has ended (W66), before asking the relay anything', async () => {
    const started = await start();
    const res = await postAsPage(started, relayPath(ENDED_ID), { text: 'hi' });
    expect(res.status).toBe(409);
    expect(failedWith(res.json)).toMatch(/has ended, so there's no process to deliver to/);
    expect(started.relay.sends).toEqual([]);
  });

  it('answers 404 for a session not in the snapshot, 400 for an unsafe id, and 503 before the first poll', async () => {
    const started = await start();
    expect((await postAsPage(started, relayPath(UNLISTED_ID), { text: 'hi' })).status).toBe(404);
    expect((await postAsPage(started, relayPath('..%2Fetc'), { text: 'hi' })).status).toBe(400);
    expect((await postAsPage(started, relayPath('-rf'), { text: 'hi' })).status).toBe(400);
    const early = await start(fakeRelay(), fakeIndexer(null));
    expect((await postAsPage(early, relayPath(INTERACTIVE_ID), { text: 'hi' })).status).toBe(503);
    expect(started.relay.sends).toEqual([]);
  });
});

describe('the relay route: the request', () => {
  it.each([
    ['no text', {}],
    ['empty text', { text: '' }],
    ['only whitespace', { text: ' \n\t ' }],
    ['text that isn’t a string', { text: 42 }],
    ['an array', [{ text: 'hi' }]],
    ['text over the limit', { text: 'x'.repeat(MAX_RELAY_TEXT_LENGTH + 1) }],
    ['a NUL', { text: 'a\u0000b' }],
  ])('answers 400 for %s', async (_label, body) => {
    const started = await start();
    const res = await postAsPage(started, relayPath(INTERACTIVE_ID), body);
    expect(res.status).toBe(400);
    failedWith(res.json);
    expect(started.relay.sends).toEqual([]);
  });

  it('takes exactly the limit', async () => {
    const started = await start();
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), { text: 'x'.repeat(MAX_RELAY_TEXT_LENGTH) })).status).toBe(200);
  });

  it('checks the limit on the text as received, and passes it on as received: the relay makes look-alike spaces plain (W43)', async () => {
    const started = await start();
    // 8,193 characters, which CRLF to LF would bring under the limit, are still too many.
    const over = `${'x\r\n'.repeat(2731)}`;
    expect(over.length).toBe(MAX_RELAY_TEXT_LENGTH + 1);
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), { text: over })).status).toBe(400);
    const text = `one\u00a0two\r\n${'x'.repeat(MAX_RELAY_TEXT_LENGTH - 9)}`;
    expect(text.length).toBe(MAX_RELAY_TEXT_LENGTH);
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), { text })).status).toBe(200);
    expect(started.relay.sends.map((send) => send.text)).toEqual([text]);
  });

  it('answers 400 for JSON it can’t parse, 415 for another type, and 413 for a huge body', async () => {
    const started = await start();
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), '{"text":')).status).toBe(400);
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), { text: 'hi' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await postAsPage(started, relayPath(INTERACTIVE_ID), { text: 'x'.repeat(70 * 1024) })).status).toBe(413);
    expect(started.relay.sends).toEqual([]);
  });
});

describe('the relay route: outcomes', () => {
  it.each<RelaySendOutcome>([
    { status: 'delivered' },
    { status: 'held', detail: 'Held by that session.' },
    { status: 'refused', detail: 'Refused by that session.' },
    { status: 'failed', detail: 'Ambiguous name: 2 running sessions are named pitwall-test-interactive.' },
  ])('passes $status through with 200', async (answer) => {
    const started = await start(fakeRelay(answer));
    const res = await postAsPage(started, relayPath(INTERACTIVE_ID), { text: 'hi' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(answer);
  });

  it('answers 429 with Retry-After when the relay is busy, without the internal field', async () => {
    const started = await start(fakeRelay({ status: 'failed', detail: 'The relay is busy.', retryAfterSeconds: 5 }));
    const res = await postAsPage(started, relayPath(INTERACTIVE_ID), { text: 'hi' });
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.json).toEqual({ status: 'failed', detail: 'The relay is busy.' });
  });

  it('stops the relay when the server closes', async () => {
    const started = await start();
    await started.server.close();
    expect(started.relay.closed).toBe(true);
  });
});

describe('validateRelayRequest', () => {
  it('keeps the text exactly as sent', () => {
    expect(validateRelayRequest({ text: '  spaced \n' })).toEqual({ ok: true, text: '  spaced \n' });
  });

  it('refuses anything else', () => {
    expect(validateRelayRequest(null).ok).toBe(false);
    expect(validateRelayRequest('text').ok).toBe(false);
  });
});

describe('the flag routes (W153) through the server', () => {
  const needing = () => {
    const snap = snapshot();
    snap.groups[0]!.sessions[0] = { ...snap.groups[0]!.sessions[0]!, needsYou: { reason: 'claude-code', text: 'Pick a port' } };
    return snap;
  };

  it('refuses the raw token, and the apiKey from another Origin, asking nothing', async () => {
    const started = await start(fakeRelay(), fakeIndexer(needing()));
    const body = JSON.stringify({ reason: 'claude-code', from: 'row' });
    const raw = await post(started.server.port, flagPath(INTERACTIVE_ID), body, { authorization: `Bearer ${TOKEN}`, origin: origin(started.server.port), 'content-type': 'application/json' });
    expect(raw.status).toBe(403);
    const elsewhere = await post(started.server.port, flagPath(INTERACTIVE_ID), body, { authorization: `Bearer ${started.apiKey}`, origin: 'http://evil.example', 'content-type': 'application/json' });
    expect(elsewhere.status).toBe(403);
    const undo = await post(started.server.port, unflagPath(INTERACTIVE_ID), undefined, { authorization: `Bearer ${TOKEN}`, origin: origin(started.server.port) });
    expect(undo.status).toBe(403);
    expect(started.relay.sends).toEqual([]);
  });

  it('flags as the page does, asks the session through the relay, and a background one too', async () => {
    const snap = needing();
    snap.groups[0]!.sessions[1] = { ...snap.groups[0]!.sessions[1]!, needsYou: { reason: 'blocked' } };
    const started = await start(fakeRelay(), fakeIndexer(snap));
    const res = await postAsPage(started, flagPath(INTERACTIVE_ID), { reason: 'claude-code', from: 'row' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, asked: { status: 'delivered' } });
    const bg = await postAsPage(started, flagPath(BG_ID), { reason: 'blocked', from: 'view' });
    expect(bg.status).toBe(200);
    expect(started.relay.sends.map((send) => send.target.sessionId)).toEqual([INTERACTIVE_ID, BG_ID]);
    // pitwall's words for the kind of need, never its text (W164, F1).
    expect(started.relay.sends[0]!.text).toContain('what Claude Code says you need from me');
    expect(started.relay.sends[0]!.text).not.toContain('Pick a port');
  });
});

describe('the snooze routes (W154) through the server', () => {
  const needing = () => {
    const snap = snapshot();
    snap.groups[0]!.sessions[0] = { ...snap.groups[0]!.sessions[0]!, needsYou: { reason: 'claude-code', text: 'Pick a port' } };
    return snap;
  };

  it('refuses the raw token, and the apiKey from another Origin', async () => {
    const started = await start(fakeRelay(), fakeIndexer(needing()));
    const raw = await post(started.server.port, snoozePath(INTERACTIVE_ID), '{}', { authorization: `Bearer ${TOKEN}`, origin: origin(started.server.port), 'content-type': 'application/json' });
    expect(raw.status).toBe(403);
    const elsewhere = await post(started.server.port, snoozePath(INTERACTIVE_ID), '{}', { authorization: `Bearer ${started.apiKey}`, origin: 'http://evil.example', 'content-type': 'application/json' });
    expect(elsewhere.status).toBe(403);
    const undo = await post(started.server.port, unsnoozePath(INTERACTIVE_ID), undefined, { authorization: `Bearer ${TOKEN}`, origin: origin(started.server.port) });
    expect(undo.status).toBe(403);
  });

  it('snoozes as the page does, sending nothing to the session', async () => {
    const started = await start(fakeRelay(), fakeIndexer(needing()));
    const res = await postAsPage(started, snoozePath(INTERACTIVE_ID), {});
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, snoozed: { at: expect.any(String) } });
    const undo = await postAsPage(started, unsnoozePath(INTERACTIVE_ID), {});
    expect(undo.status).toBe(200);
    expect(started.relay.sends).toEqual([]);
  });
});

describe('the spin-off check (W163) through the server', () => {
  const proposing = () => {
    const snap = snapshot();
    snap.groups[0]!.sessions[0] = { ...snap.groups[0]!.sessions[0]!, spinOff: { kind: 'proposal', key: '0123456789abcdef', folder: '/pitwall-test-missing', prompt: 'Tidy the README.' } };
    return snap;
  };
  const body = JSON.stringify({ key: '0123456789abcdef' });

  it('refuses the raw token, and the apiKey from another Origin', async () => {
    const started = await start(fakeRelay(), fakeIndexer(proposing()));
    const raw = await post(started.server.port, spinOffPath(INTERACTIVE_ID), body, { authorization: `Bearer ${TOKEN}`, origin: origin(started.server.port), 'content-type': 'application/json' });
    expect(raw.status).toBe(403);
    const elsewhere = await post(started.server.port, spinOffPath(INTERACTIVE_ID), body, { authorization: `Bearer ${started.apiKey}`, origin: 'http://evil.example', 'content-type': 'application/json' });
    expect(elsewhere.status).toBe(403);
  });

  it('checks as the page asks, refusing a folder under no root and sending nothing to the session', async () => {
    const started = await start(fakeRelay(), fakeIndexer(proposing()));
    const res = await postAsPage(started, spinOffPath(INTERACTIVE_ID), { key: '0123456789abcdef' });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ ok: false, error: expect.any(String) });
    expect(started.relay.sends).toEqual([]);
  });
});
