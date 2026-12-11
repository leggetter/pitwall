// The hand-off mode (W217): Preferences' row, for all of pitwall, and the Session view's actions menu,
// for one conversation thread. A made-up server and made-up sessions only.

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HANDOFF_MODE_PATH, HANDOFF_THREAD_PATH, type HandoffModeSettings, type IndexSnapshot } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import type { StorageSource } from '../groupState.js';
import { memoryNavigation } from '../selection.js';
import { createShortcutsStore, ShortcutsStoreContext } from '../shortcuts.js';
import { group, minutesAgo, session, snapshot } from '../test/fixtures.js';
import { toastMessages } from '../test/toasts.js';
import { AppShell } from './AppShell.js';
import { HANDOFF_MODE_TEXT, HandoffModePreferences, readHandoffModeSettings } from './HandoffModePreferences.js';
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
const JOB = '00000000-0000-4000-8000-000000217001';
const INTERACTIVE = '00000000-0000-4000-8000-000000217002';
const pathOf = (url: string) => new URL(url, 'http://127.0.0.1').pathname;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const settle = () => act(async () => {});

const SETTINGS: HandoffModeSettings = { builtIn: 'ask', config: 'off', effective: 'off', configFile: '/home/example/.pitwall/config.json' };

function fakeServer(answer: (path: string, body: Record<string, unknown>) => [number, unknown]) {
  return vi.fn<FetchLike>(async (url, init) => {
    if (init.method === 'POST') {
      const [status, body] = answer(pathOf(url), JSON.parse(String(init.body)) as Record<string, unknown>);
      return json(status, body);
    }
    if (pathOf(url) === HANDOFF_MODE_PATH) return json(200, SETTINGS);
    return json(200, { entries: [] });
  });
}
const posts = (fetch: ReturnType<typeof fakeServer>) => fetch.mock.calls.filter(([, init]) => init.method === 'POST').map(([url, init]) => [pathOf(url), JSON.parse(String(init.body))]);

describe("Preferences: the hand-off mode's row (W217)", () => {
  it('reads only a valid answer', () => {
    expect(readHandoffModeSettings(SETTINGS)).toEqual(SETTINGS);
    expect(readHandoffModeSettings({ ...SETTINGS, effective: 'yes' })).toBeUndefined();
    expect(readHandoffModeSettings({ ...SETTINGS, override: 3 })).toBeUndefined();
    // A stuck auto-continue lock's pid (the re-review): kept when it's a pid, dropped otherwise.
    expect(readHandoffModeSettings({ ...SETTINGS, autoLockHeldBy: 4242 })).toEqual({ ...SETTINGS, autoLockHeldBy: 4242 });
    expect(readHandoffModeSettings({ ...SETTINGS, autoLockHeldBy: 'x' })).toEqual(SETTINGS);
    expect(HANDOFF_MODE_TEXT.lockHeld(4242)).toContain('process 4242');
  });

  it("shows the config file's default, sends a choice and Reset as the override, and puts a refusal back", async () => {
    let refuse = false;
    const fetch = fakeServer((_path, body) => (refuse ? [400, { error: 'No, made up.' }] : [200, { ...SETTINGS, ...(body.override === null ? {} : { override: body.override, effective: body.override }) }]));
    render(
      <ApiContext.Provider value={createApiClient({ apiKey: 'k'.repeat(43), fetch })}>
        <HandoffModePreferences />
      </ApiContext.Provider>,
    );
    const row = await screen.findByRole('group', { name: HANDOFF_MODE_TEXT.name });
    const select = within(row).getByRole('combobox', { name: 'Mode' }) as HTMLSelectElement;
    expect(within(row).getByRole('option', { name: 'Default: Off (config file)' })).toBeTruthy();
    expect(within(row).getByRole('option', { name: 'Automatic: Clears and continues with no click, at most 3 in a row' })).toBeTruthy();
    fireEvent.change(select, { target: { value: 'auto' } });
    await settle();
    expect(posts(fetch)).toEqual([[HANDOFF_MODE_PATH, { override: 'auto' }]]);
    expect(row.textContent).toContain('Changed for this run');
    fireEvent.click(within(row).getByRole('button', { name: HANDOFF_MODE_TEXT.reset }));
    await settle();
    expect(posts(fetch).at(-1)).toEqual([HANDOFF_MODE_PATH, { override: null }]);
    expect(select.value).toBe('');
    refuse = true;
    fireEvent.change(select, { target: { value: 'ask' } });
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('No, made up.');
    expect(select.value).toBe('');
  });
});

