// The Preferences dialog (docs/design-system.md, 4: Preferences and Dialogs; W59, W62, W122): from the
// header, 840 px wide where there's room and never over the repo list from 900 px, inside the window
// with its body scrolling on a short one, a tab per section, none of which scrolls at 1,440 px (W244); Tab stays inside it; a choice applies at once; Escape and
// Close close it, with focus back on its button. Then what its Session view settings do, and its
// Models and effort (W119): a Model and an Effort select per kind of work, each from its default, the
// costs, and a change sent to the server at once; with room, a kind, its model and its effort on one
// line, and Claude Code's resolved defaults in full (W122). W244: each setting's options as tiles,
// the table's header row, a changed row's Reset and Reset all, a row whose work is off disabled, and
// every kind in the table, Relay too, each cell its value with where it comes from under it. And Context limits (W246):
// each limit with where its default comes from, a choice sent for the run, and its Reset.

import { NAMES } from '../fixtures.js';
import type { Part } from '../runner.js';
import { chooseOption, DIALOG, dialogBox, dialogButton, dialogName, focused, headerButton, inTerminal, openDialog, openFromRow, row, shownHint, VIEW, viewClose, viewTab, attachStatus } from './_dom.js';

const q = JSON.stringify;
const group = (legend: string) => `[...(${DIALOG}?.querySelectorAll('fieldset') ?? [])].find((f) => f.querySelector('legend')?.textContent === ${q(legend)})`;
const radio = (legend: string, label: string) => `[...(${group(legend)}?.querySelectorAll('input[type="radio"]') ?? [])].find((r) => r.labels[0]?.textContent === ${q(label)})`;
const chosen = (legend: string) => `[...(${group(legend)}?.querySelectorAll('input[type="radio"]') ?? [])].find((r) => r.checked)?.labels[0]?.textContent`;
const stored = (key: string) => `localStorage.getItem(${q(key)})`;
/** A Models and effort row's select (W119), by the row's name and the select's label. */
const workSelect = (kind: string, label: 'Model' | 'Effort') =>
  `[...(${DIALOG}?.querySelectorAll('.work-row') ?? [])].find((r) => r.querySelector('.work-row-name')?.textContent === ${q(kind)})?.querySelector('select[id$="-${label === 'Model' ? 'model' : 'effort'}"]')`;
/** A Models and effort row, by its name. */
const workRow = (kind: string) => `[...(${DIALOG}?.querySelectorAll('.work-row') ?? [])].find((r) => r.querySelector('.work-row-name')?.textContent === ${q(kind)})`;
/** Whether a kind's work is on this run, so its selects take focus. */
const workOn = (kind: string) => `!${workSelect(kind, 'Model')}?.disabled`;
/** What has focus, as _dom's `focused` says, but an info icon by the row or section it explains (W244). */
const focusedHere = `(() => { const el = document.activeElement; if (el?.classList.contains('info-tip')) return 'info/' + (el.closest('.work-row')?.querySelector('.work-row-name > span')?.textContent ?? (el.closest('.work-intro') ? 'Models and effort' : el.closest('section')?.querySelector('h3')?.textContent)); return ${focused}; })()`;
/** A tab of the dialog's, by its name (W244). */
const prefTab = (name: string) => `[...(${DIALOG}?.querySelectorAll('[role="tab"]') ?? [])].find((t) => t.textContent === ${q(name)})`;
const openTab = `${DIALOG}?.querySelector('[role="tab"][aria-selected="true"]')?.textContent`;
/** Whether the dialog's body scrolls, its content taller than its box. */
const bodyScrolls = `(() => { const b = ${DIALOG}.querySelector('.dialog-body'); return b.scrollHeight > b.clientHeight + 1; })()`;
/** Shown, not only laid out: a closed panel is laid out, out of sight, so the card keeps one height (W244). */
const isShown = (el: string) => `(() => { const e = ${el}; return !!e && e.checkVisibility({ visibilityProperty: true }); })()`;
/** The group line 2 of a row names, in All sessions. */
const rowGroup = (name: string) => `${row(name)}?.closest('li')?.querySelector('.session-group')?.textContent?.replace(/ · $/, '')`;

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
}

