import { describe, expect, it } from 'vitest';
import { autoContinueCardNote, autoContinuedText } from './spinOff.js';

describe('the automatic Clear and continue (W217 option A)', () => {
  it("says on the card when it will continue, or that it was held at the cap, for the card's proposal only", () => {
    expect(autoContinueCardNote({ kind: 'waiting', key: 'k1', at: '2026-12-11T12:00:30.000Z' }, 'k1')).toMatch(/^Continues automatically at .*pick Ask under Hand-off for this thread/);
    expect(autoContinueCardNote({ kind: 'held', key: 'k1', cap: 3 }, 'k1')).toMatch(/3 times in a row with no message from you/);
    expect(autoContinueCardNote({ kind: 'waiting', key: 'k1', at: '2026-12-11T12:00:30.000Z' }, 'k2')).toBeUndefined();
    expect(autoContinueCardNote({ kind: 'continued', from: 'a', at: '2026-12-11T12:00:30.000Z', inRow: 1 }, 'k1')).toBeUndefined();
    expect(autoContinuedText('pitwall-test-job', 2)).toContain('automatically, with no click (2 in a row)');
  });
});
