// Answering a session's permission prompt from the page (W263): the card in Needs you and in the Session
// view, with the tool, its whole input and Allow and Deny. Clicks only: it sends no key presses.

import type { PermissionPrompt } from '../../../src/shared/protocol.js';
import { NAMES } from '../fixtures.js';
import type { Case, Part } from '../runner.js';
import { rowNames, VIEW, viewName, viewTab, viewTabButton } from './_dom.js';

const q = JSON.stringify;
const LONG = `cat > notes.md <<'EOF'\n${Array.from({ length: 40 }, (_, i) => `Made-up line ${i + 1} of the notes.`).join('\n')}\nEOF`;
const at = () => new Date(Date.now() - 20_000).toISOString();
const short = (): PermissionPrompt => ({ id: 'made-up-prompt-1', at: at(), toolName: 'Bash', input: { command: 'npm run deploy -- --dry-run', description: 'Check the deploy', timeout: 60000 }, inTranscript: true });
const long = (): PermissionPrompt => ({ id: 'made-up-prompt-2', at: at(), toolName: 'Bash', input: { command: `${LONG} # \u202egnp.exe\u200b`, description: 'Write the notes' }, inTranscript: false, subagent: true });
/** An Edit taller than half a window. */
const edit = (id: string, file: string): PermissionPrompt => ({ id, at: at(), toolName: 'Edit', input: { file_path: file, old_string: LONG, new_string: LONG, replace_all: false }, inTranscript: true });

const card = (id: string, root = 'document') => `${root}?.querySelector('[data-permission-prompt=${q(id)}]')`;
const button = (id: string, label: string, root?: string) => `[...(${card(id, root)}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === ${q(label)})`;
const fields = (id: string, root?: string) => `[...${card(id, root)}.querySelectorAll('[data-input-field]')].map((f) => [f.dataset.inputField, f.querySelector('.approval-text').textContent])`;
const fits = (id: string, root?: string) => `(() => { const c = ${card(id, root)}; const r = c.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && c.scrollWidth <= c.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1; })()`;
const armed = (id: string, root?: string) => `${button(id, 'Allow', root)}?.getAttribute('aria-disabled') !== 'true' && !${button(id, 'Allow', root)}?.disabled`;

/** The made-up session that shows a prompt, showing `prompts`. */
async function showing(t: Case, prompts: PermissionPrompt[], search: string): Promise<void> {
  await t.fresh({ search, prs: 'off' });
  const id = await t.page.evaluate<string>(`[...document.querySelectorAll('.session-list [data-open-session]')].find((el) => el.textContent.trim() === ${q(NAMES.prompting)})?.dataset.openSession`);
  t.server.world.permissionPrompts(id, prompts);
  t.server.broadcast();
}

