// Spin-off proposals in Needs you (W163; spinOff.ts, SpinOffCards.tsx): a card for each proposal,
// naming the session that asked, with its folder, name and whole prompt; counted in Needs you and the
// page title; Start checks it with the server and opens New session filled in; Dismiss and starting it
// take the card away. Made-up sessions and a fake server only: nothing here reaches a session.

import { roleLeadGone } from '../leads.js';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { leadBriefPath, leadPath, SPAWN_PATH, spinOffPath, spinOffSettlePath, workerStartedPath, type IndexSnapshot, type SessionSummary, type SpinOff } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { AttachContext, type AttachEnv } from '../attach.js';
import { shortenHome } from '../format.js';
import type { StorageSource } from '../groupState.js';
import { memoryNavigation } from '../selection.js';
import { LEAD_WAIT_MS, leadNotShownText, spinOffTitle } from '../spinOff.js';
import { fakeSockets, group, NOW, session, snapshot } from '../test/fixtures.js';
import { toastMessages } from '../test/toasts.js';
import { AppShell, startedText } from './AppShell.js';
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
const DOCS = `${ROOT}/docs-site`;
const KEY = '0123456789abcdef';
const PROMPT = 'Tidy the made-up README.\n\nKeep the install steps as they are.';
const PROPOSAL: SpinOff = { kind: 'proposal', key: KEY, folder: DOCS, name: 'tidy-readme', prompt: PROMPT };
const ASKER_ID = '00000000-0000-4000-8000-000000163001';
const OTHER_LEAD_ID = '00000000-0000-4000-8000-000000163099';
const STARTED = { shortId: 'so163', name: 'tidy-readme' } as const;

const asker = (spinOff: SpinOff | null): SessionSummary => session({ sessionId: ASKER_ID, name: 'export-work', cwd: DEMO, ...(spinOff === null ? {} : { spinOff }) });

/** The session that asked, with `spinOff`, PROPOSAL by default, or none with null. */
const snap = (spinOff: SpinOff | null = PROPOSAL): IndexSnapshot => snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [asker(spinOff)] })], { roots: [ROOT] });

interface Server {
  fetch: ReturnType<typeof vi.fn<FetchLike>>;
  posts: () => { url: string; body: unknown }[];
}

/** A fake pitwall: the check answers `check`, spawn starts STARTED, GETs a page of nothing. */
function fakeServer(check: [number, unknown] = [200, { ok: true, cwd: DOCS, name: 'tidy-readme', prompt: PROMPT }]): Server {
  const brief = { ok: true, leadId: ASKER_ID, leadName: 'export-work', text: 'Your lead is the session named "export-work".' };
  const posts: { url: string; body: unknown }[] = [];
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    if (init.method === 'POST') {
      posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (url === spinOffPath(ASKER_ID)) return new Response(JSON.stringify(check[1]), { status: check[0] });
      if (url === SPAWN_PATH) return new Response(JSON.stringify({ ok: true, ...STARTED }), { status: 201 });
      if (url.includes('/spin-off/settle')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify({ ok: false, error: 'not in this test' }), { status: 409 });
    }
    if (url === leadBriefPath(ASKER_ID)) return new Response(JSON.stringify(brief), { status: 200 });
    if (url === leadBriefPath(OTHER_LEAD_ID)) return new Response(JSON.stringify({ ok: true, leadId: OTHER_LEAD_ID, leadName: 'other-lead', text: 'Your lead is the session named "other-lead".' }), { status: 200 });
    return new Response(JSON.stringify({ sessionId: 'x', entries: [] }), { status: 200 });
  });
  return { fetch, posts: () => posts };
}

function memory(): StorageSource & { values: Map<string, string> } {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  return Object.assign(() => storage, { values });
}

