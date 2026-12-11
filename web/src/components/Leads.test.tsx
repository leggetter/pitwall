// Leads and workers in the page (W218, docs/design-system.md, 4: Leads and workers): a lead's row with
// "Lead", its count and its caret; its workers indented under it, one from another repo named; the caret
// closing them, with the most urgent state on the lead's row, remembered in pitwall.leads.v1 through a
// reload; the pointer in a worker's own repo group; "under <lead>" in Needs you; the session view's
// menu items, their requests and a 409's words; Report to…'s dialog; Start a worker…'s New session; and
// a worker's "worker for <lead>" header. Made-up sessions only.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { LEAD_ROLE_BRIEF, leadBriefPath, relayPath, SPAWN_PATH, workerBriefPath, workerStartedPath, type IndexSnapshot, type PullRequestList } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import type { StorageSource } from '../groupState.js';
import { BRIEF_LABEL, BRIEF_WITHOUT, CONFIRM_LEAD, ROLE_PICK_LEAD, roleLeadGone, LEADS_STORAGE_KEY, MAKE_LEAD, NOT_A_LEAD, NOT_A_WORKER, REPORT_TO, reportedLinkLabel, START_WORKER } from '../leads.js';
import { memoryNavigation } from '../selection.js';
import { createShortcutsStore, ShortcutsStoreContext } from '../shortcuts.js';
import { group, minutesAgo, NOW, pr, prLink, prList, session, snapshot } from '../test/fixtures.js';
import { toastMessages } from '../test/toasts.js';
import { AppShell } from './AppShell.js';
import { linkedText, REPORT_TO_CONFIRM, REPORT_TO_TITLE, TELL_WORKER_COPY, TELL_WORKER_NOT_NOW, TELL_WORKER_SEND, TELL_WORKER_TITLE } from './ReportToDialog.js';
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
const id = (n: number) => `00000000-0000-4000-8000-0000002181${String(n).padStart(2, '0')}`;

