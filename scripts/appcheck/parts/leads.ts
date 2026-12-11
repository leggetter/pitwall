// Leads and workers (W218; docs/design-system.md, 4: Leads and workers): a lead's row with "Lead", its
// count and a caret; its workers indented under it with a guide line, one from another repo named; the
// caret closing them, with the most urgent state on the lead's row, and opening them again after a
// reload; the pointer a worker leaves in its own repo group; "under <lead>" in Needs you; the session
// view's menu items and Report to…'s dialog; and a worker's "worker for <lead>" line. Nothing overflows.
// W218 piece 2: the paragraph Start a worker… adds after the prompt, shown above New session's fields;
// Report to…'s second step, Send for a running session, background or interactive (W226), and Copy message for
// one that isn't running; and a
// worker's "reported HH:MM" on its row, which opens it on its Conversation tab.

import { DEMO_APP_WEB, NAMES, SPIN_OFF_PROMPT, SPIN_OFF_WORKER } from '../fixtures.js';
import { fingerprint } from '../../../src/shared/fingerprint.js';
import type { Part } from '../runner.js';
import { briefText } from '../server.js';
import { attachStatus, chooseInRepoList, DIALOG, dialogButton, dialogName, openFinished, openFromRow, row, VIEW, toasts, viewClose, viewName, viewTab } from './_dom.js';

const q = JSON.stringify;
const LEAD = NAMES.conversation;
const CARET = `document.querySelector(${q(`.session-list button[aria-label="Workers of ${LEAD}"]`)})`;
const LEAD_ROW = `${row(LEAD)}?.closest('li.session')`;
const WORKERS = `document.querySelector('.session-list ul.lead-workers')`;
const BRIEF_IN_DIALOG = `${DIALOG}?.querySelector('.worker-brief-text')`;
const LINKED = `${DIALOG}?.querySelector('.report-to-linked')`;
const REFUSED = `${DIALOG}?.querySelector('.tell-worker-refused')`;
const POINTER = `document.querySelector('.session-list [data-lead-pointer]')`;
const MENU_BUTTON = `${VIEW}?.querySelector('button[aria-label="Session actions"]')`;
const ITEMS = `[...(${VIEW}?.querySelectorAll('[role="menu"] [role="menuitem"]') ?? [])].map((item) => item.textContent.trim())`;
const menuItem = (label: string) => `[...(${VIEW}?.querySelectorAll('[role="menuitem"]') ?? [])].find((item) => item.textContent.trim() === ${q(label)})`;
/** Whether anything in the list is wider than the list. */
const OVERFLOW = `(() => { const list = document.querySelector('.session-list-body'); return list.scrollWidth > list.clientWidth + 1; })()`;

