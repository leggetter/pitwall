// What pitwall keeps of the supervisor between runs (M5, W113): its Claude Code session id, so the
// next run resumes the same conversation (spike 009, finding 2), and the version of the system
// prompt that conversation started with, since the prompt is frozen at its first request. Since W179
// (the supervisor keeps its conversation short), two more, so a new run knows when to start a new
// conversation before it resumes a long one: the tokens of context its newest call carried, and the
// ids of the sessions you asked it about with Ask the supervisor. Nothing else: no message, no
// answer, no name and no time.
//
//   $PITWALL_HOME/supervisor/state.json   0600    {"sessionId":"<uuid>","promptVersion":1,
//                                                  "contextTokens":84000,"about":["<uuid>"]}
//
// Written by rename, so a reader sees the old file or the new one, never half of one. Read
// strictly: a file that's missing, a symbolic link, not a regular file, too big or not exactly
// this shape counts as none, and the supervisor starts a new conversation. Writing fails soft: the
// session id in memory still holds for this run. New conversation (W136) removes the file, which
// fails soft too: the supervisor remembers for the rest of the run that the conversation was left.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '../index/guards.js';
import { isSessionUuid } from '../index/transcripts.js';

/** The state file's name in the supervisor's folder. */
export const SUPERVISOR_STATE_FILE = 'state.json';

/** The most read of it: a real one is under 1,000 bytes. */
const MAX_BYTES = 4096;

/** The most session ids `about` keeps, the newest: 20 ids are about 800 bytes. */
export const SUPERVISOR_ABOUT_MAX = 20;

/** The largest `contextTokens` taken: Claude Code's largest context window is 1M tokens. */
const MAX_CONTEXT_TOKENS = 10_000_000;

export interface SupervisorRecord {
  /** The conversation's Claude Code session id, a canonical UUID, as `--resume` takes it. */
  sessionId: string;
  /** SUPERVISOR_PROMPT_VERSION when the conversation started. */
  promptVersion: number;
  /** The tokens of context its newest call carried (W179), when known. */
  contextTokens?: number;
  /** The sessions you asked it about in this conversation (W179), oldest first, at most SUPERVISOR_ABOUT_MAX. */
  about?: string[];
}

/** Where the record is kept. */
export interface SupervisorStateStore {
  /** The record on file, or undefined when there's none that can be used. Never throws. */
  read(): SupervisorRecord | undefined;
  /** Replaces it. Never throws; false when it couldn't be written. */
  write(record: SupervisorRecord): boolean;
  /** Forgets it, for New conversation (W136): no record afterwards. Never throws; false when it couldn't be removed. */
  clear(): boolean;
}

/** A store in memory only, for tests. */
export function memoryState(initial?: SupervisorRecord): SupervisorStateStore & { current(): SupervisorRecord | undefined } {
  let record = initial === undefined ? undefined : { ...initial };
  return {
    read: () => (record === undefined ? undefined : { ...record }),
    write(next) {
      record = { ...next };
      return true;
    },
    clear() {
      record = undefined;
      return true;
    },
    current: () => (record === undefined ? undefined : { ...record }),
  };
}

/** A record read from the file, checked: `sessionId` and `promptVersion`, and `contextTokens` and `about` if there, nothing else; else undefined. */
export function parseSupervisorRecord(text: string): SupervisorRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (!Object.hasOwn(parsed, 'sessionId') || !Object.hasOwn(parsed, 'promptVersion')) return undefined;
  if (Object.keys(parsed).some((key) => !['sessionId', 'promptVersion', 'contextTokens', 'about'].includes(key))) return undefined;
  const { sessionId, promptVersion, contextTokens, about } = parsed;
  if (typeof sessionId !== 'string' || !isSessionUuid(sessionId)) return undefined;
  if (typeof promptVersion !== 'number' || !Number.isSafeInteger(promptVersion) || promptVersion < 1) return undefined;
  const record: SupervisorRecord = { sessionId, promptVersion };
  if (Object.hasOwn(parsed, 'contextTokens')) {
    if (typeof contextTokens !== 'number' || !Number.isSafeInteger(contextTokens) || contextTokens < 0 || contextTokens > MAX_CONTEXT_TOKENS) return undefined;
    record.contextTokens = contextTokens;
  }
  if (Object.hasOwn(parsed, 'about')) {
    if (!Array.isArray(about) || about.length > SUPERVISOR_ABOUT_MAX || !about.every((id) => typeof id === 'string' && isSessionUuid(id))) return undefined;
    record.about = [...new Set(about as string[])];
  }
  return record;
}

/** What write() puts in the file: the record's own keys, in order, and nothing else. */
export function serializeSupervisorRecord(record: SupervisorRecord): string {
  return `${JSON.stringify({
    sessionId: record.sessionId,
    promptVersion: record.promptVersion,
    ...(record.contextTokens === undefined ? {} : { contextTokens: record.contextTokens }),
    ...(record.about === undefined || record.about.length === 0 ? {} : { about: record.about.slice(-SUPERVISOR_ABOUT_MAX) }),
  })}\n`;
}

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** The file in `dir`, the supervisor's folder, which the caller has made 0700. `log` hears about a failed write, in pitwall's words. */
export function supervisorStateFile(dir: string, log: (message: string) => void = () => undefined): SupervisorStateStore {
  const file = path.join(dir, SUPERVISOR_STATE_FILE);
  return {
    read() {
      let fd: number;
      try {
        fd = openSync(file, READ_FLAGS);
      } catch {
        return undefined;
      }
      try {
        const stats = fstatSync(fd);
        if (!stats.isFile() || stats.size > MAX_BYTES) return undefined;
        const uid = process.getuid?.();
        if (uid !== undefined && stats.uid !== uid) return undefined;
        const buffer = Buffer.alloc(MAX_BYTES + 1);
        const read = readSync(fd, buffer, 0, buffer.length, 0);
        if (read > MAX_BYTES) return undefined;
        return parseSupervisorRecord(buffer.toString('utf8', 0, read));
      } catch {
        return undefined;
      } finally {
        closeSync(fd);
      }
    },
    write(record) {
      const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      try {
        writeFileSync(temporary, serializeSupervisorRecord(record), { mode: 0o600, flag: 'wx' });
        renameSync(temporary, file);
        return true;
      } catch (error) {
        try {
          unlinkSync(temporary);
        } catch {
          // It wasn't made.
        }
        log(`couldn't save the supervisor's session id in ${file} (${(error as Error).message}), so the next run starts a new conversation.`);
        return false;
      }
    },
    clear() {
      try {
        unlinkSync(file);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
        log(`couldn't remove ${file} (${(error as Error).message}), so the next run of pitwall may resume the conversation you left. Delete the file to start afresh then.`);
        return false;
      }
    },
  };
}