const part: Part = {
  name: 'preferences',
  title: 'The Preferences dialog: size, focus, Tab, choices that apply at once, Escape and Close; its Session view settings; and Models and effort',
  async run(t) {
    const { page, server } = t;
    const width = Math.min(840, t.viewport.width - 32, ...(t.viewport.width >= 900 ? [t.viewport.width - 480] : []));

    await t.step('opens from the header on its Repo list tab, with focus on the tab', async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'Preferences');
      await page.waitFor('Models and effort to load', `!!${workSelect('Relay', 'Effort')}`);
      // A tab per section, and no heading repeating the tab's name (W244).
      t.expectEqual(await page.evaluate(`[...${DIALOG}.querySelectorAll('[role="tab"]')].map((t) => t.textContent)`), ['Repo list', 'Session view', 'Models and effort', 'Context limits'], 'four tabs');
      t.expectEqual(await page.evaluate(`${DIALOG}.querySelectorAll('h3').length`), 0, 'no section headings');
      t.expectEqual(await page.evaluate(openTab), 'Repo list', 'Repo list open');
      t.expectEqual(await page.evaluate(`[...${DIALOG}.querySelectorAll('legend')].filter((l) => l.checkVisibility({ visibilityProperty: true })).map((l) => l.textContent)`), ['Group sessions by'], "only the open tab's setting shows");
      t.expectEqual(await page.evaluate(focused), 'Repo list', 'focus on the open tab');
      const card = await page.evaluate<Box>(dialogBox);
      t.expect(card.left >= 15.5 && card.right <= t.viewport.width - 15.5, 'inside the window, 16 px from its sides at the least', card);
      t.expect(card.top >= 47.5 && card.bottom <= t.viewport.height - 47.5, 'inside the window less 96 px tall', card);
      t.expect(Math.abs(card.width - width) < 1, `${width} px wide`, card.width);
      if (t.viewport.width >= 900) {
        const nav = await page.evaluate<number>(`document.querySelector('nav[aria-label="Repos"]').getBoundingClientRect().right`);
        t.expect(nav <= card.left + 0.5, 'the repo list is in sight beside it', { nav, card: card.left });
      }
      if (t.viewport.height < 600) {
        t.expect(await page.evaluate(`(() => { const b = ${DIALOG}.querySelector('.dialog-body'); return b.scrollHeight > b.clientHeight; })()`), 'on a short window its body scrolls');
      }
      // The card keeps one height as the tabs switch: the body is as tall as the tallest panel (W244).
      const heights: number[] = [];
      for (const name of ['Repo list', 'Session view', 'Models and effort', 'Context limits']) {
        await page.click(name, prefTab(name));
        heights.push((await page.evaluate<Box & { height: number }>(dialogBox)).height);
      }
      t.expect(Math.max(...heights) - Math.min(...heights) < 1, 'one card height on every tab', heights);
      await page.click('Repo list', prefTab('Repo list'));
      // Martyn, 2026-12-09: "I don't like the scroll." Where the card is 840 px, no tab scrolls, Models and effort with Relay included.
      if (width >= 840 && t.viewport.height >= 900) {
        for (const name of ['Repo list', 'Session view', 'Models and effort', 'Context limits']) {
          await page.click(name, prefTab(name));
          t.expect(!(await page.evaluate<boolean>(bodyScrolls)), `${name}: nothing scrolls`);
        }
        await page.click('Repo list', prefTab('Repo list'));
      }
      await t.shot('open');
    });

    await t.step('Tab and Shift+Tab go round inside it; ← and → move along the tabs, Enter opens one', async () => {
      // Repo list: the open tab, its one group's choice, Close, and round.
      const order: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        await page.key('Tab');
        order.push(await page.evaluate<string>(focusedHere));
      }
      t.expectEqual(order, ['Group sessions by/Main repo', 'Close', 'Repo list'], 'Repo list: its choice, Close, then the open tab');
      await page.key('Tab', { shift: true });
      t.expectEqual(await page.evaluate(focused), 'Close', 'Shift+Tab from the tab goes to Close');
      await page.key('Tab');
      // → moves focus without opening; Enter opens.
      await page.key('ArrowRight');
      await page.key('ArrowRight');
      t.expectEqual([await page.evaluate(focused), await page.evaluate(openTab)], ['Models and effort', 'Repo list'], '→ moves focus along the tabs, opening none');
      await page.key('Enter');
      t.expectEqual(await page.evaluate(openTab), 'Models and effort', 'Enter opens Models and effort');
      const supervisorOn = await page.evaluate<boolean>(workOn('Supervisor'));
      const recapsOn = await page.evaluate<boolean>(workOn('Recaps'));
      // Each info icon, then each select a row's work takes, Relay's last: no Advanced (W244).
      const expected = [
        'info/Models and effort',
        'info/Sessions',
        'Sessions/Model',
        'Sessions/Effort',
        'info/Sub-agents',
        'Sub-agents/Model',
        ...(supervisorOn ? ['Supervisor/Model', 'Supervisor/Effort'] : []),
        'info/Recaps',
        ...(recapsOn ? ['Recaps/Model', 'Recaps/Effort'] : []),
        'Relay/Model',
        'Relay/Effort',
        'Close',
        'Models and effort',
      ];
      const work: string[] = [];
      for (let i = 0; i < expected.length; i += 1) {
        await page.key('Tab');
        work.push(await page.evaluate<string>(focusedHere));
        t.expect(await page.evaluate(`(() => { const r = document.activeElement.getBoundingClientRect(); const b = (${DIALOG}.querySelector('.dialog-body').contains(document.activeElement) ? ${DIALOG}.querySelector('.dialog-body') : ${DIALOG}).getBoundingClientRect(); return r.top >= b.top - 1 && r.bottom <= b.bottom + 1; })()`), `${work.at(-1)} is in view as it takes focus`);
      }
      t.expectEqual(work, expected, "Models and effort: its info icons and selects, Relay's last, then Close, then round to the tab");
      t.expect(await page.evaluate(`${DIALOG}.contains(document.activeElement)`), 'focus never left the dialog');
      // Back to Repo list for the next step.
      await page.key('Home');
      await page.key('Enter');
      t.expectEqual(await page.evaluate(openTab), 'Repo list', 'Home, then Enter, opens Repo list again');
    });

    await t.step('↓ chooses the next option, which applies at once', async () => {
      await page.key('Tab');
      t.expectEqual(await page.evaluate(focused), 'Group sessions by/Main repo', 'back on the first choice');
      const before = await page.evaluate(rowGroup(NAMES.fromRoot));
      await page.key('ArrowDown');
      t.expectEqual(await page.evaluate(chosen('Group sessions by')), 'Where it started', '↓ chooses Where it started');
      t.expectEqual(await page.evaluate(stored('pitwall.group-by.v1')), 'where-started', 'and stores it');
      const after = await page.evaluate(rowGroup(NAMES.fromRoot));
      t.expect(before === 'api-server' && after !== before, `the page behind regroups: ${NAMES.fromRoot} moves from its main repo to where it started`, { before, after });
      t.expect(await page.evaluate(`!!${DIALOG}`), 'the dialog stays open');
      await page.key('ArrowUp');
      t.expectEqual(await page.evaluate(stored('pitwall.group-by.v1')), 'main-repo', '↑ chooses Main repo again');
    });

    await t.step("Models and effort: each kind from its default, the costs, and a change sent to pitwall's server at once (W119)", async () => {
      // A world with recaps on, for their cost.
      await page.key('Escape');
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      await t.fresh({ search: '?view=all', recaps: 'ok' });
      await openDialog(t, 'Preferences');
      await page.waitFor('Models and effort to load', `!!${workSelect('Relay', 'Effort')}`);
      await page.click('Models and effort', prefTab('Models and effort'));
      const first = (kind: string, label: 'Model' | 'Effort') => page.evaluate<string>(`${workSelect(kind, label)}?.options[0]?.textContent`);
      t.expectEqual(await first('Sessions', 'Model'), 'Default: Opus 5.5 (your Claude Code settings)', "sessions' model, Claude Code's, from made-up settings (W122)");
      t.expectEqual(await first('Sessions', 'Effort'), 'Default: high (the config file)', "sessions' effort, from the made-up config file");
      t.expectEqual(await first('Recaps', 'Model'), "Default: Haiku 5.5 (pitwall's default)", "recaps' own model");
      t.expectEqual(await first('Recaps', 'Effort'), "Default: low (pitwall's default)", "recaps' effort, pitwall's low since W189");
      t.expectEqual(await first('Supervisor', 'Model'), "Default: Opus 5.5 (pitwall's default)", "the supervisor's own model");
      t.expect(!(await page.evaluate(`!!${workSelect('Sub-agents', 'Effort')}`)), 'sub-agents have no Effort');
      t.expectEqual(await page.evaluate(`${workRow('Sub-agents')}?.querySelector('.work-row-same')?.textContent`), 'Same as their session', 'their effort is the session\'s');
      // A row whose work is off this run is disabled, and says so where its cost would be (W244).
      for (const kind of ['Supervisor', 'Recaps']) {
        const off = await page.evaluate<boolean>(`/off for this run/.test(${workRow(kind)}?.querySelector('.work-row-cost')?.textContent ?? '')`);
        t.expectEqual(await page.evaluate<boolean>(`${workSelect(kind, 'Model')}.disabled && ${workSelect(kind, 'Effort')}.disabled`), off, `${kind}: disabled exactly when it's off this run`);
      }
      t.expect(/Today: \$[0-9.]+ for \d+ of \d+ calls, at API list prices\./.test(await page.evaluate<string>(`${DIALOG}.textContent`)), "recaps' cost today");
      // Model and Effort side by side at every width (W244); where the body is 600 px wide, as at 1,200 and
      // 1,440 px, the kind's name and hint in the first column, on the cells' line, under a header row.
      const body = await page.evaluate<number>(`(() => { const b = ${DIALOG}.querySelector('.dialog-body'); const s = getComputedStyle(b); return b.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); })()`);
      const [model, effort] = await page.evaluate<Box[]>(`[${workSelect('Recaps', 'Model')}, ${workSelect('Recaps', 'Effort')}].map((s) => { const r = s.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; })`);
      t.expect(Math.abs(model!.top - effort!.top) < 1 && effort!.left >= model!.right, `Model and Effort side by side in a ${body} px body`, { model, effort, body });
      const name = await page.evaluate<Box>(`(() => { const r = [...${DIALOG}.querySelectorAll('.work-row-name')].find((n) => n.textContent === 'Recaps').getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; })()`);
      if (body >= 600) {
        t.expect(name.right <= model!.left, "the kind's name in the first column, left of its cells", { name, model, body });
        const head = await page.evaluate<Box[]>(`[...${DIALOG}.querySelector('.work-table').querySelectorAll('.work-head-fields > span')].map((s) => { const r = s.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; })`);
        t.expect(head.length === 2 && Math.abs(head[0]!.left - model!.left) < 1 && Math.abs(head[1]!.left - effort!.left) < 1, 'the header row lines up with the cells', { head, model, effort });
        t.expect(!(await page.evaluate<boolean>(isShown(`${workRow('Recaps')}?.querySelector('label')`))) || (await page.evaluate<number>(`${workRow('Recaps')}.querySelector('label').getBoundingClientRect().width`)) <= 1, "each cell's label is out of sight");
      }
      else {
        t.expect(name.bottom <= model!.top, "the kind's name above its cells", { name, model, body });
        t.expect(!(await page.evaluate<boolean>(isShown(`${DIALOG}.querySelector('.work-head')`))), 'no header row: each cell has its label');
      }
      // Each cell shows its value whole, and where it comes from under it (W244); the select's own text is out of sight.
      const cells = await page.evaluate<Array<{ main: string; from: string; cut: boolean }>>(
        `[...${DIALOG}.querySelectorAll('.work-select-value')].filter((v) => v.checkVisibility({ visibilityProperty: true })).map((v) => { const m = v.querySelector('.work-select-main'); return { main: m.textContent, from: v.querySelector('.work-select-from').textContent, cut: m.scrollWidth > m.clientWidth + 1 }; })`,
      );
      t.expectEqual(cells.slice(0, 2).map((c) => [c.main, c.from]), [['Opus 5.5', 'Default · your Claude Code settings'], ['High', 'Default · the config file']], "Sessions' cells: the value, then where it comes from");
      t.expect(cells.every((c) => !c.cut), "every cell's value fits whole", cells.filter((c) => c.cut));
      // A long value, as your Claude account's effort is, wraps whole rather than ending in an ellipsis (W244; Phil, 2026-12-09).
      const long = await page.evaluate<{ cut: boolean; lines: number }>(
        `(() => { const m = ${workSelect('Sessions', 'Effort')}.parentElement.querySelector('.work-select-main'); const was = m.textContent; m.textContent = "Set by your Claude account's model"; const r = { cut: m.scrollWidth > m.clientWidth + 1, lines: Math.round(m.getBoundingClientRect().height / parseFloat(getComputedStyle(m).lineHeight)) }; m.textContent = was; return r; })()`,
      );
      t.expect(!long.cut, 'a long value wraps whole', long);
      t.expectEqual(await page.evaluate(`getComputedStyle(${workSelect('Sessions', 'Model')}).color`), 'rgba(0, 0, 0, 0)', "the select's own text is out of sight");
      // The table stays where it is as Reset all comes: its line keeps the space (W244).
      const tableTop = `(() => { const b = ${DIALOG}.querySelector('.dialog-body'); return ${DIALOG}.querySelector('.work-table').getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop; })()`;
      const before = await page.evaluate<number>(tableTop);
      t.expectEqual(await page.evaluate(chooseOption(workSelect('Recaps', 'Effort'), 'low')), 'low', 'recaps at low effort');
      await page.settle(300);
      t.expectEqual(server.records.workPosts, [{ overrides: { session: {}, subagents: {}, supervisor: {}, recaps: { effort: 'low' }, relay: {} }, status: 200 }], 'the whole set of overrides, sent once');
      t.expect(await page.evaluate(`!${DIALOG}.querySelector('.inline-alert.danger')`), 'no error');
      // A choice of its own marks the select and brings the row's Reset, and Reset all (W244).
      t.expect(await page.evaluate<boolean>(`${workSelect('Recaps', 'Effort')}.classList.contains('is-changed') && !${workSelect('Recaps', 'Model')}.classList.contains('is-changed')`), 'the changed select is marked, the other not');
      t.expectEqual(await page.evaluate(`${workSelect('Recaps', 'Effort')}.parentElement.querySelector('.work-select-from').textContent`), 'Changed for this run', 'the changed cell says so');
      const resetRecaps = `${workRow('Recaps')}?.querySelector('button[aria-label="Reset Recaps to the defaults"]')`;
      t.expect(await page.evaluate<boolean>(isShown(resetRecaps)), "the row's Reset");
      t.expect(!(await page.evaluate<boolean>(`!!${workRow('Sessions')}?.querySelector('.work-row-reset')`)), 'no Reset on a row on its defaults');
      t.expect(await page.evaluate<boolean>(`[...${DIALOG}.querySelectorAll('button')].some((b) => b.textContent === 'Reset all')`), 'Reset all');
      const after = await page.evaluate<number>(tableTop);
      t.expect(Math.abs(after - before) < 1, 'the table stays put as Reset all comes', { before, after });
      await page.evaluate(`${workSelect('Recaps', 'Effort')}.scrollIntoView({ block: 'center' })`);
      await t.shot('models-and-effort');
      await page.click('Reset Recaps', resetRecaps);
      await page.settle(300);
      t.expectEqual(await page.evaluate(`${workSelect('Recaps', 'Effort')}.value`), '', 'Reset puts it back on the default');
      t.expect(await page.evaluate<boolean>(`document.activeElement === ${workSelect('Recaps', 'Model')}`), "focus moves to the row's Model as its Reset goes", await page.evaluate(focused));
      t.expectEqual(server.records.workPosts.length, 2, 'sent again');
      t.expect(!(await page.evaluate<boolean>(`[...${DIALOG}.querySelectorAll('button')].some((b) => b.textContent === 'Reset all')`)), 'no Reset all with nothing changed');
      // Relay is in the table with the rest: no Advanced (W244).
      t.expect(await page.evaluate<boolean>(isShown(workSelect('Relay', 'Model'))), 'Relay in the table');
      t.expect(!(await page.evaluate<boolean>(`[...${DIALOG}.querySelectorAll('button')].some((b) => b.textContent === 'Advanced')`)), 'no Advanced');
      await page.evaluate(`${workSelect('Relay', 'Model')}.scrollIntoView({ block: 'center' })`);
      await t.shot('relay');
    });

    await t.step('Context limits (W246): each limit, then twice it, where its default comes from, a choice sent for the run and its Reset', async () => {
      await page.click('Context limits', prefTab('Context limits'));
      t.expectEqual(await page.evaluate(openTab), 'Context limits', 'the tab opens');
      const panel = `${DIALOG}.querySelector('.context-limits')`;
      const limitRow = (name: string) => `[...${panel}.querySelectorAll('.work-row')].find((r) => r.querySelector('.work-row-name > span')?.textContent === ${q(name)})`;
      const limitSelect = (name: string) => `${limitRow(name)}?.querySelector('select')`;
      const cell = (name: string) => `(() => { const v = ${limitRow(name)}?.querySelector('.work-select-value'); return [v?.querySelector('.work-select-main')?.textContent, v?.querySelector('.work-select-from')?.textContent]; })()`;
      t.expectEqual(await page.evaluate(`[...${panel}.querySelectorAll('.work-row-name > span')].map((n) => n.textContent)`), ['Sessions', 'Sub-agents', 'Supervisor'], 'a row for each limit');
      t.expectEqual(await page.evaluate(cell('Sessions')), ['200K, then 400K', "Default · pitwall's own"], "Sessions: pitwall's own 200K");
      t.expectEqual(await page.evaluate(cell('Sub-agents')), ['300K, then 600K', 'Default · config file'], "Sub-agents: the config file's 300K");
      t.expectEqual(await page.evaluate(cell('Supervisor')), ['100K, 50K for another session', "Default · pitwall's own"], "Supervisor (W179): pitwall's own 100K, and half for another session");
      t.expectEqual(await page.evaluate(chooseOption(limitSelect('Sessions'), '400000')), '400000', 'Sessions at 400K');
      await page.settle(300);
      t.expectEqual(server.records.contextLimitPosts, [{ overrides: { handoff: 400_000 }, status: 200 }], 'the whole set of overrides, sent once');
      t.expectEqual(await page.evaluate(cell('Sessions')), ['400K, then 800K', 'Changed for this run'], 'the changed cell says so');
      t.expect(await page.evaluate<boolean>(`${limitSelect('Sessions')}.classList.contains('is-changed')`), 'the changed select is marked');
      t.expect(!(await page.evaluate<boolean>(`${DIALOG}.querySelector('.preferences-panel:not([hidden]) .inline-alert.danger') !== null`)), 'no error');
      if (t.viewport.width >= 900 && t.viewport.height >= 900) t.expect(!(await page.evaluate<boolean>(bodyScrolls)), 'Context limits: nothing scrolls');
      await page.evaluate(`${limitSelect('Sessions')}.scrollIntoView({ block: 'center' })`);
      await t.shot('context-limits');
      const reset = `${limitRow('Sessions')}?.querySelector('button[aria-label="Reset Sessions to the default"]')`;
      await page.evaluate(`${reset}.scrollIntoView({ block: 'center' })`);
      await page.click('Reset Sessions', reset);
      await page.settle(300);
      t.expectEqual(await page.evaluate(`${limitSelect('Sessions')}.value`), '', 'Reset puts it back on the default');
      t.expect(await page.evaluate<boolean>(`document.activeElement === ${limitSelect('Sessions')}`), "focus moves to the row's select as its Reset goes", await page.evaluate(focused));
      t.expectEqual(server.records.contextLimitPosts.at(-1), { overrides: {}, status: 200 }, 'sent again, with no override');
    });

    await t.step("the hand-off mode (W217): its row under the limits, pitwall's own Ask, a choice sent for the run and its Reset", async () => {
      const row = `${DIALOG}.querySelector('.handoff-mode .work-row')`;
      const select = `${row}?.querySelector('select')`;
      const cell = `(() => { const v = ${row}?.querySelector('.work-select-value'); return [v?.querySelector('.work-select-main')?.textContent, v?.querySelector('.work-select-from')?.textContent]; })()`;
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-row-name > span')?.textContent`), 'When a session hands off', 'its row is in the Context limits tab');
      t.expectEqual(await page.evaluate(cell), ['Ask', "Default · pitwall's own"], "pitwall's own Ask");
      t.expectEqual(await page.evaluate(chooseOption(select, 'auto')), 'auto', 'Automatic');
      await page.settle(300);
      t.expectEqual(server.records.handoffModePosts, [{ path: '/api/handoff-mode', body: { override: 'auto' }, status: 200 }], 'sent once');
      t.expectEqual(await page.evaluate(cell), ['Automatic', 'Changed for this run'], 'the changed cell says so');
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-row-hint')?.textContent`), 'Clears and continues with no click, at most 3 in a row', 'it says what automatic continue does');
      t.expect(!(await page.evaluate<boolean>(`${DIALOG}.querySelector('.preferences-panel:not([hidden]) .inline-alert.danger') !== null`)), 'no error');
      await page.evaluate(`${select}.scrollIntoView({ block: 'center' })`);
      await t.shot('handoff-mode');
      const reset = `${row}?.querySelector('button[aria-label="Reset the hand-off mode to the default"]')`;
      await page.click('Reset the hand-off mode', reset);
      await page.settle(300);
      t.expectEqual(await page.evaluate(`${select}.value`), '', 'Reset puts it back on the default');
      t.expectEqual(server.records.handoffModePosts.at(-1), { path: '/api/handoff-mode', body: { override: null }, status: 200 }, 'sent again, with no override');
    });

    await t.step('Escape closes it, with focus back on Preferences', async () => {
      await page.key('Escape');
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expect(await page.evaluate(`document.activeElement === ${headerButton('Preferences')}`), 'focus is back on Preferences', await page.evaluate(focused));
    });

    await t.step('its Close button closes it', async () => {
      await openDialog(t, 'Preferences');
      await page.click('Close', dialogButton('Close'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expect(await page.evaluate(`document.activeElement === ${headerButton('Preferences')}`), 'focus is back on Preferences', await page.evaluate(focused));
    });

    await t.step('Conversation: a running background session opens on Conversation, attaching nothing', async () => {
      await openDialog(t, 'Preferences');
      await page.click('Session view', prefTab('Session view'));
      await page.click('Conversation', `${radio('Open running background sessions on', 'Conversation')}?.labels[0]`);
      t.expectEqual(await page.evaluate(stored('pitwall.background-tab.v1')), 'conversation', 'stored');
      await page.key('Escape');
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      await openFromRow(t, NAMES.running);
      await page.settle(700);
      t.expectEqual(await page.evaluate(viewTab), 'Conversation', 'it opens on Conversation');
      t.expectEqual(server.records.attaches, [], 'and attaches nothing');
    });

    await t.step('Never: a click on a row attaches, but the terminal takes no keyboard', async () => {
      if (t.layout !== 'three-columns') {
        await page.click('Close', viewClose);
        await page.waitFor('the view to close', `!${VIEW}?.querySelector('h2')`);
      }
      await openDialog(t, 'Preferences');
      await page.click('Session view', prefTab('Session view'));
      await page.click('Terminal', `${radio('Open running background sessions on', 'Terminal')}?.labels[0]`);
      // Tiles (W244): every option's line shows, and a click anywhere on a tile chooses, since its label covers it (the harness clicks the middle,
      // over the line, and refuses to unless the label there is the tile's).
      t.expectEqual(
        await page.evaluate(`[...${group('The terminal takes the keyboard')}.querySelectorAll('.radio-option-description')].map((p) => p.textContent)`),
        ['Right after you open the session or its Terminal tab with a click or Enter. Never after a reload, the back button or j and k.', 'Click the terminal, or Tab to it, to type to the session.'],
        'both lines',
      );
      await page.click("Never's tile", `${group('The terminal takes the keyboard')}.querySelectorAll('.radio-tile')[1]`);
      t.expectEqual(await page.evaluate(stored('pitwall.terminal-focus.v1')), 'never', 'stored');
      // Side by side where the body has room for two at 200 px, one above the other on a phone.
      const tops = await page.evaluate<number[]>(`[...${group('The terminal takes the keyboard')}.querySelectorAll('.radio-tile')].map((tile) => Math.round(tile.getBoundingClientRect().top))`);
      const body = await page.evaluate<number>(`${DIALOG}.querySelector('.dialog-body').clientWidth`);
      t.expectEqual(tops[0] === tops[1], body >= 2 * 200 + 12 + 32, `the tiles ${tops[0] === tops[1] ? 'side by side' : 'stacked'} in a ${body} px body`);
      await t.shot('session-choices');
      await page.key('Escape');
      await page.waitFor('the dialog to close', `!${dialogName}`);
      await openFromRow(t, NAMES.running2);
      t.expectEqual(await page.evaluate(viewTab), 'Terminal', 'Terminal again');
      await page.waitFor('the attach', `${attachStatus} === 'attached'`);
      await page.settle(300);
      t.expect(!(await page.evaluate(inTerminal)), 'the terminal takes no keyboard after a click on its row', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(shownHint), 'type', 'the bar says how to type to it');
    });
  },
};

export default part;
