import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CACHE_SETTLE_MS, CHILDREN_MAX, createJobReader, DETAIL_MAX, INTENT_MAX, JOB_FILE_MAX_BYTES, jobStateOf, jobTextOf, jobWorktreeOf, PATH_MAX, JOB_KINDS_MAX, latestSessionIdOf, NEEDS_MAX, needsText, onlyPrOf, parseJobClearState, parseJobSessionIds, parseJobState, parseJobTasks, parseReplyWait, parseSavedPermission, prsOf, readJobSessionIds, readReplyWait, readSavedPermission } from './jobs.js';

// Synthetic job folders, shaped like Claude Code 2.1.311's `~/.claude/jobs/<shortId>/state.json`
// (spike 007, finding 1). Made up: never a real job's file.

const SID = '77777777-7777-4777-8777-777777777777';
const SHORT = 'a6f62031';

function state(fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ sessionId: SID, state: 'blocked', tempo: 'blocked', detail: 'a made-up detail', ...fields });
}

// W238: a job that called EnterWorktree keeps `worktreePath` beside the `cwd` it started in (Claude Code
// 2.1.339). Made-up paths.
describe('the worktree a job is pinned to', () => {
  const START = '/Users/example/work';
  const TREE = '/Users/example/work/docs/.claude/worktrees/docs-fix';
  it('takes both when they differ, whatever session the file is for', () => {
    expect(jobStateOf(state({ cwd: START, worktreePath: TREE })).worktree).toEqual({ path: TREE, startedIn: START });
    expect(jobStateOf(JSON.stringify({ sessionId: 'not-a-uuid', cwd: START, worktreePath: TREE })).worktree).toEqual({ path: TREE, startedIn: START });
  });
  it('takes nothing when one is missing, or they are the same folder', () => {
    expect(jobStateOf(state({ cwd: START })).worktree).toBeUndefined();
    expect(jobStateOf(state({ worktreePath: TREE })).worktree).toBeUndefined();
    expect(jobStateOf(state()).worktree).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `${START}/` })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `${START}/docs/..` })).toBeUndefined();
  });
  it('takes nothing from a malformed file or field: not a string, relative, a control or bidi character, too long', () => {
    expect(jobStateOf('{').worktree).toBeUndefined();
    expect(jobWorktreeOf(null)).toBeUndefined();
    expect(jobWorktreeOf([START, TREE])).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: 42 })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: ['x'], worktreePath: TREE })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: '' })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: 'docs/.claude/worktrees/x' })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: '~/work', worktreePath: TREE })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `${TREE}\n` })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `${TREE}\u202e` })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `/${'a'.repeat(PATH_MAX)}` })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `/${'a'.repeat(PATH_MAX - 1)}` })).toEqual({ path: `/${'a'.repeat(PATH_MAX - 1)}`, startedIn: START });
  });
  // The security review's L1: worktreePinOf() on the page drops a path with no last folder name, so the server does too.
  it('takes nothing when the worktree has no last folder name, as the page would name none', () => {
    expect(jobWorktreeOf({ cwd: START, worktreePath: '/' })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: '//' })).toBeUndefined();
    expect(jobWorktreeOf({ cwd: START, worktreePath: `${TREE}/` })).toEqual({ path: `${TREE}/`, startedIn: START });
  });
});

