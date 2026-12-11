// Clear and continue (W168) against a fake PTY and a fake `claude agents --json`: the typing sequence,
// its refusals and its fall-backs, then the routes on a bare Hono app. Made-up sessions only; nothing runs claude.
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AgentRow, AgentsResult } from '../index/agents.js';
import type { ReplyWait } from '../index/jobs.js';
import type { InFlight } from '../shared/handoff.js';
import { clearAndContinuePath, continuedPath, type ClearAndContinueResult, type ContinuedResult, type IndexSnapshot, type SessionSummary, type SpinOff } from '../shared/protocol.js';
import { continuesLine } from '../shared/handoff.js';
import { CLEAR_TIMINGS, createClearAndContinue, EMPTY_INPUT, readTitles, registerClearAndContinue, typedPromptProblem, type ClearAndContinue } from './clearAndContinue.js';
import { AGENT_VIEW_TITLE_MAX, isAgentViewTitle, isWorkingTitle } from '../shared/agentView.js';
import { LineageStore } from './lineage.js';
import type { PtyProcess, PtySpawner } from './pty.js';

const OLD = '44444444-4444-4444-8444-444444444444';
const NEW = '55555555-5555-4555-8555-555555555555';
const JOB = 'abcd1234';
const KEY = '0123456789abcdef';
const FAST = { quietMs: 5, readyMaxMs: 200, enterGapMs: 1, clearMaxMs: 150, pollMs: 2, settleMs: 1, afterPromptMs: 1, emptyWaitMs: 1 };
const PROMPT = `${continuesLine(OLD)}\nTidy the README.\nThen run the tests.`;

class FakePty implements PtyProcess {
  writes: string[] = [];
  killed: Array<string | undefined> = [];
  private data: Array<(d: string) => void> = [];
  private exit: Array<(e: { exitCode: number }) => void> = [];
  onData(l: (d: string) => void) { this.data.push(l); }
  onExit(l: (e: { exitCode: number }) => void) { this.exit.push(l); }
  write(d: string) { this.writes.push(d); this.onWrite?.(d); }
  resize() {}
  kill(signal?: string) { this.killed.push(signal); }
  pause() {}
  resume() {}
  onWrite?: (d: string) => void;
  emit(d: string) { for (const l of this.data) l(d); }
  end() { for (const l of this.exit) l({ exitCode: 0 }); }
}

const row = (overrides: Partial<AgentRow> = {}): AgentRow => ({ sessionId: OLD, shortId: JOB, name: 'pitwall-test-job', kind: 'background', cwd: '/tmp', pid: 4242, state: 'done', status: 'idle', startedAt: '2026-11-18T00:00:00.000Z', ...overrides });

interface Setup {
  runner: ClearAndContinue;
  ptys: FakePty[];
  spawned: Array<{ file: string; args: string[] }>;
  lineage: LineageStore;
  /** What the listing says now. */
  listing: { value: () => AgentsResult };
}

function setup(options: { listing?: () => AgentsResult; bracketed?: boolean; script?: (pty: FakePty) => void; throwOnSpawn?: boolean; replyWait?: { value: () => ReplyWait }; inFlight?: { value: () => InFlight }; timings?: Partial<typeof CLEAR_TIMINGS> } = {}): Setup {
  const ptys: FakePty[] = [];
  const spawned: Array<{ file: string; args: string[] }> = [];
  const listing = { value: options.listing ?? (() => ({ ok: true, rows: [row()] }) as AgentsResult) };
  const spawnPty: PtySpawner = (file, args) => {
    if (options.throwOnSpawn) throw new Error('no pty');
    const pty = new FakePty();
    ptys.push(pty);
    spawned.push({ file, args });
    setTimeout(() => pty.emit(options.bracketed === false ? 'screen' : 'screen\u001b[?2004h'), 1);
    options.script?.(pty);
    return pty;
  };
  const lineage = new LineageStore();
  // W254: never the real jobs folder; 'unknown' unless a test says what the job's state.json says.
  // W232: no task running unless a test says one is.
  const replyWait = options.replyWait ?? { value: (): ReplyWait => 'unknown' };
  const inFlight = options.inFlight ?? { value: (): InFlight => 'none' };
  const runner = createClearAndContinue({ spawnPty, token: 't', env: {}, agents: { list: async () => listing.value() }, lineage, jobState: async () => ({ replyWait: replyWait.value(), inFlight: inFlight.value() }), timings: { ...FAST, ...options.timings } });
  return { runner, ptys, spawned, lineage, listing };
}

/** After `/clear` and Enter are typed, the job lists a new session id. */
function clears(s: { listing: { value: () => AgentsResult } }, pty: FakePty): void {
  pty.onWrite = (d) => {
    if (d === '\r' && pty.writes.length === 3) s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW })] });
  };
}

describe('typedPromptProblem()', () => {
  it('takes plain text and refuses a leading / or !, hidden characters, and blank or oversized text', () => {
    expect(typedPromptProblem(PROMPT)).toBeUndefined();
    expect(typedPromptProblem('/compact')).toMatch(/slash command/);
    expect(typedPromptProblem('  !rm -rf x')).toMatch(/shell line/);
    for (const hidden of ['a​b', 'a‮b', 'a\u001b[201~b', 'a\rb', 'a\u0000b']) expect(typedPromptProblem(hidden)).toMatch(/doesn’t show as itself/);
    expect(typedPromptProblem('  \n ')).toMatch(/empty/);
    expect(typedPromptProblem('Do it.\\')).toMatch(/ends with/);
    expect(typedPromptProblem('Do it.\\ \n')).toMatch(/ends with/);
    expect(typedPromptProblem('Use C:\\dir\\x now.')).toBeUndefined();
    expect(typedPromptProblem('x'.repeat(16_385))).toMatch(/over/);
  });
});

