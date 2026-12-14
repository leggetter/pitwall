// The state hook (W264), plugin/hooks/sessionEvent.mjs: what it sends, run as Claude Code runs it (node with
// the hook's input on stdin), against a made-up pitwall: a listener of the test's own with a fresh server.json
// and hook-token.json naming this process. No real session, no real pitwall.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { postSessionEvent, readHookToken } from '../../plugin/hooks/common.mjs';
import { eventOf } from '../../plugin/hooks/sessionEvent.mjs';

const SCRIPT = fileURLToPath(new URL('../../plugin/hooks/sessionEvent.mjs', import.meta.url));
const SESSION = '0f0e0d0c-0b0a-4000-8000-000000000264';
const TOKEN = 'h'.repeat(43);

interface Seen {
  path: string | undefined;
  method: string | undefined;
  authorization: string | undefined;
  origin: string | undefined;
  body: unknown;
}

let tmp: string;
let home: string;
let server: Server;
let url: string;
let seen: Seen[] = [];
/** How the listener answers: a status, or 'hang' to never answer. */
let answer: number | 'hang' = 204;

function writeHome(dir: string, files: { server?: unknown; token?: unknown; tokenMode?: number }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (files.server !== undefined) {
    writeFileSync(path.join(dir, 'server.json'), JSON.stringify(files.server), { mode: 0o600 });
    chmodSync(path.join(dir, 'server.json'), 0o600);
  }
  if (files.token !== undefined) {
    writeFileSync(path.join(dir, 'hook-token.json'), JSON.stringify(files.token), { mode: 0o600 });
    chmodSync(path.join(dir, 'hook-token.json'), files.tokenMode ?? 0o600);
  }
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'pitwall-test-event-'));
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
    req.on('end', () => {
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      seen.push({ path: req.url, method: req.method, authorization: req.headers.authorization, origin: req.headers.origin, body });
      if (answer !== 'hang') res.writeHead(answer).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  home = path.join(tmp, 'home');
  writeHome(home, { server: { v: 1, url, pid: process.pid }, token: { v: 1, url, token: TOKEN } });
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  seen = [];
  answer = 204;
});

/** Runs the hook as Claude Code does, without blocking this process, so the listener above can answer. */
function run(input: Record<string, unknown> | string, env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string; ms: number }> {
  const started = Date.now();
  const child = spawn(process.execPath, [SCRIPT], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, stdout, stderr, ms: Date.now() - started })));
}

const input = (event: string, extra: Record<string, unknown> = {}) => ({
  session_id: SESSION,
  transcript_path: '/made/up.jsonl',
  cwd: '/made/up',
  hook_event_name: event,
  ...extra,
});

describe('what it sends', () => {
  it('posts only the session id, the event, a Notification’s type and the time, with the hook token and no Origin', async () => {
    const before = Date.now();
    const result = await run(input('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', title: 'secret title' }), { PITWALL_HOME: home });
    expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.path).toBe('/hooks/event');
    expect(request?.method).toBe('POST');
    expect(request?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request?.origin).toBeUndefined();
    const body = request?.body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['at', 'event', 'notification_type', 'session_id']);
    expect(body).toMatchObject({ session_id: SESSION, event: 'Notification', notification_type: 'permission_prompt' });
    expect(body.at).toBeGreaterThanOrEqual(before);
  });

  it('never sends the prompt, the tool’s input or output, or the last reply', async () => {
    await run(input('UserPromptSubmit', { prompt: 'PROMPT-TEXT' }), { PITWALL_HOME: home });
    await run(input('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'TOOL-INPUT' }, tool_response: { stdout: 'TOOL-OUTPUT' } }), { PITWALL_HOME: home });
    await run(input('Stop', { last_assistant_message: 'LAST-REPLY', stop_hook_active: false }), { PITWALL_HOME: home });
    expect(seen.map((s) => (s.body as Record<string, unknown>).event)).toEqual(['UserPromptSubmit', 'PostToolUse', 'Stop']);
    const all = JSON.stringify(seen);
    for (const secret of ['PROMPT-TEXT', 'TOOL-INPUT', 'TOOL-OUTPUT', 'LAST-REPLY', 'Bash', '/made/up']) expect(all).not.toContain(secret);
    for (const s of seen) expect(Object.keys(s.body as object).sort()).toEqual(['at', 'event', 'session_id']);
  });

  it('sends nothing for another event, another Notification type, an odd session id or input that isn’t JSON', async () => {
    for (const bad of [
      input('PreToolUse'),
      input('PermissionRequest'),
      input('Notification', { notification_type: 'auth_success' }),
      input('Notification'),
      { ...input('Stop'), session_id: '../../etc' },
      { ...input('Stop'), session_id: SESSION.toUpperCase() },
      'not json',
      '',
    ]) {
      expect(await run(bad, { PITWALL_HOME: home })).toMatchObject({ status: 0, stdout: '', stderr: '' });
    }
    expect(seen).toEqual([]);
  });

  it('eventOf() reads only those fields', () => {
    expect(eventOf(JSON.stringify(input('Stop', { last_assistant_message: 'x' })))).toEqual({ sessionId: SESSION, event: 'Stop' });
    expect(eventOf(JSON.stringify(input('Notification', { notification_type: 'idle_prompt' })))).toEqual({ sessionId: SESSION, event: 'Notification', notificationType: 'idle_prompt' });
    expect(eventOf(JSON.stringify(input('Notification', { notification_type: 'elicitation_dialog' })))?.notificationType).toBe('elicitation_dialog');
    expect(eventOf('[]')).toBeUndefined();
  });
});

