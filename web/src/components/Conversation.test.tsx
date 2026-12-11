// The conversation (W27, docs/design-system.md, 4: Conversation): each kind of entry and its speaker
// line, folded tool calls and their state across refreshes and "Load earlier", Load earlier's busy
// state and the place it holds, and following new entries: at the bottom, scrolled up with the
// "Jump to latest" bar and its announcement, and under reduced motion. Made-up conversations only.

import { act, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskedQuestion, ConversationEntry, ConversationPage, SessionSummary } from '../../../src/shared/protocol.js';
import { leadPath } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { AttachContext } from '../attach.js';
import { absoluteTime, clockTime } from '../format.js';
import { clearedText, SECOND_SESSION_NOTE, SPIN_OFF_CLEAR_NOTE, SPIN_OFF_FOLDER_NOTE } from '../spinOff.js';
import { NOW, fakeSockets, minutesAgo, session, withoutSubagents } from '../test/fixtures.js';
import { fingerprint } from '../../../src/shared/fingerprint.js';
import { hover, pass, shownTooltip, tooltipText, unhover } from '../test/tooltips.js';
import { TO_SUPERVISOR_SPEAKER } from './Conversation.js';
import { SessionView } from './SessionView.js';

// The Terminal tab's xterm.js, for the tests that open it: it only needs to exist.
vi.mock('../xterm.js', () => ({
  createXterm: () => ({ cols: 80, rows: 24, write() {}, onData() {}, fit() {}, focus() {}, dispose() {} }),
}));

const SID = '00000000-0000-4000-8000-0000000000c7';
const API_KEY = 'k'.repeat(43);
const at = (second: number) => `2026-03-02T11:50:${String(second).padStart(2, '0')}.000Z`;
const you = (second: number, text = `prompt ${second}`): ConversationEntry => ({ kind: 'user', at: at(second), text });
// Claude's messages are markdown, as the server sends them (W36), so everything below runs on them.
const claude = (second: number, text = `reply ${second}`): ConversationEntry => ({ kind: 'assistant', at: at(second), text, markdown: true });
const tool = (second: number, text: string, toolError = false): ConversationEntry => ({
  kind: 'tool',
  at: at(second),
  text,
  toolName: text.split(':')[0] ?? 'Bash',
  ...(toolError ? { toolError } : {}),
});

const page = (entries: ConversationEntry[], before?: string): ConversationPage =>
  before === undefined ? { sessionId: SID, entries } : { sessionId: SID, entries, before };
const json = (body: ConversationPage) => new Response(JSON.stringify(body), { status: 200 });

/** A fake server whose newest page, and the older page behind each cursor, the test sets as it goes. */
function fakeServer(first: ConversationPage) {
  let newest = first;
  const older = new Map<string, () => Promise<Response>>();
  const fetch = vi.fn<FetchLike>(async (url) => {
    const before = new URL(url, 'http://127.0.0.1').searchParams.get('before');
    if (before === null) return json(newest);
    const answer = older.get(before);
    return answer ? answer() : new Response(null, { status: 410 });
  });
  return {
    fetch,
    newest(next: ConversationPage) {
      newest = next;
    },
    older(cursor: string, next: ConversationPage) {
      older.set(cursor, async () => json(next));
    },
    /** An older page that waits until the test lets it through. */
    olderLater(cursor: string, next: ConversationPage): () => Promise<void> {
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      older.set(cursor, async () => {
        await gate;
        return json(next);
      });
      return async () => {
        release();
        await settle();
      };
    },
  };
}

const settle = () => act(async () => {});

function target(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return session({ sessionId: SID, name: 'demo-conversation', lastActivityAt: minutesAgo(5), ...overrides });
}

/** The session view alone, over the app's API client and `server`. `refresh` moves the session's activity, which fetches the newest page again. */
async function renderView(server: ReturnType<typeof fakeServer>, overrides: Partial<SessionSummary> = {}) {
  const api = createApiClient({ apiKey: API_KEY, fetch: withoutSubagents(server.fetch) });
  let current = target(overrides);
  let activity = Date.parse(current.lastActivityAt ?? minutesAgo(5));
  const ui = () => (
    <ApiContext.Provider value={api}>
      <SessionView session={current} listed onClose={() => {}} />
    </ApiContext.Provider>
  );
  const result = render(ui());
  await settle();
  const body = result.container.querySelector<HTMLElement>('.session-view-body')!;
  return {
    ...result,
    body,
    async refresh() {
      activity += 1000;
      current = { ...current, lastActivityAt: new Date(activity).toISOString() };
      result.rerender(ui());
      await settle();
    },
  };
}

/** The list's own items, in order: entries and folds. */
const rows = (body: HTMLElement) => [...body.querySelectorAll<HTMLElement>('.conversation > li')];
const folds = (body: HTMLElement) => [...body.querySelectorAll<HTMLButtonElement>('.fold-toggle')];
const lines = (element: Element) => [...element.querySelectorAll('.tool-call-text')].map((line) => line.textContent);
const bar = (body: HTMLElement) => within(body).queryByRole('button', { name: /Jump to latest$/ });
const announced = (body: HTMLElement) => body.querySelector('.visually-hidden[role="status"]')?.textContent;

/** scrollHeight and clientHeight as a laid-out page would have them; happy-dom has no layout. */
function layout(initial: { scrollHeight: number; clientHeight: number }) {
  const sizes = { ...initial };
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => sizes.scrollHeight);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => sizes.clientHeight);
  return sizes;
}

