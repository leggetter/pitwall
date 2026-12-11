import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACH_PATH,
  PROTOCOL_VERSION,
  WS_CLOSE_TOO_MANY,
  WS_PATH,
  type ConversationPage,
  type IndexSnapshot,
  type SessionSummary,
} from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { App } from '../App.js';
import { AttachContext, type AttachEnv } from '../attach.js';
import type { ConnectionView } from '../connection.js';
import { computeProof } from '../proof.js';
import { fakeSockets, group, NOW, session, snapshot, type FakeSocket } from '../test/fixtures.js';
import { descriptionOf } from '../test/tooltips.js';
import { BACKGROUND_TAB_KEY } from '../backgroundTab.js';
import { TOKEN_STORAGE_KEY } from '../token.js';
import { AppShell } from './AppShell.js';
import { usesCommandKey } from './KeyCaps.js';
import { clearAndContinuePath, HANDOFF_THREAD_PATH, type SpinOff } from '../../../src/shared/protocol.js';
import { AGENT_VIEW_TEXT, DETACH_WINDOW_MS, isAgentViewTitle, isClearKey, LINE_EDIT_KEYS, NEW_LINE, pasteGoesToTerminal, type TerminalHandle } from './Terminal.js';

// Made-up sessions only. xterm.js is replaced by FakeTerminal, through the
// module the view loads it from, and ResizeObserver by one the tests trigger.
//
// These tests open the Terminal tab themselves, so Preferences has running background
// sessions open on Conversation. Opening on the Terminal tab, the default since W54, is in
// TerminalFirst.test.tsx.

/** A terminal the tests drive by hand. fit() takes the size set with `nextSize`. */
class FakeTerminal implements TerminalHandle {
  cols = 80;
  rows = 24;
  nextSize: { cols: number; rows: number } | undefined;
  written: string[] = [];
  focused = 0;
  disposed = false;
  /** Every key that reached the screen, as xterm.js's own listener on its textarea would get it. */
  keys: string[] = [];
  readonly screen: HTMLTextAreaElement;
  private listeners: ((data: string) => void)[] = [];

  constructor(readonly container: HTMLElement) {
    this.screen = document.createElement('textarea');
    this.screen.className = 'fake-terminal';
    this.screen.addEventListener(
      'keydown',
      (event) => {
        const held = `${event.ctrlKey ? 'Ctrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.metaKey ? 'Meta+' : ''}${event.shiftKey ? 'Shift+' : ''}`;
        this.keys.push(`${held}${event.key}`);
        // Enter, as xterm.js sends it whatever else is held (Keyboard.ts): a carriage return, after
        // ESC with Alt. keyCode 229 is its composition helper's, which sends nothing for it.
        if (event.key === 'Enter' && event.keyCode !== 229) this.type(event.altKey ? '\u001b\r' : '\r');
        // Ctrl with a letter, as xterm.js sends it: the control character (W206's tests).
        else if (event.ctrlKey && !event.altKey && !event.metaKey && /^[a-z]$/i.test(event.key)) this.type(String.fromCharCode(event.key.toLowerCase().charCodeAt(0) - 96));
      },
      true,
    );
    container.append(this.screen);
  }
  write(data: Uint8Array) {
    this.written.push(new TextDecoder().decode(data));
  }
  onData(listener: (data: string) => void) {
    this.listeners.push(listener);
  }
  /** Each paste, as xterm.js's paste() gets it; it goes on to the session as typed data. */
  pasted: string[] = [];
  paste(data: string) {
    this.pasted.push(data);
    this.type(data);
  }
  fit() {
    if (this.nextSize) ({ cols: this.cols, rows: this.rows } = this.nextSize);
  }
  focus() {
    this.focused += 1;
    this.screen.focus();
  }
  /** Whether text is selected, which a test sets. */
  selection = false;
  hasSelection() {
    return this.selection;
  }
  dispose() {
    this.disposed = true;
    this.container.querySelector('.fake-terminal')?.remove();
  }
  type(data: string) {
    for (const listener of this.listeners) listener(data);
  }
  private titleListeners: ((title: string) => void)[] = [];
  onTitleChange(listener: (title: string) => void) {
    this.titleListeners.push(listener);
  }
  /** A title the program set, as xterm.js reports an OSC 0 or 2 in the output (W258). */
  setTitle(title: string) {
    for (const listener of this.titleListeners) listener(title);
  }
}

const terminals: FakeTerminal[] = [];
/** The options each terminal was created with, as the session view gave them. */
const created: { describedBy?: string | undefined; onResize?: ((cols: number, rows: number) => void) | undefined }[] = [];

vi.mock('../xterm.js', () => ({
  createXterm: (container: HTMLElement, options: (typeof created)[number] = {}) => {
    const terminal = new FakeTerminal(container);
    terminals.push(terminal);
    created.push(options);
    return terminal;
  },
}));

const observers: { callback: ResizeObserverCallback; disconnected: boolean; targets: Element[] }[] = [];

class FakeResizeObserver {
  private entry: { callback: ResizeObserverCallback; disconnected: boolean; targets: Element[] };
  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, disconnected: false, targets: [] };
    observers.push(this.entry);
  }
  observe(target: Element) {
    this.entry.targets.push(target);
  }
  unobserve() {}
  disconnect() {
    this.entry.disconnected = true;
  }
}