/** A lead in app with a worker in app and one in docs that needs you; a plain session; a lead you marked in docs. */
function snap(): IndexSnapshot {
  const lead = session({ sessionId: id(1), name: 'design', cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(2), lead: { workers: [id(2), id(3)], trusted: true } });
  const spike = session({ sessionId: id(2), name: 'spike', cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(5), workerOf: { lead: id(1), how: 'started' } });
  const fix = session({ sessionId: id(3), name: 'docs fix', cwd: `${ROOT}/docs`, status: 'waiting', waitingFor: 'permission prompt', lastActivityAt: minutesAgo(1), workerOf: { lead: id(1), how: 'reported' } });
  const notes = session({ sessionId: id(4), name: 'notes', cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(3) });
  const marked = session({ sessionId: id(5), name: 'planner', cwd: `${ROOT}/docs`, lastActivityAt: minutesAgo(4), lead: { workers: [], marked: true, trusted: true } });
  return snapshot([
    group({ key: `${ROOT}/app`, label: 'app', sessions: [lead, spike, notes] }),
    group({ key: `${ROOT}/docs`, label: 'docs', sessions: [fix, marked] }),
  ]);
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeServer(answer: { status: number; body: unknown } = { status: 200, body: { ok: true } }) {
  return vi.fn<FetchLike>(async (_url, init) => (init.method === 'POST' ? json(answer.status, answer.body) : json(200, { entries: [] })));
}

const posts = (fetch: { mock: { calls: Parameters<FetchLike>[] } }) => fetch.mock.calls.filter(([, init]) => init.method === 'POST').map(([url, init]) => [url, JSON.parse(String(init.body))]);

function memory(initial: Record<string, string> = {}) {
  const items = new Map<string, string>(Object.entries(initial));
  const source: StorageSource = () => ({ getItem: (name) => items.get(name) ?? null, setItem: (name, value) => void items.set(name, value) });
  return { items, source };
}

function renderAppShell(search: string, options: { fetch?: Mock<FetchLike>; storage?: ReturnType<typeof memory>; snapshot?: IndexSnapshot; prs?: PullRequestList } = {}) {
  const fetch = options.fetch ?? fakeServer();
  const store = options.storage ?? memory();
  const api = createApiClient({ apiKey: 'pitwall-test-key', fetch });
  const shortcuts = createShortcutsStore({ storage: memory().source, events: { addEventListener: () => {} } });
  const navigation = memoryNavigation(search);
  const tree = (current: IndexSnapshot) => (
    <ApiContext.Provider value={api}>
      <ShortcutsStoreContext.Provider value={shortcuts}>
        <AppShell view={{ state: 'live', snapshot: current, ...(options.prs ? { prs: options.prs } : {}) }} navigation={navigation} storage={store.source} />
      </ShortcutsStoreContext.Provider>
    </ApiContext.Provider>
  );
  const result = render(tree(options.snapshot ?? snap()));
  /** A new snapshot, as the server's next one. */
  const update = async (next: IndexSnapshot) => {
    result.rerender(tree(next));
    await settle();
  };
  return { ...result, fetch, store, update };
}

const settle = () => act(async () => {});
const main = () => screen.getByRole('main');
const row = (name: string) => within(main()).getByRole('button', { name }).closest('li.session') as HTMLElement;
const caret = (name: string) => within(main()).getByRole('button', { name: `Workers of ${name}` });
const workersList = () => main().querySelector<HTMLElement>('ul.lead-workers');
const view = () => document.getElementById('session-view') ?? undefined;
const menuLabels = () => {
  fireEvent.click(within(view()!).getByRole('button', { name: 'Session actions' }));
  const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  return labels;
};
const choose = (label: string) => {
  fireEvent.click(within(view()!).getByRole('button', { name: 'Session actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: label }));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

describe('the list', () => {
  it("shows a lead's row with Lead and its count, and its workers under it, the one from docs named", async () => {
    renderAppShell(`?repo=${ROOT}/app`);
    await settle();
    const lead = row('design');
    expect(lead.querySelector('.session-lead-badge')?.textContent).toBe('Lead');
    expect(lead.querySelector('.session-lead-workers')?.textContent).toBe('2 workers');
    expect(caret('design').getAttribute('aria-expanded')).toBe('true');
    expect(caret('design').getAttribute('aria-controls')).toBe(workersList()?.id);
    const workers = within(workersList()!).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(workers).toEqual(['spike', 'docs fix']);
    expect(row('docs fix').querySelector('.session-group')?.textContent).toBe('docs');
    expect(row('spike').querySelector('.session-group')).toBeNull();
    // Not also a row of its own.
    expect(within(main()).getAllByRole('button', { name: 'spike' })).toHaveLength(1);
  });

  it('closes and opens the workers from the caret, says what needs you while closed, and remembers it through a reload', async () => {
    const storage = memory();
    const first = renderAppShell(`?repo=${ROOT}/app`, { storage });
    await settle();
    fireEvent.click(caret('design'));
    expect(caret('design').getAttribute('aria-expanded')).toBe('false');
    expect(workersList()?.hidden).toBe(true);
    expect(row('design').querySelector('.session-lead-workers')?.textContent).toBe('2 workers, 1 needs you');
    expect(JSON.parse(storage.items.get(LEADS_STORAGE_KEY) ?? '{}')).toEqual({ v: 1, closed: [id(1)] });
    first.unmount();
    renderAppShell(`?repo=${ROOT}/app`, { storage });
    await settle();
    expect(caret('design').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(caret('design'));
    expect(workersList()?.hidden).toBe(false);
    expect(JSON.parse(storage.items.get(LEADS_STORAGE_KEY) ?? '{}')).toEqual({ v: 1, closed: [] });
  });

  it('renders every lead open when storage throws', async () => {
    const throwing = memory();
    throwing.source = () => {
      throw new Error('blocked');
    };
    renderAppShell(`?repo=${ROOT}/app`, { storage: throwing });
    await settle();
    expect(caret('design').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(caret('design'));
    expect(caret('design').getAttribute('aria-expanded')).toBe('false');
  });

  it("leaves a pointer in the worker's own repo group, and a lead you marked says No workers, with no caret", async () => {
    renderAppShell(`?repo=${ROOT}/docs`);
    await settle();
    const pointer = main().querySelector('[data-lead-pointer]');
    expect(pointer?.textContent).toBe('docs fix↳ under design (app)');
    expect(row('planner').querySelector('.session-lead-workers')?.textContent).toBe('No workers');
    expect(within(main()).queryByRole('button', { name: 'Workers of planner' })).toBeNull();
  });

  it("keeps a finished lead in its repo's current rows when its finished worker in another repo owns an open PR (the fix check's N1)", async () => {
    const open = pr({ number: 21, repoLabel: 'example/docs' });
    const lead = session({ sessionId: id(1), name: 'design', cwd: `${ROOT}/app`, finished: true, alive: false, lastActivityAt: minutesAgo(20), lead: { workers: [id(3)] } });
    const fix = session({ sessionId: id(3), name: 'docs fix', cwd: `${ROOT}/docs`, finished: true, alive: false, lastActivityAt: minutesAgo(10), workerOf: { lead: id(1), how: 'reported' }, prLinks: [prLink('opened', open, 10)] });
    const notes = session({ sessionId: id(4), name: 'notes', cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(3) });
    const s = snapshot([group({ key: `${ROOT}/app`, label: 'app', sessions: [lead, notes] }), group({ key: `${ROOT}/docs`, label: 'docs', sessions: [fix] })]);
    renderAppShell(`?repo=${ROOT}/app`, { snapshot: s, prs: prList([open]) });
    await settle();
    // Not folded into the collapsed Finished section: the lead and its worker are rows you can see.
    expect(row('design').closest('[hidden]')).toBeNull();
    expect(within(workersList()!).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['docs fix']);
    expect(main().querySelector('.finished-toggle')).toBeNull();
  });

  it('says which lead a worker is under in Needs you', async () => {
    renderAppShell('?view=needs-you');
    await settle();
    expect(row('docs fix').querySelector('.session-group')?.textContent).toBe('docs · under design');
    expect(main().querySelector('[data-lead-pointer]')).toBeNull();
  });

  it('has no pointers in All sessions', async () => {
    renderAppShell('?view=all');
    await settle();
    expect(main().querySelector('[data-lead-pointer]')).toBeNull();
    expect(within(workersList()!).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['spike', 'docs fix']);
  });
});

describe('the session view', () => {
  it("says which lead a worker works for, a link to the lead's view", async () => {
    renderAppShell(`?repo=${ROOT}/app&session=${id(2)}`);
    await settle();
    const line = view()!.querySelector('[data-worker-for]');
    expect(line?.textContent).toBe('worker for design');
    fireEvent.click(within(line as HTMLElement).getByRole('button', { name: 'design' }));
    await settle();
    expect(view()?.querySelector('.session-view-name')?.textContent).toBe('design');
  });

  it('offers each kind of session its items', async () => {
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`);
    await settle();
    expect(menuLabels()).toEqual(expect.arrayContaining([START_WORKER, NOT_A_LEAD]));
    expect(menuLabels()).not.toContain(MAKE_LEAD);
  });

  it('Make lead posts { on: true } and says so; Not a worker posts { lead: null }', async () => {
    const { fetch } = renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`);
    await settle();
    expect(menuLabels()).toEqual(expect.arrayContaining([MAKE_LEAD, REPORT_TO]));
    choose(MAKE_LEAD);
    await settle();
    expect(posts(fetch)).toEqual([[`/api/sessions/${id(4)}/lead`, { on: true }]]);
    expect(toastMessages()).toContain('notes is a lead.');
  });

  it("shows a 409's error as it is", async () => {
    const fetch = fakeServer({ status: 409, body: { ok: false, error: 'It’s a lead itself. Choose Not a lead on it first.' } });
    renderAppShell(`?repo=${ROOT}/app&session=${id(2)}`, { fetch });
    await settle();
    choose(NOT_A_WORKER);
    await settle();
    expect(posts(fetch)).toEqual([[`/api/sessions/${id(2)}/worker`, { lead: null }]]);
    expect(toastMessages()).toContain('It’s a lead itself. Choose Not a lead on it first.');
  });

  it('Report to… lists the leads in a radio group and posts the one picked; a refusal shows in the dialog', async () => {
    const fetch = fakeServer({ status: 409, body: { ok: false, error: 'That lead isn’t in pitwall’s list.' } });
    renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`, { fetch });
    await settle();
    choose(REPORT_TO);
    await settle();
    const dialog = screen.getByRole('dialog', { name: REPORT_TO_TITLE });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios.map((radio) => radio.closest('.radio-option')?.querySelector('label')?.textContent)).toEqual(['design', 'planner']);
    fireEvent.click(radios[1]!);
    fireEvent.click(within(dialog).getByRole('button', { name: REPORT_TO_CONFIRM }));
    await settle();
    expect(posts(fetch)).toEqual([[`/api/sessions/${id(4)}/worker`, { lead: id(5) }]]);
    expect(within(dialog).getByRole('alert').textContent).toBe('That lead isn’t in pitwall’s list.');
  });

  it('Start a worker… opens New session for the lead', async () => {
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`);
    await settle();
    choose(START_WORKER);
    await settle();
    const dialog = screen.getByRole('dialog', { name: 'New session' });
    expect(dialog.textContent).toContain('For: design');
  });

  it("starting it tells the server which job is the lead's worker", async () => {
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      if (init.method !== 'POST') return json(200, { entries: [] });
      if (url === SPAWN_PATH) return json(201, { ok: true, shortId: 'a1b2c3d4', name: 'helper' });
      return json(200, { ok: true });
    });
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: 'A made-up task for the worker' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(posts(fetch).some(([url]) => url === workerStartedPath(id(1)))).toBe(true));
    expect(posts(fetch).find(([url]) => url === workerStartedPath(id(1)))).toEqual([workerStartedPath(id(1)), { shortId: 'a1b2c3d4' }]);
  });
});

// W218 piece 2: the paragraph a worker is given about its lead, and its reports. Made-up text only.
const BRIEF = 'A made-up paragraph: you work for the lead named design. Report to it with SendMessage.';
type Answer = { status: number; body: unknown };
const briefOk: Answer = { status: 200, body: { ok: true, leadId: id(1), leadName: 'design', text: BRIEF } };

/** A server that answers the two paragraph GETs, the relay and the spawn, and { ok: true } to other POSTs. */
function briefServer(answers: { brief?: Answer; relay?: Answer; post?: Answer } = {}) {
  return vi.fn<FetchLike>(async (url, init) => {
    const brief = answers.brief ?? briefOk;
    if (init.method !== 'POST') return url.endsWith('/lead-brief') || url.endsWith('/worker-brief') ? json(brief.status, brief.body) : json(200, { entries: [] });
    if (url === SPAWN_PATH) return json(201, { ok: true, shortId: 'a1b2c3d4', name: 'helper' });
    if (url.endsWith('/relay')) return json(answers.relay?.status ?? 200, answers.relay?.body ?? { status: 'delivered' });
    return json(answers.post?.status ?? 200, answers.post?.body ?? { ok: true });
  });
}

const gets = (fetch: { mock: { calls: Parameters<FetchLike>[] } }) => fetch.mock.calls.filter(([, init]) => init.method !== 'POST').map(([url]) => url);

/** Report to… on notes, to design, through to the second step. */
async function reportNotes(options: { fetch: Mock<FetchLike>; snapshot?: IndexSnapshot }) {
  renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`, options);
  await settle();
  choose(REPORT_TO);
  await settle();
  const first = screen.getByRole('dialog', { name: REPORT_TO_TITLE });
  fireEvent.click(within(first).getByRole('button', { name: REPORT_TO_CONFIRM }));
  return screen.findByRole('dialog', { name: TELL_WORKER_TITLE });
}

/** The snapshot, with notes as a running background session. */
function snapWithBackgroundNotes(): IndexSnapshot {
  const base = snap();
  return { ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(4) ? { ...s, kind: 'background' as const, shortId: 'bg218a' } : s)) })) };
}

describe("the worker's paragraph (W218 piece 2)", () => {
  it('Start a worker… shows the paragraph above the fields and sends the lead with the prompt, never the text', async () => {
    const fetch = briefServer();
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(gets(fetch)).toContain(leadBriefPath(id(1)));
    const notice = dialog.querySelector('[data-worker-brief="ok"]')!;
    expect(notice.textContent).toContain(BRIEF_LABEL);
    expect(notice.querySelector('.worker-brief-text')?.textContent).toBe(BRIEF);
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: 'A made-up task for the worker' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(posts(fetch).some(([url]) => url === SPAWN_PATH)).toBe(true));
    const [, body] = posts(fetch).find(([url]) => url === SPAWN_PATH)!;
    expect(body.lead).toBe(id(1));
    expect(body.leadName).toBe('design');
    expect(JSON.stringify(body)).not.toContain('Report to it');
  });

  it("Start a worker… says why there's no paragraph after a refusal, and starts the worker without a lead", async () => {
    const fetch = briefServer({ brief: { status: 409, body: { ok: false, error: 'Another running session is named design.' } } });
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="refused"]')).not.toBeNull());
    expect(dialog.querySelector('[data-worker-brief="refused"]')?.textContent).toContain(`Another running session is named design. ${BRIEF_WITHOUT}`);
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: 'A made-up task for the worker' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(posts(fetch).some(([url]) => url === SPAWN_PATH)).toBe(true));
    const [, body] = posts(fetch).find(([url]) => url === SPAWN_PATH)!;
    expect(body).not.toHaveProperty('lead');
    expect(body).not.toHaveProperty('leadName');
  });

  it("Report to…'s second step sends the server's paragraph through the relay only on Send", async () => {
    const fetch = briefServer();
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(dialog.querySelector('.worker-brief-text')?.textContent).toBe(BRIEF));
    expect(gets(fetch)).toContain(workerBriefPath(id(4)));
    expect(posts(fetch).map(([url]) => url)).toEqual([`/api/sessions/${id(4)}/worker`]);
    expect(within(dialog).queryByRole('button', { name: TELL_WORKER_COPY })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: TELL_WORKER_SEND }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: TELL_WORKER_TITLE })).toBeNull());
    expect(posts(fetch)).toEqual([
      [`/api/sessions/${id(4)}/worker`, { lead: id(1) }],
      [relayPath(id(4)), { text: BRIEF }],
    ]);
    expect(toastMessages()).toContain('Sent to notes.');
  });

  it('Not now closes the second step and sends nothing', async () => {
    const fetch = briefServer();
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: TELL_WORKER_SEND })).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: TELL_WORKER_NOT_NOW }));
    await settle();
    expect(screen.queryByRole('dialog', { name: TELL_WORKER_TITLE })).toBeNull();
    expect(posts(fetch).map(([url]) => url)).toEqual([`/api/sessions/${id(4)}/worker`]);
  });

  it('a running background session gets Send, which sends the server’s paragraph through the relay (W226)', async () => {
    const fetch = briefServer();
    const dialog = await reportNotes({ fetch, snapshot: snapWithBackgroundNotes() });
    await waitFor(() => expect(dialog.querySelector('.worker-brief-text')?.textContent).toBe(BRIEF));
    expect(within(dialog).queryByRole('button', { name: TELL_WORKER_COPY })).toBeNull();
    expect(posts(fetch).some(([url]) => url === relayPath(id(4)))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: TELL_WORKER_SEND }));
    await waitFor(() => expect(posts(fetch).some(([url]) => url === relayPath(id(4)))).toBe(true));
    const [, body] = posts(fetch).find(([url]) => url === relayPath(id(4)))!;
    expect(body).toEqual({ text: BRIEF });
  });

  it('a background session that isn’t running gets the text and Copy message, with no Send', async () => {
    const fetch = briefServer();
    const base = snapWithBackgroundNotes();
    const stopped = { ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(4) ? { ...s, alive: false } : s)) })) };
    const dialog = await reportNotes({ fetch, snapshot: stopped });
    await waitFor(() => expect(dialog.querySelector('.worker-brief-text')?.textContent).toBe(BRIEF));
    expect(dialog.textContent).toContain("isn't running, so pitwall can't send this to it");
    expect(within(dialog).getByRole('button', { name: TELL_WORKER_COPY })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: TELL_WORKER_SEND })).toBeNull();
    expect(posts(fetch).some(([url]) => url === relayPath(id(4)))).toBe(false);
  });

  it("shows the server's refusal as it is, with nothing to send", async () => {
    const fetch = briefServer({ brief: { status: 409, body: { ok: false, error: 'pitwall can’t name the lead it reports to.' } } });
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(dialog.querySelector('.tell-worker-refused')).not.toBeNull());
    expect(dialog.querySelector('.tell-worker-refused')?.textContent).toBe('pitwall can’t name the lead it reports to.');
    expect(within(dialog).queryByRole('button', { name: TELL_WORKER_SEND })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeTruthy();
  });

  it('says first that the link is saved, then the refusal that names the character, with nothing to send (W253)', async () => {
    const refusal = 'pitwall can’t name that lead in a message: its name has “:” (U+003A), and a lead’s name can have only letters, digits, emoji, spaces, “.”, “_” and “-”. Rename the lead with /rename, then run Report to… again.';
    const fetch = briefServer({ brief: { status: 409, body: { ok: false, error: refusal } } });
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(dialog.querySelector('.tell-worker-refused')).not.toBeNull());
    const linked = dialog.querySelector('.report-to-linked');
    expect(linked?.textContent).toBe(linkedText('notes', 'design'));
    expect(linked?.querySelectorAll('bdi')).toHaveLength(2);
    // The confirmation comes before the refusal.
    expect(linked!.compareDocumentPosition(dialog.querySelector('.tell-worker-refused')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(dialog.querySelector('.tell-worker-refused')?.textContent).toBe(refusal);
    expect(within(dialog).queryByRole('button', { name: TELL_WORKER_SEND })).toBeNull();
  });

  it('says the link is saved above the paragraph too (W253)', async () => {
    const fetch = briefServer({});
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(dialog.querySelector('.report-to-linked')?.textContent).toBe(linkedText('notes', 'design'));
  });

  it('a relay that fails says so in the dialog and keeps Send', async () => {
    const fetch = briefServer({ relay: { status: 200, body: { status: 'failed', detail: 'The made-up socket closed.' } } });
    const dialog = await reportNotes({ fetch });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: TELL_WORKER_SEND })).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: TELL_WORKER_SEND }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe('Not sent. The made-up socket closed.'));
    expect(within(dialog).getByRole('button', { name: TELL_WORKER_SEND })).toBeTruthy();
  });
});

describe("a worker's reports (W218 piece 2)", () => {
  const reportedAt = minutesAgo(7);
  function snapReported(): IndexSnapshot {
    const base = snap();
    return { ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(2) ? { ...s, workerOf: { lead: id(1), how: 'started' as const, reportedAt } } : s)) })) };
  }

  it("shows reported HH:MM on the worker's row, and none on a worker that hasn't reported", async () => {
    renderAppShell(`?repo=${ROOT}/app`, { snapshot: snapReported() });
    await settle();
    const link = row('spike').querySelector<HTMLElement>(`[data-reported="${id(2)}"]`)!;
    expect(link.textContent).toMatch(/^reported \d{1,2}:\d{2}/);
    expect(link.querySelector('time')?.getAttribute('dateTime')).toBe(reportedAt);
    expect(link.getAttribute('aria-label')).toBe(reportedLinkLabel(link.querySelector('time')!.textContent!));
    expect(main().querySelector(`[data-reported="${id(3)}"]`)).toBeNull();
  });

  it('opens the worker on its Conversation tab', async () => {
    renderAppShell(`?repo=${ROOT}/app`, { snapshot: snapReported() });
    await settle();
    fireEvent.click(row('spike').querySelector<HTMLElement>(`[data-reported="${id(2)}"]`)!);
    await settle();
    expect(view()?.querySelector('.session-view-name')?.textContent).toBe('spike');
    expect(within(view()!).getByRole('tab', { name: /Conversation/ }).getAttribute('aria-selected')).toBe('true');
  });
});

// The security review's F2 and F3 for W218 piece 2: only a trusted lead in Report to…, and a spawn that
// carries the lead's name the dialog showed. Made-up sessions only.
describe("the security review's F2 and F3 (W218 piece 2)", () => {
  /** The snapshot, with planner a lead only by its own transcript's word: no `trusted`. */
  function snapUntrustedPlanner(): IndexSnapshot {
    const base = snap();
    return { ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(5) ? { ...s, lead: { workers: [] } } : s)) })) };
  }

  it("Report to… lists only trusted leads, and isn't offered when there's none to pick", async () => {
    const first = renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`, { snapshot: snapUntrustedPlanner() });
    await settle();
    choose(REPORT_TO);
    await settle();
    const dialog = screen.getByRole('dialog', { name: REPORT_TO_TITLE });
    expect(within(dialog).getAllByRole('radio').map((radio) => radio.closest('.radio-option')?.querySelector('label')?.textContent)).toEqual(['design']);
    first.unmount();
    // With design untrusted too, notes has no lead to pick, so no Report to…; an untrusted lead offers Confirm as lead, and no Start a worker… (the fix check's N1 and N2).
    const base = snapUntrustedPlanner();
    const none = { ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(1) ? { ...s, lead: { workers: [id(2), id(3)] } } : s)) })) };
    const second = renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`, { snapshot: none });
    await settle();
    expect(menuLabels()).toEqual(expect.arrayContaining([MAKE_LEAD]));
    expect(menuLabels()).not.toContain(REPORT_TO);
    second.unmount();
    renderAppShell(`?repo=${ROOT}/docs&session=${id(5)}`, { snapshot: none });
    await settle();
    expect(menuLabels()).toEqual(expect.arrayContaining([CONFIRM_LEAD, NOT_A_LEAD]));
    expect(menuLabels()).not.toContain(START_WORKER);
    expect(menuLabels()).not.toContain(MAKE_LEAD);
  });

  it("shows Report to…'s 409, a lead only by its transcript's word, in the dialog", async () => {
    const error = 'That session is a lead only by its own transcript’s word. Choose Confirm as lead on it first.';
    const fetch = fakeServer({ status: 409, body: { ok: false, error } });
    renderAppShell(`?repo=${ROOT}/app&session=${id(4)}`, { fetch });
    await settle();
    choose(REPORT_TO);
    await settle();
    const dialog = screen.getByRole('dialog', { name: REPORT_TO_TITLE });
    fireEvent.click(within(dialog).getByRole('button', { name: REPORT_TO_CONFIRM }));
    await settle();
    expect(within(dialog).getByRole('alert').textContent).toBe(error);
    expect(screen.queryByRole('dialog', { name: TELL_WORKER_TITLE })).toBeNull();
  });

  it('Start session waits while the paragraph loads, then sends the lead and the name the paragraph showed', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const inner = briefServer({ brief: { status: 200, body: { ok: true, leadId: id(1), leadName: 'design (renamed)', text: BRIEF } } });
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      if (url.endsWith('/lead-brief')) await held;
      return inner(url, init);
    });
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    expect(dialog.querySelector('[data-worker-brief="loading"]')).not.toBeNull();
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: 'A made-up task for the worker' } });
    const start = within(dialog).getByRole('button', { name: 'Start session' });
    expect(start.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(start);
    fireEvent.keyDown(within(dialog).getByLabelText('First prompt'), { key: 'Enter', metaKey: true });
    await settle();
    expect(posts(fetch).some(([url]) => url === SPAWN_PATH)).toBe(false);
    release();
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(start.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(start);
    await waitFor(() => expect(posts(fetch).some(([url]) => url === SPAWN_PATH)).toBe(true));
    const [, body] = posts(fetch).find(([url]) => url === SPAWN_PATH)!;
    expect([body.lead, body.leadName]).toEqual([id(1), 'design (renamed)']);
  });

  it("shows the spawn's 409, a lead's name that changed, in the dialog, and nothing else happens", async () => {
    const error = 'The lead’s name is planner now, not the name the dialog showed, so nothing started. Open Start a worker… again to see the paragraph pitwall would add.';
    const inner = briefServer();
    const fetch = vi.fn<FetchLike>(async (url, init) => (url === SPAWN_PATH ? json(409, { ok: false, error }) : inner(url, init)));
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: 'A made-up task for the worker' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(`Couldn't start the session. ${error}`));
    expect(screen.getByRole('dialog', { name: 'New session' })).toBe(dialog);
    expect(posts(fetch).map(([url]) => url)).toEqual([SPAWN_PATH]);
    expect(toastMessages()).toEqual([]);
  });
});

