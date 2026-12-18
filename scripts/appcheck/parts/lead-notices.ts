// Lead notices in Preferences (W267): the row under the hand-off mode in the Context limits tab, pitwall's
// own On with where it comes from, Off sent for the run, and its Reset. Clicks only, so it sends no key
// presses (the preferences part covers the dialog's keyboard).

import type { Part } from '../runner.js';
import { chooseOption, DIALOG, dialogButton, openDialog } from './_dom.js';

const q = JSON.stringify;
const prefTab = (name: string) => `[...(${DIALOG}?.querySelectorAll('[role="tab"]') ?? [])].find((t) => t.textContent === ${q(name)})`;
const bodyScrolls = `(() => { const b = ${DIALOG}.querySelector('.dialog-body'); return b.scrollHeight > b.clientHeight + 1; })()`;
const row = `${DIALOG}?.querySelector('.lead-notices .work-row')`;
const select = `${row}?.querySelector('select')`;
const cell = `(() => { const v = ${row}?.querySelector('.work-select-value'); return [v?.querySelector('.work-select-main')?.textContent, v?.querySelector('.work-select-from')?.textContent]; })()`;

const part: Part = {
  name: 'lead-notices',
  title: "Lead notices' row in Preferences (W267): pitwall's own On, Off sent for the run, its Reset, and --no-lead-notices; clicks only",
  async run(t) {
    const { page, server } = t;

    await t.step("its row is under the hand-off mode in Context limits, on by pitwall's own default", async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'Preferences');
      await page.click('Context limits', prefTab('Context limits'));
      await page.waitFor('lead notices to load', `!!${select}`);
      const names = await page.evaluate<string[]>(`[...${DIALOG}.querySelectorAll('.preferences-panel:not([hidden]) .work-row-name > span')].map((s) => s.textContent)`);
      t.expectEqual(names.slice(-2), ['When a session hands off', 'Tell a lead about its workers'], 'last, under the hand-off mode');
      t.expectEqual(await page.evaluate(cell), ['On', "Default · pitwall's own"], "pitwall's own On");
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-row-hint')?.textContent`), 'When a worker starts, waits on you, or finishes', 'its hint');
      if (t.viewport.width >= 900 && t.viewport.height >= 900) t.expect(!(await page.evaluate<boolean>(bodyScrolls)), 'Context limits: nothing scrolls with the new row');
    });

    await t.step('Off is sent for the run, and Reset sends no override', async () => {
      t.expectEqual(await page.evaluate(chooseOption(select, 'off')), 'off', 'Off');
      await page.settle(300);
      t.expectEqual(server.records.leadNoticePosts, [{ body: { override: false }, status: 200 }], 'sent once');
      t.expectEqual(await page.evaluate(cell), ['Off', 'Changed for this run'], 'the changed cell says so');
      t.expect(!(await page.evaluate<boolean>(`${DIALOG}.querySelector('.preferences-panel:not([hidden]) .inline-alert.danger') !== null`)), 'no error');
      await page.evaluate(`${select}.scrollIntoView({ block: 'center' })`);
      await t.shot('lead-notices');
      const reset = `${row}?.querySelector('button[aria-label="Reset lead notices to the default"]')`;
      await page.click('Reset lead notices', reset);
      await page.settle(300);
      t.expectEqual(await page.evaluate(`${select}.value`), '', 'Reset puts it back on the default');
      t.expectEqual(server.records.leadNoticePosts.at(-1), { body: { override: null }, status: 200 }, 'sent again, with no override');
      await page.click('Close', dialogButton('Close'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
    });

    await t.step('started with --no-lead-notices: Off for the run, and no choice to make', async () => {
      await t.fresh({ search: '?view=all' });
      // After fresh(), which resets the fake server; Preferences reads the setting when it opens.
      server.leadNoticesOff();
      await openDialog(t, 'Preferences');
      await page.click('Context limits', prefTab('Context limits'));
      await page.waitFor('lead notices to load', `!!${select}`);
      t.expectEqual(await page.evaluate(`${select}.disabled`), true, 'the choice is disabled');
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-select-main')?.textContent`), 'Off', 'Off');
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-select-from')?.textContent`), '--no-lead-notices', 'from the flag');
      t.expectEqual(await page.evaluate(`${row}?.querySelector('.work-row-hint')?.textContent`), 'Off for this run: pitwall was started with --no-lead-notices', 'its hint says why');
      await page.evaluate(`${select}.scrollIntoView({ block: 'center' })`);
      await t.shot('lead-notices-off');
      await page.click('Close', dialogButton('Close'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
    });
  },
};

export default part;
