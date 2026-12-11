import { describe, expect, it } from 'vitest';
import { AUTO_MANUAL_NOTE, autoContinueCardNote, autoContinuedText, autoFailedText } from './spinOff.js';
import { isSessionClearing, serverClearingIds, setServerClearing } from './useClearAndContinue.js';

describe('the automatic Clear and continue (W217 option A)', () => {
  it("says on the card when it will continue, or that it was held at the cap, for the card's proposal only", () => {
    expect(autoContinueCardNote({ kind: 'waiting', key: 'k1', at: '2026-12-11T12:00:30.000Z' }, 'k1')).toMatch(/^Continues automatically at .*pick Ask under Hand-off for this thread/);
    expect(autoContinueCardNote({ kind: 'held', key: 'k1', cap: 3 }, 'k1')).toMatch(/3 times in a row with no message from you/);
    expect(autoContinueCardNote({ kind: 'waiting', key: 'k1', at: '2026-12-11T12:00:30.000Z' }, 'k2')).toBeUndefined();
    expect(autoContinueCardNote({ kind: 'continued', from: 'a', at: '2026-12-11T12:00:30.000Z', inRow: 1 }, 'k1')).toBeUndefined();
    expect(autoContinuedText('pitwall-test-job', 2)).toContain('automatically, with no click (2 in a row)');
  });

  it('says why a recap-quoted hand-off waits for a click, and when the daily limit held one (the xhigh review)', () => {
    expect(autoContinueCardNote({ kind: 'manual', key: 'k1' }, 'k1')).toBe(AUTO_MANUAL_NOTE);
    expect(AUTO_MANUAL_NOTE).toContain("Continues automatically only from the session's own hand-off block");
    expect(autoContinueCardNote({ kind: 'held', key: 'k1', cap: 20, perDay: true }, 'k1')).toMatch(/20 sessions with no click in the last 24 hours/);
    expect(autoFailedText('pitwall-test-job')).toContain("won't be tried again with no click");
  });

  it("treats a session the server is clearing as clearing, for the Terminal tab's keys (L1)", () => {
    setServerClearing(['s1']);
    expect(isSessionClearing('s1')).toBe(true);
    expect(isSessionClearing('s2')).toBe(false);
    setServerClearing([]);
    expect(isSessionClearing('s1')).toBe(false);
  });

  it("holds both the job's session and the one it moves from, so a Terminal tab on the old session is held too (the re-review)", () => {
    const ids = serverClearingIds([
      { sessionId: 'new', autoContinue: { kind: 'running', from: 'old' } },
      { sessionId: 'other', autoContinue: { kind: 'continued', from: 'x', at: '2026-12-11T12:00:00.000Z', inRow: 1 } },
      { sessionId: 'plain' },
    ]);
    expect(ids).toEqual(['new', 'old']);
    setServerClearing(ids);
    expect(isSessionClearing('old')).toBe(true);
    setServerClearing([]);
  });

  it("shows no countdown on the card for a recap-quoted hand-off (the re-review)", () => {
    const waiting = { kind: 'waiting' as const, key: 'k1', at: '2026-12-11T12:00:30.000Z' };
    expect(autoContinueCardNote(waiting, 'k1', true)).toBeUndefined();
    expect(autoContinueCardNote(waiting, 'k1', false)).toMatch(/^Continues automatically/);
  });
});
