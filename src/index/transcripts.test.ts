import { appendFile, chmod, mkdir, mkdtemp, rename, rm, truncate as truncateFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aiTitleOf,
  applyEntry,
  applyLine,
  arrivedFrom,
  isLeadNotice,
  ASSISTANT_TEXT_KEEP,
  assistantTextOf,
  contextTokensOf,
  AWAY_SUMMARY_MAX,
  createTranscriptReader,
  defaultConfigDir,
  encodeProjectDir,
  isSafeSessionId,
  isTypedPrompt,
  readNewestEntries,
  removePasteTags,
  setNameOf,
  stripSystemReminders,
  TITLE_MAX,
  turnSignalOf,
  USER_PROMPT_MAX,
  userPromptOf,
  type Fields,
  type TranscriptReaderOptions,
} from './transcripts.js';
import { LEAD_NOTICE_LEAD_IN } from '../shared/protocol.js';

// Synthetic transcript entries, shaped like Claude Code 2.1.301's JSONL. No real content.

let clock = Date.parse('2026-10-16T10:00:00.000Z');
function nextTimestamp(): string {
  clock += 1000;
  return new Date(clock).toISOString();
}

function user(content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'user', isSidechain: false, timestamp: nextTimestamp(), message: { role: 'user', content }, ...extra };
}

function assistant(blocks: unknown[], id = 'msg_a', extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'assistant',
    isSidechain: false,
    timestamp: nextTimestamp(),
    message: { id, role: 'assistant', model: 'test-model', content: blocks },
    ...extra,
  };
}

/** Claude Code's generated title entry. It has no timestamp. */
function aiTitle(title: unknown): Record<string, unknown> {
  return { type: 'ai-title', aiTitle: title, sessionId: 'pitwall-test-session' };
}

const text = (t: string) => ({ type: 'text', text: t });
const thinking = (t: string) => ({ type: 'thinking', thinking: t, signature: 'sig' });
const toolUse = (name: string) => ({ type: 'tool_use', id: `toolu_${name}`, name, input: { command: 'ls' } });
const toolResult = (t: string) => ({ type: 'tool_result', tool_use_id: 'toolu_x', content: t });

/** A line the index ignores, to pad files out. Roughly `bytes` long. */
function filler(bytes: number): Record<string, unknown> {
  return { type: 'attachment', timestamp: nextTimestamp(), attachment: { type: 'note', body: 'x'.repeat(Math.max(0, bytes - 90)) } };
}

function jsonl(...entries: unknown[]): string {
  return entries.map((e) => `${JSON.stringify(e)}\n`).join('');
}

function timed(fn: () => unknown): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

/** A few milliseconds is typical; the margin is for slow CI. The quadratic versions took seconds. */
const FAST_MS = 200;

function fieldsOf(...entries: unknown[]): Fields {
  const fields: Fields = {};
  for (const entry of entries) applyEntry(fields, entry);
  return fields;
}

describe('userPromptOf', () => {
  it('takes string content, and text blocks joined', () => {
    expect(userPromptOf(user('fix the flaky test'))).toBe('fix the flaky test');
    expect(userPromptOf(user([text('first part'), { type: 'image', source: {} }, text('second part')]))).toBe(
      'first part\nsecond part',
    );
  });

  it('strips system reminders and trims', () => {
    const content = '<system-reminder>\nnote from the harness\n</system-reminder>\n  ship it  <system-reminder>x</system-reminder>';
    expect(userPromptOf(user(content))).toBe('ship it');
    expect(userPromptOf(user('<system-reminder>only a reminder</system-reminder>'))).toBeUndefined();
  });

  it("unwraps Claude Code's paste tags and keeps the pasted text (W203)", () => {
    expect(userPromptOf(user('<pasted_content id="50a5">\nNow looking at the diagrams.\n</pasted_content>'))).toBe(
      'Now looking at the diagrams.',
    );
    expect(userPromptOf(user('see this <pasted_content id="0466">error: boom</pasted_content> and fix it'))).toBe(
      'see this error: boom and fix it',
    );
    expect(userPromptOf(user('<pasted_content id="1">a</pasted_content><pasted_content id="2">b</pasted_content>'))).toBe('a b');
    expect(userPromptOf(user('<pasted_content id="50a5"></pasted_content>'))).toBeUndefined();
    // Other markup is left alone.
    expect(userPromptOf(user('keep <b>this</b> as typed'))).toBe('keep <b>this</b> as typed');
  });

  it('removePasteTags drops only the tags, keeping lines and indents (W204)', () => {
    expect(removePasteTags('<pasted_content>\n  a\n\n    b\n</pasted_content >')).toBe('\n  a\n\n    b\n');
    expect(removePasteTags('stray </pasted_content> close')).toBe('stray  close');
    expect(removePasteTags('<pasted_content class="x">kept</pasted_content>')).toBe('<pasted_content class="x">kept');
    expect(removePasteTags('no tags here')).toBe('no tags here');
  });

  it('truncates after unwrapping, so the tags spend none of the budget (W203)', () => {
    const body = 'x'.repeat(USER_PROMPT_MAX);
    expect(userPromptOf(user(`<pasted_content id="50a5">${body}</pasted_content>`))).toBe(body);
  });

  it('excludes cross-session messages', () => {
    const crossSession = user(
      'Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="pitwall-test-sup" from-mode="prompting">ping</cross-session-message>',
      { isMeta: true, origin: { kind: 'peer' } },
    );
    expect(userPromptOf(crossSession)).toBeUndefined();
  });

  it('excludes cross-session content defensively, even without isMeta or origin', () => {
    expect(userPromptOf(user('Another Claude session sent a message: hello'))).toBeUndefined();
    expect(userPromptOf(user('before <cross-session-message from="x">hi</cross-session-message>'))).toBeUndefined();
    expect(userPromptOf(user([text('<cross-session-message from="x">hi</cross-session-message>')]))).toBeUndefined();
    // Newer versions' tag too (W99).
    expect(userPromptOf(user('<agent-message from="a1b2c3">hi</agent-message>'))).toBeUndefined();
    expect(userPromptOf(user([text('before <agent-message from="x">hi</agent-message>')]))).toBeUndefined();
  });

  it('does not exclude a prompt whose only cross-session mention is inside a system reminder', () => {
    expect(userPromptOf(user('<system-reminder>a <cross-session-message> arrived</system-reminder>real prompt'))).toBe(
      'real prompt',
    );
  });

  it('excludes meta entries, compact summaries and sidechains', () => {
    expect(userPromptOf(user('meta note', { isMeta: true }))).toBeUndefined();
    expect(userPromptOf(user('This session is being continued from a previous conversation…', { isCompactSummary: true }))).toBeUndefined();
    expect(userPromptOf(user('subagent prompt', { isSidechain: true }))).toBeUndefined();
  });

  it('excludes tool results, including ones next to text', () => {
    expect(userPromptOf(user([toolResult('file listing')]))).toBeUndefined();
    expect(userPromptOf(user([toolResult('file listing'), text('and some text')]))).toBeUndefined();
  });

  it('excludes entries from another session or a task notification by origin', () => {
    expect(userPromptOf(user('hello', { origin: { kind: 'peer' } }))).toBeUndefined();
    expect(userPromptOf(user('done', { origin: { kind: 'task-notification' } }))).toBeUndefined();
    expect(userPromptOf(user('typed', { origin: { kind: 'human' } }))).toBe('typed');
  });

  it("excludes Claude Code's own wrappers", () => {
    for (const content of [
      '<command-name>/clear</command-name>',
      '<command-message>review</command-message>',
      '<local-command-stdout>ok</local-command-stdout>',
      '<local-command-caveat>Caveat: …</local-command-caveat>',
      '<task-notification><task-id>t1</task-id></task-notification>',
      'Caveat: The messages below were generated by the user while running local commands.',
      '[Request interrupted by user]',
      '[Request interrupted by user for tool use]',
      '<bash-input>git status</bash-input>',
      '<bash-stdout>clean</bash-stdout>',
      '<bash-stderr></bash-stderr>',
    ]) {
      expect(userPromptOf(user(content)), content).toBeUndefined();
    }
  });

  it('keeps a prompt with an image placeholder', () => {
    expect(userPromptOf(user([text('[Image #1] what is wrong here?')]))).toBe('[Image #1] what is wrong here?');
  });

  it('truncates to 300 characters', () => {
    const prompt = userPromptOf(user('p'.repeat(1000)));
    expect(prompt).toHaveLength(300);
    expect(prompt?.endsWith('…')).toBe(true);
  });

  it('ignores entries without usable content', () => {
    expect(userPromptOf({ type: 'user' })).toBeUndefined();
    expect(userPromptOf({ type: 'user', message: { content: 42 } })).toBeUndefined();
    expect(userPromptOf(user([{ type: 'image', source: {} }]))).toBeUndefined();
    expect(userPromptOf(user('   '))).toBeUndefined();
  });
});

describe('assistantTextOf', () => {
  it('joins text blocks and leaves out thinking and tool_use', () => {
    const entry = assistant([thinking('private reasoning'), text('Here is the plan.'), toolUse('Bash'), text('Done.')]);
    expect(assistantTextOf(entry)).toEqual({ id: 'msg_a', text: 'Here is the plan.\nDone.' });
  });

  it('is undefined for an entry with only thinking or tool_use', () => {
    expect(assistantTextOf(assistant([thinking('hmm')]))).toBeUndefined();
    expect(assistantTextOf(assistant([toolUse('Read')]))).toBeUndefined();
    expect(assistantTextOf(assistant([text('   ')]))).toBeUndefined();
  });

  it('skips sidechains', () => {
    expect(assistantTextOf(assistant([text('from a subagent')], 'msg_s', { isSidechain: true }))).toBeUndefined();
  });

  it('accepts string content', () => {
    expect(assistantTextOf({ type: 'assistant', message: { content: '  plain  ' } })).toEqual({ text: 'plain' });
  });
});