const part: Part = {
  name: 'leads',
  title: 'Leads and workers: a lead’s workers indented under it, the caret open and closed through a reload, the pointer in a worker’s own repo, under <lead> in Needs you, the menu items, Report to… and worker for <lead>, the worker’s paragraph in Start a worker… and Report to…’s second step, and reported HH:MM',
  async run(t) {
    const { page, server } = t;
    const id = (name: string) => server.world.byName(name).sessionId;
    const setUp = async (search: string) => {
      await t.fresh({ search, prs: 'off' });
      // pitwall-test-api leads three: one in demo-app, one in demo-app that needs you, one in api-server.
      server.world.leads(id(LEAD), [id(NAMES.running2), id(NAMES.waiting), id(NAMES.inApi)]);
      server.broadcast();
    };
    // At 375 the view covers the list, so close it before the next row.
    const closeView = async () => {
      await page.click('Close', viewClose);
      await page.waitFor('the view to close', `!${VIEW}`);
    };

    await t.step('a lead’s workers are indented under it, open, the one from api-server named', async () => {
      await setUp('?view=needs-you');
      await chooseInRepoList(t, 'demo-app');
      await page.waitFor('the lead’s caret', `!!${CARET}`);
      const state = await page.evaluate<Record<string, unknown>>(`(() => ({
        expanded: ${CARET}.getAttribute('aria-expanded'),
        badge: ${LEAD_ROW}.querySelector('.session-lead-badge')?.textContent,
        count: ${LEAD_ROW}.querySelector('.session-lead-workers')?.textContent,
        workers: [...${WORKERS}.querySelectorAll('[data-open-session]')].map((b) => b.textContent.trim()),
        repo: [...${WORKERS}.querySelectorAll('li.session')].map((li) => li.querySelector('.session-group')?.textContent ?? null),
        indented: ${WORKERS}.querySelector('li.session .session-open').getBoundingClientRect().left > ${row(LEAD)}.getBoundingClientRect().left,
        // How far the guide line's middle is from the caret's.
        offset: (() => { const c = ${CARET}.getBoundingClientRect(); const line = ${WORKERS}.getBoundingClientRect().left + parseFloat(getComputedStyle(${WORKERS}, '::before').left) + 0.5; return Math.abs(c.left + c.width / 2 - line); })(),
      }))()`);
      t.expectEqual(state.expanded, 'true', 'open by default');
      t.expectEqual([state.badge, state.count], ['Lead', '3 workers'], 'Lead, and the count first on line 2');
      t.expectEqual(state.workers, [NAMES.running2, NAMES.waiting, NAMES.inApi], 'its workers, oldest link first');
      t.expectEqual(state.repo, [null, null, 'api-server'], 'only the one from another repo is named');
      t.expect(state.indented === true, 'the workers are indented');
      t.expect((state.offset as number) <= 1, 'the guide line is under the caret', String(state.offset));
      t.expect(!(await page.evaluate<boolean>(OVERFLOW)), 'nothing overflows the list');
      await t.shot('open');
    });

    await t.step('the caret closes them, and the lead’s row says one needs you; closed after a reload', async () => {
      await page.click('the caret', CARET);
      await page.waitFor('closed', `${CARET}.getAttribute('aria-expanded') === 'false'`);
      t.expect(await page.evaluate<boolean>(`${WORKERS}.hidden`), 'the workers are hidden');
      t.expectEqual(await page.evaluate(`${LEAD_ROW}.querySelector('.session-lead-workers')?.textContent`), '3 workers, 1 needs you', 'the most urgent state');
      await t.shot('closed');
      await page.reload();
      server.world.leads(id(LEAD), [id(NAMES.running2), id(NAMES.waiting), id(NAMES.inApi)]);
      server.broadcast();
      await page.waitFor('the lead’s caret', `!!${CARET}`);
      t.expectEqual(await page.evaluate(`${CARET}.getAttribute('aria-expanded')`), 'false', 'still closed');
      await page.click('the caret', CARET);
      await page.waitFor('open', `${CARET}.getAttribute('aria-expanded') === 'true'`);
    });

    await t.step('api-server keeps a pointer to the worker under its lead', async () => {
      await chooseInRepoList(t, 'api-server');
      await page.waitFor('the pointer', `!!${POINTER}`);
      t.expectEqual(await page.evaluate(`${POINTER}.textContent`), `${NAMES.inApi}↳ under ${LEAD} (demo-app)`, 'the pointer, in words');
      t.expect(!(await page.evaluate<boolean>(OVERFLOW)), 'nothing overflows the list');
      await t.shot('pointer');
    });

    await t.step('Needs you says which lead a worker is under', async () => {
      await setUp('?view=needs-you');
      const group = `${row(NAMES.waiting)}?.closest('li.session')?.querySelector('.session-group')?.textContent`;
      await page.waitFor('under the lead', `(${group} ?? '').includes('under')`);
      const label = await page.evaluate(group);
      t.expectEqual(label, `demo-app · under ${LEAD}`, 'under the lead');
      t.expect(!(await page.evaluate<boolean>(`!!${POINTER}`)), 'no pointers');
    });

    await t.step('the lead’s menu has Start a worker… and Not a lead; a worker’s view says whose it is', async () => {
      await setUp('?view=all');
      await page.waitFor('the lead’s caret', `!!${CARET}`);
      await openFromRow(t, LEAD);
      await page.click('Session actions', MENU_BUTTON);
      const items = await page.evaluate<string[]>(ITEMS);
      t.expect(items.includes('Start a worker…') && items.includes('Not a lead'), 'the lead’s items', items.join(', '));
      await page.click('Session actions', MENU_BUTTON);
      await closeView();
      await openFromRow(t, NAMES.running2);
      const line = `${VIEW}?.querySelector('[data-worker-for]')`;
      await page.waitFor('worker for', `!!${line}`);
      t.expectEqual(await page.evaluate(`${line}.textContent`), `worker for ${LEAD}`, 'worker for the lead');
      await t.shot('worker-view');
      await page.click('the lead’s link', `${line}.querySelector('button')`);
      await page.waitFor('the lead’s view', `${viewName} === ${q(LEAD)}`);
      await closeView();
    });

    await t.step('Report to… lists the leads in a radio group', async () => {
      await openFromRow(t, NAMES.running);
      await page.click('Session actions', MENU_BUTTON);
      const items = await page.evaluate<string[]>(ITEMS);
      t.expect(items.includes('Make lead') && items.includes('Report to…'), 'Make lead and Report to…', items.join(', '));
      await t.shot('menu');
      await page.click('Report to…', menuItem('Report to…'));
      await page.waitFor('the dialog', `${dialogName} === 'Report to a lead'`);
      const radios = await page.evaluate<string[]>(`[...${DIALOG}.querySelectorAll('.radio-option label')].map((l) => l.textContent)`);
      t.expectEqual(radios, [LEAD], 'the one lead');
      await t.shot('report-to');
      await page.click('Report to lead', dialogButton('Report to lead'));
      await page.waitFor('the second step', `${dialogName} === 'Tell it where to report' && !!${BRIEF_IN_DIALOG}`);
      const step = await page.evaluate<Record<string, unknown>>(`(() => ({
        text: ${BRIEF_IN_DIALOG}.textContent,
        copy: !!${dialogButton('Copy message')},
        send: !!${dialogButton('Send')},
        boxed: getComputedStyle(${BRIEF_IN_DIALOG}).backgroundColor !== getComputedStyle(${DIALOG}).backgroundColor,
        wide: ${DIALOG}.scrollWidth > ${DIALOG}.clientWidth + 1,
      }))()`);
      t.expectEqual(step.text, briefText(LEAD), 'the server’s paragraph, as it is');
      t.expectEqual(await page.evaluate(`${LINKED}?.textContent`), `pitwall now lists ${NAMES.running} under ${LEAD}.`, 'the link is saved, said first (W253)');
      t.expectEqual([step.copy, step.send], [false, true], 'a running background session gets Send, not Copy message (W226)');
      t.expect(step.boxed === true, 'the paragraph sits in its quiet box');
      t.expect(step.wide === false, 'nothing overflows the dialog');
      t.expectEqual(server.records.relays.length, 0, 'nothing sent before Send');
      await t.shot('tell-worker-background-send');
      await page.click('Send', dialogButton('Send'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.relays, [{ name: NAMES.running, length: briefText(LEAD).length }], 'the paragraph, sent once to the background session');
      await page.waitFor('the toast', `${toasts}.includes(${q(`Sent to ${NAMES.running}.`)})`);
      await page.evaluate(`document.querySelectorAll('.toasts .toast:not(.leaving) .toast-dismiss').forEach((b) => b.click())`);
      await page.waitFor('the toasts to go', `${toasts}.length === 0`);
      server.records.relays.length = 0;
      await closeView();
    });

    await t.step('Report to… on a background session that isn’t running offers Copy message, not Send (W226)', async () => {
      await openFinished(t);
      await openFromRow(t, NAMES.finished);
      await page.click('Session actions', MENU_BUTTON);
      await page.click('Report to…', menuItem('Report to…'));
      await page.waitFor('the dialog', `${dialogName} === 'Report to a lead'`);
      await page.click('Report to lead', dialogButton('Report to lead'));
      await page.waitFor('the second step', `${dialogName} === 'Tell it where to report' && !!${BRIEF_IN_DIALOG}`);
      const step = await page.evaluate<Record<string, unknown>>(`(() => ({ copy: !!${dialogButton('Copy message')}, send: !!${dialogButton('Send')}, wide: ${DIALOG}.scrollWidth > ${DIALOG}.clientWidth + 1 }))()`);
      t.expectEqual([step.copy, step.send, step.wide], [true, false, false], 'Copy message, no Send, nothing overflows');
      await t.shot('tell-worker-copy');
      await page.click('Done', dialogButton('Done'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      await closeView();
    });

    await t.step('Report to… takes a lead named with an emoji, and names the character it can’t use, after saying the link is saved (W253)', async () => {
      const reportFinished = async () => {
        await openFromRow(t, NAMES.finished);
        await page.click('Session actions', MENU_BUTTON);
        await page.click('Report to…', menuItem('Report to…'));
        await page.waitFor('the dialog', `${dialogName} === 'Report to a lead'`);
        await page.click('Report to lead', dialogButton('Report to lead'));
        await page.waitFor('the second step', `${dialogName} === 'Tell it where to report' && !!(${BRIEF_IN_DIALOG} || ${REFUSED})`);
      };
      const done = async () => {
        await page.click('Done', dialogButton('Done'));
        await page.waitFor('the dialog to close', `!${DIALOG}`);
        await closeView();
      };
      const leadId = id(LEAD);
      const starred = `${LEAD} ⭐`;
      server.world.rename(leadId, starred);
      server.broadcast();
      await reportFinished();
      t.expectEqual(await page.evaluate(`${BRIEF_IN_DIALOG}?.textContent`), briefText(starred), 'an emoji in the lead’s name: the paragraph, as it is');
      t.expectEqual(await page.evaluate(`${LINKED}?.textContent`), `pitwall now lists ${NAMES.finished} under ${starred}.`, 'the link is saved, with the emoji');
      await t.shot('tell-worker-emoji-lead');
      await done();

      const colon = `${LEAD}: main`;
      server.world.rename(leadId, colon);
      t.allow(new RegExp(`/api/sessions/${id(NAMES.finished)}/worker-brief$`), 'the 409 for a lead’s name with “:” this step asks for');
      server.broadcast();
      await reportFinished();
      const shown = await page.evaluate<Record<string, unknown>>(`(() => ({
        linked: ${LINKED}?.textContent,
        refused: ${REFUSED}?.textContent,
        order: !!${LINKED} && !!${REFUSED} && !!(${LINKED}.compareDocumentPosition(${REFUSED}) & Node.DOCUMENT_POSITION_FOLLOWING),
        brief: !!${BRIEF_IN_DIALOG},
        send: !!${dialogButton('Send')},
        wide: ${DIALOG}.scrollWidth > ${DIALOG}.clientWidth + 1,
      }))()`);
      t.expectEqual(shown.linked, `pitwall now lists ${NAMES.finished} under ${colon}.`, 'the link is saved, said first');
      t.expect(String(shown.refused).includes('its name has “:” (U+003A)') && String(shown.refused).endsWith('Rename the lead with /rename, then run Report to… again.'), 'the refusal names “:” (U+003A) and says to /rename, then run Report to… again', String(shown.refused));
      t.expectEqual([shown.order, shown.brief, shown.send, shown.wide], [true, false, false, false], 'confirmation above the refusal, no paragraph, no Send, nothing overflows');
      await t.shot('tell-worker-named-character');
      await done();
      server.world.rename(leadId, LEAD);
      server.broadcast();
    });

    await t.step('Report to… on an interactive session offers Send, which sends the paragraph through the relay', async () => {
      await openFromRow(t, NAMES.asked);
      await page.click('Session actions', MENU_BUTTON);
      await page.click('Report to…', menuItem('Report to…'));
      await page.waitFor('the dialog', `${dialogName} === 'Report to a lead'`);
      await page.click('Report to lead', dialogButton('Report to lead'));
      await page.waitFor('the second step', `${dialogName} === 'Tell it where to report' && !!${dialogButton('Send')}`);
      t.expectEqual(server.records.relays.length, 0, 'nothing sent before Send');
      await t.shot('tell-worker-send');
      await page.click('Send', dialogButton('Send'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.relays, [{ name: NAMES.asked, length: briefText(LEAD).length }], 'the paragraph, sent once');
      await page.waitFor('the toast', `${toasts}.includes(${q(`Sent to ${NAMES.asked}.`)})`);
      // At 375 the toasts cover the dialogs' buttons that follow: Report to…'s and this one.
      await page.evaluate(`document.querySelectorAll('.toasts .toast:not(.leaving) .toast-dismiss').forEach((b) => b.click())`);
      await page.waitFor('the toasts to go', `${toasts}.length === 0`);
      await closeView();
    });

    await t.step('Start a worker… shows the paragraph it adds after the prompt, above New session’s fields', async () => {
      await openFromRow(t, LEAD);
      await page.click('Session actions', MENU_BUTTON);
      await page.click('Start a worker…', menuItem('Start a worker…'));
      await page.waitFor('New session with the paragraph', `${dialogName} === 'New session' && !!${DIALOG}.querySelector('[data-worker-brief="ok"]')`);
      const notice = await page.evaluate<Record<string, unknown>>(`(() => { const n = ${DIALOG}.querySelector('[data-worker-brief="ok"]'); return {
        label: n.querySelector('.field-label')?.textContent,
        text: n.querySelector('.worker-brief-text')?.textContent,
        above: n.getBoundingClientRect().top < ${DIALOG}.querySelector('textarea').getBoundingClientRect().top,
      }; })()`);
      t.expectEqual([notice.label, notice.text], ['Added after your prompt', briefText(LEAD)], 'the label and the paragraph');
      t.expect(notice.above === true, 'above the first prompt');
      t.expect((await page.evaluate(`${dialogButton('Start session')}?.getAttribute('aria-disabled')`)) === null, 'Start session is on once the paragraph is in');
      await t.shot('start-worker');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      await closeView();
    });

    await t.step('Report to… lists only a trusted lead; one only by its own transcript’s word isn’t listed (the review’s F2)', async () => {
      // pitwall-test-ended-asked becomes a lead only by its transcript's word: not in Report to…; its own menu offers Confirm as lead (Leads.test.tsx).
      server.world.leads(id(NAMES.endedAsked), [], true, false);
      server.broadcast();
      await openFromRow(t, NAMES.asked);
      await page.click('Session actions', MENU_BUTTON);
      await page.click('Report to…', menuItem('Report to…'));
      await page.waitFor('the dialog', `${dialogName} === 'Report to a lead'`);
      const radios = await page.evaluate(`[...${DIALOG}.querySelectorAll('.radio-option label')].map((l) => l.textContent)`);
      t.expectEqual(radios, [LEAD], 'only the trusted lead');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      await closeView();
    });

    await t.step('Start a worker… sends the lead and the name its paragraph showed (the review’s F3)', async () => {
      await openFromRow(t, LEAD);
      await page.click('Session actions', MENU_BUTTON);
      await page.click('Start a worker…', menuItem('Start a worker…'));
      await page.waitFor('New session with the paragraph', `${dialogName} === 'New session' && !!${DIALOG}.querySelector('[data-worker-brief="ok"]')`);
      await page.click('First prompt', `${DIALOG}.querySelector('textarea')`);
      await page.type('A made-up task for the worker.');
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      const spawned = server.records.spawns.at(-1);
      t.expectEqual([spawned?.lead, spawned?.leadName], [id(LEAD), LEAD], 'the lead and its name');
      // Once listed, the worker's view opens in place of the lead's.
      await page.waitFor('the worker’s view', `!!${viewName} && ${viewName} !== ${q(LEAD)}`, 8000);
      await page.evaluate(`document.querySelectorAll('.toasts .toast:not(.leaving) .toast-dismiss').forEach((b) => b.click())`);
      await closeView();
    });

    await t.step('a spin-off block with reports-back says "Worker: reports to <lead> when done"; Start opens Start a worker… with the rule and the paragraph, and the spawn names the lead (W218 piece 3)', async () => {
      const body = ['folder: ' + DEMO_APP_WEB, 'name: pitwall-test-spin-off', 'reports-back: yes', 'prompt:', ...SPIN_OFF_PROMPT.split('\n')];
      const at = new Date().toISOString();
      server.world.blockMessages(id(LEAD), [{ kind: 'assistant', markdown: true, at, text: ['A worker for this lead.', '', '```spin-off', ...body, '```'].join('\n'), spinOffs: [{ spinOff: SPIN_OFF_WORKER, lines: body.length, check: fingerprint(body.join('\n')) }] }]);
      // As in life, the block ends the session's newest message, so it is its current proposal too, which Start settles.
      server.world.spinOff(id(LEAD), SPIN_OFF_WORKER);
      server.broadcast();
      await openFromRow(t, LEAD);
      const card = `${VIEW}?.querySelector('.spin-off-block')`;
      await page.waitFor('the card', `!!${card}`);
      const note = `${card}.querySelector('[data-worker-note]')`;
      t.expectEqual(await page.evaluate(`${note}?.textContent`), `Worker: reports to ${LEAD} when done.`, 'the card says it is a worker');
      t.expect(!(await page.evaluate<boolean>(`(() => { const c = ${card}; const b = ${VIEW}.querySelector('.session-view-body').getBoundingClientRect(); const r = c.getBoundingClientRect(); return r.right > b.right + 1 || r.left < b.left - 1; })()`)), 'inside the view');
      await page.evaluate(`${card}.scrollIntoView({ block: 'center' })`);
      await t.shot('spin-off-worker-card');
      server.clearRecords();
      await page.click('Start…', `[...${card}.querySelectorAll('.approval-actions button')].find((b) => b.textContent.trim() === 'Start…')`);
      await page.waitFor('Start a worker… with the paragraph', `${dialogName} === 'New session' && !!${DIALOG}.querySelector('[data-worker-brief="ok"]')`);
      const dialog = await page.evaluate<Record<string, unknown>>(`(() => ({
        rule: ${DIALOG}.querySelector('[data-worker-rule]')?.textContent,
        brief: ${BRIEF_IN_DIALOG}.textContent,
        wide: ${DIALOG}.scrollWidth > ${DIALOG}.clientWidth + 1,
      }))()`);
      t.expect(String(dialog.rule).includes('sub-agent'), 'the rule is shown', String(dialog.rule));
      t.expectEqual(dialog.brief, briefText(LEAD), 'the paragraph');
      t.expect(dialog.wide !== true, 'the dialog does not overflow sideways');
      await t.shot('spin-off-worker-dialog');
      t.expectEqual(server.records.spawns, [], 'nothing started yet');
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      const spawned = server.records.spawns.at(-1);
      t.expectEqual([spawned?.lead, spawned?.leadName], [id(LEAD), LEAD], 'the proposing session is the lead');
      await page.waitFor('the worker’s view', `!!${viewName} && ${viewName} !== ${q(LEAD)}`, 8000);
      await page.evaluate(`document.querySelectorAll('.toasts .toast:not(.leaving) .toast-dismiss').forEach((b) => b.click())`);
      await closeView();
      // The started worker's folder is demo-app/web, so the list moved to its repo; start again from the world with the leads.
      await setUp('?view=all');
    });

    await t.step('a spin-off with reports-back from a session that isn’t a lead offers Make lead and start worker…: one click marks it a lead and opens Start a worker… for it; a worker’s card offers no lead (W239)', async () => {
      const PROPOSER = NAMES.asked;
      const body = ['folder: ' + DEMO_APP_WEB, 'name: pitwall-test-spin-off', 'reports-back: yes', 'prompt:', ...SPIN_OFF_PROMPT.split('\n')];
      const block = (sessionName: string) => {
        server.world.blockMessages(id(sessionName), [{ kind: 'assistant', markdown: true, at: new Date().toISOString(), text: ['A worker for this session.', '', '```spin-off', ...body, '```'].join('\n'), spinOffs: [{ spinOff: SPIN_OFF_WORKER, lines: body.length, check: fingerprint(body.join('\n')) }] }]);
        server.world.spinOff(id(sessionName), SPIN_OFF_WORKER);
      };
      block(PROPOSER);
      server.broadcast();
      await openFromRow(t, PROPOSER);
      const card = `${VIEW}?.querySelector('.spin-off-block')`;
      const button = `${card}?.querySelector('[data-lead-and-start]')`;
      await page.waitFor('the card with Make lead and start worker…', `!!${button}`);
      const shown = await page.evaluate<Record<string, unknown>>(`(() => ({
        note: ${card}.querySelector('[data-worker-note]')?.getAttribute('data-worker-note'),
        label: ${button}.textContent.trim(),
        buttons: [...${card}.querySelectorAll('.approval-actions button')].map((b) => b.textContent.trim()),
        inside: (() => { const b = ${VIEW}.querySelector('.session-view-body').getBoundingClientRect(); const r = ${card}.getBoundingClientRect(); return r.right <= b.right + 1 && r.left >= b.left - 1; })(),
      }))()`);
      t.expectEqual(shown.note, 'not-a-lead', 'the note says it isn’t a lead you set');
      t.expectEqual(shown.label, 'Make lead and start worker…', 'the action');
      t.expect((shown.buttons as string[]).includes('Start…'), 'Start stays, for a plain session', String(shown.buttons));
      t.expect(shown.inside === true, 'inside the view');
      await page.evaluate(`${card}.scrollIntoView({ block: 'center' })`);
      await t.shot('spin-off-lead-card');
      server.clearRecords();
      await page.click('Make lead and start worker…', button);
      await page.waitFor('Start a worker… with the paragraph', `${dialogName} === 'New session' && !!${DIALOG}.querySelector('[data-worker-brief="ok"]')`);
      t.expectEqual(server.records.leadMarks, [{ name: PROPOSER, on: true }], 'Make lead’s own request, once');
      const dialog = await page.evaluate<Record<string, unknown>>(`(() => ({
        role: ${DIALOG}.querySelector('[data-session-role]')?.getAttribute('data-session-role'),
        brief: ${BRIEF_IN_DIALOG}.textContent,
        wide: ${DIALOG}.scrollWidth > ${DIALOG}.clientWidth + 1,
      }))()`);
      t.expectEqual(dialog.role, 'worker', 'Worker of');
      t.expectEqual(dialog.brief, briefText(PROPOSER), 'the paragraph names the new lead');
      t.expect(dialog.wide !== true, 'the dialog does not overflow sideways');
      await t.shot('spin-off-lead-dialog');
      t.expectEqual(server.records.spawns, [], 'nothing started yet');
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      const spawned = server.records.spawns.at(-1);
      t.expectEqual([spawned?.lead, spawned?.leadName], [id(PROPOSER), PROPOSER], 'the proposing session is the lead');
      await page.waitFor('the worker’s view', `!!${viewName} && ${viewName} !== ${q(PROPOSER)}`, 8000);
      // Its Terminal attaches; closing it before the socket is up is a page error the check counts.
      await page.waitFor('the worker’s Terminal attached', `${viewTab} !== 'Terminal' || ${attachStatus} === 'attached'`, 8000);
      await page.evaluate(`document.querySelectorAll('.toasts .toast:not(.leaving) .toast-dismiss').forEach((b) => b.click())`);
      await closeView();
      // A worker can't be a lead (W218's one level): its card keeps Start only, and says why.
      await setUp('?view=all');
      // The interactive worker: a running background one would attach its Terminal, which the reload cuts.
      block(NAMES.waiting);
      server.broadcast();
      await openFromRow(t, NAMES.waiting);
      await page.waitFor('the worker’s card', `!!${card}`);
      t.expectEqual(await page.evaluate(`${card}.querySelector('[data-worker-note]')?.getAttribute('data-worker-note')`), 'is-a-worker', 'the note says it is a worker');
      t.expect(!(await page.evaluate<boolean>(`!!${button}`)), 'no Make lead and start worker…');
      await closeView();
      await setUp('?view=all');
    });

    await t.step('a worker’s row says when it last reported, a link to its Conversation tab', async () => {
      server.world.reported(id(NAMES.running2), new Date(Date.now() - 7 * 60_000).toISOString());
      server.broadcast();
      const link = `${row(NAMES.running2)}?.closest('li.session')?.querySelector('[data-reported]')`;
      await page.waitFor('reported', `!!${link}`);
      const shown = await page.evaluate<Record<string, unknown>>(`(() => { const l = ${link}; return {
        text: l.textContent,
        name: l.getAttribute('aria-label'),
      }; })()`);
      t.expect(/^reported \d{1,2}:\d{2}/.test(String(shown.text)), 'reported HH:MM', String(shown.text));
      t.expect(String(shown.name).endsWith(': open its conversation'), 'its name says what it opens', String(shown.name));
      t.expect(!(await page.evaluate<boolean>(OVERFLOW)), 'nothing overflows the list');
      await t.shot('reported');
      await page.click('reported', link);
      await page.waitFor('the worker’s view', `${viewName} === ${q(NAMES.running2)}`);
      t.expectEqual(await page.evaluate(viewTab), 'Conversation', 'on its Conversation tab');
      await closeView();
    });
  },
};

export default part;
