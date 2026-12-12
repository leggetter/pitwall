// The lists (docs/design-system.md, 3: Repo list, Root tabs, Session list; 4: Session rows): the repo
// list's Needs you, All sessions and Starred, then its groups; two-line rows; the session list's
// filter, chips and sort, and a filter bar that turning a filter on or off never moves (W75), with
// Clear filters as an icon button and the bar's lines at each window (W91); a group that keeps the
// open session only if it lists it (W139); a session started in a directory in no repo that worked
// in one repo, listed under that repo (W145); and, with two roots, a tab per root, a session that
// changed another root's repo most kept in its own root's tab, its row "also in" that repo (W149);
// and a session's proposal for a new session, a card over Needs you's rows, counted there (W163).

import { API_SERVER, CODE, DEMO_APP, DEMO_APP_WEB, DOCS_SITE, handoffProposal, NAMES, recapHandoffProposal, OSS, SDK_CLI, SPIN_OFF, SPIN_OFF_PROMPT } from '../fixtures.js';
import type { Part } from '../runner.js';
import { chooseInRepoList, focused, listHeading, openFromRow, openRepoList, repoItem, repoLabels, row, rowNames, selectedRepo, viewName, VIEW } from './_dom.js';

const q = JSON.stringify;
const FIELD = `document.querySelector('.session-list input.filter-input')`;
const SUMMARY = `document.querySelector('.session-list .summary-count')?.textContent`;
const chip = (label: string) => `[...document.querySelectorAll('.session-list .filter-chips .chip')].find((b) => b.textContent.trim() === ${q(label)})`;
/** Sort, a menu button since W106's review, and an order in its menu's radio group. */
const SORT = `document.querySelector('.session-list .sort button[aria-haspopup="menu"]')`;
const sortOption = (label: string) => `[...document.querySelectorAll('.session-list .sort [role="menuitemradio"]')].find((el) => el.textContent.trim() === ${q(label)})`;
const sortChecked = `[...document.querySelectorAll('.session-list .sort [role="menuitemradio"]')].find((el) => el.getAttribute('aria-checked') === 'true')?.textContent.trim() ?? null`;
const star = (name: string) => `document.querySelector(${q(`.session-list button.star-toggle[aria-label="Star ${name}"]`)})`;
const BACKGROUND = [NAMES.prompting, NAMES.running, NAMES.running2, NAMES.running3];
/**
 * For each window, a group name that just fits beside the summary on line 1, so that before W75,
 * "7 sessions" becoming "4 of 7 sessions" as a filter went on wrapped the line and moved everything
 * below it. Each sits about mid-way in the widths that did, measured in the window's font.
 */
const EDGE_LABELS: Readonly<Record<string, string>> = {
  '375': 'demo-app-js',
  '375x540': 'demo-app-js',
  '900': 'demo-app-customer-portal-and-admin-consoles',
  '1200': 'demo-apps',
  '1440': 'demo-app-storefront',
};
/** Clear filters, an icon button named by its tooltip (W91), so found by its name. */
const CLEAR_FILTERS = `document.querySelector('.session-list .filter-chips button[aria-label="Clear filters"]')`;
/**
 * How many lines the filter bar takes at each window, filtered or not (W75, W91, W106): the field's,
 * the chips' with Clear filters, and Sort's where it doesn't fit beside them. Since W106 there are
 * three chips, Has PR the third, which with Clear filters take 327 px; Sort, a 24 px menu button
 * since W106's review rather than a 131 px select, keeps them to 2 lines at 1,440 px, where the bar
 * is 408 px, as W91 had it. At 1,200 and 375 px it has a line of its own.
 */
const BAR_LINES: Readonly<Record<string, number>> = { '375': 2, '375x540': 2, '900': 2, '1200': 2, '1440': 2 };
/**
 * The filter bar's lines, from the boxes of what's in it: the field, each chip, Clear filters or its
 * room, and Sort. A box that starts below the bottom of the line before starts a new one; Sort is
 * 28 px tall and the chips 24 px, centred on the same line.
 */
const barLines = `(() => {
  const bar = document.querySelector('.session-list form[role="search"]');
  if (!bar) return 0;
  const boxes = [bar.querySelector('.filter-field'), ...bar.querySelectorAll('.filter-chips > *'), bar.querySelector('.sort')].filter(Boolean).map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
  let lines = 0, bottom = -Infinity;
  for (const box of boxes) {
    if (box.top >= bottom - 0.5) { lines += 1; bottom = box.bottom; } else bottom = Math.max(bottom, box.bottom);
  }
  return lines;
})()`;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
type Boxes = Record<string, Box | null>;

/**
 * The session list header's boxes, in the window, by name: line 1 and the summary's count, the bar
 * (its role="search" form), the field, each chip by its label, Clear filters, and Sort, then the rows'
 * box under them. Clear filters is the button while a filter is on, and the room kept for it while
 * none is, under the same name, so the two are measured against each other.
 */
const headBoxes = `(() => {
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
  const list = document.querySelector('.session-list');
  const bar = list?.querySelector('form[role="search"]');
  const boxes = { 'line 1': box(list?.querySelector('.session-list-title-row')), 'the count': box(list?.querySelector('.summary-count')), 'the bar': box(bar), 'the field': box(bar?.querySelector('.filter-field')) };
  for (const chip of bar?.querySelectorAll('.filter-chips .chip') ?? []) boxes[chip.textContent.trim()] = box(chip);
  boxes['Clear filters'] = box(${CLEAR_FILTERS} ?? bar?.querySelector('.filter-clear-room'));
  boxes.Sort = box(bar?.querySelector('.sort'));
  boxes['the rows'] = box(list?.querySelector('.session-list-body'));
  return boxes;
})()`;

/** What moved more than 0.5 px from `before` to `after`: each box's edge or size, in words. */
function moved(before: Boxes, after: Boxes): string[] {
  const out: string[] = [];
  for (const [name, was] of Object.entries(before)) {
    const now = after[name];
    if (!was || !now) {
      out.push(`${name}: ${was ? 'gone' : 'missing before'}`);
      continue;
    }
    for (const side of ['left', 'top', 'width', 'height'] as const) {
      const by = now[side] - was[side];
      if (Math.abs(by) > 0.5) out.push(`${name}: ${side} ${was[side].toFixed(1)} to ${now[side].toFixed(1)}`);
    }
  }
  return out;
}