beforeEach(() => {
  terminals.length = 0;
  created.length = 0;
  observers.length = 0;
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  // The setup file clears localStorage after each test.
  window.localStorage.setItem(BACKGROUND_TAB_KEY, 'conversation');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const TOKEN = 'pitwall-test-token-0123456789abcdefghijklmnop';
const API_KEY = 'k'.repeat(43);
const BG = '00000000-0000-4000-8000-0000000000b1';
const nonce = (i = 0) => `${'n'.repeat(41)}${String(i).padStart(2, '0')}`;

function background(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return session({ sessionId: BG, name: 'demo-worker', kind: 'background', shortId: 'bg7f3a', state: 'working', ...overrides });
}

const snap = (sessions: SessionSummary[] = [background(), session({ name: 'demo-docs' })]): IndexSnapshot =>
  snapshot([group({ sessions })]);

/** Every conversation request gets one empty page. */
const emptyPages = vi.fn<FetchLike>(async (url) => {
  const sessionId = decodeURIComponent(url.split('/')[3] ?? '');
  const page: ConversationPage = { sessionId, entries: [{ kind: 'user', text: 'run the worker' }] };
  return new Response(JSON.stringify(page), { status: 200 });
});

function renderAppShell(first: IndexSnapshot = snap(), withAttach = true, fetch: FetchLike = emptyPages) {
  const fake = fakeSockets();
  const env: AttachEnv = { token: TOKEN, createSocket: fake.factory, host: '127.0.0.1:4517' };
  const api = createApiClient({ apiKey: API_KEY, fetch });
  const view: ConnectionView = { state: 'live', snapshot: first };
  const ui = (
    <ApiContext.Provider value={api}>
      {withAttach ? (
        <AttachContext.Provider value={env}>
          <AppShell view={view} />
        </AttachContext.Provider>
      ) : (
        <AppShell view={view} />
      )}
    </ApiContext.Provider>
  );
  const result = render(ui);
  return { ...result, fake };
}

const settle = () => act(async () => {});

async function openView(name: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
  return screen.getByRole('dialog');
}

const tab = (view: HTMLElement, name: 'Conversation' | 'Terminal') => within(view).getByRole('tab', { name: new RegExp(`^${name}`) });

/** Opens the Terminal tab and waits for the terminal and its socket. */
async function attach(view: HTMLElement, fake: ReturnType<typeof fakeSockets>): Promise<{ socket: FakeSocket; terminal: FakeTerminal }> {
  const before = fake.sockets.length;
  fireEvent.click(tab(view, 'Terminal'));
  await waitFor(() => expect(fake.sockets.length).toBe(before + 1));
  return { socket: fake.last, terminal: terminals.at(-1)! };
}

/** The server's side of the handshake, up to `ready`. */
async function ready(socket: FakeSocket, n = nonce()) {
  act(() => {
    socket.open();
    socket.receive({ type: 'challenge', version: PROTOCOL_VERSION, nonce: n });
  });
  await waitFor(() => expect(socket.sent).toHaveLength(1));
  act(() => socket.receive({ type: 'ready' }));
}

const sent = (socket: FakeSocket) => socket.sent.map((data) => JSON.parse(data) as Record<string, unknown>);

/** The notice above the screen, an inline alert. */
const notice = (view: HTMLElement) => view.querySelector<HTMLElement>('.attach-notice');

/** The bar's status badge. */
const statusBadge = (view: HTMLElement) => view.querySelector<HTMLElement>('.attach-bar [role="status"] .badge')!;

function binary(socket: FakeSocket, text: string) {
  act(() => socket.onmessage?.(new MessageEvent('message', { data: new TextEncoder().encode(text).buffer })));
}

describe('SessionView: attach, from the Terminal tab', () => {
  it("opens for a background session; an interactive session's Terminal tab is aria-disabled, says why, and attaches nothing", async () => {
    const { fake } = renderAppShell();
    let view = await openView('demo-docs');
    const off = tab(view, 'Terminal');
    expect(off.getAttribute('aria-disabled')).toBe('true');
    // Why, in a tooltip that describes it, and in the DOM before it shows; no title.
    expect(descriptionOf(off)).toBe(
      "An interactive session can't be attached here. Type /bg in its terminal to move it to the background, then attach to it here.",
    );
    expect(off.hasAttribute('title')).toBe(false);
    fireEvent.click(off);
    await settle();
    expect(off.getAttribute('aria-selected')).toBe('false');
    expect(fake.sockets).toHaveLength(0);

    fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
    view = await openView('demo-worker');
    expect(tab(view, 'Terminal').hasAttribute('aria-disabled')).toBe(false);
    await attach(view, fake);
    expect(tab(view, 'Terminal').getAttribute('aria-selected')).toBe('true');
  });

  it("is aria-disabled where the app gave no way to attach", async () => {
    renderAppShell(snap(), false);
    const view = await openView('demo-worker');
    expect(tab(view, 'Terminal').getAttribute('aria-disabled')).toBe('true');
    expect(descriptionOf(tab(view, 'Terminal'))).toBe('Attach is unavailable here.');
  });

  it('with Preferences on Conversation, attaches only when Terminal is opened, never when the view opens', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    expect(tab(view, 'Conversation').getAttribute('aria-selected')).toBe('true');
    expect(fake.sockets).toHaveLength(0);
    // Focus alone never opens a tab: activation is manual.
    tab(view, 'Conversation').focus();
    fireEvent.keyDown(tab(view, 'Conversation'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
    await settle();
    expect(fake.sockets).toHaveLength(0);
  });

  it('detaches when the Conversation tab is opened, and attaches afresh on Terminal', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const first = await attach(view, fake);
    await ready(first.socket);
    act(() => first.socket.receive({ type: 'attached' }));

    fireEvent.click(tab(view, 'Conversation'));
    expect(first.socket.closedByClient).toBe(true);
    expect(first.terminal.disposed).toBe(true);
    expect(tab(view, 'Conversation').getAttribute('aria-selected')).toBe('true');
    expect(view.querySelector<HTMLElement>('.session-view-body')!.hidden).toBe(false);

    const second = await attach(view, fake);
    expect(second.socket).not.toBe(first.socket);
    expect(fake.sockets).toHaveLength(2);
  });

  it('shows a success dot on the Terminal tab while attached, and says so to screen readers', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    expect(view.querySelector('.session-tab-dot')).toBeNull();
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(view.querySelector('.session-tab .session-tab-dot')).not.toBeNull();
    // happy-dom gives spans no display, so the accessible name gets a space before the comma, where a browser has none.
    expect(within(view).getByRole('tab', { name: /^Terminal ?, attached$/ })).toBe(tab(view, 'Terminal'));

    act(() => socket.receive({ type: 'exit', code: 0 }));
    expect(view.querySelector('.session-tab-dot')).toBeNull();
  });

  it("proves the token without sending it, then opens the session at the terminal's size", async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);

    expect(socket.url).toBe(`ws://127.0.0.1:4517${ATTACH_PATH}`);
    expect(terminal.container.closest('[role="dialog"]')).toBe(view);
    await ready(socket);
    expect(sent(socket)).toEqual([
      { type: 'auth', proof: await computeProof(TOKEN, nonce()) },
      { type: 'open', sessionId: BG, cols: 80, rows: 24 },
    ]);
    act(() => socket.receive({ type: 'attached' }));
    act(() => terminal.type('hello\r'));
    for (const data of socket.sent) expect(data).not.toContain(TOKEN);
    expect(within(view).getByRole('status').textContent).toBe('Attached');
  });

  it('shows output in the terminal, sends typing, and focuses the terminal once attached', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(terminal.focused).toBe(1);

    binary(socket, '\u001b[1mready\u001b[0m');
    expect(terminal.written).toEqual(['\u001b[1mready\u001b[0m']);
    act(() => terminal.type('what is 2+2?\r'));
    expect(sent(socket).at(-1)).toEqual({ type: 'input', data: 'what is 2+2?\r' });
  });

  it('takes the place of the conversation, which comes back on Detach, and detaching closes the socket', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const body = view.querySelector<HTMLElement>('.session-view-body')!;
    expect(body.hidden).toBe(false);
    const { socket, terminal } = await attach(view, fake);
    expect(body.hidden).toBe(true);
    const panel = document.getElementById(tab(view, 'Terminal').getAttribute('aria-controls')!)!;
    expect(panel.getAttribute('role')).toBe('tabpanel');
    expect(panel.contains(terminal.container)).toBe(true);

    fireEvent.click(within(view).getByRole('button', { name: 'Detach' }));
    expect(socket.closedByClient).toBe(true);
    expect(terminal.disposed).toBe(true);
    expect(body.hidden).toBe(false);
    expect(tab(view, 'Conversation').getAttribute('aria-selected')).toBe('true');
    // Back on the tab that attaches again.
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
  });

  it('sends a resize when the panel resizes', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));

    terminal.nextSize = { cols: 132, rows: 41 };
    act(() => observers.at(-1)!.callback([], {} as ResizeObserver));
    expect(sent(socket).at(-1)).toEqual({ type: 'resize', cols: 132, rows: 41 });

    // The same size again sends nothing.
    act(() => observers.at(-1)!.callback([], {} as ResizeObserver));
    expect(sent(socket).filter((message) => message.type === 'resize')).toHaveLength(1);
  });

  it("opens xterm.js in a box of its own inside the screen's padding, the box the fit addon measures, and watches that box for resizes (W74)", async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    const box = terminal.container;
    expect(box.className).toBe('attach-terminal-fit');
    // Inside the screen, which keeps the padding, edge and fill, and holding only the terminal.
    expect(box.parentElement?.className).toBe('attach-terminal');
    expect(box.parentElement?.children).toHaveLength(1);
    expect([...box.children].map((child) => child.className)).toEqual(['fake-terminal']);
    expect(observers.at(-1)!.targets).toEqual([box]);

    // The size that fits that box is the session's, on attach and on each resize.
    terminal.nextSize = { cols: 78, rows: 23 };
    await ready(socket);
    expect(sent(socket).at(-1)).toEqual({ type: 'open', sessionId: BG, cols: 80, rows: 24 });
    act(() => socket.receive({ type: 'attached' }));
    expect(sent(socket).at(-1)).toEqual({ type: 'resize', cols: 78, rows: 23 });
    terminal.nextSize = { cols: 77, rows: 22 };
    act(() => observers.at(-1)!.callback([], {} as ResizeObserver));
    expect(sent(socket).at(-1)).toEqual({ type: 'resize', cols: 77, rows: 22 });
  });

  describe('a session that is not running', () => {
    async function needingRestart() {
      const { fake } = renderAppShell(snap([background({ pid: undefined, alive: false, status: undefined, state: 'done', finished: true })]));
      // A finished session sits in its group's collapsed Finished list, and keeps attach.
      fireEvent.click(screen.getByRole('button', { name: 'Finished (1)', expanded: false }));
      const view = await openView('demo-worker');
      const { socket, terminal } = await attach(view, fake);
      await ready(socket);
      act(() => socket.receive({ type: 'needs-restart' }));
      return { view, socket, terminal };
    }

    it('asks before restarting it, and sends restart only after the user confirms', async () => {
      const { view, socket } = await needingRestart();
      const confirm = within(view).getByRole('alertdialog', {
        name: 'Restart and attach?',
        description: 'This session has finished, or its process has exited. Attaching restarts it.',
      });
      // Cancel takes focus as it opens (W22 found it didn't).
      expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Cancel' }));
      expect(sent(socket).map((message) => message.type)).toEqual(['auth', 'open']);
      expect(sent(socket).some((message) => message.restart !== undefined)).toBe(false);

      fireEvent.click(within(confirm).getByRole('button', { name: 'Restart and attach' }));
      expect(sent(socket).at(-1)).toEqual({ type: 'open', sessionId: BG, cols: 80, rows: 24, restart: true });
      // Busy until the attach has started: the button says so, Cancel is off, and Escape changes nothing.
      const busy = within(confirm).getByRole('button', { name: 'Restarting…' });
      expect(busy.getAttribute('aria-busy')).toBe('true');
      expect(within(confirm).getByRole('button', { name: 'Cancel' }).getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(busy);
      fireEvent.keyDown(busy, { key: 'Escape' });
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(sent(socket).filter((message) => message.restart === true)).toHaveLength(1);
      expect(screen.getByRole('dialog', { name: 'demo-worker' })).toBe(view);
      act(() => socket.receive({ type: 'attached' }));
      expect(within(view).queryByRole('alertdialog')).toBeNull();
      expect(within(view).getByRole('status').textContent).toBe('Attached');
    });

    it('when the restart fails, the confirmation goes and Attach again takes focus', async () => {
      const { view, socket } = await needingRestart();
      fireEvent.click(within(within(view).getByRole('alertdialog')).getByRole('button', { name: 'Restart and attach' }));
      act(() => socket.receive({ type: 'error', error: 'made up for the test.' }));
      expect(within(view).queryByRole('alertdialog')).toBeNull();
      expect(document.activeElement).toBe(within(view).getByRole('button', { name: 'Attach again' }));
    });

    it("says a session that's still starting is starting, never asks to restart it, and can try again", async () => {
      const { fake } = renderAppShell(snap([background({ pid: undefined, alive: false, status: undefined, state: 'working' })]));
      const view = await openView('demo-worker');
      const { socket } = await attach(view, fake);
      await ready(socket);
      act(() => socket.receive({ type: 'error', error: 'This session is still starting. Try again in a moment.' }));
      expect(within(view).queryByRole('alertdialog')).toBeNull();
      expect(within(view).getByRole('alert').textContent).toBe("Couldn't attach: This session is still starting. Try again in a moment.");
      expect(sent(socket).some((message) => message.restart !== undefined)).toBe(false);
      fireEvent.click(within(view).getByRole('button', { name: 'Attach again' }));
      await waitFor(() => expect(fake.sockets).toHaveLength(2));
    });

    it('cancelling closes the socket without restarting, and goes back to the conversation', async () => {
      const { view, socket, terminal } = await needingRestart();
      fireEvent.click(within(within(view).getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
      expect(socket.closedByClient).toBe(true);
      expect(terminal.disposed).toBe(true);
      expect(sent(socket).some((message) => message.restart === true)).toBe(false);
      expect(view.querySelector<HTMLElement>('.session-view-body')!.hidden).toBe(false);
      expect(document.activeElement).toBe(tab(view, 'Terminal'));
    });

    it('Escape cancels the restart, wherever focus is, and only a second Escape closes the view', async () => {
      const { view, socket } = await needingRestart();
      fireEvent.keyDown(tab(view, 'Terminal'), { key: 'Escape' });
      expect(socket.closedByClient).toBe(true);
      expect(sent(socket).some((message) => message.restart === true)).toBe(false);
      expect(within(view).queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('dialog')).toBe(view);

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('says so when 4 sessions are already attached, and can try again', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    act(() => {
      socket.open();
      socket.receive({ type: 'challenge', version: PROTOCOL_VERSION, nonce: nonce() });
    });
    await waitFor(() => expect(socket.sent).toHaveLength(1));
    act(() => socket.serverClose(WS_CLOSE_TOO_MANY));

    expect(within(view).getByRole('alert').textContent).toBe('4 sessions are already attached; detach one first.');
    fireEvent.click(within(view).getByRole('button', { name: 'Attach again' }));
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
    expect(within(view).queryByRole('alert')).toBeNull();
  });

  it('shows a short notice when claude attach exits, or the server refuses', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const first = await attach(view, fake);
    await ready(first.socket);
    act(() => first.socket.receive({ type: 'attached' }));
    act(() => first.socket.receive({ type: 'exit', code: 0 }));
    expect(notice(view)?.textContent).toBe('claude attach ended.');
    expect(within(view).queryByRole('alert')).toBeNull();
    expect(within(view).getByRole('button', { name: 'Back to the conversation' })).toBeTruthy();

    fireEvent.click(within(view).getByRole('button', { name: 'Attach again' }));
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
    await ready(fake.last);
    act(() => fake.last.receive({ type: 'error', error: 'Only background sessions can be attached.' }));
    expect(within(view).getByRole('alert').textContent).toBe("Couldn't attach: Only background sessions can be attached.");
  });

  it('detaches when the panel closes', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));

    fireEvent.click(within(view).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(socket.closedByClient).toBe(true);
    expect(terminal.disposed).toBe(true);
    expect(observers.at(-1)!.disconnected).toBe(true);
  });

  it('keeps Escape for the terminal, and closes the panel on Escape elsewhere', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));

    fireEvent.keyDown(terminal.container.querySelector('.fake-terminal')!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBe(view);
    expect(socket.closedByClient).toBe(false);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(socket.closedByClient).toBe(true);
  });
});

