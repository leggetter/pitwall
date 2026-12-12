// Clear and continue (W168; spinOff.ts, SpinOffCards.tsx): a hand-off's card for a running background job
// offers Clear and continue, with Start new session… beside it; an interactive session's offers Start and
// End session…. Nothing is sent until a click. Made-up sessions and a fake server only.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAndContinuePath, continuedPath, endSessionPath, SPAWN_PATH, spinOffPath, spinOffSettlePath, type IndexSnapshot, type SessionSummary, type SpinOff } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { AttachContext, type AttachEnv } from '../attach.js';
import type { StorageSource } from '../groupState.js';
import { memoryNavigation } from '../selection.js';
import { shortenHome } from '../format.js';
import { statusBadge } from '../sessions.js';
import { clearedText, continuationTitle, handoffTitle, pinnedContinueNote, SPIN_OFF_CLEAR_NOTE, SPIN_OFF_FOLDER_NOTE, startedInFolderText } from '../spinOff.js';
import { fakeSockets, group, NOW, session, snapshot } from '../test/fixtures.js';
import { toastMessages } from '../test/toasts.js';
import { AppShell } from './AppShell.js';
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
const DEMO = `${ROOT}/demo-app`;
const KEY = '0123456789abcdef';
const ASKER_ID = '00000000-0000-4000-8000-000000168001';
const HANDOFF = `Continues session ${ASKER_ID}.\nRead NOW.md, then start the next item.`;
const proposal = (prompt: string): SpinOff => ({ kind: 'proposal', key: KEY, folder: DEMO, prompt });
const NEW_JOB = { shortId: 'cc168', name: 'next-item' } as const;

const asker = (kind: 'background' | 'interactive', spinOff: SpinOff): SessionSummary =>
  session({ sessionId: ASKER_ID, name: 'export-work', cwd: DEMO, kind, ...(kind === 'background' ? { shortId: 'ab168', state: 'done' as const, clearVerdict: 'ok' as const } : {}), spinOff });

const snap = (kind: 'background' | 'interactive' = 'background', spinOff: SpinOff = proposal(HANDOFF)): IndexSnapshot =>
  snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [asker(kind, spinOff)] })], { roots: [ROOT] });

function fakeServer(clear: [number, unknown] = [200, { ok: true, sessionId: '00000000-0000-4000-8000-000000168002' }]) {
  const posts: { url: string; body: unknown }[] = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    if (init.method === 'POST') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url === clearAndContinuePath(ASKER_ID)) return new Response(JSON.stringify(clear[1]), { status: clear[0] });
      if (url === spinOffPath(ASKER_ID)) return new Response(JSON.stringify({ ok: true, cwd: DEMO, prompt: HANDOFF }), { status: 200 });
      if (url === SPAWN_PATH) return new Response(JSON.stringify({ ok: true, ...NEW_JOB }), { status: 201 });
      if (url === continuedPath(ASKER_ID)) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url.includes('/spin-off/settle')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify({ ok: false, error: 'not in this test' }), { status: 409 });
    }
    return new Response(JSON.stringify({ sessionId: 'x', entries: [] }), { status: 200 });
  });
  return { fetch, posts: () => posts };
}

function memory(): StorageSource & { values: Map<string, string> } {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  return Object.assign(() => storage, { values });
}

function renderAppShell(server = fakeServer(), first: IndexSnapshot = snap(), storage = memory()) {
  const api = createApiClient({ apiKey: 'k'.repeat(43), fetch: server.fetch });
  const navigation = memoryNavigation('?view=needs-you');
  const attach: AttachEnv = { token: 'pitwall-test-token-0123456789abcdefghijklmnop', createSocket: fakeSockets().factory, host: '127.0.0.1:4517' };
  const tree = (snapshot: IndexSnapshot) => (
    <ApiContext.Provider value={api}>
      <AttachContext.Provider value={attach}>
        <AppShell view={{ state: 'live', snapshot }} navigation={navigation} storage={storage} />
      </AttachContext.Provider>
    </ApiContext.Provider>
  );
  const view = render(tree(first));
  return { storage, rerender: (next: IndexSnapshot) => view.rerender(tree(next)) };
}

