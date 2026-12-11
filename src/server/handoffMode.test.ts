import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IndexSnapshot, SessionSummary } from '../shared/protocol.js';
import { HANDOFF_THREADS_FILE, HANDOFF_THREADS_MAX, HandoffModeStore, parseHandoffMode, readHandoffThreads } from './handoffMode.js';
import { LineageStore } from './lineage.js';

const id = (n: number) => `5e66fcb3-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const A = id(1);
const B = id(2);
const C = id(3);
const OTHER = id(4);

const homes: string[] = [];
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pitwall-test-handoff-'));
  homes.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A clear from A to B, then from B to C: one thread, three session ids. */
function clears(): LineageStore {
  const lineage = new LineageStore();
  lineage.record({ from: A, to: B, how: 'clear' });
  lineage.record({ from: B, to: C, how: 'clear' });
  return lineage;
}

describe('parseHandoffMode (W217)', () => {
  it('takes ask, auto or off, and refuses anything else without quoting it', () => {
    const fail = (key: string, message: string): never => {
      throw new Error(`${key} ${message}`);
    };
    for (const mode of ['ask', 'auto', 'off'] as const) expect(parseHandoffMode(mode, 'handoffMode', fail)).toBe(mode);
    for (const bad of ['Ask', 'on', '', 1, null, {}]) expect(() => parseHandoffMode(bad, 'handoffMode', fail)).toThrow('handoffMode must be one of "ask", "auto", "off"');
  });
});

describe('HandoffModeStore (W217)', () => {
  it("layers pitwall's default, the config file's and the override, and tells subscribers only on a change", () => {
    const store = new HandoffModeStore({ config: 'off' });
    let heard = 0;
    store.subscribe(() => (heard += 1));
    expect(store.mode()).toBe('off');
    expect(new HandoffModeStore().mode()).toBe('ask');
    expect(store.update({ override: 'auto' })).toMatchObject({ ok: true, settings: { builtIn: 'ask', config: 'off', override: 'auto', effective: 'auto' } });
    expect(store.update({ override: 'auto' }).ok).toBe(true);
    expect(heard).toBe(1);
    expect(store.update({ override: 'sometimes' }).ok).toBe(false);
    expect(store.update({ override: null })).toMatchObject({ ok: true, settings: { effective: 'off' } });
    expect(heard).toBe(2);
  });

  it("keeps a thread's choice by its first session id and finds it from any session after a /clear", () => {
    const lineage = clears();
    const store = new HandoffModeStore({ config: 'ask' });
    expect(store.threadOf(C, lineage)).toBe(A);
    expect(store.setThread(C, 'auto', lineage)).toEqual({ thread: A, mode: 'auto', effective: 'auto' });
    for (const session of [A, B, C]) expect(store.effective(session, lineage)).toBe('auto');
    expect(store.effective(OTHER, lineage)).toBe('ask');
    // A later clear carries it on.
    lineage.record({ from: C, to: OTHER, how: 'clear' });
    expect(store.effective(OTHER, lineage)).toBe('auto');
    // Cleared from any session of the thread, it's gone for all.
    expect(store.setThread(B, null, lineage)).toEqual({ thread: A, effective: 'ask' });
    for (const session of [A, B, C, OTHER]) expect(store.threadMode(session, lineage)).toBeUndefined();
  });

  it('finds a choice kept by a session that now has a predecessor, and moves it to the root when set again', () => {
    const dir = home();
    const store = new HandoffModeStore({ home: dir });
    store.setThread(B, 'off', undefined);
    const lineage = clears();
    expect(store.effective(C, lineage)).toBe('off');
    store.setThread(C, 'auto', lineage);
    const file = JSON.parse(readFileSync(join(dir, HANDOFF_THREADS_FILE), 'utf8')) as { threads: Record<string, { mode?: string; cleared?: true }> };
    // B's choice goes, leaving a cleared marker so another pitwall's older copy can't bring it back (the re-review).
    expect(Object.entries(file.threads).filter(([, entry]) => entry.mode !== undefined).map(([thread]) => thread)).toEqual([A]);
    expect(file.threads[B]).toMatchObject({ cleared: true });
    expect([...readHandoffThreads(join(dir, HANDOFF_THREADS_FILE)).keys()]).toEqual([A]);
  });

  it('writes its file 0600 with ids, modes and times only, and reads it back across a restart', () => {
    const dir = home();
    let now = 1_000;
    const store = new HandoffModeStore({ home: dir, now: () => now++ });
    store.setThread(A, 'auto', undefined);
    const file = join(dir, HANDOFF_THREADS_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, threads: { [A]: { mode: 'auto', at: 1_000 } } });
    expect(new HandoffModeStore({ home: dir }).threadMode(A, undefined)).toBe('auto');
  });

  it(`keeps at most ${HANDOFF_THREADS_MAX} threads, the oldest choice going first`, () => {
    const dir = home();
    let now = 0;
    const store = new HandoffModeStore({ home: dir, now: () => now++ });
    for (let n = 1; n <= HANDOFF_THREADS_MAX + 2; n += 1) store.setThread(id(n), 'off', undefined);
    const threads = readHandoffThreads(join(dir, HANDOFF_THREADS_FILE));
    expect(threads.size).toBe(HANDOFF_THREADS_MAX);
    expect(threads.has(id(1))).toBe(false);
    expect(threads.has(id(2))).toBe(false);
    expect(threads.has(id(HANDOFF_THREADS_MAX + 2))).toBe(true);
  });

  it("drops cleared-choice markers before any real choice, so set-then-clear elsewhere never pushes out an Ask (W217's last check)", () => {
    const dir = home();
    let now = 0;
    const store = new HandoffModeStore({ home: dir, now: () => now++ });
    store.setThread(id(1), 'ask', undefined);
    for (let n = 2; n <= HANDOFF_THREADS_MAX + 2; n += 1) {
      store.setThread(id(n), 'auto', undefined);
      store.setThread(id(n), null, undefined);
    }
    expect(readHandoffThreads(join(dir, HANDOFF_THREADS_FILE)).get(id(1))?.mode).toBe('ask');
    expect(new HandoffModeStore({ home: dir }).threadMode(id(1), undefined)).toBe('ask');
  });

  it("reads a file that's too large, group- or world-writable, or holds bad entries as untrusted", () => {
    const dir = home();
    const file = join(dir, HANDOFF_THREADS_FILE);
    writeFileSync(file, JSON.stringify({ v: 1, threads: { [A]: { mode: 'auto', at: 1 }, 'not-an-id': { mode: 'off', at: 1 }, [B]: { mode: 'yes', at: 1 }, [C]: { mode: 'off' } } }), { mode: 0o600 });
    expect([...readHandoffThreads(file).keys()]).toEqual([A]);
    chmodSync(file, 0o622);
    expect(readHandoffThreads(file).size).toBe(0);
    writeFileSync(join(dir, 'big.json'), `{"v":1,"threads":{},"pad":"${'x'.repeat(200 * 1024)}"}`, { mode: 0o600 });
    expect(readHandoffThreads(join(dir, 'big.json')).size).toBe(0);
    expect(readHandoffThreads(join(dir, 'missing.json')).size).toBe(0);
  });

  it("decorates the snapshot with all of pitwall's mode, and a session only when it isn't ask with no choice of its own", () => {
    const lineage = clears();
    const store = new HandoffModeStore();
    const session = (sessionId: string) => ({ sessionId }) as SessionSummary;
    const snapshot = { groups: [{ sessions: [session(C), session(OTHER)] }] } as unknown as IndexSnapshot;
    expect(store.decorate(snapshot, lineage)).toBe(snapshot);
    store.setThread(C, 'auto', lineage);
    let view = store.decorate(snapshot, lineage);
    expect(view.handoffMode).toBe('ask');
    expect(view.groups[0]!.sessions.map((s) => s.handoffMode)).toEqual([{ effective: 'auto', thread: 'auto' }, undefined]);
    store.update({ override: 'off' });
    view = store.decorate(snapshot, lineage);
    expect(view.groups[0]!.sessions.map((s) => s.handoffMode)).toEqual([{ effective: 'auto', thread: 'auto' }, { effective: 'off' }]);
  });
});

describe('the thread walk uses observed lineage lines only (W217 option A, the review must-dos)', () => {
  it("doesn't carry a thread's choice across an inferred line, and setThread() never deletes one across it", () => {
    const store = new HandoffModeStore();
    const lineage = new LineageStore();
    store.setThread(A, 'auto', lineage);
    lineage.record({ from: A, to: B, how: 'clear', inferred: true });
    expect(store.effective(B, lineage)).toBe('ask');
    expect(store.threadOf(B, lineage)).toBe(B);
    store.setThread(B, 'off', lineage);
    expect(store.threadMode(A, lineage)).toBe('auto');
    expect(store.threadMode(B, lineage)).toBe('off');
  });

  it('follows an observed line, but not from a session two observed lines leave', () => {
    const store = new HandoffModeStore();
    const lineage = new LineageStore();
    store.setThread(A, 'auto', lineage);
    lineage.record({ from: A, to: B, how: 'clear' });
    expect(store.effective(B, lineage)).toBe('auto');
    lineage.record({ from: A, to: C, how: 'continue' });
    expect(store.effective(B, lineage)).toBe('ask');
    expect(store.effective(C, lineage)).toBe('ask');
  });
});

describe('what the automatic continue reads (W217 option A, the xhigh review)', () => {
  it("says since when auto applies: the run's start or the override's switch for all of pitwall, any time for a thread's own choice (M1)", () => {
    let now = 5_000;
    const store = new HandoffModeStore({ config: 'auto', startedAt: 1_000, now: () => now });
    expect(store.autoSince(A, undefined)).toBe(1_000);
    store.update({ override: 'ask' });
    expect(store.autoSince(A, undefined)).toBeUndefined();
    now = 9_000;
    store.update({ override: 'auto' });
    expect(store.autoSince(A, undefined)).toBe(9_000);
    store.setThread(B, 'auto', undefined);
    expect(store.autoSince(B, undefined)).toBe(-Infinity);
    store.setThread(B, 'off', undefined);
    expect(store.autoSince(B, undefined)).toBeUndefined();
  });

  it("reads another pitwall's thread choices again, and keeps its own when the file isn't valid (M3)", () => {
    const dir = mkdtempSync(join(tmpdir(), 'pitwall-handoff-'));
    homes.push(dir);
    const mine = new HandoffModeStore({ home: dir });
    mine.setThread(A, 'auto', undefined);
    new HandoffModeStore({ home: dir }).setThread(A, 'ask', undefined);
    expect(mine.threadMode(A, undefined)).toBe('auto');
    let told = 0;
    mine.subscribe(() => (told += 1));
    mine.reload();
    expect(mine.threadMode(A, undefined)).toBe('ask');
    expect(told).toBe(1);
    writeFileSync(join(dir, HANDOFF_THREADS_FILE), 'not json', { mode: 0o600 });
    mine.reload();
    expect(mine.threadMode(A, undefined)).toBe('ask');
  });
});

describe('two pitwalls on one home (W217 option A, the xhigh re-review)', () => {
  const fileOf = (dir: string) => JSON.parse(readFileSync(join(dir, HANDOFF_THREADS_FILE), 'utf8')) as { threads: Record<string, { mode?: string; cleared?: true; at: number }> };

  it("never loses a thread's Ask: a stale pitwall's write merges the file per thread, the newer choice winning", () => {
    const dir = home();
    new HandoffModeStore({ home: dir }).setThread(A, 'auto', undefined);
    const stale = new HandoffModeStore({ home: dir });
    const other = new HandoffModeStore({ home: dir });
    other.setThread(A, 'ask', undefined);
    stale.setThread(B, 'off', undefined);
    expect(fileOf(dir).threads[A]).toMatchObject({ mode: 'ask' });
    expect(fileOf(dir).threads[B]).toMatchObject({ mode: 'off' });
    // The write itself took the other's Ask into memory, and a reload keeps it.
    expect(stale.threadMode(A, undefined)).toBe('ask');
    stale.reload();
    expect(stale.threadMode(A, undefined)).toBe('ask');
  });

  it("keeps a choice whose write failed: reload() doesn't drop it for the file's older one", () => {
    const dir = home();
    new HandoffModeStore({ home: dir }).setThread(A, 'auto', undefined);
    const mine = new HandoffModeStore({ home: dir });
    chmodSync(dir, 0o500);
    try {
      expect(mine.setThread(A, 'ask', undefined)).toMatchObject({ saveFailed: true });
      mine.reload();
      expect(mine.threadMode(A, undefined)).toBe('ask');
      expect(fileOf(dir).threads[A]).toMatchObject({ mode: 'auto' });
    } finally {
      chmodSync(dir, 0o700);
    }
    // Once writes work again, the next write carries it to the file.
    mine.setThread(B, 'off', undefined);
    expect(fileOf(dir).threads[A]).toMatchObject({ mode: 'ask' });
  });

  it("doesn't bring back a cleared choice from another pitwall's older copy", () => {
    const dir = home();
    const stale = new HandoffModeStore({ home: dir });
    stale.setThread(A, 'auto', undefined);
    const other = new HandoffModeStore({ home: dir });
    other.setThread(A, null, undefined);
    expect(fileOf(dir).threads[A]).toMatchObject({ cleared: true });
    // The stale one still holds A's auto in memory, older than the marker: neither its write nor a reload revives it.
    stale.setThread(B, 'off', undefined);
    expect(fileOf(dir).threads[A]).toMatchObject({ cleared: true });
    expect(stale.threadMode(A, undefined)).toBeUndefined();
    stale.reload();
    expect(stale.threadMode(A, undefined)).toBeUndefined();
    expect(new HandoffModeStore({ home: dir }).threadMode(A, undefined)).toBeUndefined();
  });

  it('reports a stuck auto-continue lock in its settings, for Preferences', () => {
    const store = new HandoffModeStore();
    store.setAutoLockHeldBy(4242);
    expect(store.settings().autoLockHeldBy).toBe(4242);
    store.setAutoLockHeldBy(undefined);
    expect(store.settings().autoLockHeldBy).toBeUndefined();
  });
});
