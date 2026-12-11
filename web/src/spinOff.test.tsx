// The dismissed proposals' storage and Needs you's list of proposals (W163). Made-up sessions only.
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary, SpinOff } from '../../src/shared/protocol.js';
import type { StorageSource } from './groupState.js';
import type { ApiClient } from './api.js';
import { canClearAndContinue, clearKeepsNote, clearWaitReason, folderDiffers, jobTasksText, openSpinOffs, readDismissed, sessionCanContinue, useDismissedSpinOffs, SPIN_OFFS_CAP, SPIN_OFFS_KEY, spinOffCount, spinOffId } from './spinOff.js';
import { NO_WORK } from './work.js';
import { group, minutesAgo, session } from './test/fixtures.js';

const proposal = (key: string): SpinOff => ({ kind: 'proposal', key, folder: '/Users/example/code/demo-app', prompt: 'Go.' });

const stored = (value: string | null, throws = false): StorageSource => () => ({
  getItem: () => {
    if (throws) throw new Error('blocked');
    return value;
  },
  setItem: () => {},
});

describe('readDismissed', () => {
  it('reads version 1, skipping what isn’t an entry, and keeps the newest SPIN_OFFS_CAP', () => {
    expect(readDismissed(stored(JSON.stringify({ v: 1, dismissed: ['a:1', 7, '', 'a:1', 'b:2'] })))).toEqual(['a:1', 'b:2']);
    const many = Array.from({ length: SPIN_OFFS_CAP + 5 }, (_, index) => `s:${index}`);
    const read = readDismissed(stored(JSON.stringify({ v: 1, dismissed: many })));
    expect(read).toHaveLength(SPIN_OFFS_CAP);
    expect(read[0]).toBe('s:5');
  });

  it('reads nothing from storage that’s empty, throws, or holds another shape', () => {
    expect(readDismissed(stored(null))).toEqual([]);
    expect(readDismissed(stored('{', false))).toEqual([]);
    expect(readDismissed(stored(JSON.stringify({ v: 2, dismissed: ['a:1'] })))).toEqual([]);
    expect(readDismissed(stored('x', true))).toEqual([]);
    expect(SPIN_OFFS_KEY).toBe('pitwall.spinOffs.v1');
  });
});

describe('openSpinOffs', () => {
  it('lists each session’s proposal once, newest first, leaving out dismissed and stale ones', () => {
    const older = session({ lastActivityAt: minutesAgo(30), spinOff: proposal('1111111111111111') });
    const newer = session({ lastActivityAt: minutesAgo(2), spinOff: proposal('2222222222222222') });
    const dismissed = session({ spinOff: proposal('3333333333333333') });
    const stale = session({ stale: true, spinOff: proposal('4444444444444444') });
    const none = session();
    const groups = [group({ sessions: [older, dismissed, stale, none] }), group({ key: 'other', sessions: [newer, older] })];
    const listed = openSpinOffs(groups, new Set([spinOffId(dismissed.sessionId, '3333333333333333')]));
    expect(listed.map((item) => item.session.sessionId)).toEqual([newer.sessionId, older.sessionId]);
  });
});

describe('spinOffCount', () => {
  it('counts a proposal unless its session already counts as a row that needs you, so a session counts once', () => {
    const quiet = session({ spinOff: proposal('5555555555555555') });
    const asking = session({
      spinOff: proposal('6666666666666666'),
      needsYou: { reason: 'asked' },
    });
    const listed = openSpinOffs([group({ sessions: [quiet, asking] })], new Set());
    expect(listed).toHaveLength(2);
    expect(spinOffCount(listed, NO_WORK)).toBe(1);
  });
});

describe('settled proposals (W212)', () => {
  it('leaves a proposal the server marks settled out of Needs you, however it was settled', () => {
    const settled = session({ spinOff: { ...proposal('7777777777777777'), settled: { how: 'started', at: '2026-11-24T14:10:00.000Z', name: 'plugin-hosted-mcp-test' } } });
    const open = session({ spinOff: proposal('8888888888888888') });
    expect(openSpinOffs([group({ sessions: [settled, open] })], new Set()).map((item) => item.session.sessionId)).toEqual([open.sessionId]);
  });
});

