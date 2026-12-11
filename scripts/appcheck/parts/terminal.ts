// The Terminal tab (docs/design-system.md, 4: Terminal; D9, W54, W57): a running background session
// opens on it and attaches; a click on its row gives the terminal the keyboard, but a reload, or
// passing through with j, never does, and keys then reach no session; a click on the screen, or Tab,
// gives it the keyboard and F6 takes it back; a finished session opens on Conversation and asks
// before attaching restarts it. The screen's last row and column are inside its visible box, at the
// window's height and at shorter ones, and the session is drawn at the terminal's size (W74). The
// fake server plays the attach socket with a made-up screen that fills the terminal at the size it's
// given, and records every key, resize and size it's sent.

import { FOOTER_END, handoffProposal, NAMES } from '../fixtures.js';
import type { Case, Part } from '../runner.js';
import { attachStatus, focused, inTerminal, openFinished, openFromRow, row, shownHint, terminalText, VIEW, viewName, viewTab, viewTabButton } from './_dom.js';

const q = JSON.stringify;
const TYPE_HINT = 'Click the terminal, or Tab to it, to type to the session';
const SCREEN = `${VIEW}?.querySelector('.attach-terminal')`;
/** Whether the screen shows the focus ring (W151): --pw-ring-focus's 4 px spread, where its own edge is 1 px. */
const RING = `getComputedStyle(${SCREEN}).boxShadow.includes(' 4px')`;

/** Where the screen's last row and column are, and the box they must be inside (FIT). */
interface Fit {
  /** The terminal's rows, as xterm.js draws them. */
  rows: number;
  /** One cell's height and width, in px. */
  cell: { height: number; width: number };
  /** The screen's content box, inside its 6 px padding, less the scrollbar's track at its right. */
  visible: { top: number; right: number; bottom: number; left: number };
  /** The scrollbar track's width, 0 when xterm.js draws none where FIT looks for it. */
  track: number;
  /** The last row's bottom and the last column's right edge. */
  last: { bottom: number; right: number };
  /** The last row's text, and the right edge of FOOTER_END in it, when it's there. */
  lastRow: string;
  footerEnd: number | undefined;
}

/**
 * The screen's fit (W74). The box its text must be inside is the screen's content box, inside the
 * 6 px padding that the design keeps clear (4: Terminal), less the track xterm.js keeps at the right
 * of its element for its scrollbar, which covers what's under it once there's scrollback. xterm.js
 * sizes .xterm-screen to its rows and columns of cells, so its right edge is the last column's; the
 * last row's own box gives the last row's bottom. FOOTER_END is the made-up footer's end, drawn in
 * the session's last column, so where it ends says what width the session was drawn at.
 */
const FIT = `(() => {
  const outer = ${SCREEN};
  const screen = outer?.querySelector('.xterm-screen');
  const rows = outer ? [...outer.querySelectorAll('.xterm-rows > div')] : [];
  if (!outer || !screen || rows.length === 0) return null;
  const style = getComputedStyle(outer);
  const box = outer.getBoundingClientRect();
  const visible = {
    top: box.top + parseFloat(style.paddingTop),
    right: box.right - parseFloat(style.paddingRight),
    bottom: box.bottom - parseFloat(style.paddingBottom),
    left: box.left + parseFloat(style.paddingLeft),
  };
  const track = outer.querySelector('.xterm .scrollbar.vertical')?.getBoundingClientRect();
  const trackWidth = track?.width ?? 0;
  if (track && trackWidth > 0) visible.right = Math.min(visible.right, track.left);
  const drawn = screen.getBoundingClientRect();
  const last = rows[rows.length - 1];
  const end = [...last.querySelectorAll('span')].find((span) => span.textContent === ${q(FOOTER_END)});
  const width = end ? end.getBoundingClientRect().width / ${FOOTER_END.length} : 0;
  return {
    rows: rows.length,
    cell: { height: drawn.height / rows.length, width },
    visible,
    track: trackWidth,
    last: { bottom: last.getBoundingClientRect().bottom, right: drawn.right },
    lastRow: last.textContent,
    footerEnd: end ? end.getBoundingClientRect().right : undefined,
  };
})()`;

/** How far apart two edges may be and still be the same, for subpixel layout. */
const SUBPIXEL = 0.5;