/** The reader scrolls the body to `top`. */
function scrollTo(body: HTMLElement, top: number) {
  body.scrollTop = top;
  fireEvent.scroll(body);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

describe('Conversation: entries', () => {
  it('lists every kind of entry oldest first, each text entry with its speaker line and time, the time whole in a tooltip', async () => {
    const entries: ConversationEntry[] = [
      you(1, 'Add a retry to the export job.'),
      claude(2, 'Reading the job first.'),
      { kind: 'cross-session', at: at(3), from: 'pitwall-test-reviewer', text: 'Please log each retry.', markdown: true },
      { kind: 'cross-session', at: at(4), text: 'ping', markdown: true },
      { kind: 'notice', at: at(5), text: 'Conversation compacted.' },
      { ...claude(6, 'A long reply'), truncated: true },
      { kind: 'user', text: 'A prompt with no time.' },
    ];
    const { body } = await renderView(fakeServer(page(entries)));
    const list = body.querySelector('.conversation')!;
    expect(list.tagName).toBe('OL');
    const items = rows(body);
    expect(items.map((item) => item.className)).toEqual([
      'entry entry-user',
      'entry entry-assistant',
      'entry entry-cross-session',
      'entry entry-cross-session',
      'entry entry-notice',
      'entry entry-assistant',
      'entry entry-user',
    ]);
    const speaker = (item: HTMLElement) => item.querySelector('.entry-speaker')?.textContent;
    expect(speaker(items[0]!)).toBe(`You · ${clockTime(at(1))}`);
    expect(speaker(items[1]!)).toBe(`Claude · ${clockTime(at(2))}`);
    expect(speaker(items[2]!)).toBe(`From pitwall-test-reviewer · ${clockTime(at(3))}`);
    expect(speaker(items[3]!)).toBe(`From another session · ${clockTime(at(4))}`);
    // A notice has no speaker, and a time only goes with one.
    expect(items[4]!.querySelector('.entry-speaker, time')).toBeNull();
    expect(speaker(items[6]!)).toBe('You');
    // The time of day alone, from the user's locale, always on screen; the instant in datetime.
    expect(clockTime(at(1))).toMatch(/\d{1,2}[:.]\d{2}/);
    const time = items[0]!.querySelector('time')!;
    expect(time.getAttribute('datetime')).toBe(at(1));
    expect(time.closest('.entry-time')).toBeTruthy();
    expect(await tooltipText(time)).toBe(absoluteTime(at(1)));
    // Cut short: a trailing note, after the text.
    expect(items[5]!.lastElementChild?.className).toBe('entry-cut');
    expect(items[5]!.lastElementChild?.textContent).toBe('Cut short.');
    expect(body.querySelectorAll('.entry-cut')).toHaveLength(1);
  });

  it('renders markup in text, senders, notices and tool calls as text, never as elements', async () => {
    const html = '<b>bold</b> <img src=x onerror="alert(1)"> <script>alert(2)</script>';
    const { body } = await renderView(
      fakeServer(
        page([
          you(1, html),
          { kind: 'cross-session', at: at(2), from: `<i>${html}</i>`, text: html, markdown: true },
          { kind: 'notice', at: at(3), text: html },
          tool(4, `Bash: echo '${html}'`),
          claude(5),
          tool(6, `Read: ${html}`),
          tool(7, `Grep: ${html}`, true),
        ]),
      ),
    );
    expect(body.querySelector('b, i, img, script')).toBeNull();
    expect([...body.querySelectorAll('.entry-text')].map((text) => text.textContent)).toEqual([html, html, html, 'reply 5']);
    expect(body.querySelectorAll('.entry-speaker')[1]!.textContent?.startsWith(`From <i>${html}</i> · `)).toBe(true);
    expect(lines(body)).toEqual([`Bash: echo '${html}'`, `Read: ${html}`, `Grep: ${html}`]);
    expect(body.querySelector('.entry-text')!.innerHTML).toContain('&lt;b&gt;');
  });

  it('opens scrolled to the newest entry', async () => {
    layout({ scrollHeight: 2400, clientHeight: 400 });
    const { body } = await renderView(fakeServer(page(Array.from({ length: 30 }, (_, i) => you(i)))));
    expect(body.scrollTop).toBe(2400);
  });
});

describe('Conversation: markdown in messages (W36)', () => {
  const MARKDOWN = '## Results\n\nThe job retries **three times**:\n\n```sh\nnpm test\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |';

  it("shows Claude's messages and other sessions' as pitwall's own elements, after their speaker lines", async () => {
    const { body } = await renderView(
      fakeServer(page([claude(1, MARKDOWN), { kind: 'cross-session', at: at(2), from: 'pitwall-test-sup', text: 'Please run `npm test`.', markdown: true }])),
    );
    const [mine, peer] = rows(body);
    expect([...mine!.children].map((child) => child.className)).toEqual(['entry-speaker', 'entry-text entry-markdown']);
    const md = mine!.querySelector('.entry-markdown')!;
    expect(md.tagName).toBe('DIV');
    expect(md.querySelector('.md-heading')!.textContent).toBe('Results');
    expect(md.querySelector('strong')!.textContent).toBe('three times');
    expect(md.querySelector('pre code')!.textContent).toBe('npm test');
    expect(md.querySelector('button[aria-label="Copy code"]')).not.toBeNull();
    expect([...md.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['a', 'b']);
    expect(peer!.querySelector('.entry-markdown code')!.textContent).toBe('npm test');
  });

  it('keeps your prompts, notices and tool calls as plain text, markdown and all', async () => {
    const prompt = '  **not bold**\n\n```\nnot code\n```\n| a |\n|---|';
    const { body } = await renderView(
      fakeServer(page([you(1, prompt), { kind: 'notice', at: at(2), text: '**Context** `12%`' }, tool(3, 'Bash: echo "**x**"'), claude(4, 'after')])),
    );
    const [user, notice, call] = rows(body);
    expect(user!.querySelector('p.entry-text')!.textContent).toBe(prompt);
    expect(notice!.querySelector('p.entry-text')!.textContent).toBe('**Context** `12%`');
    expect(lines(call!)).toEqual(['Bash: echo "**x**"']);
    for (const row of [user!, notice!, call!]) expect(row.querySelector('.entry-markdown, strong, pre, table, code')).toBeNull();
  });

  it('shows a message without the markdown flag, as an older server sends it, as plain text', async () => {
    const { body } = await renderView(fakeServer(page([{ kind: 'assistant', at: at(1), text: '**plain**' }])));
    expect(body.querySelector('.entry-markdown, strong')).toBeNull();
    expect(body.querySelector('p.entry-text')!.textContent).toBe('**plain**');
  });

  it('runs a code block cut short to the end, then says the message was cut short', async () => {
    const { body } = await renderView(fakeServer(page([{ ...claude(1, 'Draft:\n\n```text\nHi all, the export'), truncated: true }])));
    const [entry] = rows(body);
    expect(entry!.querySelector('pre code')!.textContent).toBe('Hi all, the export');
    expect(entry!.lastElementChild?.textContent).toBe('Cut short.');
  });

  it('keeps a message drawn once as entries arrive after it, rather than drawing it again', async () => {
    const server = fakeServer(page([claude(1, MARKDOWN)]));
    const view = await renderView(server);
    const table = view.body.querySelector('table');
    server.newest(page([claude(1, MARKDOWN), you(2)]));
    await view.refresh();
    expect(rows(view.body)).toHaveLength(2);
    expect(view.body.querySelector('table')).toBe(table);
  });
});

describe('Conversation: messages to pitwall (W46)', () => {
  const toPitwall = (second: number, text: string): ConversationEntry => ({ kind: 'to-pitwall', at: at(second), text, markdown: true });
  const REPLY = 'Both flows:\n\n```sh\nnpm test -- export\n```\n\nSee [the notes](https://example.com/notes) and https://example.com/runs/7.';

  it('shows a message to pitwall as its own entry, with its speaker line and time, never folded with the calls around it', async () => {
    const { body } = await renderView(
      fakeServer(
        page([
          { kind: 'cross-session', at: at(1), from: 'pitwall-relay', text: 'Which flows did you change?', markdown: true },
          tool(2, 'Read: src/export/job.ts'),
          tool(3, 'Grep: flow in src'),
          toPitwall(4, 'Both flows.'),
          tool(5, 'Bash: npm test'),
          tool(6, 'Bash: npm run build'),
          claude(7, 'So I sent it both flows.'),
        ]),
      ),
    );
    const items = rows(body);
    expect(items.map((item) => item.className)).toEqual([
      'entry entry-cross-session',
      'entry entry-fold',
      'entry entry-to-pitwall',
      'entry entry-fold',
      'entry entry-assistant',
    ]);
    expect(folds(body).map((fold) => fold.textContent)).toEqual(['2 tool calls', '2 tool calls']);
    const entry = items[2]!;
    // The name the call addressed, as a message from another session names its sender: never more than the transcript shows.
    expect(entry.querySelector('.entry-speaker')?.textContent).toBe(`To pitwall-relay · ${clockTime(at(4))}`);
    expect(entry.querySelector('time')?.getAttribute('datetime')).toBe(at(4));
    expect(entry.querySelector('.entry-markdown')?.textContent).toBe('Both flows.');
  });

  it("names pitwall's supervisor for a message to it, and shows the refusal's notice after it as plain text (W138)", async () => {
    const refusal = "Claude Code refused this message to pitwall's supervisor, which takes no messages from sessions, so the supervisor never read it. The message is above, here in this session, for you to read.";
    const { body } = await renderView(
      fakeServer(page([{ ...toPitwall(1, '**Done.**'), recipient: 'supervisor' }, { kind: 'notice', at: at(2), text: refusal }])),
    );
    const [entry, notice] = rows(body);
    expect(entry!.className).toBe('entry entry-to-pitwall');
    expect(entry!.querySelector('.entry-speaker')?.textContent).toBe(`${TO_SUPERVISOR_SPEAKER} · ${clockTime(at(1))}`);
    expect(TO_SUPERVISOR_SPEAKER).toBe('To pitwall-supervisor');
    expect(entry!.querySelector('.entry-markdown strong')?.textContent).toBe('Done.');
    expect(notice!.className).toBe('entry entry-notice');
    expect(notice!.textContent).toBe(refusal);
  });

  it("renders its markdown as pitwall's own elements, with Copy code, and links only to http and https", async () => {
    const { body } = await renderView(fakeServer(page([toPitwall(1, `${REPLY}\n\n[a script](javascript:alert(1)) <javascript:alert(2)>`)])));
    const [entry] = rows(body);
    expect([...entry!.children].map((child) => child.className)).toEqual(['entry-speaker', 'entry-text entry-markdown']);
    expect(entry!.querySelector('pre code')?.textContent).toBe('npm test -- export');
    expect(entry!.querySelector('button[aria-label="Copy code"]')).not.toBeNull();
    const links = [...entry!.querySelectorAll('a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['https://example.com/notes', 'https://example.com/runs/7']);
    for (const link of links) {
      expect(link.target).toBe('_blank');
      expect(link.rel).toBe('noopener noreferrer');
    }
    expect(entry!.querySelector('a[href^="javascript"]')).toBeNull();
    expect(entry!.textContent).toContain('[a script](javascript:alert(1))');
  });

  it('shows HTML in the message as the text it is, never as elements', async () => {
    const html = '<b>bold</b> <img src=x onerror="alert(1)"> <script>alert(2)</script>';
    const { body } = await renderView(fakeServer(page([toPitwall(1, html)])));
    expect(body.querySelector('b, img, script')).toBeNull();
    expect(body.querySelector('.entry-markdown')?.textContent).toBe(html);
  });

  it('renders a message at the 32 Ki cap through Markdown alone, cut short, as the server sends it', async () => {
    const long = `**Start.** ${'A made-up line of the reply, with \`code\` in it.\n'.repeat(700)}`.slice(0, 32 * 1024);
    const { body } = await renderView(fakeServer(page([{ ...toPitwall(1, long), truncated: true }])));
    const [entry] = rows(body);
    expect(entry!.querySelectorAll('.entry-markdown')).toHaveLength(1);
    expect(entry!.querySelector('p.entry-text:not(.entry-markdown)')).toBeNull();
    expect(entry!.querySelector('.entry-markdown strong')?.textContent).toBe('Start.');
    expect(entry!.querySelectorAll('.entry-markdown .md-code-span').length).toBeGreaterThan(500);
    expect(entry!.lastElementChild?.textContent).toBe('Cut short.');
  });

  it('says when the server cut it short, and shows one without the markdown flag as plain text', async () => {
    const { body } = await renderView(fakeServer(page([{ ...toPitwall(1, '**cut**'), truncated: true }, { kind: 'to-pitwall', at: at(2), text: '**plain**' }])));
    const [cut, plain] = rows(body);
    expect(cut!.lastElementChild?.textContent).toBe('Cut short.');
    expect(cut!.querySelector('strong')?.textContent).toBe('cut');
    expect(plain!.querySelector('.entry-markdown, strong')).toBeNull();
    expect(plain!.querySelector('p.entry-text')?.textContent).toBe('**plain**');
  });
});

describe("Conversation: links that ask first (W55, W48's F6)", () => {
  const ASKS = 'See [the pull request](https://github.com/example/app/pull/51), or https://example.com/runs/7.';

  it("asks before a link whose text isn't its address opens, in Claude's messages, other sessions' and messages to pitwall; Escape in it leaves the view open", async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const onClose = vi.fn();
    const server = fakeServer(
      page([
        claude(1, ASKS),
        { kind: 'cross-session', at: at(2), from: 'pitwall-test-reviewer', text: ASKS, markdown: true },
        { kind: 'to-pitwall', at: at(3), text: ASKS, markdown: true },
        you(4, ASKS),
      ]),
    );
    const result = render(
      <ApiContext.Provider value={createApiClient({ apiKey: API_KEY, fetch: withoutSubagents(server.fetch) })}>
        <SessionView session={target()} listed onClose={onClose} />
      </ApiContext.Provider>,
    );
    await settle();
    try {
      const body = result.container.querySelector<HTMLElement>('.session-view-body')!;
      const entries = rows(body);
      expect(entries.map((entry) => entry.className)).toEqual(['entry entry-assistant', 'entry entry-cross-session', 'entry entry-to-pitwall', 'entry entry-user']);
      for (const entry of entries.slice(0, 3)) {
        const [named, bare] = [...entry.querySelectorAll('a')];
        // The bare URL opens on one click: nothing of pitwall's stops the browser (and the test stops happy-dom after).
        let prevented: boolean | undefined;
        const after = (event: Event) => {
          prevented = event.defaultPrevented;
          event.preventDefault();
        };
        document.addEventListener('click', after);
        act(() => {
          bare!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        });
        document.removeEventListener('click', after);
        expect(prevented, entry.className).toBe(false);
        expect(entry.querySelector('.inline-confirm'), entry.className).toBeNull();
        // The link whose text is words asks, in its own entry.
        fireEvent.click(named!);
        const box = entry.querySelector<HTMLElement>('.inline-confirm[role="alertdialog"]');
        expect(box?.querySelector('.inline-confirm-question')?.textContent, entry.className).toBe('Open this link to github.com?');
        expect(document.activeElement?.textContent).toBe('Cancel');
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        expect(entry.querySelector('.inline-confirm')).toBeNull();
        expect(document.activeElement).toBe(named);
      }
      // Your prompt is plain text, as typed: no links in it at all.
      expect(entries[3]!.querySelector('a')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    } finally {
      open.mockRestore();
    }
  });
});

describe('Conversation: questions asked in a dialog (W49)', () => {
  const FLOWS: AskedQuestion = {
    question: 'Which flows should retry?',
    header: 'Flows',
    options: [
      { label: 'Export', description: 'Retries each batch.' },
      { label: 'Import', description: 'Retries each file.' },
    ],
  };
  const ERRORS: AskedQuestion = {
    question: 'Which errors should it retry?',
    header: 'Errors',
    multiSelect: true,
    options: [{ label: 'Timeouts' }, { label: 'Rate limits' }, { label: 'Server errors' }],
  };
  const asked = (second: number, questions: AskedQuestion[], extra: Partial<ConversationEntry> = {}): ConversationEntry => ({
    kind: 'question',
    at: at(second),
    text: questions[0]?.question ?? '',
    toolError: false,
    questions,
    ...extra,
  });
  const question = (body: HTMLElement) => body.querySelector<HTMLElement>('.entry-question')!;
  const optionsOf = (element: Element) => [...element.querySelectorAll<HTMLElement>('.question-option')];
  /** Each option's text as a screen reader reads it, the hidden pause included, and whether it's marked chosen. */
  const read = (element: Element) => optionsOf(element).map((option) => [option.querySelector('.question-option-label')?.textContent, option.classList.contains('chosen')]);

  it('shows a question as its own entry, "Claude asked" and its time, never folded with the calls around it', async () => {
    const { body } = await renderView(
      fakeServer(page([tool(1, 'Read: src/export/job.ts'), tool(2, 'Grep: retry in src'), asked(3, [{ ...FLOWS, answer: 'Export' }]), tool(4, 'Bash: npm test'), tool(5, 'Bash: npm run build'), claude(6, 'Retrying the export job.')])),
    );
    expect(rows(body).map((item) => item.className)).toEqual(['entry entry-fold', 'entry entry-question', 'entry entry-fold', 'entry entry-assistant']);
    expect(folds(body).map((fold) => fold.textContent)).toEqual(['2 tool calls', '2 tool calls']);
    const entry = question(body);
    expect(entry.firstElementChild?.className).toBe('entry-speaker');
    expect(entry.querySelector('.entry-speaker')?.textContent).toBe(`Claude asked · ${clockTime(at(3))}`);
    expect(entry.querySelector('time')?.getAttribute('datetime')).toBe(at(3));
  });

  it('shows its header, the question and its options as a list named by the question, the chosen one marked as your answer, by label', async () => {
    const { body } = await renderView(fakeServer(page([asked(1, [{ ...FLOWS, answer: 'Export' }])])));
    const entry = question(body);
    expect(entry.querySelector('.question-header')?.textContent).toBe('Flows');
    // One question isn't a list of one; its options are a list, named by the question.
    expect(entry.querySelector('.questions')).toBeNull();
    const list = within(entry).getByRole('list', { name: 'Which flows should retry?' });
    expect(list.tagName).toBe('UL');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(read(entry)).toEqual([
      ['Export, Your answer', true],
      ['Import', false],
    ]);
    const [chosen, other] = optionsOf(entry);
    // The check is decoration: the words say it, visibly and to a screen reader, with a pause before them.
    expect(chosen!.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(chosen!.querySelector('.question-option-chosen .visually-hidden')?.textContent).toBe(', ');
    expect(chosen!.querySelector('.question-option-description')?.textContent).toBe('Retries each batch.');
    expect(other!.querySelector('svg')).toBeNull();
    expect(other!.textContent).not.toContain('Your answer');
    expect(entry.querySelector('.question-note, .question-status, .question-typed')).toBeNull();
  });

  it('marks each option a multi-select answer chose, and says more than one could be chosen', async () => {
    const { body } = await renderView(fakeServer(page([asked(1, [{ ...FLOWS, answer: 'Import' }, { ...ERRORS, answer: 'Timeouts, Server errors' }])])));
    const entry = question(body);
    // Two questions are a list of their own.
    const items = [...entry.querySelectorAll(':scope > ol.questions > li.question')];
    expect(items).toHaveLength(2);
    expect(read(items[0]!)).toEqual([
      ['Export', false],
      ['Import, Your answer', true],
    ]);
    expect(items[1]!.querySelector('.question-note')?.textContent).toBe('You could choose more than one.');
    expect(read(items[1]!)).toEqual([
      ['Timeouts, Your answer', true],
      ['Rate limits', false],
      ['Server errors, Your answer', true],
    ]);
    expect(items[0]!.querySelector('.question-note')).toBeNull();
  });

  it('shows an answer that matches no label as typed, and notes under the question', async () => {
    const { body } = await renderView(
      fakeServer(page([asked(1, [{ ...FLOWS, answer: 'Only the export job, for now.' }, { ...ERRORS, answer: 'Timeouts', notes: 'Ask again once the\nimport job has tests.' }])])),
    );
    const [typed, noted] = [...question(body).querySelectorAll('li.question')];
    expect(read(typed!)).toEqual([
      ['Export', false],
      ['Import', false],
    ]);
    const answer = typed!.querySelector('.question-typed')!;
    expect([...answer.children].map((child) => child.textContent)).toEqual(['Your answer', 'Only the export job, for now.']);
    expect(typed!.lastElementChild).toBe(answer);
    expect(read(noted!)[0]).toEqual(['Timeouts, Your answer', true]);
    const notes = noted!.querySelector('.question-notes')!;
    expect([...notes.children].map((child) => child.textContent)).toEqual(['Your notes', 'Ask again once the\nimport job has tests.']);
    // After the options.
    expect(noted!.lastElementChild).toBe(notes);
  });

  it('marks neither of two options with the same label, and shows the answer as typed, for an answer that is that label (W58)', async () => {
    const twins: AskedQuestion = {
      question: 'Retry the failed batch?',
      options: [
        { label: 'Yes', description: 'Retry it now.' },
        { label: 'Yes', description: 'Retry it tonight.' },
        { label: 'No' },
      ],
      answer: 'Yes',
    };
    const { body } = await renderView(fakeServer(page([asked(1, [twins])])));
    const entry = question(body);
    expect(read(entry)).toEqual([
      ['Yes', false],
      ['Yes', false],
      ['No', false],
    ]);
    expect(entry.querySelectorAll('.question-option-chosen, svg.question-option-icon')).toHaveLength(0);
    const answer = entry.querySelector('.question-typed')!;
    expect([...answer.children].map((child) => child.textContent)).toEqual(['Your answer', 'Yes']);
  });

  it('says a dismissed dialog was not answered, once, with nothing marked', async () => {
    const { body } = await renderView(fakeServer(page([asked(1, [FLOWS, ERRORS], { toolError: true })])));
    const entry = question(body);
    expect(entry.querySelectorAll('.question-option.chosen, .question-typed')).toHaveLength(0);
    expect([...entry.querySelectorAll('.question-status')].map((status) => status.textContent)).toEqual(['Not answered.']);
    // After the questions, for the whole dialog.
    expect(entry.lastElementChild?.textContent).toBe('Not answered.');
    expect(entry.textContent).not.toContain('Your answer');
    expect(entry.textContent).not.toContain('transcript');
  });

  it('says when the answers are not in the transcript: once for the dialog when none are, else under each question without one', async () => {
    const { body } = await renderView(
      fakeServer(page([asked(1, [FLOWS]), asked(2, [FLOWS, ERRORS], { text: 'Two questions' }), asked(3, [{ ...FLOWS, answer: 'Export' }, ERRORS], { text: 'One answered' }), asked(4, [FLOWS], { toolError: undefined, text: 'No result yet' })])),
    );
    const [one, two, partly, open] = [...body.querySelectorAll<HTMLElement>('.entry-question')];
    expect(one!.querySelector(':scope > .question-status')?.textContent).toBe('No answer in the transcript.');
    expect(two!.querySelector(':scope > .question-status')?.textContent).toBe('No answers in the transcript.');
    expect(two!.querySelectorAll('.question-note')).toHaveLength(1);
    expect(partly!.querySelector(':scope > .question-status')).toBeNull();
    const [, unanswered] = [...partly!.querySelectorAll('li.question')];
    expect(unanswered!.lastElementChild?.textContent).toBe('No answer in the transcript.');
    expect(open!.querySelector(':scope > .question-status')?.textContent).toBe('No answer in the transcript.');
  });

  it('renders HTML anywhere in a question as the text it is, never as elements, and says when it was cut short', async () => {
    const html = '<b>bold</b> <img src=x onerror="alert(1)"> <script>alert(2)</script>';
    const markup: AskedQuestion = { question: `${html}?`, header: html, options: [{ label: html, description: html }, { label: '**not bold**' }], answer: `${html} typed`, notes: html };
    const { body } = await renderView(fakeServer(page([asked(1, [markup], { truncated: true })])));
    const entry = question(body);
    expect(entry.querySelector('b, img, script, strong')).toBeNull();
    expect(entry.querySelector('.question-text')?.textContent).toBe(`${html}?`);
    expect(entry.querySelector('.question-header')?.textContent).toBe(html);
    expect(read(entry)).toEqual([
      [html, false],
      ['**not bold**', false],
    ]);
    expect(entry.querySelector('.question-option-description')?.textContent).toBe(html);
    expect(entry.querySelector('.question-typed:not(.question-notes) .question-typed-text')?.textContent).toBe(`${html} typed`);
    expect(entry.querySelector('.question-notes .question-typed-text')?.textContent).toBe(html);
    expect(entry.querySelector('.question-text')!.innerHTML).toContain('&lt;b&gt;');
    expect(entry.lastElementChild?.textContent).toBe('Cut short.');
  });

  it('shows an entry that came without its questions by its text, as the question', async () => {
    const { body } = await renderView(fakeServer(page([{ kind: 'question', at: at(1), text: 'Which flows should retry?', toolError: false }])));
    const entry = question(body);
    expect(entry.querySelector('.question-text')?.textContent).toBe('Which flows should retry?');
    expect(entry.querySelector('.question-options')).toBeNull();
    expect(entry.querySelector(':scope > .question-status')?.textContent).toBe('No answer in the transcript.');
  });

  it('takes the answers when they arrive with a refresh, as the same entry, never counted as new', async () => {
    layout({ scrollHeight: 2400, clientHeight: 400 });
    const server = fakeServer(page([you(1), asked(2, [FLOWS], { toolError: undefined })]));
    const view = await renderView(server);
    scrollTo(view.body, 0);
    server.newest(page([you(1), asked(2, [{ ...FLOWS, answer: 'Import' }])]));
    await view.refresh();
    expect(rows(view.body)).toHaveLength(2);
    expect(read(question(view.body))).toEqual([
      ['Export', false],
      ['Import, Your answer', true],
    ]);
    expect(bar(view.body)).toBeNull();
    expect(announced(view.body)).toBe('');
  });
});

describe('Conversation: folded tool calls', () => {
  const entries = (): ConversationEntry[] => [
    tool(1, 'Read: src/export/job.ts'),
    claude(2),
    tool(3, 'Read: src/export/retry.ts'),
    tool(4, 'Bash: npm test -- export', true),
    tool(5, 'Bash: npm test', true),
    you(6),
    tool(7, 'Grep: retry in src'),
    tool(8, 'Edit: src/export/job.ts'),
    claude(9),
    tool(10, 'Bash: npm run build'),
  ];

  it('folds two or more calls in a row into one toggle, with its error count, and leaves a call on its own unfolded', async () => {
    const { body } = await renderView(fakeServer(page(entries())));
    expect(rows(body).map((item) => item.className)).toEqual([
      'entry entry-tool',
      'entry entry-assistant',
      'entry entry-fold',
      'entry entry-user',
      'entry entry-fold',
      'entry entry-assistant',
      'entry entry-tool',
    ]);
    const [withErrors, clean] = folds(body);
    // A real button, named by its label and its error count, that controls its calls' list.
    expect(withErrors!.tagName).toBe('BUTTON');
    expect(withErrors!.type).toBe('button');
    expect(within(body).getByRole('button', { name: '3 tool calls, 2 errors' })).toBe(withErrors);
    expect(withErrors!.querySelector('.badge-subtle-danger')?.textContent).toBe('2 errors');
    expect(within(body).getByRole('button', { name: '2 tool calls' })).toBe(clean);
    expect(clean!.querySelector('.badge')).toBeNull();
    for (const fold of [withErrors!, clean!]) {
      expect(fold.getAttribute('aria-expanded')).toBe('false');
      const list = document.getElementById(fold.getAttribute('aria-controls')!)!;
      expect(list.tagName).toBe('OL');
      expect(list.hidden).toBe(true);
    }
    // A call on its own is one line, with no toggle.
    expect(lines(rows(body)[0]!)).toEqual(['Read: src/export/job.ts']);
    expect(rows(body)[0]!.querySelector('button')).toBeNull();

    fireEvent.click(withErrors!);
    expect(withErrors!.getAttribute('aria-expanded')).toBe('true');
    const list = document.getElementById(withErrors!.getAttribute('aria-controls')!)!;
    expect(list.hidden).toBe(false);
    expect(lines(list)).toEqual(['Read: src/export/retry.ts', 'Bash: npm test -- export', 'Bash: npm test']);
    // Each failed call has its own error badge.
    expect([...list.children].map((call) => call.querySelector('.badge-subtle-danger')?.textContent ?? null)).toEqual([null, 'error', 'error']);
    expect(clean!.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(withErrors!);
    expect(withErrors!.getAttribute('aria-expanded')).toBe('false');
    expect(list.hidden).toBe(true);
  });

  it('says "1 error" for one, and puts a cut-off line whole in a tooltip, only when it is cut', async () => {
    const long = `Bash: ${'x'.repeat(300)}`;
    const { body } = await renderView(fakeServer(page([tool(1, 'Read: a.ts'), tool(2, long, true)])));
    expect(within(body).getByRole('button', { name: '2 tool calls, 1 error' })).toBeTruthy();
    fireEvent.click(folds(body)[0]!);
    const [short, cut] = [...body.querySelectorAll<HTMLElement>('.tool-call-text')];
    // happy-dom has no layout: give the long line more content than room.
    Object.defineProperty(cut!, 'scrollWidth', { configurable: true, value: 900 });
    Object.defineProperty(cut!, 'clientWidth', { configurable: true, value: 300 });
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ overflowX: 'hidden', getPropertyValue: () => '' }) as unknown as CSSStyleDeclaration);
    expect(cut!.hasAttribute('title')).toBe(false);
    expect((await hover(cut!))?.querySelector('.tooltip-text')?.textContent).toBe(long);
    unhover(cut!);
    await pass(0);
    expect(await hover(short!)).toBeNull();
    unhover(short!);
    expect(shownTooltip()).toBeNull();
  });

  it('stays open or closed across a refresh, and a call joining the newest fold keeps it open', async () => {
    // Two folds, the second the newest thing in the conversation.
    const base = () => entries().slice(0, 8);
    const server = fakeServer(page(base()));
    const view = await renderView(server);
    const [first, second] = folds(view.body);
    fireEvent.click(first!);

    // The same calls, one of them now with its result: nothing changes.
    const withResult = () => base().map((entry, index) => (index === 6 ? { ...entry, toolError: true } : entry));
    server.newest(page(withResult()));
    await view.refresh();
    expect(folds(view.body).map((fold) => fold.getAttribute('aria-expanded'))).toEqual(['true', 'false']);
    expect(folds(view.body)[1]!.getAttribute('aria-label')).toBe('2 tool calls, 1 error');

    // The newest fold opened, then a call joins it.
    fireEvent.click(second!);
    server.newest(page([...withResult(), tool(9, 'Bash: npm test')]));
    await view.refresh();
    expect(folds(view.body).map((fold) => [fold.textContent, fold.getAttribute('aria-expanded')])).toEqual([
      ['3 tool calls2 errors', 'true'],
      ['3 tool calls1 error', 'true'],
    ]);
    expect(lines(document.getElementById(folds(view.body)[1]!.getAttribute('aria-controls')!)!)).toEqual([
      'Grep: retry in src',
      'Edit: src/export/job.ts',
      'Bash: npm test',
    ]);

    // Closed again, it stays closed.
    fireEvent.click(folds(view.body)[0]!);
    await view.refresh();
    expect(folds(view.body).map((fold) => fold.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
  });

  it('stays open across Load earlier, even when older calls join it at its start, and a closed one stays closed', async () => {
    const server = fakeServer(page([tool(10, 'Read: b.ts'), tool(11, 'Read: c.ts'), claude(12), tool(13, 'Bash: ls'), tool(14, 'Bash: pwd')], 'c1'));
    server.older('c1', page([you(1), tool(2, 'Read: a.ts', true)]));
    const view = await renderView(server);
    fireEvent.click(folds(view.body)[0]!);

    fireEvent.click(within(view.body).getByRole('button', { name: 'Load earlier' }));
    await settle();

    const [joined, closed] = folds(view.body);
    expect(joined!.getAttribute('aria-label')).toBe('3 tool calls, 1 error');
    expect(joined!.getAttribute('aria-expanded')).toBe('true');
    expect(lines(document.getElementById(joined!.getAttribute('aria-controls')!)!)).toEqual(['Read: a.ts', 'Read: b.ts', 'Read: c.ts']);
    expect(closed!.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Conversation: Load earlier', () => {
  it('is an outline sm button at the top, busy while it loads, and holds the place as older entries arrive above', async () => {
    // 200 px an entry, and 600 px for the rest, as laid out: two entries make 1,000 px.
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return 600 + this.querySelectorAll('.conversation > li').length * 200;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
    const server = fakeServer(page([you(10), claude(11)], 'c1'));
    const release = server.olderLater('c1', page([you(1), claude(2), you(3)]));
    const { body } = await renderView(server);

    const button = within(body).getByRole('button', { name: 'Load earlier' });
    expect(body.firstElementChild).toBe(button);
    expect(button.className).toBe('button sm load-earlier');
    // The reader has scrolled up to it.
    scrollTo(body, 40);
    fireEvent.click(button);
    await settle();
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.textContent).toBe('Loading earlier…');
    // Clicking again while it's busy asks for nothing more.
    fireEvent.click(button);
    expect(server.fetch).toHaveBeenCalledTimes(2);

    // Three entries arrive above: 600 px more. The entries the reader was looking at stay where they were.
    expect(body.scrollHeight).toBe(1000);
    await release();
    expect(body.scrollHeight).toBe(1600);
    expect(body.scrollTop).toBe(640);
    expect(within(body).queryByRole('button', { name: 'Load earlier' })).toBeNull();
    expect([...body.querySelectorAll('.entry-text')].map((text) => text.textContent)).toEqual(['prompt 1', 'reply 2', 'prompt 3', 'prompt 10', 'reply 11']);
  });
});

describe('Conversation: following new entries', () => {
  /** A conversation of `count` prompts, newest page only. */
  const prompts = (count: number) => Array.from({ length: count }, (_, i) => you(i));

  /** Counts the times the announcement's text changes, which is what a screen reader reads out. */
  function announcements(body: HTMLElement) {
    const region = body.querySelector('.visually-hidden[role="status"]')!;
    const said: string[] = [];
    const observer = new MutationObserver(() => {
      const text = region.textContent ?? '';
      if (text !== '' && text !== said.at(-1)) said.push(text);
    });
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    return { said, stop: () => observer.disconnect() };
  }

  it('at the bottom, keeps it at the bottom: no bar, and nothing announced', async () => {
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    expect(view.body.scrollTop).toBe(1000);
    // Within 24 px of the bottom counts.
    scrollTo(view.body, 580);
    server.newest(page(prompts(5)));
    sizes.scrollHeight = 1200;
    await view.refresh();
    expect(view.body.scrollTop).toBe(1200);
    expect(bar(view.body)).toBeNull();
    expect(announced(view.body)).toBe('');
  });

  it('scrolled up, keeps the place, counts what arrived, shows the bar, and announces the count once per batch', async () => {
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page([...prompts(3), claude(20, 'Part one.')]));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    const heard = announcements(view.body);

    server.newest(page([...prompts(3), claude(20, 'Part one.'), you(21), you(22)]));
    sizes.scrollHeight = 1300;
    await view.refresh();
    expect(view.body.scrollTop).toBe(100);
    const shown = bar(view.body)!;
    expect(shown.textContent).toBe('2 new · Jump to latest');
    expect(shown.tagName).toBe('BUTTON');
    expect(shown.closest('.jump-latest')?.parentElement).toBe(view.body);
    expect(announced(view.body)).toBe('2 new');

    // A message that grew, and nothing else, is nothing new.
    server.newest(page([...prompts(3), claude(20, 'Part one.\nPart two.'), you(21), you(22)]));
    await view.refresh();
    expect(bar(view.body)!.textContent).toBe('2 new · Jump to latest');

    server.newest(page([...prompts(3), claude(20, 'Part one.\nPart two.'), you(21), you(22), you(23)]));
    await view.refresh();
    expect(bar(view.body)!.textContent).toBe('3 new · Jump to latest');
    await settle();
    heard.stop();
    // Once per batch, as a count, never per entry and never their text.
    expect(heard.said).toEqual(['2 new', '3 new']);
  });

  it('jumps to the latest smoothly, then goes, with focus on the bar moved to the conversation', async () => {
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    server.newest(page(prompts(4)));
    sizes.scrollHeight = 1200;
    await view.refresh();
    const scroll = vi.fn();
    view.body.scrollTo = scroll as unknown as HTMLElement['scrollTo'];

    const shown = bar(view.body)!;
    shown.focus();
    fireEvent.click(shown);
    await settle();
    expect(scroll).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    expect(bar(view.body)).toBeNull();
    expect(announced(view.body)).toBe('');
    expect(document.activeElement).toBe(view.body);

    // On its way down, the positions it passes through aren't the reader's: a batch arriving meanwhile is followed.
    scrollTo(view.body, 700);
    server.newest(page(prompts(5)));
    sizes.scrollHeight = 1400;
    await view.refresh();
    expect(view.body.scrollTop).toBe(1400);
    expect(bar(view.body)).toBeNull();
  });

  describe('the smooth jump ends (W31)', () => {
    /** Scrolled up, with the bar, then a smooth jump that's on its way down, at 700 of 1,200. */
    async function jumping() {
      const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
      const server = fakeServer(page(prompts(3)));
      const view = await renderView(server);
      scrollTo(view.body, 100);
      server.newest(page(prompts(4)));
      sizes.scrollHeight = 1200;
      await view.refresh();
      view.body.scrollTo = vi.fn() as unknown as HTMLElement['scrollTo'];
      fireEvent.click(bar(view.body)!);
      await settle();
      return { view, server, sizes };
    }

    /** A position on the way down, then a new entry: following it means the jump still owns the scrolling. */
    async function followed({ view, server }: Awaited<ReturnType<typeof jumping>>): Promise<boolean> {
      scrollTo(view.body, 700);
      server.newest(page(prompts(5)));
      await view.refresh();
      return bar(view.body) === null;
    }

    it.each([
      ['a wheel', (body: HTMLElement) => fireEvent.wheel(body)],
      ['a touch', (body: HTMLElement) => fireEvent.touchStart(body)],
      ['a press', (body: HTMLElement) => fireEvent.pointerDown(body)],
      ['a key', (body: HTMLElement) => fireEvent.keyDown(body, { key: 'ArrowUp' })],
    ])("at the reader's own %s: where they scroll to is theirs again", async (_what, input) => {
      const jump = await jumping();
      input(jump.view.body);
      expect(await followed(jump)).toBe(false);
      expect(bar(jump.view.body)!.textContent).toBe('1 new · Jump to latest');
    });

    it('after 1.5 s at most, even with no input, so a jump that never arrives stops owning the scrolling', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(NOW);
      const jump = await jumping();
      await act(async () => {
        vi.advanceTimersByTime(1_499);
      });
      // Still its own: a position on the way down isn't the reader's.
      scrollTo(jump.view.body, 700);
      expect(bar(jump.view.body)).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
      expect(await followed(jump)).toBe(false);
    });

    it('once it reaches the bottom, as it should: a scroll after that is the reader’s', async () => {
      const jump = await jumping();
      scrollTo(jump.view.body, 800);
      expect(await followed(jump)).toBe(false);
    });
  });

  it("doesn't animate the jump under reduced motion", async () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)', media: query }) as MediaQueryList);
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    server.newest(page(prompts(4)));
    sizes.scrollHeight = 1200;
    await view.refresh();
    const scroll = vi.fn();
    view.body.scrollTo = scroll as unknown as HTMLElement['scrollTo'];
    fireEvent.click(bar(view.body)!);
    expect(scroll).toHaveBeenCalledWith({ top: 1200, behavior: 'auto' });

    // And the reader's own scrolling counts at once: scrolled up, new entries are counted again.
    scrollTo(view.body, 300);
    server.newest(page(prompts(5)));
    await view.refresh();
    expect(bar(view.body)!.textContent).toBe('1 new · Jump to latest');
  });

  /** The text of each entry shown, in order. */
  const texts = (body: HTMLElement) => rows(body).map((row) => row.querySelector('.entry-text')?.textContent);

  it('scrolled up, keeps the place and what is shown when more arrives than a page holds, and offers the newest behind the bar (W31)', async () => {
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    const heard = announcements(view.body);

    // A newest page that shares nothing with what's shown: more arrived than it holds.
    server.newest(page([claude(50), claude(51)], 'after-the-gap'));
    await view.refresh();
    expect(view.body.scrollTop).toBe(100);
    expect(texts(view.body)).toEqual(['prompt 0', 'prompt 1', 'prompt 2']);
    expect(bar(view.body)!.textContent).toBe('2+ new · Jump to latest');
    expect(announced(view.body)).toBe('2+ new');

    // A later refresh joins the page that's waiting; what's shown still stays.
    server.newest(page([claude(50), claude(51), claude(52)], 'after-the-gap'));
    await view.refresh();
    expect(texts(view.body)).toEqual(['prompt 0', 'prompt 1', 'prompt 2']);
    expect(bar(view.body)!.textContent).toBe('3+ new · Jump to latest');

    // Jump to latest: the newest replaces what's shown, at its bottom, with Load earlier from its cursor.
    const shown = bar(view.body)!;
    shown.focus();
    sizes.scrollHeight = 1100;
    fireEvent.click(shown);
    await settle();
    expect(texts(view.body)).toEqual(['reply 50', 'reply 51', 'reply 52']);
    expect(view.body.scrollTop).toBe(1100);
    expect(bar(view.body)).toBeNull();
    expect(document.activeElement).toBe(view.body);
    expect(within(view.body).getByRole('button', { name: 'Load earlier' })).toBeTruthy();
    heard.stop();
    expect(heard.said).toEqual(['2+ new', '3+ new']);
  });

  it('shows the newest page that was waiting once the reader scrolls to the end of what is shown (W31)', async () => {
    layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    server.newest(page([claude(50), claude(51)]));
    await view.refresh();
    expect(texts(view.body)).toEqual(['prompt 0', 'prompt 1', 'prompt 2']);
    scrollTo(view.body, 590);
    await settle();
    expect(texts(view.body)).toEqual(['reply 50', 'reply 51']);
    expect(bar(view.body)).toBeNull();
    expect(view.body.scrollTop).toBe(1000);
  });

  it('at the bottom, lets a newest page that shares nothing replace what is shown, and follows it', async () => {
    layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(3)));
    const view = await renderView(server);
    server.newest(page([claude(50), claude(51)]));
    await view.refresh();
    expect(texts(view.body)).toEqual(['reply 50', 'reply 51']);
    expect(bar(view.body)).toBeNull();
    expect(view.body.scrollTop).toBe(1000);
  });

  it('goes when the reader gets to the bottom by any other means: scrolling there, or a fold closing above', async () => {
    const sizes = layout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page([tool(1, 'Read: a.ts'), tool(2, 'Read: b.ts'), ...prompts(3)]));
    const view = await renderView(server);
    scrollTo(view.body, 100);
    server.newest(page([tool(1, 'Read: a.ts'), tool(2, 'Read: b.ts'), ...prompts(4)]));
    sizes.scrollHeight = 1200;
    await view.refresh();
    expect(bar(view.body)).toBeTruthy();

    scrollTo(view.body, 790);
    expect(bar(view.body)).toBeNull();

    // Scrolled up again, more arrives; then a fold that was open closes, and the end is in view without a scroll.
    fireEvent.click(folds(view.body)[0]!);
    scrollTo(view.body, 500);
    server.newest(page([tool(1, 'Read: a.ts'), tool(2, 'Read: b.ts'), ...prompts(5)]));
    sizes.scrollHeight = 1400;
    await view.refresh();
    expect(bar(view.body)!.textContent).toBe('1 new · Jump to latest');
    sizes.scrollHeight = 900;
    fireEvent.click(folds(view.body)[0]!);
    expect(bar(view.body)).toBeNull();
  });
});