// W254, spike 025: the shapes Claude Code 2.1.345 wrote for a turn that ended asking a question, a
// permission prompt and an AskUserQuestion dialog. Made up values; only the fields replyWait() reads.
describe('parseReplyWait', () => {
  const ask = { needsAsk: { id: 'made-up-id', text: 'Red or blue?' } };
  it('is reply for a turn that ended asking you something', () => {
    expect(parseReplyWait(state(ask), SID)).toBe('reply');
    expect(jobStateOf(state(ask)).replyWait?.(SID)).toBe('reply');
  });
  it('is dialog at a permission prompt or an AskUserQuestion dialog', () => {
    expect(parseReplyWait(state({ state: 'working', needs: 'approve Bash: made-up' }), SID)).toBe('dialog');
    expect(parseReplyWait(state({ state: 'working', block: { questions: [] }, needs: 'answer: made-up' }), SID)).toBe('dialog');
    expect(parseReplyWait(state({ ...ask, block: { questions: [] } }), SID)).toBe('dialog');
  });
  it('is dialog when needs has a dialog prefix, even with the rest of a reply', () => {
    expect(parseReplyWait(state({ ...ask, needs: 'approve Bash: made-up' }), SID)).toBe('dialog');
    expect(parseReplyWait(state({ ...ask, needs: 'answer: made-up' }), SID)).toBe('dialog');
    expect(parseReplyWait(state({ ...ask, needs: 'Red or blue?' }), SID)).toBe('reply');
    expect(parseReplyWait(state({ ...ask, needs: 'approved the plan?' }), SID)).toBe('reply');
  });
  it('is reply only when no task is in flight or queued', () => {
    expect(parseReplyWait(state({ ...ask, inFlight: { tasks: 0 } }), SID)).toBe('reply');
    expect(parseReplyWait(state({ ...ask, inFlight: { tasks: 0, queued: 0 } }), SID)).toBe('reply');
    expect(parseReplyWait(state({ ...ask, inFlight: null }), SID)).toBe('reply');
    expect(parseReplyWait(state({ ...ask, inFlight: { tasks: 3 } }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, inFlight: { tasks: 0, queued: 1 } }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, inFlight: { tasks: '0' } }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, inFlight: {} }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, inFlight: 'busy' }), SID)).toBe('unknown');
  });
  it('is unknown for anything else, another session, or a file that is not JSON', () => {
    expect(parseReplyWait(state(), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, tempo: 'active' }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ ...ask, state: 'done' }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ needsAsk: 'not an object' }), SID)).toBe('unknown');
    expect(parseReplyWait(state(ask), '88888888-8888-4888-8888-888888888888')).toBe('unknown');
    expect(parseReplyWait('{', SID)).toBe('unknown');
    expect(jobStateOf('{').replyWait?.(SID)).toBe('unknown');
  });
  it('follows the latest session after /clear', () => {
    const NEW = '99999999-9999-4999-8999-999999999999';
    expect(parseReplyWait(state({ ...ask, resumeSessionId: NEW }), NEW)).toBe('reply');
    expect(parseReplyWait(state({ ...ask, resumeSessionId: NEW }), SID)).toBe('unknown');
  });
  it('reads the file each time, and is unknown when it is missing', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-reply-'));
    try {
      expect(await readReplyWait(SHORT, SID, { jobsDir: dir })).toBe('unknown');
      await mkdir(path.join(dir, SHORT));
      await writeFile(path.join(dir, SHORT, 'state.json'), state({ needsAsk: { id: 'x', text: 'y' } }));
      expect(await readReplyWait(SHORT, SID, { jobsDir: dir })).toBe('reply');
      await writeFile(path.join(dir, SHORT, 'state.json'), state({ state: 'working' }));
      expect(await readReplyWait(SHORT, SID, { jobsDir: dir })).toBe('dialog');
      expect(await readReplyWait('../x', SID, { jobsDir: dir })).toBe('unknown');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// W232: the tasks a job still runs, from inFlight and tempo, read fail-soft. Made-up values.
describe('parseJobClearState', () => {
  it('reads what a blocked job waits on and whether a task runs, from one parse (W232)', () => {
    expect(parseJobClearState(state({ state: 'done', tempo: 'idle' }), SID)).toEqual({ replyWait: 'unknown', inFlight: 'none' });
    expect(parseJobClearState(state({ state: 'done', tempo: 'idle', inFlight: { tasks: 0, queued: 0 } }), SID).inFlight).toBe('none');
    expect(parseJobClearState(state({ state: 'done', tempo: 'idle', inFlight: { tasks: 1, kinds: ['monitor', 'local_bash'] } }), SID).inFlight).toBe('some');
    expect(parseJobClearState(state({ state: 'done', inFlight: { tasks: 0, queued: 2 } }), SID).inFlight).toBe('some');
    expect(parseJobClearState(state({ state: 'blocked', tempo: 'blocked', needsAsk: {} }), SID)).toEqual({ replyWait: 'reply', inFlight: 'none' });
  });
  // W262: Monitors alone, nothing queued, once the turn has ended; the shape Claude Code 2.1.345 writes.
  it('says monitors when only Monitors run, nothing is queued and the turn has ended (W262)', () => {
    const monitors = { tasks: 1, queued: 0, kinds: ['monitor'], drainableMonitors: 0 };
    expect(parseJobClearState(state({ state: 'done', tempo: 'idle', inFlight: monitors }), SID)).toEqual({ replyWait: 'unknown', inFlight: 'monitors' });
    expect(parseJobClearState(state({ state: 'done', tempo: 'idle', inFlight: { tasks: 2, kinds: ['monitor'], drainableMonitors: 0 } }), SID).inFlight).toBe('monitors');
    // A dialog inside a turn is state working, tempo blocked (spike 025): a turn, never monitors (W262 review).
    expect(parseJobClearState(state({ state: 'working', tempo: 'blocked', needs: 'approve Bash', inFlight: monitors }), SID)).toEqual({ replyWait: 'dialog', inFlight: 'monitor-turn' });
    // Blocked on its reply with a Monitor running: the reply wait holds, and the tasks say monitors.
    expect(parseJobClearState(state({ state: 'blocked', tempo: 'blocked', needsAsk: {}, inFlight: monitors }), SID)).toEqual({ replyWait: 'reply', inFlight: 'monitors' });
    // A Monitor's event has started a turn.
    expect(parseJobClearState(state({ state: 'working', tempo: 'active', inFlight: monitors }), SID).inFlight).toBe('monitor-turn');
    expect(parseJobClearState(state({ state: 'blocked', tempo: 'active', needsAsk: {}, inFlight: monitors }), SID)).toEqual({ replyWait: 'unknown', inFlight: 'monitor-turn' });
    expect(parseJobClearState(state({ state: 'done', tempo: null, inFlight: monitors }), SID).inFlight).toBe('unknown');
    expect(parseJobClearState(state({ state: 'done', tempo: 'resting', inFlight: monitors }), SID).inFlight).toBe('unknown');
  });

  it('is not monitors for any other kind, a queued prompt, drainable monitors or odd kinds (W262)', () => {
    const at = (inFlight: unknown) => parseJobClearState(state({ state: 'done', tempo: 'idle', inFlight }), SID).inFlight;
    expect(at({ tasks: 2, kinds: ['monitor', 'artifact_watch'], drainableMonitors: 1 })).toBe('some');
    expect(at({ tasks: 1, queued: 1, kinds: ['monitor'] })).toBe('some');
    expect(at({ tasks: 1, kinds: ['monitor'], drainableMonitors: 1 })).toBe('some');
    expect(at({ tasks: 1, kinds: ['monitor'], drainableMonitors: '0' })).toBe('some');
    expect(at({ tasks: 1, kinds: [] })).toBe('some');
    expect(at({ tasks: 1 })).toBe('some');
    expect(at({ tasks: 1, kinds: 'monitor' })).toBe('some');
    expect(at({ tasks: 1, kinds: ['Monitor'] })).toBe('some');
    expect(at({ tasks: 1, kinds: ['monitor', null] })).toBe('some');
    // Strict (W262 review): drainableMonitors must be there at 0, no unknown key, no more kinds than tasks.
    expect(at({ tasks: 1, kinds: ['monitor'] })).toBe('some');
    expect(at({ tasks: 1, kinds: ['monitor'], drainableMonitors: 0, pendingEvents: 3 })).toBe('some');
    expect(at({ tasks: 1, kinds: ['monitor', 'monitor'], drainableMonitors: 0 })).toBe('some');
    expect(at({ tasks: 1e9, kinds: ['monitor'] })).toBe('some');
    expect(parseReplyWait(state({ state: 'blocked', tempo: 'blocked', needsAsk: {}, inFlight: { tasks: 1, kinds: ['monitor', 'local_agent'] } }), SID)).toBe('unknown');
    expect(parseReplyWait(state({ state: 'blocked', tempo: 'blocked', needsAsk: {}, inFlight: { tasks: 1, queued: 1, kinds: ['monitor'] } }), SID)).toBe('unknown');
  });

  it('is unknown for both when the file can\'t say: unparsable, another session\'s, or an odd inFlight', () => {
    expect(parseJobClearState('{', SID)).toEqual({ replyWait: 'unknown', inFlight: 'unknown' });
    expect(parseJobClearState(state({ state: 'done' }), 'another-session').inFlight).toBe('unknown');
    for (const inFlight of ['2', { tasks: -1 }, { tasks: 1.5 }, { tasks: '1' }, { tasks: 1, queued: 'x' }, []]) {
      expect(parseJobClearState(state({ state: 'done', inFlight }), SID).inFlight).toBe('unknown');
    }
  });
});

describe('parseJobTasks', () => {
  it('reads the count, the kinds and whether the turn ended, as W232 saw it', () => {
    expect(parseJobTasks(state({ state: 'working', tempo: 'idle', inFlight: { tasks: 2, kinds: ['monitor', 'artifact_watch'] } }), SID)).toEqual({ running: 2, kinds: ['monitor', 'artifact_watch'], turnEnded: true });
    expect(parseJobTasks(state({ tempo: 'blocked', inFlight: { tasks: 1, kinds: ['monitor'] } }), SID)).toEqual({ running: 1, kinds: ['monitor'], turnEnded: true });
    expect(parseJobTasks(state({ state: 'working', tempo: 'active', inFlight: { tasks: 1, queued: 2, kinds: ['monitor'] } }), SID)).toEqual({ running: 1, queued: 2, kinds: ['monitor'] });
    expect(parseJobTasks(state({ inFlight: { tasks: 0, queued: 1 } }), SID)).toEqual({ running: 0, queued: 1, kinds: [], turnEnded: true });
  });
  it('is undefined when nothing runs, inFlight is missing or odd, or the file is another session’s or not JSON', () => {
    expect(parseJobTasks(state({ inFlight: { tasks: 0 } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: 0, queued: 0 } }), SID)).toBeUndefined();
    expect(parseJobTasks(state(), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: null }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: 'busy' }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: [1] }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: '2' } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: -1 } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: 1.5 } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: 1e9 } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: 1, queued: 'x' } }), SID)).toBeUndefined();
    expect(parseJobTasks(state({ inFlight: { tasks: 1 } }), '88888888-8888-4888-8888-888888888888')).toBeUndefined();
    expect(parseJobTasks('{', SID)).toBeUndefined();
    expect(parseJobTasks('[]', SID)).toBeUndefined();
  });
  it('keeps the count but only well-formed kind names, at most JOB_KINDS_MAX, never other text', () => {
    const kinds = ['monitor', 'Monitor', 'artifact watch', 7, null, 'x'.repeat(40), '<b>', ...Array.from({ length: 20 }, () => 'background_shell')];
    const read = parseJobTasks(state({ inFlight: { tasks: 3, kinds } }), SID);
    expect(read?.running).toBe(3);
    expect(read?.kinds[0]).toBe('monitor');
    expect(read?.kinds.length).toBe(JOB_KINDS_MAX);
    expect(read?.kinds.every((kind) => kind === 'monitor' || kind === 'background_shell')).toBe(true);
    expect(parseJobTasks(state({ inFlight: { tasks: 1, kinds: 'monitor' } }), SID)).toEqual({ running: 1, kinds: [], turnEnded: true });
  });
  it('is on the parsed state, for the latest session', () => {
    expect(jobStateOf(state({ inFlight: { tasks: 1, kinds: ['monitor'] } })).tasks?.(SID)).toEqual({ running: 1, kinds: ['monitor'], turnEnded: true });
    expect(jobStateOf('not json').tasks?.(SID)).toBeUndefined();
  });
});

