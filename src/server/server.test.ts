import { once } from 'node:events';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { ConversationCursorError, createIndexer, type Indexer } from '../index/index.js';
import { createSubagentTracker } from '../index/subagents.js';
import {
  ATTACH_PATH,
  conversationPath,
  PROTOCOL_VERSION,
  SNAPSHOT_PATH,
  CONTEXT_LIMITS_DEFAULT,
  leadPath,
  workerPath,
  workerStartedPath,
  subagentConversationPath,
  subagentsPath,
  WS_CLOSE_UNAUTHORIZED,
  WS_PATH,
  type ConversationPage,
  type IndexSnapshot,
  type ServerMessage,
  type SubagentList,
} from '../shared/protocol.js';
import { DEFAULT_PORT, PortInUseError, startServer, type RunningServer } from './index.js';
import { securityHeaders } from './security.js';
import { BUILDING_SCRIPT, BUILDING_SCRIPT_PATH } from './static.js';
import { MAX_CONVERSATION_READS, STALE_CURSOR_STATUS, startServerWithInternals, type ServerInternals } from './server.js';
import { DIAGNOSTICS_LOG_NAME, DiagnosticsLog, readDiagnosticsLog } from './diagnostics.js';
import { MAX_PENDING_HANDSHAKES, WS_CLOSE_TRY_AGAIN } from './handshake.js';
import { linkCodeHash } from './linkCodes.js';
import { linkConfirmMac } from './security.js';
import { DEFAULT_AUTH_TIMEOUT_MS } from './websocket.js';
import { pitwallOrigin, proofFor as contractProof, version2ProofFor } from '../test/proof.js';

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';

// ---------------------------------------------------------------- fixtures

interface FakeIndexer extends Indexer {
  push(snapshot: IndexSnapshot): void;
  listenerCount(): number;
  /** What conversation() answers, by session id: a page, or an error to reject with. */
  conversations: Map<string, ConversationPage | Error>;
  /** What subagents() answers, by session id. */
  subagentLists: Map<string, SubagentList>;
  /** What subagentConversation() answers, by `<sessionId>/<agentId>`: a page, or an error to reject with. */
  subagentPages: Map<string, ConversationPage | Error>;
}

function fakeIndexer(initial?: IndexSnapshot): FakeIndexer {
  let latest = initial;
  const listeners = new Set<(snapshot: IndexSnapshot) => void>();
  const conversations = new Map<string, ConversationPage | Error>();
  const subagentLists = new Map<string, SubagentList>();
  const subagentPages = new Map<string, ConversationPage | Error>();
  return {
    latest: () => latest,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    conversation: vi.fn(async (sessionId: string, _before?: string) => {
      const answer = conversations.get(sessionId);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
    conversations,
    subagents: vi.fn(async (sessionId: string) => subagentLists.get(sessionId)),
    subagentConversation: vi.fn(async (sessionId: string, agentId: string, _before?: string) => {
      const answer = subagentPages.get(`${sessionId}/${agentId}`);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
    subagentLists,
    subagentPages,
    pollSoon: vi.fn(),
    noteRestart: vi.fn(),
    turnState: async () => 'unknown',
    runningSubagents: async () => undefined,
    stop: vi.fn(),
    push(snapshot) {
      latest = snapshot;
      for (const listener of [...listeners]) listener(snapshot);
    },
    listenerCount: () => listeners.size,
  };
}

function snapshot(generatedAt: string, overrides: Partial<IndexSnapshot> = {}): IndexSnapshot {
  return { generatedAt, roots: ['/tmp/pitwall-test-root'], groups: [], source: { ok: true }, ...overrides };
}

/** A snapshot whose content differs from snapshot()'s: one group with one session. */
function withSession(generatedAt: string, name = 'pitwall-test-a', sessionId = '99999999-9999-4999-8999-999999999999'): IndexSnapshot {
  return snapshot(generatedAt, {
    groups: [
      {
        key: '/tmp/pitwall-test-root/repo',
        label: 'repo',
        kind: 'git',
        root: '/tmp/pitwall-test-root',
        sessions: [
          {
            sessionId,
            name,
            kind: 'interactive',
            cwd: '/tmp/pitwall-test-root/repo',
            alive: true,
            startedAt: '2026-10-16T00:00:00.000Z',
            stale: false,
            finished: false,
            transcript: 'missing',
          },
        ],
      },
    ],
  });
}

const heartbeat = (s: IndexSnapshot): ServerMessage => ({ type: 'heartbeat', generatedAt: s.generatedAt, source: s.source });

let tmp: string;
let webRoot: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'pitwall-test-'));
  webRoot = join(tmp, 'web');
  await mkdir(join(webRoot, 'assets'), { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>pitwall</title>');
  await writeFile(join(webRoot, 'assets', 'app.js'), 'console.log("pitwall");');
  await writeFile(join(webRoot, '.hidden'), 'hidden');
  await writeFile(join(tmp, 'secret.txt'), 'SECRET');
  await symlink(join(tmp, 'secret.txt'), join(webRoot, 'escape.txt'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const running: RunningServer[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

/** Leads' `derived-from` reader, so no server test reads the user's transcripts (W218 review, F6). */
const noDerived = async () => ({});
// No report read reaches them either (W218 piece 2).
const noReport = async () => ({});

async function start(
  indexer: Indexer = fakeIndexer(),
  overrides: { webRoot?: string; port?: number } = {},
  internals: ServerInternals = {},
): Promise<RunningServer> {
  const server = await startServerWithInternals(
    { indexer, token: TOKEN, webRoot: overrides.webRoot ?? webRoot, port: overrides.port ?? 0 },
    // No `derived-from` read reaches the user's transcripts (W218 review, F6).
    { readDerived: noDerived, readReport: noReport, ...internals },
  );
  running.push(server);
  return server;
}

// ---------------------------------------------------------------- clients

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** A real HTTP request. Pass `host` in headers to override the Host header. */
function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Writes bytes as given, for request targets an HTTP client would normalise. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let response = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (response += chunk));
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
    socket.write(text);
  });
}

function statusOf(response: string): number {
  return Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);
}

const origin = (port: number) => `http://127.0.0.1:${port}`;
const bearer = { authorization: `Bearer ${TOKEN}` };

interface Client {
  ws: WebSocket;
  messages: ServerMessage[];
  /**
   * The 'prs' messages (M4), kept apart from `messages`, so the tests of the session snapshot's
   * messages read them as they always have. prs.test.ts tests where 'prs' comes among them.
   */
  prs: ServerMessage[];
  closed: Promise<{ code: number }>;
  nextMessage(): Promise<ServerMessage>;
}

function connectWs(port: number, options: { origin?: string; headers?: Record<string, string> } = {}): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, {
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    headers: options.headers ?? {},
  });
  const messages: ServerMessage[] = [];
  const prs: ServerMessage[] = [];
  const waiters: ((message: ServerMessage) => void)[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(String(data)) as ServerMessage;
    if (message.type === 'prs') {
      prs.push(message);
      return;
    }
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else messages.push(message);
  });
  const closed = new Promise<{ code: number }>((resolve) => ws.on('close', (code) => resolve({ code })));
  return {
    ws,
    messages,
    prs,
    closed,
    nextMessage: () => {
      const queued = messages.shift();
      return queued ? Promise.resolve(queued) : new Promise((resolve) => waiters.push(resolve));
    },
  };
}

/** Resolves with the HTTP status of a refused upgrade. */
function upgradeRefusal(client: Client): Promise<number> {
  return new Promise((resolve, reject) => {
    client.ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    client.ws.on('open', () => reject(new Error('upgrade was accepted')));
    client.ws.on('error', () => {});
  });
}

/** The proof for a nonce from the server on `port`, as its own page computes it (src/test/proof.ts). */
function proofFor(nonce: string, port: number, token = TOKEN): string {
  return contractProof(token, nonce, pitwallOrigin(port));
}