const cards = () => [...document.querySelectorAll<HTMLElement>('li.spin-off-card')];
const card = () => cards()[0]!;
const buttons = () => [...card().querySelectorAll('button')].map((button) => button.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
});

describe('a hand-off’s card', () => {
  it('for a running background job offers Clear and continue, with Start new session… and the prompt beside it, and sends nothing', () => {
    const server = fakeServer();
    renderAppShell(server);
    expect(buttons()).toEqual(expect.arrayContaining(['Clear and continue', 'Start new session…', 'Open session', 'Dismiss']));
    expect(card().querySelector('.approval-note')?.textContent).toBe(SPIN_OFF_CLEAR_NOTE);
    expect(card().querySelector('.approval-text')?.textContent).toBe(HANDOFF);
    expect(server.posts()).toEqual([]);
  });

  it('names the folder the job stays in when the hand-off’s folder is another one, and still offers Clear and continue (W217)', () => {
    renderAppShell(fakeServer(), snap('background', { kind: 'proposal', key: KEY, folder: `${ROOT}/demo-app/.worktrees/next`, prompt: HANDOFF }));
    expect(card().querySelector('[data-folder-note]')?.textContent).toBe(`${SPIN_OFF_FOLDER_NOTE} It runs in ${DEMO}.`);
    expect(buttons()).toEqual(expect.arrayContaining(['Clear and continue', 'Start new session…']));
  });

  it('a hand-off in the job’s own folder has no folder note, and says it carries on in the same job (W217)', () => {
    renderAppShell(fakeServer());
    expect(card().querySelector('[data-folder-note]')).toBeNull();
    expect(card().querySelector('h4')?.textContent).toBe(continuationTitle('export-work'));
  });

  it('an interactive session’s hand-off card keeps the plain hand-off title and no folder note (W217)', () => {
    renderAppShell(fakeServer(), snap('interactive'));
    expect(card().querySelector('h4')?.textContent).toBe(handoffTitle('export-work'));
    expect(card().querySelector('[data-folder-note]')).toBeNull();
  });

  it('Clear and continue asks the server for the proposal by its key, then the card goes with a toast', async () => {
    const server = fakeServer();
    renderAppShell(server);
    fireEvent.click(within(card()).getByRole('button', { name: 'Clear and continue' }));
    await waitFor(() => expect(cards()).toEqual([]));
    expect(server.posts().filter((post) => post.url !== spinOffSettlePath(ASKER_ID))).toEqual([{ url: clearAndContinuePath(ASKER_ID), body: { key: KEY } }]);
    expect(toastMessages()).toContain(clearedText('export-work'));
    await waitFor(() => expect(server.posts().find((post) => post.url === spinOffSettlePath(ASKER_ID))?.body).toEqual({ key: KEY, how: 'dismissed' }));
  });

  it('keeps the card, says why and leaves Start new session… when Clear and continue fails', async () => {
    renderAppShell(fakeServer([504, { ok: false, error: 'The job didn’t list a new session id in time, so the prompt was not typed.' }]));
    fireEvent.click(within(card()).getByRole('button', { name: 'Clear and continue' }));
    await waitFor(() => expect(within(card()).queryByRole('alert')).not.toBeNull());
    expect(within(card()).getByRole('alert').textContent).toContain('the prompt was not typed.');
    // W217 (2026-12-09): it says Start new session… duplicates the work, rather than offering it as the way round.
    expect(within(card()).getByRole('alert').textContent).toContain('Start new session… would start a second session on this same work while this job keeps running.');
    expect(cards()).toHaveLength(1);
    expect(buttons()).toContain('Start new session…');
  });

  it('Start new session… opens New session, and starting it tells the server it continues the old one', async () => {
    const server = fakeServer();
    renderAppShell(server);
    fireEvent.click(within(card()).getByRole('button', { name: 'Start new session…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    expect(server.posts().some((post) => post.url === clearAndContinuePath(ASKER_ID))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(server.posts().some((post) => post.url === continuedPath(ASKER_ID))).toBe(true));
    expect(server.posts().find((post) => post.url === continuedPath(ASKER_ID))).toEqual({ url: continuedPath(ASKER_ID), body: { shortId: NEW_JOB.shortId } });
  });

  it('for an interactive session offers Start new session… and End session…, and ends nothing until confirmed', async () => {
    const server = fakeServer();
    renderAppShell(server, snap('interactive'));
    expect(buttons()).toEqual(expect.arrayContaining(['Start new session…', 'End session…']));
    expect(buttons()).not.toContain('Clear and continue');
    fireEvent.click(within(card()).getByRole('button', { name: 'End session…' }));
    expect(within(card()).getByText('End this session?')).toBeTruthy();
    expect(server.posts().some((post) => post.url === endSessionPath(ASKER_ID))).toBe(false);
    fireEvent.click(within(card()).getByRole('button', { name: 'Cancel' }));
    expect(server.posts()).toEqual([]);
  });

  it('a proposal that isn’t this session’s own hand-off gets Start… only', () => {
    renderAppShell(fakeServer(), snap('background', proposal('Fix the flaky export test.')));
    expect(buttons()).toContain('Start…');
    expect(buttons()).not.toContain('Clear and continue');
    expect(buttons()).not.toContain('End session…');
    cleanup();
    renderAppShell(fakeServer(), snap('background', proposal('Continues session 00000000-0000-4000-8000-000000000999.\nDo it.')));
    expect(buttons()).not.toContain('Clear and continue');
  });

  it('a hand-off whose prompt ends in a backslash is not offered Clear and continue', () => {
    renderAppShell(fakeServer(), snap('background', proposal(`${HANDOFF}\\`)));
    expect(buttons()).not.toContain('Clear and continue');
  });
});

// W232: a job whose turn ended but still runs a Monitor and an artifact watch was refused only after the click.
describe('a hand-off’s card while the job is busy (W232)', () => {
  const busySnap = (overrides: Partial<SessionSummary>): IndexSnapshot =>
    snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [{ ...asker('background', proposal(HANDOFF)), ...overrides }] })], { roots: [ROOT] });
  const clearButton = () => within(card()).getByRole('button', { name: 'Clear and continue' });

  it('shows Clear and continue off, says the turn ended and what still runs, and sends nothing on a click', () => {
    const server = fakeServer();
    renderAppShell(server, busySnap({ state: 'working', status: 'busy', clearVerdict: 'tasks', jobTasks: { running: 2, kinds: ['monitor', 'artifact_watch'], turnEnded: true } }));
    const note = card().querySelector('[data-clear-wait]');
    expect(note?.textContent).toBe('The job’s turn has ended, but it still runs 1 monitor and 1 artifact watch. Clear and continue works once the job is idle or waiting on your reply. Start new session… would start a second session on this same work while this job keeps running.');
    expect(clearButton().getAttribute('aria-disabled')).toBe('true');
    expect(clearButton().getAttribute('aria-describedby')).toBe(note?.id);
    fireEvent.click(clearButton());
    expect(server.posts()).toEqual([]);
    // Start new session… stays on.
    expect(within(card()).getByRole('button', { name: 'Start new session…' }).getAttribute('aria-disabled')).toBeNull();
  });

  it('says why for a job at a dialog, and turns it on once the job is idle', () => {
    renderAppShell(fakeServer(), busySnap({ state: 'blocked', status: 'waiting', waitingFor: 'permission prompt', clearVerdict: 'dialog' }));
    expect(card().querySelector('[data-clear-wait]')?.textContent).toMatch(/prompt or dialog/);
    expect(clearButton().getAttribute('aria-disabled')).toBe('true');
    cleanup();
    renderAppShell(fakeServer(), busySnap({ state: 'blocked', status: 'idle', clearVerdict: 'ok' }));
    expect(card().querySelector('[data-clear-wait]')).toBeNull();
    expect(clearButton().getAttribute('aria-disabled')).toBeNull();
  });

  it('turns it on for a job running only a Monitor, saying the Monitor keeps running (W262)', () => {
    renderAppShell(fakeServer(), busySnap({ state: 'done', status: 'busy', clearVerdict: 'ok', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } }));
    expect(card().querySelector('[data-clear-wait]')).toBeNull();
    expect(card().querySelector('[data-clear-keeps]')?.textContent).toBe('The job’s Monitor keeps running after /clear, and its events go to the cleared session.');
    expect(clearButton().getAttribute('aria-disabled')).toBeNull();
  });

  it('turns it off, saying pitwall can’t confirm, when the snapshot has no verdict', () => {
    renderAppShell(fakeServer(), busySnap({ state: 'done', status: 'idle', clearVerdict: undefined }));
    expect(card().querySelector('[data-clear-wait]')?.textContent).toMatch(/^pitwall can’t confirm/);
    expect(clearButton().getAttribute('aria-disabled')).toBe('true');
  });

  it('hides the reason while a click is clearing the job, as its own /clear changes its state (W232’s review)', async () => {
    const server = fakeServer();
    let finish: () => void = () => {};
    const held = vi.fn<FetchLike>(async (url, init) => {
      if (init.method === 'POST' && url === clearAndContinuePath(ASKER_ID)) await new Promise<void>((resolve) => (finish = resolve));
      return server.fetch(url, init);
    });
    const { rerender } = renderAppShell({ ...server, fetch: held }, busySnap({ state: 'done', status: 'idle', clearVerdict: 'ok' }));
    fireEvent.click(clearButton());
    await waitFor(() => expect(held.mock.calls.some(([url]) => url === clearAndContinuePath(ASKER_ID))).toBe(true));
    rerender(busySnap({ state: 'working', status: 'busy', clearVerdict: 'working' }));
    within(card()).getByRole('button', { name: /Clearing/ });
    expect(card().querySelector('[data-clear-wait]')).toBeNull();
    finish();
  });
});