describe('parseJobState', () => {
  it("takes the job's needs line", () => {
    expect(parseJobState(state({ needs: 'Do you prefer tea or coffee?' }), SID)).toEqual({ kind: 'needs', text: 'Do you prefer tea or coffee?' });
  });

  it('is none for a file with no line, an empty one, or null', () => {
    expect(parseJobState(state(), SID)).toEqual({ kind: 'none' });
    expect(parseJobState(state({ needs: '' }), SID)).toEqual({ kind: 'none' });
    expect(parseJobState(state({ needs: '  \n\t ' }), SID)).toEqual({ kind: 'none' });
    expect(parseJobState(state({ needs: null }), SID)).toEqual({ kind: 'none' });
  });

  it('is none for the start placeholder, trimmed and in any case (spike 006, finding 2)', () => {
    for (const needs of ['send a prompt to start', '  Send a prompt to start\n', 'SEND A PROMPT TO START']) {
      expect(parseJobState(state({ needs }), SID), needs).toEqual({ kind: 'none' });
    }
    // Only the placeholder itself: a line that says more is an ask.
    expect(parseJobState(state({ needs: 'send a prompt to start the migration?' }), SID)).toEqual({
      kind: 'needs',
      text: 'send a prompt to start the migration?',
    });
  });

  it("is unknown for a file written for another session, or that doesn't name one", () => {
    expect(parseJobState(state({ sessionId: '88888888-8888-4888-8888-888888888888', needs: 'Tea?' }), SID)).toEqual({ kind: 'unknown' });
    expect(parseJobState(JSON.stringify({ needs: 'Tea?' }), SID)).toEqual({ kind: 'unknown' });
    expect(parseJobState(state({ sessionId: 42 }), SID)).toEqual({ kind: 'unknown' });
  });

  it("is unknown for a file that isn't a JSON object, or whose line isn't a string", () => {
    for (const text of ['', '{', 'not json', '[]', 'null', '"a string"', '42']) {
      expect(parseJobState(text, SID), text).toEqual({ kind: 'unknown' });
    }
    expect(parseJobState(state({ needs: 42 }), SID)).toEqual({ kind: 'unknown' });
    expect(parseJobState(state({ needs: { text: 'Tea?' } }), SID)).toEqual({ kind: 'unknown' });
  });
});

