// Session lineage (W167; docs/design-system.md, 4: Session view): the view's "Continued from" and
// "Continued in" line. A session pitwall lists is a link button that opens its view; one it doesn't
// list is named in words with no link; a session with no lineage has no line; and the line wraps
// inside the view at every width.

import { NAMES } from '../fixtures.js';
import type { Part } from '../runner.js';
import { openFromRow, VIEW, viewName } from './_dom.js';

const q = JSON.stringify;
const LINE = `${VIEW}?.querySelector('[data-session-lineage]')`;
const UNLISTED = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const CLEARED_TO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const RESUMED_TO = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const part: Part = {
  name: 'lineage',
  title: 'Session lineage: Continued from and Continued in under the header, a listed session as a link that opens it, an unlisted one in words, and no line without lineage',
  async run(t) {
    const { page, server } = t;
    const id = (name: string) => server.world.byName(name).sessionId;

    await t.step('a session with no lineage has no line', async () => {
      await t.fresh({ search: '?view=all', prs: 'off' });
      await openFromRow(t, NAMES.running);
      t.expect(!(await page.evaluate<boolean>(`!!${LINE}`)), 'no lineage line');
    });

    await t.step('Continued from a listed session is a link, Continued in one pitwall no longer lists is words, and the line stays inside the view', async () => {
      await t.fresh({ search: '?view=all', prs: 'off' });
      server.world.lineage(id(NAMES.running), { from: id(NAMES.running2), to: UNLISTED });
      server.broadcast();
      await openFromRow(t, NAMES.running);
      await page.waitFor('the lineage line', `!!${LINE}`);
      const state = await page.evaluate<Record<string, unknown>>(`(() => {
        const line = ${LINE};
        const view = ${VIEW}.getBoundingClientRect();
        const box = line.getBoundingClientRect();
        return {
          text: line.textContent,
          links: [...line.querySelectorAll('button.link-button')].map((b) => b.textContent),
          inside: box.left >= view.left - 1 && box.right <= view.right + 1,
          noScroll: line.scrollWidth <= line.clientWidth + 1,
        };
      })()`);
      t.expectEqual(state.text, `Continued from ${NAMES.running2}Continued in a session pitwall no longer lists`, 'the line, in words');
      t.expectEqual(state.links, [NAMES.running2], 'only the listed session is a link');
      t.expectEqual([state.inside, state.noScroll], [true, true], 'inside the view, no overflow');
      await t.shot('line');
    });

    await t.step('the link opens the earlier session’s view', async () => {
      await page.click('the Continued from link', `${LINE}.querySelector('button[data-lineage-link="from"]')`);
      await page.waitFor('the earlier session', `${viewName} === ${q(NAMES.running2)}`);
      t.expect(!(await page.evaluate<boolean>(`!!${LINE}`)), 'the earlier session has no line of its own here');
    });

    // W230: the open view follows a /clear, and a session nothing replaces offers nothing it can't do.
    await t.step('a cleared session’s open view moves to the session that replaced it, replaces the URL, and says so', async () => {
      await t.fresh({ search: '?view=all', prs: 'off' });
      await openFromRow(t, NAMES.running2);
      const old = id(NAMES.running2);
      server.world.clearInto(old, CLEARED_TO, '2026-11-30T14:53:54.000Z');
      server.broadcast();
      await page.waitFor('the URL on the new session', `location.search.includes(${q(CLEARED_TO)}) && !location.search.includes(${q(old)})`);
      await page.waitFor('the notice', `${VIEW}?.querySelector('.session-view-followed')?.textContent.startsWith('Continued after /clear')`);
      t.expectEqual(await page.evaluate<string>(viewName), NAMES.running2, 'the same job’s name');
      const notice = await page.evaluate<Record<string, unknown>>(`(() => {
        const view = ${VIEW}.getBoundingClientRect();
        const box = ${VIEW}.querySelector('.session-view-followed').getBoundingClientRect();
        return { inside: box.left >= view.left - 1 && box.right <= view.right + 1, listedNote: ${VIEW}.textContent.includes('no longer listed') };
      })()`);
      t.expectEqual([notice.inside, notice.listedNote], [true, false], 'the notice inside the view, and no "no longer listed" note');
      await t.shot('followed');
    });

    // W230's Resume case: Resume in background on a session that wakes under a new id (a stopped, cleared job W245 couldn't
    // list under its latest): the view follows, says it resumed, and opens on Terminal as a Resume press does.
    await t.step('a Resume that wakes the session under a new id follows it, says so, and opens on Terminal', async () => {
      const old = id(NAMES.ended);
      // A ?session= opens it: an ended session's row is in the collapsed Finished section.
      await t.fresh({ search: `?view=all&session=${old}`, prs: 'off' });
      server.world.resumeUnder(old, RESUMED_TO, '2026-11-30T14:53:54.000Z');
      await page.waitFor('its view', `${viewName} === ${q(NAMES.ended)}`);
      await page.click('Resume in background', `[...${VIEW}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Resume in background')`);
      await page.waitFor('the URL on the new session', `location.search.includes(${q(RESUMED_TO)}) && !location.search.includes(${q(old)})`);
      await page.waitFor('the notice', `${VIEW}?.querySelector('.session-view-followed')?.textContent === ${q('Resumed. It continues in its latest session after /clear.')}`);
      await page.waitFor('the Terminal tab shown', `${VIEW}?.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim().startsWith('Terminal')`);
      await t.shot('resumed');
    });

    await t.step('a session no longer listed, with nothing replacing it, shows no Terminal tab and no Clear and continue', async () => {
      await t.fresh({ search: '?view=all', prs: 'off' });
      await openFromRow(t, NAMES.running);
      // On the Conversation tab: a running background session opens on its Terminal, which stays while it's attached (next step).
      await page.click('the Conversation tab', `${VIEW}.querySelector('[role="tab"]')`);
      server.world.drop(id(NAMES.running));
      server.broadcast();
      await page.waitFor('the no-longer-listed note', `${VIEW}?.textContent.includes('no longer listed')`);
      const state = await page.evaluate<Record<string, unknown>>(`(() => ({
        tabs: [...${VIEW}.querySelectorAll('[role="tab"]')].map((el) => el.textContent.trim()),
        clearAndContinue: ${VIEW}.textContent.includes('Clear and continue'),
        url: location.search,
      }))()`);
      t.expect(!(state.tabs as string[]).some((tab) => tab.startsWith('Terminal')), 'no Terminal tab');
      t.expectEqual(state.clearAndContinue, false, 'no Clear and continue');
      t.expect((state.url as string).includes('session='), 'still on the session');
      await t.shot('unlisted');
    });

    // W230's review (M2): a terminal attached when the session leaves the listing, with nothing replacing it, stays.
    await t.step('an attached terminal stays when its session is no longer listed and nothing replaces it', async () => {
      await t.fresh({ search: '?view=all', prs: 'off' });
      await openFromRow(t, NAMES.running);
      await page.waitFor('the terminal attached', `!!${VIEW}?.querySelector('.session-tab-dot')`);
      server.world.drop(id(NAMES.running));
      server.broadcast();
      await page.waitFor('the no-longer-listed note', `${VIEW}?.textContent.includes('no longer listed')`);
      const selected = await page.evaluate<string>(`${VIEW}.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim() ?? ''`);
      t.expect(selected.startsWith('Terminal'), 'the Terminal tab is still the one shown');
    });
  },
};

export default part;