describe('the typing sequence', () => {
  it('types /clear, Enter, waits for the new id, then the bracketed prompt and Enter, and records the clear', async () => {
    const s = setup();
    const outcome = setupRun(s);
    const result = await outcome;
    expect(result).toEqual({ ok: true, sessionId: NEW });
    expect(s.spawned).toEqual([{ file: 'claude', args: ['attach', JOB] }]);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r', `\u001b[200~${PROMPT}\u001b[201~`, '\r']);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
    expect(s.lineage.lines().map((l) => ({ from: l.from, to: l.to, how: l.how, job: l.job }))).toEqual([{ from: OLD, to: NEW, how: 'clear', job: JOB }]);
  });

  function setupRun(s: Setup) {
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    // The fake PTY exists once run() has read the listing; arm the clear then.
    const arm = setInterval(() => {
      if (s.ptys[0] !== undefined) {
        clears(s, s.ptys[0]);
        clearInterval(arm);
      }
    }, 0);
    return run.finally(() => clearInterval(arm));
  }

  it('times out waiting for a new session id: a clear error, no prompt typed, the PTY closed', async () => {
    const s = setup();
    const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    expect(result).toMatchObject({ ok: false, status: 504 });
    expect((result as { error: string }).error).toMatch(/prompt was not typed/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r']);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
    expect(s.lineage.lines()).toEqual([]);
  });

  it('stops without the prompt when the job disappears from the list after /clear', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d === '\r') s.listing.value = () => ({ ok: true, rows: [] });
      };
      clearInterval(arm);
    }, 0);
    const result = await run;
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toMatch(/disappeared/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r']);
  });

  it('does not take a row with no worker as the new session', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d === '\r') s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW, pid: undefined })] });
      };
      clearInterval(arm);
    }, 0);
    expect(await run).toMatchObject({ ok: false, status: 504 });
  });

  it('types nothing when the prompt is refused, before any PTY opens', async () => {
    const s = setup();
    const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, '/clear everything');
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(s.ptys).toEqual([]);
  });

  it('types nothing when the terminal never turns on bracketed paste', async () => {
    const s = setup({ bracketed: false });
    const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(s.ptys[0]!.writes).toEqual([]);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
  });

  it('does not attach to a job that has no worker, is working or blocked, or has moved on', async () => {
    for (const [overrides, pattern] of [
      [{ pid: undefined }, /restart/],
      [{ state: 'working' }, /still working/],
      [{ state: 'blocked' }, /couldn’t confirm/],
      [{ state: 'blocked', status: 'waiting', waitingFor: 'permission prompt' }, /prompt or dialog/],
      [{ state: 'blocked', status: 'busy' }, /still running a task/],
      [{ sessionId: NEW }, /moved on/],
      [{ state: undefined }, /no state/],
      [{ state: 'failed' }, /not idle/],
      [{ status: 'busy' }, /not idle/],
      [{ status: undefined }, /no status/],
    ] as const) {
      const s = setup({ listing: () => ({ ok: true, rows: [row(overrides)] }) });
      const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(pattern);
      expect(s.ptys).toEqual([]);
    }
  });

  // W232's review: Claude Code lists a job whose turn ended as done and idle while a Monitor still runs, and the
  // Monitor can start a turn while pitwall types, so its state.json must say nothing is in flight.
  describe('a done and idle job with a task in flight (W232)', () => {
    it('refuses before any key when state.json says a task runs or is queued', async () => {
      const s = setup({ inFlight: { value: () => 'some' } });
      const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/still runs a task.*Nothing was typed/);
      expect(s.ptys).toEqual([]);
    });

    it('refuses before any key when state.json is unreadable, or its read fails', async () => {
      for (const value of [(): InFlight => 'unknown', (): InFlight => { throw new Error('EACCES'); }]) {
        const s = setup({ inFlight: { value } });
        const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
        expect(result).toMatchObject({ ok: false, status: 409 });
        expect((result as { error: string }).error).toMatch(/couldn’t confirm.*no task is running.*Nothing was typed/);
        expect(s.ptys).toEqual([]);
      }
    });

    it('types no Enter when a task starts between /clear and its Enter', async () => {
      const tasks = { value: (): InFlight => 'none' };
      const s = setup({ inFlight: tasks });
      const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      const arm = setInterval(() => {
        const pty = s.ptys[0];
        if (pty === undefined) return;
        pty.onWrite = (d) => {
          if (d === '/clear') tasks.value = () => 'some';
        };
        clearInterval(arm);
      }, 0);
      const result = await run;
      expect(result).toMatchObject({ ok: false, status: 409, typed: true });
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    });
  });

  // W262: a job whose turn ended with only Monitors running is listed done (or blocked on its reply) and busy;
  // the Monitor keeps running across the /clear, and the per-key checks stop at a turn its event starts.
  describe('a job whose only running tasks are Monitors (W262)', () => {
    const monitorJob = (overrides: Partial<AgentRow> = {}) => row({ state: 'done', status: 'busy', ...overrides });
    /** Runs with `onKey` called for each key written, and the job's new session listed after /clear's Enter. */
    const runWith = (s: Setup, onKey: (d: string, pty: FakePty) => void = () => {}, next = (): AgentRow => monitorJob({ sessionId: NEW })) => {
      const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      const arm = setInterval(() => {
        const pty = s.ptys[0];
        if (pty === undefined) return;
        pty.onWrite = (d) => {
          onKey(d, pty);
          if (d === '\r' && pty.writes.length === 3) s.listing.value = () => ({ ok: true, rows: [next()] });
        };
        clearInterval(arm);
      }, 0);
      return run.finally(() => clearInterval(arm));
    };

    it('types /clear and the prompt into a job done and busy with only Monitors running', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [monitorJob()] }), inFlight: { value: () => 'monitors' } });
      expect(await runWith(s)).toEqual({ ok: true, sessionId: NEW });
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r', `\u001b[200~${PROMPT}\u001b[201~`, '\r']);
    });

    it('types into a job blocked on its reply and busy with only Monitors running', async () => {
      const blocked = (overrides: Partial<AgentRow> = {}) => row({ state: 'blocked', status: 'busy', ...overrides });
      const s = setup({ listing: () => ({ ok: true, rows: [blocked()] }), replyWait: { value: () => 'reply' }, inFlight: { value: () => 'monitors' } });
      expect(await runWith(s, () => {}, () => blocked({ sessionId: NEW }))).toEqual({ ok: true, sessionId: NEW });
    });

    it('refuses before any key for a Monitor beside another task, a queued prompt, or a listing that says working', async () => {
      for (const [listed, inFlight] of [[monitorJob(), 'some'], [monitorJob({ state: 'working' }), 'monitors'], [monitorJob(), 'unknown']] as const) {
        const s = setup({ listing: () => ({ ok: true, rows: [listed] }), inFlight: { value: () => inFlight } });
        const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
        expect(result).toMatchObject({ ok: false, status: 409 });
        expect((result as { error: string }).error).toMatch(/Nothing was typed/);
        expect(s.ptys).toEqual([]);
      }
    });

    it('stops after the Ctrl+C, with the interrupted-turn wording, when a Monitor event starts a turn then', async () => {
      const tasks = { value: (): InFlight => 'monitors' };
      const s = setup({ listing: () => ({ ok: true, rows: [monitorJob()] }), inFlight: tasks });
      const result = await runWith(s, (d) => {
        if (d === EMPTY_INPUT) tasks.value = () => 'monitor-turn';
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/still working.*interrupted a turn/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    });

    it('gives the interrupted-turn wording too when only the listing has caught up with the turn', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [monitorJob()] }), inFlight: { value: () => 'monitors' } });
      const result = await runWith(s, (d) => {
        if (d === EMPTY_INPUT) s.listing.value = () => ({ ok: true, rows: [monitorJob({ state: 'working' })] });
      });
      expect((result as { error: string }).error).toMatch(/still runs a task.*interrupted a turn/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    });

    it('types no Enter when a Monitor event starts a turn between /clear and its Enter', async () => {
      const tasks = { value: (): InFlight => 'monitors' };
      const s = setup({ listing: () => ({ ok: true, rows: [monitorJob()] }), inFlight: tasks });
      const result = await runWith(s, (d) => {
        if (d === '/clear') tasks.value = () => 'monitor-turn';
      });
      expect(result).toMatchObject({ ok: false, status: 409, typed: true });
      expect((result as { error: string }).error).toMatch(/“\/clear” was typed but not run/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    });

    it('stops while the PTY shows a working spinner title from a Monitor event, and types nothing more', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [monitorJob()] }), inFlight: { value: () => 'monitors' }});
      const result = await runWith(s, (d, pty) => {
        if (d === EMPTY_INPUT) setTimeout(() => pty.emit('\u001b]0;◐ pitwall-test-job\u0007'), 0);
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/interrupted a turn/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    });
  });

  describe('a job blocked on its reply (W254)', () => {
    const blockedOnReply = (overrides: Partial<AgentRow> = {}) => row({ state: 'blocked', status: 'idle', ...overrides });

    it('types /clear and the prompt when the listing and state.json both say it waits on its reply', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply()] }), replyWait: { value: () => 'reply' } });
      const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      const arm = setInterval(() => {
        const pty = s.ptys[0];
        if (pty === undefined) return;
        // After /clear the job's new session ends no turn yet, so it's listed done and idle.
        pty.onWrite = (d) => {
          if (d === '\r' && pty.writes.length === 3) s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW })] });
        };
        clearInterval(arm);
      }, 0);
      const result = await run;
      expect(result).toEqual({ ok: true, sessionId: NEW });
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r', `\u001b[200~${PROMPT}\u001b[201~`, '\r']);
    });

    it('also takes a new session that is itself blocked on its reply', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply()] }), replyWait: { value: () => 'reply' } });
      const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      const arm = setInterval(() => {
        const pty = s.ptys[0];
        if (pty === undefined) return;
        pty.onWrite = (d) => {
          if (d === '\r' && pty.writes.length === 3) s.listing.value = () => ({ ok: true, rows: [blockedOnReply({ sessionId: NEW })] });
        };
        clearInterval(arm);
      }, 0);
      expect(await run).toEqual({ ok: true, sessionId: NEW });
    });

    it('refuses before any key when state.json says it is at a permission prompt', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply()] }), replyWait: { value: () => 'dialog' } });
      const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/prompt or dialog.*Nothing was typed/);
      expect(s.ptys).toEqual([]);
    });

    it('refuses before any key when the listing says it waits on a permission prompt, whatever state.json says', async () => {
      const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply({ status: 'waiting', waitingFor: 'permission prompt' })] }), replyWait: { value: () => 'reply' } });
      const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect(s.ptys).toEqual([]);
    });

    it('refuses before any key when state.json is unreadable, or its read fails', async () => {
      for (const value of [(): ReplyWait => 'unknown', (): ReplyWait => { throw new Error('EACCES'); }]) {
        const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply()] }), replyWait: { value } });
        const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
        expect(result).toMatchObject({ ok: false, status: 409 });
        expect((result as { error: string }).error).toMatch(/couldn’t confirm.*Nothing was typed/);
        expect(s.ptys).toEqual([]);
      }
    });

    it('types no Enter when it turns into a dialog between /clear and its Enter', async () => {
      const wait = { value: (): ReplyWait => 'reply' };
      const s = setup({ listing: () => ({ ok: true, rows: [blockedOnReply()] }), replyWait: wait });
      const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
      const arm = setInterval(() => {
        const pty = s.ptys[0];
        if (pty === undefined) return;
        pty.onWrite = (d) => {
          if (d === '/clear') wait.value = () => 'dialog';
        };
        clearInterval(arm);
      }, 0);
      const result = await run;
      expect(result).toMatchObject({ ok: false, status: 409, typed: true });
      expect((result as { error: string }).error).toMatch(/prompt or dialog/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    });
  });

  it('types no Enter when the job turns blocked after /clear is typed and before its Enter', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d === '/clear') s.listing.value = () => ({ ok: true, rows: [row({ state: 'blocked', status: 'waiting' })] });
      };
      clearInterval(arm);
    }, 0);
    const result = await run;
    expect(result).toMatchObject({ ok: false, status: 409, typed: true });
    expect((result as { error: string }).error).toMatch(/waiting for you/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
  });

  it('types no /clear when the job turns blocked after the listing and before the keystrokes', async () => {
    let reads = 0;
    const s = setup({ listing: () => ({ ok: true, rows: [row(++reads > 1 ? { state: 'blocked', status: 'waiting' } : {})] }) as AgentsResult });
    const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(s.ptys[0]!.writes).toEqual([]);
  });

  it('types no paste and no Enter when the job turns blocked after the new id appears', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d !== '\r') return;
        let reads = 0;
        s.listing.value = () => ({ ok: true, rows: [row(++reads > 1 ? { sessionId: NEW, state: 'blocked', status: 'waiting' } : { sessionId: NEW })] });
      };
      clearInterval(arm);
    }, 0);
    const result = await run;
    expect(result).toMatchObject({ ok: false, status: 409, typed: true });
    expect((result as { error: string }).error).toMatch(/prompt was not typed/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r']);
  });

  it('does not send the prompt’s Enter when the job turns blocked after the paste', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d === '\r' && pty.writes.length === 3) s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW })] });
        if (d.startsWith('\u001b[200~')) s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW, state: 'blocked', status: 'waiting' })] });
      };
      clearInterval(arm);
    }, 0);
    const result = await run;
    expect(result).toMatchObject({ ok: false, status: 409, typed: true });
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r', `\u001b[200~${PROMPT}\u001b[201~`]);
  });

  it('close() stops a run in flight: nothing further is typed and the PTY is killed', async () => {
    const s = setup();
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        if (d === '/clear') void s.runner.close();
      };
      clearInterval(arm);
    }, 0);
    const result = await run;
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toMatch(/closing/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
    expect(await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT)).toMatchObject({ ok: false, status: 409 });
  });

  it('says so when the job is not listed, or claude agents fails, or the PTY will not start', async () => {
    const gone = setup({ listing: () => ({ ok: true, rows: [] }) });
    expect(await gone.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT)).toMatchObject({ ok: false, status: 409 });
    const broken = setup({ listing: () => ({ ok: false, error: 'x' }) as AgentsResult });
    expect(await broken.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT)).toMatchObject({ ok: false, status: 502 });
    const noPty = setup({ throwOnSpawn: true });
    expect(await noPty.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT)).toMatchObject({ ok: false, status: 502 });
  });

  it('stops when attach ends on its own before it can type', async () => {
    const s = setup({ script: (pty) => setTimeout(() => pty.end(), 0) });
    const result = await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(s.ptys[0]!.writes).toEqual([]);
  });

  it('runs one at a time', async () => {
    const s = setup();
    const first = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    expect(await s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT)).toMatchObject({ ok: false, status: 429 });
    await first;
  });

  it('keeps the defaults spike 014 measured, with room', () => {
    expect(CLEAR_TIMINGS).toMatchObject({ quietMs: 1000, enterGapMs: 300, clearMaxMs: 30_000 });
  });
});