function renderAppShell(server: Server = fakeServer(), first: IndexSnapshot = snap(), storage = memory(), search = '?view=needs-you') {
  const api = createApiClient({ apiKey: 'k'.repeat(43), fetch: server.fetch });
  const navigation = memoryNavigation(search);
  const attach: AttachEnv = { token: 'pitwall-test-token-0123456789abcdefghijklmnop', createSocket: fakeSockets().factory, host: '127.0.0.1:4517' };
  const ui = (s: IndexSnapshot) => (
    <ApiContext.Provider value={api}>
      <AttachContext.Provider value={attach}>
        <AppShell view={{ state: 'live', snapshot: s }} navigation={navigation} storage={storage} />
      </AttachContext.Provider>
    </ApiContext.Provider>
  );
  const result = render(ui(first));
  return {
    ...result,
    storage,
    update: async (s: IndexSnapshot) => {
      result.rerender(ui(s));
      await settle();
    },
  };
}

const settle = () => act(async () => {});
const cards = () => [...document.querySelectorAll<HTMLElement>('li.spin-off-card')];
const card = () => cards()[0]!;
const needsYouItem = () => [...document.querySelectorAll<HTMLAnchorElement>('a[data-repo-item]')].find((link) => link.querySelector('.repo-item-label')?.textContent === 'Needs you')!;
const dialog = () => screen.getByRole('dialog', { name: 'New session' });
const field = (name: 'Name' | 'First prompt') => within(dialog()).getByRole('textbox', { name: name === 'Name' ? /^Name/ : name }) as HTMLInputElement | HTMLTextAreaElement;
const directory = () => within(dialog()).getByRole('combobox', { name: 'Directory' }) as HTMLInputElement;
const dialogText = () => screen.queryByRole('dialog', { name: 'New session' })?.textContent ?? '';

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

describe('a spin-off proposal in Needs you', () => {
  it('is a card naming the session that asked, with the folder, the name and the whole prompt', () => {
    renderAppShell();
    const region = screen.getByRole('region', { name: /Proposed sessions/ });
    expect(within(region).getByRole('heading', { level: 4 }).textContent).toBe(spinOffTitle('export-work'));
    expect(card().querySelector('.approval-where')?.textContent).toBe(`In ${DOCS}, named tidy-readme.`);
    // The prompt as text, line breaks and all, never as markdown.
    expect(card().querySelector('.approval-text')?.textContent).toBe(PROMPT);
    expect(within(card()).getByRole('button', { name: 'Start…' })).toBeTruthy();
  });

  it('counts in Needs you and the page title, though the session itself doesn’t need you', () => {
    renderAppShell();
    expect(needsYouItem().textContent).toBe('Needs you1 needs you');
    expect(document.title).toMatch(/^\(1\) pitwall/);
    // No row needs you: Needs you says nothing else does.
    expect(screen.getByText('Nothing else needs you right now')).toBeTruthy();
  });

  it('draws a character that doesn’t show as itself as its code', () => {
    renderAppShell(fakeServer(), snap({ ...PROPOSAL, prompt: 'Tidy it.' }));
    expect(card().querySelector('.approval-hidden')?.textContent).toBe('U+00A0');
  });

  it('Start checks it with the server, then opens New session filled in with what it checked', async () => {
    const server = fakeServer();
    renderAppShell(server);
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(server.posts()).toEqual([{ url: spinOffPath(ASKER_ID), body: { key: KEY } }]);
    expect(directory().value).toBe(shortenHome(DOCS));
    expect(field('Name').value).toBe('tidy-readme');
    expect(field('First prompt').value).toBe(PROMPT);
    expect(dialog().textContent).toContain('as export-work proposed');
  });

  it('starts nothing until New session’s own Start session, then its card goes', async () => {
    const server = fakeServer();
    renderAppShell(server);
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(server.posts().some((post) => post.url === SPAWN_PATH)).toBe(false);
    fireEvent.change(field('First prompt'), { target: { value: 'Tidy the made-up README, my way.' } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)).toEqual({ url: SPAWN_PATH, body: { cwd: DOCS, name: 'tidy-readme', prompt: 'Tidy the made-up README, my way.' } });
    expect(toastMessages()).toContain(startedText(STARTED.name));
    expect(cards()).toEqual([]);
    // The server keeps the start (W212), not the browser.
    await waitFor(() => expect(server.posts().find((post) => post.url === spinOffSettlePath(ASKER_ID))).toEqual({ url: spinOffSettlePath(ASKER_ID), body: { key: KEY, how: 'started' } }));
  });

  it('leaves the card when New session is closed without starting', async () => {
    renderAppShell();
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
    expect(cards()).toHaveLength(1);
  });

  it('says why when the server refuses it, and opens nothing', async () => {
    renderAppShell(fakeServer([409, { ok: false, error: 'The directory isn’t under one of your roots.' }]));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(within(card()).queryByRole('alert')).not.toBeNull());
    expect(within(card()).getByRole('alert').textContent).toBe('The directory isn’t under one of your roots.');
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
  });

  it('Dismiss takes it away and out of the count, until the session proposes something else', async () => {
    const { update } = renderAppShell();
    fireEvent.click(within(card()).getByRole('button', { name: 'Dismiss' }));
    expect(cards()).toEqual([]);
    expect(needsYouItem().textContent).toBe('Needs you');
    await update(snap());
    expect(cards()).toEqual([]);
    await update(snap({ ...PROPOSAL, key: 'fedcba9876543210', prompt: 'Something else.' }));
    expect(cards()).toHaveLength(1);
  });

  it('goes when the session’s newer turn proposes nothing', async () => {
    const { update } = renderAppShell();
    expect(cards()).toHaveLength(1);
    await update(snap(null));
    expect(cards()).toEqual([]);
    expect(screen.queryByRole('region', { name: /Proposed sessions/ })).toBeNull();
  });

  it('says why pitwall won’t show one it couldn’t read, with no Start', () => {
    renderAppShell(fakeServer(), snap({ kind: 'unreadable', key: KEY, problem: 'The block names no folder.' }));
    expect(card().textContent).toContain('The block names no folder.');
    expect(within(card()).queryByRole('button', { name: 'Start…' })).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });

  it('Open session opens the session that asked', () => {
    renderAppShell();
    fireEvent.click(within(card()).getByRole('button', { name: 'Open session' }));
    expect(document.getElementById('session-view') ?? screen.getByRole('heading', { name: /export-work/, level: 2 })).toBeTruthy();
  });
});