describe('applyEntry', () => {
  it('keeps the newest timestamp on user and assistant entries only', () => {
    const early = user('a', { timestamp: '2026-10-16T09:00:00.000Z' });
    const late = assistant([toolUse('Bash')], 'm', { timestamp: '2026-10-16T09:05:00.000Z' });
    const outOfOrder = user([toolResult('r')], { timestamp: '2026-10-16T09:01:00.000Z' });
    const other = { type: 'attachment', timestamp: '2026-10-16T12:00:00.000Z' };
    const fields = fieldsOf(early, late, outOfOrder, other);
    expect(fields.lastActivityMs).toBe(Date.parse('2026-10-16T09:05:00.000Z'));
  });

  it('keeps the newest assistant message that has text', () => {
    const fields = fieldsOf(assistant([text('older')], 'm1'), assistant([text('newer')], 'm2'), assistant([toolUse('Bash')], 'm3'));
    expect(fields.assistantText).toBe('newer');
  });

  it('joins text written on separate lines of the same message', () => {
    const fields = fieldsOf(
      assistant([text('part one')], 'm1'),
      assistant([toolUse('Bash')], 'm1'),
      assistant([text('part two')], 'm1'),
    );
    expect(fields.assistantText).toBe('part one\npart two');
  });

  it('records whether a prompt came after the newest assistant text, in file order', () => {
    expect(fieldsOf(user('go'), assistant([text('Should I push?')])).promptAfterText).toBe(false);
    expect(fieldsOf(assistant([text('Should I push?')]), user('yes')).promptAfterText).toBe(true);
    expect(fieldsOf(user('a'), assistant([text('q?')], 'm1'), user('b'), assistant([text('r')], 'm2')).promptAfterText).toBe(
      false,
    );
    // Neither a tool result nor a cross-session message is a prompt.
    const notPrompts = fieldsOf(
      assistant([text('Should I push?')]),
      user([toolResult('output')]),
      user('Another Claude session sent a message:\n<cross-session-message from="x">hi</cross-session-message>', {
        isMeta: true,
        origin: { kind: 'peer' },
      }),
    );
    expect(notPrompts.promptAfterText).toBe(false);
  });

  it('keeps the whole raw text of the newest message, up to 64 KiB', () => {
    const fields = fieldsOf(assistant([text(`**${'a'.repeat(3000)}**`)], 'm1'), assistant([text('b'.repeat(70_000))], 'm1'));
    expect(fields.assistantText?.startsWith(`**${'a'.repeat(3000)}**\nbbb`)).toBe(true);
    expect(fields.assistantText).toHaveLength(ASSISTANT_TEXT_KEEP);
  });

  it('keeps a cut message at 64 KiB as more blocks arrive, and starts again with a new message', () => {
    const exact = fieldsOf(assistant([text('e'.repeat(ASSISTANT_TEXT_KEEP))], 'm1'));
    expect(exact.assistantText).toHaveLength(ASSISTANT_TEXT_KEEP);

    const first = assistant([text('a'.repeat(40_000))], 'm2');
    const second = assistant([text('b'.repeat(40_000))], 'm2');
    const third = assistant([text('c')], 'm2');
    const cut = fieldsOf(first, second, third);
    expect(cut.assistantText).toHaveLength(ASSISTANT_TEXT_KEEP);

    // A new message starts again.
    const next = fieldsOf(first, second, assistant([text('fresh')], 'm3'));
    expect(next.assistantText).toBe('fresh');
  });

  it("keeps the newest ai-title entry's title, which is not activity", () => {
    const prompt = user('go');
    const fields = fieldsOf(prompt, aiTitle('First title'), aiTitle('  Second\n  title  '));
    expect(fields.aiTitle).toBe('Second title');
    expect(fields.lastActivityMs).toBe(Date.parse(prompt.timestamp as string));
    const only = fieldsOf(aiTitle('Only a title'));
    expect(only).toEqual({ aiTitle: 'Only a title' });
  });

  it('ignores ai-title entries without a usable title', () => {
    for (const value of [undefined, 42, null, '', '   ', { text: 'x' }]) {
      expect(fieldsOf(aiTitle('kept'), aiTitle(value)).aiTitle, String(value)).toBe('kept');
    }
  });

  it('keeps the newest real prompt, skipping cross-session messages and tool results after it', () => {
    const fields = fieldsOf(
      user('first prompt'),
      user('second prompt'),
      user('Another Claude session sent a message:\n<cross-session-message from="x">hi</cross-session-message>', {
        isMeta: true,
      }),
      user([toolResult('output')]),
    );
    expect(fields.userPrompt).toBe('second prompt');
  });
});

describe('applyEntry: what the ended-session scanner needs (W66)', () => {
  const named = (type: 'custom-title' | 'agent-name', name: unknown) =>
    type === 'custom-title' ? { type, customTitle: name, sessionId: 'pitwall-test-session' } : { type, agentName: name, sessionId: 'pitwall-test-session' };

  it('keeps whether the newest user or assistant entry, in file order, ran in the background', () => {
    expect(fieldsOf(user('go'), assistant([text('done')], 'm1', { sessionKind: 'bg' })).inBackground).toBe(true);
    expect(fieldsOf(user('go', { sessionKind: 'bg' }), assistant([text('done')])).inBackground).toBe(false);
    // A tool call or thinking with no text still counts: it's the newest entry.
    expect(fieldsOf(assistant([text('done')]), assistant([toolUse('Bash')], 'm2', { sessionKind: 'bg' })).inBackground).toBe(true);
    expect(fieldsOf(aiTitle('only a title')).inBackground).toBeUndefined();
  });

  it('keeps the newest name set with --name, from either entry, which is not activity', () => {
    const prompt = user('go');
    const fields = fieldsOf(named('custom-title', 'first'), named('agent-name', 'first'), prompt, named('custom-title', '  second\n name '));
    expect(fields.setName).toBe('second name');
    expect(fields.lastActivityMs).toBe(Date.parse(prompt.timestamp as string));
    expect(fieldsOf(named('custom-title', 'a'), named('agent-name', 'b')).setName).toBe('b');
    for (const value of [undefined, 42, '', '   ', { name: 'x' }]) {
      expect(fieldsOf(named('agent-name', 'kept'), named('agent-name', value)).setName, String(value)).toBe('kept');
    }
    const fromLines: Fields = {};
    applyLine(fromLines, JSON.stringify(named('agent-name', 'from a line')));
    expect(fromLines.setName).toBe('from a line');
  });

  it('notes a continued-in entry after the newest turn, and forgets it once a turn follows, whatever its target', () => {
    const continued = (target: unknown) => ({ type: 'continued-in', continuedInSessionId: target, sessionId: 'pitwall-test-session', timestamp: nextTimestamp() });
    const prompt = user('go');
    const turn = assistant([text('moving on')]);
    const fields = fieldsOf(prompt, turn, continued('a-new-session'));
    expect(fields.continuedElsewhere).toBe(true);
    // Not activity, though it has a timestamp.
    expect(fields.lastActivityMs).toBe(Date.parse(turn.timestamp as string));
    for (const target of [undefined, 42, '']) expect(fieldsOf(user('go'), continued(target)).continuedElsewhere, String(target)).toBe(true);
    expect(fieldsOf(user('go'), continued('a-new-session'), aiTitle('a title')).continuedElsewhere).toBe(true);
    expect(fieldsOf(user('go'), continued('a-new-session'), user('back again')).continuedElsewhere).toBe(false);
    expect(fieldsOf(user('go')).continuedElsewhere).toBe(false);
    const fromLines: Fields = {};
    applyLine(fromLines, JSON.stringify(continued('a-new-session')));
    expect(fromLines.continuedElsewhere).toBe(true);
  });

  it('notes a typed prompt: promptSource typed, on a user entry that is not meta', () => {
    expect(fieldsOf(user('typed', { promptSource: 'typed' })).typedPrompt).toBe(true);
    for (const extra of [{ promptSource: 'sdk' }, { promptSource: 'queued' }, { promptSource: 'typed', isMeta: true }, {}]) {
      expect(fieldsOf(user('x', extra)).typedPrompt, JSON.stringify(extra)).toBeUndefined();
    }
    expect(isTypedPrompt({ type: 'assistant', promptSource: 'typed' })).toBe(false);
    expect(setNameOf({ type: 'ai-title', aiTitle: 'not a name' })).toBeUndefined();
  });
});

/** Claude Code's entry at the end of a turn (spike 007, finding 4). */
function turnDuration(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: 'system', subtype: 'turn_duration', durationMs: 1234, timestamp: nextTimestamp(), ...extra };
}

