// clearVerdict() (W232, W254): the one rule for when Clear and continue may type into a running job, which the
// server applies from fresh reads and the index puts on the snapshot for the hand-off's card.
import { describe, expect, it } from 'vitest';
import { clearVerdict, type ClearCheck } from './handoff.js';

const check = (overrides: Partial<ClearCheck>): ClearCheck => ({ replyWait: 'unknown', inFlight: 'none', ...overrides });

describe('clearVerdict', () => {
  // W262: Claude Code lists a job whose turn ended with only Monitors running as done or blocked, and busy.
  describe('a job whose only running tasks are Monitors (W262)', () => {
    it('is ok once the turn has ended, listed done or blocked on its reply, busy or idle', () => {
      expect(clearVerdict(check({ state: 'done', status: 'busy', inFlight: 'monitors' }))).toBe('ok');
      expect(clearVerdict(check({ state: 'done', status: 'idle', inFlight: 'monitors' }))).toBe('ok');
      expect(clearVerdict(check({ state: 'blocked', status: 'busy', inFlight: 'monitors', replyWait: 'reply' }))).toBe('ok');
      expect(clearVerdict(check({ state: 'blocked', status: 'idle', inFlight: 'monitors', replyWait: 'reply' }))).toBe('ok');
    });

    it('is working once a Monitor event has started a turn, whatever the listing says', () => {
      for (const state of ['done', 'blocked', 'working']) expect(clearVerdict(check({ state, status: 'busy', inFlight: 'monitor-turn', replyWait: 'reply' }))).toBe('working');
    });

    it('still refuses when the listing says working, at a dialog, or unconfirmed', () => {
      expect(clearVerdict(check({ state: 'working', status: 'busy', inFlight: 'monitors' }))).toBe('tasks');
      expect(clearVerdict(check({ state: 'blocked', status: 'busy', inFlight: 'monitors', replyWait: 'dialog' }))).toBe('dialog');
      expect(clearVerdict(check({ state: 'blocked', status: 'busy', inFlight: 'monitors', replyWait: 'unknown' }))).toBe('unconfirmed');
      expect(clearVerdict(check({ state: 'blocked', status: 'waiting', inFlight: 'monitors', replyWait: 'reply' }))).toBe('dialog');
      expect(clearVerdict(check({ state: 'blocked', status: 'busy', waitingFor: 'permission prompt', inFlight: 'monitors', replyWait: 'reply' }))).toBe('dialog');
      expect(clearVerdict(check({ state: 'failed', status: 'busy', inFlight: 'monitors' }))).toBe('not-idle');
      // A listing that still says done while state.json says a dialog is up: the dialog wins (W262 review).
      expect(clearVerdict(check({ state: 'done', status: 'busy', inFlight: 'monitors', replyWait: 'dialog' }))).toBe('dialog');
      expect(clearVerdict(check({ state: 'done', status: 'idle', inFlight: 'monitors', waitingFor: 'permission prompt' }))).toBe('dialog');
    });

    it('still treats busy as busy without Monitors alone: other tasks, nothing in flight, or an unreadable file', () => {
      expect(clearVerdict(check({ state: 'done', status: 'busy', inFlight: 'some' }))).toBe('tasks');
      expect(clearVerdict(check({ state: 'done', status: 'busy', inFlight: 'none' }))).toBe('not-idle');
      expect(clearVerdict(check({ state: 'done', status: 'busy', inFlight: 'unknown' }))).toBe('not-idle');
      expect(clearVerdict(check({ state: 'blocked', status: 'busy', inFlight: 'unknown', replyWait: 'reply' }))).toBe('tasks');
    });
  });

  it('is ok for a job done and idle with nothing in flight', () => {
    expect(clearVerdict(check({ state: 'done', status: 'idle' }))).toBe('ok');
  });

  it('is tasks for a job done and idle with a task in flight, or listed working once its turn ended', () => {
    expect(clearVerdict(check({ state: 'done', status: 'idle', inFlight: 'some' }))).toBe('tasks');
    // The case W232 came from: listed working and busy, its turn ended, a Monitor and an artifact watch still running.
    expect(clearVerdict(check({ state: 'working', status: 'busy', inFlight: 'some' }))).toBe('tasks');
  });

  it('is working for a job in a turn with nothing in flight', () => {
    expect(clearVerdict(check({ state: 'working', status: 'busy' }))).toBe('working');
    expect(clearVerdict(check({ state: 'working', status: 'busy', inFlight: 'unknown' }))).toBe('working');
  });

  it('is ok for a job blocked on its reply only when state.json says so too', () => {
    expect(clearVerdict(check({ state: 'blocked', status: 'idle', replyWait: 'reply' }))).toBe('ok');
    expect(clearVerdict(check({ state: 'blocked', status: 'idle', replyWait: 'unknown' }))).toBe('unconfirmed');
    expect(clearVerdict(check({ state: 'blocked', status: 'idle', replyWait: 'dialog' }))).toBe('dialog');
  });

  it('is dialog for a job the listing says waits at a prompt or dialog, whatever state.json says', () => {
    expect(clearVerdict(check({ state: 'blocked', status: 'waiting', waitingFor: 'permission prompt', replyWait: 'reply' }))).toBe('dialog');
    expect(clearVerdict(check({ state: 'blocked', status: 'idle', waitingFor: 'permission prompt', replyWait: 'reply' }))).toBe('dialog');
  });

  it('is tasks for a job blocked and busy: a task still runs', () => {
    expect(clearVerdict(check({ state: 'blocked', status: 'busy', replyWait: 'reply' }))).toBe('tasks');
  });

  it('is unconfirmed when state.json is unreadable, for a job done and idle or blocked on its reply', () => {
    expect(clearVerdict({ state: 'done', status: 'idle', replyWait: 'unknown', inFlight: 'unknown' })).toBe('unconfirmed');
    expect(clearVerdict({ state: 'blocked', status: 'idle', replyWait: 'unknown', inFlight: 'unknown' })).toBe('unconfirmed');
    expect(clearVerdict(check({ state: 'blocked', status: undefined }))).toBe('unconfirmed');
  });

  it('is not-idle for any other state', () => {
    expect(clearVerdict(check({ state: 'done', status: 'busy' }))).toBe('not-idle');
    expect(clearVerdict(check({ state: 'failed', status: 'idle' }))).toBe('not-idle');
    expect(clearVerdict(check({ state: 'stopped' }))).toBe('not-idle');
    expect(clearVerdict(check({}))).toBe('not-idle');
  });
});