describe('SessionView: the terminal bar, its notices and F6 (W29)', () => {
  /** The badge's look, lead and label, and the bar's buttons by name, as each is drawn. */
  function bar(view: HTMLElement) {
    const badge = statusBadge(view);
    const look = [...badge.classList].find((name) => name.startsWith('badge-'));
    const lead = badge.querySelector('.spinner') ? 'spinner' : badge.querySelector('.status-dot') ? 'dot' : undefined;
    const buttons = [...view.querySelectorAll<HTMLButtonElement>('.attach-bar button')].map((button) => `${button.textContent} (${button.className})`);
    return { look, lead, label: badge.querySelector('.badge-label')?.textContent, buttons };
  }

  it('Attaching…: a subtle neutral badge with a spinner, the F6 hint, and a ghost sm Detach', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    await attach(view, fake);
    expect(bar(view)).toEqual({ look: 'badge-subtle-neutral', lead: 'spinner', label: 'Attaching…', buttons: ['Detach (button ghost sm)'] });
    // The badge sits in a status region, so each change is announced.
    expect(statusBadge(view).closest('[role="status"]')?.closest('.attach-bar')).not.toBeNull();
    const hint = view.querySelector<HTMLElement>('.attach-hint')!;
    expect(hint.textContent).toBe('F6F6 to leave the terminal');
    expect(within(hint).getByText('F6', { selector: 'kbd' }).closest('[aria-hidden="true"]')).not.toBeNull();
    expect(within(hint).getByText('F6', { selector: '.visually-hidden' })).toBeTruthy();
    expect(notice(view)).toBeNull();
  });

  it("gives xterm.js the F6 hint's id, to describe its textarea, and sends the new size when a late font resizes the cells (W31)", async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    const hint = view.querySelector<HTMLElement>('.attach-hint')!;
    expect(hint.id).not.toBe('');
    expect(created.at(-1)?.describedBy).toBe(hint.id);
    act(() => created.at(-1)?.onResize?.(96, 30));
    expect(sent(socket).at(-1)).toEqual({ type: 'resize', cols: 96, rows: 30 });
  });

  it('Attached: a subtle success badge with a dot, the hint, and Detach', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(bar(view)).toEqual({ look: 'badge-subtle-success', lead: 'dot', label: 'Attached', buttons: ['Detach (button ghost sm)'] });
    expect(view.querySelector('.attach-hint')).not.toBeNull();
  });

  it('Detached: a subtle neutral badge with no lead, then a ghost sm Attach again with the retry icon, and Back to the conversation', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    act(() => socket.receive({ type: 'exit', code: 0 }));
    expect(bar(view)).toEqual({
      look: 'badge-subtle-neutral',
      lead: undefined,
      label: 'Detached',
      buttons: ['Attach again (button ghost sm)', 'Back to the conversation (button ghost sm)'],
    });
    const again = within(view).getByRole('button', { name: 'Attach again' });
    expect(again.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(view.querySelector('.attach-hint')).not.toBeNull();
  });

  it('Not running: an outline badge while it asks to restart', async () => {
    const { fake } = renderAppShell(snap([background({ pid: undefined, alive: false, status: undefined, state: 'done', finished: true })]));
    fireEvent.click(screen.getByRole('button', { name: 'Finished (1)', expanded: false }));
    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'needs-restart' }));
    expect(bar(view)).toEqual({ look: 'badge-outline', lead: undefined, label: 'Not running', buttons: ['Detach (button ghost sm)'] });
  });

  describe('notices: an inline alert above the screen', () => {
    async function ended(end: (socket: FakeSocket) => void, attachFirst = true) {
      const { fake } = renderAppShell();
      const view = await openView('demo-worker');
      const { socket } = await attach(view, fake);
      await ready(socket);
      // A connection that closes once attached reconnects (W206): only one that closes first ends.
      if (attachFirst) act(() => socket.receive({ type: 'attached' }));
      act(() => end(socket));
      return view;
    }

    /** The notice's tone, role, icon and text, and whether it's above the screen. */
    function described(view: HTMLElement) {
      const alert = notice(view)!;
      const tone = ['neutral', 'danger', 'info', 'success', 'warning'].find((name) => alert.classList.contains(name));
      const screenElement = view.querySelector('.attach-terminal')!;
      return {
        alert: alert.classList.contains('inline-alert'),
        tone,
        role: alert.getAttribute('role'),
        icon: alert.querySelector(':scope > svg') !== null,
        above: Boolean(alert.compareDocumentPosition(screenElement) & Node.DOCUMENT_POSITION_FOLLOWING),
        text: alert.textContent,
      };
    }

    it('neutral, as a status, when claude attach ended cleanly, as it does when you detach inside it', async () => {
      const view = await ended((socket) => socket.receive({ type: 'exit', code: 0 }));
      expect(described(view)).toEqual({ alert: true, tone: 'neutral', role: 'status', icon: true, above: true, text: 'claude attach ended.' });
      expect(view.querySelector('.banner')).toBeNull();
    });

    it('danger, as an alert, when it failed: the server refused, it exited with an error, too many attached, or the connection closed', async () => {
      const cases: [string, (socket: FakeSocket) => void, string][] = [
        ['refused', (socket) => socket.receive({ type: 'error', error: 'Only background sessions can be attached.' }), "Couldn't attach: Only background sessions can be attached."],
        ['exit 1', (socket) => socket.receive({ type: 'exit', code: 1 }), 'claude attach ended with exit code 1.'],
        ['too many', (socket) => socket.serverClose(WS_CLOSE_TOO_MANY), '4 sessions are already attached; detach one first.'],
        ['closed', (socket) => socket.serverClose(1006), 'The connection to pitwall closed, so this terminal is detached. Click it, or press a key in it, to attach again.'],
      ];
      for (const [name, end, text] of cases) {
        const view = await ended(end, name !== 'closed');
        expect(described(view), name).toEqual({ alert: true, tone: 'danger', role: 'alert', icon: true, above: true, text });
        cleanup();
      }
    });

    it("shows the server's reason as text, never markup, and without terminal escapes", async () => {
      const view = await ended((socket) => socket.receive({ type: 'error', error: '<b>made up</b>\u001b[31m reason' }));
      expect(notice(view)!.textContent).toBe("Couldn't attach: <b>made up</b> reason");
      expect(notice(view)!.querySelector('b')).toBeNull();
    });

    it("puts the server's reason in code style, apart from pitwall's words, and claude attach in code style too (W31)", async () => {
      let view = await ended((socket) => socket.receive({ type: 'error', error: 'Only background sessions can be attached.' }));
      expect(notice(view)!.querySelector('.alert-detail')?.textContent).toBe('Only background sessions can be attached.');
      cleanup();
      view = await ended((socket) => socket.receive({ type: 'exit', code: 1 }));
      expect(notice(view)!.textContent).toBe('claude attach ended with exit code 1.');
      expect(notice(view)!.querySelector('code')?.textContent).toBe('claude attach');
      expect(notice(view)!.querySelector('.alert-detail')).toBeNull();
    });
  });

  describe('F6 leaves the terminal, and every other key stays in it', () => {
    async function attached() {
      const { fake } = renderAppShell();
      const view = await openView('demo-worker');
      const { socket, terminal } = await attach(view, fake);
      await ready(socket);
      act(() => socket.receive({ type: 'attached' }));
      expect(document.activeElement).toBe(terminal.screen);
      return { view, socket, terminal };
    }

    it('F6 moves focus to the Terminal tab, never reaches the session, and leaves the terminal attached', async () => {
      const { view, socket, terminal } = await attached();
      const before = socket.sent.length;
      const event = fireEvent.keyDown(terminal.screen, { key: 'F6' });
      expect(event).toBe(false);
      expect(document.activeElement).toBe(tab(view, 'Terminal'));
      expect(terminal.keys).toEqual([]);
      expect(socket.sent).toHaveLength(before);
      expect(socket.closedByClient).toBe(false);
      expect(terminal.disposed).toBe(false);
      expect(tab(view, 'Terminal').getAttribute('aria-selected')).toBe('true');
      expect(screen.getByRole('dialog')).toBe(view);
    });

    it('Escape, Tab, letters and F6 with a modifier all reach the terminal, and Escape leaves the view open', async () => {
      const { view, socket, terminal } = await attached();
      for (const init of [{ key: 'Escape' }, { key: 'Tab' }, { key: 'j' }, { key: 'k' }, { key: 'F6', shiftKey: true }, { key: 'F5' }]) {
        fireEvent.keyDown(terminal.screen, init);
      }
      expect(terminal.keys).toEqual(['Escape', 'Tab', 'j', 'k', 'Shift+F6', 'F5']);
      expect(document.activeElement).toBe(terminal.screen);
      expect(screen.getByRole('dialog')).toBe(view);
      expect(socket.closedByClient).toBe(false);
      expect(tab(view, 'Terminal').getAttribute('aria-selected')).toBe('true');
    });

    it('F6 outside the screen, such as on the bar, does nothing of its own', async () => {
      const { view, terminal } = await attached();
      const detach = within(view).getByRole('button', { name: 'Detach' });
      detach.focus();
      fireEvent.keyDown(detach, { key: 'F6' });
      expect(document.activeElement).toBe(detach);
      expect(terminal.keys).toEqual([]);
    });
  });
});

