// A running job Claude Code calls done (W249): "Turn ended" until a recap of pitwall's has read its newest
// reply, then the recap decides. Made-up sessions only.
import { describe, expect, it } from 'vitest';
import type { RecapSummary, SessionSummary } from './protocol.js';
import { indexNeedsYou, needsAttention } from './needsYou.js';
import { isTurnEnded, statusBadge } from './sessionState.js';

const NOW = Date.parse('2026-12-09T16:30:00Z');

const job = (extra: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: '00000000-0000-4000-8000-000000000249',
  name: 'pitwall-test-turn-ended',
  kind: 'background',
  cwd: '/made-up/work/repo',
  pid: 4000,
  alive: true,
  state: 'done',
  startedAt: new Date(NOW - 3_600_000).toISOString(),
  stale: false,
  finished: false,
  transcript: 'ok',
  lastActivityAt: new Date(NOW - 60_000).toISOString(),
  ...extra,
});

const recap = (extra: Partial<RecapSummary> = {}): RecapSummary => ({ waitingOn: 'nothing', title: 'Made-up work', forYou: 0, at: new Date(NOW).toISOString(), source: 'pitwall', ...extra });
const TURN_ENDED = { status: 'turn-ended', label: 'Turn ended', look: 'subtle-neutral' };

describe('a running job Claude Code calls done (W249)', () => {
  it('shows Turn ended with no recap, as with --no-recaps', () => {
    expect(isTurnEnded(job())).toBe(true);
    expect(statusBadge(job())).toEqual(TURN_ENDED);
  });

  it('shows Turn ended while its recap is older than its newest activity, whatever the recap says', () => {
    for (const waitingOn of ['nothing', 'CI', 'someone else'] as const) {
      expect(statusBadge(job({ recap: recap({ waitingOn, stale: true }) })), waitingOn).toEqual(TURN_ENDED);
    }
  });

  it("shows Turn ended with only Claude Code's away_summary, which says nothing of what's left", () => {
    expect(statusBadge(job({ recap: recap({ source: 'claude-code' }) }))).toEqual(TURN_ENDED);
  });

  it('lets a recap that has read the newest reply decide: Done when it leaves nothing', () => {
    expect(isTurnEnded(job({ recap: recap() }))).toBe(false);
    expect(statusBadge(job({ recap: recap() }))).toEqual({ status: 'done', label: 'Done', look: 'subtle-success' });
  });

  it("lets a fresh recap that waits elsewhere show W170's badge", () => {
    expect(statusBadge(job({ recap: recap({ waitingOn: 'CI' }) }))).toEqual({ status: 'waiting-on', label: 'Waiting on CI', look: 'subtle-neutral' });
  });

  it("lets a fresh recap that waits on you show Waiting on you, through the index's reason", () => {
    const waiting = job({ recap: recap({ waitingOn: 'you', forYou: 1, next: 'Ask for review' }), needsYou: { reason: 'recap', text: 'Ask for review' } });
    expect(statusBadge(waiting)).toMatchObject({ status: 'recap', label: 'Waiting on you' });
  });

  it('keeps a question it asked and a failure ahead of it', () => {
    expect(statusBadge(job({ needsYou: { reason: 'asked' } })).status).toBe('asked');
    expect(statusBadge(job({ state: 'failed' })).status).toBe('failed');
  });

  it('leaves an ended session and one whose process is gone but not finished as they were', () => {
    expect(isTurnEnded(job({ alive: false }))).toBe(false);
    expect(statusBadge(job({ ended: true, alive: false, finished: true })).status).toBe('ended');
  });

  it('is only for state done', () => {
    expect(isTurnEnded(job({ state: 'working' }))).toBe(false);
    expect(isTurnEnded(job({ state: 'stopped' }))).toBe(false);
  });
});

// W252: a job that finished `done` (its process gone, not stopped or failed) keeps its own Needs you reasons.
describe('a job that finished in state done (W252)', () => {
  const ended = (extra: Partial<SessionSummary> = {}) => job({ alive: false, pid: undefined, finished: true, finishedRecently: true, ...extra });
  const DONE = { status: 'done', label: 'Done', look: 'subtle-success' };

  it('keeps Needs you and Asked you when its last turn asked you something', () => {
    const asked = ended({ askedYou: { reason: 'question', excerpt: 'Shall I go ahead?' }, needsYou: { reason: 'asked' } });
    expect(needsAttention(asked)).toBe(true);
    expect(statusBadge(asked)).toEqual({ status: 'asked', label: 'Asked you', look: 'subtle-warning' });
  });

  it("keeps Needs you and Waiting on you when its recap's to-do is for you", () => {
    const todo = ended({ recap: recap({ waitingOn: 'you', forYou: 1, next: 'Merge the PR' }), needsYou: { reason: 'recap', text: 'Merge the PR' } });
    expect(needsAttention(todo)).toBe(true);
    expect(statusBadge(todo)).toMatchObject({ status: 'recap', label: 'Waiting on you' });
  });

  it('shows Turn ended, not a green Done, when no recap of pitwall has read its last reply', () => {
    for (const each of [ended(), ended({ recap: recap({ stale: true }) }), ended({ recap: recap({ source: 'claude-code' }) })]) {
      expect(isTurnEnded(each)).toBe(true);
      expect(statusBadge(each)).toEqual(TURN_ENDED);
      expect(needsAttention(each)).toBe(false);
    }
  });

  it('shows Done, and leaves Needs you, when nothing asked and a recap that has read it leaves nothing for you', () => {
    expect(statusBadge(ended({ recap: recap() }))).toEqual(DONE);
    expect(needsAttention(ended({ recap: recap() }))).toBe(false);
    expect(statusBadge(ended({ recap: recap({ waitingOn: 'CI' }) })).status).toBe('waiting-on');
  });

  it('leaves Needs you when it was stopped or failed, whatever it asked', () => {
    for (const state of ['stopped', 'failed'] as const) {
      const asked = ended({ state, askedYou: { reason: 'question', excerpt: 'Shall I go ahead?' }, needsYou: { reason: 'asked' } });
      expect(indexNeedsYou(asked), state).toBe(false);
      expect(isTurnEnded(asked), state).toBe(false);
      expect(statusBadge(asked).status, state).toBe(state);
    }
  });

  it("is plain Done, out of Needs you, once its last activity is over 7 days old (W252's review)", () => {
    const old = (extra: Partial<SessionSummary> = {}) => ended({ finishedRecently: undefined, ...extra });
    const asked = old({ askedYou: { reason: 'question', excerpt: 'Shall I go ahead?' }, needsYou: { reason: 'asked' } });
    expect(indexNeedsYou(asked)).toBe(false);
    expect(isTurnEnded(old())).toBe(false);
    expect(statusBadge(old())).toEqual(DONE);
    expect(statusBadge(old({ recap: recap({ stale: true }) }))).toEqual(DONE);
  });

  it('can be snoozed out of Needs you, keeping its badge outlined', () => {
    const snoozed = ended({ needsYou: { reason: 'asked' }, snoozed: { until: new Date(NOW + 3_600_000).toISOString() } as SessionSummary['snoozed'] });
    expect(needsAttention(snoozed)).toBe(false);
    expect(statusBadge(snoozed)).toMatchObject({ status: 'asked', look: 'outline', setAside: true });
  });
});