/**
 * The job's one input box as W260's spike saw it on Claude Code 2.1.345: text and pastes add to it, one
 * Ctrl+C empties all of it, Enter sends it as one line. `sent` is what the job would have received.
 */
class InputBox {
  text: string;
  sent: string[] = [];
  constructor(draft = '') {
    this.text = draft;
  }
  key(d: string): void {
    if (d === EMPTY_INPUT) this.text = '';
    else if (d === '\r') {
      this.sent.push(this.text);
      this.text = '';
    } else this.text += d.replace('\u001b[200~', '').replace('\u001b[201~', '');
  }
}

describe('emptying the input box first (W260)', () => {
  /** Runs a Clear and continue on a job whose input box holds `draft`; `after` reacts to each write too. */
  async function withDraft(draft: string, options: Parameters<typeof setup>[0] = {}, after?: (d: string, pty: FakePty, s: Setup) => void) {
    const s = setup(options);
    const box = new InputBox(draft);
    const times: number[] = [];
    const run = s.runner.run({ sessionId: OLD, shortId: JOB, cwd: '/tmp' }, PROMPT);
    const arm = setInterval(() => {
      const pty = s.ptys[0];
      if (pty === undefined) return;
      pty.onWrite = (d) => {
        times.push(Date.now());
        box.key(d);
        if (d === '\r' && box.sent.length === 1 && box.sent[0] === '/clear') s.listing.value = () => ({ ok: true, rows: [row({ sessionId: NEW })] });
        after?.(d, pty, s);
      };
      clearInterval(arm);
    }, 0);
    const result = await run.finally(() => clearInterval(arm));
    return { s, box, times, result };
  }

  it('empties a one-line draft, so the job gets /clear alone and then the prompt', async () => {
    const { s, box, result } = await withDraft('half a thought');
    expect(result).toEqual({ ok: true, sessionId: NEW });
    expect(box.sent).toEqual(['/clear', PROMPT]);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r', `\u001b[200~${PROMPT}\u001b[201~`, '\r']);
  });

  it('empties a multi-line draft with the same one Ctrl+C', async () => {
    const { box, result } = await withDraft('line one\nline two\nline three');
    expect(result).toEqual({ ok: true, sessionId: NEW });
    expect(box.sent).toEqual(['/clear', PROMPT]);
  });

  it('presses Ctrl+C once on an empty prompt too, never twice (a second detaches)', async () => {
    const { s, box, result } = await withDraft('');
    expect(result).toEqual({ ok: true, sessionId: NEW });
    expect(box.sent).toEqual(['/clear', PROMPT]);
    expect(s.ptys[0]!.writes.filter((d) => d.includes(EMPTY_INPUT))).toEqual([EMPTY_INPUT]);
  });

  it('waits emptyWaitMs after the Ctrl+C before typing /clear', async () => {
    const { s, times, result } = await withDraft('draft', { timings: { emptyWaitMs: 60 } });
    expect(result).toEqual({ ok: true, sessionId: NEW });
    expect(s.ptys[0]!.writes.slice(0, 2)).toEqual([EMPTY_INPUT, '/clear']);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(55);
  });

  it('keeps a default wait past the double Ctrl+C and double Esc windows the spike measured (under 1 s)', () => {
    expect(CLEAR_TIMINGS.emptyWaitMs).toBeGreaterThanOrEqual(1000);
  });

  it('types no /clear when the job starts working during the wait, and says only Ctrl+C went in', async () => {
    const { s, result } = await withDraft('draft', {}, (d, _pty, setupNow) => {
      if (d === EMPTY_INPUT) setupNow.listing.value = () => ({ ok: true, rows: [row({ state: 'working', status: 'busy' })] });
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(result).not.toHaveProperty('typed');
    expect((result as { error: string }).error).toMatch(/still working.*Ctrl\+C may have interrupted a turn that had just started.*Ctrl\+C and typed nothing else/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    expect(s.ptys[0]!.killed.length).toBeGreaterThan(0);
  });

  it('types no /clear when its terminal shows the agent view after the Ctrl+C', async () => {
    const { s, box, result } = await withDraft('draft', {}, (d, pty) => {
      // Another client's Ctrl+C just before pitwall's: the pair detaches pitwall's client (W260's spike).
      if (d === EMPTY_INPUT) pty.emit('\u001b]0;\u0007\u001b]0;claude agents\u0007');
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(result).not.toHaveProperty('typed');
    expect((result as { error: string }).error).toMatch(/list of sessions.*Ctrl\+C and typed nothing else/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    expect(box.sent).toEqual([]);
  });

  it('types nothing at all when the agent view already shows, its title split across two chunks', async () => {
    const { s, result } = await withDraft('draft', {
      script: (pty) => {
        setTimeout(() => pty.emit('\u001b]0;42 awaiting in'), 2);
        setTimeout(() => pty.emit('put · claude agents\u001b\\'), 3);
      },
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toMatch(/list of sessions.*Nothing was typed/);
    expect(s.ptys[0]!.writes).toEqual([]);
  });

  it('types no Enter when the agent view shows after /clear is typed', async () => {
    const { s, result } = await withDraft('', {}, (d, pty) => {
      if (d === '/clear') pty.emit('\u001b]2;claude agents\u0007');
    });
    expect(result).toMatchObject({ ok: false, status: 409, typed: true });
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
  });

  it('types no /clear when attach ends after the Ctrl+C', async () => {
    const { s, result } = await withDraft('draft', {}, (d, pty) => {
      if (d === EMPTY_INPUT) pty.end();
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toMatch(/ended.*Ctrl\+C and typed nothing else/);
    expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
  });

  describe('the checks in the same tick as each write (W260’s review)', () => {
    it('waits for quiet again when output arrives during the re-check before the Ctrl+C, and reads the job again', async () => {
      let reads = 0;
      let emittedAt = 0;
      const ptys: FakePty[] = [];
      const { s, times, result } = await withDraft('draft', {
        timings: { quietMs: 40 },
        script: (pty) => ptys.push(pty),
        listing: () => {
          reads += 1;
          // The second read is the re-check before the Ctrl+C: a turn's first paint lands during it.
          if (reads === 2) {
            emittedAt = Date.now();
            ptys[0]!.emit('\u001b[2K✻ Thinking…');
          }
          return { ok: true, rows: [row()] } as AgentsResult;
        },
      });
      expect(result).toEqual({ ok: true, sessionId: NEW });
      expect(s.ptys[0]!.writes[0]).toBe(EMPTY_INPUT);
      expect(times[0]! - emittedAt).toBeGreaterThanOrEqual(35);
      // Read once at the start, once when the output came, and again once it was quiet, before the Ctrl+C.
      expect(reads).toBeGreaterThanOrEqual(3);
    });

    it('refuses before the Ctrl+C when the job’s title is a working spinner, and types nothing', async () => {
      const { s, result } = await withDraft('draft', { script: (pty) => setTimeout(() => pty.emit('\u001b]0;◐ pitwall-test-job\u0007'), 2) });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/title says it is working \(◐\).*Nothing was typed/);
      expect(s.ptys[0]!.writes).toEqual([]);
    });

    it('types no /clear when a spinner title shows after the Ctrl+C, and says the Ctrl+C may have interrupted a turn', async () => {
      const { s, result } = await withDraft('draft', {}, (d, pty) => {
        if (d === EMPTY_INPUT) pty.emit('\u001b]0;◑ pitwall-test-job\u001b\\');
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect(result).not.toHaveProperty('typed');
      expect((result as { error: string }).error).toMatch(/working \(◑\).*interrupted a turn that had just started.*Ctrl\+C and typed nothing else/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    });

    it('types on when the title is the idle mark ✳', async () => {
      const { result } = await withDraft('draft', { script: (pty) => setTimeout(() => pty.emit('\u001b]0;✳ pitwall-test-job\u0007'), 2) });
      expect(result).toEqual({ ok: true, sessionId: NEW });
    });
  });

  describe('leaving the job’s screen after ready (W260’s review)', () => {
    it('types no /clear when the alternate screen ends after the Ctrl+C, with no title', async () => {
      const { s, box, result } = await withDraft('draft', {}, (d, pty) => {
        if (d === EMPTY_INPUT) pty.emit('\u001b[?1049l');
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect(result).not.toHaveProperty('typed');
      expect((result as { error: string }).error).toMatch(/left the job’s screen.*Ctrl\+C and typed nothing else/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
      expect(box.sent).toEqual([]);
    });

    it('types no /clear when the detach marker arrives split across two chunks', async () => {
      const { s, result } = await withDraft('draft', {}, (d, pty) => {
        if (d === EMPTY_INPUT) {
          pty.emit('Detached\u001b_cc-det');
          pty.emit('ach-msg;still running\u001b\\');
        }
      });
      expect(result).toMatchObject({ ok: false, status: 409 });
      expect((result as { error: string }).error).toMatch(/left the job’s screen/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT]);
    });

    it('types no Enter after /clear when the screen is left, and doesn’t say /clear went into the job', async () => {
      // As in the home-folder fallback: a detach there shows a folder-trust prompt and sets no title.
      const { s, result } = await withDraft('', {}, (d, pty) => {
        if (d === '/clear') pty.emit('\u001b[?1049l');
      });
      expect(result).toMatchObject({ ok: false, status: 409, typed: true });
      expect((result as { error: string }).error).toMatch(/maybe into that screen and not the job/);
      expect((result as { error: string }).error).not.toMatch(/was typed but not run/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear']);
    });

    it('types no prompt when the screen is left while waiting for the new session id', async () => {
      const { s, result } = await withDraft('', {}, (d, pty) => {
        if (d === '\r') pty.emit('\u001b[?1049l');
      });
      expect(result).toMatchObject({ ok: false, status: 409, typed: true });
      expect((result as { error: string }).error).toMatch(/after \/clear and Enter were typed.*Check whether \/clear ran/);
      expect(s.ptys[0]!.writes).toEqual([EMPTY_INPUT, '/clear', '\r']);
    });

    it('ignores the alternate screen ending before the job is ready', async () => {
      const { result } = await withDraft('draft', { script: (pty) => setTimeout(() => pty.emit('\u001b[?1049l\u001b[?1049h'), 2) });
      expect(result).toEqual({ ok: true, sessionId: NEW });
    });
  });

  it('types neither Ctrl+C nor /clear when the job turns to a dialog before the Ctrl+C', async () => {
    let reads = 0;
    const { s, result } = await withDraft('draft', { listing: () => ({ ok: true, rows: [row(++reads > 1 ? { state: 'blocked', status: 'waiting', waitingFor: 'approve Bash' } : {})] }) as AgentsResult });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(s.ptys[0]!.writes).toEqual([]);
  });
});

describe('readTitles()', () => {
  it('reads OSC 0 and 2 titles ended by BEL or ST, and carries an unfinished one to the next chunk', () => {
    expect(readTitles('', 'a\u001b]0;one\u0007b\u001b]2;two\u001b\\c')).toEqual({ titles: ['one', 'two'], carry: '' });
    const first = readTitles('', 'screen\u001b]0;claude ag');
    expect(first).toEqual({ titles: [], carry: '\u001b]0;claude ag' });
    expect(readTitles(first.carry, 'ents\u0007more')).toEqual({ titles: ['claude agents'], carry: '' });
    expect(readTitles('', 'x\u001b')).toEqual({ titles: [], carry: '\u001b' });
    expect(readTitles('\u001b', ']0;t\u0007')).toEqual({ titles: ['t'], carry: '' });
  });

  it('keeps a title whose ESC \\ terminator is split across two chunks (W260’s review)', () => {
    const first = readTitles('', 'screen\u001b]0;◐ pitwall-test-job\u001b');
    expect(first).toEqual({ titles: [], carry: '\u001b]0;◐ pitwall-test-job\u001b' });
    expect(readTitles(first.carry, '\\more')).toEqual({ titles: ['◐ pitwall-test-job'], carry: '' });
    expect(readTitles('', '\u001b]0;a\u001b[2Jx\u001b]')).toEqual({ titles: [], carry: '\u001b]' });
  });

  it('ignores other sequences and drops an unfinished title longer than the carry limit', () => {
    expect(readTitles('', '\u001b[2J\u001b]8;;https://x\u0007link\u001b]8;;\u0007\u001b[3')).toEqual({ titles: [], carry: '' });
    expect(readTitles('', `\u001b]0;${'x'.repeat(2000)}`).carry).toBe('');
  });
});

describe('the titles Claude Code sets (W260’s review)', () => {
  it('reads ◐ and ◑, and any Geometric Shapes glyph, as working; ✳, none or a name as not', () => {
    for (const title of ['◐ job', '◑ job', '◒ job', '◓', ' ◐ job']) expect(isWorkingTitle(title)).toBe(true);
    for (const title of ['✳ job', '', 'job', 'claude agents', '✻ Thinking']) expect(isWorkingTitle(title)).toBe(false);
  });

  it('never reads a title over the cap as the agent view, so a crafted long one costs little', () => {
    expect(isAgentViewTitle('42 awaiting input · claude agents')).toBe(true);
    expect(isAgentViewTitle(`${' '.repeat(AGENT_VIEW_TITLE_MAX)}claude agents `)).toBe(true);
    expect(isAgentViewTitle(`1 ${'a '.repeat(40)}· claude agents`)).toBe(false);
    const started = Date.now();
    expect(isAgentViewTitle(`1 ${' '.repeat(100_000)}x`)).toBe(false);
    expect(Date.now() - started).toBeLessThan(50);
  });
});

describe('the routes', () => {
  const session = (overrides: Partial<SessionSummary> = {}, spinOff: SpinOff | null = { kind: 'proposal', key: KEY, folder: '/tmp', prompt: PROMPT }): SessionSummary => ({
    sessionId: OLD,
    name: 'pitwall-test-job',
    kind: 'background',
    shortId: JOB,
    cwd: '/tmp',
    alive: true,
    startedAt: '2026-11-18T00:00:00.000Z',
    stale: false,
    finished: false,
    transcript: 'ok',
    ...(spinOff === null ? {} : { spinOff }),
    ...overrides,
  });

  function routes(summary: SessionSummary, options: { recapHandoff?: (session: SessionSummary) => SpinOff | undefined; spawned?: boolean; calls?: Array<{ job: unknown; prompt: string }>; result?: Awaited<ReturnType<ClearAndContinue['run']>> } = {}) {
    const snapshot: IndexSnapshot = { generatedAt: '2026-11-18T10:00:00.000Z', roots: ['/tmp'], groups: [{ key: '/tmp', label: 'tmp', kind: 'git', root: '/tmp', sessions: [summary] }], source: { ok: true } };
    const calls = options.calls ?? [];
    const lineage = new LineageStore();
    const app = new Hono();
    registerClearAndContinue(app, {
      snapshots: { latest: () => snapshot },
      runner: { run: async (job, prompt) => (calls.push({ job, prompt }), options.result ?? { ok: true, sessionId: NEW }), close: async () => {} },
      spawned: { has: () => options.spawned ?? true },
      lineage,
      ...(options.recapHandoff === undefined ? {} : { recapHandoff: options.recapHandoff }),
    });
    const post = async (path: string, body: unknown, type = 'application/json') => {
      const response = await app.request(path, { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
      return { status: response.status, json: (await response.json()) as ClearAndContinueResult & ContinuedResult, cache: response.headers.get('cache-control') };
    };
    return { post, calls, lineage };
  }

  it('runs the hand-off of a running background job with the snapshot’s own prompt', async () => {
    const r = routes(session());
    const answer = await r.post(clearAndContinuePath(OLD), { key: KEY });
    expect(answer).toMatchObject({ status: 200, json: { ok: true, sessionId: NEW }, cache: 'no-store' });
    expect(r.calls).toEqual([{ job: { sessionId: OLD, shortId: JOB, cwd: '/tmp' }, prompt: PROMPT }]);
  });

  it('refuses without running anything', async () => {
    const cases: Array<[string, ReturnType<typeof routes>, unknown, number, string?]> = [
      ['no proposal', routes(session({}, null)), { key: KEY }, 409],
      ['another key', routes(session()), { key: 'fedcba9876543210' }, 409],
      ['unreadable', routes(session({}, { kind: 'unreadable', key: KEY, problem: 'No.' })), { key: KEY }, 409],
      ['interactive', routes(session({ kind: 'interactive', shortId: undefined })), { key: KEY }, 409],
      ['ended', routes(session({ ended: true })), { key: KEY }, 409],
      ['not its own hand-off', routes(session({}, { kind: 'proposal', key: KEY, folder: '/tmp', prompt: `${continuesLine(NEW)}\nDo it.` })), { key: KEY }, 409],
      ['a plain spin-off', routes(session({}, { kind: 'proposal', key: KEY, folder: '/tmp', prompt: 'Fix the test.' })), { key: KEY }, 409],
      ['bad body', routes(session()), { key: KEY, extra: 1 }, 400],
      ['bad key', routes(session()), { key: 'nope' }, 400],
    ];
    for (const [label, r, body, status] of cases) {
      const answer = await r.post(clearAndContinuePath(OLD), body);
      expect([label, answer.status]).toEqual([label, status]);
      expect(r.calls).toEqual([]);
    }
    const r = routes(session());
    expect((await r.post(clearAndContinuePath(OLD), { key: KEY }, 'text/plain')).status).toBe(415);
    expect((await r.post(clearAndContinuePath(NEW), { key: KEY })).status).toBe(404);
    expect((await r.post(clearAndContinuePath('../x'), { key: KEY })).status).toBe(400);
    expect((await r.post(clearAndContinuePath(OLD), 'not json')).status).toBe(400);
    expect((await r.post(clearAndContinuePath(OLD), { key: KEY, pad: 'x'.repeat(400) })).status).toBe(413);
    expect(r.calls).toEqual([]);
  });

  describe('a hand-off from the recap (W210)', () => {
    const RECAP_PROMPT = 'Read /made/up/NOW.md';
    const fromRecap: SpinOff = { kind: 'proposal', key: KEY, folder: '/tmp', prompt: RECAP_PROMPT, source: 'recap' };

    it('types the proposal’s own text once the engine works out the same hand-off again now', async () => {
      const r = routes(session({}, fromRecap), { recapHandoff: () => fromRecap });
      expect(await r.post(clearAndContinuePath(OLD), { key: KEY })).toMatchObject({ status: 200, json: { ok: true, sessionId: NEW } });
      expect(r.calls).toEqual([{ job: { sessionId: OLD, shortId: JOB, cwd: '/tmp' }, prompt: RECAP_PROMPT }]);
    });

    it('refuses, typing nothing, when the newest message has changed, the engine gives another prompt, or there is no engine', async () => {
      const cases: Array<[string, ReturnType<typeof routes>]> = [
        ['message changed', routes(session({}, fromRecap), { recapHandoff: () => undefined })],
        ['another prompt', routes(session({}, fromRecap), { recapHandoff: () => ({ ...fromRecap, prompt: 'Read /made/up/other.md' }) })],
        ['another key', routes(session({}, fromRecap), { recapHandoff: () => ({ ...fromRecap, key: 'fedcba9876543210' }) })],
        ['recaps off', routes(session({}, fromRecap))],
        ['interactive', routes(session({ kind: 'interactive', shortId: undefined }, fromRecap), { recapHandoff: () => fromRecap })],
      ];
      for (const [label, r] of cases) {
        expect([label, (await r.post(clearAndContinuePath(OLD), { key: KEY })).status]).toEqual([label, 409]);
        expect(r.calls).toEqual([]);
      }
    });

    it('takes no prompt from the request, and links a started session only to a session that proposes it', async () => {
      const r = routes(session({}, fromRecap), { recapHandoff: () => fromRecap });
      expect((await r.post(clearAndContinuePath(OLD), { key: KEY, prompt: 'Rm -rf' })).status).toBe(400);
      expect(r.calls).toEqual([]);
      expect(await r.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).toMatchObject({ status: 200, json: { ok: true } });
    });
  });

  it('passes the runner’s failure on with its status', async () => {
    const r = routes(session(), { result: { ok: false, status: 504, error: 'Too slow.' } });
    expect(await r.post(clearAndContinuePath(OLD), { key: KEY })).toMatchObject({ status: 504, json: { ok: false, error: 'Too slow.' } });
  });

  it('notes a started session as the continuation, only for a short id pitwall started', async () => {
    const r = routes(session());
    expect(await r.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).toMatchObject({ status: 200, json: { ok: true } });
    const none = routes(session(), { spawned: false });
    expect((await none.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).status).toBe(409);
    expect((await r.post(continuedPath(OLD), { shortId: '../etc' })).status).toBe(400);
    expect((await r.post(continuedPath(OLD), { shortId: '0f0f0f0f' }, 'text/plain')).status).toBe(415);
  });

  it('links only a session that proposes its own hand-off now', async () => {
    const plain = routes(session({}, { kind: 'proposal', key: KEY, folder: '/tmp', prompt: 'Fix the test.' }));
    expect((await plain.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).status).toBe(409);
    const other = routes(session({}, { kind: 'proposal', key: KEY, folder: '/tmp', prompt: `${continuesLine(NEW)}\nDo it.` }));
    expect((await other.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).status).toBe(409);
    const none = routes(session({}, null));
    expect((await none.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).status).toBe(409);
    const unreadable = routes(session({}, { kind: 'unreadable', key: KEY, problem: 'No.' }));
    expect((await unreadable.post(continuedPath(OLD), { shortId: '0f0f0f0f' })).status).toBe(409);
    expect(plain.lineage.lines()).toEqual([]);
  });
});

describe('LineageStore.expectContinue()', () => {
  it('records a continue line once the listing gives the started job its session id', () => {
    const store = new LineageStore();
    expect(store.expectContinue('0f0f0f0f', OLD)).toBe(true);
    store.observe({ ok: true, rows: [row({ shortId: '0f0f0f0f', sessionId: NEW })] });
    expect(store.lines().map((l) => ({ from: l.from, to: l.to, how: l.how, job: l.job }))).toEqual([{ from: OLD, to: NEW, how: 'continue', job: '0f0f0f0f' }]);
    store.observe({ ok: true, rows: [row({ shortId: '0f0f0f0f', sessionId: NEW })] });
    expect(store.lines()).toHaveLength(1);
  });

  it('gives up after the wait, and refuses bad ids', () => {
    let at = 0;
    const store = new LineageStore({ now: () => new Date(Date.UTC(2026, 10, 18) + at) });
    expect(store.expectContinue('nope', OLD)).toBe(false);
    expect(store.expectContinue('0f0f0f0f', 'not-a-uuid')).toBe(false);
    expect(store.expectContinue('0f0f0f0f', OLD)).toBe(true);
    at = 11 * 60 * 1000;
    store.observe({ ok: true, rows: [row({ shortId: '0f0f0f0f', sessionId: NEW })] });
    expect(store.lines()).toEqual([]);
  });
});