describe("SessionView: Shift+Enter, a new line in Claude Code's prompt (W41)", () => {
  async function attached() {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(document.activeElement).toBe(terminal.screen);
    return { view, socket, terminal, from: socket.sent.length };
  }

  /** The input the session got since `from`, one entry for each message. */
  const inputs = (socket: FakeSocket, from: number) => sent(socket).slice(from).map((message) => (message.type === 'input' ? message.data : message.type));

  const ENTER = { key: 'Enter', code: 'Enter', keyCode: 13 };

  it('Enter goes to xterm.js, which sends a carriage return', async () => {
    const { socket, terminal, from } = await attached();
    expect(fireEvent.keyDown(terminal.screen, ENTER)).toBe(true);
    expect(terminal.keys).toEqual(['Enter']);
    expect(inputs(socket, from)).toEqual(['\r']);
  });

  it('Shift+Enter sends one line feed and no carriage return, taken before xterm.js sees it', async () => {
    const { view, socket, terminal, from } = await attached();
    expect(NEW_LINE).toBe('\n');
    // Cancelled, so no keypress or input follows it into xterm.js's textarea.
    expect(fireEvent.keyDown(terminal.screen, { ...ENTER, shiftKey: true })).toBe(false);
    expect(terminal.keys).toEqual([]);
    expect(sent(socket).slice(from)).toEqual([{ type: 'input', data: '\n' }]);
    expect(inputs(socket, from).join('')).not.toContain('\r');
    // It stays in the terminal: focus, the open view, the Terminal tab and the attach.
    expect(document.activeElement).toBe(terminal.screen);
    expect(screen.getByRole('dialog')).toBe(view);
    expect(tab(view, 'Terminal').getAttribute('aria-selected')).toBe('true');
    expect(socket.closedByClient).toBe(false);
    expect(terminal.disposed).toBe(false);
  });

  it('held down, Shift+Enter repeats as Enter does: one line feed for each keydown', async () => {
    const { socket, terminal, from } = await attached();
    for (const repeat of [false, true, true]) fireEvent.keyDown(terminal.screen, { ...ENTER, shiftKey: true, repeat });
    expect(inputs(socket, from)).toEqual(['\n', '\n', '\n']);
    expect(terminal.keys).toEqual([]);
    const after = socket.sent.length;
    for (const repeat of [false, true, true]) fireEvent.keyDown(terminal.screen, { ...ENTER, repeat });
    expect(inputs(socket, after)).toEqual(['\r', '\r', '\r']);
  });

  it('Shift+Enter with Ctrl, Alt or ⌘ goes to xterm.js like any other key', async () => {
    const { socket, terminal, from } = await attached();
    for (const held of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { ctrlKey: true, altKey: true, metaKey: true }]) {
      expect(fireEvent.keyDown(terminal.screen, { ...ENTER, shiftKey: true, ...held })).toBe(true);
    }
    expect(terminal.keys).toEqual(['Ctrl+Shift+Enter', 'Alt+Shift+Enter', 'Meta+Shift+Enter', 'Ctrl+Alt+Meta+Shift+Enter']);
    expect(inputs(socket, from)).toEqual(['\r', '\u001b\r', '\r', '\u001b\r']);
  });

  it('while an input method composes, every key goes to xterm.js, Shift+Enter and Enter included', async () => {
    const { socket, terminal, from } = await attached();
    const composing = [
      { key: 'Process', code: 'KeyK', keyCode: 229, isComposing: true },
      { ...ENTER, shiftKey: true, isComposing: true },
      { ...ENTER, isComposing: true },
      // Safari: the key that ends a composition comes after compositionend, so isComposing is false, with keyCode 229.
      { ...ENTER, keyCode: 229, shiftKey: true },
    ];
    for (const init of composing) expect(fireEvent.keyDown(terminal.screen, init)).toBe(true);
    expect(terminal.keys).toEqual(['Process', 'Shift+Enter', 'Enter', 'Shift+Enter']);
    expect(inputs(socket, from)).not.toContain('\n');
    expect(inputs(socket, from)).toEqual(['\r', '\r']);
  });

  it('F6 and Escape are as they were, next to Shift+Enter', async () => {
    const { view, socket, terminal, from } = await attached();
    fireEvent.keyDown(terminal.screen, { ...ENTER, shiftKey: true });
    fireEvent.keyDown(terminal.screen, { key: 'Escape' });
    expect(terminal.keys).toEqual(['Escape']);
    expect(screen.getByRole('dialog')).toBe(view);
    expect(fireEvent.keyDown(terminal.screen, { key: 'F6' })).toBe(false);
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
    expect(terminal.keys).toEqual(['Escape']);
    expect(inputs(socket, from)).toEqual(['\n']);
  });

  it('outside the screen, on the Terminal tab or the bar, Shift+Enter does nothing of its own', async () => {
    const { view, socket, terminal, from } = await attached();
    fireEvent.keyDown(terminal.screen, { key: 'F6' });
    const termTab = tab(view, 'Terminal');
    expect(document.activeElement).toBe(termTab);
    fireEvent.keyDown(termTab, { ...ENTER, shiftKey: true });
    const detach = within(view).getByRole('button', { name: 'Detach' });
    detach.focus();
    fireEvent.keyDown(detach, { ...ENTER, shiftKey: true });
    expect(terminal.keys).toEqual([]);
    expect(socket.sent.length).toBe(from);
    expect(termTab.getAttribute('aria-selected')).toBe('true');
    expect(socket.closedByClient).toBe(false);
  });

  it('before the attach has started, Shift+Enter still never reaches xterm.js, and sends nothing', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    expect(fireEvent.keyDown(terminal.screen, { ...ENTER, shiftKey: true })).toBe(false);
    expect(terminal.keys).toEqual([]);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(sent(socket).map((message) => message.type)).toEqual(['auth', 'open']);
  });
});