describe('Conversation: across the Terminal tab (W29)', () => {
  /**
   * Layout as a browser has it: a hidden panel (display: none, behind the Terminal tab) has no size,
   * and the browser may drop its scroll position. ResizeObserver fires as it hides and shows.
   */
  function browserLayout(initial: { scrollHeight: number; clientHeight: number }) {
    const sizes = { ...initial };
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.closest('[hidden]') ? 0 : sizes.scrollHeight;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.closest('[hidden]') ? 0 : sizes.clientHeight;
    });
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const resized = () => act(() => callbacks.forEach((callback) => callback([], {} as ResizeObserver)));
    return { sizes, resized };
  }

  /** A background session's view, which can attach, so its Terminal tab opens. */
  async function renderBackground(server: ReturnType<typeof fakeServer>) {
    const api = createApiClient({ apiKey: API_KEY, fetch: withoutSubagents(server.fetch) });
    const env = { token: 'pitwall-test-token', host: '127.0.0.1:4517', createSocket: fakeSockets().factory };
    let current = target({ kind: 'background', shortId: 'bg00c7', state: 'working' });
    let activity = Date.parse(current.lastActivityAt ?? minutesAgo(5));
    const ui = () => (
      <ApiContext.Provider value={api}>
        <AttachContext.Provider value={env}>
          <SessionView session={current} listed onClose={() => {}} />
        </AttachContext.Provider>
      </ApiContext.Provider>
    );
    const result = render(ui());
    await settle();
    const body = result.container.querySelector<HTMLElement>('.session-view-body')!;
    const tab = (name: string) => within(result.container).getByRole('tab', { name: new RegExp(`^${name}`) });
    return {
      body,
      async open(name: 'Conversation' | 'Terminal') {
        fireEvent.click(tab(name));
        await settle();
      },
      async refresh() {
        activity += 1000;
        current = { ...current, lastActivityAt: new Date(activity).toISOString() };
        result.rerender(ui());
        await settle();
      },
    };
  }

  const prompts = (count: number) => Array.from({ length: count }, (_, i) => you(i));

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps a scrolled-up place, even when the browser drops it while the panel is hidden', async () => {
    const { resized } = browserLayout({ scrollHeight: 1000, clientHeight: 400 });
    const view = await renderBackground(fakeServer(page(prompts(6))));
    expect(view.body.scrollTop).toBe(1000);
    scrollTo(view.body, 100);

    await view.open('Terminal');
    expect(view.body.hidden).toBe(true);
    // Hidden, it has no size, and the browser may reset its scroll position.
    view.body.scrollTop = 0;
    resized();

    await view.open('Conversation');
    expect(view.body.hidden).toBe(false);
    expect(view.body.scrollTop).toBe(100);
    resized();
    expect(view.body.scrollTop).toBe(100);
    expect(bar(view.body)).toBeNull();
  });

  it('keeps the place, and counts what arrived while the Terminal tab was open', async () => {
    const { sizes, resized } = browserLayout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(6)));
    const view = await renderBackground(server);
    scrollTo(view.body, 100);

    await view.open('Terminal');
    view.body.scrollTop = 0;
    resized();
    server.newest(page(prompts(8)));
    sizes.scrollHeight = 1200;
    await view.refresh();

    await view.open('Conversation');
    resized();
    expect(view.body.scrollTop).toBe(100);
    expect(bar(view.body)!.textContent).toBe('2 new · Jump to latest');
  });

  it('at the bottom, comes back at the bottom, with what arrived meanwhile', async () => {
    const { sizes, resized } = browserLayout({ scrollHeight: 1000, clientHeight: 400 });
    const server = fakeServer(page(prompts(6)));
    const view = await renderBackground(server);
    expect(view.body.scrollTop).toBe(1000);

    await view.open('Terminal');
    view.body.scrollTop = 0;
    resized();
    server.newest(page(prompts(8)));
    sizes.scrollHeight = 1200;
    await view.refresh();

    await view.open('Conversation');
    expect(view.body.scrollTop).toBe(1200);
    resized();
    expect(view.body.scrollTop).toBe(1200);
    expect(bar(view.body)).toBeNull();
  });
});