describe('failing soft', () => {
  it('exits 0 and prints nothing while pitwall isn’t running: no server.json', async () => {
    const empty = path.join(tmp, 'empty');
    writeHome(empty, {});
    expect(await run(input('Stop'), { PITWALL_HOME: empty })).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(seen).toEqual([]);
  });

  it('exits 0 and prints nothing when the port refuses the connection', async () => {
    const closed = createServer();
    closed.listen(0, '127.0.0.1');
    await once(closed, 'listening');
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const gone = path.join(tmp, 'gone');
    writeHome(gone, { server: { v: 1, url: `http://127.0.0.1:${port}`, pid: process.pid }, token: { v: 1, url: `http://127.0.0.1:${port}`, token: TOKEN } });
    expect(await run(input('Stop'), { PITWALL_HOME: gone })).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });

  it('gives up after 2 s on a pitwall that never answers, and prints nothing', async () => {
    answer = 'hang';
    const result = await run(input('Stop'), { PITWALL_HOME: home });
    expect(result).toMatchObject({ status: 0, stdout: '', stderr: '' });
    expect(seen).toHaveLength(1);
    expect(result.ms).toBeLessThan(5000);
  }, 10_000);

  it('exits 0 and prints nothing on a non-2xx answer', async () => {
    answer = 401;
    expect(await run(input('Stop'), { PITWALL_HOME: home })).toMatchObject({ status: 0, stdout: '', stderr: '' });
  });

  it('sends nothing without a token file, with one another user could read, or one for another run’s URL', async () => {
    const cases = [
      { server: { v: 1, url, pid: process.pid } },
      { server: { v: 1, url, pid: process.pid }, token: { v: 1, url, token: TOKEN }, tokenMode: 0o644 },
      { server: { v: 1, url, pid: process.pid }, token: { v: 1, url: 'http://127.0.0.1:1', token: TOKEN } },
      { server: { v: 1, url, pid: process.pid }, token: { v: 1, url, token: 'short' } },
    ];
    let i = 0;
    for (const files of cases) {
      const dir = path.join(tmp, `case-${++i}`);
      writeHome(dir, files);
      expect(await run(input('Stop'), { PITWALL_HOME: dir })).toMatchObject({ status: 0, stdout: '', stderr: '' });
    }
    expect(seen).toEqual([]);
  });

  it('sends nothing when server.json names a process that no longer runs', async () => {
    const status = await postSessionEvent({ sessionId: SESSION, event: 'Stop' }, { PITWALL_HOME: home }, { alive: () => false });
    expect(status).toBeUndefined();
    expect(seen).toEqual([]);
  });

  it('readHookToken() takes only a token naming the server file’s URL', () => {
    expect(readHookToken(path.join(home, 'hook-token.json'), url)).toBe(TOKEN);
    expect(readHookToken(path.join(home, 'hook-token.json'), 'http://127.0.0.1:2')).toBeUndefined();
    expect(readHookToken(path.join(home, 'missing.json'), url)).toBeUndefined();
  });
});

describe('the plugin’s hooks.json', () => {
  it('runs it in the background on the four events, Notification only for the three types, and never on PermissionRequest', async () => {
    const { readFileSync } = await import('node:fs');
    const config = JSON.parse(readFileSync(fileURLToPath(new URL('../../plugin/hooks/hooks.json', import.meta.url)), 'utf8')) as {
      hooks: Record<string, { matcher?: string; hooks: { args?: string[]; async?: boolean; timeout?: number }[] }[]>;
    };
    const uses = (event: string) =>
      (config.hooks[event] ?? []).flatMap((group) => group.hooks.filter((hook) => hook.args?.some((arg) => arg.endsWith('/sessionEvent.mjs'))).map((hook) => ({ ...hook, matcher: group.matcher })));
    for (const event of ['UserPromptSubmit', 'Notification', 'PostToolUse', 'Stop']) {
      const [hook, ...more] = uses(event);
      expect(more).toEqual([]);
      expect(hook?.async).toBe(true);
      expect(hook?.timeout).toBeLessThanOrEqual(5);
    }
    expect(uses('Notification')[0]?.matcher).toBe('permission_prompt|elicitation_dialog|idle_prompt');
    expect(uses('PermissionRequest')).toEqual([]);
    expect(uses('PreToolUse')).toEqual([]);
  });
});