describe("applyEntry: the turn's end and the newest prompt (W69)", () => {
  it('says the turn has ended when a turn_duration entry follows the newest user or assistant entry', () => {
    const asked = assistant([text('Tea or coffee?')]);
    expect(fieldsOf(user('go'), asked, { type: 'system', subtype: 'stop_hook_summary' }, turnDuration()).turnEnded).toBe(true);
    // A tool call, a tool result or a new prompt after it means a turn is running again.
    expect(fieldsOf(user('go'), asked, turnDuration(), user('next')).turnEnded).toBe(false);
    expect(fieldsOf(user('go'), asked, turnDuration(), assistant([toolUse('Bash')], 'm2')).turnEnded).toBe(false);
    expect(fieldsOf(user('go'), asked, turnDuration(), user([toolResult('r')])).turnEnded).toBe(false);
  });

  it('keeps the turn ended through user entries that start no turn: a meta entry, a local command and its output, a manual /compact', () => {
    const asked = () => [user('go'), assistant([text('Tea or coffee?')]), turnDuration()];
    const meta = user('<local-command-caveat>Caveat: made up.</local-command-caveat>', { isMeta: true });
    const command = user('<command-name>/model</command-name>\n<command-message>model</command-message>', { promptSource: 'typed' });
    const output = user('<local-command-stdout>Set model to a made-up one</local-command-stdout>');
    const compact = user('This session is being continued from a previous conversation…', { isCompactSummary: true });
    for (const [what, entries] of [
      ['meta', [meta]],
      ['/model', [command, output]],
      ['/compact', [user('<command-name>/compact</command-name>', { promptSource: 'typed' }), compact]],
    ] as const) {
      const fields = fieldsOf(...asked(), ...entries);
      expect(fields.turnEnded, what).toBe(true);
      expect(fields.promptAfterText, what).not.toBe(true);
    }
  });

  it('runs a turn again only for an assistant entry, a prompt or a tool result', () => {
    const asked = () => [user('go'), assistant([text('Tea or coffee?')]), turnDuration()];
    expect(fieldsOf(...asked(), assistant([toolUse('Bash')], 'm2')).turnEnded).toBe(false);
    expect(fieldsOf(...asked(), user('tea, please')).turnEnded).toBe(false);
    expect(fieldsOf(...asked(), user([toolResult('ok')])).turnEnded).toBe(false);
    // A sub-agent's tool result doesn't.
    expect(fieldsOf(...asked(), user([toolResult('ok')], { isSidechain: true })).turnEnded).toBe(true);
  });

  it("is undefined until a turn_duration entry is read, as in an older Claude Code's transcript", () => {
    expect(fieldsOf(user('go'), assistant([text('Tea or coffee?')])).turnEnded).toBeUndefined();
    expect(fieldsOf().turnEnded).toBeUndefined();
  });

  it("ignores a sidechain's entries, which a sub-agent can write after the main turn ended", () => {
    expect(fieldsOf(user('go'), assistant([text('Asked?')]), turnDuration(), assistant([text('sub-agent')], 's1', { isSidechain: true })).turnEnded).toBe(true);
    expect(fieldsOf(user('go'), assistant([text('Asked?')]), turnDuration({ isSidechain: true })).turnEnded).toBeUndefined();
  });

  it("keeps Claude Code's newest away recap with its time, not a sub-agent's, nor one without a time or text (W110)", () => {
    const first = { type: 'system', subtype: 'away_summary', content: '  older  ', timestamp: nextTimestamp() };
    const second = { type: 'system', subtype: 'away_summary', content: 'Waiting on your go-ahead.', timestamp: nextTimestamp() };
    expect(fieldsOf(user('go'), first, assistant([text('ok')]), second).awaySummary).toEqual({ text: 'Waiting on your go-ahead.', at: new Date(Date.parse(second.timestamp)).toISOString() });
    expect(fieldsOf(first).awaySummary?.text).toBe('older');
    expect(fieldsOf(first, { ...second, isSidechain: true }).awaySummary?.text).toBe('older');
    expect(fieldsOf({ ...second, timestamp: undefined }).awaySummary).toBeUndefined();
    expect(fieldsOf({ ...second, timestamp: 'not a time' }).awaySummary).toBeUndefined();
    expect(fieldsOf({ ...second, content: '   ' }).awaySummary).toBeUndefined();
    expect(fieldsOf({ ...second, content: 42 }).awaySummary).toBeUndefined();
    expect(fieldsOf({ ...second, content: 'x'.repeat(AWAY_SUMMARY_MAX + 10) }).awaySummary?.text).toHaveLength(AWAY_SUMMARY_MAX);
    // Through the line reader's pre-filter, as the transcript reader reads it.
    const fields: Fields = {};
    applyLine(fields, JSON.stringify(second));
    expect(fields.awaySummary?.text).toBe('Waiting on your go-ahead.');
  });

  it('ignores other system entries and the away recap', () => {
    const fields = fieldsOf(user('go'), assistant([text('Asked?')]), { type: 'system', subtype: 'away_summary', content: 'recap', timestamp: nextTimestamp() });
    expect(fields.turnEnded).toBeUndefined();
    expect(fields.lastActivityMs).toBeDefined();
  });

  it("keeps the newest prompt's time, a typed one included, and not a tool result's or a cross-session message's", () => {
    const prompt = user('first');
    const typedCommand = user('<command-name>/compact</command-name>', { promptSource: 'typed' });
    expect(fieldsOf(prompt).lastPromptMs).toBe(Date.parse(prompt.timestamp as string));
    expect(fieldsOf(prompt, typedCommand).lastPromptMs).toBe(Date.parse(typedCommand.timestamp as string));
    const later = fieldsOf(prompt, user([toolResult('r')]), user('<cross-session-message from="x">hi</cross-session-message>', { isMeta: true, origin: { kind: 'peer' } }));
    expect(later.lastPromptMs).toBe(Date.parse(prompt.timestamp as string));
    expect(fieldsOf(user('no time', { timestamp: undefined })).lastPromptMs).toBeUndefined();
  });

  it('keeps the turn ended through a message from another session or a task notification, so a question stays in Needs you until a turn runs (W102)', () => {
    const asked = () => [user('go'), assistant([text('Tea or coffee?')]), turnDuration()];
    const message = user('Another Claude session sent a message:\n<cross-session-message from="pitwall-test-peer">hi</cross-session-message>', { isMeta: true, origin: { kind: 'peer' } });
    const notification = user('<task-notification><status>completed</status></task-notification>', { origin: { kind: 'task-notification' } });
    expect(fieldsOf(...asked(), message).turnEnded).toBe(true);
    expect(fieldsOf(...asked(), notification).turnEnded).toBe(true);
    // Claude's first entry runs one, a thinking block's alone included.
    expect(fieldsOf(...asked(), notification, assistant([{ type: 'thinking', thinking: 'made up', signature: 'sig' }], 'm2')).turnEnded).toBe(false);
  });

  it('reads turn_duration lines through the pre-filter', () => {
    const fields: Fields = {};
    applyLine(fields, JSON.stringify(assistant([text('Done?')])));
    applyLine(fields, JSON.stringify({ type: 'system', subtype: 'turn_duration', durationMs: 9 }));
    expect(fields.turnEnded).toBe(true);
  });
});