// W218 piece 3: a block's `reports-back: yes` makes the started session a worker of the session that proposed it.
describe('a spin-off proposal for a folder under another root (W256)', () => {
  // Two roots, so the header has a tab for each (W38). The session that asked is under ROOT, and its block
  // names a folder under OTHER. New session takes the folder's root, not the open tab's: W38's rule is about
  // where a session is listed, and the server's spawn check takes a folder under any root.
  const OTHER = '/Users/example/oss';
  const BLOG = `${OTHER}/blog`;
  const crossRoot = (): IndexSnapshot =>
    snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [asker({ ...PROPOSAL, folder: BLOG })] })], { roots: [ROOT, OTHER] });

  it('opens New session in that folder from the open root tab, and Start session starts it there', async () => {
    const server = fakeServer([200, { ok: true, cwd: BLOG, name: 'tidy-readme', prompt: PROMPT }]);
    renderAppShell(server, crossRoot(), memory(), `?view=needs-you&root=${encodeURIComponent(ROOT)}`);
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(directory().value).toBe(shortenHome(BLOG));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(dialogText()).not.toContain('Use a directory under');
    expect(server.posts().find((post) => post.url === SPAWN_PATH)).toEqual({ url: SPAWN_PATH, body: { cwd: BLOG, name: 'tidy-readme', prompt: PROMPT } });
  });
});