describe('SessionView: ⌘ line-editing keys, as a Mac text field has them (W151)', () => {
  async function attached() {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    expect(document.activeElement).toBe(terminal.screen);
    return { view, socket, terminal, from: socket.sent.length };
  }

  const inputs = (socket: FakeSocket, from: number) => sent(socket).slice(from).map((message) => (message.type === 'input' ? message.data : message.type));
  const BACKSPACE = { key: 'Backspace', code: 'Backspace', keyCode: 8 };
  const LEFT = { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 };
  const RIGHT = { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 };

  it('⌘+Backspace, ⌘+← and ⌘+→ send Ctrl+U, Ctrl+A and Ctrl+E, taken before xterm.js sees them', async () => {
    const { socket, terminal, from } = await attached();
    expect(LINE_EDIT_KEYS).toEqual({ Backspace: '\u0015', ArrowLeft: '\u0001', ArrowRight: '\u0005' });
    for (const init of [BACKSPACE, LEFT, RIGHT]) expect(fireEvent.keyDown(terminal.screen, { ...init, metaKey: true })).toBe(false);
    expect(terminal.keys).toEqual([]);
    expect(inputs(socket, from)).toEqual(['\u0015', '\u0001', '\u0005']);
    expect(document.activeElement).toBe(terminal.screen);
  });

  it('without ⌘, with another modifier too, or while an input method composes, they go to xterm.js', async () => {
    const { socket, terminal, from } = await attached();
    const others = [
      BACKSPACE,
      LEFT,
      { ...BACKSPACE, metaKey: true, shiftKey: true },
      { ...LEFT, metaKey: true, altKey: true },
      { ...RIGHT, metaKey: true, ctrlKey: true },
      { ...BACKSPACE, metaKey: true, isComposing: true },
      { key: 'Delete', code: 'Delete', metaKey: true },
    ];
    for (const init of others) expect(fireEvent.keyDown(terminal.screen, init)).toBe(true);
    expect(terminal.keys).toEqual(['Backspace', 'ArrowLeft', 'Meta+Shift+Backspace', 'Alt+Meta+ArrowLeft', 'Ctrl+Meta+ArrowRight', 'Meta+Backspace', 'Meta+Delete']);
    expect(inputs(socket, from)).toEqual([]);
  });

  it('outside the screen, on the Terminal tab, ⌘+Backspace does nothing of its own', async () => {
    const { view, socket, terminal, from } = await attached();
    fireEvent.keyDown(terminal.screen, { key: 'F6' });
    const termTab = tab(view, 'Terminal');
    expect(fireEvent.keyDown(termTab, { ...BACKSPACE, metaKey: true })).toBe(true);
    expect(socket.sent.length).toBe(from);
  });
});

describe('SessionView: a paste with focus outside the screen goes to the terminal (W151)', () => {
  async function attached() {
    const result = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, result.fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    return { view, socket, terminal, from: socket.sent.length };
  }

  const inputs = (socket: FakeSocket, from: number) => sent(socket).slice(from).map((message) => (message.type === 'input' ? message.data : message.type));
  /** Pastes `text` with focus on `target`: whether the paste went on unhandled (fireEvent's return). */
  const paste = (target: Element, text = 'pasted text') => fireEvent.paste(target, { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : '') } });

  it('with focus on the Terminal tab, after F6: pasted into the terminal, which takes focus', async () => {
    const { view, socket, terminal, from } = await attached();
    fireEvent.keyDown(terminal.screen, { key: 'F6' });
    const termTab = tab(view, 'Terminal');
    expect(document.activeElement).toBe(termTab);
    expect(paste(termTab)).toBe(false);
    expect(terminal.pasted).toEqual(['pasted text']);
    expect(inputs(socket, from)).toEqual(['pasted text']);
    expect(document.activeElement).toBe(terminal.screen);
  });

  it("with focus on the bar's buttons, or nowhere: pasted into the terminal", async () => {
    const { view, terminal } = await attached();
    const detach = within(view).getByRole('button', { name: 'Detach' });
    detach.focus();
    expect(paste(detach, 'one')).toBe(false);
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    expect(paste(document.body, 'two')).toBe(false);
    expect(terminal.pasted).toEqual(['one', 'two']);
  });

  it('with focus in the screen, the paste is xterm.js’s own, and nothing else sends it', async () => {
    const { socket, terminal, from } = await attached();
    expect(document.activeElement).toBe(terminal.screen);
    expect(paste(terminal.screen)).toBe(true);
    expect(terminal.pasted).toEqual([]);
    expect(socket.sent.length).toBe(from);
  });

  it('with focus outside the session view, or in a field, the paste stays there', async () => {
    const { view, socket, terminal, from } = await attached();
    // The page behind the overlaid view is inert here, so a field and a control of its own stand in.
    const outside = document.body.appendChild(document.createElement('input'));
    outside.focus();
    expect(document.activeElement).toBe(outside);
    expect(paste(outside)).toBe(true);
    outside.remove();
    // A field inside the session view keeps its paste too.
    const field = within(view).getByRole('tabpanel').appendChild(document.createElement('input'));
    field.focus();
    expect(document.activeElement).toBe(field);
    expect(paste(field)).toBe(true);
    field.remove();
    const elsewhere = document.body.appendChild(document.createElement('button'));
    elsewhere.focus();
    expect(document.activeElement).toBe(elsewhere);
    expect(paste(elsewhere)).toBe(true);
    elsewhere.remove();
    expect(terminal.pasted).toEqual([]);
    expect(socket.sent.length).toBe(from);
  });

  it('with a modal dialog open, or the view hidden behind another root tab, the paste stays there', async () => {
    const { view, socket, terminal, from } = await attached();
    (document.activeElement as HTMLElement).blur();
    // A dialog's card, as Dialog and the repo drawer mark it, with focus left on the page by a click on its text.
    const modal = document.body.appendChild(document.createElement('div'));
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    expect(paste(document.body)).toBe(true);
    modal.remove();
    view.hidden = true;
    expect(paste(document.body)).toBe(true);
    view.hidden = false;
    expect(terminal.pasted).toEqual([]);
    expect(socket.sent.length).toBe(from);
    expect(paste(document.body)).toBe(false);
    expect(terminal.pasted).toEqual(['pasted text']);
  });

  it('with focus nowhere after a click outside the view, the paste stays there, until a click in the view', async () => {
    const { view, terminal } = await attached();
    // Text in the session list or the supervisor: a click there leaves focus on the page.
    const text = document.body.appendChild(document.createElement('p'));
    fireEvent.pointerDown(text);
    (document.activeElement as HTMLElement).blur();
    expect(paste(document.body)).toBe(true);
    expect(terminal.pasted).toEqual([]);
    fireEvent.pointerDown(within(view).getByRole('heading', { level: 2 }));
    expect(paste(document.body)).toBe(false);
    expect(terminal.pasted).toEqual(['pasted text']);
    text.remove();
  });

  it("pasteGoesToTerminal: the message box's footer keeps its paste, its buttons included", () => {
    const view = document.body.appendChild(document.createElement('section'));
    view.className = 'session-view';
    view.innerHTML = '<h2 tabindex="-1">demo</h2><div class="screen"><textarea></textarea></div><footer class="session-view-foot"><button>Send</button></footer>';
    const screenBox = view.querySelector<HTMLElement>('.screen')!;
    expect(pasteGoesToTerminal(view.querySelector('h2'), screenBox)).toBe(true);
    expect(pasteGoesToTerminal(view.querySelector('footer button'), screenBox)).toBe(false);
    expect(pasteGoesToTerminal(view.querySelector('textarea'), screenBox)).toBe(false);
    expect(pasteGoesToTerminal(document.body, screenBox)).toBe(true);
    expect(pasteGoesToTerminal(document.body, screenBox, true)).toBe(false);
    view.remove();
  });

  it('an empty paste, or one before the attach or after it ended, goes nowhere', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    expect(paste(document.body)).toBe(true);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    const from = socket.sent.length;
    (document.activeElement as HTMLElement).blur();
    expect(paste(document.body, '')).toBe(true);
    act(() => socket.receive({ type: 'exit', code: 0 }));
    expect(paste(document.body)).toBe(true);
    expect(terminal.pasted).toEqual([]);
    expect(socket.sent.length).toBe(from);
  });
});