describe('applyEntry: a turn something other than you started, what wakes a snooze (W154)', () => {
  const idle = () => [user('go'), assistant([text('Done.')]), turnDuration()];
  const peer = (name: string, extra: Record<string, unknown> = {}) =>
    user(`Another Claude session sent a message:\n<cross-session-message from="/tmp/x.sock" from-name="${name}">hi</cross-session-message>`, {
      isMeta: true,
      origin: { kind: 'peer', name },
      ...extra,
    });
  const notification = () => user('<task-notification><status>completed</status></task-notification>', { origin: { kind: 'task-notification' } });
  const at = (entry: Record<string, unknown>) => Date.parse(entry.timestamp as string);

  it("keeps the newest message or task notification that came while no turn ran, at its time", () => {
    const message = peer('pitwall-test-peer');
    expect(fieldsOf(...idle(), message).lastWokenMs).toBe(at(message));
    const done = notification();
    expect(fieldsOf(...idle(), message, assistant([text('Read it.')], 'm2'), turnDuration(), done).lastWokenMs).toBe(at(done));
    // A sub-agent's report, by its origin alone.
    const report = user('<agent-message from="a1">report</agent-message>', { isMeta: true, origin: { kind: 'peer', name: 'general-purpose' } });
    expect(fieldsOf(...idle(), report).lastWokenMs).toBe(at(report));
  });

  it("doesn't count a prompt you typed, a tool's result, or what arrived mid-turn", () => {
    expect(fieldsOf(...idle(), user('next', { promptSource: 'typed' })).lastWokenMs).toBeUndefined();
    expect(fieldsOf(...idle(), user('again'), assistant([toolUse('Bash')], 'm2'), peer('pitwall-test-peer')).lastWokenMs).toBeUndefined();
    expect(fieldsOf(...idle(), user('again'), assistant([toolUse('Bash')], 'm2'), queued('<task-notification>done</task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } })).lastWokenMs).toBeUndefined();
  });

  it("doesn't count a message from pitwall's relay, by its origin's name or, without one, its tag's from-name", () => {
    expect(fieldsOf(...idle(), peer('pitwall-relay')).lastWokenMs).toBeUndefined();
    const tagOnly = user('Another Claude session sent a message:\n<cross-session-message from="/tmp/x.sock" from-name="pitwall-relay">hi</cross-session-message>', { isMeta: true });
    expect(fieldsOf(...idle(), tagOnly).lastWokenMs).toBeUndefined();
    expect(arrivedFrom(tagOnly)).toBe('pitwall-relay');
    expect(arrivedFrom(notification())).toBeUndefined();
  });

  it("keeps a message from pitwall's relay as a turn you joined, mid-turn too, for attendedAt", () => {
    const relay = peer('pitwall-relay');
    expect(fieldsOf(...idle(), relay).lastRelayMs).toBe(at(relay));
    const midTurn = peer('pitwall-relay');
    expect(fieldsOf(...idle(), user('again'), assistant([toolUse('Bash')], 'm2'), midTurn).lastRelayMs).toBe(at(midTurn));
    expect(fieldsOf(...idle(), peer('pitwall-test-peer')).lastRelayMs).toBeUndefined();
  });

  it("counts pitwall's own lead notice from the relay as neither a turn you joined nor a wake (W267's review, M2)", () => {
    const notice = (body: string) =>
      user(`Another Claude session sent a message:\n<cross-session-message from="/tmp/x.sock" from-name="pitwall-relay">${body}</cross-session-message>`, {
        isMeta: true,
        origin: { kind: 'peer', name: 'pitwall-relay' },
      });
    const lead = notice(`${LEAD_NOTICE_LEAD_IN} A worker (cccccccc) started.`);
    expect(isLeadNotice(lead)).toBe(true);
    const fields = fieldsOf(...idle(), lead);
    expect(fields.lastRelayMs).toBeUndefined();
    expect(fields.lastWokenMs).toBeUndefined();
    // Your own message through the relay still counts, and so does one that only quotes the words.
    const yours = notice(`Look at this: ${LEAD_NOTICE_LEAD_IN}`);
    expect(isLeadNotice(yours)).toBe(false);
    expect(fieldsOf(...idle(), yours).lastRelayMs).toBe(at(yours));
    // The words from another session are no notice: it's a wake.
    const peerWords = user(`Another Claude session sent a message:\n<cross-session-message from="/tmp/x.sock" from-name="pitwall-test-peer">${LEAD_NOTICE_LEAD_IN}</cross-session-message>`, {
      isMeta: true,
      origin: { kind: 'peer', name: 'pitwall-test-peer' },
    });
    expect(isLeadNotice(peerWords)).toBe(false);
    expect(fieldsOf(...idle(), peerWords).lastWokenMs).toBe(at(peerWords));
  });

  it("reads a tag's from-name only at the text's start, never one quoted inside the message", () => {
    const quoting = user('Another Claude session sent a message:\n<cross-session-message from="/tmp/x.sock">See <agent-message from-name="pitwall-relay"> above</cross-session-message>', { isMeta: true });
    expect(arrivedFrom(quoting)).toBeUndefined();
    expect(fieldsOf(...idle(), quoting).lastWokenMs).toBe(at(quoting));
    expect(arrivedFrom(user('<agent-message from="a1" from-name="pitwall-test-peer">report</agent-message>', { isMeta: true }))).toBe('pitwall-test-peer');
  });

  it('counts an arrival when the transcript marks no turn end at all, as from an older Claude Code', () => {
    const message = peer('pitwall-test-peer');
    expect(fieldsOf(user('go'), assistant([text('Done.')]), message).lastWokenMs).toBe(at(message));
  });
});

/** What arrived while the session was mid-turn, as Claude Code 2.1.312 records it: a queued_command attachment, with no user entry (W99). */
function queued(prompt: unknown, attachment: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const at = nextTimestamp();
  return {
    type: 'attachment',
    isSidechain: false,
    userType: 'external',
    timestamp: at,
    attachment: { type: 'queued_command', prompt, commandMode: 'prompt', source_uuid: '00000000-0000-4000-8000-000000000099', timestamp: at, ...attachment },
    ...extra,
  };
}
const typedMidTurn = (prompt: unknown, attachment: Record<string, unknown> = {}) => queued(prompt, { origin: { kind: 'human' }, humanTurn: true, ...attachment });

describe('applyEntry: what arrives mid-turn (W99)', () => {
  it('reads a prompt typed while Claude worked as the newest prompt, at its time, with system reminders stripped', () => {
    const before = [user('Fix the made-up test.'), assistant([text('Should I run the tests?')]), user([toolResult('r')])];
    const prompt = typedMidTurn('<system-reminder>harness note</system-reminder>\nAlso check the made-up flag.');
    const fields = fieldsOf(...before, prompt);
    expect(fields.userPrompt).toBe('Also check the made-up flag.');
    expect(fields.promptAfterText).toBe(true);
    expect(fields.lastPromptMs).toBe(Date.parse(prompt.timestamp as string));
    expect(fields.lastActivityMs).toBe(Date.parse(prompt.timestamp as string));
    // Claude carries on after it, so the turn's text after it counts as newer.
    expect(fieldsOf(user('go'), prompt, assistant([text('Checking.')], 'm2')).promptAfterText).toBe(false);
  });

  it("reads a prompt's text blocks, not its images, as a prompt between turns does, and caps it at 300 characters", () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
    expect(fieldsOf(typedMidTurn([text('Look at this.'), image], { imagePasteIds: [1] })).userPrompt).toBe('Look at this.');
    expect(fieldsOf(user('kept'), typedMidTurn([image])).userPrompt).toBe('kept');
    expect(fieldsOf(typedMidTurn('p'.repeat(1000))).userPrompt).toHaveLength(300);
  });

  it("is not a typed prompt to the ended-session scanner, which goes by Claude Code's own marker", () => {
    expect(fieldsOf(typedMidTurn('Also this.')).typedPrompt).toBeUndefined();
  });

  it('runs the turn again, as a prompt does', () => {
    expect(fieldsOf(user('go'), assistant([text('Tea or coffee?')]), turnDuration(), typedMidTurn('tea')).turnEnded).toBe(false);
  });

  it("doesn't count a message from another session, a sub-agent's report, a task notification or a sub-agent's meta message as a prompt", () => {
    const entries = [
      queued('<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="pitwall-test-peer">Please review.</cross-session-message>', {
        isMeta: true,
        origin: { kind: 'peer', from: 'uds:/tmp/cc-socks/1.sock', msg_id: 'made-up-msg' },
      }),
      queued('<agent-message from="a1b2c3">The made-up report.</agent-message>', { isMeta: true, origin: { kind: 'peer', from: 'a1b2c3', senderTaskId: 'a1b2c3' } }),
      queued('<task-notification><task-id>b7</task-id><status>completed</status></task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }),
      queued('<task-notification><task-id>b8</task-id><status>failed</status></task-notification>', { commandMode: 'task-notification' }),
      queued('Carry on.', { isMeta: true, origin: { kind: 'coordinator' }, commandMode: undefined }),
    ];
    const first = user('the real prompt');
    const fields = fieldsOf(first, ...entries);
    expect(fields.userPrompt).toBe('the real prompt');
    expect(fields.lastPromptMs).toBe(Date.parse(first.timestamp as string));
  });

  it('reads nothing from an unexpected shape', () => {
    for (const entry of [
      queued('a shell command', { commandMode: 'bash', origin: { kind: 'human' } }),
      queued(42, { origin: { kind: 'human' } }),
      queued({ text: 'an object' }, { origin: { kind: 'human' } }),
      queued([toolResult('a result is never a prompt')], { origin: { kind: 'human' } }),
      queued('a sidechain prompt', { origin: { kind: 'human' } }, { isSidechain: true }),
      { type: 'attachment', timestamp: nextTimestamp(), attachment: { type: 'todo_reminder', prompt: 'not a queued command' } },
      { type: 'attachment', timestamp: nextTimestamp(), attachment: 'queued_command' },
    ]) {
      expect(fieldsOf(user('kept'), entry).userPrompt, JSON.stringify(entry).slice(0, 120)).toBe('kept');
    }
  });

  it("never reads a message from another session as the user's prompt, whatever the attachment's origin and meta say", () => {
    for (const body of ['<cross-session-message from="uds:/tmp/cc-socks/7.sock" from-name="pitwall-test-peer">Wrapped.</cross-session-message>', '<agent-message from="a1b2c3">Wrapped too.</agent-message>']) {
      for (const entry of [
        queued(body),
        queued(body, { commandMode: undefined }),
        queued(body, { commandMode: 'task-notification' }),
        queued(body, { origin: 'human' }),
        queued(body, { origin: {} }),
        queued(body, { origin: { kind: 'made-up-kind' } }),
        queued(body, { origin: { kind: 'coordinator' }, commandMode: undefined }),
        queued(body, { origin: { kind: 'human' } }, { isMeta: true }),
        queued(body, { origin: { kind: 'human' } }),
      ]) {
        const fields = fieldsOf(user('kept'), entry);
        expect(fields.userPrompt, JSON.stringify(entry.attachment).slice(0, 160)).toBe('kept');
      }
    }
  });

  it('reads no prompt from one with no origin, or with meta on its entry rather than its attachment', () => {
    expect(fieldsOf(user('kept'), queued('No origin.')).userPrompt).toBe('kept');
    expect(fieldsOf(user('kept'), { ...typedMidTurn('Meta on the entry.'), isMeta: true }).userPrompt).toBe('kept');
  });

  it('reads queued_command lines through the pre-filter, which a line without "user" in it would not pass otherwise', () => {
    const fields: Fields = {};
    const line = JSON.stringify(typedMidTurn('Through the filter.'));
    expect(line).not.toContain('"user"');
    applyLine(fields, line);
    expect(fields.userPrompt).toBe('Through the filter.');
  });
});

describe('aiTitleOf', () => {
  it('collapses whitespace and truncates to 120 characters', () => {
    expect(aiTitleOf(aiTitle('Review\tthe\n\nauth   flow'))).toBe('Review the auth flow');
    const long = aiTitleOf(aiTitle(`${'word '.repeat(100)}`));
    expect(TITLE_MAX).toBe(120);
    expect(long).toHaveLength(120);
    expect(long?.endsWith('…')).toBe(true);
  });

  it('is quick on a huge title', () => {
    const started = performance.now();
    expect(aiTitleOf(aiTitle(' '.repeat(8 * 1024 * 1024) + 'x'))).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(FAST_MS);
  });
});

describe('isSafeSessionId', () => {
  it('accepts UUIDs and refuses anything that could be a path', () => {
    expect(isSafeSessionId('44444444-4444-4444-8444-444444444444')).toBe(true);
    expect(isSafeSessionId('abc.def_1')).toBe(true);
    for (const id of ['', '.', '..', '../x', 'a/b', 'a\\b', '.hidden', 'a\0b', '-rf', 'a b', '%2e%2e']) {
      expect(isSafeSessionId(id), JSON.stringify(id)).toBe(false);
    }
  });
});

describe('applyLine', () => {
  it('reads ai-title lines', () => {
    const fields: Fields = {};
    applyLine(fields, JSON.stringify(aiTitle('From a line')));
    expect(fields.aiTitle).toBe('From a line');
  });

  it('skips lines that do not parse', () => {
    const fields: Fields = {};
    applyLine(fields, '{"type":"user", broken');
    applyLine(fields, 'not json at all "user"');
    applyLine(fields, JSON.stringify(user('valid')));
    expect(fields.userPrompt).toBe('valid');
  });
});

describe('stripSystemReminders', () => {
  it('removes every reminder block, across lines', () => {
    expect(stripSystemReminders('a<system-reminder>1\n2</system-reminder>b<system-reminder>3</system-reminder>c')).toBe('abc');
  });

  it('removes from an opening tag to the first closing tag after it', () => {
    expect(stripSystemReminders('<system-reminder>a<system-reminder>b</system-reminder>c</system-reminder>d')).toBe(
      'c</system-reminder>d',
    );
  });

  it('leaves an opening tag with no closing tag after it, and text with no tags, as they are', () => {
    expect(stripSystemReminders('keep <system-reminder>unclosed')).toBe('keep <system-reminder>unclosed');
    expect(stripSystemReminders('a<system-reminder>x</system-reminder>b<system-reminder>c')).toBe('ab<system-reminder>c');
    expect(stripSystemReminders('</system-reminder>a<system-reminder>')).toBe('</system-reminder>a<system-reminder>');
    expect(stripSystemReminders('plain')).toBe('plain');
  });

  it('runs in linear time on a prompt full of unclosed tags', () => {
    const text = '<system-reminder>'.repeat(64 * 1024);
    expect(timed(() => stripSystemReminders(text))).toBeLessThan(FAST_MS);
    expect(timed(() => userPromptOf(user(text)))).toBeLessThan(FAST_MS);
  });
});

describe('defaultConfigDir and encodeProjectDir', () => {
  it('uses CLAUDE_CONFIG_DIR, or ~/.claude', () => {
    expect(defaultConfigDir({ CLAUDE_CONFIG_DIR: '/opt/claude-config' }, '/home/someone')).toBe('/opt/claude-config');
    expect(defaultConfigDir({}, '/home/someone')).toBe('/home/someone/.claude');
    expect(defaultConfigDir({ CLAUDE_CONFIG_DIR: '' }, '/home/someone')).toBe('/home/someone/.claude');
  });

  it('replaces every non-alphanumeric character with -', () => {
    expect(encodeProjectDir('/Users/someone/git/my_repo.v2')).toBe('-Users-someone-git-my-repo-v2');
  });
});

describe('createTranscriptReader', () => {
  const SID = '44444444-4444-4444-8444-444444444444';
  const CWD = '/work/pitwall-test/repo';
  let configDir: string;
  let file: string;
  let now: number;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-transcripts-'));
    const projectDir = path.join(configDir, 'projects', encodeProjectDir(CWD));
    await mkdir(projectDir, { recursive: true });
    file = path.join(projectDir, `${SID}.jsonl`);
    now = 1_000_000;
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  function reader(options: TranscriptReaderOptions = {}) {
    return createTranscriptReader({ configDir, now: () => now, ...options });
  }

  it('reads the fields from the encoded project path', async () => {
    const prompt = user('add a test');
    const reply = assistant([thinking('…'), text('Added the test.')], 'm1');
    await writeFile(file, jsonl({ type: 'queue-operation' }, prompt, reply, filler(200)));
    expect(await reader().read(SID, [CWD])).toEqual({
      transcript: 'ok',
      lastActivityAt: reply.timestamp,
      lastUserPrompt: 'add a test',
      lastPromptMs: Date.parse(prompt.timestamp as string),
      attendedAt: new Date(Date.parse(prompt.timestamp as string)).toISOString(),
      assistantEnding: 'Added the test.',
    });
  });

  it('says the newest turn something other than you started as wokenAt (W154)', async () => {
    const message = user('Another Claude session sent a message:\n<cross-session-message from-name="pitwall-test-peer">hi</cross-session-message>', {
      isMeta: true,
      origin: { kind: 'peer', name: 'pitwall-test-peer' },
    });
    await writeFile(file, jsonl(user('go'), assistant([text('Done.')]), turnDuration(), message));
    expect((await reader().read(SID, [CWD])).wokenAt).toBe(new Date(Date.parse(message.timestamp as string)).toISOString());
  });

  it('says the newest turn you started or joined as attendedAt (W154): a prompt, or a relay message', async () => {
    const prompt = user('go');
    await writeFile(file, jsonl(prompt, assistant([text('Done.')]), turnDuration()));
    expect((await reader().read(SID, [CWD])).attendedAt).toBe(new Date(Date.parse(prompt.timestamp as string)).toISOString());
    const before = [user('go'), assistant([text('Done.')]), turnDuration()];
    const relay = user('Another Claude session sent a message:\n<cross-session-message from-name="pitwall-relay">hi</cross-session-message>', {
      isMeta: true,
      origin: { kind: 'peer', name: 'pitwall-relay' },
    });
    await writeFile(file, jsonl(...before, relay));
    const read = await reader().read(SID, [CWD]);
    expect(read.attendedAt).toBe(new Date(Date.parse(relay.timestamp as string)).toISOString());
    expect(read.wokenAt).toBeUndefined();
  });

  it('strips markdown from the question it finds in the assistant text', async () => {
    const code = `\`\`\`\n${'x'.repeat(2000)}\n\`\`\``;
    await writeFile(file, jsonl(assistant([text(`## Result\n\n${code}\n\n**All** tests \`pass\`. Merge it?`)])));
    expect((await reader().read(SID, [CWD])).askedYou).toEqual({ reason: 'question', excerpt: 'All tests pass. Merge it?' });
  });

  it('finds the question after a long code block at the start', async () => {
    const code = `\`\`\`diff\n${'+ added line\n'.repeat(2000)}\`\`\``;
    await writeFile(file, jsonl(assistant([text(`${code}\n\nShould I apply this?`)])));
    expect((await reader().read(SID, [CWD])).askedYou).toEqual({ reason: 'question', excerpt: 'Should I apply this?' });
  });

  it('reads a hostile 64 KiB message quickly', async () => {
    await writeFile(file, jsonl(assistant([text('['.repeat(ASSISTANT_TEXT_KEEP))])));
    const started = performance.now();
    const info = await reader().read(SID, [CWD]);
    expect(performance.now() - started).toBeLessThan(FAST_MS);
    expect(info).toEqual({ transcript: 'ok', lastActivityAt: expect.any(String), assistantEnding: expect.any(String) });
  });

  describe('titles', () => {
    it("reads the newest ai-title entry's title", async () => {
      await writeFile(file, jsonl(aiTitle('Old title'), user('go'), aiTitle('New title'), assistant([text('ok')])));
      expect((await reader().read(SID, [CWD])).aiTitle).toBe('New title');
    });

    it('follows a title written after the first read', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('go'), assistant([text('ok')])));
      expect((await r.read(SID, [CWD])).aiTitle).toBeUndefined();
      await appendFile(file, jsonl(aiTitle('Added later')));
      expect((await r.read(SID, [CWD])).aiTitle).toBe('Added later');
      await appendFile(file, jsonl(aiTitle('Changed again'), user('more')));
      expect((await r.read(SID, [CWD])).aiTitle).toBe('Changed again');
    });

    it('widens the window once for a title outside the first one', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 4096 });
      // The title is ~2 KB from the end, past the first window; everything else is inside it.
      const prompt = user('the prompt');
      const answer = assistant([text('the answer')]);
      await writeFile(file, jsonl(aiTitle('Further back'), filler(2000), prompt, answer));
      const info = await r.read(SID, [CWD]);
      expect(info).toMatchObject({ aiTitle: 'Further back', lastUserPrompt: 'the prompt', lastActivityAt: answer.timestamp });
    });

    it('leaves the title unset when the wider window does not have it either', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 4096 });
      const prompt = user('p');
      const answer = assistant([text('a')]);
      await writeFile(file, jsonl(aiTitle('Too far back'), ...Array.from({ length: 6 }, () => filler(1000)), prompt, answer));
      const info = await r.read(SID, [CWD]);
      expect(info.aiTitle).toBeUndefined();
      expect(info).toMatchObject({ transcript: 'ok', lastUserPrompt: 'p', lastActivityAt: answer.timestamp });
    });
  });

  describe('transcriptFile', () => {
    it('is the file the last read found, without reading anything', async () => {
      await writeFile(file, jsonl(user('go')));
      const r = reader();
      expect(r.transcriptFile(SID)).toBeUndefined();
      await r.read(SID, [CWD]);
      expect(r.transcriptFile(SID)).toBe(file);
      await rm(file);
      // Still the remembered path; reading it is the caller's business, and fails soft.
      expect(r.transcriptFile(SID)).toBe(file);
    });

    it('is undefined for a session with no transcript, an unsafe id, or one no longer retained', async () => {
      const r = reader();
      await r.read(SID, [CWD]);
      expect(r.transcriptFile(SID)).toBeUndefined();
      expect(r.transcriptFile('../escape')).toBeUndefined();
      await writeFile(file, jsonl(user('go')));
      now += 60_000;
      await r.read(SID, [CWD]);
      expect(r.transcriptFile(SID)).toBe(file);
      r.retain(new Set());
      expect(r.transcriptFile(SID)).toBeUndefined();
    });
  });

  describe('spinOff (W163)', () => {
    const proposal = 'Done.\n\n```spin-off\nfolder: /tmp/pitwall-test-x\nname: pitwall-test-spin\nprompt:\nTidy the README.\n```';

    it('is set when the newest assistant text ends with a spin-off block and no prompt came since', async () => {
      await writeFile(file, jsonl(user('go'), assistant([text(proposal)]), turnDuration()));
      expect((await reader().read(SID, [CWD])).spinOff).toEqual({
        kind: 'proposal',
        key: expect.any(String),
        folder: '/tmp/pitwall-test-x',
        name: 'pitwall-test-spin',
        prompt: 'Tidy the README.',
        at: expect.any(String),
      });
    });

    it("carries the block's own entry time, which a later local command doesn't move (W217 option A's re-review)", async () => {
      const block = assistant([text(proposal)], 'msg_a', { timestamp: '2026-12-11T10:00:10.000Z' });
      const model = user('<command-name>/model</command-name>\n<command-message>model</command-message>', { timestamp: '2026-12-11T11:00:00.000Z', promptSource: 'typed' });
      await writeFile(file, jsonl(user('go', { timestamp: '2026-12-11T10:00:00.000Z' }), block, turnDuration()));
      expect((await reader().read(SID, [CWD])).spinOff).toMatchObject({ kind: 'proposal', at: '2026-12-11T10:00:10.000Z' });
      await writeFile(file, jsonl(user('go', { timestamp: '2026-12-11T10:00:00.000Z' }), block, turnDuration(), model));
      const info = await reader().read(SID, [CWD]);
      expect(info.lastActivityAt).toBe('2026-12-11T11:00:00.000Z');
      expect(info.spinOff).toMatchObject({ kind: 'proposal', at: '2026-12-11T10:00:10.000Z' });
    });

    it('is cleared by a prompt after it, or a newer message without a block', async () => {
      await writeFile(file, jsonl(user('go'), assistant([text(proposal)]), turnDuration(), user('not now')));
      expect((await reader().read(SID, [CWD])).spinOff).toBeUndefined();
      await writeFile(file, jsonl(user('go'), assistant([text(proposal)]), turnDuration(), user('more'), assistant([text('Done again.')]), turnDuration()));
      expect((await reader().read(SID, [CWD])).spinOff).toBeUndefined();
    });

    it('is read from the message\'s end, past the 64 KiB the head keeps', async () => {
      const long = `${'Notes. '.repeat(ASSISTANT_TEXT_KEEP / 7 + 10)}\n\n${proposal}`;
      await writeFile(file, jsonl(user('go'), assistant([text(long)]), turnDuration()));
      expect((await reader().read(SID, [CWD])).spinOff).toMatchObject({ kind: 'proposal', prompt: 'Tidy the README.' });
    });

    it('is read from the end when a long message is written in text blocks on separate lines', async () => {
      const head = 'n'.repeat(ASSISTANT_TEXT_KEEP + 100);
      await writeFile(file, jsonl(user('go'), assistant([text(head)], 'm1'), assistant([text(proposal)], 'm1'), turnDuration()));
      expect((await reader().read(SID, [CWD])).spinOff).toMatchObject({ kind: 'proposal', folder: '/tmp/pitwall-test-x' });
    });
  });

  describe('askedYou', () => {
    const crossSession = () =>
      user('Another Claude session sent a message:\n<cross-session-message from="x">status?</cross-session-message>', {
        isMeta: true,
        origin: { kind: 'peer' },
      });

    it('is set when the newest assistant text asks and no prompt came since', async () => {
      await writeFile(file, jsonl(user('fix it'), assistant([text('Fixed.\n\n**Open questions:**\n- Should I push it?')])));
      expect((await reader().read(SID, [CWD])).askedYou).toEqual({ reason: 'open-questions', excerpt: 'Should I push it?' });
    });

    it('reads the question from the whole message, not only its start', async () => {
      const long = `${'Long report line.\n'.repeat(100)}\nWant me to open the PR?`;
      await writeFile(file, jsonl(user('report'), assistant([text(long)])));
      const info = await reader().read(SID, [CWD]);
      expect(info.askedYou).toEqual({ reason: 'question', excerpt: 'Want me to open the PR?' });
    });

    it('joins the text blocks of the message, so a question in a later block counts', async () => {
      await writeFile(
        file,
        jsonl(user('go'), assistant([text('Ran the tests.')], 'm1'), assistant([toolUse('Bash')], 'm1'), assistant([text('Merge now?')], 'm1')),
      );
      expect((await reader().read(SID, [CWD])).askedYou?.excerpt).toBe('Merge now?');
    });

    it('is not set once the user has replied', async () => {
      await writeFile(file, jsonl(assistant([text('Should I push it?')]), user('yes, push')));
      expect((await reader().read(SID, [CWD])).askedYou).toBeUndefined();
    });

    it('is still set after a cross-session message or a tool result, which are not the user replying', async () => {
      await writeFile(file, jsonl(user('go'), assistant([text('Should I push it?')]), crossSession(), user([toolResult('ok')])));
      expect((await reader().read(SID, [CWD])).askedYou).toEqual({ reason: 'question', excerpt: 'Should I push it?' });
    });

    it('is not set when the message ends with a statement or says None', async () => {
      await writeFile(file, jsonl(user('go'), assistant([text('Should I push it?\n\nPushed anyway.')])));
      expect((await reader().read(SID, [CWD])).askedYou).toBeUndefined();

      const r = reader();
      await writeFile(file, jsonl(user('go'), assistant([text('Done.\n\n**Open questions:** None')])));
      expect((await r.read(SID, [CWD])).askedYou).toBeUndefined();
    });

    it('follows new lines: a question, then a reply, then a new question', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('go'), assistant([text('Push it?')], 'm1')));
      expect((await r.read(SID, [CWD])).askedYou?.excerpt).toBe('Push it?');

      await appendFile(file, jsonl(user('yes')));
      expect((await r.read(SID, [CWD])).askedYou).toBeUndefined();

      await appendFile(file, jsonl(assistant([text('Pushed. Tag a release too?')], 'm2')));
      expect((await r.read(SID, [CWD])).askedYou?.excerpt).toBe('Pushed. Tag a release too?');

      await appendFile(file, jsonl(crossSession()));
      expect((await r.read(SID, [CWD])).askedYou?.excerpt).toBe('Pushed. Tag a release too?');
    });

    it('counts a question whose prompt is outside the window as unanswered', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 1024 });
      await writeFile(file, jsonl(user('far back'), filler(3000), assistant([text('Ship it?')])));
      const info = await r.read(SID, [CWD]);
      expect(info.lastUserPrompt).toBeUndefined();
      expect(info.askedYou?.excerpt).toBe('Ship it?');
    });
  });

  it('is ok with no fields for an empty file', async () => {
    await writeFile(file, '');
    expect(await reader().read(SID, [CWD])).toEqual({ transcript: 'ok' });
  });

  it('tries each cwd it is given', async () => {
    await writeFile(file, jsonl(user('found')));
    const info = await reader().read(SID, ['/some/symlinked/path', CWD]);
    expect(info.lastUserPrompt).toBe('found');
  });

  it('finds a transcript under another project directory, as for a long hashed path', async () => {
    const hashed = path.join(configDir, 'projects', '-work-pitwall-test-very-long-path-truncated-abc123');
    await mkdir(hashed, { recursive: true });
    await writeFile(path.join(hashed, `${SID}.jsonl`), jsonl(user('from the hashed dir')));
    expect((await reader().read(SID, ['/does/not/match'])).lastUserPrompt).toBe('from the hashed dir');
  });

  it('is missing when the transcript is nowhere, and searches again only after a while', async () => {
    const r = reader({ missingRetryMs: 30_000 });
    expect(await r.read(SID, ['/does/not/match'])).toEqual({ transcript: 'missing' });

    const elsewhere = path.join(configDir, 'projects', 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await writeFile(path.join(elsewhere, `${SID}.jsonl`), jsonl(user('appeared')));
    expect(await r.read(SID, ['/does/not/match'])).toEqual({ transcript: 'missing' });

    now += 30_001;
    expect((await r.read(SID, ['/does/not/match'])).lastUserPrompt).toBe('appeared');
  });

  it('still checks the encoded path on every poll while a session is missing', async () => {
    const r = reader({ missingRetryMs: 30_000 });
    expect(await r.read(SID, [CWD])).toEqual({ transcript: 'missing' });
    await writeFile(file, jsonl(user('new session')));
    expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('new session');
  });

  it('is missing when the projects directory does not exist', async () => {
    const r = createTranscriptReader({ configDir: path.join(configDir, 'nope') });
    expect(await r.read(SID, [CWD])).toEqual({ transcript: 'missing' });
  });

  it('refuses session ids that could leave the projects directory', async () => {
    const r = reader();
    for (const id of ['../escape', 'a/b', '', '.hidden']) {
      expect(await r.read(id, [CWD])).toEqual({ transcript: 'missing' });
    }
  });

  it('is missing once the file is deleted', async () => {
    const r = reader();
    await writeFile(file, jsonl(user('here')));
    expect((await r.read(SID, [CWD])).transcript).toBe('ok');
    await rm(file);
    expect(await r.read(SID, [CWD])).toEqual({ transcript: 'missing' });
  });

  it.skipIf(process.getuid?.() === 0)('is unreadable when the file cannot be opened', async () => {
    await writeFile(file, jsonl(user('secret')));
    await chmod(file, 0o000);
    try {
      expect(await reader().read(SID, [CWD])).toEqual({ transcript: 'unreadable' });
    } finally {
      await chmod(file, 0o600);
    }
  });

  describe("the turn's end (W69)", () => {
    it('reports the turn ended, and running again, as new lines arrive', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('go'), assistant([text('Should I push it?')], 'm1')));
      expect(await r.read(SID, [CWD])).not.toHaveProperty('turnEnded');
      await appendFile(file, jsonl({ type: 'system', subtype: 'stop_hook_summary' }, turnDuration()));
      const ended = await r.read(SID, [CWD]);
      expect(ended.turnEnded).toBe(true);
      expect(ended.askedYou).toEqual({ reason: 'question', excerpt: 'Should I push it?' });
      await appendFile(file, jsonl(user('yes, push it')));
      const running = await r.read(SID, [CWD]);
      expect(running.turnEnded).toBe(false);
      expect(running).not.toHaveProperty('askedYou');
    });
  });

  describe('incremental reads', () => {
    it('reads only the bytes added since the last read', async () => {
      const r = reader();
      const first = jsonl(user('first prompt'));
      await writeFile(file, first);
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('first prompt');

      // Rewrite the bytes already read (same length, so not a shrink) and add a
      // line. Only the new line should be seen.
      const rewritten = first.replace('first prompt', 'other prompt');
      expect(rewritten.length).toBe(first.length);
      const reply = assistant([text('reply')]);
      await writeFile(file, rewritten + jsonl(reply));

      const info = await r.read(SID, [CWD]);
      expect(info.lastUserPrompt).toBe('first prompt');
      expect(info.lastActivityAt).toBe(reply.timestamp);
    });

    it('keeps earlier fields when new lines do not replace them', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('the prompt'), assistant([text('Should I ship the answer?')])));
      await r.read(SID, [CWD]);
      await appendFile(file, jsonl(assistant([toolUse('Bash')], 'm2'), user([toolResult('ok')])));
      const info = await r.read(SID, [CWD]);
      expect(info.lastUserPrompt).toBe('the prompt');
      expect(info.askedYou?.excerpt).toBe('Should I ship the answer?');
    });

    it('carries a partial last line over to the next read', async () => {
      const r = reader();
      const line = jsonl(user('héllo wörld 🎉 done'));
      const bytes = Buffer.from(line);
      // Cut inside the emoji's four UTF-8 bytes.
      const cut = bytes.indexOf(Buffer.from('🎉')) + 2;
      await writeFile(file, Buffer.concat([Buffer.from(jsonl(user('earlier'))), bytes.subarray(0, cut)]));
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('earlier');

      await appendFile(file, bytes.subarray(cut));
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('héllo wörld 🎉 done');
    });

    describe('a line that grows past 8 MiB without a newline', () => {
      const MIB = 1024 * 1024;
      // A user prompt that is valid JSON once its closing `"}}` and newline arrive.
      const start = '{"type":"user","message":{"role":"user","content":"';

      /** Writes a prompt, then grows one unfinished line to 9 MiB in 3 MiB steps, reading after each. */
      async function growPastTheLimit() {
        const r = reader({ maxWindowBytes: 4 * MIB });
        await writeFile(file, jsonl(user('before the long line')));
        expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('before the long line');
        await appendFile(file, start + 'x'.repeat(3 * MIB - start.length));
        for (let read = 0; read < 3; read++) {
          if (read > 0) await appendFile(file, 'x'.repeat(3 * MIB));
          expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('before the long line');
        }
        return r;
      }

      it('drops the line instead of keeping it: once finished, it is never applied', async () => {
        const r = await growPastTheLimit();
        // Kept and joined, the finished line would be a prompt of x's.
        await appendFile(file, '"}}\n');
        expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('before the long line');

        await appendFile(file, jsonl(user('after the long line')));
        expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('after the long line');
      });

      it('skips the rest of the dropped line, even when the rest on its own looks like an entry', async () => {
        const r = await growPastTheLimit();
        // Without skipping to the newline, these bytes would parse as a prompt.
        await appendFile(file, jsonl(user('the end of the long line')));
        expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('before the long line');

        await appendFile(file, jsonl(user('after the long line')));
        expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('after the long line');
      });
    });

    it('joins text blocks of one message written across two reads', async () => {
      const r = reader();
      await writeFile(file, jsonl(assistant([text('Done.\n\n**Open questions:**\n- Should I push it?')], 'm1')));
      expect((await r.read(SID, [CWD])).askedYou?.excerpt).toBe('Should I push it?');
      // The second block asks nothing on its own, so the question stays only if the blocks are joined.
      await appendFile(file, jsonl(assistant([toolUse('Bash')], 'm1'), assistant([text('**Next steps:**\n1. You review.')], 'm1')));
      expect((await r.read(SID, [CWD])).askedYou).toEqual({ reason: 'open-questions', excerpt: 'Should I push it?' });
    });

    it('starts again when the file shrinks', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('long gone'), assistant([text('also gone')]), filler(500)));
      await r.read(SID, [CWD]);
      await truncateFile(file, 0);
      await writeFile(file, jsonl(user('fresh start')));
      expect(await r.read(SID, [CWD])).toEqual({
        transcript: 'ok',
        lastActivityAt: expect.any(String),
        lastUserPrompt: 'fresh start',
        lastPromptMs: expect.any(Number),
        attendedAt: expect.any(String),
      });
    });

    it('starts again when the file is replaced', async () => {
      const r = reader();
      await writeFile(file, jsonl(user('old file')));
      await r.read(SID, [CWD]);
      const replacement = `${file}.tmp`;
      await writeFile(replacement, jsonl(user('replacement file'), filler(300)));
      await rename(replacement, file);
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('replacement file');
    });

    it('forgets sessions that are no longer retained', async () => {
      const r = reader();
      const first = jsonl(user('first prompt'));
      await writeFile(file, first);
      await r.read(SID, [CWD]);
      r.retain(new Set());
      await writeFile(file, first.replace('first prompt', 'other prompt') + jsonl(filler(100)));
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('other prompt');
    });
  });

  describe('windowing big files', () => {
    it('reads only the last window the first time, and widens it once for a missing field', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 4096 });
      // The prompt is ~2.5 KB from the end: outside the first window, inside the wider one.
      const prompt = user('the prompt');
      const answer = assistant([text('the answer')]);
      await writeFile(file, jsonl(filler(2000), prompt, filler(1200), filler(1200), answer));
      const info = await r.read(SID, [CWD]);
      expect(info.lastUserPrompt).toBe('the prompt');
      expect(info.lastActivityAt).toBe(answer.timestamp);
    });

    it('gives up on a field the wider window does not have, until new lines bring it', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 4096 });
      const prompt = user('too far back');
      const recent = assistant([text('recent')]);
      await writeFile(file, jsonl(prompt, ...Array.from({ length: 6 }, () => filler(1000)), recent));
      const info = await r.read(SID, [CWD]);
      expect(info.lastUserPrompt).toBeUndefined();
      expect(info.lastActivityAt).toBe(recent.timestamp);
      expect(info.transcript).toBe('ok');

      await appendFile(file, jsonl(user('a new prompt')));
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('a new prompt');
    });

    it('keeps the first line of a window that starts on a line boundary', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 1024 });
      const prompt = jsonl(user('boundary prompt'));
      // The tail is exactly one window long, so the window starts on the prompt line.
      const tail = prompt + lineOfBytes(1024 - Buffer.byteLength(prompt));
      expect(Buffer.byteLength(tail)).toBe(1024);
      await writeFile(file, jsonl(user('outside the window'), filler(2000)) + tail);
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBe('boundary prompt');
    });

    it('drops the partial first line of a window', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 1024 });
      // The window starts inside the prompt line, so it must not be half-parsed.
      const prompt = jsonl(user('cut in half'));
      const tail = jsonl(filler(900));
      const head = jsonl(filler(3000));
      await writeFile(file, head + prompt + tail);
      expect(Buffer.byteLength(prompt + tail)).toBeGreaterThan(1024);
      expect(Buffer.byteLength(tail)).toBeLessThan(1024);
      expect((await r.read(SID, [CWD])).lastUserPrompt).toBeUndefined();
    });

    it('reads afresh when a file grows by more than the wide window between polls', async () => {
      const r = reader({ initialWindowBytes: 1024, maxWindowBytes: 4096 });
      await writeFile(file, jsonl(user('before the burst')));
      await r.read(SID, [CWD]);
      const start = user('start of burst');
      const end = assistant([text('end of burst')]);
      await appendFile(file, jsonl(start, ...Array.from({ length: 6 }, () => filler(1000)), end));
      const info = await r.read(SID, [CWD]);
      expect(info.lastActivityAt).toBe(end.timestamp);
      // The burst's prompt is more than 4 KB back, so it was not read.
      expect(info.lastUserPrompt).toBeUndefined();
    });

    it('uses a 256 KiB window widened to 2 MiB by default', async () => {
      const r = reader();
      const big = (n: number) => Array.from({ length: n }, () => filler(10_000));
      // Prompt ~1 MB from the end: found by the widened window.
      const megabyte = user('a megabyte back');
      const latest = assistant([text('latest')]);
      await writeFile(file, jsonl(...big(100), megabyte, ...big(100), latest));
      const found = await r.read(SID, [CWD]);
      expect(found.lastUserPrompt).toBe('a megabyte back');
      expect(found.lastActivityAt).toBe(latest.timestamp);

      // Prompt ~3 MB from the end: past 2 MiB, so it is given up on.
      r.retain(new Set());
      const farther = user('three megabytes back');
      const newest = assistant([text('latest')]);
      await writeFile(file, jsonl(farther, ...big(300), newest));
      const missing = await r.read(SID, [CWD]);
      expect(missing.lastUserPrompt).toBeUndefined();
      expect(missing.lastActivityAt).toBe(newest.timestamp);
    });
  });
});

