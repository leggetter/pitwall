// W247: the supervisor's search_transcripts tool: its arguments' bounds, which transcripts it reads,
// its framing and what it says when a bound cut it short. Made-up transcripts, written here.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MCP_TOOLS, type IndexSnapshot, type SessionRecap, type SessionSummary } from '../shared/protocol.js';
import type { SearchLimits } from '../index/transcriptSearch.js';
import { createSupervisorTools, UNTRUSTED_NOTE } from './mcpTools.js';
import type { McpTool } from './mcp.js';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const DAY = 86_400_000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWN = id(99);

const session = (n: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId: id(n),
  name: `pitwall-test-${n}`,
  kind: 'interactive',
  cwd: '/made-up/work/repo',
  pid: 4000,
  alive: true,
  status: 'idle',
  startedAt: new Date(NOW - 3 * DAY).toISOString(),
  stale: false,
  finished: false,
  transcript: 'ok',
  lastActivityAt: new Date(NOW - 60_000 * n).toISOString(),
  ...extra,
});

const snapshotOf = (sessions: SessionSummary[]): IndexSnapshot => ({
  generatedAt: new Date(NOW).toISOString(),
  roots: ['/made-up/work'],
  groups: [{ key: '/made-up/work/repo', label: 'repo', kind: 'git', root: '/made-up/work', sessions }],
  source: { ok: true },
});

let dir: string;
const fileOf = (n: number) => path.join(dir, `${id(n)}.jsonl`);
const typed = (text: string, ago = 60_000) => JSON.stringify({ type: 'user', promptSource: 'typed', message: { role: 'user', content: text }, timestamp: new Date(NOW - ago).toISOString() });

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'pitwall-test-searchtool-'));
  await writeFile(fileOf(1), `${typed('Where is the zebra export? ‮evil‬ \u001b[31mred')}\n`);
  await writeFile(fileOf(2), `${typed('zebra but long ago', 20 * DAY)}\n`);
  await writeFile(fileOf(3), `${typed('zebra in the third')}\n`);
  await writeFile(fileOf(99), `${typed('zebra in the supervisor itself')}\n`);
  await writeFile(path.join(dir, 'planted.jsonl'), `${typed('zebra planted')}\n`);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function tool(options: { sessions?: SessionSummary[]; files?: Record<string, string>; limits?: Partial<SearchLimits>; asked?: string[]; recaps?: Map<string, SessionRecap> } = {}): Record<string, McpTool> {
  const sessions = options.sessions ?? [session(1), session(2, { lastActivityAt: new Date(NOW - 20 * DAY).toISOString() }), session(3), session(99, { name: 'pitwall-supervisor' })];
  const files = options.files ?? Object.fromEntries([1, 2, 3, 99].map((n) => [id(n), fileOf(n)]));
  const made = createSupervisorTools({
    snapshots: { latest: () => snapshotOf(sessions) },
    conversation: async () => undefined,
    prs: { latest: () => ({ source: { ok: true }, refreshing: false, prs: [] }) },
    ...(options.recaps === undefined ? {} : { recaps: { recap: (s: SessionSummary) => options.recaps!.get(s.sessionId) } }),
    transcriptFile: (sessionId) => {
      options.asked?.push(sessionId);
      return files[sessionId];
    },
    ...(options.limits === undefined ? {} : { searchLimits: options.limits }),
    ownSessionIds: () => new Set([OWN]),
    now: () => NOW,
  });
  return Object.fromEntries(made.map((each) => [each.name, each]));
}

async function search(args: Record<string, unknown>, options: Parameters<typeof tool>[0] = {}) {
  const result = await tool(options)[MCP_TOOLS.searchTranscripts]!.call(args);
  return { result, json: result.isError === true ? undefined : (JSON.parse(result.text) as Record<string, any>) };
}