// W261: New session's Role control: Session, Lead, or Worker of a lead you set.
describe('New session’s Role (W261)', () => {
  const PROMPT = 'A made-up task';

  /** New session from the header, with the prompt typed. */
  async function openNewSession(fetch: Mock<FetchLike>) {
    renderAppShell(`?repo=${ROOT}/app`, { fetch });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: PROMPT } });
    return dialog;
  }
  const role = (dialog: HTMLElement, name: string) => fireEvent.click(within(within(dialog).getByRole('group', { name: 'Role' })).getByRole('radio', { name: new RegExp(`^${name}`) }));
  const spawnBody = (fetch: Mock<FetchLike>) => posts(fetch).find(([url]) => url === SPAWN_PATH)?.[1] as Record<string, unknown> | undefined;

  it('opens on Session, the request as before, with no role or lead', async () => {
    const fetch = briefServer();
    const dialog = await openNewSession(fetch);
    expect((within(within(dialog).getByRole('group', { name: 'Role' })).getByRole('radio', { name: /^Session/ }) as HTMLInputElement).checked).toBe(true);
    // The directory picker keeps the focus it opens with.
    expect(document.activeElement?.getAttribute('role')).toBe('combobox');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(spawnBody(fetch)).toBeDefined());
    expect(spawnBody(fetch)).not.toHaveProperty('role');
    expect(spawnBody(fetch)).not.toHaveProperty('lead');
    expect(posts(fetch).some(([url]) => String(url).endsWith('/worker-started'))).toBe(false);
  });

  it('Lead shows the lead’s paragraph and sends role: lead, never the text', async () => {
    const fetch = briefServer();
    const dialog = await openNewSession(fetch);
    role(dialog, 'Lead');
    const notice = dialog.querySelector('[data-lead-brief]')!;
    expect(notice.textContent).toContain(BRIEF_LABEL);
    expect(notice.querySelector('.worker-brief-text')?.textContent).toBe(LEAD_ROLE_BRIEF);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(spawnBody(fetch)).toBeDefined());
    expect(spawnBody(fetch)).toMatchObject({ prompt: PROMPT, role: 'lead' });
    expect(spawnBody(fetch)).not.toHaveProperty('lead');
    expect(JSON.stringify(spawnBody(fetch))).not.toContain('You are a lead');
    expect(posts(fetch).some(([url]) => String(url).endsWith('/worker-started'))).toBe(false);
  });

  it('Worker of lists the leads you set, refuses Start with none picked, and sends Start a worker…’s request for the one picked', async () => {
    const fetch = briefServer();
    const dialog = await openNewSession(fetch);
    role(dialog, 'Worker of');
    const select = within(dialog).getByLabelText('Reports to') as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual(['Choose a lead', 'design (app)', 'planner (docs)']);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(ROLE_PICK_LEAD));
    expect(spawnBody(fetch)).toBeUndefined();
    fireEvent.change(select, { target: { value: id(1) } });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    expect(gets(fetch)).toContain(leadBriefPath(id(1)));
    expect(dialog.textContent).toContain('For: design');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(spawnBody(fetch)).toBeDefined());
    expect(spawnBody(fetch)).toMatchObject({ prompt: PROMPT, lead: id(1), leadName: 'design' });
    expect(spawnBody(fetch)).not.toHaveProperty('role');
    await waitFor(() => expect(posts(fetch).find(([url]) => url === workerStartedPath(id(1)))).toEqual([workerStartedPath(id(1)), { shortId: 'a1b2c3d4' }]));
  });

  it('Start a worker… opens with Worker of its lead chosen', async () => {
    const fetch = briefServer();
    renderAppShell(`?repo=${ROOT}/app&session=${id(1)}`, { fetch });
    await settle();
    choose(START_WORKER);
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    expect((within(within(dialog).getByRole('group', { name: 'Role' })).getByRole('radio', { name: /^Worker of/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByLabelText('Reports to') as HTMLSelectElement).value).toBe(id(1));
    expect(dialog.querySelector('[data-session-role="worker"] [data-worker-rule]')).not.toBeNull();
  });

  it('refuses a picked lead that isn’t a lead you set any more, by name, starting nothing', async () => {
    const fetch = briefServer();
    const view = renderAppShell(`?repo=${ROOT}/app`, { fetch });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'New session' }));
    const dialog = await screen.findByRole('dialog', { name: 'New session' });
    fireEvent.change(within(dialog).getByLabelText('First prompt'), { target: { value: PROMPT } });
    role(dialog, 'Worker of');
    fireEvent.change(within(dialog).getByLabelText('Reports to'), { target: { value: id(5) } });
    await waitFor(() => expect(dialog.querySelector('[data-worker-brief="ok"]')).not.toBeNull());
    // planner stops being a lead while the dialog is open.
    const base = snap();
    await view.update({ ...base, groups: base.groups.map((g) => ({ ...g, sessions: g.sessions.map((s) => (s.sessionId === id(5) ? { ...s, lead: undefined } : s)) })) });
    expect((within(dialog).getByLabelText('Reports to') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('planner (not a lead any more)');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start session' }));
    await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toBe(roleLeadGone('planner')));
    expect(spawnBody(fetch)).toBeUndefined();
  });
});

