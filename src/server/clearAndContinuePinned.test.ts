// W238: Clear and continue on a job pinned to a worktree starts a new session in the folder it started in,
// against a fake `claude agents --json`, a fake state.json read and a fake spawn runner. Made-up sessions only;
// nothing runs claude, and no PTY opens on this path.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterAll, describe, expect, it } from 'vitest';
import type { AgentRow, AgentsResult } from '../index/agents.js';
import { parseJobClearState, type JobClearState } from '../index/jobs.js';
import { continuesLine } from '../shared/handoff.js';
import { clearAndContinuePath, type ClearAndContinueResult, type IndexSnapshot, type NewSessionStarted, type SessionSummary } from '../shared/protocol.js';
import type { SpawnOutcome, ValidSpawn } from './actions.js';
import { createClearAndContinue, PIN_CHANGED, PINNED_NO_CLICK, registerClearAndContinue, startInStartFolder, type ClearAndContinue, type ClearJob, type StartInFolderOutcome } from './clearAndContinue.js';
import { LineageStore } from './lineage.js';

const OLD = '44444444-4444-4444-8444-444444444444';
const JOB = 'abcd1234';
const NEW_JOB = 'ef015678';
const KEY = '0123456789abcdef';
const PROMPT = `${continuesLine(OLD)}\nTidy the README.`;
const WORKTREE = '/tmp/pitwall-test-repo/.claude/worktrees/docs-fix';
const STARTED_IN = '/tmp/pitwall-test-start';
const PIN = { path: WORKTREE, startedIn: STARTED_IN };
const JOB_REF: ClearJob = { sessionId: OLD, shortId: JOB, cwd: WORKTREE };
const STARTED: NewSessionStarted = { shortId: NEW_JOB, name: 'pitwall-test-next', cwd: STARTED_IN };

const row = (overrides: Partial<AgentRow> = {}): AgentRow => ({ sessionId: OLD, shortId: JOB, name: 'pitwall-test-job', kind: 'background', cwd: WORKTREE, pid: 4242, state: 'done', status: 'idle', startedAt: '2026-12-12T00:00:00.000Z', ...overrides });

function runnerWith(options: { row?: AgentRow; state?: JobClearState; start?: () => Promise<StartInFolderOutcome> } = {}) {
  const ptys: string[][] = [];
  const starts: Array<{ job: ClearJob; startedIn: string; prompt: string }> = [];
  const state = options.state ?? { replyWait: 'unknown', inFlight: 'none', worktree: PIN };
  const runner = createClearAndContinue({
    spawnPty: (_file, args) => {
      ptys.push(args);
      throw new Error('no PTY in this test');
    },
    token: 't',
    env: {},
    agents: { list: async () => ({ ok: true, rows: [options.row ?? row()] }) as AgentsResult },
    jobState: async () => state,
    startInFolder: async (job, startedIn, prompt) => {
      starts.push({ job, startedIn, prompt });
      return (await options.start?.()) ?? { ok: true, started: STARTED };
    },
    timings: { quietMs: 5, readyMaxMs: 50, pollMs: 2 },
  });
  return { runner, ptys, starts };
}