describe('search_transcripts', () => {
  it('takes only a bounded query, days and limit', async () => {
    const bad = [
      {},
      { query: 7 },
      { query: 'ab' },
      { query: '  a  b ' },
      { query: 'x'.repeat(201) },
      { query: 'zebra', days: 0 },
      { query: 'zebra', days: 31 },
      { query: 'zebra', days: 1.5 },
      { query: 'zebra', days: '7' },
      { query: 'zebra', limit: 0 },
      { query: 'zebra', limit: 21 },
      { query: 'zebra', path: '/etc/passwd' },
      { query: 'zebra', file: fileOf(1) },
    ];
    for (const args of bad) {
      const { result } = await search(args);
      expect(result.isError, JSON.stringify(args).slice(0, 60)).toBe(true);
    }
    expect((await search({ query: 'zebra', days: 30, limit: 20 })).result.isError).toBeUndefined();
  });

  it("searches only the listed sessions active in the window, never pitwall's own, through the index's files", async () => {
    const asked: string[] = [];
    const { json } = await search({ query: 'ZEBRA' }, { asked });
    expect(asked.sort()).toEqual([id(1), id(3)]);
    expect(json!.sessions.map((each: { id: string }) => each.id)).toEqual([id(1), id(3)]);
    expect(json!.window).toEqual({ from: new Date(NOW - 7 * DAY).toISOString(), to: new Date(NOW).toISOString(), days: 7 });
    const wide = await search({ query: 'zebra', days: 30 });
    expect(wide.json!.sessions.map((each: { id: string }) => each.id)).toEqual([id(1), id(3), id(2)]);
  });

  it("never reads a file the index gives under another name", async () => {
    const { json } = await search({ query: 'zebra' }, { files: { [id(1)]: path.join(dir, 'planted.jsonl'), [id(3)]: fileOf(1) } });
    expect(json!.sessions).toEqual([]);
    expect(json!.searched).toMatchObject({ sessions: 0, unreadable: 2 });
  });

  it('frames each excerpt as untrusted, plain and bounded, and everything else as pitwall’s own', async () => {
    const { json } = await search({ query: 'zebra export' });
    expect(json!.note).toBe(UNTRUSTED_NOTE);
    const [first] = json!.sessions;
    expect(first.untrusted).toEqual({ name: 'pitwall-test-1', repo: 'repo' });
    expect(first.matches).toHaveLength(1);
    const [match] = first.matches;
    expect(Object.keys(match).sort()).toEqual(['at', 'role', 'untrusted']);
    expect(match.role).toBe('user');
    expect(match.untrusted.excerpt).toContain('Where is the zebra export?');
    expect(match.untrusted.excerpt).not.toMatch(/[‮‬\u001b]/);
    expect(match.untrusted.excerpt.length).toBeLessThanOrEqual(302);
    expect(json!.scope).toContain('claude.ai or Cowork');
    expect(json!.cut).toBeUndefined();
  });

  it('says when a bound cut the search short, and when the result cap stopped it', async () => {
    const byFiles = await search({ query: 'zebra' }, { limits: { maxFiles: 1 } });
    expect(byFiles.json!.cut).toEqual({ bound: 'files' });
    expect(byFiles.json!.cutNote).toContain("1 sessions in the window weren't searched");
    const short = await search({ query: 'nothing' }, { limits: { fileBytes: 10 } });
    expect(short.json!.cut).toEqual({ transcriptsCutShort: 2 });
    expect(short.json!.cutNote).toContain('only the newest part was read');
    const capped = await search({ query: 'zebra', limit: 1 });
    expect(capped.json!.cut).toBeUndefined();
    expect(capped.json!.limitNote).toContain('stopped at 1 sessions');
  });

  it("says it can't search when the index gives no files", async () => {
    const made = createSupervisorTools({ snapshots: { latest: () => snapshotOf([session(1)]) }, conversation: async () => undefined, prs: { latest: () => ({ source: { ok: true }, refreshing: false, prs: [] }) }, now: () => NOW });
    const result = await made.find((each) => each.name === MCP_TOOLS.searchTranscripts)!.call({ query: 'zebra' });
    expect(result.isError).toBe(true);
  });
});

describe("list_sessions' query and recap topics (W247)", () => {
  it('matches a word in the topics alone, and says so in matchedIn', async () => {
    const recap: SessionRecap = { summary: 'It fixed the export.', todos: [], waitingOn: 'nothing', title: 'Fix the export', topics: ['CSV quoting', 'zebra crossings'], at: new Date(NOW).toISOString(), throughAt: new Date(NOW).toISOString(), source: 'pitwall' };
    const made = tool({ sessions: [session(1), session(3)], recaps: new Map([[id(1), recap]]) });
    const answer = JSON.parse((await made[MCP_TOOLS.listSessions]!.call({ query: 'crossings' })).text) as { sessions: { id: string; matchedIn: string[] }[] };
    expect(answer.sessions).toEqual([expect.objectContaining({ id: id(1), matchedIn: ['recapTopics'] })]);
    const detail = JSON.parse((await made[MCP_TOOLS.listSessions]!.call({ query: 'crossings', detail: true })).text) as { sessions: { untrusted: { recap: { topics: string[] } } }[] };
    expect(detail.sessions[0]!.untrusted.recap.topics).toEqual(['CSV quoting', 'zebra crossings']);
  });
});
