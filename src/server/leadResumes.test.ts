// pitwall's own record of the leads it resumed with a notice (W269): the window, the trim and the pruning.
import { describe, expect, it } from 'vitest';
import { LEAD_RESUME_WINDOW_MS, LeadResumes } from './leadResumes.js';

const LEAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('LeadResumes (W269)', () => {
  it('matches the exact text within the window, either side trimmed', () => {
    const resumes = new LeadResumes();
    resumes.record(LEAD, '  the notice\n', T0);
    expect(resumes.matches(LEAD, 'the notice', iso(T0 + 1000))).toBe(true);
    expect(resumes.matches(LEAD, '\nthe notice  ', iso(T0 + 1000))).toBe(true);
    expect(resumes.matches(LEAD, 'the notice', iso(T0 + LEAD_RESUME_WINDOW_MS + 1))).toBe(false);
    expect(resumes.matches(LEAD, 'the notice', iso(T0 - 1))).toBe(false);
    expect(resumes.matches(LEAD, 'another', iso(T0 + 1000))).toBe(false);
    expect(resumes.matches(OTHER, 'the notice', iso(T0 + 1000))).toBe(false);
  });

  it("keeps a resume after its window has passed, since its notice can stay the lead's newest prompt for hours (W269's fresh security re-review, Medium)", () => {
    const resumes = new LeadResumes();
    resumes.record(LEAD, 'first', T0);
    // Another resume, of another lead or of the same one, ten minutes later.
    resumes.record(OTHER, 'other', T0 + 10 * 60_000);
    resumes.record(LEAD, 'second', T0 + 10 * 60_000);
    expect(resumes.inWindow(LEAD, T0 + 30_000)).toBe(true);
    expect(resumes.matches(LEAD, 'first', iso(T0 + 30_000))).toBe(true);
  });

  it("forgets a resume refused with nothing run, by its time, so refusals can't push out one still needed (W269's second fresh re-review, Low)", () => {
    const resumes = new LeadResumes();
    resumes.record(LEAD, 'ran', T0);
    for (let i = 1; i <= 20; i++) {
      resumes.record(LEAD, `refused ${i}`, T0 + i * 1000);
      resumes.forget(LEAD, T0 + i * 1000);
    }
    expect(resumes.matches(LEAD, 'ran', iso(T0 + 500))).toBe(true);
    resumes.forget(LEAD, T0);
    expect(resumes.inWindow(LEAD, T0 + 500)).toBe(false);
    resumes.forget(OTHER, T0);
  });
});