describe('the runner on a job pinned to a worktree (W238)', () => {
  it('on a click, starts a new session where the job started, with the prompt, and opens no PTY', async () => {
    const r = runnerWith();
    const told: Array<NewSessionStarted | undefined> = [];
    const outcome = await r.runner.run(JOB_REF, PROMPT, { expectPin: PIN, newSession: (started) => told.push(started) });
    expect(outcome).toEqual({ ok: true, started: STARTED });
    expect(r.starts).toEqual([{ job: JOB_REF, startedIn: STARTED_IN, prompt: PROMPT }]);
    expect(told).toEqual([STARTED]);
    expect(r.ptys).toEqual([]);
  });

  // The security review's L1: the click is for what the card showed, so a pin that differs now refuses, either way.
  it('refuses, starting and typing nothing, when the pin isn’t the one the card was drawn from, either way', async () => {
    const cases: Array<[string, ReturnType<typeof runnerWith>, typeof PIN | null]> = [
      ['card unpinned, job pinned now', runnerWith(), null],
      ['card pinned, job unpinned now', runnerWith({ state: { replyWait: 'unknown', inFlight: 'none' } }), PIN],
      ['another worktree', runnerWith(), { ...PIN, path: `${WORKTREE}-2` }],
      ['another start folder', runnerWith(), { ...PIN, startedIn: '/tmp/pitwall-test-other' }],
    ];
    for (const [label, r, expectPin] of cases) {
      const told: unknown[] = [];
      const outcome = await r.runner.run(JOB_REF, PROMPT, { expectPin, newSession: (started) => told.push(started) });
      expect([label, outcome]).toEqual([label, { ok: false, status: 409, error: `${PIN_CHANGED} Nothing was typed.` }]);
      expect([label, r.starts.length, r.ptys.length, told.length]).toEqual([label, 0, 0, 0]);
    }
  });

  // The security review's L2: a start that may have worked settles the hand-off, so a second click can't start another.
  it('tells the click no session but settles it when the start may still have worked, and not when it surely didn’t', async () => {
    const maybe = runnerWith({ start: async () => ({ ok: false, status: 504, error: 'claude --bg timed out. The session may still appear in the list.', mayHaveStarted: true }) });
    const told: unknown[] = [];
    expect(await maybe.runner.run(JOB_REF, PROMPT, { expectPin: PIN, newSession: (started) => told.push(started) })).toEqual({
      ok: false,
      status: 504,
      error: 'claude --bg timed out. The session may still appear in the list. Nothing was typed. pitwall won’t start it again from this card.',
    });
    expect(told).toEqual([undefined]);
    const surely = runnerWith({ start: async () => ({ ok: false, status: 502, error: 'Couldn’t run claude: not found.' }) });
    const none: unknown[] = [];
    expect(await surely.runner.run(JOB_REF, PROMPT, { expectPin: PIN, newSession: (started) => none.push(started) })).toMatchObject({ ok: false, status: 502 });
    expect(none).toEqual([]);
  });

  it('without a click (the automatic continue), refuses and starts nothing', async () => {
    const r = runnerWith();
    expect(await r.runner.run(JOB_REF, PROMPT)).toEqual({ ok: false, status: 409, error: PINNED_NO_CLICK });
    expect(r.starts).toEqual([]);
    expect(r.ptys).toEqual([]);
  });

  it('makes Clear and continue’s own refusals first: working, a task, a dialog, no worker, moved on, a refused prompt', async () => {
    const cases: Array<[string, ReturnType<typeof runnerWith>, string?]> = [
      ['working', runnerWith({ row: row({ state: 'working', status: 'busy' }) })],
      ['a task', runnerWith({ state: { replyWait: 'unknown', inFlight: 'some', worktree: PIN } })],
      ['a dialog', runnerWith({ row: row({ state: 'blocked', status: 'waiting', waitingFor: 'permission' as AgentRow['waitingFor'] }), state: { replyWait: 'dialog', inFlight: 'none', worktree: PIN } })],
      ['no worker', runnerWith({ row: row({ pid: undefined }) })],
      ['moved on', runnerWith({ row: row({ sessionId: '55555555-5555-4555-8555-555555555555' }) })],
      ['a refused prompt', runnerWith(), '/clear'],
    ];
    for (const [label, r, prompt] of cases) {
      const outcome = await r.runner.run(JOB_REF, prompt ?? PROMPT, { newSession: () => undefined });
      expect([label, outcome.ok, outcome.ok ? 0 : outcome.status]).toEqual([label, false, 409]);
      expect([label, r.starts.length, r.ptys.length]).toEqual([label, 0, 0]);
    }
  });

  it('says why the new session didn’t start, and that nothing was typed', async () => {
    const r = runnerWith({ start: async () => ({ ok: false, status: 429, error: 'Too many sessions started.' }) });
    expect(await r.runner.run(JOB_REF, PROMPT, { newSession: () => undefined })).toEqual({ ok: false, status: 429, error: 'Too many sessions started. Nothing was typed.' });
  });

  it('starts one at a time: a second click while the first runs gets 429', async () => {
    let release: () => void = () => undefined;
    const r = runnerWith({ start: () => new Promise((resolve) => (release = () => resolve({ ok: true, started: STARTED }))) });
    const first = r.runner.run(JOB_REF, PROMPT, { newSession: () => undefined });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await r.runner.run(JOB_REF, PROMPT, { newSession: () => undefined });
    expect(second).toMatchObject({ ok: false, status: 429 });
    release();
    expect(await first).toEqual({ ok: true, started: STARTED });
    expect(r.starts).toHaveLength(1);
  });

  it('types into a job that isn’t pinned as before, click or not', async () => {
    const r = runnerWith({ state: { replyWait: 'unknown', inFlight: 'none' } });
    const outcome = await r.runner.run(JOB_REF, PROMPT, { newSession: () => undefined });
    expect(outcome.ok).toBe(false);
    expect(r.ptys).toEqual([['attach', JOB]]);
    expect(r.starts).toEqual([]);
  });
});