/** Whether the session's size, the last one the page gave it, is the terminal's, and its screen is drawn at it. */
function drawnAtSize(fit: Fit | null, size: { cols: number; rows: number } | undefined): boolean {
  return (
    fit !== null &&
    size !== undefined &&
    size.rows === fit.rows &&
    fit.lastRow.trimEnd().endsWith(FOOTER_END) &&
    fit.footerEnd !== undefined &&
    Math.abs(fit.footerEnd - fit.last.right) < fit.cell.width / 2
  );
}

/**
 * Checks the screen's fit as it is now (W74): the last row and column are inside the visible box,
 * the last row is the made-up footer, and the session has the terminal's size, as the footer's end
 * in the last column shows. It waits up to a second for a resize and its redraw to land.
 */
async function expectFits(t: Case, name: string, where: string): Promise<Fit | null> {
  const size = () => t.server.records.sizes.filter((each) => each.name === name).at(-1);
  let fit: Fit | null = null;
  for (let tries = 0; tries < 10; tries += 1) {
    await t.page.settle(100);
    fit = await t.page.evaluate<Fit | null>(FIT);
    if (drawnAtSize(fit, size())) break;
  }
  if (!fit) {
    t.expect(false, `${where}: the screen is there`);
    return null;
  }
  const { visible, last } = fit;
  const px = (value: number) => `${Math.round(value * 10) / 10} px`;
  // Without the track, the column check would measure against the content box alone, which the
  // last column never ran past: it would pass on the code it was written to fail (W74).
  t.expect(fit.track > 0, `${where}: xterm.js's scrollbar track is there, for the last column to be clear of`, 'no .xterm .scrollbar.vertical with a width: has xterm.js changed how it draws its scrollbar?');
  t.expect(last.bottom <= visible.bottom + SUBPIXEL, `${where}: the last row is inside the visible box`, `its bottom is ${px(last.bottom - visible.bottom)} below the box's, at ${fit.rows} rows of ${px(fit.cell.height)}`);
  t.expect(last.right <= visible.right + SUBPIXEL, `${where}: the last column is inside the visible box, clear of the scrollbar's track`, `its right edge is ${px(last.right - visible.right)} past the box's`);
  t.expect(fit.lastRow.trimEnd().endsWith(FOOTER_END), `${where}: the last row has the made-up footer`, fit.lastRow.trimEnd().slice(-40));
  const sent = size();
  t.expectEqual(sent?.rows, fit.rows, `${where}: the session has the terminal's rows`);
  t.expect(
    fit.footerEnd !== undefined && Math.abs(fit.footerEnd - last.right) < fit.cell.width / 2,
    `${where}: the session has the terminal's columns, its footer ending in the last column`,
    `the session has ${sent?.cols} columns, and the footer ends ${fit.footerEnd === undefined ? 'nowhere' : px(last.right - fit.footerEnd)} short of the last column's right edge`,
  );
  return fit;
}

/** The window heights the fit is checked at: the case's own, and five shorter ones 3 px apart, so a row's 17 px goes through most of its remainders. */
const HEIGHT_STEPS = [0, 3, 6, 9, 12, 15];