describe("a job's one PR, from its children (W170)", () => {
  // Shaped like Claude Code 2.1.316's `children`, `{ kind, id, href }`, with made-up repos.
  const child = (n: number, repo = 'example/demo-app') => ({ kind: 'pr', id: String(n), href: `https://github.com/${repo}/pull/${n}` });

  it('takes the one PR its children link, beside its line or none', () => {
    const demo = { repo: 'example/demo-app', number: 6089 };
    expect(parseJobState(state({ state: 'done', children: [child(6089)] }), SID)).toEqual({ kind: 'none', pr: demo, prs: [demo] });
    const lower = { repo: 'example/demo-app', number: 42 };
    expect(parseJobState(state({ needs: 'Tea?', children: [child(42, 'Example/Demo-App')] }), SID)).toEqual({ kind: 'needs', text: 'Tea?', pr: lower, prs: [lower] });
    // The same PR twice is still one.
    expect(onlyPrOf([child(7), child(7)])).toEqual({ repo: 'example/demo-app', number: 7 });
  });

  it('takes none for more than one PR, or none at all', () => {
    expect(onlyPrOf([child(7), child(8)])).toBeUndefined();
    expect(onlyPrOf([child(7), child(7, 'example/other')])).toBeUndefined();
    expect(onlyPrOf([])).toBeUndefined();
    // Every one is still in prs (W225).
    expect(parseJobState(state({ children: [child(7), child(8)] }), SID)).toEqual({
      kind: 'none',
      prs: [
        { repo: 'example/demo-app', number: 7 },
        { repo: 'example/demo-app', number: 8 },
      ],
    });
  });

  it('lists every PR its children link, each once, in order (W225)', () => {
    expect(prsOf([child(7), child(8, 'example/other'), child(7), { kind: 'frame', href: 'https://example.com/' }])).toEqual([
      { repo: 'example/demo-app', number: 7 },
      { repo: 'example/other', number: 8 },
    ]);
    expect(prsOf([])).toEqual([]);
    expect(prsOf({})).toEqual([]);
    expect(prsOf(Array.from({ length: CHILDREN_MAX + 1 }, () => child(7)))).toEqual([]);
  });

  it('passes over what isn’t a PR URL, or isn’t a pr entry, without making the file unknown', () => {
    const others = [
      { kind: 'frame', id: 'plan.html', href: 'https://example.com/plan.html', title: 'A made-up frame' },
      { kind: 'pr', id: '9', href: 'https://github.com/example/demo-app/pull/9/files' },
      { kind: 'pr', id: '9', href: 'http://github.com/example/demo-app/pull/9' },
      { kind: 'pr', id: '9', href: 'https://github.example.com/example/demo-app/pull/9' },
      { kind: 'pr', id: '9', href: 'https://github.com/example/../pull/9' },
      { kind: 'pr', id: '9', href: 'https://github.com/example/demo-app/pull/0' },
      { kind: 'pr', id: '9', href: 'javascript:alert(1)' },
      { kind: 'pr', id: '9', href: 42 },
      { kind: 'pr', id: '9' },
      'https://github.com/example/demo-app/pull/9',
      null,
    ];
    expect(onlyPrOf(others)).toBeUndefined();
    expect(onlyPrOf([...others, child(6089)])).toEqual({ repo: 'example/demo-app', number: 6089 });
    expect(parseJobState(state({ needs: 'Tea?', children: others }), SID)).toEqual({ kind: 'needs', text: 'Tea?' });
  });

  it('takes none from children that aren’t an array, or are too many to look at', () => {
    for (const children of [{}, { pr: child(7) }, 'https://github.com/example/demo-app/pull/7', 7, null]) {
      expect(onlyPrOf(children), JSON.stringify(children)).toBeUndefined();
      expect(parseJobState(state({ children }), SID)).toEqual({ kind: 'none' });
    }
    expect(onlyPrOf(Array.from({ length: CHILDREN_MAX + 1 }, () => child(7)))).toBeUndefined();
    expect(onlyPrOf(Array.from({ length: CHILDREN_MAX }, () => child(7)))).toEqual({ repo: 'example/demo-app', number: 7 });
  });

  it('is unknown for another session’s file, whatever its children say', () => {
    expect(parseJobState(state({ sessionId: '88888888-8888-4888-8888-888888888888', children: [child(7)] }), SID)).toEqual({ kind: 'unknown' });
  });
});

