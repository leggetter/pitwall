// A running job Claude Code calls done (W249): "Turn ended" until a recap of pitwall's has read its newest
// reply, then the recap decides. Made-up sessions only.
import { describe, expect, it } from 'vitest';
import type { RecapSummary, SessionSummary } from './protocol.js';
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

  it('leaves a finished job, an ended session and one whose process is gone as they were', () => {
    expect(statusBadge(job({ finished: true, alive: false }))).toEqual({ status: 'done', label: 'Done', look: 'subtle-success' });
    expect(statusBadge(job({ finished: true, alive: false, recap: recap({ waitingOn: 'CI', stale: true }) })).status).toBe('done');
    expect(isTurnEnded(job({ alive: false }))).toBe(false);
    expect(statusBadge(job({ ended: true, alive: false, finished: true })).status).toBe('ended');
  });

  it('is only for state done', () => {
    expect(isTurnEnded(job({ state: 'working' }))).toBe(false);
    expect(isTurnEnded(job({ state: 'stopped' }))).toBe(false);
  });
});
