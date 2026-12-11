import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { continuesLine } from '../shared/handoff.js';
import type { HandoffMode, IndexSnapshot, SessionSummary, SpinOff } from '../shared/protocol.js';
import { AUTO_CONTINUE_GRACE_MS, AUTO_CONTINUES_FILE, AutoContinue, readAutoContinues } from './autoContinue.js';
import type { ClearAndContinue, ClearOutcome } from './clearAndContinue.js';
import type { AutoLine } from './diagnostics.js';
import { HandoffModeStore } from './handoffMode.js';
import { LineageStore } from './lineage.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const NEXT = ['55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777', '88888888-8888-4888-8888-888888888888'];
const KEY = '0123456789abcdef';
const KEY2 = 'fedcba9876543210';
const DELAY = 30_000;

const own = (sessionId: string, key = KEY): Extract<SpinOff, { kind: 'proposal' }> => ({ kind: 'proposal', key, folder: '/tmp', prompt: `${continuesLine(sessionId)}\nCarry on.` });

const session = (sessionId: string, overrides: Partial<SessionSummary> = {}, spinOff: SpinOff | null = own(sessionId)): SessionSummary => ({
  sessionId,
  name: 'pitwall-test-job',
  kind: 'background',
  shortId: 'abcd1234',
  cwd: '/tmp',
  alive: true,
  startedAt: '2026-12-11T00:00:00.000Z',
  stale: false,
  finished: false,
  transcript: 'ok',
  clearVerdict: 'ok',
  ...(spinOff === null ? {} : { spinOff }),
  ...overrides,
});

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function setup(options: { mode?: HandoffMode; cap?: number; home?: string; outcome?: (n: number) => ClearOutcome; recapHandoff?: (s: SessionSummary) => SpinOff | undefined } = {}) {
  let now = 1_000_000;
  let sessions: SessionSummary[] = [];
  const listeners = new Set<(snapshot: IndexSnapshot) => void>();
  const snapshots = {
    latest: () => ({ groups: [{ sessions }] }) as unknown as IndexSnapshot,
    subscribe: (listener: (snapshot: IndexSnapshot) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  const lineage = new LineageStore();
  const modes = new HandoffModeStore(options.mode === undefined ? {} : { config: options.mode });
  const runs: Array<{ sessionId: string; prompt: string }> = [];
  const log: Array<Omit<AutoLine, 'v' | 'at' | 'kind'>> = [];
  const runner: Pick<ClearAndContinue, 'run'> = {
    run: async (job, prompt) => {
      runs.push({ sessionId: job.sessionId, prompt });
      return options.outcome?.(runs.length) ?? { ok: true, sessionId: NEXT[runs.length - 1]! };
    },
  };
  const trigger = new AutoContinue({
    snapshots,
    modes,
    lineage,
    runner,
    log: { auto: (line) => log.push(line) },
    delayMs: DELAY,
    ...(options.cap === undefined ? {} : { cap: options.cap }),
    ...(options.home === undefined ? {} : { home: options.home }),
    ...(options.recapHandoff === undefined ? {} : { recapHandoff: options.recapHandoff }),
    now: () => now,
  });
  return {
    trigger,
    modes,
    lineage,
    runs,
    log,
    show: async (...list: SessionSummary[]) => {
      sessions = list;
      await trigger.check();
    },
    wait: async (ms: number) => {
      now += ms;
      await trigger.check();
    },
    now: () => now,
    snapshot: () => snapshots.latest(),
  };
}

describe('the automatic Clear and continue (W217 option A)', () => {
  it('waits the delay, then runs once per proposal key, and logs it', async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A));
    expect(t.runs).toHaveLength(0);
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toMatchObject({ kind: 'waiting', key: KEY });
    await t.wait(DELAY - 1);
    expect(t.runs).toHaveLength(0);
    await t.wait(1);
    expect(t.runs).toEqual([{ sessionId: A, prompt: own(A).prompt }]);
    await t.wait(DELAY * 2);
    await t.show(session(A));
    expect(t.runs).toHaveLength(1);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'continued', to: NEXT[0], inRow: 1 }]);
  });

  it('does nothing at all for ask or off', async () => {
    for (const mode of ['ask', 'off'] as const) {
      const t = setup({ mode });
      await t.show(session(A));
      await t.wait(DELAY * 3);
      expect(t.runs).toHaveLength(0);
      expect(t.log).toHaveLength(0);
    }
  });

  it('stops when the thread is switched to ask during the delay, and never fires for that key again', async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A));
    t.modes.setThread(A, 'ask', t.lineage);
    await t.wait(DELAY);
    t.modes.setThread(A, 'auto', t.lineage);
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'mode' }]);
  });

  it("never types another session's block, an unreadable proposal or a stale or settled one", async () => {
    const t = setup({ mode: 'auto' });
    // The isOwnHandoff() filter leaves another session's block alone before any wait.
    await t.show(session(A, {}, { kind: 'proposal', key: KEY, folder: '/tmp', prompt: `${continuesLine(B)}\nCarry on.` }));
    await t.wait(DELAY);
    await t.show(session(B, { stale: true }, own(B)), session(C, {}, { ...own(C), settled: { how: 'dismissed', at: '2026-12-11T00:00:00.000Z' } }));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    expect(t.log.map((line) => [line.sessionId, line.reason])).toEqual([
      [B, 'not-running'],
      [C, 'settled'],
    ]);
  });

  it('never types a recap-quoted hand-off that is no longer at the newest message', async () => {
    const recap: SpinOff = { kind: 'proposal', key: KEY, folder: '/tmp', prompt: 'Read /tmp/NOW.md', source: 'recap' };
    let current: SpinOff | undefined = recap;
    const t = setup({ mode: 'auto', recapHandoff: () => current });
    current = undefined;
    await t.show(session(A, {}, recap));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'recap-changed' }]);
    // The same quote, still the newest message's, goes.
    const u = setup({ mode: 'auto', recapHandoff: () => recap });
    await u.show(session(A, {}, recap));
    await u.wait(DELAY);
    expect(u.runs).toEqual([{ sessionId: A, prompt: 'Read /tmp/NOW.md' }]);
  });

  it("waits while clearVerdict isn't ok, logging it once, and goes once it is", async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A, { clearVerdict: 'tasks' }));
    await t.wait(DELAY);
    await t.wait(5000);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'verdict', verdict: 'tasks' }]);
    await t.show(session(A));
    expect(t.runs).toHaveLength(1);
  });

  it('stops at the cap on continues in a row, and a message from a person resets it', async () => {
    const t = setup({ mode: 'auto', cap: 2 });
    let from = A;
    for (let i = 0; i < 2; i += 1) {
      await t.show(session(from));
      await t.wait(DELAY);
      t.lineage.record({ from, to: NEXT[i]!, how: 'clear' });
      from = NEXT[i]!;
    }
    expect(t.runs).toHaveLength(2);
    // The continue's own typed prompt, within the grace, doesn't reset it.
    await t.show(session(from, { attendedAt: new Date(t.now()).toISOString() }));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(2);
    expect(t.log.at(-1)).toEqual({ sessionId: from, key: KEY, outcome: 'skipped', reason: 'cap', inRow: 2 });
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toEqual({ kind: 'held', key: KEY, cap: 2 });
    // A person's message later, then a new hand-off: it goes again.
    await t.show(session(from, { attendedAt: new Date(t.now() + AUTO_CONTINUE_GRACE_MS * 2).toISOString() }, own(from, KEY2)));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(3);
  });

  it('leaves a proposal a person clicked to the click', async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A));
    t.trigger.clicked(A);
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
  });

  it("doesn't carry a thread's auto across an inferred lineage link", async () => {
    const t = setup({ mode: 'ask' });
    t.modes.setThread(A, 'auto', t.lineage);
    t.lineage.record({ from: A, to: B, how: 'clear', inferred: true });
    await t.show(session(B));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    // An observed link does.
    t.lineage.record({ from: A, to: C, how: 'clear' });
    await t.show(session(C));
    await t.wait(DELAY);
    expect(t.runs.map((run) => run.sessionId)).toEqual([C]);
  });

  it('never retries a failed run, and retries one refused as busy', async () => {
    const t = setup({ mode: 'auto', outcome: (n) => (n === 1 ? { ok: false, status: 429, error: 'busy' } : { ok: false, status: 504, error: 'late' }) });
    await t.show(session(A));
    await t.wait(DELAY);
    await t.wait(5000);
    await t.wait(5000);
    expect(t.runs).toHaveLength(2);
    expect(t.log.map((line) => line.outcome + ':' + (line.reason ?? line.status))).toEqual(['skipped:busy', 'failed:504']);
  });

  it("keeps handled keys and counts across a restart, 0600, so a restart doesn't fire one again", async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pitwall-auto-'));
    homes.push(home);
    const t = setup({ mode: 'auto', home });
    await t.show(session(A));
    t.modes.setThread(A, 'ask', t.lineage);
    await t.wait(DELAY);
    await t.show(session(B));
    await t.wait(DELAY);
    const file = path.join(home, AUTO_CONTINUES_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const read = readAutoContinues(file);
    expect([...read.handled.keys()].sort()).toEqual([`${A}:${KEY}`, `${B}:${KEY}`]);
    expect(read.streaks.get(NEXT[0]!)?.n).toBe(1);
    const again = setup({ mode: 'auto', home });
    await again.show(session(A), session(B));
    await again.wait(DELAY);
    expect(again.runs).toHaveLength(0);
    // A file that isn't valid reads as empty.
    writeFileSync(file, 'not json', { mode: 0o600 });
    expect(readAutoContinues(file).handled.size).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('not json');
  });
});