describe('needsText', () => {
  it('trims, and puts the line on one line', () => {
    expect(needsText('  Which\nbranch,\tmain\r\nor next?  ')).toBe('Which branch, main or next?');
  });

  it('removes control characters and terminal escapes', () => {
    expect(needsText('\u001b[31mRed\u001b[0m alert\u0007 \u0000now\u007f\u0085?')).toBe('Red alert now?');
    expect(needsText('\u001b]0;a title\u0007Pick one?')).toBe('Pick one?');
  });

  it('removes bidi marks, embeddings, overrides and isolates, so the line reads as it is', () => {
    const bidi = ['\u061c', '\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069'];
    expect(needsText(`Run ${bidi.join('')}the made-up check?`)).toBe('Run the made-up check?');
    expect(needsText('Open \u202egnp.exe\u202c?')).toBe('Open gnp.exe?');
  });

  it(`cuts the line to ${NEEDS_MAX} characters`, () => {
    const cut = needsText(`${'word '.repeat(100)}end?`);
    expect(cut.length).toBeLessThanOrEqual(NEEDS_MAX);
    expect(cut.endsWith('…')).toBe(true);
    expect(needsText('x'.repeat(1_000_000)).length).toBe(NEEDS_MAX);
  });
});

describe('createJobReader', () => {
  let jobsDir: string;

  beforeEach(async () => {
    jobsDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-jobs-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await chmod(path.join(jobsDir, SHORT, 'state.json'), 0o600).catch(() => undefined);
    await rm(jobsDir, { recursive: true, force: true });
  });

  async function writeJob(text: string, shortId = SHORT): Promise<string> {
    const folder = path.join(jobsDir, shortId);
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, 'state.json');
    await writeFile(file, text);
    return file;
  }

  it("reads a job's line from its folder", async () => {
    await writeJob(state({ needs: 'Do you prefer tea or coffee?' }));
    expect(await createJobReader({ jobsDir }).read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Do you prefer tea or coffee?' });
  });

  it('is unknown for a missing file or folder, never throwing', async () => {
    const reader = createJobReader({ jobsDir });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'unknown' });
    expect(await createJobReader({ jobsDir: path.join(jobsDir, 'nowhere') }).read(SHORT, SID)).toEqual({ kind: 'unknown' });
  });

  it('is unknown for a file it cannot read, one that is a folder, and one that is too big', async () => {
    const file = await writeJob(state({ needs: 'Tea?' }));
    if (process.getuid?.() !== 0) {
      await chmod(file, 0o000);
      expect(await createJobReader({ jobsDir }).read(SHORT, SID)).toEqual({ kind: 'unknown' });
      await chmod(file, 0o600);
    }
    await mkdir(path.join(jobsDir, 'folder1', 'state.json'), { recursive: true });
    expect(await createJobReader({ jobsDir }).read('folder1', SID)).toEqual({ kind: 'unknown' });
    await writeJob(state({ needs: 'Tea?', padding: 'x'.repeat(JOB_FILE_MAX_BYTES) }), 'big1');
    expect(await createJobReader({ jobsDir }).read('big1', SID)).toEqual({ kind: 'unknown' });
  });

  it('is unknown for a malformed file, or one for another session', async () => {
    await writeJob('{"sessionId": "77777777-');
    expect(await createJobReader({ jobsDir }).read(SHORT, SID)).toEqual({ kind: 'unknown' });
    await writeJob(state({ needs: 'Tea?' }));
    expect(await createJobReader({ jobsDir }).read(SHORT, '88888888-8888-4888-8888-888888888888')).toEqual({ kind: 'unknown' });
  });

  it("never reads outside its directory: a short id that isn't one safe folder name is unknown", async () => {
    await writeFile(path.join(jobsDir, 'state.json'), state({ needs: 'Tea?' }));
    const reader = createJobReader({ jobsDir: path.join(jobsDir, 'jobs') });
    for (const shortId of ['', '.', '..', '../x', 'a/b', '-rf', 'a\u0000b']) {
      expect(await reader.read(shortId, SID), JSON.stringify(shortId)).toEqual({ kind: 'unknown' });
    }
  });

  /** Sets a file's mtime, in ms since the epoch. */
  const touch = (file: string, ms: number) => utimes(file, new Date(ms), new Date(ms));

  it("doesn't parse a file again while its size and mtime are unchanged", async () => {
    const file = await writeJob(state({ needs: 'Tea or coffee?' }));
    const written = Date.parse('2026-10-27T12:00:00.000Z');
    await touch(file, written);
    const reader = createJobReader({ jobsDir, now: () => written + 60_000 });
    const parse = vi.spyOn(JSON, 'parse');
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or coffee?' });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or coffee?' });
    expect(parse).toHaveBeenCalledTimes(1);

    // The same size, a new mtime: read again.
    await writeFile(file, state({ needs: 'Tea or juice??' }));
    await touch(file, written + 1000);
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or juice??' });
    expect(parse).toHaveBeenCalledTimes(2);

    // A stop clears the line (spike 007, finding 3).
    await writeFile(file, state({ state: 'stopped', detail: 'stopped' }));
    await touch(file, written + 2000);
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'none' });
    expect(parse).toHaveBeenCalledTimes(3);
  });

  it(`parses a file changed in the last ${CACHE_SETTLE_MS} ms again, so a same-size rewrite in one mtime tick isn't missed`, async () => {
    const file = await writeJob(state({ needs: 'Tea or coffee?' }));
    const written = Date.parse('2026-10-27T12:00:00.000Z');
    await touch(file, written);
    let now = written + 500;
    const reader = createJobReader({ jobsDir, now: () => now });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or coffee?' });
    // Rewritten at the same size, its mtime the same as before.
    await writeFile(file, state({ needs: 'Tea or juice??' }));
    await touch(file, written);
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or juice??' });
    // Once it has settled, the cache holds: no parse at all.
    now = written + CACHE_SETTLE_MS;
    const parse = vi.spyOn(JSON, 'parse');
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or juice??' });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea or juice??' });
    expect(parse).not.toHaveBeenCalled();
  });

  it('is unknown at once for a FIFO, rather than waiting for a writer that never comes', async () => {
    await mkdir(path.join(jobsDir, SHORT), { recursive: true });
    execFileSync('mkfifo', [path.join(jobsDir, SHORT, 'state.json')]);
    const started = performance.now();
    expect(await createJobReader({ jobsDir }).read(SHORT, SID)).toEqual({ kind: 'unknown' });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('is unknown for a state.json that is a symlink, and for a job folder that is one', async () => {
    const elsewhere = path.join(jobsDir, 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, 'state.json'), state({ needs: 'Tea?' }));
    await mkdir(path.join(jobsDir, 'link1'));
    await symlink(path.join(elsewhere, 'state.json'), path.join(jobsDir, 'link1', 'state.json'));
    expect(await createJobReader({ jobsDir }).read('link1', SID)).toEqual({ kind: 'unknown' });
    await symlink(elsewhere, path.join(jobsDir, 'link2'));
    expect(await createJobReader({ jobsDir }).read('link2', SID)).toEqual({ kind: 'unknown' });
    // The real folder itself reads.
    expect(await createJobReader({ jobsDir }).read('elsewhere', SID)).toEqual({ kind: 'needs', text: 'Tea?' });
  });

  it('reads through a jobs folder that is itself a symlink, as a linked ~/.claude is', async () => {
    await writeJob(state({ needs: 'Tea?' }));
    const linked = `${jobsDir}-link`;
    await symlink(jobsDir, linked);
    try {
      expect(await createJobReader({ jobsDir: linked }).read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea?' });
    } finally {
      await rm(linked, { force: true });
    }
  });

  it('checks the session id on every read, cached or not', async () => {
    await writeJob(state({ needs: 'Tea?' }));
    const reader = createJobReader({ jobsDir });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea?' });
    expect(await reader.read(SHORT, '88888888-8888-4888-8888-888888888888')).toEqual({ kind: 'unknown' });
    expect(await reader.read(SHORT, SID)).toEqual({ kind: 'needs', text: 'Tea?' });
  });

  it('forgets a job not retained, so it is parsed again when it comes back', async () => {
    const file = await writeJob(state({ needs: 'Tea?' }));
    await touch(file, Date.parse('2026-10-27T12:00:00.000Z'));
    const reader = createJobReader({ jobsDir });
    const parse = vi.spyOn(JSON, 'parse');
    await reader.read(SHORT, SID);
    reader.retain(new Set([SHORT]));
    await reader.read(SHORT, SID);
    expect(parse).toHaveBeenCalledTimes(1);
    reader.retain(new Set());
    await reader.read(SHORT, SID);
    expect(parse).toHaveBeenCalledTimes(2);
  });
});