const part: Part = {
  name: 'terminal',
  title: 'The Terminal tab: attached from a row with the keyboard; no keyboard after a reload or j; restart asks first',
  async run(t) {
    const { page, server } = t;
    const keys = () => server.records.inputs.filter((each) => each.type === 'input').map((each) => `${each.name}: ${JSON.stringify(each.data)}`);
    const resizes = () => server.records.inputs.filter((each) => each.type === 'resize').length;
    const attached = async (name: string) => {
      await page.waitFor(`the ${name} view`, `${viewName} === ${q(name)}`);
      await page.waitFor('the attach', `${attachStatus} === 'attached'`);
      await page.waitFor('the made-up screen', `(${terminalText}).includes('made-up session')`);
      // A moment for anything that would take focus late.
      await page.settle(150);
    };

    await t.step('a click on a running background session opens its Terminal, attached, with the keyboard', async () => {
      await t.fresh({ search: '?view=all' });
      await openFromRow(t, NAMES.running);
      t.expectEqual(await page.evaluate(viewTab), 'Terminal', 'it opens on Terminal');
      await attached(NAMES.running);
      t.expectEqual(server.records.attaches.map((each) => each.name), [NAMES.running], 'attached once, to it');
      t.expect(await page.evaluate(`${viewTabButton('Terminal')}.textContent.includes(', attached')`), 'the tab says it is attached');
      t.expect(await page.evaluate(inTerminal), 'the terminal has the keyboard after a click on its row', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(shownHint), 'leave', "the bar shows F6's hint while it has the keyboard");
      await t.shot('row-attached');
    });

    await t.step("the screen's last row and column are inside its visible box, at this height and at shorter ones, and the session has its size", async () => {
      await expectFits(t, NAMES.running, 'on attach');
      for (const less of HEIGHT_STEPS.slice(1)) {
        await page.send('Emulation.setDeviceMetricsOverride', { width: t.viewport.width, height: t.viewport.height - less, deviceScaleFactor: 1, mobile: false });
        await expectFits(t, NAMES.running, `${less} px shorter`);
      }
      await page.send('Emulation.setDeviceMetricsOverride', { width: t.viewport.width, height: t.viewport.height, deviceScaleFactor: 1, mobile: false });
      await expectFits(t, NAMES.running, 'back at the window height');
      await t.shot('fits');
    });

    await t.step('a key then reaches the session', async () => {
      await page.key('x');
      await page.settle(100);
      t.expectEqual(keys(), [`${NAMES.running}: "x"`], 'the key, once, to that session');
    });

    let prompting = '';
    await t.step('after a reload it attaches but takes no keyboard, and keys reach nothing', async () => {
      prompting = await page.evaluate<string>(`${row(NAMES.prompting)}?.dataset.openSession ?? ''`);
      await page.navigate(`/?view=all&session=${prompting}`);
      await attached(NAMES.prompting);
      server.clearRecords();
      await page.reload();
      await attached(NAMES.prompting);
      t.expectEqual(server.records.attaches.map((each) => each.name), [NAMES.prompting], 'it attached again after the reload');
      t.expect(!(await page.evaluate(inTerminal)), 'the terminal takes no keyboard', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(focused), 'the page', 'nothing has focus');
      t.expectEqual(await page.evaluate(shownHint), 'type', 'the bar says how to type to it');
      t.expectEqual(await page.evaluate(`${VIEW}.querySelector('.attach-type-hint').textContent`), TYPE_HINT, 'the hint');
      await expectFits(t, NAMES.prompting, 'after the reload');
      await t.shot('reload-no-focus');
      // Enter would approve the prompt's first option; `/compact` and Enter would send a slash command.
      for (const key of ['Enter', 'Enter', '/', 'c', 'Enter']) await page.key(key);
      await page.settle(150);
      t.expectEqual(keys(), [], 'no key reached any session');
    });

    await t.step('a click on the screen gives it the keyboard, without resizing it', async () => {
      // Below 1,200 px the `/` above closed the view over the list, and focused the filter: open it again.
      if ((await page.evaluate(viewName)) !== NAMES.prompting) {
        await page.navigate(`/?view=all&session=${prompting}`);
        await attached(NAMES.prompting);
        server.clearRecords();
      }
      const before = resizes();
      await page.click('the screen', SCREEN);
      await page.settle(100);
      t.expect(await page.evaluate(inTerminal), 'the terminal has the keyboard', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(shownHint), 'leave', "F6's hint now");
      await page.key('y');
      await page.settle(100);
      t.expectEqual(keys(), [`${NAMES.prompting}: "y"`], 'a key reaches the session');
      t.expectEqual(resizes(), before, 'focus coming in resized nothing');
      t.expect(await page.evaluate(RING), 'the screen shows the focus ring', await page.evaluate(`getComputedStyle(${SCREEN}).boxShadow`));
    });

    await t.step('⌘+Backspace, ⌘+← and ⌘+→ send Ctrl+U, Ctrl+A and Ctrl+E (W151)', async () => {
      server.clearRecords();
      for (const key of ['Backspace', 'ArrowLeft', 'ArrowRight']) await page.key(key, { meta: true });
      await page.settle(100);
      t.expectEqual(keys(), ['\u0015', '\u0001', '\u0005'].map((data) => `${NAMES.prompting}: ${q(data)}`), 'each reaches the session as its readline key');
      await page.key('Backspace');
      await page.settle(100);
      t.expectEqual(keys().at(-1), `${NAMES.prompting}: ${q('\u007f')}`, 'a plain Backspace is still DEL');
      // The next step expects the one "y" a key on the screen sent.
      server.clearRecords();
      await page.key('y');
      await page.settle(100);
    });

    await t.step('F6 takes the keyboard back to the Terminal tab, without resizing it', async () => {
      const before = resizes();
      await page.key('F6');
      t.expect(await page.evaluate(`document.activeElement?.getAttribute('role') === 'tab'`), 'focus is on the tab', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(shownHint), 'type', 'the type hint is back');
      await page.key('z');
      await page.settle(100);
      t.expectEqual(keys(), [`${NAMES.prompting}: "y"`], 'the next key reaches nothing');
      t.expectEqual(resizes(), before, 'focus going out resized nothing');
      t.expect(!(await page.evaluate(RING)), 'the focus ring has gone', await page.evaluate(`getComputedStyle(${SCREEN}).boxShadow`));
    });

    await t.step('a dropped connection reconnects by itself, shows Reconnecting…, and leaves the keyboard where it was (W206)', async () => {
      server.clearRecords();
      server.dropAttaches();
      await page.waitFor('Reconnecting…', `${attachStatus} === 'reconnecting'`, 2000);
      t.expectEqual(await page.evaluate(`${VIEW}.querySelector('.attach-status .badge').textContent`), 'Reconnecting…', 'the badge');
      t.expect(!(await page.evaluate(`!!${VIEW}.querySelector('.attach-notice')`)), 'no Detached notice');
      await t.shot('reconnecting');
      await page.waitFor('the reconnect', `${attachStatus} === 'attached'`, 5000);
      t.expectEqual(server.records.attaches.map((each) => [each.name, each.restart ?? false]), [[NAMES.prompting, false]], 'one attach, never a restart');
      t.expect(await page.evaluate(`document.activeElement?.getAttribute('role') === 'tab'`), 'focus stays on the Terminal tab', await page.evaluate(focused));
    });

    await t.step("with focus in the screen, a drop sends it to the Terminal tab, and keys wait for a click after the reconnect (W206's review, M1)", async () => {
      await page.click('the screen', SCREEN);
      await page.settle(100);
      t.expectEqual(await page.evaluate(shownHint), 'leave', 'the screen has the keyboard');
      server.clearRecords();
      server.dropAttaches();
      await page.waitFor('Reconnecting…', `${attachStatus} === 'reconnecting'`, 2000);
      t.expect(await page.evaluate(`document.activeElement?.getAttribute('role') === 'tab'`), 'focus went to the Terminal tab', await page.evaluate(focused));
      await page.waitFor('the reconnect', `${attachStatus} === 'attached'`, 5000);
      t.expect(await page.evaluate(`document.activeElement?.getAttribute('role') === 'tab'`), 'focus is still on the Terminal tab', await page.evaluate(focused));
      t.expectEqual(await page.evaluate(shownHint), 'type', 'the type hint says to click or Tab');
      t.expectEqual(keys(), [], 'nothing typed');
    });

    await t.step('Ctrl+Z and a second Ctrl+C never reach the session; the first Ctrl+C does (W206)', async () => {
      await page.click('the screen', SCREEN);
      await page.settle(100);
      server.clearRecords();
      await page.key('z', { ctrl: true });
      await page.key('c', { ctrl: true });
      await page.key('c', { ctrl: true });
      await page.settle(100);
      t.expectEqual(keys(), [`${NAMES.prompting}: ${q('\u0003')}`], 'only the first Ctrl+C');
      t.expectEqual(await page.evaluate(attachStatus), 'attached', 'still attached');
      await page.key('F6');
    });

    await t.step('a paste on the Terminal tab goes to the terminal, which takes the keyboard (W151)', async () => {
      server.clearRecords();
      // A paste event as the browser fires one for ⌘V, on what has focus: the Terminal tab, after F6.
      const unhandled = await page.evaluate<boolean>(`(() => {
        const data = new DataTransfer();
        data.setData('text/plain', 'pasted');
        return document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
      await page.settle(100);
      t.expect(!unhandled, 'the page took the paste');
      t.expectEqual(keys(), [`${NAMES.prompting}: "pasted"`], 'it reaches the session');
      t.expect(await page.evaluate(inTerminal), 'the terminal has the keyboard', await page.evaluate(focused));
      t.expect(await page.evaluate(RING), 'the screen shows the focus ring again');
    });

    await t.step("Claude Code's agent view, spotted by its title, gets no keys or pastes; Back to this session attaches again (W258)", async () => {
      server.clearRecords();
      // The title the agent view sets as it opens, after ← at an empty prompt (Claude Code 2.1.345), and a made-up line.
      server.writeAttaches('\u001b]0;3 awaiting input · claude agents\u0007\r\nmade-up agent view\r\n');
      const shown = `!!${VIEW}?.querySelector('.attach-agent-view')`;
      await page.waitFor('the agent view notice', shown, 2000);
      // A paste on what has focus, the screen: xterm.js's own paste, which pitwall then sends nowhere. No key presses (W64).
      await page.evaluate(`(() => {
        const data = new DataTransfer();
        data.setData('text/plain', 'pasted');
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      })()`);
      await page.settle(150);
      t.expectEqual(keys(), [], 'the paste reaches no session');
      t.expectEqual(await page.evaluate(attachStatus), 'attached', 'still attached');
      await t.shot('agent-view');
      await page.click('Back to this session', `${VIEW}?.querySelector('.attach-agent-view button')`);
      await page.waitFor('the notice gone', `!${shown}`, 2000);
      await page.waitFor('attached again', `${attachStatus} === 'attached'`, 5000);
      t.expectEqual(server.records.attaches.map((each) => [each.name, each.restart ?? false]), [[NAMES.prompting, false]], 'one attach, to the same session, never a restart');
    });

    await t.step('j passing through attaches only the session it rests on, with no keyboard', async () => {
      await t.fresh({ search: '?view=all' });
      await openFromRow(t, NAMES.conversation);
      await page.evaluate(`${VIEW}.querySelector('h2').focus()`);
      for (const name of [NAMES.running, NAMES.running2, NAMES.running3]) {
        await page.key('j');
        await page.waitFor(name, `${viewName} === ${q(name)}`, 2000);
      }
      t.expectEqual(server.records.attaches, [], 'nothing attached while passing through');
      await page.waitFor('the attach', `${attachStatus} === 'attached'`, 3000);
      await page.settle(150);
      t.expectEqual(server.records.attaches.map((each) => each.name), [NAMES.running3], 'only the one it rested on attached');
      t.expectEqual(await page.evaluate(focused), 'the view heading', 'focus stays on the view heading');
      t.expectEqual(await page.evaluate(shownHint), 'type', 'the bar says how to type to it');
      await expectFits(t, NAMES.running3, 'stepped onto');
    });

    await t.step('a finished session opens on Conversation, and its Terminal asks before restarting it', async () => {
      await t.fresh({ search: '?view=all' });
      await openFinished(t);
      await openFromRow(t, NAMES.finished);
      await page.settle(200);
      t.expectEqual(await page.evaluate(viewTab), 'Conversation', 'it opens on Conversation');
      // Since W107 it can be resumed in the background too, beside how to message it.
      t.expectEqual(await page.evaluate(`${VIEW}.querySelector('.session-view-note')?.textContent`), 'To message it, open its Terminal tab, which asks before restarting it, or resume it here in the background.', 'its note');
      t.expect(await page.evaluate<boolean>(`[...${VIEW}.querySelectorAll('.ended-actions button')].some((b) => b.textContent.trim() === 'Resume in background')`), 'Resume in background beside it');
      await page.click('the Terminal tab', viewTabButton('Terminal'));
      await page.waitFor('the question', `!!${VIEW}.querySelector('.attach .inline-confirm[role="alertdialog"]')`);
      t.expectEqual(await page.evaluate(`${VIEW}.querySelector('.attach .inline-confirm-question').textContent`), 'Restart and attach?', 'it asks first');
      t.expectEqual(server.records.attaches, [], 'nothing attached before the answer');
      await t.shot('restart-asks');
      await page.click('Restart and attach', `[...${VIEW}.querySelectorAll('.attach .inline-confirm button')].find((b) => b.textContent.trim() === 'Restart and attach')`);
      await page.waitFor('the attach', `${attachStatus} === 'attached'`, 3000);
      t.expectEqual(server.records.attaches, [{ sessionId: server.world.byName(NAMES.finished).sessionId, name: NAMES.finished, restart: true }], 'attached once, as a restart');
      await expectFits(t, NAMES.finished, 'after the restart');
    });

    await t.step("after a hand-off the bar offers Clear context and resume: off with the cards' reason while the job works, then one click clears it, and no key reaches the session (W217 option B)", async () => {
      const job = server.world.byName(NAMES.running);
      const handoff = handoffProposal(job.sessionId);
      const BAR = `${VIEW}?.querySelector('.attach-bar')`;
      const BUTTON = `${BAR}?.querySelector('[data-clear-resume]')`;
      const look = () =>
        page.evaluate<{ label: string | undefined; disabled: string | null | undefined; note: string | undefined; inside: boolean; text: string | undefined }>(`(() => {
          const b = ${BUTTON};
          const v = ${VIEW}.getBoundingClientRect();
          const r = b?.getBoundingClientRect();
          return { label: ${BAR}?.querySelector('.attach-handoff-label')?.textContent, disabled: b?.getAttribute('aria-disabled'), note: ${VIEW}.querySelector('[data-clear-wait]')?.textContent, inside: !!r && r.left >= v.left && r.right <= v.right, text: b?.textContent.trim() };
        })()`);
      await t.fresh({ search: '?view=all' });
      server.world.need(job.sessionId, { state: 'working', status: 'busy' });
      server.world.spinOff(job.sessionId, handoff);
      server.broadcast();
      // The row moves once the snapshot lands (Handed off): let the list settle so the click finds it, not the row now in its place.
      await page.settle(300);
      await openFromRow(t, NAMES.running);
      await attached(NAMES.running);
      await page.waitFor('the button', `!!${BUTTON}`);
      const busy = await look();
      t.expectEqual(busy.label, 'Handed off', 'the bar says it handed off');
      t.expectEqual(busy.text, 'Clear context and resume', 'beside Clear context and resume');
      t.expectEqual(busy.disabled, 'true', 'off while the job works on a turn');
      t.expect(busy.note?.startsWith('The job is working on a turn.') === true, "with the cards' reason under the bar", busy.note);
      t.expect(busy.inside, 'the button is inside the view', busy);
      await expectFits(t, NAMES.running, 'with the hand-off on the bar');
      await t.shot('handoff-busy');

      server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      server.broadcast();
      await page.waitFor('the button to turn on', `${BUTTON}?.getAttribute('aria-disabled') !== 'true'`);
      t.expectEqual((await look()).note, undefined, 'no reason once the job is idle');
      await t.shot('handoff');
      server.clearRecords();
      await page.click('Clear context and resume', BUTTON);
      await page.waitFor('the clear', `document.body.textContent.includes('sent it the prompt')`);
      t.expectEqual(server.records.clears, [{ name: NAMES.running, key: handoff.key, status: 200 }], 'the server was asked once, by the proposal’s key');
      t.expectEqual(server.records.spawns, [], 'nothing was started');
      t.expectEqual(keys(), [], 'no key reached the session');
      const focusOn = await page.evaluate<string | undefined>(`(() => { const a = document.activeElement; return a ? (a.getAttribute('role') ?? a.tagName) + ':' + (a.textContent ?? '').trim().slice(0, 20) : undefined; })()`);
      t.expect(focusOn?.startsWith('tab:Terminal') === true, 'focus goes to the Terminal tab, as F6 sends it, not to the page', focusOn);
      server.world.spinOff(job.sessionId, undefined);
      server.broadcast();
    });

    await t.step("an automatic thread's wait shows its countdown and Ask instead on the bar, and a click on Ask instead sets the thread to Ask; never for a recap-quoted hand-off (W217 option A)", async () => {
      const job = server.world.byName(NAMES.running);
      const handoff = handoffProposal(job.sessionId);
      const COUNTDOWN = `${VIEW}?.querySelector('.attach-bar [data-auto-continue-bar]')`;
      const ASK = `${VIEW}?.querySelector('.attach-bar [data-auto-ask]')`;
      await t.fresh({ search: '?view=all' });
      server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      server.world.spinOff(job.sessionId, handoff);
      server.world.autoContinue(job.sessionId, { kind: 'waiting', key: handoff.key, at: new Date(Date.now() + 30_000).toISOString() });
      server.broadcast();
      // The row moves once the snapshot lands (Handed off): let the list settle so the click finds it, not the row now in its place.
      await page.settle(300);
      await openFromRow(t, NAMES.running);
      await attached(NAMES.running);
      await page.waitFor('the countdown', `!!${COUNTDOWN}`);
      const bar = await page.evaluate<{ text: string | undefined; ask: string | undefined; inside: boolean }>(`(() => {
        const v = ${VIEW}.getBoundingClientRect();
        const a = ${ASK};
        // Ask instead, and Clear context and resume beside it, both inside the view at every width.
        const inside = [a, ${VIEW}.querySelector('.attach-bar [data-clear-resume]')].every((b) => { const r = b?.getBoundingClientRect(); return !!r && r.left >= v.left && r.right <= v.right; });
        return { text: ${COUNTDOWN}?.textContent, ask: a?.textContent.trim(), inside };
      })()`);
      t.expect(bar.text?.startsWith('Continues automatically') === true, 'the bar counts down', bar);
      t.expectEqual(bar.ask, 'Ask instead', 'beside Ask instead');
      t.expect(bar.inside, 'Ask instead and Clear context and resume are inside the view', bar);
      await expectFits(t, NAMES.running, 'with the countdown on the bar');
      await t.shot('handoff-auto-wait');
      server.clearRecords();
      await page.click('Ask instead', ASK);
      await page.settle(300);
      t.expectEqual(server.records.handoffModePosts, [{ path: '/api/handoff-mode/thread', body: { sessionId: job.sessionId, mode: 'ask' }, status: 200 }], 'sent once, Ask by the session id');
      t.expectEqual(keys(), [], 'no key reached the session');

      // The same wait on a recap-quoted hand-off: no countdown, as the server never waits on one (the re-review).
      server.world.spinOff(job.sessionId, handoff.kind === 'proposal' ? { ...handoff, source: 'recap' } : handoff);
      server.broadcast();
      await page.settle(300);
      t.expectEqual(await page.evaluate(`!${COUNTDOWN}`), true, 'no countdown for a recap-quoted hand-off');
      await t.shot('handoff-auto-recap');
      server.world.autoContinue(job.sessionId, undefined);
      server.world.spinOff(job.sessionId, undefined);
      server.broadcast();
    });

    await t.step("the Session view's actions menu sets this thread's hand-off mode: Off takes the bar's button away, pitwall's setting brings it back (W217)", async () => {
      const job = server.world.byName(NAMES.running);
      const BUTTON = `${VIEW}?.querySelector('.attach-bar [data-clear-resume]')`;
      const MENU_BUTTON = `${VIEW}?.querySelector('button[aria-label="Session actions"]')`;
      const radio = (label: string) => `[...(${VIEW}?.querySelectorAll('[role="menuitemradio"]') ?? [])].find((item) => item.textContent.trim().startsWith(${q(label)}))`;
      await t.fresh({ search: '?view=all' });
      server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      server.world.spinOff(job.sessionId, handoffProposal(job.sessionId));
      server.broadcast();
      // The row moves once the snapshot lands (Handed off): let the list settle so the click finds it, not the row now in its place.
      await page.settle(300);
      await openFromRow(t, NAMES.running);
      await attached(NAMES.running);
      await page.waitFor('the button', `!!${BUTTON}`);
      await page.click('Session actions', MENU_BUTTON);
      await page.waitFor('the hand-off group', `!!${radio('Off')}`);
      t.expectEqual(
        await page.evaluate(`[...${VIEW}.querySelectorAll('[role="menuitemradio"]')].map((item) => item.getAttribute('aria-checked'))`),
        ['true', 'false', 'false', 'false'],
        "pitwall's setting is the thread's to start with",
      );
      await t.shot('handoff-menu');
      server.clearRecords();
      await page.click('Off', radio('Off'));
      await page.waitFor("the bar's button to go", `!${BUTTON}`);
      t.expectEqual(server.records.handoffModePosts, [{ path: '/api/handoff-mode/thread', body: { sessionId: job.sessionId, mode: 'off' }, status: 200 }], 'sent once, by the session id');
      t.expectEqual(await page.evaluate(`${VIEW}?.querySelector('.attach-handoff') === null`), true, 'no Handed off on the bar');
      await expectFits(t, NAMES.running, 'with the hand-off mode off');
      await t.shot('handoff-off');
      await page.click('Session actions', MENU_BUTTON);
      await page.waitFor('the hand-off group', `!!${radio("pitwall's setting")}`);
      await page.click("pitwall's setting", radio("pitwall's setting"));
      await page.waitFor("the bar's button to come back", `!!${BUTTON}`);
      server.world.spinOff(job.sessionId, undefined);
      server.broadcast();
    });
  },
};

export default part;