describe('useDismissedSpinOffs', () => {
  const memory = (initial: string | null) => {
    let value = initial;
    const source: StorageSource = () => ({ getItem: () => value, setItem: (_key, next) => void (value = next) });
    return { source, get: () => value };
  };

  it('sends a start or a dismissal to the server and hides the card at once', async () => {
    const post = vi.fn(async () => ({ kind: 'ok' as const, status: 200, body: { ok: true } }));
    const { result } = renderHook(() => useDismissedSpinOffs({ post } as unknown as ApiClient, memory(null).source));
    result.current.start('s1', 'k1');
    result.current.dismiss('s2', 'k2');
    await waitFor(() => expect(result.current.set.has(spinOffId('s2', 'k2'))).toBe(true));
    expect(result.current.set.has(spinOffId('s1', 'k1'))).toBe(true);
    expect(post).toHaveBeenCalledWith('/api/sessions/s1/spin-off/settle', { key: 'k1', how: 'started' });
    expect(post).toHaveBeenCalledWith('/api/sessions/s2/spin-off/settle', { key: 'k2', how: 'dismissed' });
  });

  it('moves what the browser kept to the server once, then empties it', async () => {
    const post = vi.fn(async () => ({ kind: 'ok' as const, status: 200, body: { ok: true } }));
    const storage = memory(JSON.stringify({ v: 1, dismissed: ['a:1', 'b:2'] }));
    renderHook(() => useDismissedSpinOffs({ post } as unknown as ApiClient, storage.source));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/spin-offs/migrate', { dismissed: ['a:1', 'b:2'] }));
    await waitFor(() => expect(readDismissed(storage.source)).toEqual([]));
  });

  it('keeps what the browser kept when the server doesn’t take it', async () => {
    const post = vi.fn(async () => ({ kind: 'unauthorized' as const }));
    const storage = memory(JSON.stringify({ v: 1, dismissed: ['a:1'] }));
    renderHook(() => useDismissedSpinOffs({ post } as unknown as ApiClient, storage.source));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(readDismissed(storage.source)).toEqual(['a:1']);
  });

  it('hides cards dismissed in the old storage from the first render, and brings a dismissed card back when the server refuses', async () => {
    const refuse = vi.fn(async () => ({ kind: 'unauthorized' as const }));
    const storage = memory(JSON.stringify({ v: 1, dismissed: ['a:1'] }));
    const { result } = renderHook(() => useDismissedSpinOffs({ post: refuse } as unknown as ApiClient, storage.source));
    expect(result.current.set.has('a:1')).toBe(true);
    result.current.dismiss('s2', 'k2');
    result.current.start('s3', 'k3');
    await waitFor(() => expect(refuse).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.set.has(spinOffId('s3', 'k3'))).toBe(true));
    await waitFor(() => expect(result.current.set.has(spinOffId('s2', 'k2'))).toBe(false));
  });
});

// W217: a continuation's card follows from whether the session can be typed into, and from the folders.
describe('sessionCanContinue', () => {
  const job = { kind: 'background' as const, shortId: 'ab1', alive: true, stale: false };
  it('holds for a running background job, and for nothing else', () => {
    expect(sessionCanContinue(job)).toBe(true);
    expect(sessionCanContinue({ ...job, kind: 'interactive' })).toBe(false);
    expect(sessionCanContinue({ ...job, shortId: undefined })).toBe(false);
    expect(sessionCanContinue({ ...job, alive: false })).toBe(false);
    expect(sessionCanContinue({ ...job, ended: true })).toBe(false);
    expect(sessionCanContinue({ ...job, stale: true })).toBe(false);
  });
});

// W254, W232: the card offers Clear and continue on a running job's own hand-off; clearWaitReason() says when it's off.
describe('canClearAndContinue', () => {
  const ID = '44444444-4444-4444-8444-444444444444';
  const proposal: SpinOff = { kind: 'proposal', key: 'k', folder: '/tmp', prompt: `Continues session ${ID}.\nCarry on.` };
  const session = (overrides: Partial<SessionSummary> = {}): SessionSummary =>
    ({ sessionId: ID, kind: 'background', shortId: 'ab1', alive: true, stale: false, state: 'done', status: 'idle', ...overrides }) as SessionSummary;
  it('offers it on a running job, whatever it is doing now, and not on anything else', () => {
    expect(canClearAndContinue(session(), proposal)).toBe(true);
    expect(canClearAndContinue(session({ state: 'working', status: 'busy' }), proposal)).toBe(true);
    expect(canClearAndContinue(session({ alive: false }), proposal)).toBe(false);
    expect(canClearAndContinue(session({ kind: 'interactive' }), proposal)).toBe(false);
    expect(canClearAndContinue(session(), { ...proposal, prompt: 'Continues session 55555555-5555-4555-8555-555555555555.\nCarry on.' })).toBe(false);
  });
});