describe('a hand-off written by hand, from the recap (W210)', () => {
  const RECAP_PROMPT = 'Read /Users/example/code/demo-app/NOW.md';
  const fromRecap = (): SpinOff => ({ kind: 'proposal', key: KEY, folder: DEMO, prompt: RECAP_PROMPT, source: 'recap' });

  it('shows the session as Handed off, not Done, and its card says it handed off to free up context', () => {
    const made = asker('background', fromRecap());
    expect(statusBadge(made)).toEqual({ status: 'handed-off', label: 'Handed off', look: 'subtle-warning' });
    // Without the hand-off, a running job with no recap that has read its last reply is Turn ended (W249), not Done.
    expect(statusBadge({ ...made, spinOff: undefined })).toMatchObject({ status: 'turn-ended', label: 'Turn ended' });
    expect(statusBadge({ ...made, state: 'failed' })).toMatchObject({ status: 'failed' });
    expect(statusBadge({ ...made, state: 'stopped' })).toMatchObject({ status: 'stopped' });
    expect(statusBadge({ ...made, ended: true })).toMatchObject({ status: 'ended' });
    // A block that starts with its own Continues line is Handed off too; another session's, or a plain spin-off, is not.
    expect(statusBadge(asker('background', proposal(HANDOFF))).status).toBe('handed-off');
    expect(statusBadge(asker('background', proposal('Fix the flaky export test.'))).status).toBe('turn-ended');
    renderAppShell(fakeServer(), snap('background', fromRecap()));
    expect(card().querySelector('h4')?.textContent).toBe(continuationTitle('export-work'));
  });

  it('offers Clear and continue with the prompt shown whole, and sends only the key', async () => {
    const server = fakeServer();
    renderAppShell(server, snap('background', fromRecap()));
    expect(buttons()).toEqual(expect.arrayContaining(['Clear and continue', 'Start new session…']));
    expect(card().querySelector('.approval-text')?.textContent).toBe(RECAP_PROMPT);
    fireEvent.click(within(card()).getByRole('button', { name: 'Clear and continue' }));
    await waitFor(() => expect(cards()).toEqual([]));
    expect(server.posts().filter((post) => post.url !== spinOffSettlePath(ASKER_ID))).toEqual([{ url: clearAndContinuePath(ASKER_ID), body: { key: KEY } }]);
  });

  it('for an interactive session offers Start new session… only beside End session…, and a trailing backslash gets no Clear and continue', () => {
    renderAppShell(fakeServer(), snap('interactive', fromRecap()));
    expect(buttons()).toEqual(expect.arrayContaining(['Start new session…', 'End session…']));
    expect(buttons()).not.toContain('Clear and continue');
    cleanup();
    renderAppShell(fakeServer(), snap('background', { kind: 'proposal', key: KEY, folder: DEMO, prompt: `${RECAP_PROMPT}\\`, source: 'recap' }));
    expect(buttons()).not.toContain('Clear and continue');
  });

  it('Start new session… tells the server it continues the old one', async () => {
    const server = fakeServer();
    renderAppShell(server, snap('background', fromRecap()));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start new session…' }));
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(server.posts().some((post) => post.url === continuedPath(ASKER_ID))).toBe(true));
  });
});