describe('readNewestEntries', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-newest-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads the newest entries once, as the reader does, with what the ended-session scanner needs', async () => {
    const file = path.join(dir, 'made-up.jsonl');
    const prompt = user('the last prompt', { promptSource: 'typed' });
    const latest = assistant([text('Shall I go on?')]);
    await writeFile(file, jsonl(user('an early prompt', { promptSource: 'typed' }), filler(5000), prompt, latest, { type: 'agent-name', agentName: 'pitwall-test-a' }, aiTitle('A title')));
    expect(await readNewestEntries(file, { initialWindowBytes: 1024, maxWindowBytes: 2048 })).toEqual({
      info: {
        transcript: 'ok',
        lastActivityAt: latest.timestamp,
        lastUserPrompt: 'the last prompt',
        lastPromptMs: Date.parse(prompt.timestamp as string),
        attendedAt: new Date(Date.parse(prompt.timestamp as string)).toISOString(),
        // A typed prompt (W217 option A's review, L3): what resets the count of automatic continues in a row.
        typedAt: new Date(Date.parse(prompt.timestamp as string)).toISOString(),
        askedYou: { reason: 'question', excerpt: 'Shall I go on?' },
        assistantEnding: 'Shall I go on?',
        aiTitle: 'A title',
      },
      inBackground: false,
      setName: 'pitwall-test-a',
      typedPrompt: true,
      continuedElsewhere: false,
    });
  });

  it('says nothing of the background or a typed prompt it did not read, and is undefined for a file that has gone', async () => {
    const file = path.join(dir, 'made-up.jsonl');
    await writeFile(file, jsonl(filler(200)));
    expect(await readNewestEntries(file)).toEqual({ info: { transcript: 'ok' }, typedPrompt: false, continuedElsewhere: false });
    expect(await readNewestEntries(path.join(dir, 'gone.jsonl'))).toBeUndefined();
    await expect(readNewestEntries(dir)).rejects.toThrow();
  });
});

