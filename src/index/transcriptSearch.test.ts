// W247: the transcript search's reads, matches and bounds, on made-up transcripts written here.
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { excerptAt, SEARCH_EXCERPT_MAX, SEARCH_MAX_WORDS, SEARCH_QUERY_MAX, searchTranscripts, searchWords, type SearchCandidate } from './transcriptSearch.js';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const DAY = 86_400_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (ago: number) => new Date(NOW - ago).toISOString();

const typed = (text: string, ago = 60_000) => ({ type: 'user', promptSource: 'typed', message: { role: 'user', content: text }, timestamp: at(ago) });
const reply = (text: string, ago = 50_000, extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  message: { id: `msg-${ago}`, role: 'assistant', content: [{ type: 'thinking', thinking: 'zebra in thinking' }, { type: 'text', text }, { type: 'tool_use', name: 'Bash', input: { command: 'echo zebra' } }] },
  timestamp: at(ago),
  ...extra,
});

let dir: string;
const lines = (entries: unknown[]) => `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`;
async function transcript(n: number, entries: unknown[]): Promise<SearchCandidate> {
  const file = path.join(dir, `${id(n)}.jsonl`);
  await writeFile(file, lines(entries));
  return { sessionId: id(n), file };
}
const window = { fromMs: NOW - 7 * DAY, toMs: NOW, limit: 10 };

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'pitwall-test-search-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('searchWords', () => {
  it('lowercases, splits on spaces, and keeps at most 8 words from at most 200 characters', () => {
    expect(searchWords('  Zebra   Crossing ')).toEqual(['zebra', 'crossing']);
    expect(searchWords(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' '))).toHaveLength(SEARCH_MAX_WORDS);
    expect(searchWords('x'.repeat(500))[0]).toHaveLength(SEARCH_QUERY_MAX);
    // No pattern: the characters stay as they are.
    expect(searchWords('a.*b (c|d)')).toEqual(['a.*b', '(c|d)']);
  });
});