describe('clearKeepsNote (W262)', () => {
  it('says the Monitors keep running when Clear and continue is on and only Monitors run', () => {
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } })).toBe('The job’s Monitor keeps running after /clear, and its events go to the cleared session.');
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 2, kinds: ['monitor'], turnEnded: true } })).toBe('The job’s 2 Monitors keep running after /clear, and their events go to the cleared session.');
  });

  it('says nothing when it is off, nothing runs, another kind runs, or a prompt is queued', () => {
    expect(clearKeepsNote({ clearVerdict: 'tasks', jobTasks: { running: 1, kinds: ['monitor'] } })).toBeUndefined();
    expect(clearKeepsNote({ clearVerdict: 'ok' })).toBeUndefined();
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 2, kinds: ['monitor', 'artifact_watch'] } })).toBeUndefined();
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 1, kinds: [] } })).toBeUndefined();
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 1, queued: 1, kinds: ['monitor'] } })).toBeUndefined();
    expect(clearKeepsNote({ clearVerdict: 'ok', jobTasks: { running: 0, queued: 1, kinds: [] } })).toBeUndefined();
  });
});

describe('clearWaitReason', () => {
  it('says nothing when the snapshot says Clear and continue may type', () => {
    expect(clearWaitReason({ state: 'done', status: 'idle', clearVerdict: 'ok' })).toBeUndefined();
    expect(clearWaitReason({ state: 'blocked', status: 'idle', clearVerdict: 'ok' })).toBeUndefined();
  });
  it('says the turn ended and what still runs, the case W232 came from', () => {
    const tasks = { running: 2, kinds: ['monitor', 'artifact_watch'], turnEnded: true as const };
    expect(clearWaitReason({ state: 'working', status: 'busy', clearVerdict: 'tasks', jobTasks: tasks })).toBe('The job’s turn has ended, but it still runs 1 monitor and 1 artifact watch.');
    expect(clearWaitReason({ state: 'done', status: 'idle', clearVerdict: 'tasks', jobTasks: { running: 1, kinds: ['monitor'] } })).toBe('The job still runs 1 monitor.');
    // A job blocked and busy, whose state.json gave no counts.
    expect(clearWaitReason({ state: 'blocked', status: 'busy', clearVerdict: 'tasks' })).toBe('The job is waiting for you, but it still runs a task.');
  });
  it('says why for a job that is working, at a dialog, unconfirmed or in another state', () => {
    expect(clearWaitReason({ state: 'working', status: 'busy', clearVerdict: 'working' })).toBe('The job is working on a turn.');
    expect(clearWaitReason({ state: 'blocked', status: 'waiting', clearVerdict: 'dialog' })).toMatch(/prompt or dialog/);
    expect(clearWaitReason({ state: 'blocked', status: 'idle', clearVerdict: 'unconfirmed' })).toMatch(/^pitwall can’t confirm/);
    expect(clearWaitReason({ state: 'done', status: 'busy', clearVerdict: 'not-idle' })).toBe('The job isn’t idle: Claude Code lists it as done and busy.');
    expect(clearWaitReason({ state: 'failed', clearVerdict: 'not-idle' })).toBe('The job isn’t idle: Claude Code lists it as failed and no status.');
    // No verdict on the snapshot: off, as pitwall can't confirm.
    expect(clearWaitReason({ state: 'done', status: 'idle' })).toMatch(/^pitwall can’t confirm/);
  });
});

describe('jobTasksText', () => {
  it('counts each kind when there is one kind per task', () => {
    expect(jobTasksText({ running: 3, kinds: ['monitor', 'monitor', 'background_shell'] })).toBe('still runs 2 monitors and 1 background shell');
    expect(jobTasksText({ running: 2, kinds: ['artifact_watch', 'artifact_watch'] })).toBe('still runs 2 artifact watches');
    expect(jobTasksText({ running: 3, kinds: ['monitor', 'artifact_watch', 'background_shell'] })).toBe('still runs 1 monitor, 1 artifact watch and 1 background shell');
  });
  it('gives the count and the kinds when they differ, and queued tasks', () => {
    expect(jobTasksText({ running: 3, kinds: ['monitor'] })).toBe('still runs 3 tasks (monitor)');
    expect(jobTasksText({ running: 1, kinds: [] })).toBe('still runs 1 task');
    expect(jobTasksText({ running: 1, queued: 2, kinds: ['monitor'] })).toBe('still runs 1 monitor and has 2 tasks queued');
    expect(jobTasksText({ running: 0, queued: 1, kinds: [] })).toBe('has 1 task queued');
  });
});

describe('folderDiffers', () => {
  it('is true for two different absolute folders, ignoring a trailing slash', () => {
    expect(folderDiffers('/Users/example/code/demo-app', '/Users/example/code/demo-app/.worktrees/next')).toBe(true);
    expect(folderDiffers('/Users/example/code/demo-app', '/Users/example/code/demo-app/')).toBe(false);
    expect(folderDiffers('/Users/example/code/demo-app/', '/Users/example/code/demo-app')).toBe(false);
  });
  it('says nothing when the page can’t tell: a ~ path, or no job folder', () => {
    expect(folderDiffers('/Users/example/code/demo-app', '~/code/demo-app')).toBe(false);
    expect(folderDiffers(undefined, '/Users/example/code/demo-app')).toBe(false);
  });
});