describe("the Session view's actions menu: the hand-off mode for this thread (W217)", () => {
  function memory(): StorageSource {
    const items = new Map<string, string>();
    return () => ({ getItem: (name: string) => items.get(name) ?? null, setItem: (name: string, value: string) => void items.set(name, value), removeItem: (name: string) => void items.delete(name) });
  }

  function snap(threadMode?: 'off' | 'auto'): IndexSnapshot {
    const job = session({ sessionId: JOB, name: 'demo-job', kind: 'background', shortId: 'pt217job', cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(1), ...(threadMode === undefined ? {} : { handoffMode: { effective: threadMode, thread: threadMode } }) });
    const own = session({ sessionId: INTERACTIVE, name: 'demo-terminal', kind: 'interactive', pid: 4242, cwd: `${ROOT}/app`, lastActivityAt: minutesAgo(2) });
    return snapshot([group({ key: `${ROOT}/app`, label: 'app', sessions: [job, own] })]);
  }

  function renderShell(first: IndexSnapshot, fetch: ReturnType<typeof fakeServer>) {
    const api = createApiClient({ apiKey: 'pitwall-test-key', fetch });
    const navigation = memoryNavigation('?view=all');
    const shortcuts = createShortcutsStore({ storage: memory(), events: { addEventListener: () => {} } });
    const ui = (s: IndexSnapshot) => (
      <ApiContext.Provider value={api}>
        <ShortcutsStoreContext.Provider value={shortcuts}>
          <AppShell view={{ state: 'live', snapshot: s }} navigation={navigation} storage={memory()} />
        </ShortcutsStoreContext.Provider>
      </ApiContext.Provider>
    );
    const result = render(ui(first));
    return { again: (next: IndexSnapshot) => result.rerender(ui(next)) };
  }

  const view = () => document.getElementById('session-view')!;
  const openMenu = () => fireEvent.click(within(view()).getByRole('button', { name: 'Session actions' }));
  const radios = () => within(screen.getByRole('group', { name: HANDOFF_MODE_TEXT.threadTitle })).getAllByRole('menuitemradio');

  it("offers pitwall's setting, Ask, Automatic and Off for a background job, sends a choice by the session id, and shows the thread's", async () => {
    const fetch = fakeServer((_path, body) => [200, { thread: JOB, ...(body.mode === null ? {} : { mode: body.mode }), effective: body.mode ?? 'ask' }]);
    const { again } = renderShell(snap(), fetch);
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'demo-job' }));
    await settle();
    openMenu();
    expect(radios().map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
      [expect.stringContaining("pitwall's setting (Ask)"), 'true'],
      [expect.stringContaining('Ask'), 'false'],
      [expect.stringContaining('Automatic'), 'false'],
      [expect.stringContaining('Off'), 'false'],
    ]);
    expect(radios()[2]!.textContent).toContain('Clears and continues with no click, at most 3 in a row');
    fireEvent.click(radios()[3]!);
    await settle();
    expect(posts(fetch)).toEqual([[HANDOFF_THREAD_PATH, { sessionId: JOB, mode: 'off' }]]);
    again(snap('off'));
    await settle();
    openMenu();
    expect(radios()[3]!.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radios()[0]!);
    await settle();
    expect(posts(fetch).at(-1)).toEqual([HANDOFF_THREAD_PATH, { sessionId: JOB, mode: null }]);
  });

  it("says so in a toast when the server refuses, and isn't offered for an interactive session", async () => {
    const fetch = fakeServer(() => [404, { error: "That session isn't in pitwall's list." }]);
    renderShell(snap(), fetch);
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'demo-job' }));
    await settle();
    openMenu();
    fireEvent.click(radios()[1]!);
    await settle();
    expect(toastMessages()).toContain("That session isn't in pitwall's list.");
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'demo-terminal' }));
    await settle();
    openMenu();
    expect(screen.queryByRole('group', { name: HANDOFF_MODE_TEXT.threadTitle })).toBeNull();
  });
});