// W129, the re-review's L1: a stopped job's saved permission mode, for a resume's card. The flags as
// Claude Code 2.1.316 saved them for a made-up job started with `--permission-mode plan`.
describe('parseSavedPermission', () => {
  it("keeps a bypassed mode whatever's beside it, an unknown mode included (#133's re-check)", () => {
    expect(parseSavedPermission(state(['--dangerously-skip-permissions', '--permission-mode', 'newmode']), SID)).toEqual({ kind: 'mode', mode: 'bypassPermissions' });
    expect(parseSavedPermission(state(['--permission-mode', 'newmode', '--dangerously-skip-permissions']), SID)).toEqual({ kind: 'mode', mode: 'bypassPermissions' });
    expect(parseSavedPermission(state(['--permission-mode', 'newmode', '--permission-mode', 'plan']), SID)).toEqual({ kind: 'unknown' });
  });

  const state = (respawnFlags: unknown, sessionId = SID) => JSON.stringify({ sessionId, respawnFlags });

  it('takes --permission-mode, in either spelling, when it’s one of Claude Code’s modes', () => {
    expect(parseSavedPermission(state(['--name', 'pitwall-test-perm', '--permission-mode', 'plan', '--model', 'haiku']), SID)).toEqual({ kind: 'mode', mode: 'plan' });
    expect(parseSavedPermission(state(['--permission-mode=acceptEdits']), SID)).toEqual({ kind: 'mode', mode: 'acceptEdits' });
    expect(parseSavedPermission(state(['--permission-mode', 'bypassPermissions']), SID)).toEqual({ kind: 'mode', mode: 'bypassPermissions' });
  });

  it('reads --dangerously-skip-permissions as bypassPermissions, whatever mode is beside it', () => {
    expect(parseSavedPermission(state(['--dangerously-skip-permissions']), SID)).toEqual({ kind: 'mode', mode: 'bypassPermissions' });
    expect(parseSavedPermission(state(['--dangerously-skip-permissions', '--permission-mode', 'plan']), SID)).toEqual({ kind: 'mode', mode: 'bypassPermissions' });
    // Allowing it isn't using it.
    expect(parseSavedPermission(state(['--allow-dangerously-skip-permissions']), SID)).toEqual({ kind: 'unset' });
  });

  it('is unset with no permission flag, as spike 006 saw for a job saved with none', () => {
    expect(parseSavedPermission(state([]), SID)).toEqual({ kind: 'unset' });
    expect(parseSavedPermission(state(['--name', 'n', '--model', 'haiku']), SID)).toEqual({ kind: 'unset' });
  });

  it('is unknown for anything else: another session’s file, no flags, flags not strings, a mode it doesn’t know, a missing value, bad JSON', () => {
    for (const text of [
      state(['--permission-mode', 'plan'], 'another-session'),
      JSON.stringify({ sessionId: SID }),
      state('--permission-mode plan'),
      state(['--permission-mode', 1]),
      state(['--permission-mode', 'yolo']),
      state(['--permission-mode']),
      state(['--permission-mode=\u001b[31mplan']),
      state(Array.from({ length: 201 }, () => '--verbose')),
      '{',
    ]) {
      expect(parseSavedPermission(text, SID), text).toEqual({ kind: 'unknown' });
    }
  });
});

