import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { continuesLine } from '../shared/handoff.js';
import type { HandoffMode, IndexSnapshot, SessionSummary, SpinOff } from '../shared/protocol.js';
import { AUTO_CONTINUE_GRACE_MS, AUTO_CONTINUE_LOCK_FILE, AUTO_CONTINUE_LOCK_STALE_MS, AUTO_CONTINUE_LOCK_TOUCH_MS, AUTO_CONTINUES_FILE, AutoContinue, readAutoContinues } from './autoContinue.js';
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

const own = (sessionId: string, key = KEY, at = '2026-12-11T00:00:00.000Z'): Extract<SpinOff, { kind: 'proposal' }> => ({ kind: 'proposal', key, folder: '/tmp', prompt: `${continuesLine(sessionId)}\nCarry on.`, at });
/** A session whose own hand-off block was written at `ms`. */
const handedAt = (sessionId: string, ms: number) => ({ spinOff: own(sessionId, KEY, new Date(ms).toISOString()) });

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

function setup(options: { startedAt?: number; pid?: number; dailyLimit?: number; mode?: HandoffMode; cap?: number; home?: string; outcome?: (n: number) => ClearOutcome; recapHandoff?: (s: SessionSummary) => SpinOff | undefined } = {}) {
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
  const modes = new HandoffModeStore({ ...(options.mode === undefined ? {} : { config: options.mode }), ...(options.home === undefined ? {} : { home: options.home }), now: () => now, startedAt: options.startedAt ?? 0 });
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
    ...(options.pid === undefined ? {} : { pid: options.pid }),
    ...(options.dailyLimit === undefined ? {} : { dailyLimit: options.dailyLimit }),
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

  it('never types a recap-quoted hand-off with no click (H1), and its card says why', async () => {
    // The review's probe: a quote the recap picked from the session's own message, still current.
    const recap: SpinOff = { kind: 'proposal', key: KEY, folder: '/tmp', prompt: 'npm publish --access public', source: 'recap' };
    const t = setup({ mode: 'auto' });
    await t.show(session(A, { handoffMode: { effective: 'auto' } }, recap));
    await t.wait(DELAY);
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toEqual({ kind: 'manual', key: KEY });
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

  // W238: a job pinned to a worktree carries on only in a new session, and only on a click.
  it('never continues a job pinned to a worktree, and logs it once as pinned', async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A, { worktreePin: { path: '/tmp/repo/.claude/worktrees/x', startedIn: '/tmp' } }));
    // The security review's L3: no countdown is ever shown for it, since none would fire.
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toBeUndefined();
    await t.wait(DELAY);
    await t.wait(5000);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'pinned' }]);
  });

  // W262: the index's verdict for a job whose turn ended with only a Monitor running is ok, and the automatic
  // continue goes on it as on any idle job; a Monitor beside another task still waits.
  it('goes on a job listed done and busy with only a Monitor running, and waits on one with another task too (W262)', async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A, { state: 'done', status: 'busy', clearVerdict: 'tasks', jobTasks: { running: 2, kinds: ['monitor', 'artifact_watch'], turnEnded: true } }));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    await t.show(session(A, { state: 'done', status: 'busy', clearVerdict: 'ok', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } }));
    expect(t.runs).toHaveLength(1);
  });

  it('stops at the cap on continues in a row; a typed prompt after the grace, or a relay send pitwall recorded, resets it (L3)', async () => {
    const t = setup({ mode: 'auto', cap: 2 });
    let from = A;
    for (let i = 0; i < 2; i += 1) {
      await t.show(session(from));
      await t.wait(DELAY);
      t.lineage.record({ from, to: NEXT[i]!, how: 'clear' });
      from = NEXT[i]!;
    }
    expect(t.runs).toHaveLength(2);
    // The continue's own typed prompt, within the grace, doesn't reset it, nor does a message that only
    // names its sender like the relay, later (attendedAt without typedAt).
    const later = new Date(t.now() + AUTO_CONTINUE_GRACE_MS * 2).toISOString();
    await t.show(session(from, { typedAt: new Date(t.now()).toISOString(), attendedAt: later }));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(2);
    expect(t.log.at(-1)).toEqual({ sessionId: from, key: KEY, outcome: 'skipped', reason: 'cap', inRow: 2 });
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toEqual({ kind: 'held', key: KEY, cap: 2 });
    // A prompt typed later, then a new hand-off: it goes again.
    await t.show(session(from, { typedAt: later }, own(from, KEY2)));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(3);
  });

  it('a relay send pitwall recorded resets the count in a row', async () => {
    const t = setup({ mode: 'auto', cap: 1 });
    await t.show(session(A));
    await t.wait(DELAY);
    t.lineage.record({ from: A, to: NEXT[0]!, how: 'clear' });
    await t.wait(1000);
    t.trigger.relayed(NEXT[0]!);
    await t.show(session(NEXT[0]!));
    await t.wait(DELAY);
    expect(t.runs.map((run) => run.sessionId)).toEqual([A, NEXT[0]]);
  });

  it('stops at the daily limit across all threads, and the card says so', async () => {
    const t = setup({ mode: 'auto', dailyLimit: 2 });
    await t.show(session(A), session(B, { shortId: 'bbbb2222' }), session(C, { shortId: 'cccc3333' }));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(2);
    expect(t.log.at(-1)).toEqual({ sessionId: C, key: KEY, outcome: 'skipped', reason: 'daily' });
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[2]!.autoContinue).toEqual({ kind: 'held', key: KEY, cap: 2, perDay: true });
  });

  it("acts only on a hand-off newer than the moment auto applied (M1)", async () => {
    // pitwall starts with auto in the config: a hand-off from before the start is left alone.
    const old = handedAt(A, 500_000);
    const t = setup({ mode: 'auto', startedAt: 900_000 });
    await t.show(session(A, old));
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'old' }]);
    // A newer one goes.
    await t.show(session(A, old), session(B, { shortId: 'bbbb2222', ...handedAt(B, t.now()) }));
    await t.wait(DELAY);
    expect(t.runs.map((run) => run.sessionId)).toEqual([B]);

    // The pitwall-wide override switched to auto: the hand-offs already there stay untouched.
    const u = setup({ mode: 'ask' });
    const before = handedAt(A, u.now() - 1000);
    u.modes.update({ override: 'auto' });
    await u.show(session(A, before));
    await u.wait(DELAY * 2);
    expect(u.runs).toHaveLength(0);

    // One thread switched to auto while its hand-off waits: a choice for that thread, so it continues after the delay.
    u.modes.setThread(A, 'auto', u.lineage);
    await u.show(session(A, before));
    expect(u.runs).toHaveLength(0);
    await u.wait(DELAY);
    expect(u.runs.map((run) => run.sessionId)).toEqual([A]);
  });

  it("goes by the hand-off block's own time: a later /model or task notification doesn't make an old one count (the re-review)", async () => {
    const t = setup({ mode: 'auto', startedAt: 900_000 });
    // The block was written before auto applied; the session's newest entry, a local command, is after it.
    await t.show(session(A, { ...handedAt(A, 500_000), lastActivityAt: new Date(t.now()).toISOString() }));
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(0);
    expect(t.log).toEqual([{ sessionId: A, key: KEY, outcome: 'skipped', reason: 'old' }]);
    // A proposal with no time of its own isn't counted as new either.
    const { at: _at, ...untimed } = own(B);
    await t.show(session(B, { shortId: 'bbbb2222', lastActivityAt: new Date(t.now()).toISOString() }, untimed));
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(0);
  });

  it("never waits on or types a recap-quoted hand-off, even one whose quote starts with the session's own line (the re-review)", async () => {
    const t = setup({ mode: 'auto' });
    await t.show(session(A, {}, { ...own(A), source: 'recap' }));
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toBeUndefined();
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(0);
  });

  it('acts on the newest snapshot: never a proposal clicked, or gone, while another ran (M2)', async () => {
    // The review's probe: S1's run is slow; meanwhile S2 is clicked and its proposal goes.
    let release: () => void = () => {};
    const runs: string[] = [];
    let sessions: SessionSummary[] = [session(A), session(B, { shortId: 'bbbb2222' })];
    let now = 1_000_000;
    const trigger = new AutoContinue({
      snapshots: { latest: () => ({ groups: [{ sessions }] }) as unknown as IndexSnapshot },
      modes: new HandoffModeStore({ config: 'auto', startedAt: 0 }),
      lineage: new LineageStore(),
      runner: {
        run: async (job) => {
          runs.push(job.sessionId);
          if (job.sessionId === A) await new Promise<void>((resolve) => (release = resolve));
          return { ok: true, sessionId: NEXT[runs.length - 1]! };
        },
      },
      delayMs: DELAY,
      now: () => now,
    });
    await trigger.check();
    now += DELAY;
    const first = trigger.check();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // While A's run is in flight, the page holds A's job's keys.
    expect(trigger.decorate({ groups: [{ sessions }] } as unknown as IndexSnapshot).groups[0]!.sessions[0]!.autoContinue).toEqual({ kind: 'running', from: A });
    trigger.clicked(B);
    sessions = [session(A), session(B, { shortId: 'bbbb2222' }, null)];
    release();
    await first;
    expect(runs).toEqual([A]);
  });

  it("touches the lock it holds, and reports once a running holder that hasn't touched it in 5 minutes, which may not be a pitwall (the re-review)", () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pitwall-auto-'));
    homes.push(home);
    const lock = path.join(home, AUTO_CONTINUE_LOCK_FILE);
    const make = (pid: number, stuck: Array<number | undefined>, locks: number[]) =>
      new AutoContinue({
        snapshots: { latest: () => undefined },
        modes: new HandoffModeStore(),
        lineage: undefined,
        runner: { run: async () => ({ ok: false, status: 409, error: '' }) },
        log: { auto: () => {}, autoLock: ({ holder }) => locks.push(holder) },
        onLockStuck: (holder) => stuck.push(holder),
        home,
        pid,
      });
    // A live process that isn't a pitwall (this test's parent) holds it, untouched for longer than the limit.
    writeFileSync(lock, `${process.ppid}\n`, { mode: 0o600 });
    const old = (Date.now() - AUTO_CONTINUE_LOCK_STALE_MS - 60_000) / 1000;
    utimesSync(lock, old, old);
    const stuck: Array<number | undefined> = [];
    const locks: number[] = [];
    const mine = make(process.pid, stuck, locks);
    expect(mine.holdsLock()).toBe(false);
    expect(mine.holdsLock()).toBe(false);
    expect(locks).toEqual([process.ppid]);
    expect(stuck).toEqual([process.ppid]);
    // A fresh lock, as a running pitwall keeps it: not reported, and the report is over.
    utimesSync(lock, new Date(), new Date());
    expect(mine.holdsLock()).toBe(false);
    expect(stuck).toEqual([process.ppid, undefined]);
    mine.close();

    // The holder touches its lock every AUTO_CONTINUE_LOCK_TOUCH_MS.
    rmSync(lock);
    const holder = make(process.pid, [], []);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      expect(holder.holdsLock()).toBe(true);
      utimesSync(lock, old, old);
      expect(holder.holdsLock()).toBe(true);
      expect(statSync(lock).mtimeMs).toBeLessThan(Date.now() - AUTO_CONTINUE_LOCK_STALE_MS);
      vi.setSystemTime(Date.now() + AUTO_CONTINUE_LOCK_TOUCH_MS);
      expect(holder.holdsLock()).toBe(true);
      expect(statSync(lock).mtimeMs).toBeGreaterThan(Date.now() - AUTO_CONTINUE_LOCK_TOUCH_MS);
    } finally {
      vi.useRealTimers();
      holder.close();
    }
  });

  it('runs in one pitwall per home: a lock with its pid, taken over once that pid is gone (M3)', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pitwall-auto-'));
    homes.push(home);
    const t = setup({ mode: 'auto', home });
    // A second pitwall, a live process other than this one.
    const u = setup({ mode: 'auto', home, pid: process.ppid });
    await t.show(session(A));
    await u.show(session(A));
    expect(t.trigger.holdsLock()).toBe(true);
    expect(u.trigger.holdsLock()).toBe(false);
    expect(readFileSync(path.join(home, AUTO_CONTINUE_LOCK_FILE), 'utf8')).toBe(`${process.pid}\n`);
    await t.wait(DELAY);
    await u.wait(DELAY);
    expect(t.runs).toHaveLength(1);
    expect(u.runs).toHaveLength(0);
    t.trigger.close();
    expect(u.trigger.holdsLock()).toBe(true);
    // A lock whose pid is gone is stale.
    u.trigger.close();
    writeFileSync(path.join(home, AUTO_CONTINUE_LOCK_FILE), '999999\n', { mode: 0o600 });
    const v = setup({ mode: 'auto', home });
    expect(v.trigger.holdsLock()).toBe(true);
    v.trigger.close();
  });

  it('reads the other pitwall\'s marks and thread choices again before it acts (M3)', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'pitwall-auto-'));
    homes.push(home);
    const t = setup({ mode: 'auto', home });
    const u = setup({ mode: 'auto', home, pid: process.ppid });
    await t.show(session(A), session(B, { shortId: 'bbbb2222' }));
    await u.show(session(A), session(B, { shortId: 'bbbb2222' }));
    // In the other pitwall: a click on A, and B's thread switched to Ask.
    u.trigger.clicked(A);
    new HandoffModeStore({ home }).setThread(B, 'ask', undefined);
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(0);
    t.trigger.close();
  });

  it('shows a failed run on the job by its short id, after a /clear too, and never retries that session (L2, L4)', async () => {
    const t = setup({ mode: 'auto', outcome: () => ({ ok: false, status: 502, error: 'typed /clear only', typed: true }) });
    await t.show(session(A));
    await t.wait(DELAY);
    expect(t.runs).toHaveLength(1);
    // The job's new session, after the /clear pitwall typed: same short id.
    await t.show(session(NEXT[0]!, {}, null), session(A, { shortId: 'other123' }, own(A, KEY2)));
    expect(t.trigger.decorate(t.snapshot()).groups[0]!.sessions[0]!.autoContinue).toMatchObject({ kind: 'failed', from: A });
    await t.wait(DELAY * 2);
    expect(t.runs).toHaveLength(1);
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