/** One JSONL line the index ignores, exactly `bytes` long including its newline. */
function lineOfBytes(bytes: number): string {
  const overhead = Buffer.byteLength(`${JSON.stringify({ type: 'attachment', body: '' })}\n`);
  return `${JSON.stringify({ type: 'attachment', body: 'x'.repeat(bytes - overhead) })}\n`;
}

describe('turnSignalOf: what an entry says of the turn, for W69 and the working line (W102)', () => {
  it('ends at Claude Code\'s mark, and runs for Claude\'s entries, a thinking block\'s alone included, a prompt and a tool result', () => {
    expect(turnSignalOf(turnDuration())).toBe('ended');
    expect(turnSignalOf(assistant([{ type: 'thinking', thinking: 'made up', signature: 'sig' }]))).toBe('running');
    expect(turnSignalOf(assistant([text('Done.')]))).toBe('running');
    expect(turnSignalOf(user('A made-up prompt.'))).toBe('running');
    expect(turnSignalOf(user([toolResult('ok')]))).toBe('running');
    expect(turnSignalOf(queued('Typed mid-turn.', { origin: { kind: 'human' } }))).toBe('running');
  });

  it('says a message or a task notification arrived, between turns or mid-turn', () => {
    expect(turnSignalOf(user('Another Claude session sent a message:\n<cross-session-message from="x">hi</cross-session-message>', { isMeta: true }))).toBe('arrived');
    expect(turnSignalOf(user('<agent-message from="a1">report</agent-message>', { isMeta: true, origin: { kind: 'peer', from: 'a1' } }))).toBe('arrived');
    expect(turnSignalOf(user('<task-notification><status>completed</status></task-notification>'))).toBe('arrived');
    expect(turnSignalOf(user('Build finished', { origin: { kind: 'task-notification' } }))).toBe('arrived');
    expect(turnSignalOf(queued('<task-notification><status>failed</status></task-notification>', { commandMode: 'task-notification', origin: { kind: 'task-notification' } }))).toBe('arrived');
  });

  it('says nothing for a sidechain\'s entries, a meta entry, a local command, a compaction and other system entries', () => {
    expect(turnSignalOf(turnDuration({ isSidechain: true }))).toBeUndefined();
    expect(turnSignalOf(assistant([text('sub-agent')], 's1', { isSidechain: true }))).toBeUndefined();
    expect(turnSignalOf(user('<local-command-caveat>Caveat: made up.</local-command-caveat>', { isMeta: true }))).toBeUndefined();
    expect(turnSignalOf(user('<command-name>/model</command-name>', { promptSource: 'typed' }))).toBeUndefined();
    expect(turnSignalOf(user('<local-command-stdout>Set model</local-command-stdout>'))).toBeUndefined();
    expect(turnSignalOf(user('This session is being continued…', { isCompactSummary: true }))).toBeUndefined();
    expect(turnSignalOf({ type: 'system', subtype: 'away_summary', content: 'recap' })).toBeUndefined();
    expect(turnSignalOf({ type: 'attachment', attachment: { type: 'note' } })).toBeUndefined();
  });
});