/** A socket on ATTACH_PATH, which shares the handshake and its limit. */
function connectAttach(port: number): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${ATTACH_PATH}`, { origin: origin(port) });
  const messages: ServerMessage[] = [];
  const waiters: ((message: ServerMessage) => void)[] = [];
  ws.on('message', (data) => {
    const message = JSON.parse(String(data)) as ServerMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else messages.push(message);
  });
  ws.on('error', () => {});
  const closed = new Promise<{ code: number }>((resolve) => ws.on('close', (code) => resolve({ code })));
  return {
    ws,
    messages,
    prs: [],
    closed,
    nextMessage: () => {
      const queued = messages.shift();
      return queued ? Promise.resolve(queued) : new Promise((resolve) => waiters.push(resolve));
    },
  };
}

async function challengedAttach(port: number): Promise<{ client: Client; nonce: string }> {
  const client = connectAttach(port);
  const challenge = await client.nextMessage();
  if (challenge.type !== 'challenge') throw new Error(`expected a challenge, got ${challenge.type}`);
  return { client, nonce: challenge.nonce };
}

/**
 * A socket from `connect` that got its challenge, retrying for up to 2 seconds
 * while the server still refuses new ones with 1013.
 */
async function challengedSoon(connect: () => Client): Promise<{ client: Client; nonce: string }> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const client = connect();
    const first = await Promise.race([client.nextMessage(), client.closed]);
    if ('type' in first && first.type === 'challenge') return { client, nonce: first.nonce };
    if (Date.now() > deadline) throw new Error('the server kept refusing new sockets');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Opens a socket and waits for its challenge. */
async function challenged(port: number): Promise<{ client: Client; nonce: string }> {
  const client = connectWs(port, { origin: origin(port) });
  const challenge = await client.nextMessage();
  if (challenge.type !== 'challenge') throw new Error(`expected a challenge, got ${challenge.type}`);
  return { client, nonce: challenge.nonce };
}

/** Completes the handshake. The challenge and 'authenticated' are consumed, so nextMessage() gives what follows. */
async function authedClient(port: number): Promise<Client & { apiKey: string; nonce: string; proof: string }> {
  const { client, nonce } = await challenged(port);
  const proof = proofFor(nonce, port);
  client.ws.send(JSON.stringify({ type: 'auth', proof }));
  const reply = await client.nextMessage();
  if (reply.type !== 'authenticated') throw new Error(`expected authenticated, got ${reply.type}`);
  return Object.assign(client, { apiKey: reply.apiKey, nonce, proof });
}

/** The apiKey a client gets from this server, for HTTP tests. */
async function apiKeyOf(port: number): Promise<string> {
  const client = await authedClient(port);
  client.ws.close();
  return client.apiKey;
}

async function waitFor(condition: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

// ---------------------------------------------------------------- tests


/** A snapshot as the server sends it: with the context limits that apply (W246), pitwall's own here. */
const served = (s: IndexSnapshot): IndexSnapshot => ({ ...s, contextLimits: { ...CONTEXT_LIMITS_DEFAULT } });

describe('startServer', () => {
  it('listens on 127.0.0.1 and reports the real port', async () => {
    const server = await start();
    expect(server.port).toBeGreaterThan(0);
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
  });

  it('defaults to port 4517', () => {
    expect(DEFAULT_PORT).toBe(4517);
  });

  it('refuses a short token', async () => {
    await expect(startServer({ indexer: fakeIndexer(), token: 'short', webRoot, port: 0 })).rejects.toThrow(
      /at least 32 characters/,
    );
  });

  describe('ports', () => {
    async function occupy(): Promise<{ port: number; close(): Promise<void> }> {
      const blocker = createNetServer();
      blocker.listen(0, '127.0.0.1');
      await once(blocker, 'listening');
      return {
        port: (blocker.address() as AddressInfo).port,
        close: () => new Promise((resolve) => blocker.close(() => resolve())),
      };
    }

    it('falls back to a free port when the default port is busy', async () => {
      const blocker = await occupy();
      try {
        const server = await startServerWithInternals(
          { indexer: fakeIndexer(), token: TOKEN, webRoot },
          { defaultPort: blocker.port },
        );
        running.push(server);
        expect(server.port).not.toBe(blocker.port);
        expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
        const res = await get(server.port, '/');
        expect(res.status).toBe(200);
        // The CSP names the port actually in use, not the busy one.
        expect(res.headers['content-security-policy']).toContain(`ws://127.0.0.1:${server.port};`);
        expect(res.headers['content-security-policy']).not.toContain(String(blocker.port));
      } finally {
        await blocker.close();
      }
    });

    it('fails with a clear error when an explicit port is busy', async () => {
      const blocker = await occupy();
      try {
        const attempt = startServer({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: blocker.port });
        await expect(attempt).rejects.toBeInstanceOf(PortInUseError);
        await expect(attempt).rejects.toThrow(`127.0.0.1:${blocker.port} is already in use`);
      } finally {
        await blocker.close();
      }
    });
  });

  describe('Host', () => {
    it.each([
      ['another name', 'evil.example'],
      ['another name on the right port', 'evil.example:PORT'],
      ['a rebinding-style name', '127.0.0.1.evil.example:PORT'],
      ['no port', '127.0.0.1'],
      ['the wrong port', '127.0.0.1:1'],
      ['an IPv6 loopback', '[::1]:PORT'],
      ['localhost', 'localhost:PORT'],
      ['upper case', 'LOCALHOST:PORT'],
    ])('rejects %s with 403 and no detail', async (_name, host) => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const headers = { host: host.replace('PORT', String(server.port)) };
      for (const path of ['/', '/assets/app.js', SNAPSHOT_PATH]) {
        const res = await get(server.port, path, { ...headers, ...bearer });
        expect(res.status).toBe(403);
        expect(res.body).toBe('');
      }
    });

    it('rejects a missing Host', async () => {
      const server = await start();
      const res = await raw(server.port, 'GET / HTTP/1.0\r\n\r\n');
      expect(statusOf(res)).toBe(403);
    });

    it('accepts 127.0.0.1:<port>', async () => {
      const server = await start();
      expect((await get(server.port, '/', { host: `127.0.0.1:${server.port}` })).status).toBe(200);
    });

    it('rejects an absolute-form request target', async () => {
      const server = await start();
      const res = await raw(
        server.port,
        `GET http://evil.example/ HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`,
      );
      expect(statusOf(res)).toBe(400);
    });

    it('rejects a WebSocket upgrade with the wrong Host', async () => {
      const server = await start();
      const client = connectWs(server.port, { origin: origin(server.port), headers: { host: 'evil.example' } });
      expect(await upgradeRefusal(client)).toBe(403);
    });
  });

  describe('Origin', () => {
    it.each([
      ['another site', 'http://evil.example'],
      ['null', 'null'],
      ['https on the right host', 'https://127.0.0.1:PORT'],
      ['the wrong port', 'http://127.0.0.1:1'],
      ['a trailing slash', 'http://127.0.0.1:PORT/'],
      ['localhost', 'http://localhost:PORT'],
      ['an IPv6 loopback', 'http://[::1]:PORT'],
    ])('rejects an API request from %s with 403, even with the token', async (_name, value) => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const res = await get(server.port, SNAPSHOT_PATH, { origin: value.replace('PORT', String(server.port)), ...bearer });
      expect(res.status).toBe(403);
      expect(res.body).toBe('');
    });

    it('allows an API request from this origin, or with no Origin, with the token', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      expect((await get(server.port, SNAPSHOT_PATH, { origin: origin(server.port), ...bearer })).status).toBe(200);
      expect((await get(server.port, SNAPSHOT_PATH, bearer)).status).toBe(200);
    });

    it('rejects an API request with no Origin and no token', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      expect((await get(server.port, SNAPSHOT_PATH)).status).toBe(401);
    });

    it('rejects a WebSocket upgrade with no Origin', async () => {
      const server = await start();
      expect(await upgradeRefusal(connectWs(server.port))).toBe(403);
    });

    it('rejects a WebSocket upgrade from another origin', async () => {
      const server = await start();
      expect(await upgradeRefusal(connectWs(server.port, { origin: 'http://evil.example' }))).toBe(403);
    });

    it('rejects a WebSocket upgrade from http://localhost:<port>, or with Host localhost:<port>', async () => {
      const server = await start();
      const localhost = `localhost:${server.port}`;
      expect(await upgradeRefusal(connectWs(server.port, { origin: `http://${localhost}` }))).toBe(403);
      expect(
        await upgradeRefusal(connectWs(server.port, { origin: `http://${localhost}`, headers: { host: localhost } })),
      ).toBe(403);
    });

    it('rejects an upgrade on any path but the WebSocket path', async () => {
      const server = await start();
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/snapshot`, { origin: origin(server.port) });
      const status = await new Promise<number>((resolve) => {
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
        ws.on('error', () => {});
      });
      expect(status).toBe(404);
    });
  });

  describe('CORS', () => {
    it('never sends CORS headers', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const evil = { origin: 'http://evil.example' };
      const responses = await Promise.all([
        get(server.port, '/', evil),
        get(server.port, '/assets/app.js', evil),
        get(server.port, '/missing', evil),
        get(server.port, SNAPSHOT_PATH, evil),
        get(server.port, SNAPSHOT_PATH, { ...evil, ...bearer }),
        get(server.port, SNAPSHOT_PATH, { origin: origin(server.port), ...bearer }),
        get(server.port, SNAPSHOT_PATH, { ...evil, 'access-control-request-method': 'GET' }, 'OPTIONS'),
        get(server.port, SNAPSHOT_PATH, { ...bearer, 'access-control-request-method': 'GET' }, 'OPTIONS'),
        get(server.port, '/', { ...evil, 'access-control-request-method': 'POST' }, 'OPTIONS'),
        get(server.port, '/', { host: 'evil.example' }),
      ]);
      for (const res of responses) {
        expect(Object.keys(res.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
      }
    });
  });

  describe('the snapshot API', () => {
    it('returns 401 with no detail for a missing or wrong token', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      for (const authorization of [
        undefined,
        '',
        'Bearer',
        'Bearer wrong',
        `Bearer ${TOKEN}x`,
        `Bearer ${TOKEN.slice(0, -1)}`,
        `Basic ${TOKEN}`,
        TOKEN,
      ]) {
        const res = await get(server.port, SNAPSHOT_PATH, authorization === undefined ? {} : { authorization });
        expect(res.status, String(authorization)).toBe(401);
        expect(res.body).toBe('');
      }
    });

    it('does not accept the token in the query string', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      expect((await get(server.port, `${SNAPSHOT_PATH}?token=${TOKEN}`)).status).toBe(401);
    });

    it('returns 503 before the first snapshot', async () => {
      const server = await start(fakeIndexer());
      const res = await get(server.port, SNAPSHOT_PATH, bearer);
      expect(res.status).toBe(503);
    });

    it('returns the latest snapshot as JSON, uncached', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const res = await get(server.port, SNAPSHOT_PATH, bearer);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual(served(indexer.latest()!));
    });

    it('requires the token on unknown API paths, then 404s', async () => {
      const server = await start();
      expect((await get(server.port, '/api/other')).status).toBe(401);
      expect((await get(server.port, '/api/other', bearer)).status).toBe(404);
    });
  });

  describe('API credentials', () => {
    /** A server with a state-changing test route, standing in for W10-W12's input routes. */
    async function withInputRoute(): Promise<{ server: RunningServer; apiKey: string; hits: string[] }> {
      const hits: string[] = [];
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')), {}, {
        routes: (app) => {
          app.on(['POST', 'PUT', 'PATCH', 'DELETE'], '/api/test-input', (c) => {
            hits.push(c.req.method);
            return c.json({ ok: true });
          });
        },
      });
      return { server, apiKey: await apiKeyOf(server.port), hits };
    }

    it('accepts the apiKey and the raw token for GET and HEAD', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const apiKey = await apiKeyOf(server.port);
      for (const credential of [apiKey, TOKEN]) {
        for (const headers of [{}, { origin: origin(server.port) }] as Record<string, string>[]) {
          const authorization = `Bearer ${credential}`;
          expect((await get(server.port, SNAPSHOT_PATH, { ...headers, authorization })).status).toBe(200);
          expect((await get(server.port, SNAPSHOT_PATH, { ...headers, authorization }, 'HEAD')).status).toBe(200);
        }
      }
    });

    it("refuses another server's apiKey", async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const other = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const otherKey = await apiKeyOf(other.port);
      expect((await get(server.port, SNAPSHOT_PATH, { authorization: `Bearer ${otherKey}` })).status).toBe(401);
    });

    it('lets a state-changing request through with the apiKey and this Origin', async () => {
      const { server, apiKey, hits } = await withInputRoute();
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await get(server.port, '/api/test-input', { authorization: `Bearer ${apiKey}`, origin: origin(server.port) }, method);
        expect(res.status, method).toBe(200);
      }
      expect(hits).toEqual(['POST', 'PUT', 'PATCH', 'DELETE']);
    });

    it('refuses a state-changing request with the raw token, even from this Origin', async () => {
      const { server, hits } = await withInputRoute();
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const res = await get(server.port, '/api/test-input', { authorization: `Bearer ${TOKEN}`, origin: origin(server.port) }, method);
        expect(res.status, method).toBe(403);
        expect(res.body).toBe('');
      }
      expect(hits).toEqual([]);
    });

    it('refuses a state-changing request with the apiKey but no Origin, or a bad one', async () => {
      const { server, apiKey, hits } = await withInputRoute();
      const authorization = `Bearer ${apiKey}`;
      expect((await get(server.port, '/api/test-input', { authorization }, 'POST')).status).toBe(403);
      for (const value of ['http://evil.example', 'null', `http://localhost:${server.port}`, `https://127.0.0.1:${server.port}`]) {
        expect((await get(server.port, '/api/test-input', { authorization, origin: value }, 'POST')).status, value).toBe(403);
      }
      expect(hits).toEqual([]);
    });

    it('refuses a state-changing request with no credential, or a wrong one, with 401', async () => {
      const { server, hits } = await withInputRoute();
      for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer ${TOKEN}x` }] as Record<string, string>[]) {
        expect((await get(server.port, '/api/test-input', { ...headers, origin: origin(server.port) }, 'POST')).status).toBe(401);
      }
      expect(hits).toEqual([]);
    });

    it('treats OPTIONS as state-changing too, so a preflight gets nothing', async () => {
      const { server, apiKey } = await withInputRoute();
      const preflight = { origin: 'http://evil.example', 'access-control-request-method': 'POST' };
      expect((await get(server.port, '/api/test-input', preflight, 'OPTIONS')).status).toBe(403);
      expect((await get(server.port, '/api/test-input', { authorization: `Bearer ${TOKEN}` }, 'OPTIONS')).status).toBe(403);
      expect((await get(server.port, '/api/test-input', { authorization: `Bearer ${apiKey}` }, 'OPTIONS')).status).toBe(403);
    });
  });

  describe('the conversation API', () => {
    const SID = '66666666-6666-4666-8666-666666666666';
    const page: ConversationPage = {
      sessionId: SID,
      entries: [
        { kind: 'user', at: '2026-10-16T00:00:00.000Z', text: 'run the tests' },
        { kind: 'tool', at: '2026-10-16T00:00:01.000Z', text: 'Bash: npm test', toolName: 'Bash', toolError: false },
      ],
      before: 'eyJ2IjoxfQ',
    };
    /** Well formed, so it reaches the index. */
    const CURSOR = Buffer.from(JSON.stringify({ v: 1, o: 10, d: '1', i: '2', f: 'AAAAAAAAAAA' })).toString('base64url');

    /** An index listing SID, whose conversation() answers with `answer`. */
    function withPage(answer: ConversationPage | Error = page): FakeIndexer {
      const indexer = fakeIndexer(withSession('2026-10-16T00:00:00.000Z', 'pitwall-test-conversation', SID));
      indexer.conversations.set(SID, answer);
      return indexer;
    }

    it('serves the path the contract names', () => {
      expect(conversationPath(SID)).toBe(`/api/sessions/${SID}/conversation`);
      expect(conversationPath(SID, 'a b')).toBe(`/api/sessions/${SID}/conversation?before=a%20b`);
    });

    it('returns 401 with no detail for a missing or wrong token, without asking the index', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: TOKEN }] as Record<string, string>[]) {
        const res = await get(server.port, conversationPath(SID), headers);
        expect(res.status).toBe(401);
        expect(res.body).toBe('');
      }
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it('returns 403 for another Origin, even with the token, without asking the index', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      for (const value of ['http://evil.example', 'null', `http://localhost:${server.port}`]) {
        const res = await get(server.port, conversationPath(SID), { origin: value, ...bearer });
        expect(res.status, value).toBe(403);
        expect(res.body).toBe('');
      }
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it('returns 403 for another Host, without asking the index', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      expect((await get(server.port, conversationPath(SID), { host: 'evil.example', ...bearer })).status).toBe(403);
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it("returns a listed session's newest page as JSON, uncached", async () => {
      const indexer = withPage();
      const server = await start(indexer);
      const res = await get(server.port, conversationPath(SID), { origin: origin(server.port), ...bearer });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual(page);
      expect(indexer.conversation).toHaveBeenCalledWith(SID, undefined);
    });

    it('serves an ended interactive session (W66) as any listed one: it has a transcript, and no process', async () => {
      const listed = withSession('2026-10-16T00:00:00.000Z', 'repo-66666666', SID);
      const [only] = listed.groups[0]?.sessions ?? [];
      Object.assign(only as object, { alive: false, finished: true, ended: true, transcript: 'ok' });
      const indexer = fakeIndexer(listed);
      indexer.conversations.set(SID, page);
      const server = await start(indexer);
      const res = await get(server.port, conversationPath(SID), bearer);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual(page);
      expect(indexer.conversation).toHaveBeenCalledWith(SID, undefined);
    });

    it('passes a well-formed before cursor to the index', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      expect((await get(server.port, conversationPath(SID, CURSOR), bearer)).status).toBe(200);
      expect(indexer.conversation).toHaveBeenCalledWith(SID, CURSOR);
    });

    it('reads at most 4 pages at once, and answers 429 with Retry-After to more meanwhile, without asking the index', async () => {
      expect(MAX_CONVERSATION_READS).toBe(4);
      const indexer = withPage();
      const waiting: (() => void)[] = [];
      vi.mocked(indexer.conversation).mockImplementation(
        (_sessionId: string) => new Promise<ConversationPage | undefined>((resolve) => waiting.push(() => resolve(page))),
      );
      const server = await start(indexer);
      const slow = Array.from({ length: MAX_CONVERSATION_READS }, () => get(server.port, conversationPath(SID), bearer));
      await waitFor(() => waiting.length === MAX_CONVERSATION_READS);

      const refused = await get(server.port, conversationPath(SID), bearer);
      expect(refused.status).toBe(429);
      expect(refused.headers['retry-after']).toBe('1');
      expect(indexer.conversation).toHaveBeenCalledTimes(MAX_CONVERSATION_READS);

      for (const finish of waiting.splice(0)) finish();
      for (const res of await Promise.all(slow)) expect(res.status).toBe(200);
      // Each finished read, failed or not, frees its place.
      vi.mocked(indexer.conversation).mockImplementation(async () => {
        throw new ConversationCursorError('stale');
      });
      expect((await get(server.port, conversationPath(SID), bearer)).status).toBe(STALE_CURSOR_STATUS);
      vi.mocked(indexer.conversation).mockImplementation(async () => page);
      const results = await Promise.all(Array.from({ length: MAX_CONVERSATION_READS }, () => get(server.port, conversationPath(SID), bearer)));
      expect(results.map((res) => res.status)).toEqual([200, 200, 200, 200]);
    });

    it('serves the page with the apiKey too', async () => {
      const server = await start(withPage());
      const apiKey = await apiKeyOf(server.port);
      const res = await get(server.port, conversationPath(SID), { authorization: `Bearer ${apiKey}`, origin: origin(server.port) });
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body)).toEqual(page);
    });

    it('returns 404, uncached, for a session that is not listed, without asking the index', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      const res = await get(server.port, conversationPath('88888888-8888-4888-8888-888888888888'), bearer);
      expect(res.status).toBe(404);
      expect(res.body).toBe('');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it('returns 404 for a session missing from the snapshot, even when the index would answer, without asking it', async () => {
      // The guard doesn't rely on the index to refuse: it checks the snapshot itself.
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      indexer.conversations.set(SID, page);
      const server = await start(indexer);
      const res = await get(server.port, conversationPath(SID), bearer);
      expect(res.status).toBe(404);
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it('returns 404 for a listed session the index has no page for, as one with no transcript', async () => {
      const indexer = fakeIndexer(withSession('2026-10-16T00:00:00.000Z', 'pitwall-test-conversation', SID));
      const server = await start(indexer);
      expect((await get(server.port, conversationPath(SID), bearer)).status).toBe(404);
      expect(indexer.conversation).toHaveBeenCalledWith(SID, undefined);
    });

    it('returns 503 before the first snapshot, without asking the index', async () => {
      const indexer = fakeIndexer();
      const server = await start(indexer);
      expect((await get(server.port, conversationPath(SID), bearer)).status).toBe(503);
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it.each([
      ['empty', '?before='],
      ['not base64url', '?before=abc%2B%2F'],
      ['too long', `?before=${'A'.repeat(9000)}`],
      ['not a cursor', `?before=${Buffer.from('{"v":1}').toString('base64url')}`],
      ['given twice', `?before=${CURSOR}&before=${CURSOR}`],
      ['a bad escape', '?before=%E0%A4%A'],
    ])('returns 400 for a before cursor that is %s, without asking the index', async (_name, query) => {
      const indexer = withPage();
      const server = await start(indexer);
      const res = await get(server.port, `${conversationPath(SID)}${query}`, bearer);
      expect(res.status).toBe(400);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    it('returns 400 for a cursor the index finds invalid, and 410 for one made for another version of the file', async () => {
      const server = await start(withPage(new ConversationCursorError('invalid')));
      expect((await get(server.port, conversationPath(SID, CURSOR), bearer)).status).toBe(400);
      const stale = await start(withPage(new ConversationCursorError('stale')));
      const res = await get(stale.port, conversationPath(SID, CURSOR), bearer);
      expect(STALE_CURSOR_STATUS).toBe(410);
      expect(res.status).toBe(410);
      expect(res.body).toBe('');
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('returns 500 with no detail when the index fails unexpectedly', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const server = await start(withPage(new Error('boom /secret/path')));
      const res = await get(server.port, conversationPath(SID), bearer);
      expect(res.status).toBe(500);
      expect(res.body).toBe('');
    });

    it.each([
      ['an encoded ..', '/api/sessions/%2e%2e/conversation'],
      ['an encoded ../..', '/api/sessions/..%2F..%2Fsecret.txt/conversation'],
      ['an encoded / in the id', '/api/sessions/a%2Fb/conversation'],
      ['an encoded backslash', '/api/sessions/..%5Csecret.txt/conversation'],
      ['an encoded NUL', '/api/sessions/a%00b/conversation'],
      ['a double-encoded ..', '/api/sessions/%252e%252e/conversation'],
      ['a leading dot', '/api/sessions/.hidden/conversation'],
      ['a bad escape', '/api/sessions/%E0%A4%A/conversation'],
      ['a plain ..', '/api/sessions/../conversation'],
    ])('answers %s with 400 or 404, and never asks the index for an unsafe id', async (_name, path) => {
      const indexer = withPage();
      const server = await start(indexer);
      const res = await raw(
        server.port,
        `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`,
      );
      expect([400, 404]).toContain(statusOf(res));
      expect(res).not.toContain('SECRET');
      for (const [id] of vi.mocked(indexer.conversation).mock.calls) {
        expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
      }
    });

    it('refuses other methods: 403 with the raw token, 404 with the apiKey and this Origin', async () => {
      const indexer = withPage();
      const server = await start(indexer);
      expect((await get(server.port, conversationPath(SID), bearer, 'POST')).status).toBe(403);
      const apiKey = await apiKeyOf(server.port);
      const allowed = { authorization: `Bearer ${apiKey}`, origin: origin(server.port) };
      expect((await get(server.port, conversationPath(SID), allowed, 'POST')).status).toBe(404);
      expect(indexer.conversation).not.toHaveBeenCalled();
    });

    describe('with a real index and transcript', () => {
      const inside = '66666666-6666-4666-8666-000000000001';
      const outside = '66666666-6666-4666-8666-000000000002';
      let transcriptFile: string;

      async function realIndexer(): Promise<Indexer> {
        const row = (sessionId: string, cwd: string) => ({
          sessionId,
          name: `pitwall-test-${sessionId.slice(-1)}`,
          kind: 'interactive' as const,
          cwd,
          startedAt: '2026-10-16T00:00:00.000Z',
        });
        const indexer = createIndexer(
          { roots: ['/work'], intervalMs: 60_000 },
          {
            agents: { list: async () => ({ ok: true, rows: [row(inside, '/work/repo'), row(outside, '/elsewhere/repo')] }) },
            groups: { resolve: async (cwd) => ({ key: cwd, kind: 'directory' }), prune() {} },
            // A reader that knows a transcript for either session, as it may.
            transcripts: {
              read: async () => ({ transcript: 'ok' }),
              transcriptFile: () => transcriptFile,
              retain() {},
            },
            realpath: async (p) => p,
            now: () => Date.parse('2026-10-16T00:00:00.000Z'),
            home: '/home/someone',
            concurrency: 2,
          },
        );
        await new Promise<IndexSnapshot>((resolve) => indexer.subscribe(resolve));
        return indexer;
      }

      const prompts = (count: number, word = 'prompt') =>
        Array.from({ length: count }, (_, i) =>
          JSON.stringify({ type: 'user', timestamp: '2026-10-16T00:00:00.000Z', message: { content: `${word} ${i}` } }),
        ).join('\n') + '\n';

      it('pages a listed session, refuses one outside the roots, and answers 410 once the transcript is replaced', async () => {
        transcriptFile = join(tmp, 'conversation.jsonl');
        await writeFile(transcriptFile, prompts(70));
        const indexer = await realIndexer();
        try {
          const server = await start(indexer);
          const newest = await get(server.port, conversationPath(inside), bearer);
          expect(newest.status).toBe(200);
          const first = JSON.parse(newest.body) as ConversationPage;
          expect(first.entries).toHaveLength(50);
          expect(first.entries[0]).toEqual({ kind: 'user', at: '2026-10-16T00:00:00.000Z', text: 'prompt 20' });
          expect(first.before).toEqual(expect.any(String));

          const older = await get(server.port, conversationPath(inside, first.before), bearer);
          expect(older.status).toBe(200);
          expect((JSON.parse(older.body) as ConversationPage).entries.map((e) => e.text)).toEqual(
            Array.from({ length: 20 }, (_, i) => `prompt ${i}`),
          );

          const res = await get(server.port, conversationPath(outside), bearer);
          expect(res.status).toBe(404);
          expect(res.body).toBe('');

          // Rotated: a new file in its place.
          await rename(transcriptFile, `${transcriptFile}.old`);
          await writeFile(transcriptFile, prompts(70, 'other'));
          expect((await get(server.port, conversationPath(inside, first.before), bearer)).status).toBe(410);
          expect((await get(server.port, conversationPath(inside), bearer)).status).toBe(200);
        } finally {
          indexer.stop();
        }
      });
    });
  });

  describe('the sub-agent API (W76)', () => {
    const SID = '77777777-7777-4777-8777-777777777777';
    const AGENT = 'a7bfea4102a9f1853';
    const list: SubagentList = {
      sessionId: SID,
      subagents: [
        { agentId: AGENT, description: 'Build the made-up feature', agentType: 'general-purpose', background: true, state: 'running', startedAt: '2026-10-16T00:00:01.000Z', lastActivityAt: '2026-10-16T00:00:09.000Z', toolCalls: 4 },
        { agentId: 'b1', description: 'Sub-agent', state: 'unknown', toolCalls: 0 },
      ],
      truncated: false,
    };
    const page: ConversationPage = { sessionId: SID, entries: [{ kind: 'assistant', at: '2026-10-16T00:00:02.000Z', text: 'Looking.', markdown: true }], before: 'eyJ2IjoxfQ' };
    const CURSOR = Buffer.from(JSON.stringify({ v: 1, o: 10, d: '1', i: '2', f: 'AAAAAAAAAAA' })).toString('base64url');

    function withSubagents(answer: ConversationPage | Error = page): FakeIndexer {
      const indexer = fakeIndexer(withSession('2026-10-16T00:00:00.000Z', 'pitwall-test-subagents', SID));
      indexer.subagentLists.set(SID, list);
      indexer.subagentPages.set(`${SID}/${AGENT}`, answer);
      indexer.conversations.set(SID, { sessionId: SID, entries: [] });
      return indexer;
    }

    const asked = (indexer: FakeIndexer) => vi.mocked(indexer.subagents).mock.calls.length + vi.mocked(indexer.subagentConversation).mock.calls.length;

    it('serves the paths the contract names', () => {
      expect(subagentsPath(SID)).toBe(`/api/sessions/${SID}/subagents`);
      expect(subagentConversationPath(SID, AGENT)).toBe(`/api/sessions/${SID}/subagents/${AGENT}/conversation`);
      expect(subagentConversationPath(SID, AGENT, 'a b')).toBe(`/api/sessions/${SID}/subagents/${AGENT}/conversation?before=a%20b`);
    });

    it('needs a credential, this Origin and this Host on both routes, without asking the index', async () => {
      const indexer = withSubagents();
      const server = await start(indexer);
      for (const path of [subagentsPath(SID), subagentConversationPath(SID, AGENT)]) {
        for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: TOKEN }] as Record<string, string>[]) {
          const res = await get(server.port, path, headers);
          expect(res.status, path).toBe(401);
          expect(res.body).toBe('');
        }
        for (const value of ['http://evil.example', 'null', `http://localhost:${server.port}`]) {
          expect((await get(server.port, path, { origin: value, ...bearer })).status, value).toBe(403);
        }
        expect((await get(server.port, path, { host: 'evil.example', ...bearer })).status).toBe(403);
      }
      expect(asked(indexer)).toBe(0);
    });

    it("returns a listed session's sub-agents as JSON, uncached, with the token or the apiKey", async () => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const res = await get(server.port, subagentsPath(SID), { origin: origin(server.port), ...bearer });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual(list);
      expect(indexer.subagents).toHaveBeenCalledWith(SID);
      const apiKey = await apiKeyOf(server.port);
      expect((await get(server.port, subagentsPath(SID), { authorization: `Bearer ${apiKey}`, origin: origin(server.port) })).status).toBe(200);
    });

    it("returns a sub-agent's page, passing a well-formed cursor to the index", async () => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const res = await get(server.port, subagentConversationPath(SID, AGENT), bearer);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(JSON.parse(res.body)).toEqual(page);
      expect(indexer.subagentConversation).toHaveBeenCalledWith(SID, AGENT, undefined);
      expect((await get(server.port, subagentConversationPath(SID, AGENT, CURSOR), bearer)).status).toBe(200);
      expect(indexer.subagentConversation).toHaveBeenLastCalledWith(SID, AGENT, CURSOR);
    });

    it('returns 404 for a session not listed and 503 before the first snapshot, without asking the index', async () => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const other = '88888888-8888-4888-8888-888888888888';
      for (const path of [subagentsPath(other), subagentConversationPath(other, AGENT)]) {
        const res = await get(server.port, path, bearer);
        expect(res.status).toBe(404);
        expect(res.headers['cache-control']).toBe('no-store');
      }
      const early = await start(fakeIndexer());
      expect((await get(early.port, subagentsPath(SID), bearer)).status).toBe(503);
      expect((await get(early.port, subagentConversationPath(SID, AGENT), bearer)).status).toBe(503);
      expect(asked(indexer)).toBe(0);
    });

    it('returns 404 for an agent the index says is not one of the session’s, and when the index has no list', async () => {
      const indexer = fakeIndexer(withSession('2026-10-16T00:00:00.000Z', 'pitwall-test-subagents', SID));
      const server = await start(indexer);
      expect((await get(server.port, subagentConversationPath(SID, 'zz9'), bearer)).status).toBe(404);
      expect(indexer.subagentConversation).toHaveBeenCalledWith(SID, 'zz9', undefined);
      expect((await get(server.port, subagentsPath(SID), bearer)).status).toBe(404);
    });

    it.each([
      ['an encoded ../ out of the folder', `/api/sessions/${SID}/subagents/..%2F..%2Fsecret.txt/conversation`],
      ['an encoded / in the id', `/api/sessions/${SID}/subagents/a%2Fb/conversation`],
      ['a dot', `/api/sessions/${SID}/subagents/a.b/conversation`],
      ['a hyphen', `/api/sessions/${SID}/subagents/a-b/conversation`],
      ['an encoded NUL', `/api/sessions/${SID}/subagents/a%00b/conversation`],
      ['a double-encoded ..', `/api/sessions/${SID}/subagents/%252e%252e/conversation`],
      ['a bad escape', `/api/sessions/${SID}/subagents/%E0%A4%A/conversation`],
      ['too long', `/api/sessions/${SID}/subagents/${'a'.repeat(65)}/conversation`],
      ['an unsafe session id', '/api/sessions/..%2F..%2Fsecret.txt/subagents'],
    ])('answers %s with 400 or 404, and never asks the index for an unsafe id', async (_name, path) => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const res = await raw(server.port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
      expect([400, 404]).toContain(statusOf(res));
      expect(res).not.toContain('SECRET');
      expect(asked(indexer)).toBe(0);
    });

    it.each([
      ['an encoded ..', `/api/sessions/${SID}/subagents/%2e%2e/conversation`],
      ['a plain ..', `/api/sessions/${SID}/subagents/../conversation`],
    ])('resolves %s as a URL does, to the session’s own conversation, never a sub-agent’s', async (_name, path) => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const res = await raw(server.port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
      expect(statusOf(res)).toBe(200);
      expect(indexer.conversation).toHaveBeenCalledWith(SID, undefined);
      expect(asked(indexer)).toBe(0);
    });

    it.each([
      ['empty', '?before='],
      ['not a cursor', `?before=${Buffer.from('{"v":1}').toString('base64url')}`],
      ['given twice', `?before=${CURSOR}&before=${CURSOR}`],
    ])('returns 400 for a before cursor that is %s, without asking the index', async (_name, query) => {
      const indexer = withSubagents();
      const server = await start(indexer);
      expect((await get(server.port, `${subagentConversationPath(SID, AGENT)}${query}`, bearer)).status).toBe(400);
      expect(asked(indexer)).toBe(0);
    });

    it('returns 400 for a cursor the index finds invalid, and 410 for a stale one', async () => {
      const invalid = await start(withSubagents(new ConversationCursorError('invalid')));
      expect((await get(invalid.port, subagentConversationPath(SID, AGENT, CURSOR), bearer)).status).toBe(400);
      const stale = await start(withSubagents(new ConversationCursorError('stale')));
      const res = await get(stale.port, subagentConversationPath(SID, AGENT, CURSOR), bearer);
      expect(res.status).toBe(410);
      expect(res.body).toBe('');
    });

    it('shares the limit of 4 reads with the session’s conversation pages: 429 with Retry-After for more, on every one of the routes', async () => {
      const indexer = withSubagents();
      const waiting: (() => void)[] = [];
      vi.mocked(indexer.conversation).mockImplementation(() => new Promise((resolve) => waiting.push(() => resolve({ sessionId: SID, entries: [] }))));
      vi.mocked(indexer.subagents).mockImplementation(() => new Promise((resolve) => waiting.push(() => resolve(list))));
      vi.mocked(indexer.subagentConversation).mockImplementation(() => new Promise((resolve) => waiting.push(() => resolve(page))));
      const server = await start(indexer);
      const slow = [
        get(server.port, conversationPath(SID), bearer),
        get(server.port, subagentsPath(SID), bearer),
        get(server.port, subagentConversationPath(SID, AGENT), bearer),
        get(server.port, subagentConversationPath(SID, AGENT), bearer),
      ];
      await waitFor(() => waiting.length === MAX_CONVERSATION_READS);
      for (const path of [conversationPath(SID), subagentsPath(SID), subagentConversationPath(SID, AGENT)]) {
        const refused = await get(server.port, path, bearer);
        expect(refused.status, path).toBe(429);
        expect(refused.headers['retry-after']).toBe('1');
      }
      for (const finish of waiting.splice(0)) finish();
      expect((await Promise.all(slow)).map((res) => res.status)).toEqual([200, 200, 200, 200]);
      // Each finished read frees its place.
      vi.mocked(indexer.subagents).mockImplementation(async () => list);
      expect((await get(server.port, subagentsPath(SID), bearer)).status).toBe(200);
    });

    it('frees its place when the index fails, with no detail', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const indexer = withSubagents(new Error('boom /secret/path'));
      vi.mocked(indexer.subagents).mockImplementation(async () => {
        throw new Error('boom /secret/path');
      });
      const server = await start(indexer);
      for (let i = 0; i < MAX_CONVERSATION_READS + 1; i++) {
        for (const path of [subagentsPath(SID), subagentConversationPath(SID, AGENT)]) {
          const res = await get(server.port, path, bearer);
          expect(res.status).toBe(500);
          expect(res.body).toBe('');
        }
      }
    });

    it('refuses other methods: 403 with the raw token, 404 with the apiKey and this Origin', async () => {
      const indexer = withSubagents();
      const server = await start(indexer);
      const apiKey = await apiKeyOf(server.port);
      const allowed = { authorization: `Bearer ${apiKey}`, origin: origin(server.port) };
      for (const path of [subagentsPath(SID), subagentConversationPath(SID, AGENT)]) {
        expect((await get(server.port, path, bearer, 'POST')).status).toBe(403);
        expect((await get(server.port, path, allowed, 'POST')).status).toBe(404);
      }
      expect(asked(indexer)).toBe(0);
    });

    it('with a real index and sub-agent folder: lists, pages, and refuses an agent that isn’t the session’s', async () => {
      const dir = join(tmp, 'subagents-real');
      const main = join(dir, `${SID}.jsonl`);
      const folder = join(dir, SID, 'subagents');
      await mkdir(folder, { recursive: true });
      const at = (s: number) => new Date(Date.parse('2026-10-16T00:00:00.000Z') + s * 1000).toISOString();
      await writeFile(join(folder, `agent-${AGENT}.meta.json`), JSON.stringify({ description: 'Build the made-up feature', toolUseId: 'toolu_x1', requestShape: 'background' }));
      await writeFile(
        join(folder, `agent-${AGENT}.jsonl`),
        Array.from({ length: 55 }, (_, i) => JSON.stringify({ type: 'assistant', isSidechain: true, agentId: AGENT, timestamp: at(10 + i), message: { id: `m${i}`, content: [{ type: 'text', text: `Step ${i}` }] } })).join('\n') + '\n',
      );
      // Outside the folder, where `../` would lead.
      await writeFile(join(dir, SID, 'agent-up.jsonl'), 'SECRET\n');
      await writeFile(main, `${JSON.stringify({ type: 'assistant', timestamp: at(5), message: { id: 'm', content: [{ type: 'tool_use', id: 'toolu_x1', name: 'Agent', input: { description: 'Build the made-up feature' } }] } })}\n`);
      const indexer = createIndexer(
        { roots: ['/work'], intervalMs: 60_000 },
        {
          agents: { list: async () => ({ ok: true, rows: [{ sessionId: SID, name: 'pitwall-test-subagents', kind: 'interactive', cwd: '/work/repo', pid: 4242, status: 'idle', startedAt: at(0) }] }) },
          groups: { resolve: async (cwd) => ({ key: cwd, kind: 'directory' }), prune() {} },
          transcripts: { read: async () => ({ transcript: 'ok' }), transcriptFile: () => main, retain() {} },
          subagents: createSubagentTracker({ processStartMs: async () => undefined }),
          realpath: async (p) => p,
          now: Date.now,
          home: '/home/someone',
          concurrency: 2,
        },
      );
      await new Promise<IndexSnapshot>((resolve) => indexer.subscribe(resolve));
      try {
        const server = await start(indexer);
        const listed = await get(server.port, subagentsPath(SID), bearer);
        expect(listed.status).toBe(200);
        expect(JSON.parse(listed.body)).toMatchObject({ sessionId: SID, truncated: false, subagents: [{ agentId: AGENT, description: 'Build the made-up feature', state: 'running', background: true }] });

        const newest = JSON.parse((await get(server.port, subagentConversationPath(SID, AGENT), bearer)).body) as ConversationPage;
        expect(newest.sessionId).toBe(SID);
        expect(newest.entries).toHaveLength(50);
        const older = await get(server.port, subagentConversationPath(SID, AGENT, newest.before), bearer);
        expect((JSON.parse(older.body) as ConversationPage).entries.map((e) => e.text)).toEqual(['Step 0', 'Step 1', 'Step 2', 'Step 3', 'Step 4']);

        for (const path of [subagentConversationPath(SID, 'up'), `/api/sessions/${SID}/subagents/..%2Fagent-up/conversation`, subagentConversationPath(SID, 'b1')]) {
          const res = await raw(server.port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`);
          expect(statusOf(res), path).toBe(404);
          expect(res).not.toContain('SECRET');
        }

        // Rewritten: the old cursor is stale.
        await rm(join(folder, `agent-${AGENT}.jsonl`));
        await writeFile(join(folder, `agent-${AGENT}.jsonl`), `${JSON.stringify({ type: 'assistant', isSidechain: true, timestamp: at(99), message: { content: 'Again.' } })}\n`);
        expect((await get(server.port, subagentConversationPath(SID, AGENT, newest.before), bearer)).status).toBe(410);
      } finally {
        indexer.stop();
      }
    });
  });

  describe('the WebSocket handshake', () => {
    it('opens with a challenge: protocol version 3 and a fresh 32-byte base64url nonce', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const client = connectWs(server.port, { origin: origin(server.port) });
      const challenge = await client.nextMessage();
      expect(challenge).toEqual({ type: 'challenge', version: PROTOCOL_VERSION, nonce: expect.any(String) });
      expect(PROTOCOL_VERSION).toBe(3);
      const { nonce } = challenge as Extract<ServerMessage, { type: 'challenge' }>;
      expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(nonce, 'base64url')).toHaveLength(32);
    });

    it('answers a valid proof with authenticated and the apiKey, then the snapshot', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const { client, nonce } = await challenged(server.port);
      client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor(nonce, server.port) }));

      const authenticated = await client.nextMessage();
      expect(authenticated).toEqual({ type: 'authenticated', apiKey: expect.any(String) });
      const { apiKey } = authenticated as Extract<ServerMessage, { type: 'authenticated' }>;
      expect(apiKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(apiKey).not.toBe(TOKEN);
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(snapshot('2026-10-16T00:00:00.000Z')) });
    });

    type Build = (nonce: string, port: number) => unknown;
    it.each<[string, Build]>([
      ['a proof for another nonce', (nonce, port) => ({ type: 'auth', proof: proofFor(`${nonce}x`, port) })],
      ['a proof made with another token', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port, `${TOKEN}x`) })],
      ['a version 2 proof, without the origin', (nonce) => ({ type: 'auth', proof: version2ProofFor(TOKEN, nonce) })],
      ['a proof bound to another port', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port + 1) })],
      ['a proof bound to localhost', (nonce, port) => ({ type: 'auth', proof: contractProof(TOKEN, nonce, `http://localhost:${port}`) })],
      ['a proof bound to https', (nonce, port) => ({ type: 'auth', proof: contractProof(TOKEN, nonce, `https://127.0.0.1:${port}`) })],
      ['a proof bound to the origin with a trailing slash', (nonce, port) => ({ type: 'auth', proof: contractProof(TOKEN, nonce, `${pitwallOrigin(port)}/`) })],
      ['the nonce itself', (nonce) => ({ type: 'auth', proof: nonce })],
      ['an empty proof', () => ({ type: 'auth', proof: '' })],
      ['a non-string proof', () => ({ type: 'auth', proof: 42 })],
      ['no proof', () => ({ type: 'auth' })],
      ["M1's raw token", () => ({ type: 'auth', token: TOKEN })],
      ['a valid proof that also carries the token', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port), token: TOKEN })],
      ['a valid proof with a garbage version', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port), version: 'garbage' })],
      ['a valid proof with version 1', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port), version: 1 })],
      ['a valid proof with version 3', (nonce, port) => ({ type: 'auth', proof: proofFor(nonce, port), version: 3 })],
      ['a valid proof with the wrong type', (nonce, port) => ({ type: 'hello', proof: proofFor(nonce, port) })],
      ['JSON null', () => null],
      ['a JSON array', (nonce, port) => ['auth', proofFor(nonce, port)]],
    ])('closes with 4401 for %s, and never authenticates', async (_name, build) => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const { client, nonce } = await challenged(server.port);
      client.ws.send(JSON.stringify(build(nonce, server.port)));
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(client.messages).toEqual([]);
      expect(indexer.listenerCount()).toBe(0);
    });

    it('closes with 4401 for a message that is not JSON', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const { client } = await challenged(server.port);
      client.ws.send('hello');
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(client.messages).toEqual([]);
    });

    it('closes with 4401 for a binary frame, even one holding a valid proof', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const { client, nonce } = await challenged(server.port);
      client.ws.send(Buffer.from(JSON.stringify({ type: 'auth', proof: proofFor(nonce, server.port) })));
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(client.messages).toEqual([]);
    });

    it('allows one attempt: a wrong proof, then the right one, still closes with 4401', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const { client, nonce } = await challenged(server.port);
      client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor('not-the-nonce', server.port) }));
      client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor(nonce, server.port) }));
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(client.messages).toEqual([]);
    });

    it('refuses a captured proof replayed on a new connection', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const first = await authedClient(server.port);
      expect((await first.nextMessage()).type).toBe('snapshot');

      // Whoever saw the first connection's proof replays it on a second.
      const { client: second, nonce } = await challenged(server.port);
      expect(nonce).not.toBe(first.nonce);
      second.ws.send(JSON.stringify({ type: 'auth', proof: first.proof }));
      expect((await second.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(second.messages).toEqual([]);
    });

    it('never reuses a nonce across 1,000 connections', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const nonces = new Set<string>();
      // Batches of 10, well under the 32 that may be in the handshake at once.
      for (let batch = 0; batch < 100; batch++) {
        const clients = await Promise.all(Array.from({ length: 10 }, () => challenged(server.port)));
        for (const { client, nonce } of clients) {
          nonces.add(nonce);
          client.ws.terminate();
        }
      }
      expect(nonces.size).toBe(1000);
    }, 30_000);

    it('gives every client of one server the same apiKey, and another server a different one', async () => {
      const a = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const b = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const [a1, a2, b1] = await Promise.all([apiKeyOf(a.port), apiKeyOf(a.port), apiKeyOf(b.port)]);
      expect(a1).toBe(a2);
      expect(b1).not.toBe(a1);
    });

    it('never sends the token, and ignores whatever an authenticated client sends', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const client = await authedClient(server.port);
      expect((await client.nextMessage()).type).toBe('snapshot');

      client.ws.send(JSON.stringify({ type: 'auth', proof: client.proof }));
      client.ws.send('not json');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
      expect(client.messages).toEqual([]);
      expect(JSON.stringify(client.prs)).not.toContain(TOKEN);

      indexer.push(snapshot('2026-10-16T00:00:05.000Z'));
      expect((await client.nextMessage()).type).toBe('heartbeat');
    });

    it('calls onAuthenticated after each valid proof, never for a wrong one, and survives a hook that throws', async () => {
      const onAuthenticated = vi.fn(() => {
        throw new Error('the hook failed');
      });
      const server = await startServerWithInternals({ indexer: fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')), token: TOKEN, webRoot, port: 0, onAuthenticated }, { readDerived: noDerived, readReport: noReport });
      running.push(server);

      const wrong = await challenged(server.port);
      wrong.client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor(`${wrong.nonce}x`, server.port) }));
      expect((await wrong.client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(onAuthenticated).not.toHaveBeenCalled();

      const client = await authedClient(server.port);
      expect(onAuthenticated).toHaveBeenCalledTimes(1);
      expect((await client.nextMessage()).type).toBe('snapshot');
      await authedClient(server.port);
      expect(onAuthenticated).toHaveBeenCalledTimes(2);
    });

    it('lets at most 32 connections wait in the handshake, on /ws and /attach together, and closes extras with 1013 and no challenge', async () => {
      expect(MAX_PENDING_HANDSHAKES).toBe(32);
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')));
      const onIndex = await Promise.all(Array.from({ length: 16 }, () => challenged(server.port)));
      const onAttach = await Promise.all(Array.from({ length: 16 }, () => challengedAttach(server.port)));

      for (const extra of [connectWs(server.port, { origin: origin(server.port) }), connectAttach(server.port)]) {
        expect((await extra.closed).code).toBe(WS_CLOSE_TRY_AGAIN);
        expect(extra.messages).toEqual([]);
      }

      // One that authenticates frees its place at once.
      const [first, second] = onIndex;
      first!.client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor(first!.nonce, server.port) }));
      expect((await first!.client.nextMessage()).type).toBe('authenticated');
      expect((await challenged(server.port)).nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // One that closes frees its place once the server has seen the close, a moment after the client.
      second!.client.ws.close();
      onAttach[0]!.client.ws.close();
      expect((await challengedSoon(() => connectAttach(server.port))).nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect((await challengedSoon(() => connectWs(server.port, { origin: origin(server.port) }))).nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });

    it('waits 5 seconds for the proof by default', () => {
      expect(DEFAULT_AUTH_TIMEOUT_MS).toBe(5000);
    });

    it('closes with 4401 when no proof arrives in time', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')), {}, { authTimeoutMs: 50 });
      const started = Date.now();
      const { client } = await challenged(server.port);
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(Date.now() - started).toBeGreaterThanOrEqual(40);
      expect(client.messages).toEqual([]);
    });

    it('closes with 4401 when a valid proof arrives too late', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')), {}, { authTimeoutMs: 50 });
      const { client, nonce } = await challenged(server.port);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify({ type: 'auth', proof: proofFor(nonce, server.port) }));
      expect((await client.closed).code).toBe(WS_CLOSE_UNAUTHORIZED);
      expect(client.messages).toEqual([]);
    });
  });

  describe('the WebSocket', () => {

    it('stays open past the timeout once authenticated', async () => {
      const server = await start(fakeIndexer(snapshot('2026-10-16T00:00:00.000Z')), {}, { authTimeoutMs: 50 });
      const client = await authedClient(server.port);
      await client.nextMessage();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(client.ws.readyState).toBe(WebSocket.OPEN);
    });

    it('closes the connection on a frame over 1 KB', async () => {
      const server = await start(fakeIndexer());
      const client = connectWs(server.port, { origin: origin(server.port) });
      await once(client.ws, 'open');
      client.ws.send('x'.repeat(1025));
      expect((await client.closed).code).toBe(1009);
    });

    it('sends the latest snapshot after auth, then a heartbeat for an unchanged poll and a snapshot for a changed one', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const client = await authedClient(server.port);

      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(snapshot('2026-10-16T00:00:00.000Z')) });

      // Only generatedAt changed: a heartbeat, not the whole snapshot again.
      indexer.push(snapshot('2026-10-16T00:00:05.000Z'));
      expect(await client.nextMessage()).toEqual({
        type: 'heartbeat',
        generatedAt: '2026-10-16T00:00:05.000Z',
        source: { ok: true },
      });

      const changed = withSession('2026-10-16T00:00:10.000Z');
      indexer.push(changed);
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(changed) });

      const same = withSession('2026-10-16T00:00:15.000Z');
      indexer.push(same);
      expect(await client.nextMessage()).toEqual(heartbeat(same));

      // A change inside a session counts.
      const renamed = withSession('2026-10-16T00:00:20.000Z', 'pitwall-test-renamed');
      indexer.push(renamed);
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(renamed) });
    });

    it('sends a snapshot when only the source health changed', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const client = await authedClient(server.port);
      await client.nextMessage();

      const failed = snapshot('2026-10-16T00:00:05.000Z', { source: { ok: false, error: 'claude agents --json timed out after 10s' } });
      indexer.push(failed);
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(failed) });

      const stillFailing = snapshot('2026-10-16T00:00:10.000Z', { source: { ok: false, error: 'claude agents --json timed out after 10s' } });
      indexer.push(stillFailing);
      expect(await client.nextMessage()).toEqual(heartbeat(stillFailing));

      const recovered = snapshot('2026-10-16T00:00:15.000Z');
      indexer.push(recovered);
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(recovered) });
    });

    it('sends a client that joins late a snapshot first, and compares each client with what it was sent', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const early = await authedClient(server.port);
      expect((await early.nextMessage()).type).toBe('snapshot');

      indexer.push(snapshot('2026-10-16T00:00:05.000Z'));
      expect((await early.nextMessage()).type).toBe('heartbeat');

      // Joins after polls that sent the early client only heartbeats.
      const late = await authedClient(server.port);
      expect(await late.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(snapshot('2026-10-16T00:00:05.000Z')) });

      const next = snapshot('2026-10-16T00:00:10.000Z');
      indexer.push(next);
      expect(await early.nextMessage()).toEqual(heartbeat(next));
      expect(await late.nextMessage()).toEqual(heartbeat(next));

      const changed = withSession('2026-10-16T00:00:15.000Z');
      indexer.push(changed);
      expect(await early.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(changed) });
      expect(await late.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(changed) });
    });

    it('sends nothing until the first snapshot exists, then sends it', async () => {
      const indexer = fakeIndexer();
      const server = await start(indexer);
      const client = await authedClient(server.port);
      await waitFor(() => indexer.listenerCount() === 1);
      expect(client.messages).toEqual([]);

      indexer.push(snapshot('2026-10-16T00:00:00.000Z'));
      expect(await client.nextMessage()).toEqual({ type: 'snapshot', snapshot: served(snapshot('2026-10-16T00:00:00.000Z')) });
    });

    it('does not subscribe before auth', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const { client } = await challenged(server.port);
      indexer.push(snapshot('2026-10-16T00:00:02.000Z'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(indexer.listenerCount()).toBe(0);
      expect(client.messages).toEqual([]);
    });

    it('unsubscribes when the socket closes', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await start(indexer);
      const a = await authedClient(server.port);
      const b = await authedClient(server.port);
      await a.nextMessage();
      await b.nextMessage();
      expect(indexer.listenerCount()).toBe(2);

      a.ws.close();
      await a.closed;
      await waitFor(() => indexer.listenerCount() === 1);

      b.ws.terminate();
      await waitFor(() => indexer.listenerCount() === 0);
    });
  });

  describe('static files', () => {
    it('serves index.html for / with the security headers, uncached', async () => {
      const server = await start();
      const res = await get(server.port, '/');
      expect(res.status).toBe(200);
      expect(res.body).toBe('<!doctype html><title>pitwall</title>');
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['cache-control']).toBe('no-store');
      for (const [name, value] of Object.entries(securityHeaders(server.port))) {
        expect(res.headers[name.toLowerCase()]).toBe(value);
      }
    });

    it('sends the exact CSP, naming the WebSocket origin on the real port, plus nosniff and no-referrer', async () => {
      const server = await start();
      const res = await get(server.port, '/');
      expect(res.headers['content-security-policy']).toBe(
        `default-src 'self'; connect-src 'self' ws://127.0.0.1:${server.port}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    });

    it('serves assets with their content type and the security headers, without a token', async () => {
      const server = await start();
      const res = await get(server.port, '/assets/app.js');
      expect(res.status).toBe(200);
      expect(res.body).toBe('console.log("pitwall");');
      expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect(res.headers['cache-control']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe(securityHeaders(server.port)['Content-Security-Policy']);
    });

    it('sends the security headers on errors too', async () => {
      const server = await start();
      for (const res of [await get(server.port, '/missing'), await get(server.port, SNAPSHOT_PATH)]) {
        expect(res.headers['x-content-type-options']).toBe('nosniff');
        expect(res.headers['content-security-policy']).toBe(securityHeaders(server.port)['Content-Security-Policy']);
      }
    });

    it('answers HEAD without a body', async () => {
      const server = await start();
      const res = await get(server.port, '/', {}, 'HEAD');
      expect(res.status).toBe(200);
      expect(res.body).toBe('');
    });

    it('refuses other methods', async () => {
      const server = await start();
      expect((await get(server.port, '/', {}, 'POST')).status).toBe(405);
    });

    it.each([
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/%2E%2E/secret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/..%2fsecret.txt',
      '/..%5csecret.txt',
      '/assets/%2e%2e%2f%2e%2e%2fsecret.txt',
      '/%252e%252e/secret.txt',
      '/escape.txt',
      '/.hidden',
      '/assets/',
      '//etc/passwd',
      '/assets//app.js',
      '/%00',
      '/%E0%A4%A',
    ])('blocks %s', async (path) => {
      const server = await start();
      const res = await raw(server.port, `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nConnection: close\r\n\r\n`);
      expect(res).not.toContain('SECRET');
      expect(res).not.toContain('hidden');
      expect([400, 404]).toContain(statusOf(res));
    });

    it('responds 503 with a short page while webRoot does not exist', async () => {
      const server = await start(fakeIndexer(), { webRoot: join(tmp, 'not-built-yet') });
      const res = await get(server.port, '/');
      expect(res.status).toBe(503);
      expect(res.body).toContain('still building');
      expect(res.headers['content-type']).toMatch(/^text\/html/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    it('has the building page reload itself with a same-origin script, which needs no token', async () => {
      const server = await start(fakeIndexer(), { webRoot: join(tmp, 'not-built-yet') });
      expect((await get(server.port, '/')).body).toContain(`<script src="${BUILDING_SCRIPT_PATH}"></script>`);
      const script = await get(server.port, BUILDING_SCRIPT_PATH);
      expect(script.status).toBe(200);
      expect(script.body).toBe(BUILDING_SCRIPT);
      expect(script.body).toContain('location.reload()');
      expect(script.headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect(script.headers['cache-control']).toBe('no-store');
      // The CSP's default-src 'self' covers it; no inline script is allowed.
      expect(script.headers['content-security-policy']).toBe(securityHeaders(server.port)['Content-Security-Policy']);
      expect((await get(server.port, BUILDING_SCRIPT_PATH, { host: 'evil.example' })).status).toBe(403);
    });

    it('responds 503 while index.html is missing from an emptied webRoot', async () => {
      const empty = join(tmp, 'emptied');
      await mkdir(empty, { recursive: true });
      const server = await start(fakeIndexer(), { webRoot: empty });
      expect((await get(server.port, '/')).status).toBe(503);
      expect((await get(server.port, '/assets/app.js')).status).toBe(404);
    });

    it('still checks Host while webRoot does not exist', async () => {
      const server = await start(fakeIndexer(), { webRoot: join(tmp, 'not-built-yet') });
      expect((await get(server.port, '/', { host: 'evil.example' })).status).toBe(403);
    });

    it('answers a plain request to the WebSocket path with 426', async () => {
      const server = await start();
      expect((await get(server.port, WS_PATH)).status).toBe(426);
    });
  });

  describe('close()', () => {
    it('closes WebSocket clients and the HTTP server, but not the indexer', async () => {
      const indexer = fakeIndexer(snapshot('2026-10-16T00:00:00.000Z'));
      const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0 }, { readDerived: noDerived, readReport: noReport });
      const client = await authedClient(server.port);
      await client.nextMessage();

      await server.close();
      expect((await client.closed).code).toBe(1001);
      expect(indexer.listenerCount()).toBe(0);
      expect(indexer.stop).not.toHaveBeenCalled();
      await expect(get(server.port, '/')).rejects.toThrow(/ECONNREFUSED/);
    });

    it('can be called twice', async () => {
      const server = await startServerWithInternals({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: 0 });
      await Promise.all([server.close(), server.close()]);
      await server.close();
    });
  });
});

describe('leads and workers (W218)', () => {
  const SID = '99999999-9999-4999-8999-999999999999';
  const post = (port: number, path: string, headers: Record<string, string>, body: string) =>
    new Promise<HttpResult>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', ...headers }, agent: false }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
      });
      req.on('error', reject);
      req.end(body);
    });

  it('needs the apiKey, this Origin and this Host; with them, Make lead shows on the snapshot', async () => {
    const server = await start(fakeIndexer(withSession('2026-10-16T00:00:00.000Z', 'pitwall-test-lead', SID)));
    const apiKey = await apiKeyOf(server.port);
    const routes: [string, string][] = [
      [leadPath(SID), '{"on":true}'],
      [workerPath(SID), '{"lead":null}'],
      [workerStartedPath(SID), '{"shortId":"0f0f0f0f"}'],
    ];
    for (const [path, body] of routes) {
      for (const headers of [{}, { authorization: 'Bearer wrong' }] as Record<string, string>[]) {
        expect((await post(server.port, path, { ...headers, origin: origin(server.port) }, body)).status, path).toBe(401);
      }
      expect((await post(server.port, path, { ...bearer, origin: origin(server.port) }, body)).status, path).toBe(403);
      expect((await post(server.port, path, { authorization: `Bearer ${apiKey}` }, body)).status, path).toBe(403);
      expect((await post(server.port, path, { authorization: `Bearer ${apiKey}`, origin: 'http://evil.example' }, body)).status, path).toBe(403);
      expect((await post(server.port, path, { authorization: `Bearer ${apiKey}`, origin: origin(server.port), host: 'evil.example' }, body)).status, path).toBe(403);
    }
    const snapshotOf = async () => JSON.parse((await get(server.port, SNAPSHOT_PATH, bearer)).body) as IndexSnapshot;
    expect((await snapshotOf()).groups.flatMap((group) => group.sessions)[0]?.lead).toBeUndefined();
    const res = await post(server.port, leadPath(SID), { authorization: `Bearer ${apiKey}`, origin: origin(server.port) }, '{"on":true}');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    expect((await snapshotOf()).groups.flatMap((group) => group.sessions)[0]?.lead).toEqual({ workers: [], marked: true, trusted: true });
  });
});

describe('the diagnostics log (W165)', () => {
  it('writes when a session enters Needs you, on its own timer, and stops writing on close()', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pitwall-test-diag-server-'));
    try {
      const file = join(home, DIAGNOSTICS_LOG_NAME);
      const needing = withSession('2026-10-16T00:00:00.000Z');
      needing.groups[0]!.sessions[0]!.needsYou = { reason: 'asked' };
      const indexer = fakeIndexer(needing);
      const server = await startServerWithInternals(
        { indexer, token: TOKEN, webRoot, port: 0, diagnostics: new DiagnosticsLog({ home }) },
        { diagnosticsIntervalMs: 10, readDerived: noDerived, readReport: noReport },
      );
      running.push(server);
      await waitFor(() => readDiagnosticsLog(file).some((line) => line.kind === 'enter'));
      expect(readDiagnosticsLog(file)).toMatchObject([{ kind: 'start' }, { kind: 'enter', sessionId: '99999999-9999-4999-8999-999999999999', own: 'asked', won: 'own' }]);
      await server.close();
      indexer.push(withSession('2026-10-16T00:01:00.000Z'));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(readDiagnosticsLog(file).map((line) => line.kind)).toEqual(['start', 'enter']);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

// A pitwall link opened in a new tab (W175, D7, linkCodes.ts): the page gets a one-time code only when a
// browser navigates to it, and a signed-in socket redeems its hash once.
describe('link codes', () => {
  const NAVIGATION = { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' };
  const TAG_PAGE = '<!doctype html><meta name="pitwall-link" content=""><title>pitwall</title>';

  async function startWithTag(): Promise<RunningServer> {
    const root = join(tmp, 'web-with-tag');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'index.html'), TAG_PAGE);
    return start(fakeIndexer(), { webRoot: root }, { peerCheck: async () => true });
  }

  const codeIn = (body: string) => /name="pitwall-link" content="([^"]*)"/.exec(body)?.[1] ?? '';

  /** Sends link-confirm on a signed-in socket and returns the server's reply. */
  async function confirm(client: Client, hash: string): Promise<ServerMessage> {
    client.ws.send(JSON.stringify({ type: 'link-confirm', hash }));
    for (;;) {
      const message = await client.nextMessage();
      if (message.type === 'link-confirmed' || message.type === 'link-denied') return message;
    }
  }

  it('puts a fresh code in the page for a navigation, and none for a fetch, a frame or a client with no fetch metadata', async () => {
    const server = await startWithTag();

    const first = codeIn((await get(server.port, '/', NAVIGATION)).body);
    const second = codeIn((await get(server.port, '/', NAVIGATION)).body);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);

    expect(codeIn((await get(server.port, '/', { 'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors' })).body)).toBe('');
    expect(codeIn((await get(server.port, '/', { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate' })).body)).toBe('');
    expect(codeIn((await get(server.port, '/')).body)).toBe('');
    expect(codeIn((await get(server.port, '/', NAVIGATION, 'HEAD')).body)).toBe('');
  });

  it('gives no code, and the sign-in page as before, when the check says the client is not this user’s', async () => {
    const root = join(tmp, 'web-with-tag-refused');
    await mkdir(root, { recursive: true });
    await writeFile(join(root, 'index.html'), TAG_PAGE);
    const seen: Array<number | undefined> = [];
    const server = await start(fakeIndexer(), { webRoot: root }, { peerCheck: async (socket) => (seen.push(socket.remotePort), false) });
    const res = await get(server.port, '/', NAVIGATION);

    expect(res.status).toBe(200);
    expect(res.body).toContain('name="pitwall-link"');
    expect(codeIn(res.body)).toBe('');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThan(0);
    // A request that isn't a navigation never reaches the check.
    await get(server.port, '/', { 'sec-fetch-dest': 'empty' });
    expect(seen).toHaveLength(1);
  });

  it('gives no code to a navigation a page started, or a prefetch', async () => {
    const server = await startWithTag();
    for (const site of ['same-origin', 'same-site', 'cross-site']) {
      expect(codeIn((await get(server.port, '/', { ...NAVIGATION, 'sec-fetch-site': site })).body)).toBe('');
    }
    expect(codeIn((await get(server.port, '/', { ...NAVIGATION, 'sec-purpose': 'prefetch' })).body)).toBe('');
    expect(codeIn((await get(server.port, '/', { ...NAVIGATION, 'sec-purpose': 'prefetch;prerender' })).body)).toBe('');
    expect(codeIn((await get(server.port, '/', { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' })).body)).toBe('');
    expect(codeIn((await get(server.port, '/', NAVIGATION)).body)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('sends the page uncached, with the opener policy that stops a window opened by another page reading it', async () => {
    const server = await startWithTag();
    const res = await get(server.port, '/', NAVIGATION);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('checks Host before a page is served or a code issued', async () => {
    const server = await startWithTag();
    const res = await get(server.port, '/', { ...NAVIGATION, host: 'localhost' });

    expect(res.status).toBe(403);
    expect(res.body).not.toContain('pitwall-link');
  });

  it('gives a signed-in socket the code for a hash once, then denies it', async () => {
    const server = await startWithTag();
    const code = codeIn((await get(server.port, '/', NAVIGATION)).body);
    const hash = linkCodeHash(code);
    const client = await authedClient(server.port);

    expect(await confirm(client, hash)).toEqual({ type: 'link-confirmed', hash, code, mac: linkConfirmMac(TOKEN, hash, code, `http://127.0.0.1:${server.port}`) });
    expect(await confirm(client, hash)).toEqual({ type: 'link-denied', hash });
  });

  it('denies a hash the server never issued, and a hash that is not one', async () => {
    const server = await startWithTag();
    const client = await authedClient(server.port);
    const stranger = linkCodeHash('a code another process made up');

    expect(await confirm(client, stranger)).toEqual({ type: 'link-denied', hash: stranger });
    client.ws.send(JSON.stringify({ type: 'link-confirm', hash: 'short' }));
    client.ws.send(JSON.stringify({ type: 'link-confirm', hash: stranger, token: TOKEN }));
    client.ws.send('not json');
    // Still working, and still silent about the malformed ones.
    expect(await confirm(client, stranger)).toEqual({ type: 'link-denied', hash: stranger });
    expect(client.messages.filter((message) => message.type === 'link-denied' || message.type === 'link-confirmed')).toEqual([]);
  });

  it('does not redeem for a socket that has not signed in, and closes it as any other message before auth', async () => {
    const server = await startWithTag();
    const code = codeIn((await get(server.port, '/', NAVIGATION)).body);
    const { client } = await challenged(server.port);

    client.ws.send(JSON.stringify({ type: 'link-confirm', hash: linkCodeHash(code) }));
    expect((await client.closed).code).toBe(4401);

    // The code is still there for a tab that has signed in.
    const signedIn = await authedClient(server.port);
    expect((await confirm(signedIn, linkCodeHash(code))).type).toBe('link-confirmed');
  });

  it('lets only one of two tabs that ask at once have the code', async () => {
    const server = await startWithTag();
    const code = codeIn((await get(server.port, '/', NAVIGATION)).body);
    const hash = linkCodeHash(code);
    const [a, b] = await Promise.all([authedClient(server.port), authedClient(server.port)]);

    const replies = await Promise.all([confirm(a, hash), confirm(b, hash)]);

    expect(replies.map((reply) => reply.type).sort()).toEqual(['link-confirmed', 'link-denied']);
  });

  it('denies a socket that asks too often', async () => {
    const server = await startWithTag();
    const code = codeIn((await get(server.port, '/', NAVIGATION)).body);
    const client = await authedClient(server.port);

    for (let i = 0; i < 10; i += 1) await confirm(client, linkCodeHash(`nothing-${i}`));
    expect((await confirm(client, linkCodeHash(code))).type).toBe('link-denied');
  });
});