describe('readSavedPermission', () => {
  let jobsDir: string;
  beforeEach(async () => {
    jobsDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-jobs-'));
  });
  afterEach(async () => {
    await rm(jobsDir, { recursive: true, force: true });
  });

  it('reads the job’s own state.json by the adapter’s rules, and fails soft', async () => {
    await mkdir(path.join(jobsDir, SHORT));
    await writeFile(path.join(jobsDir, SHORT, 'state.json'), JSON.stringify({ sessionId: SID, respawnFlags: ['--permission-mode', 'plan'] }));
    expect(await readSavedPermission(SHORT, SID, { jobsDir })).toEqual({ kind: 'mode', mode: 'plan' });
    expect(await readSavedPermission(SHORT, 'another-session', { jobsDir })).toEqual({ kind: 'unknown' });
    expect(await readSavedPermission('missing0', SID, { jobsDir })).toEqual({ kind: 'unknown' });
    expect(await readSavedPermission('../escape', SID, { jobsDir })).toEqual({ kind: 'unknown' });
    // A symlinked job folder isn't followed.
    await symlink(path.join(jobsDir, SHORT), path.join(jobsDir, 'linked00'));
    expect(await readSavedPermission('linked00', SID, { jobsDir })).toEqual({ kind: 'unknown' });
  });
});

describe('the job’s session ids (W167)', () => {
  const FIRST = '11111111-1111-4111-8111-111111111111';
  const LATEST = '22222222-2222-4222-8222-222222222222';

  it('takes the first and the latest id, only when each is a canonical UUID', () => {
    expect(parseJobSessionIds(JSON.stringify({ sessionId: FIRST, resumeSessionId: LATEST }))).toEqual({ first: FIRST, latest: LATEST });
    expect(parseJobSessionIds(JSON.stringify({ sessionId: FIRST }))).toEqual({ first: FIRST });
    expect(parseJobSessionIds(JSON.stringify({ sessionId: FIRST, resumeSessionId: FIRST }))).toEqual({ first: FIRST });
    // An id that would be a file name or a path is never taken.
    expect(parseJobSessionIds(JSON.stringify({ sessionId: FIRST, resumeSessionId: '../../x' }))).toEqual({ first: FIRST });
    expect(parseJobSessionIds(JSON.stringify({ sessionId: 'deploy', resumeSessionId: LATEST }))).toBeUndefined();
    expect(parseJobSessionIds('not json')).toBeUndefined();
    expect(parseJobSessionIds('[]')).toBeUndefined();
  });

  it('reads a job’s file, and nothing for a missing job or an unsafe short id', async () => {
    const jobsDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-job-ids-'));
    try {
      await mkdir(path.join(jobsDir, 'abc12345'));
      await writeFile(path.join(jobsDir, 'abc12345', 'state.json'), JSON.stringify({ sessionId: FIRST, resumeSessionId: LATEST, linkScanPath: '/etc/passwd' }));
      expect(await readJobSessionIds('abc12345', { jobsDir })).toEqual({ first: FIRST, latest: LATEST });
      expect(await readJobSessionIds('missing1', { jobsDir })).toBeUndefined();
      expect(await readJobSessionIds('../abc12345', { jobsDir })).toBeUndefined();
    } finally {
      await rm(jobsDir, { recursive: true, force: true });
    }
  });
});