const part: Part = {
  name: 'lists',
  title: 'The repo list (Needs you, All sessions, Starred, Pull requests, groups), root tabs, two-line rows, the filter and sort, and a filter bar that filtering never moves',
  async run(t) {
    const { page } = t;

    await t.step('the repo list: four views, Pull requests last of them (W95), then the groups, PR rows counted (W106)', async () => {
      await t.fresh({ search: '?view=all' });
      await openRepoList(t);
      const labels = await page.evaluate<string[]>(repoLabels);
      // event-relay is cloned with no session, example/sdk-docs isn't cloned: each listed for its PR rows (W106).
      t.expectEqual(labels, ['Needs you', 'All sessions', 'Starred', 'Pull requests', 'api-server', 'demo-app', 'event-relay', 'example/sdk-docs'], 'the items, in order');
      t.expectEqual(await page.evaluate(selectedRepo), 'All sessions', 'All sessions is selected');
      // Three sessions, and the PR rows that ask your review, #57 and #618.
      t.expectEqual(await page.evaluate(`${repoItem('Needs you')}.querySelector('.badge-attention')?.textContent`), '5 need you', "Needs you's badge");
      t.expectEqual(await page.evaluate(`${repoItem('demo-app')}.querySelector('.badge-attention')?.textContent`), '4 need you', "demo-app's badge: its sessions that need you, and #57");
      // pitwall-test-in-api, pitwall-test-from-root and the ended pitwall-test-ended-pr, and #23's row.
      t.expectEqual(await page.evaluate(`${repoItem('api-server')}.querySelector('.repo-item-count')?.textContent`), '4 sessions', "api-server's count");
      await t.shot('repo-list');
    });

    await t.step('Needs you lists what needs you, most recently active first, whatever the reason', async () => {
      await chooseInRepoList(t, 'Needs you');
      t.expectEqual(await page.evaluate('location.search'), '?view=needs-you', 'the URL');
      const names = await page.evaluate<string[]>(rowNames);
      t.expectEqual([...names].sort(), [NAMES.prompting, NAMES.waiting, NAMES.asked].sort(), 'the sessions that need you, and no others');
      // W69: every reason ranks alike, so it's by activity: waiting 3 minutes ago, asked 6, the job 21.
      t.expectEqual(names, [NAMES.waiting, NAMES.asked, NAMES.prompting], 'by their last activity');
      t.expect(await page.evaluate(`[...document.querySelectorAll('.session-list li.session')].every((li) => li.dataset.attention === 'true')`), 'each row is marked as needing you');
    });

    await t.step("a busy session whose recap has a to-do for you shows Waiting on you with Busy's dot, in Needs you, and the dot goes when it stops (W174)", async () => {
      const job = t.server.world.byName(NAMES.running);
      t.server.world.need(job.sessionId, { status: 'busy', needsYou: { reason: 'recap', text: 'Name the made-up post' } });
      t.server.broadcast();
      const badgeOf = `(() => { const el = (${row(NAMES.running)})?.closest('li.session')?.querySelector('.session-badges [data-status]'); return el ? { status: el.dataset.status, text: el.textContent.trim(), dot: !!el.querySelector('.status-dot'), warning: getComputedStyle(el).color } : null; })()`;
      const shown = await page.waitFor<{ status: string; text: string; dot: boolean; warning: string }>('its badge', `(() => { const b = ${badgeOf}; return b?.status === 'recap' ? b : null; })()`);
      t.expectEqual({ text: shown.text, dot: shown.dot }, { text: 'Waiting on you', dot: true }, 'Waiting on you, with the dot');
      t.expect(await page.evaluate(`${row(NAMES.running)}.closest('li.session').dataset.attention === 'true'`), 'the row is in Needs you');
      t.expect(((await page.evaluate<string | null>(`(${row(NAMES.running)})?.closest('li.session')?.querySelector('.session-what-text')?.textContent ?? null`)) ?? '').includes('Name the made-up post'), 'its to-do on line 2');
      await t.shot('busy-waiting-on-you');
      // Idle, the same recap reason has no dot.
      t.server.world.need(job.sessionId, { status: 'idle', state: 'blocked' });
      t.server.broadcast();
      await page.waitFor('no dot', `(() => { const b = ${badgeOf}; return b?.status === 'recap' && !b.dot; })()`);
      t.server.world.need(job.sessionId, { status: job.status, state: job.state, needsYou: undefined });
      t.server.broadcast();
      await page.waitFor('the row back as it was', `(() => { const b = ${badgeOf}; return b?.status !== 'recap'; })()`);
    });

    await t.step("a session's proposal for a new session is a card over Needs you's rows, counted in Needs you and the title, until dismissed (W163)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const titleCount = `Number(/^\\((\\d+)\\)/.exec(document.title)?.[1] ?? 0)`;
      const before = await page.evaluate<number>(titleCount);
      const rowsBefore = await page.evaluate<string[]>(rowNames);
      t.server.world.spinOff(t.server.world.byName(NAMES.conversation).sessionId, SPIN_OFF);
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      const look = await page.evaluate<{ heading: string; where: string; prompt: string; buttons: string[]; overRows: boolean; left: number; right: number; textHeight: number; textScrolls: boolean; listScrollsSideways: boolean }>(`(() => {
        const li = ${card};
        const r = li.getBoundingClientRect();
        const text = li.querySelector('.approval-text');
        const list = document.querySelector('.session-list');
        const firstRow = document.querySelector('.session-list li.session');
        return {
          heading: li.querySelector('h4').textContent,
          where: li.querySelector('.approval-where').textContent,
          prompt: text.textContent,
          buttons: [...li.querySelectorAll('.approval-actions button')].map((b) => b.textContent.trim()),
          overRows: !firstRow || r.bottom <= firstRow.getBoundingClientRect().top + 0.5,
          left: r.left,
          right: r.right,
          textHeight: text.getBoundingClientRect().height,
          textScrolls: text.scrollHeight > text.clientHeight,
          listScrollsSideways: list.scrollWidth > list.clientWidth + 0.5,
        };
      })()`);
      t.expectEqual(look.heading, `${NAMES.conversation} proposes a new session`, 'it names the session that asked');
      t.expectEqual(look.where, `In ${DEMO_APP_WEB}, named pitwall-test-spin-off.`, 'the folder, whole, and the name');
      t.expectEqual(look.prompt, SPIN_OFF_PROMPT, 'the whole prompt, as text');
      t.expectEqual(look.buttons, ['Start…', 'Open session', 'Dismiss'], 'Start, Open session and Dismiss');
      t.expect(look.overRows, 'over the rows', look);
      t.expect(look.left >= 0 && look.right <= t.viewport.width, 'inside the window', look);
      t.expect(look.textScrolls, 'a long prompt scrolls in its box', look);
      t.expect(!look.listScrollsSideways, "the list doesn't scroll sideways", look);
      t.expectEqual(await page.evaluate(rowNames), rowsBefore, 'the rows are as they were');
      t.expectEqual(await page.evaluate(titleCount), before + 1, "the page title's count has it");
      if (t.layout !== 'drawer') t.expectEqual(await page.evaluate(`${repoItem('Needs you')}.querySelector('.badge-attention')?.textContent`), `${before + 1} need you`, "Needs you's badge has it");
      await t.shot('spin-off');
      await page.click('Dismiss', `${card}.querySelector('.approval-actions button:last-child')`);
      await page.waitFor('the card to go', `!${card}`);
      t.expectEqual(await page.evaluate(titleCount), before, 'and leaves the count when dismissed');
    });

    await t.step("a proposal the server says is settled, started from another page or a terminal, is no card and no count, and a Dismiss is kept by the server (W212)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const titleCount = `Number(/^\\((\\d+)\\)/.exec(document.title)?.[1] ?? 0)`;
      const before = await page.evaluate<number>(titleCount);
      const asker = t.server.world.byName(NAMES.conversation).sessionId;
      // Another key: the step before dismissed SPIN_OFF's, in this page.
      const open = { ...SPIN_OFF, key: 'a1b2c3d4e5f60718' };
      t.server.world.spinOff(asker, open);
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      t.expectEqual(await page.evaluate(titleCount), before + 1, 'the open proposal counts');
      t.server.world.spinOff(asker, { ...open, settled: { how: 'started', at: new Date().toISOString(), name: 'pitwall-test-spin-off' } });
      t.server.broadcast();
      await page.waitFor('the card to go with no click', `!${card}`);
      t.expectEqual(await page.evaluate(titleCount), before, 'and leaves the count');
      t.server.world.spinOff(asker, open);
      t.server.broadcast();
      await page.waitFor('the card back', `!!${card}`);
      const told = t.server.records.spinOffSettles.length;
      await page.click('Dismiss', `${card}.querySelector('.approval-actions button:last-child')`);
      await page.waitFor('the card to go', `!${card}`);
      for (let tries = 0; tries < 40 && t.server.records.spinOffSettles.length === told; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      t.expectEqual(t.server.records.spinOffSettles.slice(told).map((each) => each.how), ['dismissed'], 'Dismiss is sent to the server');
      t.server.world.spinOff(asker, undefined);
      t.server.broadcast();
    });

    await t.step("a hand-off's card offers Clear and continue for a running job, and End session for an interactive one, and sends nothing (W168)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const look = (): Promise<{ buttons: string[]; note: string; left: number; right: number; listScrollsSideways: boolean }> =>
        page.evaluate(`(() => {
          const li = ${card};
          const r = li.getBoundingClientRect();
          const list = document.querySelector('.session-list');
          return { buttons: [...li.querySelectorAll('.approval-actions button')].map((b) => b.textContent.trim()), note: li.querySelector('.approval-note').textContent, left: r.left, right: r.right, listScrollsSideways: list.scrollWidth > list.clientWidth + 0.5 };
        })()`);
      t.server.clearRecords();
      const job = t.server.world.byName(NAMES.running);
      // Idle, so Clear and continue is on (W232).
      t.server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      t.server.world.spinOff(job.sessionId, handoffProposal(job.sessionId));
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      const background = await look();
      t.expect(!(await page.evaluate<boolean>(`!!${card}.querySelector('[data-clear-wait]')`)), 'an idle job: no reason, Clear and continue on');
      t.expectEqual(background.buttons, ['Clear and continue', 'Start new session…', 'Open session', 'Dismiss'], 'Clear and continue, Start new session, Open session and Dismiss');
      t.expect(background.note.includes('Clear and continue types /clear'), 'its note says what it types', background);
      t.expect(background.left >= 0 && background.right <= t.viewport.width && !background.listScrollsSideways, 'inside the window, nothing scrolls sideways', background);
      await t.shot('handoff-job');
      // W217 option A: a hand-off held at the cap on automatic continues says so on the card.
      const proposal = handoffProposal(job.sessionId);
      t.server.world.autoContinue(job.sessionId, { kind: 'held', key: proposal.key, cap: 3 });
      t.server.broadcast();
      await page.waitFor('the cap note', `!!${card}?.querySelector('[data-auto-continue]')`);
      const held = await page.evaluate<{ text: string; left: number; right: number }>(`(() => { const p = ${card}.querySelector('[data-auto-continue]'); const r = p.getBoundingClientRect(); return { text: p.textContent, left: r.left, right: r.right }; })()`);
      t.expect(held.text.startsWith('Not continued automatically: pitwall has already continued this thread 3 times in a row'), 'the card says the cap held it', held);
      t.expect(held.left >= 0 && held.right <= t.viewport.width, 'the cap note is inside the window', held);
      await t.shot('handoff-auto-held');
      // A continue with no click: a toast says so.
      t.server.world.autoContinue(job.sessionId, { kind: 'continued', from: job.sessionId, at: new Date().toISOString(), inRow: 1 });
      t.server.broadcast();
      await page.waitFor('the automatic continue toast', `[...document.querySelectorAll('.toast-message')].some((toast) => toast.textContent.includes('automatically, with no click (1 in a row)'))`);
      await t.shot('handoff-auto-toast');
      // Dismissed, so it covers nothing the later steps click.
      await page.evaluate(`[...document.querySelectorAll('.toast')].find((toast) => toast.textContent.includes('with no click'))?.querySelector('.toast-dismiss')?.click()`);
      await page.waitFor('the toast to go', `![...document.querySelectorAll('.toast-message')].some((toast) => toast.textContent.includes('with no click'))`);
      t.server.world.autoContinue(job.sessionId, undefined);
      t.server.world.spinOff(job.sessionId, undefined);
      t.server.world.need(job.sessionId, { state: 'working', status: undefined });
      const talker = t.server.world.byName(NAMES.conversation);
      t.server.world.spinOff(talker.sessionId, handoffProposal(talker.sessionId));
      t.server.broadcast();
      await page.waitFor('the interactive session’s card', `${card}?.querySelector('h4')?.textContent.startsWith(${JSON.stringify(NAMES.conversation)})`);
      const interactive = await look();
      t.expectEqual(interactive.buttons, ['Start new session…', 'End session…', 'Open session', 'Dismiss'], 'Start new session, End session, Open session and Dismiss');
      t.expect(interactive.left >= 0 && interactive.right <= t.viewport.width && !interactive.listScrollsSideways, 'inside the window, nothing scrolls sideways', interactive);
      await t.shot('handoff-interactive');
      t.expectEqual(t.server.records.clears, [], 'nothing was sent to a session');
      t.expectEqual(t.server.records.actions, [], 'and nothing was ended');
      t.server.world.spinOff(talker.sessionId, undefined);
      t.server.broadcast();
      await page.waitFor('the card to go', `!${card}`);
    });

    await t.step("a busy job's hand-off shows Clear and continue off, with why, until the job is idle; Start new session… stays on (W232)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const look = () =>
        page.evaluate<{ buttons: { text: string; off: boolean; describedBy: string | null }[]; wait: string | null; waitId: string | null; left: number; right: number }>(`(() => {
          const li = ${card};
          const r = li.getBoundingClientRect();
          const wait = li.querySelector('[data-clear-wait]');
          return {
            buttons: [...li.querySelectorAll('.approval-actions button')].map((b) => ({ text: b.textContent.trim(), off: b.getAttribute('aria-disabled') === 'true', describedBy: b.getAttribute('aria-describedby') })),
            wait: wait ? wait.textContent : null, waitId: wait ? wait.id : null, left: r.left, right: r.right,
          };
        })()`);
      t.server.clearRecords();
      const job = t.server.world.byName(NAMES.running);
      // The case W232 came from: listed working and busy, its turn ended, a Monitor and an artifact watch still running.
      t.server.world.need(job.sessionId, { state: 'working', status: 'busy', jobTasks: { running: 2, kinds: ['monitor', 'artifact_watch'], turnEnded: true } });
      t.server.world.spinOff(job.sessionId, handoffProposal(job.sessionId));
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}?.querySelector('[data-clear-wait]')`);
      const busy = await look();
      const clear = busy.buttons.find((b) => b.text === 'Clear and continue');
      const start = busy.buttons.find((b) => b.text === 'Start new session…');
      t.expect(busy.wait?.startsWith('The job’s turn has ended, but it still runs 1 monitor and 1 artifact watch.') === true, 'the card says the turn ended and what still runs', busy);
      t.expect(clear?.off === true && clear.describedBy === busy.waitId, 'Clear and continue is off, described by the reason', busy);
      t.expect(start?.off === false, 'Start new session… stays on', busy);
      t.expect(busy.left >= 0 && busy.right <= t.viewport.width, 'inside the window', busy);
      await t.shot('handoff-job-busy');
      // No click here: the pointer would stay over the list and show a later step's tooltip at 375 px. A click on
      // the off button sending nothing is ClearAndContinue.test.tsx's.
      t.expectEqual(t.server.records.clears, [], 'nothing was sent');
      // W262: once only a Monitor runs after the turn ended (listed done and busy), Clear and continue is on and says the Monitor keeps running.
      t.server.world.need(job.sessionId, { state: 'done', status: 'busy', jobTasks: { running: 1, kinds: ['monitor'], turnEnded: true } });
      t.server.broadcast();
      await page.waitFor('the Monitor note', `!!${card}?.querySelector('[data-clear-keeps]')`);
      const monitor = await look();
      const keeps = await page.evaluate<string | null>(`${card}.querySelector('[data-clear-keeps]')?.textContent ?? null`);
      t.expect(monitor.wait === null && monitor.buttons.find((b) => b.text === 'Clear and continue')?.off === false, 'Clear and continue is on with only a Monitor running', monitor);
      t.expectEqual(keeps, 'The job’s Monitor keeps running after /clear, and its events go to the cleared session.', 'the card says the Monitor keeps running');
      t.expect(monitor.left >= 0 && monitor.right <= t.viewport.width, 'inside the window', monitor);
      await t.shot('handoff-job-monitor');
      // Once the job is idle, the reason goes and Clear and continue is on.
      t.server.world.need(job.sessionId, { state: 'done', status: 'idle', jobTasks: undefined });
      t.server.broadcast();
      await page.waitFor('the reason to go', `!${card}?.querySelector('[data-clear-wait]')`);
      const idle = await look();
      t.expect(idle.buttons.find((b) => b.text === 'Clear and continue')?.off === false, 'Clear and continue is on once the job is idle', idle);
      t.server.world.spinOff(job.sessionId, undefined);
      // As the world made it: working, no status.
      t.server.world.need(job.sessionId, { state: 'working', status: undefined });
      t.server.broadcast();
      await page.waitFor('the card to go', `!${card}`);
    });

    await t.step("a hand-off the recap found shows as Handed off, and its card offers Clear and continue (W210)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      t.server.clearRecords();
      const job = t.server.world.byName(NAMES.running);
      t.server.world.spinOff(job.sessionId, recapHandoffProposal());
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      const look = await page.evaluate<{ heading: string; buttons: string[]; left: number; right: number }>(`(() => {
        const li = ${card};
        const r = li.getBoundingClientRect();
        const row = [...document.querySelectorAll('.session-list .sessions > li.session')].find((each) => each.querySelector('.session-name')?.textContent.trim() === ${JSON.stringify(NAMES.running)});
        return { heading: li.querySelector('h4').textContent, buttons: [...li.querySelectorAll('.approval-actions button')].map((b) => b.textContent.trim()), left: r.left, right: r.right };
      })()`);
      t.expectEqual(look.heading, `${NAMES.running} handed off, and can carry on in the same job`, "the heading names the session that handed off, and that it carries on in the same job");
      t.expectEqual(look.buttons, ['Clear and continue', 'Start new session…', 'Open session', 'Dismiss'], 'Clear and continue, Start new session, Open session and Dismiss');
      t.expect(look.left >= 0 && look.right <= t.viewport.width, 'inside the window', look);
      await t.shot('handoff-recap');
      // The row itself isn't in Needs you (a finished-looking row isn't); All sessions shows its badge.
      await chooseInRepoList(t, 'All sessions');
      const badge = await page.evaluate<string | null>(`([...document.querySelectorAll('.session-list .sessions > li.session')].find((each) => each.querySelector('.session-name')?.textContent.trim() === ${JSON.stringify(NAMES.running)})?.querySelector('.badge.state-handed-off')?.textContent.trim()) ?? null`);
      t.expectEqual(badge, 'Handed off', "the row's badge says Handed off");
      await t.shot('handoff-recap-row');
      await chooseInRepoList(t, 'Needs you');
      t.server.world.spinOff(job.sessionId, undefined);
      t.server.broadcast();
      await page.waitFor('the card to go', `!${card}`);
    });

    await t.step('a job that handed off is a row in Needs you itself, as Handed off, beside its card, though a monitor keeps it busy (W225)', async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const job = t.server.world.byName(NAMES.running);
      t.server.world.spinOff(job.sessionId, handoffProposal(job.sessionId));
      t.server.world.need(job.sessionId, { status: 'busy', state: 'working', needsYou: { reason: 'handed-off' } });
      t.server.broadcast();
      await page.waitFor('the card and the row', `!!${card} && !!${row(NAMES.running)}`);
      const look = await page.evaluate<{ badge: string | null; what: string | null; attention: string | null }>(`(() => {
        const li = ${row(NAMES.running)}.closest('li.session');
        return { badge: li.querySelector('[data-status]')?.textContent ?? null, what: li.querySelector('.session-what-text')?.textContent ?? null, attention: li.dataset.attention ?? null };
      })()`);
      t.expectEqual(look.badge, 'Handed off', "the row's badge says Handed off");
      t.expect(look.what?.endsWith(' · Next: Carry it on from its hand-off card.') === true, 'line 2, after its repo, points at its card', look);
      t.expectEqual(look.attention, 'true', 'the row needs you');
      await t.shot('handoff-row-needs-you');
      t.server.world.spinOff(job.sessionId, undefined);
      t.server.world.need(job.sessionId, { status: job.status, state: job.state, needsYou: undefined });
      t.server.broadcast();
      await page.waitFor('the card and the row to go', `!${card} && !${row(NAMES.running)}`);
    });

    await t.step('rows are two lines: name, title and status; then where and what', async () => {
      await chooseInRepoList(t, 'All sessions');
      const rows = await page.evaluate<Array<{ name: string; height: number; line1: number; line2: number; what: string }>>(`[...document.querySelectorAll('.session-list .sessions > li.session')].filter((li) => !li.closest('[hidden]')).map((li) => {
        const lineHeight = (el) => parseFloat(getComputedStyle(el).lineHeight);
        const one = li.querySelector('.session-line'), two = li.querySelector('.session-what');
        return { name: li.querySelector('.session-name').textContent.trim(), height: Math.round(li.getBoundingClientRect().height), line1: Math.round(one.getBoundingClientRect().height / lineHeight(li.querySelector('.session-name'))), line2: two ? Math.round(two.getBoundingClientRect().height / lineHeight(two)) : 0, what: two?.textContent ?? '' };
      })`);
      // Nine unfinished sessions, the ended one that owns an open PR (W106), and five PR rows.
      t.expect(rows.length === 15, 'fifteen rows under ~/code', rows.length);
      const tall = rows.filter((each) => each.line1 > 1 || each.line2 !== 1);
      t.expect(tall.length === 0, 'every row is one line of name and status, and one of where and what', tall);
      const where = rows.filter((each) => !/^(demo-app|api-server|event-relay|example\/sdk-docs) · /.test(each.what));
      t.expect(where.length === 0, "line 2 starts with the row's group in All sessions", where);
      const asked = rows.find((each) => each.name === NAMES.asked);
      t.expect(asked?.what.includes('Asked: Should I retry'), 'a session that asked shows its question on line 2', asked);
    });

    await t.step("a row's time has a fixed slot, right-aligned, so the badges beside it line up whatever the time's width", async () => {
      await chooseInRepoList(t, 'All sessions');
      // Each shown row with a status badge: its badge's right edge, its time's text and the box of its slot and its text.
      const rows = await page.evaluate<Array<{ name: string; time: string; badgeRight: number; slotLeft: number; slotRight: number; slotWidth: number; textRight: number; textWidth: number }>>(`[...document.querySelectorAll('.session-list .sessions > li.session')].filter((li) => !li.closest('[hidden]') && li.querySelector('.session-line .badge[data-status]') && li.querySelector('time.activity')).map((li) => {
        const badge = li.querySelector('.session-line .badge[data-status]').getBoundingClientRect();
        const time = li.querySelector('time.activity');
        const slot = time.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(time);
        const text = range.getBoundingClientRect();
        return { name: li.querySelector('.session-name').textContent.trim(), time: time.textContent, badgeRight: Math.round(badge.right), slotLeft: Math.round(slot.left), slotRight: Math.round(slot.right), slotWidth: Math.round(slot.width), textRight: Math.round(text.right), textWidth: Math.round(text.width) };
      })`);
      t.expect(rows.length >= 4, 'rows with a badge and a time', rows);
      const widths = new Set(rows.map((each) => each.textWidth));
      t.expect(widths.size >= 2, 'times of different widths, such as "3m ago" and "12m ago"', rows.map(({ time, textWidth }) => ({ time, textWidth })));
      t.expectEqual([...new Set(rows.map((each) => each.badgeRight))].length, 1, "every badge's right edge at the same x");
      t.expectEqual([...new Set(rows.map((each) => each.slotWidth))].length, 1, 'every time in a slot of the same width');
      const unaligned = rows.filter((each) => Math.abs(each.textRight - each.slotRight) > 1);
      t.expect(unaligned.length === 0, 'each time right-aligned in its slot', unaligned);
      const header = await page.evaluate<{ width: number; min: number; textRight: number; right: number } | null>(`(() => {
        const el = document.querySelector('header time.updated');
        if (!el) return null;
        const box = el.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        return { width: Math.round(box.width), min: Math.round(parseFloat(getComputedStyle(el).minWidth)), textRight: Math.round(range.getBoundingClientRect().right), right: Math.round(box.right) };
      })()`);
      t.expect(header !== null && header.width === header.min && Math.abs(header.textRight - header.right) <= 1, 'the header\'s "updated" time in its own fixed slot, right-aligned', header);
    });

    await t.step('the filter narrows the list, and Escape clears it', async () => {
      await page.click('the filter field', FIELD);
      await page.type('export');
      await page.waitFor('the filter to apply', `${rowNames}.length === 1`);
      t.expectEqual(await page.evaluate(rowNames), [NAMES.running], 'only the session whose name matches');
      t.expectEqual(await page.evaluate(SUMMARY), '1 of 24 sessions', 'the summary says what the filter hides');
      t.expect(await page.evaluate(`!!document.querySelector('.session-list .filter-clear')`), 'the field has a clear button');
      t.expectEqual(await page.evaluate(`document.querySelector('.session-list .filter-clear')?.getAttribute('aria-label')`), 'Clear text', "named Clear text, not one letter from Clear filters, which shows beside it (W91's review)");
      await page.key('Escape');
      await page.waitFor('the filter to clear', `${FIELD}.value === '' && ${rowNames}.length === 10`);
      t.expectEqual(await page.evaluate(SUMMARY), '24 sessions', 'the summary is whole again');
    });

    await t.step('the Background chip lists background sessions alone', async () => {
      await page.click('Background', chip('Background'));
      t.expectEqual(await page.evaluate(`${chip('Background')}.getAttribute('aria-pressed')`), 'true', 'the chip is pressed');
      await page.waitFor('the chip to apply', `${rowNames}.length === 4`);
      t.expectEqual([...(await page.evaluate<string[]>(rowNames))].sort(), [...BACKGROUND].sort(), 'the running background sessions');
      await t.shot('chip-background');
      await page.click('Background', chip('Background'));
      await page.waitFor('the chip to clear', `${rowNames}.length === 10`);
    });

    // W75: the field on a line of its own, then the chips, Clear filters and Sort, at every width, and
    // turning a filter on or off moves none of it, nor line 1 above it, nor the rows below (Phil,
    // 2026-10-27: "selecting a filter changes the alignment/rows").
    let unfiltered: Boxes = {};

    /** Turns Interactive on, adds text, then presses Clear filters, and checks at each that nothing moved from `before`. */
    const filterThenClear = async (before: Boxes, shot?: string): Promise<void> => {
      await page.click('Interactive', chip('Interactive'));
      await page.waitFor('Interactive on, and Clear filters', `${chip('Interactive')}.getAttribute('aria-pressed') === 'true' && !!${CLEAR_FILTERS}`);
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], "with Interactive on, nothing moved, Clear filters in its room's place");
      if (shot) await t.shot(shot);

      await page.click('the filter field', FIELD);
      await page.type('pitwall');
      await page.waitFor("the text, and the field's clear button", `${FIELD}.value === 'pitwall' && !!document.querySelector('.session-list .filter-clear')`);
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], 'with text as well, nothing moved');

      await page.click('Clear filters', CLEAR_FILTERS);
      await page.waitFor('the filters to clear', `${FIELD}.value === '' && ${chip('Interactive')}.getAttribute('aria-pressed') === 'false' && !${CLEAR_FILTERS}`);
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], 'with the filters cleared, everything is where it started');
    };

    await t.step('the filter bar: the field on a line of its own, its placeholder whole, then the chips and Sort at the right', async () => {
      unfiltered = await page.evaluate<Boxes>(headBoxes);
      const { 'the bar': bar, 'the field': field, Interactive, Background, Sort } = unfiltered;
      t.expect(bar && field && Interactive && Background && Sort, 'the bar, the field, both chips and Sort', unfiltered);
      if (!bar || !field || !Interactive || !Background || !Sort) return;
      t.expect(Math.abs(field.width - bar.width) <= 0.5, "the field is the bar's whole width", { field: field.width, bar: bar.width });
      const others = { Interactive, Background, Sort };
      const beside = Object.entries(others).filter(([, box]) => box.top < field.top + field.height);
      t.expect(beside.length === 0, "nothing shares the field's line", beside);
      t.expect(Math.abs(Interactive.top - Background.top) <= 0.5 && Background.left > Interactive.left, 'the chips share the next line, in order', { Interactive, Background });
      t.expect(Math.abs(Sort.left + Sort.width - (bar.left + bar.width)) <= 0.5, "Sort ends at the bar's right edge", { Sort, bar });
      t.expect(Sort.top >= Interactive.top - 4, "Sort is on the chips' line or after it", { Sort, Interactive });
      const placeholder = await page.evaluate<{ text: number; room: number }>(`(() => {
        const input = ${FIELD};
        const style = getComputedStyle(input);
        const context = document.createElement('canvas').getContext('2d');
        context.font = style.font;
        return { text: context.measureText(input.placeholder).width, room: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
      })()`);
      t.expect(placeholder.text <= placeholder.room, 'the placeholder shows whole, with no ellipsis', placeholder);
      await t.shot('filter-bar');
    });

    await t.step("the bar's lines at this window, and Clear filters a 24 px icon button named by its tooltip, its room the same size", async () => {
      const lines = BAR_LINES[t.viewport.name];
      t.expectEqual(await page.evaluate(barLines), lines, 'the filter bar\'s lines, with no filter on');
      const room = unfiltered['Clear filters'];
      t.expect(room && Math.abs(room.width - 24) <= 0.5 && Math.abs(room.height - 24) <= 0.5, "Clear filters' room is 24 px square", room);

      await page.click('Interactive', chip('Interactive'));
      await page.waitFor('Interactive on, and Clear filters', `!!${CLEAR_FILTERS}`);
      const button = await page.evaluate<{ text: string; icon: string | null; width: number; height: number } | null>(`(() => {
        const el = ${CLEAR_FILTERS};
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { text: el.textContent, icon: el.querySelector('svg')?.getAttribute('aria-hidden') ?? null, width: r.width, height: r.height };
      })()`);
      t.expectEqual(button?.text, '', 'no text in it: its name is its aria-label');
      t.expectEqual(button?.icon, 'true', 'its icon is hidden from assistive technology');
      t.expect(button && button.width >= 24 && button.height >= 24, 'at least 24 by 24 px, the target size (WCAG 2.5.8)', button);
      t.expectEqual(await page.evaluate(barLines), lines, "the filter bar's lines, with a filter on");

      // By keyboard: Tab from the chips reaches it, its tooltip opens on that focus, and Enter clears
      // the filters and puts focus in the field, since the button goes.
      await page.evaluate(`${chip('Has PR')}.focus()`);
      await page.key('Tab');
      t.expect(await page.evaluate(`document.activeElement === ${CLEAR_FILTERS}`), 'Tab from the last chip reaches Clear filters', await page.evaluate(`document.activeElement?.outerHTML.slice(0, 80)`));
      const tip = await page.waitFor<{ text: string; hidden: string | null }>('its tooltip', `(() => { const tip = [...document.querySelectorAll('.tooltip')].find((el) => !el.hidden); return tip && { text: tip.textContent, hidden: tip.getAttribute('aria-hidden') }; })()`);
      t.expectEqual(tip, { text: 'Clear filters', hidden: 'true' }, 'its tooltip says its name, hidden from assistive technology, which has the name');
      await page.key('Enter');
      await page.waitFor('the filters to clear', `${chip('Interactive')}.getAttribute('aria-pressed') === 'false' && !${CLEAR_FILTERS}`);
      t.expect(await page.evaluate(`document.activeElement === ${FIELD}`), 'focus is in the field');
      t.expect(await page.evaluate(`[...document.querySelectorAll('.tooltip')].every((el) => el.hidden)`), 'no tooltip is left open');
      t.expectEqual(moved(unfiltered, await page.evaluate<Boxes>(headBoxes)), [], 'with the filters cleared, everything is where it started');
    });

    await t.step('turning a chip on, then text, then Clear filters moves nothing in the header or the rows', async () => {
      await filterThenClear(unfiltered, 'filter-bar-chip-on');
    });

    await t.step('text alone, then both chips, move nothing either, and Clear filters shows in the same place', async () => {
      await page.click('the filter field', FIELD);
      await page.type('export');
      await page.waitFor('the text, and Clear filters', `${FIELD}.value === 'export' && !!${CLEAR_FILTERS}`);
      t.expectEqual(moved(unfiltered, await page.evaluate<Boxes>(headBoxes)), [], 'with text alone, nothing moved');
      await page.key('Escape');
      await page.waitFor('the text to clear', `${FIELD}.value === '' && !${CLEAR_FILTERS}`);

      await page.click('Interactive', chip('Interactive'));
      await page.click('Background', chip('Background'));
      await page.waitFor('both chips on', `${chip('Interactive')}.getAttribute('aria-pressed') === 'true' && ${chip('Background')}.getAttribute('aria-pressed') === 'true'`);
      t.expectEqual(moved(unfiltered, await page.evaluate<Boxes>(headBoxes)), [], 'with both chips on, nothing moved');
      await page.click('Interactive', chip('Interactive'));
      await page.click('Background', chip('Background'));
      await page.waitFor('both chips off', `!${CLEAR_FILTERS}`);
      t.expectEqual(moved(unfiltered, await page.evaluate<Boxes>(headBoxes)), [], 'with both off again, everything is where it started');
    });

    await t.step('Sort, a 24 px menu button, orders the rows by name, and is kept; its menu works from the keyboard', async () => {
      const button = await page.evaluate<{ name: string | null; width: number; height: number }>(`(() => { const b = ${SORT}; const r = b.getBoundingClientRect(); return { name: b.getAttribute('aria-label'), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
      t.expectEqual(button, { name: 'Sort', width: 24, height: 24 }, 'named Sort, 24 px square');
      await page.click('Sort', SORT);
      await page.waitFor('its menu', `!!${sortOption('Name')}`);
      t.expectEqual(await page.evaluate(sortChecked), 'Urgency', 'Urgency checked');
      await t.shot('sort-menu');
      await page.click('Name', sortOption('Name'));
      await page.waitFor('the menu to close', `!${sortOption('Name')}`);
      await page.settle(50);
      const names = await page.evaluate<string[]>(rowNames);
      t.expectEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), 'the rows are in name order');
      t.expectEqual(await page.evaluate(`localStorage.getItem('pitwall.sort.v1')`), 'name', 'stored');
      // From the keyboard: Enter opens it on the chosen order, Home goes to Urgency, Enter chooses it, and focus is back on Sort.
      await page.evaluate(`${SORT}.focus()`);
      await page.key('Enter');
      await page.waitFor('its menu', `!!${sortOption('Name')}`);
      t.expectEqual(await page.evaluate('document.activeElement?.textContent.trim()'), 'Name', 'focus on the chosen order');
      await page.key('Home');
      await page.key('Enter');
      await page.waitFor('the menu to close', `!${sortOption('Name')}`);
      t.expectEqual(await page.evaluate(`localStorage.getItem('pitwall.sort.v1')`), 'urgency', 'Urgency again');
      t.expectEqual(await page.evaluate(focused), 'Sort', 'focus back on Sort');
      await page.settle(50);
      // The ended pitwall-test-ended-pr owns an open PR, so it's listed with the rest (W106), last, as the least recently active.
      t.expectEqual((await page.evaluate<string[]>(rowNames)).slice(-1), [NAMES.endedPr], 'urgency puts the least recent session last');
    });

    await t.step('a star puts a session in Starred', async () => {
      const id = await page.evaluate<string>(`${row(NAMES.running)}.dataset.openSession`);
      await page.click(`the star on ${NAMES.running}`, star(NAMES.running));
      t.expectEqual(await page.evaluate(`${star(NAMES.running)}.getAttribute('aria-pressed')`), 'true', 'the star is pressed');
      t.expect(await page.evaluate(`(localStorage.getItem('pitwall.starred.v1') ?? '').includes(${q(id)})`), 'kept in localStorage, by id');
      t.expect(!(await page.evaluate(`location.search.includes('session=')`)), 'starring opens nothing');
      await chooseInRepoList(t, 'Starred');
      t.expectEqual(await page.evaluate('location.search'), '?view=starred', 'the URL');
      t.expectEqual(await page.evaluate(rowNames), [NAMES.running], 'Starred lists it, alone');
      await t.shot('starred');
    });

    await t.step('unstarred in Starred, it leaves at once', async () => {
      await page.click(`the star on ${NAMES.running}`, star(NAMES.running));
      await page.waitFor('the row to leave', `${rowNames}.length === 0`);
      t.expect(await page.evaluate(`!!document.querySelector('.session-list .empty-state')`), 'Starred shows its empty state');
      t.expect(await page.evaluate(`document.activeElement !== document.body`), 'focus stays in the page, not dropped', await page.evaluate(`document.activeElement?.className`));
    });

    await t.step('a group lists its own sessions', async () => {
      await chooseInRepoList(t, 'api-server');
      t.expectEqual(await page.evaluate('location.search'), `?repo=${API_SERVER}`, 'the URL names the group');
      t.expectEqual(await page.evaluate(listHeading), 'api-server', 'the heading');
      t.expectEqual(
        [...(await page.evaluate<string[]>(rowNames))].sort(),
        [NAMES.fromRoot, NAMES.inApi, NAMES.endedPr].sort(),
        'its sessions, the one started in the root that worked in it most included (Main repo), and the ended one that owns an open PR (W106)',
      );
      t.expect(await page.evaluate(`!!document.querySelector('.session-list button[aria-label="Hide from repo list"]')`), 'a group has Hide from repo list');
    });

    // W139 (selecting a repo or directory keeps the open session only if it's in that group).
    await t.step("a group keeps the open session only if it lists it: another group's closes the view to Select a session, and Back brings it back", async () => {
      await openFromRow(t, NAMES.inApi);
      const sessionId = await page.evaluate<string>(`new URLSearchParams(location.search).get('session')`);
      // From 900 to 999 px the view over the list reaches into the repo list, which is inert while it's
      // open and has no drawer to reach it by (docs/design-system.md, Session view), so no group can be
      // chosen with a session open there: the step checks that, as shell's does, and ends.
      if (t.layout === 'sidebar' && t.viewport.width < 1000) {
        t.expect(await page.evaluate<boolean>(`!!document.querySelector('.columns > nav.repo-list')?.closest('[inert]')`), 'below 1,000 px the repo list under the view is inert, so no group can be chosen');
        return;
      }
      await chooseInRepoList(t, 'api-server');
      t.expectEqual(await page.evaluate(viewName), NAMES.inApi, 'its own group keeps it open');
      t.expectEqual(await page.evaluate('location.search'), `?repo=${API_SERVER}&session=${sessionId}`, 'the URL keeps it');
      await chooseInRepoList(t, 'demo-app');
      await page.waitFor('the view to close', `!${VIEW}`);
      t.expectEqual(await page.evaluate('location.search'), `?repo=${DEMO_APP}`, 'the URL has the group and no session');
      t.expectEqual(await page.evaluate(listHeading), 'demo-app', 'demo-app is selected');
      const empty = await page.evaluate<string | null>(`document.querySelector('.session-view-empty')?.textContent ?? null`);
      t.expect(t.layout === 'three-columns' ? (empty ?? '').startsWith('Select a session') : empty === null, 'the third column says "Select a session" from 1,200 px', empty);
      await t.shot('group-closes-session');
      await page.evaluate('history.back()');
      await page.waitFor(`the ${NAMES.inApi} view again`, `${viewName} === ${q(NAMES.inApi)}`);
      t.expectEqual(await page.evaluate('location.search'), `?repo=${API_SERVER}&session=${sessionId}`, 'Back returns to the session and its group');
      t.expectEqual(await page.evaluate(listHeading), 'api-server', 'under api-server');
    });

    // W145 (a session started in a root's folder, or a directory in no repo, that works in one repo it cloned is listed under that repo).
    await t.step('a session started in a directory in no repo that worked in one repo it cloned is listed under that repo, and its view says where it started', async () => {
      await t.fresh({ search: '?view=all', cloned: true });
      await openRepoList(t);
      const labels = await page.evaluate<string[]>(repoLabels);
      t.expect(labels.includes('sdk-cli'), 'sdk-cli, which nothing started in, has a group', labels);
      // docs-site's only other session ended 20 days ago, so with this one moved it's listed only with Show older on.
      t.expect(!labels.includes('docs-site'), 'docs-site has no item', labels);
      await chooseInRepoList(t, 'sdk-cli');
      t.expectEqual(await page.evaluate('location.search'), `?repo=${SDK_CLI}`, 'the URL names the repo');
      t.expectEqual(await page.evaluate(rowNames), [NAMES.cloned], 'its session');
      await openFromRow(t, NAMES.cloned);
      const text = await page.evaluate<string | null>(`document.querySelector('.session-view-worked-text')?.textContent ?? null`);
      const line = text?.replace(/\s+/g, ' ').trim() ?? null;
      t.expect((line ?? '').startsWith('Started in docs-site') && (line ?? '').includes('sdk-cli'), "the view's line 3 says it started in docs-site and worked in sdk-cli", line);
      await t.shot('cloned-repo-group');
    });

    await t.step('grouped by where it started, the same session is under docs-site, and sdk-cli has no item', async () => {
      await t.fresh({ search: '?view=all', cloned: true, storage: { 'pitwall.group-by.v1': 'where-started' } });
      await openRepoList(t);
      const labels = await page.evaluate<string[]>(repoLabels);
      t.expect(labels.includes('docs-site') && !labels.includes('sdk-cli'), 'docs-site has an item, sdk-cli none', labels);
      await chooseInRepoList(t, 'docs-site');
      t.expectEqual(await page.evaluate('location.search'), `?repo=${DOCS_SITE}`, 'the URL names the directory');
      t.expectEqual(await page.evaluate(rowNames), [NAMES.cloned], 'its session, the one started there');
    });

    await t.step('two roots: a tab per root, and a badge on the one that needs you', async () => {
      await t.fresh({ search: `?view=all&root=${CODE}`, roots: 2 });
      const tabs = await page.evaluate<Array<{ label: string; selected: string | null; badge: string | null }>>(
        `[...document.querySelectorAll('header [role="tablist"][aria-label="Roots"] [role="tab"]')].map((tab) => ({ label: tab.querySelector('.root-tab-label').textContent, selected: tab.getAttribute('aria-selected'), badge: tab.querySelector('.badge-attention')?.textContent ?? null }))`,
      );
      t.expectEqual(tabs.map((each) => each.label), ['~/code', '~/oss'], 'a tab per root');
      t.expectEqual(tabs.map((each) => each.selected), ['true', 'false'], '~/code is open');
      t.expect(tabs[1]?.badge?.replace(/^, /, '') === '1 needs you', "~/oss's tab says 1 needs you", tabs[1]);
      t.expect(tabs[0]?.badge === null, 'the open tab has no badge');
      await t.shot('root-tabs');
    });

    await t.step('the other tab shows its own root', async () => {
      await page.click('the ~/oss tab', `[...document.querySelectorAll('header .root-tab')].find((tab) => tab.querySelector('.root-tab-label').textContent === '~/oss')`);
      await page.waitFor('~/oss to open', `document.querySelector('header .root-tab[aria-selected="true"] .root-tab-label')?.textContent === '~/oss'`);
      t.expect((await page.evaluate<string>('location.search')).includes(`root=${OSS}`), 'the URL names the root');
      t.expectEqual(await page.evaluate(rowNames), [NAMES.blog], "its sessions alone");
      await openRepoList(t);
      t.expectEqual(await page.evaluate(repoLabels), ['Needs you', 'All sessions', 'Starred', 'Pull requests', 'blog'], "its repo list, with the page's Pull requests");
      if (t.layout === 'drawer') await page.key('Escape');
    });

    await t.step("two roots: a session started in ~/code that changed two repos under ~/oss most stays in ~/code's tab, under api-server, its row also in them (W149)", async () => {
      await t.fresh({ search: `?repo=${API_SERVER}&root=${CODE}`, roots: 2 });
      t.expect((await page.evaluate<string[]>(rowNames)).includes(NAMES.fromRoot), 'api-server lists it', await page.evaluate(rowNames));
      const also = await page.evaluate<string | null>(`${row(NAMES.fromRoot)}?.closest('li.session')?.querySelector('.session-elsewhere')?.textContent ?? null`);
      t.expectEqual(also?.replace(/^ · /, '') ?? null, 'also in pitwall-test-a-made-up-repository-with-a-long-name +1 and 1 more repo', 'its line 2 ends "also in" the most changed, "+1", read out as "and 1 more repo"');
      // With "· 12 sub-agents running" before it: it gives way with an ellipsis, inside its row, never past it.
      const box = await page.evaluate<{ fits: boolean; inside: boolean }>(
        `(() => { const li = ${row(NAMES.fromRoot)}?.closest('li.session'); const what = li?.querySelector('.session-what'); const el = li?.querySelector('.session-elsewhere'); if (!what || !el) return { fits: false, inside: false }; const w = what.getBoundingClientRect(), e = el.getBoundingClientRect(); return { fits: li.scrollWidth <= li.clientWidth + 1, inside: e.right <= w.right + 1 }; })()`,
      );
      t.expect(box.fits && box.inside, 'line 2 fits its row, "also in" inside it', box);
      await t.shot('also-in-other-root');
    });

    await t.step('a job pinned to a worktree it entered says so: "in worktree docs-fix" on its row, and where it started in its view (W238)', async () => {
      await t.fresh({ search: '?view=all' });
      const sessionId = await page.evaluate<string>(`${row(NAMES.running2)}.dataset.openSession`);
      t.server.world.pinToWorktree(sessionId, `${DEMO_APP}/.claude/worktrees/docs-fix`, CODE);
      t.server.broadcast();
      const pinned = `${row(NAMES.running2)}?.closest('li.session')?.querySelector('.session-pinned')`;
      await page.waitFor('the row to say it', `!!${pinned}`);
      t.expectEqual((await page.evaluate<string | null>(`${pinned}?.textContent ?? null`))?.replace(/^ · /, '') ?? null, 'in worktree docs-fix', 'its line 2 ends "in worktree docs-fix"');
      const box = await page.evaluate<{ fits: boolean; inside: boolean }>(
        `(() => { const li = ${row(NAMES.running2)}?.closest('li.session'); const what = li?.querySelector('.session-what'); const el = ${pinned}; if (!li || !what || !el) return { fits: false, inside: false }; const w = what.getBoundingClientRect(), e = el.getBoundingClientRect(); return { fits: li.scrollWidth <= li.clientWidth + 1, inside: e.right <= w.right + 1 }; })()`,
      );
      t.expect(box.fits && box.inside, 'line 2 fits its row, the worktree inside it', box);
      await t.shot('worktree-pin-row');
      await openFromRow(t, NAMES.running2);
      const note = await page.evaluate<string | null>(`${VIEW}?.querySelector('.session-view-pinned')?.textContent ?? null`);
      t.expect(note?.startsWith('In worktree docs-fix, started in ~/code. ') === true, 'its view says where it is and where it started, then why it matters', note);
      await t.shot('worktree-pin-view');
    });

    await t.step('a pinned job’s hand-off offers Continue in a new session, says where it starts, and the toast names the new session (W238)', async () => {
      await t.fresh({ search: '?view=needs-you' });
      t.server.clearRecords();
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const job = t.server.world.byName(NAMES.running);
      t.server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      t.server.world.pinToWorktree(job.sessionId, `${DEMO_APP}/.claude/worktrees/docs-fix`, CODE);
      t.server.world.spinOff(job.sessionId, handoffProposal(job.sessionId));
      t.server.broadcast();
      await page.waitFor('the card', `!!${card}?.querySelector('[data-pinned-note]')`);
      const look = await page.evaluate<{ buttons: string[]; note: string; left: number; right: number; buttonsInside: boolean; listScrollsSideways: boolean }>(`(() => {
        const li = ${card};
        const r = li.getBoundingClientRect();
        const list = document.querySelector('.session-list');
        const buttons = [...li.querySelectorAll('.approval-actions button')];
        return { buttons: buttons.map((b) => b.textContent.trim()), note: li.querySelector('[data-pinned-note]').textContent, left: r.left, right: r.right, buttonsInside: buttons.every((b) => { const box = b.getBoundingClientRect(); return box.left >= r.left - 0.5 && box.right <= r.right + 0.5; }), listScrollsSideways: list.scrollWidth > list.clientWidth + 0.5 };
      })()`);
      t.expectEqual(look.buttons, ['Continue in a new session', 'Start new session…', 'Open session', 'Dismiss'], 'Continue in a new session first, in place of Clear and continue');
      t.expect(look.note.includes('pinned to worktree docs-fix') && look.note.includes('starts a new background session in ~/code, where the job started'), 'its note says where the new session starts', look);
      t.expect(look.left >= 0 && look.right <= t.viewport.width && look.buttonsInside && !look.listScrollsSideways, 'the card and its buttons inside the window, nothing scrolls sideways', look);
      await t.shot('handoff-pinned');
      t.expectEqual(t.server.records.clears, [], 'nothing sent before the click');
      await page.click('Continue in a new session', `[...${card}.querySelectorAll('.approval-actions button')].find((b) => b.textContent.trim() === 'Continue in a new session')`);
      await page.waitFor('the toast', `[...document.querySelectorAll('.toast-message')].some((toast) => toast.textContent.startsWith('Started next-item in ~/code, continuing'))`);
      t.expectEqual(t.server.records.clears.map((c) => c.status), [200], 'one request, answered with the new session');
      await t.shot('handoff-pinned-started');
    });

    await t.step('in forced colours, as a Windows contrast theme sets them, turning a filter on or off moves nothing either', async () => {
      await t.fresh({ search: '?view=all', forcedColors: true });
      t.expect(await page.evaluate(`matchMedia('(forced-colors: active)').matches`), 'forced colours are on');
      const before = await page.evaluate<Boxes>(headBoxes);
      t.expectEqual(await page.evaluate(barLines), BAR_LINES[t.viewport.name], "the filter bar's lines, as without forced colours");
      await filterThenClear(before, 'filter-bar-forced-colors');
      await page.click('Interactive', chip('Interactive'));
      await page.click('Background', chip('Background'));
      await page.waitFor('both chips on', `${chip('Background')}.getAttribute('aria-pressed') === 'true' && !!${CLEAR_FILTERS}`);
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], 'with both chips on, nothing moved');
    });

    await t.step("a group name that just fits beside the summary: the count keeps its filtered width, so line 1 doesn't wrap as a filter goes on", async () => {
      const label = EDGE_LABELS[t.viewport.name] ?? 'demo-app';
      await t.fresh({ search: `?repo=${DEMO_APP}`, labels: { [DEMO_APP]: label } });
      await page.waitFor('the name as the heading', `${listHeading} === ${q(label)}`);
      const before = await page.evaluate<Boxes>(headBoxes);
      const total = await page.evaluate<string>(SUMMARY);
      await page.click('Interactive', chip('Interactive'));
      await page.waitFor('the summary to count what the chip shows', `${SUMMARY} !== ${q(total)}`);
      t.expect(/^\d+ of \d+ sessions?$/.test(await page.evaluate<string>(SUMMARY)), 'the summary says what the filter hides', await page.evaluate(SUMMARY));
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], 'with Interactive on, nothing moved: not line 1, the bar or the rows');
      await t.shot('long-group-chip-on');
      await page.click('Clear filters', CLEAR_FILTERS);
      await page.waitFor('the filters to clear', `!${CLEAR_FILTERS}`);
      t.expectEqual(moved(before, await page.evaluate<Boxes>(headBoxes)), [], 'with the filters cleared, everything is where it started');
    });
  },
};

export default part;
