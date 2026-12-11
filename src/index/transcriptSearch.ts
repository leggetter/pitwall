// The supervisor's search of what was said in sessions (W247), part of the transcript adapter: the
// words the user typed and Claude's replies, in the transcripts of the sessions pitwall lists, never
// tool results, thinking, sub-agents' sidechains, system or meta entries.
//
// Only a file the index found for a listed session is read: the caller passes the session's id and
// the path the transcript reader's locate() or the ended scanner found for it, and this refuses one
// whose id isn't a canonical UUID or whose name isn't `<id>.jsonl`, so a planted file's name never
// becomes a session and no path comes from the supervisor's input. The file is opened without
// following a link, and only a regular file is read.
//
// Each transcript is read backwards from its end, newest first, in CHUNK_BYTES pieces, at most
// SEARCH_FILE_BYTES of it, and stops at the first entry older than the window. Lines are split as
// bytes, and a line is decoded only when it is a user, assistant or attachment entry; it is parsed
// only when its raw text could hold every word, so a large tool result is skipped without a parse. A
// line over SEARCH_LINE_MAX_BYTES is skipped. The whole search stops at SEARCH_MAX_FILES files,
// SEARCH_TOTAL_BYTES read or SEARCH_TIME_MS, and says which bound cut it short.
//
// The match is plain: every word of the query, lowercased, as a substring of one entry's text,
// lowercased. No pattern from the input is compiled. Transcript JSONL is an internal Claude Code
// format, so this fails soft: a line it can't read is skipped, a file it can't open counts as
// unreadable, and nothing throws.
import { constants } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './guards.js';
import { assistantTextOf, isSessionUuid, promptTextOf, queuedEntryOf } from './transcripts.js';

const KIB = 1024;
const MIB = 1024 * KIB;

/** The longest query, in characters, and the most words it may have; shorter than 3 characters matches too much. */
export const SEARCH_QUERY_MAX = 200;
export const SEARCH_QUERY_MIN = 3;
export const SEARCH_MAX_WORDS = 8;
/** The window, in days back from now: 7 by default, at most 30, the Usage view's longest window. */
export const SEARCH_DAYS_DEFAULT = 7;
export const SEARCH_DAYS_MAX = 30;
/** The most sessions one answer gives, 10 by default, and the most matches it gives from one session. */
export const SEARCH_LIMIT_DEFAULT = 10;
export const SEARCH_LIMIT_MAX = 20;
export const SEARCH_HITS_PER_SESSION = 3;
/** The most of one transcript read, back from its end: a conversation page's (about 8 MiB). */
export const SEARCH_FILE_BYTES = 8 * MIB;
/** The most transcripts one search reads, the most bytes in all, and the longest it runs. */
export const SEARCH_MAX_FILES = 60;
export const SEARCH_TOTAL_BYTES = 64 * MIB;
export const SEARCH_TIME_MS = 10_000;
/** The longest line decoded: past it, the line is skipped. A user prompt or a reply is far shorter. */
export const SEARCH_LINE_MAX_BYTES = 4 * MIB;
/** The most characters of an excerpt, and how many of them come before the match. */
export const SEARCH_EXCERPT_MAX = 300;
const EXCERPT_BEFORE = 100;
/** Bytes read at a time. */
const CHUNK_BYTES = MIB;