describe("a job's state is read for its latest session after /clear (W228)", () => {
  const NEW = '88888888-8888-4888-8888-888888888888';
  const PR = [{ kind: 'pr', href: 'https://github.com/example/repo/pull/7' }];
  const fields = (extra: Record<string, unknown>) => JSON.stringify({ sessionId: SID, needs: 'Go ahead?', children: PR, respawnFlags: ['--permission-mode', 'plan'], ...extra });
  const NEEDS = { kind: 'needs', text: 'Go ahead?', pr: { repo: 'example/repo', number: 7 }, prs: [{ repo: 'example/repo', number: 7 }] };

  it('uses sessionId when there is no resumeSessionId', () => {
    expect(parseJobState(fields({}), SID)).toEqual(NEEDS);
    expect(parseJobState(fields({}), NEW)).toEqual({ kind: 'unknown' });
  });

  it('reads the file for the session resumeSessionId names', () => {
    expect(parseJobState(fields({ resumeSessionId: NEW }), NEW)).toEqual(NEEDS);
    expect(parseSavedPermission(fields({ resumeSessionId: NEW }), NEW)).toEqual({ kind: 'mode', mode: 'plan' });
  });

  it('gives the job’s first session nothing once the job has resumed', () => {
    expect(parseJobState(fields({ resumeSessionId: NEW }), SID)).toEqual({ kind: 'unknown' });
    expect(parseSavedPermission(fields({ resumeSessionId: NEW }), SID)).toEqual({ kind: 'unknown' });
  });

  it.each([[''], [42], [null], ['x'], ['../../etc/passwd'], ['a'.repeat(200)], ['abcdefgh'], ['88888888-8888-4888-8888-88888888888']])('falls back to sessionId for a malformed resumeSessionId (%j)', (bad) => {
    expect(latestSessionIdOf({ sessionId: SID, resumeSessionId: bad })).toBe(SID);
    expect(parseJobState(fields({ resumeSessionId: bad }), SID)).toEqual(NEEDS);
  });
});

describe('createJobReader().state() (W245)', () => {
  let jobsDir: string;
  const LATEST = '88888888-8888-4888-8888-888888888888';

  beforeEach(async () => {
    jobsDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-jobs-state-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(jobsDir, { recursive: true, force: true });
  });

  const writeJob = async (text: string) => {
    await mkdir(path.join(jobsDir, SHORT), { recursive: true });
    await writeFile(path.join(jobsDir, SHORT, 'state.json'), text);
  };

  it("gives the file's first and latest session, and its needs for the latest only, from one parse", async () => {
    const file = path.join(jobsDir, SHORT, 'state.json');
    await writeJob(state({ resumeSessionId: LATEST, needs: 'Tea?' }));
    await utimes(file, new Date(Date.parse('2026-10-27T12:00:00.000Z')), new Date(Date.parse('2026-10-27T12:00:00.000Z')));
    const reader = createJobReader({ jobsDir });
    const parse = vi.spyOn(JSON, 'parse');
    const job = await reader.state!(SHORT);
    expect(job?.ids).toEqual({ first: SID, latest: LATEST });
    expect(job?.needs(LATEST)).toEqual({ kind: 'needs', text: 'Tea?' });
    expect(job?.needs(SID)).toEqual({ kind: 'unknown' });
    // read() shares the cache: the file isn't parsed again.
    expect(await reader.read(SHORT, LATEST)).toEqual({ kind: 'needs', text: 'Tea?' });
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('is undefined for a file that is missing or a symlink, and names no ids for a malformed one', async () => {
    const reader = createJobReader({ jobsDir });
    expect(await reader.state!(SHORT)).toBeUndefined();
    expect(await reader.state!('../x')).toBeUndefined();
    await writeJob('{"sessionId":');
    expect((await reader.state!(SHORT))?.ids).toBeUndefined();
    await rm(path.join(jobsDir, SHORT, 'state.json'));
    await writeFile(path.join(jobsDir, 'elsewhere.json'), state({ resumeSessionId: LATEST }));
    await symlink(path.join(jobsDir, 'elsewhere.json'), path.join(jobsDir, SHORT, 'state.json'));
    expect(await reader.state!(SHORT)).toBeUndefined();
  });
});

describe('a job’s intent and status line (W241)', () => {
  it('takes intent and detail as plain text, cut, and leaves them out when they aren’t strings', () => {
    expect(jobTextOf({ intent: 'Reply to https://made-up.slack.com/archives/C0MADEUP1/p1765145000123456\n\u001b[31mnow', detail: ' Drafting\u202e the reply ' })).toEqual({
      intent: 'Reply to https://made-up.slack.com/archives/C0MADEUP1/p1765145000123456 now',
      detail: 'Drafting the reply',
    });
    expect(jobTextOf({ intent: 'x'.repeat(INTENT_MAX * 2), detail: 'y'.repeat(DETAIL_MAX * 2) })).toMatchObject({ intent: expect.stringMatching(new RegExp(`^.{1,${INTENT_MAX}}$`)) as unknown, detail: expect.stringMatching(new RegExp(`^.{1,${DETAIL_MAX}}$`)) as unknown });
    expect(jobTextOf({ intent: 7, detail: null })).toBeUndefined();
    expect(jobTextOf({ intent: '  ' })).toBeUndefined();
    expect(jobTextOf('not a file')).toBeUndefined();
    // On the parsed file, whatever session it names, and without making its needs unknown.
    const state = jobStateOf(JSON.stringify({ sessionId: '11111111-1111-4111-8111-111111111111', needs: 'Say yes', intent: 'Do the thing', detail: 'Working' }));
    expect(state.text).toEqual({ intent: 'Do the thing', detail: 'Working' });
    expect(state.needs('11111111-1111-4111-8111-111111111111')).toMatchObject({ kind: 'needs', text: 'Say yes' });
    expect(jobStateOf('{').text).toBeUndefined();
  });
});
