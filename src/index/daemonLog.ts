// The daemon-log adapter (W268). `claude stop` leaves a job Claude Code calls `done` at `done`, with the
// same listing, `state.json`, `timeline.jsonl` and transcript as a job whose process ended by itself
// (W252's check on Claude Code 2.1.345; W268's on 2.1.352). The one place that tells them apart is the
// background daemon's own log, `<configDir>/daemon.log`, which writes one line as each job's process ends:
//
//   [2026-12-17T20:00:44.910Z] [bg] bg settled 462c2fb4 (killed)    after `claude stop` on a running job
//   [2026-12-17T20:00:48.420Z] [bg] bg settled 820c408f (done)      after its process ended any other way,
//                                                                   such as the daemon's idle exit, which
//                                                                   writes `bg retire <id>: idle-prompt, …` first
//   [2026-12-17T19:59:54.700Z] [bg] bg claimed-spare 820c408f (shell)   as a job's process starts, a resume too
//
// It's internal and undocumented, so everything that reads it lives here and fails soft: a file that's
// missing, unreadable, not a regular file of this user's, or writable by others gives no lines, and a line that doesn't match one of the three shapes exactly is skipped. Only the short id, the time and
// the word in brackets are taken; nothing else in the log is read into pitwall, and none of it is shown.
// `claude stop` on a job whose process has already ended prints "stopped" and writes nothing, here or
// anywhere else: that stop can't be seen.
//
// A group-writable log is read (W268's review): Claude Code makes it with the user's umask, and under umask
// 002, common on Linux with a private group per user, every log would be group-writable, so refusing it
// turned W268 off with no sign. The worst a writer could do is list a job `stopped` or keep it `done`, and
// with a private group only this user's own code can write it, which could change any of pitwall's inputs.
// A log others can write is still refused.
//
// The file is read on from where the last read stopped: the first read takes its last
// DAEMON_LOG_FIRST_READ_BYTES, later reads only what was added, at most DAEMON_LOG_READ_MAX_BYTES, and a
// file that's been replaced or cut short is read again from its tail. A line not yet ended with a newline
// waits for the next read. At most DAEMON_LOG_JOBS_MAX jobs are held, the oldest-written going first.
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { defaultConfigDir } from './transcripts.js';

/** How a job's process last ended, by the daemon's log, and when. */
export interface DaemonSettle {
  /** 'killed': `claude stop` ended it. 'done': it ended any other way. */
  how: 'killed' | 'done';
  /** Milliseconds since the epoch. */
  atMs: number;
}

export interface DaemonLogReader {
  /** Each job's last end since its process last started, by short id, read on from the last call. Never throws. */
  settles(): Promise<ReadonlyMap<string, DaemonSettle>>;
}

export interface DaemonLogOptions {
  /** Default `<configDir>/daemon.log`. */
  file?: string;
}

/** The first read's size: the log grows about 2 KB a day, so months of it. */
export const DAEMON_LOG_FIRST_READ_BYTES = 2 * 1024 * 1024;
/** The most one later read takes; a larger gap is read from its tail. */
export const DAEMON_LOG_READ_MAX_BYTES = 1024 * 1024;
/** The most jobs held. */
export const DAEMON_LOG_JOBS_MAX = 10_000;

const SETTLED = /^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)\] \[bg\] bg settled ([0-9a-f]{8}) \((killed|done)\)$/;
const STARTED = /^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)\] \[bg\] bg (?:claimed-spare|spawned) ([0-9a-f]{8}) \([a-z]{1,16}\)$/;

/** Applies one line to `jobs`: a settle sets the job's end, a start clears it. Anything else changes nothing. */
export function applyDaemonLine(jobs: Map<string, DaemonSettle>, line: string): void {
  const settled = SETTLED.exec(line);
  if (settled !== null) {
    const atMs = Date.parse(settled[1] as string);
    if (!Number.isFinite(atMs)) return;
    const id = settled[2] as string;
    // Re-inserted, so the Map's order is the order written, and the bound drops the oldest.
    jobs.delete(id);
    jobs.set(id, { how: settled[3] as DaemonSettle['how'], atMs });
    while (jobs.size > DAEMON_LOG_JOBS_MAX) jobs.delete(jobs.keys().next().value as string);
    return;
  }
  const started = STARTED.exec(line);
  if (started !== null) jobs.delete(started[2] as string);
}

export function createDaemonLogReader(options: DaemonLogOptions = {}): DaemonLogReader {
  const file = options.file ?? path.join(defaultConfigDir(), 'daemon.log');
  const jobs = new Map<string, DaemonSettle>();
  /** Which file was read, so a replaced one is read again. */
  let identity: string | undefined;
  /** Where the next read starts: just past the last whole line taken. */
  let offset = 0;

  async function readOn(): Promise<void> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      const uid = process.getuid?.();
      if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o002) !== 0) return;
      const id = `${stat.dev}:${stat.ino}`;
      if (id !== identity || stat.size < offset) {
        // A new file, or one cut short: start again from its tail.
        identity = id;
        jobs.clear();
        offset = Math.max(0, stat.size - DAEMON_LOG_FIRST_READ_BYTES);
      } else if (stat.size - offset > DAEMON_LOG_READ_MAX_BYTES) {
        offset = stat.size - DAEMON_LOG_READ_MAX_BYTES;
      }
      const length = stat.size - offset;
      if (length <= 0) return;
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await handle.read(buffer, read, length - read, offset + read);
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      const end = buffer.subarray(0, read).lastIndexOf(0x0a);
      if (end < 0) return;
      const text = buffer.subarray(0, end).toString('utf8');
      // A read that started mid-file may start mid-line: that piece doesn't start with a time, so it doesn't match.
      for (const line of text.split('\n')) applyDaemonLine(jobs, line);
      offset += end + 1;
    } catch {
      // Missing or unreadable: what was read before stands.
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  return {
    async settles() {
      await readOn();
      return jobs;
    },
  };
}
