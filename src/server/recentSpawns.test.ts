// RecentSpawns: the short ids pitwall started a moment ago, and the name it started each with (W267's review, L1).
import { describe, expect, it } from 'vitest';
import { RECENT_SPAWN_MS, RecentSpawns } from './recentSpawns.js';

describe('RecentSpawns', () => {
  it('keeps the name pitwall started a short id with, only while the spawn counts as recent', () => {
    let now = 1_000_000;
    const spawns = new RecentSpawns(() => now);
    spawns.noteName('aaaaaaaa', 'pitwall-test-early');
    expect(spawns.nameOf('aaaaaaaa')).toBeUndefined();
    spawns.add('aaaaaaaa');
    spawns.noteName('aaaaaaaa', 'pitwall-test-worker');
    spawns.add('bbbbbbbb');
    expect(spawns.nameOf('aaaaaaaa')).toBe('pitwall-test-worker');
    expect(spawns.nameOf('bbbbbbbb')).toBeUndefined();
    now += RECENT_SPAWN_MS;
    expect(spawns.has('aaaaaaaa')).toBe(false);
    expect(spawns.nameOf('aaaaaaaa')).toBeUndefined();
  });
});
