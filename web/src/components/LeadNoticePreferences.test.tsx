// Preferences' lead notices row (W267): on by pitwall's default, a choice sent for the run, Reset, a
// refusal put back, and only a well-formed answer read. A made-up server only.

import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LEAD_NOTICES_PATH, type LeadNoticeSettings } from '../../../src/shared/protocol.js';
import { ApiContext, createApiClient, type FetchLike } from '../api.js';
import { LeadNoticePreferences, readLeadNoticeSettings } from './LeadNoticePreferences.js';

const API_KEY = 'k'.repeat(43);
const pathOf = (url: string) => new URL(url, 'http://127.0.0.1').pathname;
const SETTINGS: LeadNoticeSettings = { builtIn: true, effective: true };

function fakeServer(post: (body: { override: boolean | null }) => { status: number; body: unknown }, settings: LeadNoticeSettings = SETTINGS) {
  return vi.fn<FetchLike>(async (url, init) => {
    if (pathOf(url) === LEAD_NOTICES_PATH && init.method === undefined) return new Response(JSON.stringify(settings), { status: 200 });
    if (pathOf(url) === LEAD_NOTICES_PATH && init.method === 'POST') {
      const answer = post(JSON.parse(String(init.body)) as { override: boolean | null });
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }
    return new Response('{}', { status: 404 });
  });
}

const posts = (fetch: ReturnType<typeof fakeServer>) => fetch.mock.calls.filter(([, init]) => init.method === 'POST').map(([, init]) => JSON.parse(String(init.body)) as unknown);

async function renderRow(fetch: FetchLike) {
  render(
    <ApiContext.Provider value={createApiClient({ apiKey: API_KEY, fetch })}>
      <LeadNoticePreferences />
    </ApiContext.Provider>,
  );
  return (await screen.findByLabelText('Notices')) as HTMLSelectElement;
}

describe('LeadNoticePreferences', () => {
  it("shows pitwall's own On, sends Off for the run, and Reset sends no override", async () => {
    const fetch = fakeServer((body) => ({ status: 200, body: { builtIn: true, ...(body.override === null ? {} : { override: body.override }), effective: body.override ?? true } }));
    const select = await renderRow(fetch);
    expect(screen.getByText('Tell a lead about its workers')).toBeTruthy();
    expect(select.value).toBe('');
    expect(screen.getByText("Default · pitwall's own")).toBeTruthy();
    await act(async () => {
      fireEvent.change(select, { target: { value: 'off' } });
    });
    expect(posts(fetch)).toEqual([{ override: false }]);
    expect(screen.getByText('Changed for this run')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset lead notices to the default' }));
    });
    expect(posts(fetch)).toEqual([{ override: false }, { override: null }]);
    expect(select.value).toBe('');
  });

  it('puts the last saved choice back when the server refuses, and says why', async () => {
    const fetch = fakeServer(() => ({ status: 400, body: { error: 'No.' } }));
    const select = await renderRow(fetch);
    await act(async () => {
      fireEvent.change(select, { target: { value: 'off' } });
    });
    expect(select.value).toBe('');
    expect(screen.getByRole('alert').textContent).toContain('No.');
  });

  it('shows Off for the run, and no choice, when pitwall was started with --no-lead-notices', async () => {
    const fetch = fakeServer(() => ({ status: 400, body: { error: 'No.' } }), { builtIn: true, effective: false, off: true });
    const select = await renderRow(fetch);
    expect(select.disabled).toBe(true);
    expect(screen.getByText('Off for this run: pitwall was started with --no-lead-notices')).toBeTruthy();
    expect(document.querySelector('.work-select-main')?.textContent).toBe('Off');
    expect(document.querySelector('.work-select-from')?.textContent).toBe('--no-lead-notices');
    expect(readLeadNoticeSettings({ builtIn: true, effective: false, off: true })).toEqual({ builtIn: true, effective: false, off: true });
  });

  it('reads only a well-formed answer', () => {
    expect(readLeadNoticeSettings({ builtIn: true, config: false, effective: false, configFile: '/x' })).toEqual({ builtIn: true, config: false, effective: false, configFile: '/x' });
    expect(readLeadNoticeSettings({ builtIn: true, effective: 'yes' })).toBeUndefined();
    expect(readLeadNoticeSettings({ builtIn: true, effective: true, override: 'on' })).toBeUndefined();
  });
});
