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

  it("drops every resume past its window as it records a new one, and a lead left with none (W269's re-review)", () => {
    const resumes = new LeadResumes();
    resumes.record(LEAD, 'first', T0);
    resumes.record(OTHER, 'other', T0 + 1000);
    expect(resumes.size).toBe(2);
    resumes.record(LEAD, 'second', T0 + LEAD_RESUME_WINDOW_MS + 500);
    // LEAD's first is past its window; OTHER's is still in it.
    expect(resumes.size).toBe(2);
    expect(resumes.inWindow(LEAD, T0 + 10)).toBe(false);
    expect(resumes.inWindow(OTHER, T0 + 2000)).toBe(true);
    resumes.record(LEAD, 'third', T0 + 3 * LEAD_RESUME_WINDOW_MS);
    expect(resumes.size).toBe(1);
    expect(resumes.inWindow(OTHER, T0 + 2000)).toBe(false);
  });
});