describe('searchTranscripts', () => {
  it('keeps the match in the excerpt when lowercasing changes the length (W247 review)', async () => {
    const one = await transcript(90, [typed(`${'İ'.repeat(400)} the zebra note`)]);
    const found = await searchTranscripts([one], { ...window, words: ['zebra'] });
    expect(found.sessions[0]!.hits[0]!.excerpt).toContain('zebra');
  });

  it('stops a cancelled search as if out of time (W247 review)', async () => {
    const one = await transcript(91, [typed('zebra one')]);
    const two = await transcript(92, [typed('zebra two')]);
    const cancel = new AbortController();
    cancel.abort();
    const found = await searchTranscripts([one, two], { ...window, words: ['zebra'], signal: cancel.signal });
    expect(found.cut).toBe('time');
    expect(found.sessions).toHaveLength(0);
  });

  it("finds the user's prompts and Claude's replies only, newest first, never tool results, thinking, tool calls, meta, system or sidechain entries", async () => {
    const one = await transcript(1, [
      typed('Where did the Zebra feedback go?', 5 * 60_000),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'zebra in a tool result' }] }, timestamp: at(4 * 60_000) },
      { type: 'user', isMeta: true, message: { role: 'user', content: 'zebra in meta' }, timestamp: at(4 * 60_000) },
      { type: 'system', subtype: 'away_summary', content: 'zebra in a system entry', timestamp: at(4 * 60_000) },
      { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'zebra in a compaction summary' }, timestamp: at(4 * 60_000) },
      reply('zebra from a sub-agent', 3 * 60_000, { isSidechain: true }),
      reply('The zebra feedback is in the export notes.', 2 * 60_000),
    ]);
    const found = await searchTranscripts([one], { ...window, words: ['zebra'] });
    expect(found.sessions).toHaveLength(1);
    expect(found.sessions[0]!.hits.map((hit) => [hit.role, hit.excerpt])).toEqual([
      ['assistant', 'The zebra feedback is in the export notes.'],
      ['user', 'Where did the Zebra feedback go?'],
    ]);
    expect(found.sessions[0]!.hits[0]!.at).toBe(at(2 * 60_000));
    expect(found.cut).toBeUndefined();
  });

  it('needs every word in one entry, ignoring case, as plain text', async () => {
    const one = await transcript(2, [typed('alpha beta'), reply('gamma only', 30_000), typed('Price is $5 (a.*b)', 20_000)]);
    expect((await searchTranscripts([one], { ...window, words: ['alpha', 'gamma'] })).sessions).toEqual([]);
    expect((await searchTranscripts([one], { ...window, words: ['beta', 'alpha'] })).sessions).toHaveLength(1);
    expect((await searchTranscripts([one], { ...window, words: ['(a.*b)'] })).sessions).toHaveLength(1);
    expect((await searchTranscripts([one], { ...window, words: ['a.*'] })).sessions[0]!.hits).toHaveLength(1);
  });

  it('matches words JSON escapes, such as a quote', async () => {
    const one = await transcript(3, [typed('She said "ship it" today')]);
    expect((await searchTranscripts([one], { ...window, words: ['"ship'] })).sessions).toHaveLength(1);
  });

  it('keeps to the window and stops at its start', async () => {
    const one = await transcript(4, [typed('old zebra', 10 * DAY), typed('new zebra', DAY)]);
    const found = await searchTranscripts([one], { ...window, words: ['zebra'] });
    expect(found.sessions[0]!.hits.map((hit) => hit.excerpt)).toEqual(['new zebra']);
    const wide = await searchTranscripts([one], { ...window, fromMs: NOW - 30 * DAY, words: ['zebra'] });
    expect(wide.sessions[0]!.hits).toHaveLength(2);
  });

  it("never reads a file whose name isn't the session's UUID, a session id that isn't one, or a link", async () => {
    const odd = path.join(dir, 'deploy.jsonl');
    await writeFile(odd, lines([typed('zebra in a planted file')]));
    const real = await transcript(5, [typed('zebra here')]);
    const link = path.join(dir, `${id(6)}.jsonl`);
    await symlink(real.file!, link);
    const found = await searchTranscripts(
      [
        { sessionId: 'deploy', file: odd },
        { sessionId: id(7), file: odd },
        { sessionId: id(8), file: real.file },
        { sessionId: id(6), file: link },
        { sessionId: id(9), file: undefined },
      ],
      { ...window, words: ['zebra'] },
    );
    expect(found.sessions).toEqual([]);
    expect(found.unreadable).toBe(5);
    expect(found.searched).toBe(0);
  });

  it('gives at most the per-session cap of matches, and says there are more', async () => {
    const one = await transcript(10, Array.from({ length: 6 }, (_, i) => typed(`zebra ${i}`, (10 - i) * 60_000)));
    const found = await searchTranscripts([one], { ...window, words: ['zebra'], limits: { hitsPerSession: 2 } });
    expect(found.sessions[0]!.hits.map((hit) => hit.excerpt)).toEqual(['zebra 5', 'zebra 4']);
    expect(found.sessions[0]!.more).toBe(true);
  });

  it('reads at most the per-file bytes from the end, and says a transcript was cut short', async () => {
    const filler = Array.from({ length: 50 }, (_, i) => typed(`filler line ${i} ${'x'.repeat(200)}`, (60 - i) * 60_000));
    const one = await transcript(11, [typed('zebra at the start', 2 * 3_600_000), ...filler]);
    const found = await searchTranscripts([one], { ...window, words: ['zebra'], limits: { fileBytes: 4096 } });
    expect(found.sessions).toEqual([]);
    expect(found.cutShort).toBe(1);
    expect(found.bytesRead).toBeLessThanOrEqual(4096);
    const whole = await searchTranscripts([one], { ...window, words: ['zebra'] });
    expect(whole.sessions).toHaveLength(1);
    expect(whole.cutShort).toBe(0);
  });

  it('skips a line over the line cap', async () => {
    const one = await transcript(12, [typed(`zebra ${'y'.repeat(5000)}`), typed('small zebra', 30_000)]);
    const found = await searchTranscripts([one], { ...window, words: ['zebra'], limits: { lineMaxBytes: 1000 } });
    expect(found.sessions[0]!.hits.map((hit) => hit.excerpt)).toEqual(['small zebra']);
  });

  it('stops at the most files, the most bytes, or the time, and says which', async () => {
    const files = await Promise.all([20, 21, 22].map((n) => transcript(n, [typed(`nothing here ${'z'.repeat(2000)}`)])));
    const byFiles = await searchTranscripts(files, { ...window, words: ['zebra'], limits: { maxFiles: 2 } });
    expect(byFiles).toMatchObject({ cut: 'files', searched: 2, notSearched: 1 });
    const byBytes = await searchTranscripts(files, { ...window, words: ['zebra'], limits: { totalBytes: 2500 } });
    expect(byBytes.cut).toBe('bytes');
    expect(byBytes.bytesRead).toBeLessThanOrEqual(2500);
    expect(byBytes.notSearched).toBeGreaterThan(0);
    let t = 0;
    const byTime = await searchTranscripts(files, { ...window, words: ['zebra'], limits: { timeMs: 10 }, clock: () => (t += 6) });
    expect(byTime.cut).toBe('time');
    expect(byTime.notSearched).toBeGreaterThan(0);
  });

  it('stops at the result cap without calling it a bound', async () => {
    const files = await Promise.all([30, 31, 32].map((n) => transcript(n, [typed('zebra again')])));
    const found = await searchTranscripts(files, { ...window, words: ['zebra'], limit: 2 });
    expect(found.sessions).toHaveLength(2);
    expect(found.cut).toBeUndefined();
    expect(found.notSearched).toBe(1);
  });

  it('reads a transcript whose last line has no newline yet, and ignores one cut mid-line', async () => {
    const file = path.join(dir, `${id(40)}.jsonl`);
    await writeFile(file, `${JSON.stringify(typed('zebra one', 90_000))}\n{"type":"user","message":{"content":"zebra half`);
    const found = await searchTranscripts([{ sessionId: id(40), file }], { ...window, words: ['zebra'] });
    expect(found.sessions[0]!.hits.map((hit) => hit.excerpt)).toEqual(['zebra one']);
  });
});

describe('excerptAt', () => {
  it('gives the match in context, bounded, with … where it cut', () => {
    const text = `${'a '.repeat(400)}ZEBRA${' b'.repeat(400)}`;
    const at = text.indexOf('ZEBRA');
    const excerpt = excerptAt(text, at, 5);
    expect(excerpt).toContain('ZEBRA');
    expect(excerpt.startsWith('…')).toBe(true);
    expect(excerpt.endsWith('…')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(SEARCH_EXCERPT_MAX + 2);
    expect(excerptAt('short zebra', 6, 5)).toBe('short zebra');
  });
});