describe('the pin from the job’s state.json (W238)', () => {
  it('comes with the clear state from the same read, and only when both paths are absolute and differ', () => {
    const text = (fields: Record<string, unknown>) => JSON.stringify({ sessionId: OLD, ...fields });
    expect(parseJobClearState(text({ cwd: STARTED_IN, worktreePath: WORKTREE }), OLD).worktree).toEqual(PIN);
    expect(parseJobClearState(text({ cwd: STARTED_IN }), OLD).worktree).toBeUndefined();
    expect(parseJobClearState(text({ cwd: STARTED_IN, worktreePath: STARTED_IN }), OLD).worktree).toBeUndefined();
    expect(parseJobClearState(text({ cwd: 'work', worktreePath: WORKTREE }), OLD).worktree).toBeUndefined();
    expect(parseJobClearState('{not json', OLD).worktree).toBeUndefined();
  });
});

describe('startInStartFolder() (W238)', () => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'pitwall-test-w238-')));
  const root = path.join(base, 'root');
  const folder = path.join(root, 'work');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(root, 'a-file'), 'x');
  mkdirSync(path.join(base, 'outside'));
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  function starter(outcome: SpawnOutcome = { status: 201, result: { ok: true, shortId: NEW_JOB, name: 'pitwall-test-next' } }) {
    const spawns: ValidSpawn[] = [];
    const start = startInStartFolder({ spawner: { start: async (spawn) => (spawns.push(spawn), outcome) }, roots: () => [root] });
    return { start, spawns };
  }

  it('starts a background session in the folder, by its real path, with the prompt and nothing else', async () => {
    const s = starter();
    expect(await s.start(JOB_REF, folder, PROMPT)).toEqual({ ok: true, started: { shortId: NEW_JOB, name: 'pitwall-test-next', cwd: folder } });
    expect(s.spawns).toEqual([{ cwd: folder, prompt: PROMPT }]);
  });

  it('refuses a folder that is gone, a file, outside the roots or relative, and starts nothing', async () => {
    for (const where of [path.join(root, 'gone'), path.join(root, 'a-file'), path.join(base, 'outside'), 'work']) {
      const s = starter();
      const outcome = await s.start(JOB_REF, where, PROMPT);
      expect([where, outcome.ok, outcome.ok ? 0 : outcome.status]).toEqual([where, false, 409]);
      expect(s.spawns).toEqual([]);
    }
  });

  it('refuses before its roots are read', async () => {
    const start = startInStartFolder({ spawner: { start: async () => ({ status: 201, result: { ok: true, shortId: NEW_JOB, name: 'x' } }) }, roots: () => undefined });
    expect(await start(JOB_REF, folder, PROMPT)).toMatchObject({ ok: false, status: 409 });
  });

  it('says when a failed start may still have started a session: a timeout, a signal, no id reported', async () => {
    expect(await starter({ status: 504, result: { ok: false, error: 'Timed out.' }, mayHaveStarted: true }).start(JOB_REF, folder, PROMPT)).toEqual({ ok: false, status: 504, error: 'Timed out.', mayHaveStarted: true });
    expect(await starter({ status: 502, result: { ok: false, error: 'No id.' }, mayHaveStarted: true }).start(JOB_REF, folder, PROMPT)).toEqual({ ok: false, status: 502, error: 'No id.', mayHaveStarted: true });
  });

  it('passes on spawn’s limit and failures, and an untrusted folder as a refusal', async () => {
    expect(await starter({ status: 429, result: { ok: false, error: 'Too many.' }, retryAfterSeconds: 3 }).start(JOB_REF, folder, PROMPT)).toEqual({ ok: false, status: 429, error: 'Too many.' });
    expect(await starter({ status: 504, result: { ok: false, error: 'Timed out.' } }).start(JOB_REF, folder, PROMPT)).toEqual({ ok: false, status: 504, error: 'Timed out.' });
    expect(await starter({ status: 422, result: { ok: false, error: 'Not trusted.' } }).start(JOB_REF, folder, PROMPT)).toEqual({ ok: false, status: 409, error: 'Not trusted.' });
  });
});

