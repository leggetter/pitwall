// A session's permission prompts on the page (W263; permissionPrompts.ts, PermissionPrompts.tsx): the cards
// in Needs you and in the Session view show the tool and its whole input, and a click answers that prompt by
// its id. Made-up sessions and a fake server only.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionAnswerPath, type PermissionPrompt, type SessionSummary } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { AttachContext, type AttachEnv } from '../attach.js';
import { memoryNavigation } from '../selection.js';
import { fakeSockets, group, NOW, session, snapshot } from '../test/fixtures.js';
import { inputFields, MATCHES_NOTE, NOT_FOUND_NOTE, PERMISSION_GONE, permissionPromptsOf, severalNote, cardsMoved } from '../permissionPrompts.js';
import { AppShell } from './AppShell.js';
import { ARM_MS } from './PermissionPrompts.js';
import type { TerminalHandle } from './Terminal.js';

class QuietTerminal implements TerminalHandle {
  cols = 80;
  rows = 24;
  write() {}
  onData() {}
  paste() {}
  fit() {}
  focus() {}
  dispose() {}
}
vi.mock('../xterm.js', () => ({ createXterm: () => new QuietTerminal() }));

const ROOT = '/Users/example/code';
const ID = '00000000-0000-4000-8000-000000263001';
const prompt = (id: string, extra: Partial<PermissionPrompt> = {}): PermissionPrompt => ({ id, at: new Date(NOW - 5000).toISOString(), toolName: 'Bash', input: { description: 'List the folder', command: 'ls -la\nrm -rf build' }, inTranscript: true, ...extra });
const asking = (prompts: PermissionPrompt[], extra: Partial<SessionSummary> = {}): SessionSummary =>
  session({ sessionId: ID, name: 'export-work', cwd: `${ROOT}/demo-app`, status: 'waiting', waitingFor: 'permission prompt', needsYou: { reason: 'prompt' }, ...(prompts.length === 0 ? {} : { permissionPrompts: prompts }), ...extra });
const snap = (each: SessionSummary) => snapshot([group({ key: `${ROOT}/demo-app`, label: 'demo-app', root: ROOT, sessions: [each] })], { roots: [ROOT] });