describe('SessionView: the terminal reconnects by itself, and the keys that detach it are swallowed (W206)', () => {
  async function attached() {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    return { fake, view, socket, terminal };
  }
  const inputs = (socket: FakeSocket) => sent(socket).filter((message) => message.type === 'input').map((message) => message.data);

  it('after a dropped connection: Reconnecting…, the same screen, keys dropped, then attached again without taking focus', async () => {
    const { fake, view, socket, terminal } = await attached();
    // Focus away from the screen, on the Terminal tab, as after F6.
    act(() => tab(view, 'Terminal').focus());
    act(() => socket.serverClose(1006));
    expect(statusBadge(view).textContent).toBe('Reconnecting…');
    expect(notice(view)).toBeNull();
    expect(within(view).queryByRole('button', { name: 'Attach again' })).toBeNull();
    expect(terminal.disposed).toBe(false);
    // Typed while it reconnects: dropped, never sent on the next socket.
    fireEvent.keyDown(terminal.screen, { key: 'Enter', code: 'Enter', keyCode: 13 });
    await waitFor(() => expect(fake.sockets).toHaveLength(2), { timeout: 3000 });
    const second = fake.last;
    fireEvent.keyDown(terminal.screen, { key: 'Enter', code: 'Enter', keyCode: 13 });
    await ready(second);
    const focusedBefore = terminal.focused;
    act(() => second.receive({ type: 'attached' }));
    expect(statusBadge(view).textContent).toBe('Attached');
    expect(terminals.at(-1)).toBe(terminal);
    // The repaint starts from a clean screen; focus stays where it was.
    expect(terminal.written.at(-1)).toBe('\u001bc');
    expect(terminal.focused).toBe(focusedBefore);
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
    expect(inputs(second)).toEqual([]);
  });

  /** Drops the attach and lets it reconnect: the new socket, attached. */
  async function reconnect(fake: ReturnType<typeof fakeSockets>, socket: FakeSocket) {
    act(() => socket.serverClose(1006));
    await waitFor(() => expect(fake.sockets.length).toBeGreaterThan(fake.sockets.indexOf(socket) + 1), { timeout: 3000 });
    const second = fake.last;
    await ready(second);
    act(() => second.receive({ type: 'attached' }));
    return second;
  }
  const ENTER = { key: 'Enter', code: 'Enter', keyCode: 13 };

  it('the review (M1): focus in the screen goes to the Terminal tab when it drops, and keys are held after the reconnect until a click', async () => {
    const { fake, view, socket, terminal } = await attached();
    act(() => terminal.screen.focus());
    act(() => socket.serverClose(1006));
    // Off the screen, to the Terminal tab, as F6 sends it.
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
    await waitFor(() => expect(fake.sockets).toHaveLength(2), { timeout: 3000 });
    const second = fake.last;
    await ready(second);
    act(() => second.receive({ type: 'attached' }));
    // Typed just after the repaint, or an Enter before you've read it: held, never sent.
    fireEvent.keyDown(terminal.screen, ENTER);
    fireEvent.keyDown(terminal.screen, { key: 'Enter', shiftKey: true });
    expect(inputs(second)).toEqual([]);
    expect(view.querySelector('.attach-type-hint')?.getAttribute('data-shown')).toBe('true');
    // A press in the screen is the gesture: keys reach the session again.
    fireEvent.pointerDown(view.querySelector('.attach-terminal')!);
    fireEvent.keyDown(terminal.screen, ENTER);
    expect(inputs(second)).toEqual(['\r']);
  });

  it('the review (M1): focus that came back while it reconnected holds keys too; Tab to the screen after the attach ends the hold', async () => {
    const { fake, view, socket, terminal } = await attached();
    act(() => socket.serverClose(1006));
    // Clicked into the screen before the repaint: not yet a gesture for the new screen.
    act(() => terminal.screen.focus());
    await waitFor(() => expect(fake.sockets).toHaveLength(2), { timeout: 3000 });
    const second = fake.last;
    await ready(second);
    act(() => second.receive({ type: 'attached' }));
    fireEvent.keyDown(terminal.screen, ENTER);
    expect(inputs(second)).toEqual([]);
    expect(view.querySelector('.attach-type-hint')?.getAttribute('data-shown')).toBe('true');
    // Tab away and back, as a keyboard user would.
    act(() => tab(view, 'Terminal').focus());
    act(() => terminal.screen.focus());
    fireEvent.keyDown(terminal.screen, ENTER);
    expect(inputs(second)).toEqual(['\r']);
    expect(view.querySelector('.attach-type-hint')?.getAttribute('data-shown')).toBe('false');
  });

  it('the review (L2): a Ctrl+C to the last attach never swallows the first one after a reconnect', async () => {
    const { fake, view, socket, terminal } = await attached();
    fireEvent.keyDown(terminal.screen, { key: 'c', ctrlKey: true });
    expect(inputs(socket)).toEqual(['\u0003']);
    const second = await reconnect(fake, socket);
    fireEvent.pointerDown(view.querySelector('.attach-terminal')!);
    expect(fireEvent.keyDown(terminal.screen, { key: 'c', ctrlKey: true })).toBe(true);
    expect(inputs(second)).toEqual(['\u0003']);
  });

  it('the review (L3): a layout whose letters aren\'t Latin is matched by the physical key; a Latin one by its letter', async () => {
    const { terminal } = await attached();
    expect(fireEvent.keyDown(terminal.screen, { key: 'я', code: 'KeyZ', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(terminal.screen, { key: 'с', code: 'KeyC', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(terminal.screen, { key: 'с', code: 'KeyC', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(terminal.screen, { key: 'в', code: 'KeyD', ctrlKey: true })).toBe(false);
    // Dvorak's J is where QWERTY's C is: it's Ctrl+J, a new line, never swallowed.
    expect(fireEvent.keyDown(terminal.screen, { key: 'j', code: 'KeyC', ctrlKey: true })).toBe(true);
  });

  it('Ctrl+Z never reaches the session; the first Ctrl+C or Ctrl+D does, and another within the window is swallowed', async () => {
    const { socket, terminal } = await attached();
    expect(fireEvent.keyDown(terminal.screen, { key: 'z', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(terminal.screen, { key: 'c', ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(terminal.screen, { key: 'c', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(terminal.screen, { key: 'd', ctrlKey: true })).toBe(false);
    expect(terminal.keys).toEqual(['Ctrl+c']);
    expect(inputs(socket)).toEqual(['\u0003']);
    expect(socket.closedByClient).toBe(false);
  });

  it('a Ctrl+C after the window has passed reaches the session again', async () => {
    const { socket, terminal } = await attached();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    fireEvent.keyDown(terminal.screen, { key: 'd', ctrlKey: true });
    now.mockReturnValue(1_000_000 + DETACH_WINDOW_MS + 1);
    fireEvent.keyDown(terminal.screen, { key: 'd', ctrlKey: true });
    now.mockRestore();
    expect(inputs(socket)).toEqual(['\u0004', '\u0004']);
  });

  it('closed before it ever attached: a click in the screen, or a key in it, attaches again, and that key goes nowhere', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    act(() => socket.serverClose(1006));
    expect(statusBadge(view).textContent).toBe('Detached');
    expect(notice(view)?.textContent).toMatch(/Click it, or press a key in it, to attach again/);
    fireEvent.click(view.querySelector('.attach-terminal')!);
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
    act(() => fake.last.serverClose(1006));
    const again = terminals.at(-1)!;
    expect(again).not.toBe(terminal);
    expect(fireEvent.keyDown(again.screen, { key: 'a' })).toBe(false);
    expect(again.keys).toEqual([]);
    await waitFor(() => expect(fake.sockets).toHaveLength(3));
  });

  it('the review (L1): a click that ends a drag-select, or leaves text selected, attaches nothing; a plain click does', async () => {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    act(() => socket.serverClose(1006));
    const screenBox = view.querySelector('.attach-terminal')!;
    fireEvent.pointerDown(screenBox, { clientX: 10, clientY: 10 });
    fireEvent.click(screenBox, { clientX: 60, clientY: 30 });
    terminal.selection = true;
    fireEvent.pointerDown(screenBox, { clientX: 10, clientY: 10 });
    fireEvent.click(screenBox, { clientX: 10, clientY: 10 });
    await settle();
    expect(fake.sockets).toHaveLength(1);
    terminal.selection = false;
    fireEvent.pointerDown(screenBox, { clientX: 10, clientY: 10 });
    fireEvent.click(screenBox, { clientX: 12, clientY: 11 });
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
  });

  it('after a failed exit, a click or a key in the screen attaches nothing', async () => {
    const { fake, view, socket, terminal } = await attached();
    act(() => socket.receive({ type: 'exit', code: 1 }));
    fireEvent.click(view.querySelector('.attach-terminal')!);
    fireEvent.keyDown(terminal.screen, { key: 'a' });
    await settle();
    expect(fake.sockets).toHaveLength(1);
  });
});

describe("SessionView: Claude Code's agent view gets no keys from the Terminal tab (W258)", () => {
  async function attached() {
    const { fake } = renderAppShell();
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    return { fake, view, socket, terminal };
  }
  const inputs = (socket: FakeSocket) => sent(socket).filter((message) => message.type === 'input').map((message) => message.data);
  const VIEW_TITLE = '3 awaiting input · claude agents';
  const ENTER = { key: 'Enter', code: 'Enter', keyCode: 13 };

  it("isAgentViewTitle: the agent view's titles, not a session's", () => {
    expect(isAgentViewTitle('claude agents')).toBe(true);
    expect(isAgentViewTitle(VIEW_TITLE)).toBe(true);
    expect(isAgentViewTitle('43 awaiting input · claude agents ')).toBe(true);
    expect(isAgentViewTitle('')).toBe(false);
    expect(isAgentViewTitle('Fix the claude agents list')).toBe(false);
    expect(isAgentViewTitle('claude agents list')).toBe(false);
    expect(isAgentViewTitle('1 working · claude agents')).toBe(true);
    expect(isAgentViewTitle('Fix · claude agents')).toBe(false);
    expect(isAgentViewTitle('my claude agents')).toBe(false);
  });

  it('while it shows: no key or paste reaches it, space, Enter, Ctrl+X, ← and letters included; before and after, they reach the session', async () => {
    const { view, socket, terminal } = await attached();
    terminal.type('a');
    act(() => terminal.setTitle('claude agents'));
    act(() => terminal.setTitle(VIEW_TITLE));
    expect(notice(view)?.textContent).toContain(AGENT_VIEW_TEXT);
    expect(within(notice(view)!).getByRole('button', { name: 'Back to this session' })).toBeTruthy();
    expect(statusBadge(view).textContent).toBe('Attached');
    fireEvent.keyDown(terminal.screen, ENTER);
    fireEvent.keyDown(terminal.screen, { key: 'x', ctrlKey: true });
    fireEvent.keyDown(terminal.screen, { key: 'Enter', shiftKey: true });
    for (const data of [' ', '\u001b[D', '\u001b[C', 'hello']) terminal.type(data);
    terminal.paste('pasted');
    expect(inputs(socket)).toEqual(['a']);
    // Back on a session's screen, which sets another title: keys reach it again.
    act(() => terminal.setTitle(''));
    expect(notice(view)).toBeNull();
    terminal.type('b');
    expect(inputs(socket)).toEqual(['a', 'b']);
    expect(socket.closedByClient).toBe(false);
  });

  it('Esc while it shows attaches to this session again and reaches nothing; otherwise Esc goes on to xterm.js', async () => {
    const { fake, view, socket, terminal } = await attached();
    fireEvent.keyDown(terminal.screen, { key: 'Escape', code: 'Escape' });
    expect(terminal.keys).toEqual(['Escape']);
    expect(fake.sockets).toHaveLength(1);
    act(() => terminal.setTitle(VIEW_TITLE));
    terminal.keys.length = 0;
    fireEvent.keyDown(terminal.screen, { key: 'Escape', code: 'Escape' });
    expect(terminal.keys).toEqual([]);
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
    expect(socket.closedByClient).toBe(true);
    expect(inputs(socket)).toEqual([]);
    const again = terminals.at(-1)!;
    expect(again).not.toBe(terminal);
    await ready(fake.last);
    act(() => fake.last.receive({ type: 'attached' }));
    expect(notice(view)).toBeNull();
    again.type('a');
    expect(inputs(fake.last)).toEqual(['a']);
  });

  it('Back to this session attaches again; a reconnect, or the attach ending, ends it too', async () => {
    const { fake, view, terminal } = await attached();
    act(() => terminal.setTitle(VIEW_TITLE));
    fireEvent.click(within(notice(view)!).getByRole('button', { name: 'Back to this session' }));
    await waitFor(() => expect(fake.sockets).toHaveLength(2));
    await ready(fake.last);
    act(() => fake.last.receive({ type: 'attached' }));
    const second = terminals.at(-1)!;
    act(() => second.setTitle(VIEW_TITLE));
    expect(notice(view)?.textContent).toContain(AGENT_VIEW_TEXT);
    // A dropped connection reconnects to the session itself, not the view.
    const dropped = fake.last;
    act(() => dropped.serverClose(1006));
    await waitFor(() => expect(fake.sockets).toHaveLength(3), { timeout: 3000 });
    await ready(fake.last);
    act(() => fake.last.receive({ type: 'attached' }));
    expect(notice(view)).toBeNull();
    act(() => second.setTitle(VIEW_TITLE));
    act(() => fake.last.receive({ type: 'exit', code: 0 }));
    expect(statusBadge(view).textContent).toBe('Detached');
    expect(view.textContent).not.toContain(AGENT_VIEW_TEXT);
  });
});

describe('App: attach', () => {
  it('with Preferences on Conversation, opens a session from the URL without attaching', async () => {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, TOKEN);
    window.history.replaceState(null, '', `/?view=all&session=${BG}`);
    const fake = fakeSockets();
    render(<App createSocket={fake.factory} fetch={emptyPages} />);
    act(() => {
      fake.last.open();
      fake.last.receive({ type: 'challenge', version: PROTOCOL_VERSION, nonce: nonce(1) });
    });
    await waitFor(() => expect(fake.last.sent).toHaveLength(1));
    act(() => fake.last.receive({ type: 'authenticated', apiKey: API_KEY }));
    act(() => fake.last.receive({ type: 'snapshot', snapshot: snap() }));
    await settle();

    const view = screen.getByRole('dialog', { name: 'demo-worker' });
    expect(tab(view, 'Conversation').getAttribute('aria-selected')).toBe('true');
    // Only the index's socket: nothing attached.
    expect(fake.sockets).toHaveLength(1);
  });

  it('attaches with the token it holds, sending only proofs on every socket', async () => {
    window.sessionStorage.setItem(TOKEN_STORAGE_KEY, TOKEN);
    const fake = fakeSockets();
    render(<App createSocket={fake.factory} fetch={emptyPages} />);
    const index = fake.last;
    expect(index.url).toContain(WS_PATH);
    act(() => {
      index.open();
      index.receive({ type: 'challenge', version: PROTOCOL_VERSION, nonce: nonce(1) });
    });
    await waitFor(() => expect(index.sent).toHaveLength(1));
    act(() => index.receive({ type: 'authenticated', apiKey: API_KEY }));
    act(() => index.receive({ type: 'snapshot', snapshot: snap() }));

    const view = await openView('demo-worker');
    const { socket } = await attach(view, fake);
    expect(socket.url).toBe(`ws://${window.location.host}${ATTACH_PATH}`);
    await ready(socket, nonce(2));
    expect(sent(socket)[0]).toEqual({ type: 'auth', proof: await computeProof(TOKEN, nonce(2)) });
    for (const each of fake.sockets) for (const data of each.sent) expect(data).not.toContain(TOKEN);
    for (const [url, init] of emptyPages.mock.calls) expect(`${url} ${JSON.stringify(init)}`).not.toContain(TOKEN);
  });
});

describe("SessionView: Clear context and resume on the Terminal tab's bar after a hand-off (W217 option B)", () => {
  const KEY = '0123456789abcdef';
  const handoff: SpinOff = { kind: 'proposal', key: KEY, folder: '/Users/example/code/demo-app', prompt: `Continues session ${BG}.\nRead NOW.md, then start the next item.` };
  const newWork: SpinOff = { kind: 'proposal', key: KEY, folder: '/Users/example/code/demo-app', prompt: 'Fix the flaky test in another repo.' };
  const MOD = usesCommandKey() ? { metaKey: true } : { ctrlKey: true };
  const ENTER = { key: 'Enter', code: 'Enter', keyCode: 13 };

  /** The server: Clear and continue answers `clear`; every other request an empty conversation page. */
  function server(clear: [number, unknown] = [200, { ok: true, sessionId: '00000000-0000-4000-8000-0000000000b2' }]) {
    const posts: string[] = [];
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      if (init?.method === 'POST') {
        posts.push(url);
        if (url === clearAndContinuePath(BG)) return new Response(JSON.stringify(clear[1]), { status: clear[0] });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return emptyPages(url, init);
    });
    return { fetch, posts };
  }

  async function attached(overrides: Partial<SessionSummary>, srv = server()) {
    const { fake } = renderAppShell(snap([background({ state: 'done', status: 'idle', clearVerdict: 'ok', ...overrides })]), true, srv.fetch);
    const view = await openView('demo-worker');
    const { socket, terminal } = await attach(view, fake);
    await ready(socket);
    act(() => socket.receive({ type: 'attached' }));
    return { view, socket, terminal, from: socket.sent.length, srv };
  }

  const bar = (view: HTMLElement) => view.querySelector<HTMLElement>('.attach-bar')!;
  const button = (view: HTMLElement) => within(bar(view)).queryByRole('button', { name: 'Clear context and resume' });
  const inputs = (socket: FakeSocket, from: number) => sent(socket).slice(from).filter((message) => message.type === 'input');

  it('isClearKey(): ⌘ ↵ on Apple platforms, Ctrl ↵ elsewhere, with no other modifier and not while composing', () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { key: 'Enter', ...init });
    expect(isClearKey(key({ metaKey: true }), true)).toBe(true);
    expect(isClearKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(isClearKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(isClearKey(key({ metaKey: true }), false)).toBe(false);
    for (const init of [{}, { metaKey: true, shiftKey: true }, { metaKey: true, altKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, isComposing: true }]) expect(isClearKey(key(init), true)).toBe(false);
    expect(isClearKey(new KeyboardEvent('keydown', { key: 'a', metaKey: true }), true)).toBe(false);
  });

  it('shows only once the session has handed off: not with no proposal, nor for new work', async () => {
    const { view } = await attached({ spinOff: handoff });
    expect(within(bar(view)).getByText('Handed off')).toBeTruthy();
    expect(button(view)?.getAttribute('aria-disabled')).not.toBe('true');
    expect(button(view)?.getAttribute('aria-keyshortcuts')).toBe(usesCommandKey() ? 'Meta+Enter' : 'Control+Enter');
    cleanup();
    // No proposal, new work, a hand-off already started as a new session, and a job that has gone stale.
    for (const overrides of [{}, { spinOff: newWork }, { spinOff: { ...handoff, settled: { how: 'started' as const, at: new Date(NOW).toISOString() } } }, { spinOff: handoff, stale: true }]) {
      const { view: other } = await attached(overrides);
      expect(within(bar(other)).queryByText('Handed off')).toBeNull();
      expect(button(other)).toBeNull();
      cleanup();
    }
  });

  it("isn't there when the hand-off mode is off (W217), for all of pitwall or the thread; auto shows the bar too", async () => {
    const { view } = await attached({ spinOff: handoff, handoffMode: { effective: 'off' } });
    expect(within(bar(view)).queryByText('Handed off')).toBeNull();
    expect(button(view)).toBeNull();
    cleanup();
    const { view: auto } = await attached({ spinOff: handoff, handoffMode: { effective: 'auto', thread: 'auto' } });
    expect(button(auto)).not.toBeNull();
  });

  it("shows an auto thread's countdown with Ask instead, which switches the thread to Ask (W217 option A, the xhigh review's L1)", async () => {
    const at = new Date(NOW + 30_000).toISOString();
    const srv = server();
    const { view } = await attached({ spinOff: handoff, handoffMode: { effective: 'auto', thread: 'auto' }, autoContinue: { kind: 'waiting', key: handoff.key, at } }, srv);
    expect(bar(view).querySelector('[data-auto-continue-bar]')?.textContent).toMatch(/^Continues automatically at /);
    fireEvent.click(within(bar(view)).getByRole('button', { name: 'Ask instead' }));
    await waitFor(() => expect(srv.posts).toContain(HANDOFF_THREAD_PATH));
  });

  it("holds the Terminal tab's keys while the server's automatic continue types into the job (L1)", async () => {
    const { socket, terminal, from } = await attached({ spinOff: handoff, handoffMode: { effective: 'auto' }, autoContinue: { kind: 'running', from: BG } });
    act(() => terminal.type('x'));
    expect(inputs(socket, from)).toEqual([]);
  });

  it('is on for a job running only a Monitor, and says under the bar that the Monitor keeps running (W262)', async () => {
    const { view } = await attached({ spinOff: handoff, state: 'done', status: 'busy', clearVerdict: 'ok', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } });
    expect(button(view)?.getAttribute('aria-disabled')).toBeNull();
    expect(view.querySelector('[data-clear-wait]')).toBeNull();
    expect(view.querySelector('[data-clear-keeps]')?.textContent).toBe('The job’s Monitor keeps running after /clear, and its events go to the cleared session.');
  });

  it('is off, with the cards\' reason, while the job is busy, and the shortcut then does nothing', async () => {
    const { view, socket, terminal, from, srv } = await attached({ spinOff: handoff, state: 'working', status: 'busy', clearVerdict: 'working' });
    expect(button(view)?.getAttribute('aria-disabled')).toBe('true');
    const note = view.querySelector<HTMLElement>('[data-clear-wait]')!;
    expect(note.textContent).toBe('The job is working on a turn. Clear context and resume works once the job is idle or waiting on your reply.');
    expect(button(view)?.getAttribute('aria-describedby')).toContain(note.id);
    expect(fireEvent.keyDown(terminal.screen, { ...ENTER, ...MOD })).toBe(false);
    await settle();
    expect(srv.posts).toEqual([]);
    expect(terminal.keys).toEqual([]);
    expect(inputs(socket, from)).toEqual([]);
  });

  it("in the screen, the shortcut does nothing and never reaches the session: a reply sent with ⌘ ↵ doesn't clear the job (W217's review)", async () => {
    const { view, socket, terminal, from, srv } = await attached({ spinOff: handoff, state: 'blocked', status: 'waiting', clearVerdict: 'ok' });
    terminal.focus();
    terminal.type('yes, go ahead');
    const typed = inputs(socket, from).length;
    expect(fireEvent.keyDown(terminal.screen, { ...ENTER, ...MOD })).toBe(false);
    await settle();
    expect(srv.posts).toEqual([]);
    expect(terminal.keys).toEqual([]);
    expect(inputs(socket, from)).toHaveLength(typed);
    expect(button(view)).not.toBeNull();
  });

  it('on the Terminal tab, as F6 leaves it, the shortcut runs it once, held or not', async () => {
    const { view, socket, terminal, from, srv } = await attached({ spinOff: handoff });
    fireEvent.keyDown(terminal.screen, { key: 'F6' });
    const terminalTab = tab(view, 'Terminal');
    expect(document.activeElement).toBe(terminalTab);
    expect(fireEvent.keyDown(terminalTab, { ...ENTER, ...MOD })).toBe(false);
    expect(fireEvent.keyDown(terminalTab, { ...ENTER, ...MOD, repeat: true })).toBe(false);
    expect(fireEvent.keyDown(terminalTab, { ...ENTER, ...MOD })).toBe(false);
    await settle();
    // One clear; the other POST is AppShell dismissing the proposal from Needs you, as after a card's click.
    expect(srv.posts.filter((url) => url === clearAndContinuePath(BG))).toHaveLength(1);
    expect(srv.posts.filter((url) => !url.endsWith('/spin-off/settle'))).toEqual([clearAndContinuePath(BG)]);
    expect(terminal.keys).toEqual([]);
    expect(inputs(socket, from)).toEqual([]);
    // The shared path: AppShell's clearedSpinOff shows the cards' toast, and the bar says it's done.
    await waitFor(() => expect(screen.getByText('Cleared demo-worker and sent it the prompt. It carries on as the same job.')).toBeTruthy());
    expect(within(bar(view)).getByText('Cleared and sent the prompt')).toBeTruthy();
    expect(document.activeElement).toBe(terminalTab);
  });

  it("the tooltip says where the shortcut works", async () => {
    const { view } = await attached({ spinOff: handoff });
    expect(descriptionOf(button(view)!)).toContain('The shortcut works from the Terminal tab or this bar (F6 leaves the screen), not in the screen.');
  });

  it("while a Clear and continue runs from any place on the session (isSessionClearing()), the tab's own keys and pastes don't reach the session", async () => {
    let answer: (response: Response) => void = () => {};
    const posts: string[] = [];
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      if (init?.method === 'POST') {
        posts.push(url);
        if (url === clearAndContinuePath(BG)) return new Promise<Response>((resolve) => (answer = resolve));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return emptyPages(url, init);
    });
    const { view, socket, terminal, from } = await attached({ spinOff: handoff }, { fetch, posts });
    fireEvent.click(button(view)!);
    await settle();
    expect(posts).toEqual([clearAndContinuePath(BG)]);
    terminal.type('x');
    fireEvent.keyDown(terminal.screen, ENTER);
    terminal.paste('pasted');
    expect(inputs(socket, from)).toEqual([]);
    answer(new Response(JSON.stringify({ ok: true, sessionId: '00000000-0000-4000-8000-0000000000b2' }), { status: 200 }));
    await settle();
    // Once it's done, keys go to the session again.
    terminal.type('y');
    expect(inputs(socket, from)).toHaveLength(1);
  });

  it('after a click clears it, focus goes to the Terminal tab, as F6 sends it, not to the page', async () => {
    const { view } = await attached({ spinOff: handoff });
    const clear = button(view)!;
    clear.focus();
    fireEvent.click(clear);
    await waitFor(() => expect(within(bar(view)).getByText('Cleared and sent the prompt')).toBeTruthy());
    expect(document.activeElement).toBe(tab(view, 'Terminal'));
  });

  it('with no hand-off, the shortcut is still kept from the session', async () => {
    const { socket, terminal, from, srv } = await attached({});
    expect(fireEvent.keyDown(terminal.screen, { ...ENTER, ...MOD })).toBe(false);
    await settle();
    expect(terminal.keys).toEqual([]);
    expect(inputs(socket, from)).toEqual([]);
    expect(srv.posts).toEqual([]);
    // Plain Enter still goes to the session.
    fireEvent.keyDown(terminal.screen, ENTER);
    expect(terminal.keys).toEqual(['Enter']);
  });

  it("a click runs the same request, and the server's refusal shows as an alert with the button still there", async () => {
    const srv = server([409, { ok: false, error: 'The job is working on a turn.' }]);
    const { view } = await attached({ spinOff: handoff }, srv);
    fireEvent.click(button(view)!);
    await settle();
    expect(srv.posts).toEqual([clearAndContinuePath(BG)]);
    expect(within(view).getByRole('alert').textContent).toContain('The job is working on a turn.');
    expect(button(view)).not.toBeNull();
  });
});
