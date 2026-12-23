// The newest calls and results in a transcript (W263), from made-up lines.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readRecentCalls, recentCallsOf } from './recentCalls.js';

const call = (id: string, input: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: false, message: { id: 'msg_1', content: [{ type: 'tool_use', id, name: 'Bash', input }] }, ...extra });
const result = (id: string) => JSON.stringify({ type: 'user', isSidechain: false, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

let tmp: string;
beforeAll(() => (tmp = mkdtempSync(path.join(os.tmpdir(), 'pitwall-test-calls-'))));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('recentCallsOf()', () => {
  it('gives the calls in order with their message, and the ids with a result', () => {
    const recent = recentCallsOf([call('a', { command: 'one' }), call('b', { command: 'two' }), result('a')].join('\n'), false);
    expect(recent.calls).toEqual([
      { id: 'a', name: 'Bash', input: { command: 'one' }, messageId: 'msg_1' },
      { id: 'b', name: 'Bash', input: { command: 'two' }, messageId: 'msg_1' },
    ]);
    expect([...recent.answered]).toEqual(['a']);
  });

  it('counts only assistant calls and user results: not another entry type that repeats them, nor text that quotes one', () => {
    const recent = recentCallsOf(
      [
        call('a', {}, { type: 'api-request-blob' }),
        call('b', {}, { type: 'user' }),
        JSON.stringify({ type: 'assistant', isSidechain: false, message: { content: [{ type: 'tool_result', tool_use_id: 'c' }] } }),
        JSON.stringify({ type: 'assistant', isSidechain: false, message: { content: [{ type: 'text', text: call('d', {}) }] } }),
        '{"type":"assistant","message":{"content":[{"type":"tool_use"',
      ].join('\n'),
      false,
    );
    expect(recent.calls).toEqual([]);
    expect(recent.answered.size).toBe(0);
  });

  it('keeps a sub-agent’s entries and the session’s apart', () => {
    const text = [call('main', {}), call('side', {}, { isSidechain: true })].join('\n');
    expect(recentCallsOf(text, false).calls.map((each) => each.id)).toEqual(['main']);
    expect(recentCallsOf(text, true).calls.map((each) => each.id)).toEqual(['side']);
  });
});

describe('readRecentCalls()', () => {
  it('reads whole lines from the end of the file only', async () => {
    const file = path.join(tmp, 'long.jsonl');
    const [first, last] = [call('first', { command: 'x'.repeat(500) }), call('last', { command: 'y' })];
    writeFileSync(file, `${first}\n${last}\n`);
    expect((await readRecentCalls(file, false))?.calls.map((each) => each.id)).toEqual(['first', 'last']);
    for (const window of [last.length + 1, last.length + 50]) {
      expect((await readRecentCalls(file, false, window))?.calls.map((each) => each.id)).toEqual(['last']);
    }
  });

  it('is undefined for a missing file, a folder and a link', async () => {
    const file = path.join(tmp, 'real.jsonl');
    writeFileSync(file, `${call('a', {})}\n`);
    symlinkSync(file, path.join(tmp, 'link.jsonl'));
    for (const name of ['none.jsonl', '.', 'link.jsonl']) expect(await readRecentCalls(path.join(tmp, name), false)).toBeUndefined();
  });
});
