import { appendFile, chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyDaemonLine, createDaemonLogReader, DAEMON_LOG_FIRST_READ_BYTES, DAEMON_LOG_JOBS_MAX, type DaemonSettle } from './daemonLog.js';

// Made-up short ids, in the shapes Claude Code 2.1.352's daemon writes (W268's check).
const settled = (time: string, id: string, how: string) => `[${time}] [bg] bg settled ${id} (${how})\n`;
const claimed = (time: string, id: string) => `[${time}] [bg] bg claimed-spare ${id} (shell)\n`;
const T1 = '2026-12-17T20:00:44.910Z';
const T2 = '2026-12-17T20:05:00.000Z';

describe('applyDaemonLine (W268)', () => {
  it("takes a settle's id, time and outcome, and a start clears it", () => {
    const jobs = new Map<string, DaemonSettle>();
    applyDaemonLine(jobs, settled(T1, 'aaaa1111', 'killed').trim());
    applyDaemonLine(jobs, settled(T1, 'bbbb2222', 'done').trim());
    expect(jobs.get('aaaa1111')).toEqual({ how: 'killed', atMs: Date.parse(T1) });
    expect(jobs.get('bbbb2222')).toEqual({ how: 'done', atMs: Date.parse(T1) });
    applyDaemonLine(jobs, claimed(T2, 'aaaa1111').trim());
    applyDaemonLine(jobs, `[${T2}] [bg] bg spawned bbbb2222 (fleet)`);
    expect(jobs.size).toBe(0);
  });

  it('skips every other line, and a near miss', () => {
    const jobs = new Map<string, DaemonSettle>();
    for (const line of [
      `[${T1}] [bg] bg retire aaaa1111: idle-prompt, idle 6h`,
      `[${T1}] [supervisor] shutting down (cause=upgrade, uptime=1s, leases=0, live_workers=1)`,
      `[${T1}] [bg] bg settled aaaa1111 (exploded)`,
      `[${T1}] [bg] bg settled AAAA1111 (killed)`,
      `[${T1}] [bg] bg settled aaaa1111 (killed) and more`,
      `[not a time] [bg] bg settled aaaa1111 (killed)`,
      `[2026-13-45T99:99:99Z] [bg] bg settled aaaa1111 (killed)`,
      ` [${T1}] [bg] bg settled aaaa1111 (killed)`,
      '',
    ]) applyDaemonLine(jobs, line);
    expect(jobs.size).toBe(0);
  });

  it('holds at most DAEMON_LOG_JOBS_MAX jobs, the oldest written going first', () => {
    const jobs = new Map<string, DaemonSettle>();
    for (let n = 0; n <= DAEMON_LOG_JOBS_MAX; n++) applyDaemonLine(jobs, settled(T1, n.toString(16).padStart(8, '0'), 'done').trim());
    expect(jobs.size).toBe(DAEMON_LOG_JOBS_MAX);
    expect(jobs.has('00000000')).toBe(false);
  });
});

describe('createDaemonLogReader (W268)', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-daemon-log-'));
    file = path.join(dir, 'daemon.log');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads on from where it stopped, and waits for a line to end', async () => {
    await writeFile(file, claimed(T1, 'aaaa1111') + settled(T1, 'aaaa1111', 'killed'), { mode: 0o644 });
    const reader = createDaemonLogReader({ file });
    expect((await reader.settles()).get('aaaa1111')?.how).toBe('killed');
    // Half a line: not taken until it ends.
    await appendFile(file, claimed(T2, 'aaaa1111').slice(0, 20));
    expect((await reader.settles()).get('aaaa1111')?.how).toBe('killed');
    await appendFile(file, claimed(T2, 'aaaa1111').slice(20) + settled(T2, 'aaaa1111', 'done'));
    expect((await reader.settles()).get('aaaa1111')).toEqual({ how: 'done', atMs: Date.parse(T2) });
  });

  it('reads a replaced or shortened file again from the start', async () => {
    await writeFile(file, settled(T1, 'aaaa1111', 'killed') + settled(T1, 'bbbb2222', 'killed'));
    const reader = createDaemonLogReader({ file });
    expect((await reader.settles()).size).toBe(2);
    await rm(file);
    await writeFile(file, settled(T2, 'cccc3333', 'done'));
    expect([...(await reader.settles()).keys()]).toEqual(['cccc3333']);
  });

  it("takes only a big file's tail on the first read", async () => {
    const padding = `[${T1}] [supervisor] auth: token still valid\n`;
    await writeFile(file, settled(T1, 'aaaa1111', 'killed') + padding.repeat(Math.ceil(DAEMON_LOG_FIRST_READ_BYTES / padding.length) + 1) + settled(T2, 'bbbb2222', 'killed'));
    const jobs = await createDaemonLogReader({ file }).settles();
    expect([...jobs.keys()]).toEqual(['bbbb2222']);
  });

  it('gives nothing for a missing file, a link, or one others can write, and never throws', async () => {
    expect((await createDaemonLogReader({ file }).settles()).size).toBe(0);
    await writeFile(path.join(dir, 'real.log'), settled(T1, 'aaaa1111', 'killed'));
    await symlink(path.join(dir, 'real.log'), file);
    expect((await createDaemonLogReader({ file }).settles()).size).toBe(0);
    const writable = path.join(dir, 'writable.log');
    await writeFile(writable, settled(T1, 'aaaa1111', 'killed'));
    await chmod(writable, 0o666);
    expect((await createDaemonLogReader({ file: writable }).settles()).size).toBe(0);
    expect((await createDaemonLogReader({ file: dir }).settles()).size).toBe(0);
  });

  it("reads a group-writable log, as umask 002 makes it (W268's review)", async () => {
    const shared = path.join(dir, 'group.log');
    await writeFile(shared, settled(T1, 'aaaa1111', 'killed'));
    await chmod(shared, 0o664);
    expect([...(await createDaemonLogReader({ file: shared }).settles()).keys()]).toEqual(['aaaa1111']);
  });
});