// W209: a spin-off block in an assistant message is a card in the Conversation tab.
describe('Conversation: spin-off blocks', () => {
  const KEY = '0123456789abcdef';
  const KEY2 = 'fedcba9876543210';
  const bodyOf = (prompt: string) => ['folder: ~/oss/demo-app', 'name: fix-export', `prompt: ${prompt}`];
  /** The server's block for a fenced(`bodyPrompt`) in the message: the fingerprint is of the body the page will draw. */
  const proposal = (key: string, prompt: string, extra: Record<string, unknown> = {}, bodyPrompt = prompt): NonNullable<ConversationEntry['spinOffs']>[number] => ({
    lines: 3,
    check: fingerprint(bodyOf(bodyPrompt).join('\n')),
    spinOff: { kind: 'proposal', key, folder: '/home/dev/oss/demo-app', name: 'fix-export', prompt, ...extra },
  });
  const fenced = (prompt: string) => ['```spin-off', ...bodyOf(prompt), '```'].join('\n');
  const withBlocks = (second: number, texts: string[], spinOffs: NonNullable<ConversationEntry['spinOffs']>): ConversationEntry => ({ ...claude(second, texts.join('\n\nAnd then.\n\n')), spinOffs });

  async function viewWith(entries: ConversationEntry[], overrides: Partial<SessionSummary> = {}, search = '', checked: Record<string, unknown> = {}) {
    const posts: Array<{ url: string; body: unknown }> = [];
    const server = fakeServer(page(entries));
    const fetch = withoutSubagents(async (url, init) => {
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) });
        if (url.endsWith('/clear-and-continue')) return new Response(JSON.stringify({ ok: true, sessionId: 'after-clear' }), { status: 200 });
        return new Response(JSON.stringify({ ok: true, cwd: '/home/dev/oss/demo-app', name: 'fix-export', prompt: 'Fix it.', ...checked }), { status: 200 });
      }
      return server.fetch(url, init);
    });
    const api = createApiClient({ apiKey: API_KEY, fetch });
    const started: unknown[] = [];
    const opened: string[] = [];
    const cleared: unknown[] = [];
    window.history.replaceState(null, '', `/${search}`);
    const spinOffs = { onStart: (checked: unknown) => started.push(checked), onOpenSession: (id: string) => opened.push(id), onCleared: (id: string, key: string, from: string) => cleared.push({ id, key, from }) };
    const tree = (session: SessionSummary) => (
      <ApiContext.Provider value={api}>
        <SessionView session={session} listed onClose={() => {}} spinOffs={spinOffs} />
      </ApiContext.Provider>
    );
    const result = render(tree(target(overrides)));
    await settle();
    /** The next snapshot lists the session with `next` (W239: shown as a lead once marked). */
    const relist = async (next: Partial<SessionSummary>) => {
      result.rerender(tree(target({ ...overrides, ...next })));
      await settle();
    };
    return { ...result, body: result.container.querySelector<HTMLElement>('.session-view-body')!, posts, started, opened, cleared, relist };
  }

  it('draws a block mid-message as a card with its folder, name and whole prompt, and a block in another fence as code', async () => {
    const quoted = ['````md', fenced('Quoted.'), '````'].join('\n');
    const entry = withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.')]);
    const { body } = await viewWith([entry, { ...claude(3, quoted) }, you(4, fenced('A prompt.'))]);
    const cards = body.querySelectorAll('.spin-off-block');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain('/home/dev/oss/demo-app');
    expect(cards[0]!.textContent).toContain('fix-export');
    expect(cards[0]!.querySelector('.approval-text')!.textContent).toBe('Fix the export.');
    expect(cards[0]!.querySelector('.md-code')).toBeNull();
    // The quoted one stays code, and your prompt stays plain text.
    expect(body.querySelectorAll('.md-code').length).toBe(1);
    expect(body.querySelector('.entry-user')!.textContent).toContain('A prompt.');
  });

  it('Start sends the session id and the block’s key to the server, and hands what it checked on; nothing else', async () => {
    const view = await viewWith([withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.')])]);
    fireEvent.click(within(view.body).getByRole('button', { name: /Start…/ }));
    await settle();
    expect(view.posts).toEqual([{ url: `/api/sessions/${SID}/conversation/spin-off`, body: { key: KEY } }]);
    expect(view.started).toEqual([{ sessionId: SID, key: KEY, from: 'demo-conversation', cwd: '/home/dev/oss/demo-app', name: 'fix-export', prompt: 'Fix it.' }]);
  });

  it('a block with reports-back says it is a worker for a lead you set, and why not for another session (W218 piece 3)', async () => {
    const entry = () => withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.', { reportsBack: true })]);
    const lead = await viewWith([entry()], { lead: { workers: [], marked: true, trusted: true } });
    expect(lead.body.querySelector('.spin-off-block [data-worker-note]')?.textContent).toBe('Worker: reports to demo-conversation when done.');
    lead.unmount();
    const other = await viewWith([entry()]);
    expect(other.body.querySelector('.spin-off-block [data-worker-note]')?.textContent).toContain('isn’t a lead you set');
    other.unmount();
    const plain = await viewWith([withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.')])], { lead: { workers: [], marked: true, trusted: true } });
    expect(plain.body.querySelector('.spin-off-block [data-worker-note]')).toBeNull();
  });

  it('the Conversation tab’s card offers Make lead and start worker… for a session that isn’t a lead: checks, marks it, and hands on once it is listed as a lead you set (W239)', async () => {
    const entry = withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.', { reportsBack: true })]);
    const view = await viewWith([entry], {}, '', { reportsBack: true });
    const button = within(view.body).getByRole('button', { name: 'Make lead and start worker…' });
    expect(view.body.querySelector('.spin-off-block [data-worker-note]')?.textContent).toContain('to make it one and start this as its worker (it stays a lead if you then cancel)');
    fireEvent.click(button);
    await settle();
    expect(view.posts).toEqual([
      { url: `/api/sessions/${SID}/conversation/spin-off`, body: { key: KEY } },
      { url: leadPath(SID), body: { on: true } },
    ]);
    expect(view.started).toEqual([]);
    await view.relist({ lead: { workers: [], marked: true, trusted: true } });
    expect(view.started).toEqual([{ sessionId: SID, key: KEY, from: 'demo-conversation', cwd: '/home/dev/oss/demo-app', name: 'fix-export', prompt: 'Fix it.', reportsBack: true }]);
    view.unmount();
    // A worker keeps the plain Start only (W218's one level).
    const worker = await viewWith([entry], { workerOf: { lead: '00000000-0000-4000-8000-000000163002', how: 'started' } }, '', { reportsBack: true });
    expect(within(worker.body).queryByRole('button', { name: /and start worker…$/ })).toBeNull();
  });

  // W217: a continuation is the session's own hand-off, and its card offers Clear and continue first.
  describe('a continuation (W217)', () => {
    const prompt = `Continues session ${SID}.\n\nRead NOW.md`;
    // Done and idle, so Clear and continue is on (W232).
    const job: Partial<SessionSummary> = { kind: 'background', shortId: 'c7c7c7c7', alive: true, state: 'done', status: 'idle', clearVerdict: 'ok', cwd: '/home/dev/oss/demo-app' };
    const handoffBlock = (key = KEY) => withBlocks(2, [fenced('x')], [proposal(key, prompt, {}, 'x')]);
    const current = (key = KEY): Partial<SessionSummary> => ({ ...job, spinOff: { kind: 'proposal', key, folder: '/home/dev/oss/demo-app', prompt } });
    const buttons = (view: { body: HTMLElement }) => [...view.body.querySelectorAll('.spin-off-block .approval-actions button')].map((b) => b.textContent?.trim());

    it('the session’s current hand-off has Clear and continue first, Start new session beside it, and a title that says same job', async () => {
      const view = await viewWith([handoffBlock()], current());
      expect(buttons(view)).toEqual(['Clear and continue', 'Start new session…']);
      expect(view.body.querySelector('.spin-off-block h4')?.textContent).toBe('demo-conversation handed off, and can carry on in the same job');
      expect(view.body.querySelector('.spin-off-block .approval-note')?.textContent).toBe(SPIN_OFF_CLEAR_NOTE);
      expect(view.body.querySelector('[data-folder-note]')).toBeNull();
    });

    it('Clear and continue sends the session id and the block’s key, and nothing else, then says it is done', async () => {
      const view = await viewWith([handoffBlock()], current());
      fireEvent.click(within(view.body).getByRole('button', { name: /Clear and continue/ }));
      await settle();
      expect(view.posts).toEqual([{ url: `/api/sessions/${SID}/clear-and-continue`, body: { key: KEY } }]);
      expect(view.cleared).toEqual([{ id: SID, key: KEY, from: 'demo-conversation' }]);
      expect(view.body.querySelector('.spin-off-block .approval-actions')?.textContent).toBe(clearedText('demo-conversation'));
    });

    it('on a job running only a Monitor, Clear and continue is on and says the Monitor keeps running (W262)', async () => {
      const view = await viewWith([handoffBlock()], { ...current(), state: 'done', status: 'busy', clearVerdict: 'ok', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } });
      expect(view.body.querySelector('.spin-off-block [data-clear-wait]')).toBeNull();
      expect(view.body.querySelector('.spin-off-block [data-clear-keeps]')?.textContent).toBe('The job’s Monitor keeps running after /clear, and its events go to the cleared session.');
      expect(within(view.body).getByRole('button', { name: /Clear and continue/ }).getAttribute('aria-disabled')).toBeNull();
    });

    it('while the job is busy, Clear and continue is off with why, Start new session… stays on, and a click sends nothing (W232)', async () => {
      const view = await viewWith([handoffBlock()], { ...current(), state: 'working', status: 'busy', clearVerdict: 'tasks', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } });
      expect(buttons(view)).toEqual(['Clear and continue', 'Start new session…']);
      const note = view.body.querySelector('.spin-off-block [data-clear-wait]');
      // Listed working with only a Monitor: the listing is the reason, not the Monitor (W262 review).
      expect(note?.textContent).toMatch(/^Claude Code still lists the job as working, so pitwall waits for it to settle\. /);
      // W217 (2026-12-09): Start new session… is named as a second session on the same work, not the way round the wait.
      expect(note?.textContent?.endsWith(SECOND_SESSION_NOTE)).toBe(true);
      const clear = within(view.body).getByRole('button', { name: /Clear and continue/ });
      expect(clear.getAttribute('aria-disabled')).toBe('true');
      expect(clear.getAttribute('aria-describedby')).toBe(note?.id);
      expect(within(view.body).getByRole('button', { name: /Start new session/ }).getAttribute('aria-disabled')).toBeNull();
      fireEvent.click(clear);
      await settle();
      expect(view.posts).toEqual([]);
    });

    it('an older block in the history, with another key from the current proposal, has Start only', async () => {
      const view = await viewWith([handoffBlock(KEY)], current(KEY2));
      expect(buttons(view)).toEqual(['Start new session…']);
      expect(view.body.querySelector('.spin-off-block h4')?.textContent).toBe('demo-conversation handed off to free up context');
    });

    it('a session that isn’t a running background job has Start only', async () => {
      const interactive = await viewWith([handoffBlock()], { ...current(), kind: 'interactive' });
      expect(buttons(interactive)).toEqual(['Start new session…']);
      interactive.unmount();
      const stale = await viewWith([handoffBlock()], { ...current(), stale: true });
      expect(buttons(stale)).toEqual(['Start new session…']);
    });

    it('new work, even in the current proposal, has Start only', async () => {
      const view = await viewWith([withBlocks(2, [fenced('Fix it.')], [proposal(KEY, 'Fix it.')])], { ...job, spinOff: { kind: 'proposal', key: KEY, folder: '/home/dev/oss/demo-app', prompt: 'Fix it.' } });
      expect(buttons(view)).toEqual(['Start…']);
    });

    it('a hand-off whose folder isn’t the job’s says the job stays in its own folder, and still offers Clear and continue', async () => {
      const view = await viewWith([handoffBlock()], { ...current(), cwd: '/home/dev/oss/demo-main' });
      expect(buttons(view)).toEqual(['Clear and continue', 'Start new session…']);
      expect(view.body.querySelector('[data-folder-note]')?.textContent).toBe(`${SPIN_OFF_FOLDER_NOTE} It runs in /home/dev/oss/demo-main.`);
    });
  });

  it('shows a block pitwall couldn’t read as code, with why', async () => {
    const entry = withBlocks(2, [fenced('x')], [{ lines: 3, check: fingerprint(bodyOf('x').join('\n')), spinOff: { kind: 'unreadable', key: KEY, problem: 'The block names no folder.' } }]);
    const { body } = await viewWith([entry]);
    expect(body.querySelector('.spin-off-block')).toBeNull();
    expect(body.querySelector('.md-code')).not.toBeNull();
    expect(body.querySelector('.spin-off-block-problem')!.textContent).toContain('The block names no folder.');
  });

  it('keeps a block as code when the lines don’t add up to the server’s', async () => {
    const entry = withBlocks(2, [fenced('x')], [{ ...proposal(KEY, 'x'), lines: 9 }]);
    const { body } = await viewWith([entry]);
    expect(body.querySelector('.spin-off-block')).toBeNull();
  });

  // F2: a card replaces only the code the server read, never a look-alike.
  it('keeps a block with extra words after spin-off in its fence as code', async () => {
    const entry = withBlocks(2, [fenced('x').replace('```spin-off', '```spin-off extra')], [proposal(KEY, 'x')]);
    expect((await viewWith([entry])).body.querySelector('.spin-off-block')).toBeNull();
  });

  it('keeps a block inside a quote as code', async () => {
    const quoted = fenced('x').split('\n').map((line) => `> ${line}`).join('\n');
    expect((await viewWith([withBlocks(2, [quoted], [proposal(KEY, 'x')])])).body.querySelector('.spin-off-block')).toBeNull();
  });

  it('keeps a block with a control character in it as code, since the page reads it without', async () => {
    const entry = withBlocks(2, [fenced('a\u0001b')], [proposal(KEY, 'ab', {}, 'a\u0001b')]);
    expect((await viewWith([entry])).body.querySelector('.spin-off-block')).toBeNull();
  });

  it('draws the card on the block the server read, not on an earlier look-alike', async () => {
    const entry = withBlocks(2, [fenced('Decoy.'), fenced('Real.')], [proposal(KEY, 'Real.')]);
    const { body } = await viewWith([entry]);
    const cards = body.querySelectorAll('.spin-off-block');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain('Real.');
    expect(body.querySelectorAll('.md-code')).toHaveLength(1);
    expect(body.querySelector('.md-code')!.textContent).toContain('Decoy.');
  });

  it('says "Started as <name>" with a link to the session in place of Start, and notes a dismissal', async () => {
    const settled = { how: 'started' as const, at: at(5), sessionId: '11111111-1111-4111-8111-111111111111', name: 'fix-export' };
    const entry = withBlocks(2, [fenced('Fix the export.')], [proposal(KEY, 'Fix the export.')]);
    const started = await viewWith([entry], { spinOff: { kind: 'proposal', key: KEY, folder: '/home/dev/oss/demo-app', prompt: 'Fix the export.', settled } });
    expect(within(started.body).queryByRole('button', { name: /Start…/ })).toBeNull();
    fireEvent.click(started.body.querySelector('[data-open-started]')!);
    expect(started.opened).toEqual([settled.sessionId]);
    started.unmount();
    const dismissed = await viewWith([entry], { spinOff: { kind: 'proposal', key: KEY, folder: '/home/dev/oss/demo-app', prompt: 'Fix the export.', settled: { how: 'dismissed', at: at(5) } } });
    expect(dismissed.body.textContent).toContain('Dismissed from Needs you');
    expect(within(dismissed.body).getByRole('button', { name: /Start…/ })).toBeTruthy();
  });

  describe('?spinoff=latest', () => {
    const scrolled: Element[] = [];
    beforeEach(() => {
      scrolled.length = 0;
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
    });

    it('scrolls to the newest card of a session with two, and takes the parameter out of the address', async () => {
      const entries = [withBlocks(2, [fenced('One.')], [proposal(KEY, 'One.')]), withBlocks(3, [fenced('Two.')], [proposal(KEY2, 'Two.')])];
      const { body } = await viewWith(entries, {}, `?session=${SID}&spinoff=latest`);
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]!.getAttribute('data-key')).toBe(KEY2);
      expect(body.contains(scrolled[0]!)).toBe(true);
      expect(window.location.search).toBe(`?session=${SID}`);
    });

    it('follows the same link with the session already open (W220): popstate scrolls to the newest card and takes the parameter out', async () => {
      const entries = [withBlocks(2, [fenced('One.')], [proposal(KEY, 'One.')]), withBlocks(3, [fenced('Two.')], [proposal(KEY2, 'Two.')])];
      const { body } = await viewWith(entries, {}, `?session=${SID}`);
      expect(scrolled).toHaveLength(0);
      window.history.pushState(null, '', `/?session=${SID}&spinoff=latest`);
      await act(async () => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]!.getAttribute('data-key')).toBe(KEY2);
      expect(body.contains(scrolled[0]!)).toBe(true);
      expect(window.location.search).toBe(`?session=${SID}`);
    });

    it('follows a link that shows a view kept hidden in another root tab (W38): the Conversation tab, at the newest card', async () => {
      const entries = [withBlocks(2, [fenced('One.')], [proposal(KEY, 'One.')]), withBlocks(3, [fenced('Two.')], [proposal(KEY2, 'Two.')])];
      const server = fakeServer(page(entries));
      const api = createApiClient({ apiKey: API_KEY, fetch: withoutSubagents(server.fetch) });
      window.history.replaceState(null, '', '/');
      const current = target({});
      const view = (hidden: boolean) => (
        <ApiContext.Provider value={api}>
          <SessionView session={current} listed hidden={hidden} onClose={() => {}} spinOffs={{ onStart: () => {}, onOpenSession: () => {} }} />
        </ApiContext.Provider>
      );
      const result = render(view(true));
      await settle();
      // The link is followed while the view is hidden: it ignores the popstate, as a hidden view does.
      window.history.pushState(null, '', `/?session=${SID}&spinoff=latest`);
      await act(async () => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      expect(scrolled).toHaveLength(0);
      // The dashboard shows it: it reads the link from the address.
      result.rerender(view(false));
      await settle();
      expect(scrolled).toHaveLength(1);
      expect(scrolled[0]!.getAttribute('data-key')).toBe(KEY2);
      expect(within(result.container).getByRole('tab', { name: /Conversation/, selected: true })).toBeTruthy();
      expect(window.location.search).toBe(`?session=${SID}`);
    });

    it('does nothing for a session with no block, or without the parameter, or for another session', async () => {
      await viewWith([claude(2, 'No block here.')], {}, `?session=${SID}&spinoff=latest`);
      expect(scrolled).toHaveLength(0);
      expect(window.location.search).toBe(`?session=${SID}`);
      const entries = [withBlocks(2, [fenced('One.')], [proposal(KEY, 'One.')])];
      await viewWith(entries, {}, `?session=${SID}`);
      await viewWith(entries, {}, `?session=22222222-2222-4222-8222-222222222222&spinoff=latest`);
      expect(scrolled).toHaveLength(0);
    });
  });
});