describe('a spin-off proposal that reports back', () => {
  const WORKER: SpinOff = { ...PROPOSAL, reportsBack: true };
  const CHECKED: [number, unknown] = [200, { ok: true, cwd: DOCS, name: 'tidy-readme', prompt: PROMPT, reportsBack: true }];
  const leadSnap = (lead: boolean) =>
    snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [{ ...asker(WORKER), ...(lead ? { lead: { workers: [], marked: true as const, trusted: true as const } } : {}) }] })], { roots: [ROOT] });

  it('says "Worker: reports to <lead> when done" when its session is a lead you set', () => {
    renderAppShell(fakeServer(CHECKED), leadSnap(true));
    expect(card().querySelector('[data-worker-note]')?.getAttribute('data-worker-note')).toBe('worker');
    expect(card().querySelector('[data-worker-note]')?.textContent).toBe('Worker: reports to export-work when done.');
  });

  it('says why a session that isn’t a lead gets a plain session, and shows no note on a plain proposal', () => {
    const { unmount } = renderAppShell(fakeServer(CHECKED), leadSnap(false));
    expect(card().querySelector('[data-worker-note]')?.getAttribute('data-worker-note')).toBe('not-a-lead');
    expect(card().querySelector('[data-worker-note]')?.textContent).toContain('isn’t a lead you set');
    unmount();
    renderAppShell();
    expect(card().querySelector('[data-worker-note]')).toBeNull();
  });

  it('Start opens Start a worker… for the proposing session, which the spawn names as the lead, and links the worker', async () => {
    const server = fakeServer(CHECKED);
    renderAppShell(server, leadSnap(true));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    await waitFor(() => expect(dialog().querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(dialog().querySelector('[data-worker-rule]')?.textContent).toContain('sub-agent');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toEqual({ cwd: DOCS, name: 'tidy-readme', prompt: PROMPT, lead: ASKER_ID, leadName: 'export-work' });
    await waitFor(() => expect(server.posts().find((post) => post.url === workerStartedPath(ASKER_ID))?.body).toEqual({ shortId: STARTED.shortId }));
  });

  it('links the worker to the lead picked in Reports to when it isn’t the one that proposed it (W261 review)', async () => {
    const server = fakeServer(CHECKED);
    const trusted = { lead: { workers: [], marked: true as const, trusted: true as const } };
    const other = session({ sessionId: OTHER_LEAD_ID, name: 'other-lead', cwd: DOCS, ...trusted });
    renderAppShell(server, snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [{ ...asker(WORKER), ...trusted }, other] })], { roots: [ROOT] }));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    fireEvent.change(within(dialog()).getByLabelText('Reports to'), { target: { value: OTHER_LEAD_ID } });
    await waitFor(() => expect(dialog().querySelector('[data-worker-brief="ok"]')?.textContent).toContain('other-lead'));
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toMatchObject({ lead: OTHER_LEAD_ID, leadName: 'other-lead' });
    await waitFor(() => expect(server.posts().find((post) => post.url === workerStartedPath(OTHER_LEAD_ID))?.body).toEqual({ shortId: STARTED.shortId }));
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });

  const snapOf = (extra: Partial<SessionSummary>, spinOff: SpinOff = WORKER) =>
    snapshot([group({ key: DEMO, label: 'demo-app', root: ROOT, sessions: [{ ...asker(spinOff), ...extra }] })], { roots: [ROOT] });

  it('says a worker can’t have workers, on the card and in the plain dialog, and links nothing', async () => {
    const server = fakeServer(CHECKED);
    renderAppShell(server, snapOf({ workerOf: { lead: '00000000-0000-4000-8000-000000163002', how: 'started' } }));
    expect(card().querySelector('[data-worker-note]')?.getAttribute('data-worker-note')).toBe('is-a-worker');
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(dialog().textContent).toContain('is a worker, so it can’t have workers');
    expect(dialog().querySelector('[data-worker-rule]')).toBeNull();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toEqual({ cwd: DOCS, name: 'tidy-readme', prompt: PROMPT });
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });

  it('says Confirm as lead, not Make lead, for a session shown as a lead that you haven’t confirmed (the security review’s F3)', async () => {
    renderAppShell(fakeServer(CHECKED), snapOf({ lead: { workers: [], marked: false } as unknown as SessionSummary['lead'] }));
    const note = card().querySelector('[data-worker-note]');
    expect(note?.getAttribute('data-worker-note')).toBe('unconfirmed-lead');
    expect(note?.textContent).toContain('Confirm as lead');
    expect(note?.textContent).not.toContain('Make lead');
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(dialog().textContent).toContain('Confirm as lead');
    expect(dialog().textContent).not.toContain('Make lead');
  });

  it('fixes the choice at the click: a lead unmarked while the dialog is open keeps it, with what was typed, and Start refuses (the security review’s F2, W261)', async () => {
    const server = fakeServer(CHECKED);
    const view = renderAppShell(server, leadSnap(true));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(dialog().querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    fireEvent.change(field('First prompt'), { target: { value: 'Typed after the click.' } });
    await view.update(leadSnap(false));
    expect(dialog().querySelector('[data-worker-brief="ok"]')).not.toBeNull();
    expect(field('First prompt').value).toBe('Typed after the click.');
    expect(dialog().querySelector('[data-session-role="worker"]')).not.toBeNull();
    // W261: a lead that isn't one you set any more refuses at Start, by name, and nothing starts or links.
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(within(dialog()).getByRole('alert').textContent).toBe(roleLeadGone('export-work')));
    expect(server.posts().some((post) => post.url === SPAWN_PATH)).toBe(false);
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });

  it('links no worker when the spawn carried no lead, as when pitwall had no paragraph to show', async () => {
    const server = fakeServer(CHECKED);
    const base = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (url, init) =>
      url === leadBriefPath(ASKER_ID) ? new Response(JSON.stringify({ ok: false, error: 'Another running session is also named export-work.' }), { status: 409 }) : base(url, init));
    renderAppShell(server, leadSnap(true));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(dialog().querySelector('[data-worker-brief="refused"]')).not.toBeNull());
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toEqual({ cwd: DOCS, name: 'tidy-readme', prompt: PROMPT });
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });

  it('shows no worker note for a hand-off that says reports-back: yes, and Start begins a plain session', async () => {
    const handoff: SpinOff = { ...WORKER, prompt: `Continues session ${ASKER_ID}.\n\nRead NOW.md` };
    const server = fakeServer([200, { ok: true, cwd: DOCS, name: 'tidy-readme', prompt: `Continues session ${ASKER_ID}.\n\nRead NOW.md`, reportsBack: true }]);
    renderAppShell(server, snapOf({ lead: { workers: [], marked: true, trusted: true } as SessionSummary['lead'] }, handoff));
    expect(card().querySelector('[data-worker-note]')).toBeNull();
    fireEvent.click(within(card()).getByRole('button', { name: 'Start new session…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(dialog().querySelector('[data-worker-rule]')).toBeNull();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).not.toHaveProperty('lead');
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });

  // W239: a proposer that isn't a lead you set gets Make lead and start worker…, beside Start.
  /** `server` with the lead route answering `answer`. */
  const withLeadRoute = (server: Server, answer: [number, unknown] = [200, { ok: true }]) => {
    const base = server.fetch.getMockImplementation()!;
    server.fetch.mockImplementation(async (url, init) => {
      // The base records every POST, then answers this route's own way.
      const response = await base(url, init);
      return url === leadPath(ASKER_ID) && init.method === 'POST' ? new Response(JSON.stringify(answer[1]), { status: answer[0] }) : response;
    });
    return server;
  };
  const leadButton = () => within(card()).queryByRole('button', { name: /and start worker…$/ });

  it('offers Make lead and start worker… for a proposer that isn’t a lead: the mark is posted, then Start a worker… opens with Worker of it, and the worker is linked (W239)', async () => {
    const server = withLeadRoute(fakeServer(CHECKED));
    const view = renderAppShell(server, leadSnap(false));
    const note = card().querySelector('[data-worker-note]');
    expect(note?.getAttribute('data-worker-note')).toBe('not-a-lead');
    expect(note?.textContent).toContain('Choose Make lead and start worker… to make it one');
    expect(leadButton()?.textContent).toBe('Make lead and start worker…');
    expect(within(card()).getByRole('button', { name: 'Start…' })).not.toBeNull();
    fireEvent.click(leadButton()!);
    await waitFor(() => expect(server.posts().find((post) => post.url === leadPath(ASKER_ID))?.body).toEqual({ on: true }));
    // Checked first, then marked; nothing opens until the list shows it as a lead you set.
    expect(server.posts().map((post) => post.url).slice(0, 2)).toEqual([spinOffPath(ASKER_ID), leadPath(ASKER_ID)]);
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
    await view.update(leadSnap(true));
    await waitFor(() => expect(dialog().querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(dialog().querySelector('[data-session-role="worker"]')).not.toBeNull();
    expect(dialog().querySelector('[data-worker-rule]')).not.toBeNull();
    // F2: decided once, at the click; what is typed doesn’t turn it into a plain session (the unmark case is the F2 test above).
    fireEvent.change(field('First prompt'), { target: { value: 'Typed after the click.' } });
    expect(dialog().querySelector('[data-session-role="worker"]')).not.toBeNull();
    fireEvent.change(field('First prompt'), { target: { value: PROMPT } });
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toEqual({ cwd: DOCS, name: 'tidy-readme', prompt: PROMPT, lead: ASKER_ID, leadName: 'export-work' });
    await waitFor(() => expect(server.posts().find((post) => post.url === workerStartedPath(ASKER_ID))?.body).toEqual({ shortId: STARTED.shortId }));
  });

  it('offers Confirm as lead and start worker…, not Make lead, for a session shown as a lead you haven’t confirmed (W239, F3)', async () => {
    const server = withLeadRoute(fakeServer(CHECKED));
    renderAppShell(server, snapOf({ lead: { workers: [], marked: false } as unknown as SessionSummary['lead'] }));
    expect(leadButton()?.textContent).toBe('Confirm as lead and start worker…');
    expect(card().querySelector('[data-worker-note]')?.textContent).not.toContain('Make lead');
    fireEvent.click(leadButton()!);
    await waitFor(() => expect(server.posts().find((post) => post.url === leadPath(ASKER_ID))?.body).toEqual({ on: true }));
  });

  it('offers no lead for a proposer that is itself a worker, and for a lead you set (W239)', () => {
    const { unmount } = renderAppShell(fakeServer(CHECKED), snapOf({ workerOf: { lead: '00000000-0000-4000-8000-000000163002', how: 'started' } }));
    expect(card().querySelector('[data-worker-note]')?.textContent).toContain('a worker itself');
    expect(leadButton()).toBeNull();
    unmount();
    renderAppShell(fakeServer(CHECKED), leadSnap(true));
    expect(leadButton()).toBeNull();
  });

  it('shows the server’s refusal on the card and opens nothing when the mark is refused (W239)', async () => {
    const server = withLeadRoute(fakeServer(CHECKED), [409, { ok: false, error: 'It’s a worker. Choose Not a worker first, then Make lead.' }]);
    renderAppShell(server, leadSnap(false));
    fireEvent.click(leadButton()!);
    await waitFor(() => expect(within(card()).getByRole('alert').textContent).toBe('It’s a worker. Choose Not a worker first, then Make lead.'));
    expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
    expect(server.posts().some((post) => post.url === SPAWN_PATH)).toBe(false);
  });

  it('makes no lead when the check refuses, and says so when the list never shows the mark (W239)', async () => {
    const refused = withLeadRoute(fakeServer([409, { ok: false, error: 'The folder is gone.' }]));
    const { unmount } = renderAppShell(refused, leadSnap(false));
    fireEvent.click(leadButton()!);
    await waitFor(() => expect(within(card()).getByRole('alert').textContent).toBe('The folder is gone.'));
    expect(refused.posts().some((post) => post.url === leadPath(ASKER_ID))).toBe(false);
    unmount();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const server = withLeadRoute(fakeServer(CHECKED));
      renderAppShell(server, leadSnap(false));
      fireEvent.click(leadButton()!);
      await waitFor(() => expect(server.posts().some((post) => post.url === leadPath(ASKER_ID))).toBe(true));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LEAD_WAIT_MS + 100);
      });
      await waitFor(() => expect(within(card()).getByRole('alert').textContent).toBe(leadNotShownText('export-work')));
      expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a plain session, with why, when its session isn’t a lead you set', async () => {
    const server = fakeServer(CHECKED);
    renderAppShell(server, leadSnap(false));
    fireEvent.click(within(card()).getByRole('button', { name: 'Start…' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).not.toBeNull());
    expect(dialog().textContent).toContain('isn’t a lead you set');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull());
    expect(server.posts().find((post) => post.url === SPAWN_PATH)?.body).toEqual({ cwd: DOCS, name: 'tidy-readme', prompt: PROMPT });
    expect(server.posts().some((post) => post.url === workerStartedPath(ASKER_ID))).toBe(false);
  });
});