describe('context tokens (W133)', () => {
  // Made-up usage records, shaped like Claude Code's: no real content.
  function call(id: string, usage: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}, model = 'test-model'): Record<string, unknown> {
    const entry = assistant([text('done')], id, extra);
    entry.message = { ...(entry.message as Record<string, unknown>), model, ...(usage === undefined ? {} : { usage }) };
    return entry;
  }
  const usage = (input: number, read: number, write: number) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: 50 });

  it('adds input, cache reads and cache writes, and leaves out the output', () => {
    expect(contextTokensOf(call('m1', usage(3, 180_000, 2_000)))).toEqual({ id: 'm1', tokens: 182_003 });
  });

  it('is undefined for a sidechain, a synthetic entry, no usage, no id, or a zero total', () => {
    expect(contextTokensOf(call('m1', usage(3, 1000, 0), { isSidechain: true }))).toBeUndefined();
    expect(contextTokensOf(call('m1', usage(3, 1000, 0), {}, '<synthetic>'))).toBeUndefined();
    expect(contextTokensOf(call('m1', undefined))).toBeUndefined();
    expect(contextTokensOf(call('', usage(3, 1000, 0)))).toBeUndefined();
    expect(contextTokensOf(call('m1', usage(0, 0, 0)))).toBeUndefined();
    expect(contextTokensOf(call('m1', { input_tokens: 'many', cache_read_input_tokens: -5, cache_creation_input_tokens: 10 }))).toEqual({ id: 'm1', tokens: 10 });
    expect(contextTokensOf(user('a prompt'))).toBeUndefined();
  });

  it('keeps the newest main-chain call, not a sub-agent call after it', () => {
    const fields = fieldsOf(call('m1', usage(1, 100_000, 0)), call('m2', usage(1, 250_000, 0)), call('s1', usage(1, 9_000, 0), { isSidechain: true }));
    expect(fields.contextTokens).toBe(250_001);
  });

  it('counts a response written on several lines once, by its message.id', () => {
    const fields = fieldsOf(call('m1', usage(1, 100_000, 0)), call('m2', usage(1, 300_000, 0)), call('m2', usage(1, 300_500, 0)));
    expect(fields.contextTokens).toBe(300_001);
    applyEntry(fields, call('m3', usage(1, 310_000, 0)));
    expect(fields.contextTokens).toBe(310_001);
  });

  it('forgets the size at a compaction summary, and takes the next call', () => {
    const fields = fieldsOf(call('m1', usage(1, 600_000, 0)), { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'a made-up summary' } });
    expect(fields.contextTokens).toBeUndefined();
    applyEntry(fields, call('m2', usage(1, 30_000, 0)));
    expect(fields.contextTokens).toBe(30_001);
  });

  it('skips a malformed line and keeps the call before it', () => {
    const fields: Fields = {};
    applyLine(fields, JSON.stringify(call('m1', usage(1, 50_000, 0))));
    applyLine(fields, '{"type":"assistant","message":{"id":"m2","usage":');
    expect(fields.contextTokens).toBe(50_001);
  });

  describe('through the reader', () => {
    const SID = '55555555-5555-4555-8555-555555555555';
    const CWD = '/work/pitwall-test/context';
    let configDir: string;
    let file: string;

    beforeEach(async () => {
      configDir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-test-context-'));
      const projectDir = path.join(configDir, 'projects', encodeProjectDir(CWD));
      await mkdir(projectDir, { recursive: true });
      file = path.join(projectDir, `${SID}.jsonl`);
    });

    afterEach(async () => {
      await rm(configDir, { recursive: true, force: true });
    });

    it("reads the tail, and the newest call there, not one before the window", async () => {
      await writeFile(file, jsonl(call('m0', usage(1, 900_000, 0)), filler(8000), user('go on'), call('m1', usage(2, 120_000, 3_000))));
      const info = await createTranscriptReader({ configDir, initialWindowBytes: 1024, maxWindowBytes: 2048 }).read(SID, [CWD]);
      expect(info.contextTokens).toBe(123_002);
    });

    it('widens the window once when the first has no call, and is absent when neither has one', async () => {
      await writeFile(file, jsonl(call('m1', usage(1, 210_000, 0)), filler(1500), user('a prompt')));
      const reader = createTranscriptReader({ configDir, initialWindowBytes: 1024, maxWindowBytes: 4096 });
      expect((await reader.read(SID, [CWD])).contextTokens).toBe(210_001);
      await writeFile(file, jsonl(call('m1', usage(1, 210_000, 0)), filler(9000), user('a prompt')));
      const fresh = createTranscriptReader({ configDir, initialWindowBytes: 1024, maxWindowBytes: 4096, contextWindowBytes: 4096 });
      const info = await fresh.read(SID, [CWD]);
      expect(info.transcript).toBe('ok');
      expect(info.contextTokens).toBeUndefined();
    });

    it('widens once more for the size alone, past large lines after the last call (spike 012)', async () => {
      // Two big lines after the usage, as a call's own request lines can be, past the 4 KiB window.
      await writeFile(file, jsonl(user('a prompt'), call('m1', usage(1, 230_000, 0)), filler(3000), filler(3000)));
      const info = await createTranscriptReader({ configDir, initialWindowBytes: 1024, maxWindowBytes: 4096, contextWindowBytes: 16_384 }).read(SID, [CWD]);
      expect(info.contextTokens).toBe(230_001);
    });

    it('forgets the size at a compaction, until the next call', async () => {
      await writeFile(file, jsonl(user('start'), call('m1', usage(1, 500_000, 0)), { type: 'system', subtype: 'compact_boundary' }));
      const reader = createTranscriptReader({ configDir });
      expect((await reader.read(SID, [CWD])).contextTokens).toBeUndefined();
      await appendFile(file, jsonl(call('m2', usage(1, 40_000, 0))));
      expect((await reader.read(SID, [CWD])).contextTokens).toBe(40_001);
    });

    it('follows appended calls, reading only what was added', async () => {
      await writeFile(file, jsonl(user('start'), call('m1', usage(1, 100_000, 0))));
      const reader = createTranscriptReader({ configDir });
      expect((await reader.read(SID, [CWD])).contextTokens).toBe(100_001);
      // Unchanged: the same answer, with nothing new read.
      expect((await reader.read(SID, [CWD])).contextTokens).toBe(100_001);
      await appendFile(file, jsonl(call('m2', usage(1, 420_000, 5_000)), call('s1', usage(1, 2_000, 0), { isSidechain: true })));
      expect((await reader.read(SID, [CWD])).contextTokens).toBe(425_001);
    });

    it('is absent for a missing file, with the transcript missing', async () => {
      const info = await createTranscriptReader({ configDir, missingRetryMs: 0 }).read(SID, [CWD]);
      expect(info).toEqual({ transcript: 'missing' });
    });
  });
});
