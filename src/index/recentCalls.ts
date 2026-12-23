// The newest tool calls and tool results in a transcript, for W263 (answering a permission prompt from the
// page): a prompt a hook sent says whether the session's own transcript has a call with that tool and that
// input and no result yet, and goes once the call has one. Transcript JSONL is Claude Code's own format, so this is the one
// place that reads it for this, and it fails soft: a file that can't be read is undefined, never a match.
//
// The last RECENT_CALLS_WINDOW bytes, read once. Opened O_NOFOLLOW and O_NONBLOCK, and a regular file only.
// Only `assistant` entries' `tool_use` blocks and `user` entries' `tool_result` blocks count: other entries
// repeat calls in their own shapes (Claude Code 2.1.357's `api-request-blob`, W263's check).
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isRecord } from './guards.js';

/** How much of the transcript's end is read: a call waiting on a prompt is among its last entries. */
export const RECENT_CALLS_WINDOW = 2 * 1024 * 1024;

const FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

export interface RecentCall {
  /** The call's own id, `toolu_…`. */
  id: string;
  /** The message it's in: parallel calls share one. */
  messageId?: string;
  name: string;
  input: unknown;
}

export interface RecentCalls {
  /** Oldest first. */
  calls: RecentCall[];
  /** The ids that have a result. */
  answered: ReadonlySet<string>;
}

/** Reads `file`'s newest calls and results; `sidechain` for a sub-agent's own transcript, whose entries are all marked so. */
export async function readRecentCalls(file: string, sidechain: boolean, window: number = RECENT_CALLS_WINDOW): Promise<RecentCalls | undefined> {
  let handle;
  try {
    handle = await open(file, FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile()) return undefined;
    // One byte early, so a window that starts on a line's start keeps that line.
    const start = Math.max(0, stat.size - window - 1);
    const buffer = Buffer.alloc(stat.size - start);
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    let text = buffer.subarray(0, filled);
    if (start > 0) {
      const newline = text.indexOf(0x0a);
      text = newline === -1 ? text.subarray(text.length) : text.subarray(newline + 1);
    }
    return recentCallsOf(text.toString('utf8'), sidechain);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The calls and results in whole lines of a transcript. A line that isn't JSON, such as one still being written, is skipped. */
export function recentCallsOf(text: string, sidechain: boolean): RecentCalls {
  const calls: RecentCall[] = [];
  const answered = new Set<string>();
  for (const line of text.split('\n')) {
    // Parse only lines that can hold a call or a result.
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || (entry.isSidechain === true) !== sidechain || !isRecord(entry.message) || !Array.isArray(entry.message.content)) continue;
    const messageId = entry.message.id;
    for (const block of entry.message.content as unknown[]) {
      if (!isRecord(block)) continue;
      if (entry.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        calls.push({ id: block.id, name: block.name, input: block.input, ...(typeof messageId === 'string' ? { messageId } : {}) });
      } else if (entry.type === 'user' && block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        answered.add(block.tool_use_id);
      }
    }
  }
  return { calls, answered };
}