const NEWLINE = 0x0a;
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
/** The entry types that can carry the user's or Claude's words, as Claude Code writes them (no spaces). */
const MARKERS = ['"type":"user"', '"type":"assistant"', '"type":"attachment"'].map((marker) => Buffer.from(marker, 'utf8'));
/** Characters JSON writes escaped, so a word holding one can't be looked for in the raw line. */
const JSON_ESCAPED = /["\\\u0000-\u001f]/;

/** A query's words, lowercased: at most SEARCH_MAX_WORDS, from at most SEARCH_QUERY_MAX characters. */
export function searchWords(query: string): string[] {
  return query
    .slice(0, SEARCH_QUERY_MAX)
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
    .slice(0, SEARCH_MAX_WORDS);
}

/** One match: when the entry was written, whose words, and the text around the first word, raw (the caller makes it plain). */
export interface SearchHit {
  at: string;
  role: 'user' | 'assistant';
  excerpt: string;
}

/** A session to search: its id and the transcript the index found for it, or undefined for none. */
export interface SearchCandidate {
  sessionId: string;
  file: string | undefined;
}

export interface SearchLimits {
  fileBytes: number;
  totalBytes: number;
  maxFiles: number;
  timeMs: number;
  lineMaxBytes: number;
  hitsPerSession: number;
}

export const SEARCH_LIMITS: Readonly<SearchLimits> = Object.freeze({
  fileBytes: SEARCH_FILE_BYTES,
  totalBytes: SEARCH_TOTAL_BYTES,
  maxFiles: SEARCH_MAX_FILES,
  timeMs: SEARCH_TIME_MS,
  lineMaxBytes: SEARCH_LINE_MAX_BYTES,
  hitsPerSession: SEARCH_HITS_PER_SESSION,
});

/** Which bound stopped the search, in pitwall's fixed words. */
export type SearchCut = 'files' | 'bytes' | 'time';

export interface SearchResult {
  /** The sessions with matches, in the order searched (newest activity first), each with its newest matches first. */
  sessions: { sessionId: string; hits: SearchHit[]; more: boolean }[];
  /** Transcripts read, and sessions with none pitwall could read (no file, a refused name, or one that wouldn't open). */
  searched: number;
  unreadable: number;
  /** Sessions not searched, because a bound or the result cap stopped the search first. */
  notSearched: number;
  /** Transcripts whose SEARCH_FILE_BYTES ran out before the window's start: older entries in them weren't read. */
  cutShort: number;
  bytesRead: number;
  /** The bound that stopped the search, if one did; the result cap is not a bound. */
  cut?: SearchCut;
}

export interface SearchOptions {
  words: string[];
  fromMs: number;
  toMs: number;
  /** The most sessions with matches to find. */
  limit: number;
  limits?: Partial<SearchLimits>;
  /** Milliseconds, for the time bound. */
  clock?: () => number;
  /** The tool call's cancel: an aborted search stops at its next time check, as if out of time (W247 review). */
  signal?: AbortSignal;
}

/**
 * Searches `candidates`, in the order given, for entries from `fromMs` to `toMs` whose user or
 * assistant text holds every word. Never rejects.
 */
export async function searchTranscripts(candidates: readonly SearchCandidate[], options: SearchOptions): Promise<SearchResult> {
  const limits: SearchLimits = { ...SEARCH_LIMITS, ...options.limits };
  const base = options.clock ?? Date.now;
  const deadline = base() + limits.timeMs;
  // A cancelled call reads as past the deadline, so every time check, here and per chunk, stops it.
  const clock = () => (options.signal?.aborted === true ? Infinity : base());
  const result: SearchResult = { sessions: [], searched: 0, unreadable: 0, notSearched: 0, cutShort: 0, bytesRead: 0 };
  if (options.words.length === 0) return result;
  let index = 0;
  for (; index < candidates.length; index++) {
    if (result.sessions.length >= options.limit) break;
    if (result.searched >= limits.maxFiles) {
      result.cut = 'files';
      break;
    }
    if (result.bytesRead >= limits.totalBytes) {
      result.cut = 'bytes';
      break;
    }
    if (clock() >= deadline) {
      result.cut = 'time';
      break;
    }
    const candidate = candidates[index]!;
    const file = candidate.file;
    if (file === undefined || !isSessionUuid(candidate.sessionId) || path.basename(file) !== `${candidate.sessionId}.jsonl`) {
      result.unreadable++;
      continue;
    }
    const budget = Math.min(limits.fileBytes, limits.totalBytes - result.bytesRead);
    const one = await searchFile(file, options, limits, budget, deadline, clock);
    if (one === undefined) {
      result.unreadable++;
      continue;
    }
    result.searched++;
    result.bytesRead += one.bytesRead;
    if (one.cutShort) result.cutShort++;
    if (one.hits.length > 0) result.sessions.push({ sessionId: candidate.sessionId, hits: one.hits, more: one.more });
    if (one.timedOut) {
      result.cut = 'time';
      index++;
      break;
    }
  }
  result.notSearched = candidates.length - index;
  return result;
}

interface FileSearch {
  hits: SearchHit[];
  /** True when the per-session cap stopped it with older entries unread. */
  more: boolean;
  bytesRead: number;
  /** True when the byte budget ran out before the window's start or the file's. */
  cutShort: boolean;
  timedOut: boolean;
}

/** One transcript, read backwards; undefined when it can't be opened as a regular file. */
async function searchFile(file: string, options: SearchOptions, limits: SearchLimits, budget: number, deadline: number, clock: () => number): Promise<FileSearch | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(file, READ_FLAGS);
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return undefined;
    const out: FileSearch = { hits: [], more: false, bytesRead: 0, cutShort: false, timedOut: false };
    const floor = Math.max(0, info.size - budget);
    let pos = info.size;
    let carry: Buffer = Buffer.alloc(0);
    let skipping = false;
    let stop = false;
    // Handles one complete line; true to stop reading this file.
    const each = (line: Buffer): boolean => {
      const outcome = lineHit(line, options);
      if (outcome === 'older') return true;
      if (outcome === undefined) return false;
      if (out.hits.length >= limits.hitsPerSession) {
        out.more = true;
        return true;
      }
      out.hits.push(outcome);
      return false;
    };
    while (pos > floor && !stop) {
      if (clock() >= deadline) {
        out.timedOut = true;
        break;
      }
      const start = Math.max(floor, pos - CHUNK_BYTES);
      const chunk = await readRange(handle, start, pos);
      out.bytesRead += chunk.length;
      if (chunk.length !== pos - start) break;
      const data = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;
      let lineEnd = data.length;
      for (let newline = data.lastIndexOf(NEWLINE, lineEnd - 1); newline !== -1; newline = lineEnd > 0 ? data.lastIndexOf(NEWLINE, lineEnd - 1) : -1) {
        if (!skipping && lineEnd - newline - 1 <= limits.lineMaxBytes && each(data.subarray(newline + 1, lineEnd))) {
          stop = true;
          break;
        }
        skipping = false;
        lineEnd = newline;
      }
      if (stop) break;
      carry = Buffer.from(data.subarray(0, lineEnd));
      if (carry.length > limits.lineMaxBytes) {
        carry = Buffer.alloc(0);
        skipping = true;
      }
      pos = start;
    }
    if (!stop && !out.timedOut) {
      // At the file's start, what's left is its first line; at the budget's edge, part of one, so not read.
      if (pos === 0) {
        if (!skipping && carry.length > 0) each(carry);
      } else if (pos > 0 && pos === floor) out.cutShort = true;
    }
    return out;
  } catch {
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** A line's match; 'older' for a user or assistant entry before the window, which ends the file's read; undefined for anything else. */
function lineHit(line: Buffer, options: SearchOptions): SearchHit | 'older' | undefined {
  if (!MARKERS.some((marker) => line.includes(marker))) return undefined;
  const raw = line.toString('utf8');
  // Every word that JSON writes as it is must be in the raw line, whatever the case, or the entry can't match.
  const lowerRaw = raw.toLowerCase();
  if (options.words.some((word) => !JSON_ESCAPED.test(word) && !lowerRaw.includes(word))) {
    // Still read its time, so the read stops at the window's start; the time is near the line's end.
    return timeOnly(raw, options.fromMs);
  }
  let entry: unknown;
  try {
    entry = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(entry)) return undefined;
  const spoken = spokenText(entry);
  if (spoken === undefined) return undefined;
  const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  if (!Number.isFinite(ms)) return undefined;
  if (ms < options.fromMs) return 'older';
  if (ms > options.toMs) return undefined;
  const lower = spoken.text.toLowerCase();
  const at = lower.indexOf(options.words[0]!);
  if (at === -1 || options.words.some((word) => !lower.includes(word))) return undefined;
  // Lowercasing can change the length (İ becomes two code units), so the index only fits `lower` then; cut
  // the excerpt from it, lowercased, rather than miss the match (W247 review).
  const source = lower.length === spoken.text.length ? spoken.text : lower;
  return { at: new Date(ms).toISOString(), role: spoken.role, excerpt: excerptAt(source, at, options.words[0]!.length) };
}

/** Whether a line that can't match is older than the window, read from its `timestamp` without parsing the line. */
function timeOnly(raw: string, fromMs: number): 'older' | undefined {
  const at = raw.lastIndexOf('"timestamp":"');
  if (at === -1) return undefined;
  const start = at + '"timestamp":"'.length;
  const end = raw.indexOf('"', start);
  if (end === -1 || end - start > 40) return undefined;
  const ms = Date.parse(raw.slice(start, end));
  // Only an entry that could carry words ends the read: a meta or tool result line might be stamped oddly.
  if (!Number.isFinite(ms) || ms >= fromMs) return undefined;
  let entry: unknown;
  try {
    entry = JSON.parse(raw);
  } catch {
    return undefined;
  }
  return isRecord(entry) && spokenText(entry) !== undefined ? 'older' : undefined;
}

/**
 * The user's or Claude's words in an entry: a prompt by promptTextOf()'s rule (typed or sent with -p,
 * not meta, a tool result, a compaction summary, a sidechain, a message from another session or a
 * task notification, with system reminders stripped), one queued mid-turn (queuedEntryOf()), or an
 * assistant entry's text blocks (assistantTextOf(): no thinking or tool calls, not a sidechain).
 */
export function spokenText(entry: Record<string, unknown>): { role: 'user' | 'assistant'; text: string } | undefined {
  if (entry.isMeta === true || entry.isSidechain === true) return undefined;
  if (entry.type === 'user') {
    const text = promptTextOf(entry);
    return text === undefined ? undefined : { role: 'user', text };
  }
  if (entry.type === 'attachment') {
    const queued = queuedEntryOf(entry);
    const text = queued === undefined ? undefined : promptTextOf(queued);
    return text === undefined ? undefined : { role: 'user', text };
  }
  if (entry.type === 'assistant') {
    const text = assistantTextOf(entry)?.text;
    return text === undefined ? undefined : { role: 'assistant', text };
  }
  return undefined;
}

/** The text around a match: up to EXCERPT_BEFORE characters before it, SEARCH_EXCERPT_MAX in all, whitespace collapsed, "…" where cut. */
export function excerptAt(text: string, at: number, length: number): string {
  let start = Math.max(0, at - EXCERPT_BEFORE);
  let end = Math.min(text.length, start + SEARCH_EXCERPT_MAX);
  if (end - at < length) end = Math.min(text.length, at + length);
  // Never split a surrogate pair.
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) start--;
  if (end < text.length && isLowSurrogate(text.charCodeAt(end))) end--;
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

async function readRange(handle: FileHandle, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.alloc(Math.max(0, end - start));
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled === buffer.length ? buffer : buffer.subarray(0, filled);
}
