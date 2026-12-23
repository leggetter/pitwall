// pitwall's own Stop, kept across restarts (W268). `claude stop` leaves a job Claude Code calls `done`
// at `done` (W252's check, Claude Code 2.1.345; again on 2.1.352), so the index notes each Stop pitwall
// ran (Indexer.noteStopped()) and lists the job as `stopped` while its process stays gone
// (stoppedHere() in index.ts). W252 kept the notes in memory only, so a restart brought every job
// pitwall had stopped back into Needs you. They're kept in
//
//   $PITWALL_HOME/stop-notes.json, 0600: { "v": 1, "stops": { "<session id>": <ms since the epoch> } }
//
// Session ids and times only. At most STOP_NOTES_MAX, the newest kept; one older than
// STOP_NOTE_MAX_AGE_MS goes, since a finished job keeps its own Needs you reasons only for that long
// (keepsOwnNeeds(), `finishedRecently`), so an older note changes nothing. The index still drops a note
// when the job runs again or its transcript has activity after the stop, and when it's no longer listed.
//
// Read back as untrusted: opened without following a link or blocking on a FIFO, a regular file of this
// user's, not writable by group or others, at most STOP_NOTES_MAX_BYTES; each entry a session UUID and a
// finite time, anything else skipped. Written by a new file and a rename, after reading the file again and
// merging it, the newer time winning, so a second pitwall on the same home doesn't drop this one's notes;
// a note this pitwall forgot (forget(), for the job's own reason: a resume, or activity after the stop) isn't
// brought back from the file unless the file's is a later stop. A note the index pruned only because this
// pitwall doesn't list the job, such as a pitwall with other roots, isn't forgotten, so the file keeps it
// for the pitwall that does (W268's review). Fails
// soft: a file that can't be read is no notes, and a failed write keeps the notes in memory for the run.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from './guards.js';
import { STALE_AFTER_MS } from './summaries.js';
import { isSessionUuid } from './transcripts.js';

/** The file's name in pitwall's home. */
export const STOP_NOTES_FILE = 'stop-notes.json';
/** The most notes kept: each is a Stop you clicked in the last week. */
export const STOP_NOTES_MAX = 500;
/** A file over this is read as no notes: 500 entries are about 30 KB. */
export const STOP_NOTES_MAX_BYTES = 64 * 1024;
/** A note older than this is dropped: the age a finished job stops keeping its own Needs you reasons (W252). */
export const STOP_NOTE_MAX_AGE_MS = STALE_AFTER_MS;

export interface StopNoteStore {
  /** The notes in the file, session id to the stop's time, none older than the cutoff at `nowMs`. Never throws. */
  load(nowMs: number): Map<string, number>;
  /** Writes `stops`, merged with the file as above; false when it couldn't be written. Never throws. */
  save(stops: ReadonlyMap<string, number>, nowMs: number): boolean;
  /**
   * Notes that the stop at `atMs` of `sessionId` no longer holds, for the job's own reason (a resume, or
   * transcript activity after it), so the next save doesn't keep the file's copy of it. Never throws.
   */
  forget(sessionId: string, atMs: number): void;
}

/** The newest STOP_NOTES_MAX of `entries` no older than the cutoff, the later time winning for an id. */
function bounded(entries: Iterable<[string, number]>, nowMs: number): Map<string, number> {
  const newest = new Map<string, number>();
  for (const [id, at] of entries) {
    if (at < nowMs - STOP_NOTE_MAX_AGE_MS) continue;
    const held = newest.get(id);
    if (held === undefined || at > held) newest.set(id, at);
  }
  return new Map([...newest].sort((a, b) => b[1] - a[1]).slice(0, STOP_NOTES_MAX));
}

/** The entries in `file`, or none when it's missing, too large, not ours, not 0600-safe or not valid. */
export function readStopNotes(file: string): Array<[string, number]> {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid) || (stat.mode & 0o022) !== 0 || stat.size > STOP_NOTES_MAX_BYTES) return [];
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (count === 0) break;
      read += count;
    }
    const body: unknown = JSON.parse(buffer.subarray(0, read).toString('utf8'));
    if (!isRecord(body) || body.v !== 1 || !isRecord(body.stops)) return [];
    const entries: Array<[string, number]> = [];
    for (const [id, at] of Object.entries(body.stops)) {
      if (isSessionUuid(id) && typeof at === 'number' && Number.isFinite(at)) entries.push([id, at]);
    }
    return entries;
  } catch {
    // Missing, unreadable or not JSON: no notes.
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The store for `file`, in a folder made 0700 if it's missing. */
export function createStopNoteStore(file: string): StopNoteStore {
  /** Notes the index forgot, by the time of the stop forgotten: the file's note for one is kept only if it's later. */
  const dropped = new Map<string, number>();
  return {
    load(nowMs) {
      return bounded(readStopNotes(file), nowMs);
    },
    forget(sessionId, atMs) {
      if (!Number.isFinite(atMs)) return;
      dropped.set(sessionId, Math.max(atMs, dropped.get(sessionId) ?? atMs));
    },
    save(stops, nowMs) {
      const theirs = readStopNotes(file).filter(([id, at]) => !stops.has(id) && !(at <= (dropped.get(id) ?? Number.NEGATIVE_INFINITY)));
      const merged = bounded([...stops, ...theirs], nowMs);
      for (const [id, at] of [...dropped]) if (at < nowMs - STOP_NOTE_MAX_AGE_MS || dropped.size > STOP_NOTES_MAX) dropped.delete(id);
      const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(temporary, `${JSON.stringify({ v: 1, stops: Object.fromEntries(merged) })}\n`, { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
        return true;
      } catch {
        try {
          unlinkSync(temporary);
        } catch {
          // Never written.
        }
        return false;
      }
    },
  };
}
