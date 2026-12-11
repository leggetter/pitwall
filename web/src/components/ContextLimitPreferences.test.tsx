// Preferences' Context limits tab (W246): each limit's row, where its default comes from, a choice sent
// as the whole set of overrides, Reset, and a refusal put back. A made-up server only.

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CONTEXT_LIMITS_PATH, type ContextLimitSettings } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { ContextLimitPreferences, contextLimitResetText, readContextLimitSettings } from './ContextLimitPreferences.js';

const API_KEY = 'k'.repeat(43);
const pathOf = (url: string) => new URL(url, 'http://127.0.0.1').pathname;

const SETTINGS: ContextLimitSettings = {
  builtIn: { handoff: 200_000, subagents: 200_000, supervisor: 100_000 },
  config: { subagents: 350_000 },
  overrides: {},
  effective: { handoff: 200_000, subagents: 350_000, supervisor: 100_000 },
  configFile: '/home/example/.pitwall/config.json',
};

function fakeServer(post: (body: { overrides: ContextLimitSettings['overrides'] }) => { status: number; body: unknown } = (body) => ({ status: 200, body: { ...SETTINGS, overrides: body.overrides } })) {
  return vi.fn<FetchLike>(async (url, init) => {
    if (pathOf(url) === CONTEXT_LIMITS_PATH && init.method === undefined) return new Response(JSON.stringify(SETTINGS), { status: 200 });
    if (pathOf(url) === CONTEXT_LIMITS_PATH && init.method === 'POST') {
      const answer = post(JSON.parse(String(init.body)) as { overrides: ContextLimitSettings['overrides'] });
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }
    return new Response('{}', { status: 404 });
  });
}

const posts = (fetch: ReturnType<typeof fakeServer>) => fetch.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(String(init.body)) as unknown);

async function renderTab(fetch: FetchLike) {
  render(
    <ApiContext.Provider value={createApiClient({ apiKey: API_KEY, fetch })}>
      <ContextLimitPreferences />
    </ApiContext.Provider>,
  );
  await screen.findByRole('group', { name: 'Sessions' });
}

const rowOf = (name: string) => screen.getByRole('group', { name });
const selectIn = (row: HTMLElement) => within(row).getByLabelText('Limit') as HTMLSelectElement;

describe('Context limits (W246)', () => {
  it("shows each limit, then twice it, and where its default comes from: pitwall's own or the config file", async () => {
    await renderTab(fakeServer());
    const sessions = rowOf('Sessions');
    expect(selectIn(sessions).value).toBe('');
    expect(selectIn(sessions).options[0]?.textContent).toBe("Default: 200K, then 400K (pitwall's own)");
    expect(sessions.querySelector('.work-select-from')?.textContent).toBe("Default · pitwall's own");
    const subagents = rowOf('Sub-agents');
    expect(selectIn(subagents).options[0]?.textContent).toBe('Default: 350K, then 700K (config file)');
    // The config file's value is offered too, in order.
    expect([...selectIn(subagents).options].map((option) => option.value)).toContain('350000');
    expect(within(sessions).queryByRole('button', { name: contextLimitResetText('handoff') })).toBeNull();
  });

  it('shows the supervisor’s limit (W179) with its lower one for another session, and smaller choices', async () => {
    await renderTab(fakeServer());
    const supervisor = rowOf('Supervisor');
    expect(selectIn(supervisor).options[0]?.textContent).toBe("Default: 100K, 50K for another session (pitwall's own)");
    const values = [...selectIn(supervisor).options].map((option) => option.value);
    expect(values.slice(1, 3)).toEqual(['50000', '75000']);
    expect(values).not.toContain('1000000');
  });

  it('sends the whole set of overrides on a change, and Reset takes one back out', async () => {
    const fetch = fakeServer();
    await renderTab(fetch);
    await act(async () => {
      fireEvent.change(selectIn(rowOf('Sessions')), { target: { value: '400000' } });
    });
    expect(posts(fetch)).toEqual([{ overrides: { handoff: 400_000 } }]);
    expect(rowOf('Sessions').querySelector('.work-select-from')?.textContent).toBe('Changed for this run');
    await act(async () => {
      fireEvent.change(selectIn(rowOf('Sub-agents')), { target: { value: '400000' } });
    });
    expect(posts(fetch).at(-1)).toEqual({ overrides: { handoff: 400_000, subagents: 400_000 } });
    await act(async () => {
      fireEvent.click(within(rowOf('Sessions')).getByRole('button', { name: contextLimitResetText('handoff') }));
    });
    expect(posts(fetch).at(-1)).toEqual({ overrides: { subagents: 400_000 } });
    expect(selectIn(rowOf('Sessions')).value).toBe('');
  });

  it("puts the last confirmed choice back on a refusal, and says why in the server's words", async () => {
    await renderTab(fakeServer(() => ({ status: 400, body: { error: '"overrides.handoff" must be a whole number of tokens from 50,000 to 1,000,000, such as 400000.' } })));
    await act(async () => {
      fireEvent.change(selectIn(rowOf('Sessions')), { target: { value: '500000' } });
    });
    expect(selectIn(rowOf('Sessions')).value).toBe('');
    expect(screen.getByRole('alert').textContent).toContain('must be a whole number of tokens');
  });

  it("reads only an answer it can trust: every limit in range", () => {
    expect(readContextLimitSettings(SETTINGS)).toEqual(SETTINGS);
    expect(readContextLimitSettings({ ...SETTINGS, effective: { handoff: 10, subagents: 200_000 } })).toBeUndefined();
    expect(readContextLimitSettings({ ...SETTINGS, overrides: { handoff: '400000' } })).toBeUndefined();
    expect(readContextLimitSettings(null)).toBeUndefined();
  });
});