// W238: a job pinned to a worktree would stay there after /clear, so its hand-off's card offers to carry on in a
// new session in the folder the job started in, says so, and names the new session once it has started.
describe('a hand-off’s card on a job pinned to a worktree (W238)', () => {
  const START = `${ROOT}/start`;
  const pinned = (): IndexSnapshot => {
    const asking = { ...asker('background', proposal(HANDOFF)), worktreePin: { path: `${DEMO}/.claude/worktrees/docs-fix`, startedIn: START } };
    return snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [asking] })], { roots: [ROOT] });
  };
  const STARTED = { shortId: 'cc238', name: 'next-item', cwd: START } as const;

  it('offers Continue in a new session, and says where it starts and that the job is left as it is', () => {
    const server = fakeServer();
    renderAppShell(server, pinned());
    expect(buttons()).toEqual(expect.arrayContaining(['Continue in a new session', 'Start new session…']));
    expect(buttons()).not.toContain('Clear and continue');
    expect(card().querySelector('.approval-title')?.textContent).toBe(handoffTitle('export-work'));
    const note = card().querySelector('[data-pinned-note]')?.textContent;
    expect(note).toBe(pinnedContinueNote({ worktreePin: { path: `${DEMO}/.claude/worktrees/docs-fix`, startedIn: START } }));
    expect(note).toContain(`pinned to worktree docs-fix`);
    expect(note).toContain(`starts a new background session in ${shortenHome(START)}, where the job started`);
    expect(card().textContent).not.toContain(SPIN_OFF_FOLDER_NOTE);
    expect(server.posts()).toEqual([]);
  });

  it('on a click, posts the key only, and the toast names the new session and its folder', async () => {
    const server = fakeServer([200, { ok: true, started: STARTED }]);
    renderAppShell(server, pinned());
    await act(async () => {
      fireEvent.click(within(card()).getByRole('button', { name: 'Continue in a new session' }));
    });
    await waitFor(() => expect(toastMessages()).toContain(startedInFolderText('export-work', STARTED)));
    expect(server.posts().filter((post) => post.url === clearAndContinuePath(ASKER_ID))).toEqual([{ url: clearAndContinuePath(ASKER_ID), body: { key: KEY } }]);
    // Nothing else starts a session: no spawn from the page.
    expect(server.posts().some((post) => post.url === SPAWN_PATH)).toBe(false);
    expect(startedInFolderText('export-work', STARTED)).toBe(`Started next-item in ${shortenHome(START)}, continuing export-work. export-work is left as it was.`);
  });

  it('says the server’s reason when it refuses', async () => {
    renderAppShell(fakeServer([409, { ok: false, error: 'pitwall won’t start a session where this job started: it doesn’t exist.' }]), pinned());
    await act(async () => {
      fireEvent.click(within(card()).getByRole('button', { name: 'Continue in a new session' }));
    });
    await waitFor(() => expect(card().querySelector('[role="alert"]')?.textContent).toContain('it doesn’t exist.'));
  });
});