/** The headings the page watches, and how to say how much of one is on the screen; each starts at `inSight`. */
const watching = new Map<Element, (ratio: number) => void>();
let inSight = 1;
/** Something lies over the headings, as the Session view does over the list in a narrow window. */
let covered = false;
class Observer {
  #on: Element[] = [];
  constructor(readonly tell: (entries: { target: Element; intersectionRatio: number; intersectionRect: object }[]) => void) {}
  observe(el: Element) {
    this.#on.push(el);
    const say = (intersectionRatio: number) => {
      document.elementFromPoint = () => (covered ? document.body : el);
      this.tell([{ target: el, intersectionRatio, intersectionRect: { left: 0, top: 0, width: 10, height: 10 } }]);
    };
    watching.set(el, say);
    say(inSight);
  }
  unobserve() {}
  disconnect() {
    for (const el of this.#on) watching.delete(el);
  }
}

beforeEach(() => {
  inSight = 1;
  covered = false;
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('IntersectionObserver', Observer);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function show(first: SessionSummary, status = 200, search = '?view=needs-you') {
  const posts: { url: string; body: unknown }[] = [];
  const fetch: FetchLike = async (url, init) => {
    if (init.method !== 'POST') return new Response('{"entries":[]}', { status: 200 });
    posts.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { ok: false, error: 'x' }), { status });
  };
  const api = createApiClient({ apiKey: 'k'.repeat(43), fetch });
  const attach: AttachEnv = { token: 'pitwall-test-token-0123456789abcdefghijklmnop', createSocket: fakeSockets().factory, host: '127.0.0.1:4517' };
  const navigation = memoryNavigation(search);
  const ui = (each: SessionSummary) => (
    <ApiContext.Provider value={api}>
      <AttachContext.Provider value={attach}>
        <AppShell view={{ state: 'live', snapshot: snap(each) }} navigation={navigation} />
      </AttachContext.Provider>
    </ApiContext.Provider>
  );
  const view = render(ui(first));
  return { posts, update: (each: SessionSummary) => view.rerender(ui(each)) };
}
const cards = () => [...document.querySelectorAll<HTMLElement>('[data-permission-prompt]')];
/** Off, as Button.tsx marks it: still focusable, and its clicks do nothing. */
const isOff = (each: HTMLButtonElement) => each.getAttribute('aria-disabled') === 'true' || each.disabled;
const button = (card: HTMLElement, name: string) => within(card).getByRole<HTMLButtonElement>('button', { name });

describe('the card in Needs you', () => {
  it.each([['Allow', 'allow'], ['Deny', 'deny']])('shows the tool and its whole input, and %s answers that prompt', async (name, behavior) => {
    const { posts } = show(asking([prompt('p1')]));
    await pass(ARM_MS);
    const [card] = cards();
    expect(within(card!).getByRole('heading').textContent).toBe('export-work asks to use Bash');
    const fields = [...card!.querySelectorAll<HTMLElement>('[data-input-field]')];
    expect(fields.map((each) => [each.dataset.inputField, each.querySelector('.approval-text')!.textContent])).toEqual([
      ['command', 'ls -la\nrm -rf build'],
      ['description', 'List the folder'],
    ]);
    fireEvent.click(button(card!, name));
    await pass(0);
    expect(posts).toEqual([{ url: permissionAnswerPath(ID, 'p1'), body: { behavior } }]);
    // Busy until the snapshot drops it: no second answer.
    for (const each of within(card!).getAllByRole<HTMLButtonElement>('button')) if (each.textContent !== 'Open session') fireEvent.click(each);
    await pass(0);
    expect(posts).toHaveLength(1);
  });

  it('draws hidden and bidi characters as their codes', () => {
    show(asking([prompt('p1', { input: { command: 'echo \u202egpj.exe\u200b # שלום' } })]));
    const box = cards()[0]!.querySelector('.approval-text')!;
    expect(box.textContent).toBe('echo U+202Egpj.exeU+200B # שלום');
    expect([...box.querySelectorAll('.approval-hidden')].map((each) => each.textContent)).toEqual(['U+202E', 'U+200B']);
    expect(cards()[0]!.textContent).toContain('Drawn as their codes');
  });

  it('says whether the transcript has the call, and when the session has several prompts, each with its own card', () => {
    const { update } = show(asking([prompt('p1')]));
    expect(cards()[0]!.textContent).toContain(MATCHES_NOTE);
    expect(cards()[0]!.textContent).not.toContain('prompts name this session');
    update(asking([prompt('p1'), prompt('p2', { inTranscript: false })]));
    expect(cards().map((each) => [each.textContent!.includes(MATCHES_NOTE), each.textContent!.includes(NOT_FOUND_NOTE), each.textContent!.includes(severalNote(2))])).toEqual([[true, false, true], [false, true, true]]);
  });

  it('goes when the snapshot drops the prompt, and isn’t there for a flagged or snoozed session', () => {
    const { update } = show(asking([prompt('p1')]));
    expect(cards()).toHaveLength(1);
    update(asking([]));
    expect(cards()).toHaveLength(0);
    const flagged = snap(asking([prompt('p1')], { flagged: { at: new Date(NOW).toISOString() } as never })).groups;
    expect(permissionPromptsOf(flagged)).toEqual([]);
  });

  it('takes no click for a moment after the cards change, so one meant for a card that went can’t land on the next', async () => {
    const { posts, update } = show(asking([prompt('p1')]));
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(true);
    await pass(ARM_MS);
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(false);
    update(asking([prompt('p2', { input: { command: 'rm -rf ~' } })]));
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(true);
    fireEvent.click(button(cards()[0]!, 'Allow'));
    await pass(ARM_MS);
    expect(posts).toEqual([]);
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(false);
  });

  it('takes no click for a moment after its transcript line changes, which moves the buttons', async () => {
    const { posts, update } = show(asking([prompt('p1', { inTranscript: false })]));
    await pass(ARM_MS);
    update(asking([prompt('p1')]));
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(true);
    await pass(ARM_MS);
    expect(isOff(button(cards()[0]!, 'Allow'))).toBe(false);
    expect(posts).toEqual([]);
  });

  it('says when it was no longer waiting, and when pitwall failed', async () => {
    show(asking([prompt('p1')]), 404);
    await pass(ARM_MS);
    fireEvent.click(button(cards()[0]!, 'Allow'));
    await pass(0);
    expect(screen.getByText(PERMISSION_GONE)).toBeTruthy();
  });
});

describe('the Session view', () => {
  it('shows the prompt under its header, without the session’s name, and answers it', async () => {
    const { posts } = show(asking([prompt('p1', { subagent: true })]), 200, `?view=all&session=${ID}`);
    await pass(ARM_MS);
    const [card] = cards();
    expect(card!.closest('.session-view')).not.toBeNull();
    expect(within(card!).getByRole('heading').textContent).toBe('Allow Bash?');
    expect(card!.textContent).toContain('One of its sub-agents asks.');
    fireEvent.click(button(card!, 'Deny'));
    await pass(0);
    expect(posts).toEqual([{ url: permissionAnswerPath(ID, 'p1'), body: { behavior: 'deny' } }]);
  });
});

describe('when the cards move', () => {
  it('a card that stays takes no answer until its heading is on the screen again, and a click goes to the heading', async () => {
    inSight = 0;
    const see = (i: number, ratio = 1) => watching.get(cards()[i]!.querySelector('h4')!)!(ratio);
    const { posts, update } = show(asking([prompt('p1'), prompt('p2')]));
    see(0);
    see(1);
    // One that comes after the rest moves none.
    update(asking([prompt('p1'), prompt('p2'), prompt('p3')]));
    await pass(ARM_MS);
    // The third goes: the first and second could now be anywhere.
    update(asking([prompt('p1'), prompt('p2')]));
    await pass(ARM_MS);
    for (const name of ['Allow', 'Deny']) {
      fireEvent.click(button(cards()[0]!, name));
      await pass(0);
      expect(document.activeElement).toBe(cards()[0]!.querySelector('h4'));
    }
    // Half of it, then all of it but with something over it.
    see(0, 0.5);
    covered = true;
    see(0);
    covered = false;
    fireEvent.click(button(cards()[0]!, 'Allow'));
    await pass(0);
    expect(posts).toEqual([]);
    see(0);
    fireEvent.click(button(cards()[0]!, 'Allow'));
    await pass(0);
    expect(posts).toEqual([{ url: permissionAnswerPath(ID, 'p1'), body: { behavior: 'allow' } }]);
  });

  it('cardsMoved(): one that goes or comes before another moves it; one after the rest doesn’t', () => {
    expect([cardsMoved(['a', 'b'], ['a', 'b', 'c']), cardsMoved([], ['a']), cardsMoved(['a'], ['a'])]).toEqual([false, false, false]);
    expect([cardsMoved(['a', 'b'], ['b']), cardsMoved(['a', 'b'], ['a']), cardsMoved(['b'], ['a', 'b']), cardsMoved(['a'], [])]).toEqual([true, true, true, true]);
  });
});

describe('inputFields()', () => {
  it('takes no time over a long run of spaces or quotes', () => {
    const start = performance.now();
    for (const run of [' ', '"', '\n']) expect(inputFields({ content: `${run.repeat(65_000)}x` })[0]!.text).toHaveLength(65_001);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('gives every field whole, a description last, and nothing that reads as another value', () => {
    const long = `${'x'.repeat(50_000)}\nend`;
    const input = JSON.parse(`{"description":"d","content":${JSON.stringify(long)},"on":true,"text":"true","quoted":"\\"true\\"","empty":"","blank":" \\n","n":5,"none":null,"list":[1,"a\u202e"],"__proto__":{"x":1}}`) as Record<string, unknown>;
    expect(inputFields(input).map((each) => [each.key, each.text, each.note])).toEqual([
      ['content', long, undefined],
      ['on', 'true', undefined],
      ['text', '"true"', undefined],
      ['quoted', '"\\"true\\""', undefined],
      ['empty', '""', undefined],
      ['blank', '" \\n"', undefined],
      ['n', '5', undefined],
      ['none', 'null', undefined],
      ['list', '[\n  1,\n  "a\u202e"\n]', 'as JSON'],
      ['__proto__', '{\n  "x": 1\n}', 'as JSON'],
      ['description', 'd', "the session's own words"],
    ]);
  });
});