describe('the route on a job pinned to a worktree (W238)', () => {
  const session: SessionSummary = {
    sessionId: OLD,
    name: 'pitwall-test-job',
    kind: 'background',
    shortId: JOB,
    cwd: WORKTREE,
    worktreePin: PIN,
    alive: true,
    startedAt: '2026-12-12T00:00:00.000Z',
    stale: false,
    finished: false,
    transcript: 'ok',
    spinOff: { kind: 'proposal', key: KEY, folder: WORKTREE, prompt: PROMPT },
  };

  function routes(options: { runner?: ClearAndContinue; card?: SessionSummary } = {}) {
    const snapshot: IndexSnapshot = { generatedAt: '2026-12-12T10:00:00.000Z', roots: ['/tmp'], groups: [{ key: '/tmp', label: 'tmp', kind: 'git', root: '/tmp', sessions: [options.card ?? session] }], source: { ok: true } };
    const settled = new Map<string, string | undefined>();
    const expected: Array<[string, string]> = [];
    let runs = 0;
    const lineage = new LineageStore();
    const app = new Hono();
    registerClearAndContinue(app, {
      snapshots: { latest: () => snapshot },
      // The runner as it answers a pinned job: told the new session inside its hold.
      runner: options.runner ?? {
        run: async (_job, _prompt, how) => {
          runs += 1;
          if (how?.newSession === undefined) return { ok: false, status: 409, error: PINNED_NO_CLICK };
          if (how.expectPin === undefined || how.expectPin?.path !== PIN.path) return { ok: false, status: 409, error: 'not the card’s pin' };
          how.newSession(STARTED);
          return { ok: true, started: STARTED };
        },
        close: async () => {},
      },
      lineage: { expectContinue: (shortId, from) => (expected.push([shortId, from]), lineage.expectContinue(shortId, from)) },
      spinOffs: {
        settle: (sessionId, key, how, started) => void settled.set(`${sessionId}:${key}:${how}`, started?.name),
        isStarted: (sessionId, key) => settled.has(`${sessionId}:${key}:started`),
      },
    });
    const post = async () => {
      const response = await app.request(clearAndContinuePath(OLD), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: KEY }) });
      return { status: response.status, json: (await response.json()) as ClearAndContinueResult };
    };
    return { post, settled, expected, runs: () => runs };
  }

  it('answers with the new session, settles the hand-off as started under its name, and links it in lineage', async () => {
    const r = routes();
    expect(await r.post()).toEqual({ status: 200, json: { ok: true, started: STARTED } });
    expect([...r.settled]).toEqual([[`${OLD}:${KEY}:started`, 'pitwall-test-next']]);
    expect(r.expected).toEqual([[NEW_JOB, OLD]]);
  });

  it('refuses a second click once the hand-off has started, without running anything', async () => {
    const r = routes();
    await r.post();
    expect(await r.post()).toEqual({ status: 409, json: { ok: false, error: 'That hand-off has already been started as a new session.' } });
    expect(r.runs()).toBe(1);
  });

  // The security review's L1: the route passes the snapshot's pin, the one the card was drawn from.
  it('refuses a card drawn without a pin when the job is pinned now, with the real runner, starting nothing', async () => {
    const real = runnerWith();
    const r = routes({ runner: real.runner, card: { ...session, worktreePin: undefined } });
    expect(await r.post()).toEqual({ status: 409, json: { ok: false, error: `${PIN_CHANGED} Nothing was typed.` } });
    expect([real.starts.length, real.ptys.length, r.settled.size]).toEqual([0, 0, 0]);
  });

  // The security review's L2: a `claude --bg` timeout, then a second click, makes one spawn.
  it('after a start that timed out, settles the hand-off with no name and refuses a second click: one spawn', async () => {
    const real = runnerWith({ start: async () => ({ ok: false, status: 504, error: 'claude --bg timed out. The session may still appear in the list.', mayHaveStarted: true }) });
    const r = routes({ runner: real.runner });
    expect((await r.post()).status).toBe(504);
    expect([...r.settled]).toEqual([[`${OLD}:${KEY}:started`, undefined]]);
    expect(r.expected).toEqual([]);
    expect(await r.post()).toEqual({ status: 409, json: { ok: false, error: 'That hand-off has already been started as a new session.' } });
    expect(real.starts).toHaveLength(1);
  });
});