const part: Part = {
  name: 'permission-prompts',
  title: "A session's permission prompt (W263): its card in Needs you and in the Session view, the whole input, and Allow and Deny; clicks only",
  async run(t) {
    const { page, server } = t;

    await t.step('Needs you: the card names the session and the tool, with every field of the input; Allow answers it and the card goes', async () => {
      await showing(t, [short()], '?view=needs-you');
      await page.waitFor('the card', `!!${card('made-up-prompt-1')}`);
      t.expectEqual(await page.evaluate(`${card('made-up-prompt-1')}.querySelector('h4').textContent`), `${NAMES.prompting} asks to use Bash`, 'its heading');
      t.expectEqual(await page.evaluate(fields('made-up-prompt-1')), [['command', 'npm run deploy -- --dry-run'], ['timeout', '60000'], ['description', 'Check the deploy']], 'every field, the description last');
      t.expect(await page.evaluate<boolean>(`${card('made-up-prompt-1')}.textContent.includes("Matches the session's transcript.")`), 'it says the transcript has the call');
      t.expect(await page.evaluate<boolean>(fits('made-up-prompt-1')), 'the card fits the window');
      await page.waitFor('Allow to be on', armed('made-up-prompt-1'));
      await t.shot('needs-you');
      await page.click('Allow', button('made-up-prompt-1', 'Allow'));
      await page.waitFor('the card to go', `!${card('made-up-prompt-1')}`);
      t.expectEqual(server.records.permissionAnswers, [{ name: NAMES.prompting, id: 'made-up-prompt-1', body: { behavior: 'allow' }, status: 200 }], 'one allow, for that prompt');
      await page.waitFor('its row to leave', `!${rowNames}.includes(${q(NAMES.prompting)})`);
    });

    await t.step('the Session view: a long input scrolls, says how long it is and draws hidden characters as codes, with the buttons after the last field; Deny answers it', async () => {
      await showing(t, [long()], '?view=needs-you');
      await page.waitFor('the card in Needs you', `!!${card('made-up-prompt-2')}`);
      await page.settle(300);
      await page.click('Open session', button('made-up-prompt-2', 'Open session'));
      await page.waitFor('its view', `${viewName} === ${q(NAMES.prompting)}`);
      await page.waitFor('the card in the view', `!!${card('made-up-prompt-2', VIEW)}`);
      const look = await page.evaluate<Record<string, unknown>>(`(() => {
        const c = ${card('made-up-prompt-2', VIEW)};
        const text = c.querySelector('[data-input-field="command"] .approval-text');
        const last = [...c.querySelectorAll('[data-input-field]')].at(-1);
        const box = c.closest('.permission-prompts-scroll');
        const early = box.scrollHeight > box.clientHeight + 1 && ${button('made-up-prompt-2', 'Allow', VIEW)}.getBoundingClientRect().top < box.getBoundingClientRect().bottom;
        const after = ${button('made-up-prompt-2', 'Allow', VIEW)}.getBoundingClientRect().top >= last.getBoundingClientRect().bottom;
        const tabs = ${VIEW}.querySelector('.session-tabs').getBoundingClientRect();
        return { title: c.querySelector('h4').textContent, scrolls: text.scrollHeight > text.clientHeight + 1, whole: text.textContent.endsWith('EOF # U+202Egnp.exeU+200B'), codes: text.querySelectorAll('.approval-hidden').length,
          note: /43 lines|42 lines/.test(c.textContent) && c.textContent.includes('scroll to read it all before you allow it'), noTerminalNote: ${VIEW}.querySelector('.session-view-waiting-note') === null, unfound: c.textContent.includes("couldn't find this call in the session's transcript"), sub: c.textContent.includes('One of its sub-agents asks.'),
          early, after, inside: box.getBoundingClientRect().bottom <= tabs.top + 1, tabs: tabs.bottom <= innerHeight };
      })()`);
      t.expectEqual(look, { title: 'Allow Bash?', scrolls: true, whole: true, codes: 2, note: true, noTerminalNote: true, unfound: true, sub: true, early: false, after: true, inside: true, tabs: true }, 'the card in the Session view');
      t.expect(await page.evaluate<boolean>(fits('made-up-prompt-2', VIEW)), 'the card fits the window');
      await page.waitFor('Deny to be on', armed('made-up-prompt-2', VIEW));
      await t.shot('session-view');
      await page.click('Deny', button('made-up-prompt-2', 'Deny', VIEW));
      await page.waitFor('the card to go', `!${card('made-up-prompt-2')}`);
      t.expectEqual(server.records.permissionAnswers, [{ name: NAMES.prompting, id: 'made-up-prompt-2', body: { behavior: 'deny' }, status: 200 }], 'one deny, for that prompt');
    });

    /** Needs you or the Session view with three tall cards, `read` scrolled to its buttons or its top, then `gone` answered elsewhere: what's in the box. */
    const afterOneGoes = async (inView: boolean, read: number, where: 'buttons' | 'top', gone: number) => {
      const cards = [edit('made-up-prompt-3', 'src/export.ts'), edit('made-up-prompt-4', 'src/retry.ts'), edit('made-up-prompt-5', 'src/queue.ts')];
      await showing(t, cards, '?view=needs-you');
      await page.waitFor('the first card in Needs you', `!!${card(cards[0]!.id)}`);
      await page.settle(300);
      const root = inView ? VIEW : `document.querySelector('.session-list')`;
      if (inView) {
        await page.click('Open session', button(cards[0]!.id, 'Open session'));
        await page.waitFor('the cards in the view', `!!${card(cards[2]!.id, VIEW)}`);
        await page.settle(100);
      }
      const id = await page.evaluate<string>(`[...document.querySelectorAll('.session-list [data-open-session]')].find((el) => el.textContent.trim() === ${q(NAMES.prompting)}).dataset.openSession`);
      await page.evaluate(where === 'buttons' ? `${button(cards[read]!.id, 'Allow', root)}.scrollIntoView({ block: 'end' })` : `${card(cards[read]!.id, root)}.querySelector('h4').scrollIntoView({ block: 'start' })`);
      server.world.permissionPrompts(id, cards.filter((_, i) => i !== gone));
      server.broadcast();
      await page.waitFor('the card to go', `!${card(cards[gone]!.id, root)}`);
      return page.evaluate(`(() => {
        const left = [...${root}.querySelectorAll('[data-permission-prompt]')];
        let [top, bottom] = [0, innerHeight];
        for (let p = left[0].parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowY !== 'visible') { const r = p.getBoundingClientRect(); top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
        const cut = left.find((c) => c.querySelector('h4').getBoundingClientRect().top < top - 1 && c.getBoundingClientRect().bottom > top + 1);
        const within = (el) => { const r = el.getBoundingClientRect(); return r.top >= top - 1 && r.bottom <= bottom + 1; };
        const files = (els) => els.map((el) => el.closest('[data-permission-prompt]').querySelector('[data-input-field="file_path"] .approval-text').textContent);
        return { first: files(left.map((c) => c.querySelector('h4')).filter(within))[0], cut: cut ? files([cut]) : [] };
      })()`);
    };

    await t.step('three prompts: one answered elsewhere never leaves another at its buttons, and never moves the one being read', async () => {
      for (const inView of [false, true]) {
        const place = inView ? 'in the Session view' : 'in Needs you';
        t.expectEqual(await afterOneGoes(inView, 0, 'buttons', 0), { first: 'src/retry.ts', cut: [] }, `${place}, the first goes, read to its end: the next shows from its heading`);
        t.expectEqual(await afterOneGoes(inView, 2, 'buttons', 2), { first: 'src/retry.ts', cut: [] }, `${place}, the last goes, read to its end: the one before shows from its heading`);
        t.expectEqual(await afterOneGoes(inView, 0, 'top', 1), { first: 'src/export.ts', cut: [] }, `${place}, the second goes while you read the first from its top: it stays`);
      }
    });

    await t.step('the Session view, on a long conversation: the cards keep their room, and Allow can be reached', async () => {
      await showing(t, [long()], '?view=needs-you');
      await page.waitFor('the card in Needs you', `!!${card('made-up-prompt-2')}`);
      await page.settle(300);
      await page.click('Open session', button('made-up-prompt-2', 'Open session'));
      await page.waitFor('the card in the view', `!!${card('made-up-prompt-2', VIEW)}`);
      await page.click('Conversation', viewTabButton('Conversation'));
      await page.waitFor('the Conversation tab', `${viewTab} === 'Conversation'`);
      const height = await page.evaluate<number>(`(() => {
        const body = ${VIEW}.querySelector('.session-view-body[role="tabpanel"]:not([hidden])');
        const tall = document.createElement('div');
        tall.style.height = '30000px';
        body.append(tall);
        return ${VIEW}.querySelector('.permission-prompts-scroll').clientHeight;
      })()`);
      t.expect(height >= 90, 'the cards have at least 90 px', height);
      await page.evaluate(`${button('made-up-prompt-2', 'Allow', VIEW)}.scrollIntoView({ block: 'nearest' })`);
      await page.waitFor('Allow to be on', armed('made-up-prompt-2', VIEW));
      await page.click('Allow', button('made-up-prompt-2', 'Allow', VIEW));
      await page.waitFor('the card to go', `!${card('made-up-prompt-2')}`);
    });
  },
};

export default part;
