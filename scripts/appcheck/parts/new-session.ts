// The New session dialog (docs/design-system.md, 4: Dialogs; W12): from the header or `n`, with the
// roots' directories; Start session asks for a first prompt; a start says so in a toast, and the
// session's view opens once the index lists it, as the fake server does a moment later; Directory is
// one autocomplete (W70, W140), whose text focus selects, which lists the groups' directories and the
// root first, narrows as you type, highlights the first match as you type so Enter takes it (W142), and starts a session in it; files for the first prompt (W82), through
// Attach files, a drop and a paste, refused ones, the server's refusal and its 503, Remove, which
// asks the server to remove a kept one, an upload that's slow, one that fails, a start that sends
// their ids, and a close that asks the server to remove them; Cancel closes it. + New session and `n`
// start in the repo or directory selected in the repo list, never the open session's, and from a view
// with no directory chosen (W147, D27). A session's proposal's Start (W163) opens it filled in with
// the proposal, once the server has checked it, and a refused check says why on the card. Profile
// (W155) starts on Build and fills Model, Effort and Sub-agents; a pick fills them again, a change to
// any of them shows Customized (Phil, 2026-11-09), the line after Sub-agents names the profile's
// skill, and a start sends all three. W63's switch to the new session's group and tab is its own
// part, new-session-selected.

import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { API_SERVER, BLOG, CODE, DEMO_APP, DEMO_APP_WEB, handoffProposal, NAMES, SPIN_OFF, SPIN_OFF_PROMPT } from '../fixtures.js';
import type { Case, Part } from '../runner.js';
import { FAIL_UPLOAD, SLOW_UPLOAD, STALLED_UPLOAD, UNAVAILABLE_UPLOAD, UNTRUSTED_FOLDER, UNTRUSTED_REPO, UNTRUSTED_REPO_UPLOAD, UNTRUSTED_UPLOAD } from '../server.js';
import { chooseDirectory, chooseOption, DIALOG, dialogBox, dialogButton, dialogName, focused, headerButton, openDialog, openFromRow, shortPath, toasts, viewName } from './_dom.js';

const q = JSON.stringify;
const field = (label: string) => `[...(${DIALOG}?.querySelectorAll('input, select, textarea') ?? [])].find((el) => el.labels?.[0]?.textContent.trim().startsWith(${q(label)}))`;
const DIRECTORY = field('Directory');
const PROMPT = field('First prompt');
const FIRST_PROMPT = 'A made-up first prompt for the app check.';
const COMBOBOX = `${DIALOG}?.querySelector('[role="combobox"]')`;
/** The options the list shows, as they read. */
const OPTIONS = `[...(${DIALOG}?.querySelectorAll('[role="listbox"] [role="option"]') ?? [])].filter((el) => !el.closest('[hidden]')).map((el) => el.textContent)`;
const EXPANDED = `${COMBOBOX}?.getAttribute('aria-expanded')`;
const ACTIVE = `document.getElementById(${COMBOBOX}?.getAttribute('aria-activedescendant') ?? '')`;
/** Directory's options as they read, without "repo", in order, open or not: while it shows the chosen one, every one. */
const DIRECTORY_LABELS = `[...(${DIALOG}?.querySelectorAll('[role="listbox"] [role="option"]') ?? [])].map((el) => el.textContent.replace(/, repo$/, ''))`;
/** A made-up worktree of the api-server repo, whose group keeps it, as a worktree's does (world.move()). */
const WORKTREE = `${API_SERVER}/.claude/worktrees/pitwall-test-wt`;
/** Profile's choice as it shows, its profiles' names, and the line that describes it, its skill's (W155). */
const SHOWN_PROFILE = `(() => { const select = ${field('Profile')}; return select?.options[select.selectedIndex]?.textContent; })()`;
const PROFILE_NAMES = `[...${field('Profile')}.options].filter((option) => !option.disabled).map((option) => option.textContent)`;
const PROFILE_HINT = `document.getElementById(${field('Profile')}?.getAttribute('aria-describedby') ?? '')?.textContent ?? null`;
/** Model, Effort and Sub-agents' values (W155). */
const THREE = `[${field('Model')}.value, ${field('Effort')}.value, ${field('Sub-agents')}.value]`;
/** The made-up config file's Review's skill line (scripts/appcheck/server.ts), and Customized's. */
const REVIEW_SKILL = 'Starts with /agent-roles:role-reviewer, which must be installed where the session runs.';
const REVIEW_SKILL_CUSTOMIZED = "Starts with /agent-roles:role-reviewer, the Review profile's skill, which must be installed where the session runs.";
/** What a start on Build, untouched, sends besides the rest, in the fake server's record's order. */
const BUILD = { profile: 'Build', model: 'claude-opus-5-5', effort: 'high', subagentModel: 'sonnet' } as const;
/** Each request for the directory list, as the fake server recorded it. */
const listRequests = (requests: string[]) => requests.filter((request) => request.startsWith('GET /api/directories '));

/** The 10 MiB limit (ATTACHMENT_MAX_BYTES). */
const MAX_BYTES = 10 * 1024 * 1024;
/** The files' rows, and each one's name and state, as listed. */
const ROWS = `[...(${DIALOG}?.querySelectorAll('.attachment') ?? [])]`;
const LISTED = `${ROWS}.map((row) => [row.querySelector('.attachment-name').textContent, row.dataset.state])`;
const problemOf = (name: string) => `${ROWS}.find((row) => row.querySelector('.attachment-name').textContent === ${q(name)})?.querySelector('.attachment-problem')?.textContent`;
/** What describes an element, its aria-describedby's text, joined. */
const describedText = (element: string) => `((${element})?.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' | ')`;
const START_OFF = `${dialogButton('Start session')}?.getAttribute('aria-disabled') === 'true'`;
const ROW_COUNT = `${ROWS}.length`;
const settledRows = (count: number) => `${ROWS}.length === ${count} && ${ROWS}.every((row) => row.dataset.state !== 'waiting' && row.dataset.state !== 'uploading')`;

/** A file to hand the page: its bytes as base64, or text, or a size of zeros. */
type MadeUpFile = { name: string; type: string; base64?: string; text?: string; size?: number };

/** A DataTransfer holding `files`, made in the page. */
const transfer = (files: MadeUpFile[]) => `(() => {
  const transfer = new DataTransfer();
  for (const f of ${q(files)}) {
    const bytes = f.base64 !== undefined ? Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0)) : f.text !== undefined ? new TextEncoder().encode(f.text) : new Uint8Array(f.size ?? 0);
    transfer.items.add(new File([bytes], f.name, { type: f.type }));
  }
  return transfer;
})()`;
/** Drags `files` onto the first prompt and holds them there, as from the Finder: dragenter, then dragover. */
const dragOnPrompt = (files: MadeUpFile[]) => `(() => {
  const transfer = ${transfer(files)};
  window.__appcheckDrag = transfer;
  for (const type of ['dragenter', 'dragover']) ${PROMPT}.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
  return [...transfer.types];
})()`;
/** Drops what dragOnPrompt holds; true when the page took the drop. */
const DROP_ON_PROMPT = `!${PROMPT}.dispatchEvent(new DragEvent('drop', { dataTransfer: window.__appcheckDrag, bubbles: true, cancelable: true }))`;
/** Pastes `files`, and `text` with them, into the first prompt; true when the page took the paste. */
const pasteIntoPrompt = (files: MadeUpFile[], text?: string) => `(() => {
  const transfer = ${transfer(files)};
  ${text === undefined ? '' : `transfer.setData('text/plain', ${q(text)});`}
  return !${PROMPT}.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
})()`;

async function dropOnPrompt(t: Case, files: MadeUpFile[]): Promise<void> {
  await t.page.evaluate(dragOnPrompt(files));
  await t.page.evaluate(DROP_ON_PROMPT);
  await t.page.settle();
}

/** A made-up PNG, its left half blue and its right half red, so its thumbnail can be seen. */
function madeUpPng(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  const stride = width * 3 + 1;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) pixels.set(x < width / 2 ? [0x00, 0x44, 0xcc] : [0xe0, 0x7b, 0x72], y * stride + 1 + x * 3);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

const PNG = madeUpPng(48, 32);
const PICKED = [
  { name: 'pitwall-test-diagram.png', type: 'image/png', bytes: PNG },
  { name: 'pitwall-test-notes.txt', type: 'text/plain', bytes: Buffer.from('Made-up notes for the app check.\n') },
];

/** Writes the picker's files into the run's output folder, once, and returns their absolute paths. */
async function pickerFiles(t: Case): Promise<string[]> {
  const dir = resolve(join(t.out, 'files', 'new-session'));
  await mkdir(dir, { recursive: true });
  return Promise.all(
    PICKED.map(async ({ name, bytes }) => {
      const path = join(dir, name);
      await writeFile(path, bytes);
      return path;
    }),
  );
}

/** Chooses files in Attach files' native input, as the system's picker would (DOM.setFileInputFiles). */
async function pick(t: Case, paths: string[]): Promise<void> {
  const { result } = await t.page.send<{ result: { objectId?: string } }>('Runtime.evaluate', { expression: `${DIALOG}?.querySelector('input[type="file"]')` });
  if (!result.objectId) throw new Error("the dialog has no file input for Attach files");
  await t.page.send('DOM.setFileInputFiles', { files: paths, objectId: result.objectId });
  await t.page.settle();
}

const part: Part = {
  name: 'new-session',
  title: 'The New session dialog: its fields, a missing prompt, a start that opens the session once listed, and Cancel',
  async run(t) {
    const { page, server } = t;
    const name = `pitwall-test-appcheck-${t.at}`;

    await t.step('opens from the header, with the roots and their directories', async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      const labels = await page.evaluate<string[]>(`[...${DIALOG}.querySelectorAll('label.field-label')].map((l) => l.textContent.trim())`);
      t.expectEqual(labels, ['Directory', 'Name optional', 'Profile', 'Model optional', 'Effort optional', 'Sub-agents optional', 'First prompt'], 'its fields');
      const values = await page.evaluate<string[]>(DIRECTORY_LABELS);
      for (const dir of [CODE, API_SERVER, DEMO_APP]) t.expect(values.includes(shortPath(dir)), `it offers ${dir}`, values);
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), '', 'from All sessions, a view, no directory is chosen (W147)');
      t.expectEqual(await page.evaluate(`${DIRECTORY}.placeholder`), '~/code/…', 'and its placeholder shows the root');
      t.expect(await page.evaluate(`document.activeElement === ${DIRECTORY}`), 'focus is on Directory, its first field', await page.evaluate(focused));
      t.expectEqual(await chooseDirectory(t, DIRECTORY, DEMO_APP), shortPath(DEMO_APP), 'a directory chosen');
      // Profile starts on Build, which fills Model and Effort with its own (W155).
      await page.waitFor('Build to fill Model', `${field('Model')}?.value === 'claude-opus-5-5'`);
      t.expectEqual(await page.evaluate(SHOWN_PROFILE), 'Build', 'Profile starts on Build');
      // Model and Effort's first options name the defaults for sessions (W119): the made-up config file's
      // effort, and Claude Code's own model, from made-up settings, read for the directory (W122). Effort's
      // Claude Code default follows the model chosen, so it's read on Model's first option, then Build's again.
      await page.waitFor('the defaults for sessions', `${field('Effort')}?.options[0]?.textContent === 'Default: high'`);
      t.expectEqual(await page.evaluate(`${field('Model')}.options[0].textContent`), 'Default: Opus 5.5 (your Claude Code settings)', "Model's first option names Claude Code's default and where it's from");
      await page.evaluate(chooseOption(field('Model'), ''));
      await page.waitFor(
        "Effort's Claude Code's default, from the directory's project settings",
        `${field('Effort')}?.options[1]?.textContent === ${q("Claude Code's default: xhigh (the project's Claude Code settings)")}`,
      );
      t.expectEqual(await page.evaluate(chooseOption(field('Model'), 'claude-opus-5-5')), 'claude-opus-5-5', "Build's model again");
      t.expectEqual(await page.evaluate(PROFILE_NAMES), ['Build', 'Review', 'Security review', 'Docs'], 'the built-in profiles, in order, Review replaced by the config file\'s');
      t.expectEqual(await page.evaluate(`${field('Effort')}.value`), 'high', "and Effort is Build's");
      t.expectEqual(await page.evaluate(`${field('Sub-agents')}.value`), 'sonnet', "and Sub-agents is Build's");
      t.expectEqual(await page.evaluate(`${field('Sub-agents')}.options[0].textContent`), 'Default: haiku', "Sub-agents' first option names the made-up config file's default for them");
      t.expectEqual(await page.evaluate(describedText(field('Sub-agents'))), "For sub-agents that don't name their own model.", 'Sub-agents is described by its hint');
      t.expectEqual(await page.evaluate(`${field('Profile')}.getAttribute('aria-describedby')`), null, 'Build has no skill, so no line describes Profile');
      t.expect(await page.evaluate(`!!${dialogButton('Start session')} && !!${dialogButton('Cancel')}`), 'Start session and Cancel');
      const card = await page.evaluate<{ left: number; right: number; top: number; bottom: number }>(dialogBox);
      t.expect(card.left >= 15.5 && card.right <= t.viewport.width - 15.5 && card.top >= 0 && card.bottom <= t.viewport.height, 'inside the window', card);
      await t.shot('open');
    });

    await t.step('Start session asks for a first prompt, and starts nothing', async () => {
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the problem', `!!${DIALOG}.querySelector('.field-problem')`);
      t.expect(await page.evaluate(`document.activeElement === ${PROMPT}`), 'focus goes to the first prompt', await page.evaluate(focused));
      t.expect(await page.evaluate(`(${PROMPT}).getAttribute('aria-describedby')?.split(' ').some((id) => document.getElementById(id)?.classList.contains('field-problem'))`), 'the prompt is described by its problem');
      t.expectEqual(server.records.spawns, [], 'nothing was started');
    });

    await t.step('starts a session, says so, and opens its view once it is listed', async () => {
      t.expectEqual(await chooseDirectory(t, DIRECTORY, API_SERVER), shortPath(API_SERVER), 'the directory chosen');
      await page.click('Name', field('Name'));
      await page.type(name);
      t.expectEqual(await page.evaluate(chooseOption(field('Effort'), 'low')), 'low', 'the effort chosen (W119)');
      t.expectEqual(await page.evaluate(SHOWN_PROFILE), 'Customized', 'Profile shows Customized once the effort is not its own (W155)');
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expect((await page.evaluate<string[]>(toasts)).includes(`Started ${name}. Its view opens when it shows up in the list.`), 'the toast says it started', await page.evaluate(toasts));
      t.expectEqual(
        server.records.spawns,
        [{ cwd: API_SERVER, name, profile: 'Build', model: 'claude-opus-5-5', effort: 'low', subagentModel: 'sonnet', promptLength: FIRST_PROMPT.length }],
        "the fake server got the start, once, with Build's name, model and sub-agents, and the effort chosen",
      );
      await page.waitFor('its view', `${viewName} === ${q(name)}`, 8000);
      t.expect(await page.evaluate(`[...document.querySelectorAll('.session-list [data-open-session]')].some((el) => el.textContent.trim() === ${q(name)})`), 'its row is listed');
      await t.shot('started');
    });

    await t.step('Role: Session first, Lead shows the lead’s paragraph and starts a lead, Worker of with no lead says so (W261)', async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      const ROLE = `${DIALOG}?.querySelector('.session-role')`;
      const radio = (label: string) => `[...(${ROLE}?.querySelectorAll('input[type="radio"]') ?? [])].find((el) => el.labels?.[0]?.textContent.trim().startsWith(${q(label)}))`;
      const roles = await page.evaluate<Array<[string, boolean]>>(`[...${ROLE}.querySelectorAll('input[type="radio"]')].map((el) => [el.labels[0].textContent.trim(), el.checked])`);
      t.expectEqual(roles.map(([label]) => label.split(/(?<=[a-z])(?=[A-Z])/)[0]), ['Session', 'Lead', 'Worker of'], 'Role offers Session, Lead and Worker of');
      t.expectEqual(roles.map(([, checked]) => checked), [true, false, false], 'Session is chosen');
      t.expectEqual(await page.evaluate(`${ROLE}.querySelector('legend')?.textContent`), 'Role', 'named Role');
      t.expect(await page.evaluate(`document.activeElement === ${DIRECTORY}`), 'focus is still on Directory', await page.evaluate(focused));
      const after = await page.evaluate<boolean>(`!!(${field('Name')}.compareDocumentPosition(${ROLE}) & Node.DOCUMENT_POSITION_FOLLOWING)`);
      t.expect(after, 'after Name');
      await page.click('Worker of', radio('Worker of'));
      await page.waitFor('Worker of', `${ROLE}?.dataset.sessionRole === 'worker'`);
      t.expect((await page.evaluate<string>(`${ROLE}.textContent`)).includes('There’s no lead you set to pick.'), 'with no lead you set, it says so');
      await t.shot('role-worker-none');
      await page.click('Lead', radio('Lead'));
      await page.waitFor('the lead’s paragraph', `!!${DIALOG}?.querySelector('[data-lead-brief] .worker-brief-text')`);
      t.expect((await page.evaluate<string>(`${DIALOG}.querySelector('[data-lead-brief] .worker-brief-text').textContent`)).startsWith('You are a lead:'), 'the paragraph the server adds after the prompt');
      const overflow = await page.evaluate<boolean>(`${ROLE}.scrollWidth > ${ROLE}.clientWidth + 1`);
      t.expect(!overflow, 'nothing overflows sideways');
      await t.shot('role-lead');
      t.expectEqual(await chooseDirectory(t, DIRECTORY, DEMO_APP), shortPath(DEMO_APP), 'a directory chosen');
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      const before = server.records.spawns.length;
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns.slice(before).map((spawn) => spawn.role), ['lead'], 'the request asked for a lead, and named no lead of its own');
      t.expectEqual(server.records.spawns.slice(before).map((spawn) => spawn.lead), [undefined], 'and no lead to work for');
      await page.waitFor('its row to say Lead once listed', `[...document.querySelectorAll('.session-list .session-lead-badge')].some((el) => el.textContent === 'Lead')`, 8000);
    });

    await t.step('Profile: a pick fills Model, Effort and Sub-agents, a change to any shows Customized, and the line names its skill (W155)', async () => {
      await t.fresh({ search: `?repo=${DEMO_APP}` });
      await openDialog(t, 'New session');
      await page.waitFor('Build to fill Model', `${field('Model')}?.value === 'claude-opus-5-5'`);
      t.expectEqual(await page.evaluate(chooseOption(field('Profile'), 'Review')), 'Review', 'Review picked');
      t.expectEqual(await page.evaluate(THREE), ['sonnet', 'high', 'sonnet'], "Model, Effort and Sub-agents are Review's");
      t.expectEqual(await page.evaluate(PROFILE_HINT), REVIEW_SKILL, "the line after Sub-agents names Review's skill, and describes Profile");
      await t.shot('profile-review');
      t.expectEqual(await page.evaluate(chooseOption(field('Model'), 'opus')), 'opus', 'a model chosen');
      t.expectEqual(await page.evaluate(SHOWN_PROFILE), 'Customized', 'Profile shows Customized');
      t.expectEqual(await page.evaluate(THREE), ['opus', 'high', 'sonnet'], 'the other two keep the profile\'s');
      t.expectEqual(await page.evaluate(PROFILE_HINT), REVIEW_SKILL_CUSTOMIZED, 'Customized keeps the skill, and says whose');
      const hint = await page.evaluate<{ left: number; right: number }>(`(() => { const r = document.getElementById(${field('Profile')}.getAttribute('aria-describedby')).getBoundingClientRect(); return { left: r.left, right: r.right }; })()`);
      const card = await page.evaluate<{ left: number; right: number }>(dialogBox);
      t.expect(hint.left >= card.left && hint.right <= card.right, 'the line fits in the dialog', { hint, card });
      await t.shot('profile-customized');
      t.expectEqual(await page.evaluate(chooseOption(field('Profile'), 'Docs')), 'Docs', 'Docs picked after Customized');
      t.expectEqual(await page.evaluate(THREE), ['sonnet', 'medium', 'sonnet'], "all three are Docs'");
      t.expectEqual(await page.evaluate(PROFILE_HINT), null, 'Docs has no skill: no line');
      t.expectEqual(await page.evaluate(chooseOption(field('Effort'), 'low')), 'low', 'an effort chosen');
      t.expectEqual(await page.evaluate(SHOWN_PROFILE), 'Customized', 'Effort too shows Customized');
      t.expectEqual(await page.evaluate(chooseOption(field('Profile'), 'Security review')), 'Security review', 'Security review picked');
      t.expectEqual(await page.evaluate(THREE), ['claude-opus-5-5', 'xhigh', 'opus'], "all three are Security review's");
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns, [], 'nothing was started');
    });

    await t.step("Sub-agents: a change shows Customized, and the start sends it with the profile's skill left to the server (Phil, 2026-11-09)", async () => {
      await t.fresh({ search: `?repo=${DEMO_APP}` });
      await openDialog(t, 'New session');
      await page.waitFor('Build to fill Model', `${field('Model')}?.value === 'claude-opus-5-5'`);
      t.expectEqual(await page.evaluate(chooseOption(field('Profile'), 'Review')), 'Review', 'Review picked');
      t.expectEqual(await page.evaluate(chooseOption(field('Sub-agents'), 'haiku')), 'haiku', 'sub-agents on haiku');
      t.expectEqual(await page.evaluate(SHOWN_PROFILE), 'Customized', 'Profile shows Customized');
      t.expectEqual(await page.evaluate(PROFILE_HINT), REVIEW_SKILL_CUSTOMIZED, 'still with its skill');
      await t.shot('profile-subagents');
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(
        server.records.spawns,
        [{ cwd: DEMO_APP, profile: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'haiku', promptLength: FIRST_PROMPT.length }],
        "the fake server got Review by name, with the three fields as shown, and no skill",
      );
    });

    await t.step('Directory is an autocomplete: focus selects its text, emptied it lists every directory, and it narrows as you type', async () => {
      // With a repo selected, so Directory opens with it chosen (W147).
      await t.fresh({ search: `?repo=${DEMO_APP}` });
      await openDialog(t, 'New session');
      await page.waitFor('focus in Directory', `document.activeElement === ${COMBOBOX}`);
      t.expect(
        await page.evaluate<boolean>(`(() => { const field = ${COMBOBOX}; return field.value !== '' && field.selectionStart === 0 && field.selectionEnd === field.value.length; })()`),
        'its text is selected, so typing replaces it',
      );
      t.expectEqual(await page.evaluate(EXPANDED), 'false', 'its list is shut as the dialog opens');
      await page.key('Backspace');
      await page.waitFor('its list', `${EXPANDED} === 'true' && ${OPTIONS}.length > 0`);
      t.expectEqual(
        await page.evaluate(OPTIONS),
        ['~/code', '~/code/api-server, repo', '~/code/demo-app, repo', '~/code/docs-site, repo', '~/code/notes', '~/code/api-server/cmd', '~/code/demo-app/docs', '~/code/demo-app/web', '~/code/api-server/cmd/server'],
        "the groups' directories and the root first, then the directories under the root, shallower first, repos marked",
      );
      t.expectEqual(await page.evaluate(`${COMBOBOX}.getAttribute('aria-controls') === ${DIALOG}.querySelector('[role="listbox"]').id`), true, 'it controls its listbox');
      t.expectEqual(listRequests(server.records.requests), ['GET /api/directories 200'], 'the list was fetched, once');
      await page.type('web');
      await page.waitFor('the list to narrow', `${OPTIONS}.length === 1`);
      t.expectEqual(await page.evaluate(OPTIONS), ['~/code/demo-app/web'], 'only what matches');
      t.expectEqual(listRequests(server.records.requests).length, 1, 'typing asked the server nothing');
      await t.shot('directory-list');
    });

    await t.step('takes the first match on Enter, highlighted as you type, and Escape closes only the list', async () => {
      t.expectEqual(await page.evaluate(`${ACTIVE}?.textContent`), '~/code/demo-app/web', 'typing highlights the first match, with no ↓ (W142)');
      t.expectEqual(await page.evaluate(`${ACTIVE}?.getAttribute('aria-selected')`), 'true', 'and it is the selected option');
      const box = await page.evaluate<{ top: number; bottom: number; left: number; right: number }>(
        `(() => { const r = ${ACTIVE}.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })()`,
      );
      t.expect(box.top >= 0 && box.bottom <= t.viewport.height && box.left >= 0 && box.right <= t.viewport.width, 'the highlighted option is in the window', box);
      await page.key('Enter');
      t.expectEqual(await page.evaluate(`${COMBOBOX}.value`), '~/code/demo-app/web', 'Enter puts it in the field');
      t.expectEqual(await page.evaluate(EXPANDED), 'false', 'and closes the list');
      t.expect(await page.evaluate(`document.activeElement === ${COMBOBOX}`), 'focus stays in the field', await page.evaluate(focused));
      t.expectEqual(server.records.spawns, [], 'Enter started nothing');
      await page.key('ArrowDown');
      t.expectEqual(await page.evaluate(EXPANDED), 'true', '↓ opens it again');
      await page.key('Escape');
      t.expectEqual(await page.evaluate(EXPANDED), 'false', 'Escape closes the list');
      t.expectEqual(await page.evaluate(dialogName), 'New session', 'and leaves the dialog open');
    });

    await t.step('starts a session in the chosen directory, sending its absolute path', async () => {
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns, [{ cwd: DEMO_APP_WEB, ...BUILD, promptLength: FIRST_PROMPT.length }], 'the fake server got the start, in the absolute path');
      t.expectEqual(listRequests(server.records.requests).length, 1, 'one list for the whole opening');
    });

    await t.step('Attach files takes files from the picker, uploads each, and lists it with its size, and a thumbnail for an image', async () => {
      // With a repo selected, so Directory opens with it chosen and the start later in this case has one (W147).
      await t.fresh({ search: `?repo=${API_SERVER}` });
      await openDialog(t, 'New session');
      t.expect(await page.evaluate(`!!${dialogButton('Attach files')}`), 'Attach files is there');
      t.expectEqual(
        await page.evaluate(describedText(dialogButton('Attach files'))),
        'Or drop or paste them into the prompt: images, PDFs and text files, code included, up to 10 MB each.',
        'it says what it takes',
      );
      await pick(t, await pickerFiles(t));
      await page.waitFor('both uploaded', `${settledRows(2)} && ${ROWS}.every((row) => row.dataset.state === 'uploaded')`);
      t.expectEqual(
        await page.evaluate(LISTED),
        [
          ['pitwall-test-diagram.png', 'uploaded'],
          ['pitwall-test-notes.txt', 'uploaded'],
        ],
        'each listed, in order',
      );
      t.expectEqual(
        await page.evaluate(`${ROWS}.map((row) => row.querySelector('.attachment-meta').textContent)`),
        [`${PNG.length} B`, `${PICKED[1]!.bytes.length} B`],
        'with its size',
      );
      // Both go at once, so the fake server may answer them in either order.
      t.expectEqual(
        server.records.uploads.map(({ name, type, size, status }) => ({ name, type, size, status })).sort((a, b) => a.name.localeCompare(b.name)),
        PICKED.map(({ name, type, bytes }) => ({ name, type, size: bytes.length, status: 201 })),
        'the fake server got each, with its type, its name and its bytes',
      );
      await page.waitFor('the thumbnail', `${ROWS}[0].querySelector('img')?.getAttribute('src')?.startsWith('data:image/png;base64,')`);
      t.expect(await page.evaluate(`!${ROWS}[1].querySelector('img') && !!${ROWS}[1].querySelector('.attachment-tile svg')`), 'a text file has its type icon');
      const fits = await page.evaluate<boolean>(`(() => { const card = ${DIALOG}.getBoundingClientRect(); return ${ROWS}.every((row) => { const r = row.getBoundingClientRect(); return r.left >= card.left && r.right <= card.right; }); })()`);
      t.expect(fits, 'each row fits the dialog');
      t.expect(!(await page.evaluate<boolean>(START_OFF)), 'Start session is on');
      await t.shot('attached');
    });

    await t.step('a drop on the first prompt attaches the files, with the drop target over it while they are dragged', async () => {
      const types = await page.evaluate<string[]>(dragOnPrompt([{ name: 'pitwall-test-plan.md', type: 'text/markdown', text: '# A made-up plan\n' }]));
      t.expect(types.includes('Files'), 'the drag carries files', types);
      await page.waitFor('the drop target', `!!${DIALOG}.querySelector('.prompt-drop-target.over')`);
      const covers = await page.evaluate<boolean>(`(() => { const a = ${DIALOG}.querySelector('.prompt-drop-target').getBoundingClientRect(), b = ${PROMPT}.getBoundingClientRect(); return Math.abs(a.top - b.top) < 1 && Math.abs(a.bottom - b.bottom) < 1 && Math.abs(a.left - b.left) < 1 && Math.abs(a.right - b.right) < 1; })()`);
      t.expect(covers, 'it covers the prompt');
      t.expectEqual(await page.evaluate(`${DIALOG}.querySelector('.prompt-drop-target').textContent`), 'Drop files to attach them', 'it says what to do');
      await t.shot('drop-target');
      t.expect(await page.evaluate(DROP_ON_PROMPT), 'the page took the drop, so the browser opens nothing');
      await page.waitFor('it to upload', settledRows(3));
      t.expect(await page.evaluate(`!${DIALOG}.querySelector('.prompt-drop-target')`), 'the drop target has gone');
      t.expectEqual((await page.evaluate<string[][]>(LISTED))[2], ['pitwall-test-plan.md', 'uploaded'], 'it is listed, uploaded');
    });

    await t.step('pasting an image attaches it, and pasted text is left to paste as text', async () => {
      t.expect(await page.evaluate(pasteIntoPrompt([{ name: 'image.png', type: 'image/png', base64: PNG.toString('base64') }])), 'the page took the paste');
      await page.waitFor('it to upload', settledRows(4));
      t.expectEqual((await page.evaluate<string[][]>(LISTED))[3], ['image.png', 'uploaded'], 'it is listed, uploaded');
      t.expectEqual(await page.evaluate(`${PROMPT}.value`), '', 'no text went into the prompt');
      t.expect(!(await page.evaluate(pasteIntoPrompt([], 'Some made-up text'))), 'text alone is left to the browser');
      t.expect(!(await page.evaluate(pasteIntoPrompt([{ name: 'cells.png', type: 'image/png', base64: PNG.toString('base64') }], 'Region\tTotal'))), "and so is text with a picture of it, as a spreadsheet's copy has");
      await page.settle();
      t.expectEqual(await page.evaluate(`${ROWS}.length`), 4, 'neither attached anything');
    });

    await t.step("refuses a file over 10 MB and one of a type pitwall doesn't take, saying why, and uploads the rest", async () => {
      const before = server.records.uploads.length;
      await dropOnPrompt(t, [
        { name: 'pitwall-test-recording.png', type: 'image/png', size: MAX_BYTES + 1 },
        { name: 'pitwall-test-report.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', text: 'made up' },
        { name: 'pitwall-test-data.json', type: 'application/json', text: '{"made":"up"}' },
      ]);
      await page.waitFor('them to settle', settledRows(7));
      t.expectEqual(
        (await page.evaluate<string[][]>(LISTED)).slice(4),
        [
          ['pitwall-test-recording.png', 'refused'],
          ['pitwall-test-report.docx', 'refused'],
          ['pitwall-test-data.json', 'uploaded'],
        ],
        'two refused, the third uploaded',
      );
      t.expectEqual(await page.evaluate(problemOf('pitwall-test-recording.png')), "Couldn't attach it. It's 10.1 MB, over the 10 MB limit.", 'why the large one');
      t.expectEqual(await page.evaluate(problemOf('pitwall-test-report.docx')), "Couldn't attach it. Only PNG, JPEG, GIF and WebP images, PDFs and text files can be attached.", 'why the other');
      t.expectEqual(server.records.uploads.slice(before).map((upload) => upload.name), ['pitwall-test-data.json'], 'only the third was sent');
      t.expect(!(await page.evaluate<boolean>(START_OFF)), "the refused ones don't hold up Start session");
      await t.shot('refused');
    });

    await t.step("the server's refusal of bytes that aren't the type's is listed, with its reason", async () => {
      t.allow(/\/api\/attachments$/, "the fake server refuses a PNG whose bytes aren't one, with 415, as W79's route does");
      await dropOnPrompt(t, [{ name: 'pitwall-test-fake.png', type: 'image/png', text: 'not a PNG' }]);
      await page.waitFor('it to settle', settledRows(8));
      t.expectEqual(await page.evaluate(problemOf('pitwall-test-fake.png')), "Couldn't attach it. Made up: its first bytes aren't those of image/png.", "the server's reason");
      t.expectEqual(server.records.uploads.at(-1)?.status, 415, 'the fake server answered 415');
    });

    await t.step("a 503, attachments unavailable on this machine, says the session can still start without them", async () => {
      t.allow(/\/api\/attachments$/, 'the fake server answers 503, as a pitwall that keeps no attachments does');
      await dropOnPrompt(t, [{ name: `${UNAVAILABLE_UPLOAD}.txt`, type: 'text/plain', text: 'made up' }]);
      await page.waitFor('it to settle', settledRows(9));
      t.expectEqual(
        await page.evaluate(problemOf(`${UNAVAILABLE_UPLOAD}.txt`)),
        "Couldn't attach it. Files can't be attached on this machine. You can still start the session without them. Made up: this pitwall doesn't keep attachments.",
        'what it says',
      );
      t.expectEqual(server.records.uploads.at(-1)?.status, 503, 'the fake server answered 503');
      t.expect(!(await page.evaluate<boolean>(START_OFF)), "it doesn't hold up Start session");
    });

    await t.step('Remove takes a file off the list, asks the server to remove it, and puts focus on the next one', async () => {
      const id = server.records.uploads.find((upload) => upload.name === 'pitwall-test-diagram.png')?.id;
      await page.click('Remove pitwall-test-diagram.png', dialogButton('Remove pitwall-test-diagram.png'));
      await page.waitFor('the row to go', `${ROW_COUNT} === 8`);
      t.expect((await page.evaluate(`document.activeElement?.getAttribute('aria-label')`)) === 'Remove pitwall-test-notes.txt', 'focus is on the next one', await page.evaluate(focused));
      const deadline = Date.now() + 3000;
      while (server.records.deletes.length === 0 && Date.now() < deadline) await page.settle(50);
      t.expectEqual(server.records.deletes, [{ id, status: 204 }], 'the fake server removed it, with DELETE attachmentPath()');
      // A refused file was never kept: its Remove asks nothing of the server.
      await page.click(`Remove ${UNAVAILABLE_UPLOAD}.txt`, dialogButton(`Remove ${UNAVAILABLE_UPLOAD}.txt`));
      await page.waitFor('the row to go', `${ROW_COUNT} === 7`);
      await page.settle(200);
      t.expectEqual(server.records.deletes.length, 1, 'a refused one asked nothing');
    });

    await t.step('Start session waits for an upload, saying why, and Remove aborts one on its way', async () => {
      await dropOnPrompt(t, [{ name: `${SLOW_UPLOAD}-one.txt`, type: 'text/plain', text: 'slow' }]);
      await page.waitFor('it to be uploading', `${ROWS}.at(-1)?.dataset.state === 'uploading'`);
      t.expect(await page.evaluate(START_OFF), 'Start session is off');
      t.expectEqual(await page.evaluate(describedText(dialogButton('Start session'))), 'Wait for the file to upload, or remove it.', 'and says why');
      t.expect((await page.evaluate<string>(`${ROWS}.at(-1).querySelector('.attachment-meta').textContent`)).endsWith('Uploading…'), 'the row says it is uploading');
      await t.shot('uploading');
      await page.waitFor('it to upload', `${ROWS}.at(-1)?.dataset.state === 'uploaded'`, 4000);
      t.expect(!(await page.evaluate<boolean>(START_OFF)), 'Start session is on again');

      await dropOnPrompt(t, [{ name: `${SLOW_UPLOAD}-two.txt`, type: 'text/plain', text: 'slow' }]);
      await page.waitFor('it to be uploading', `${ROWS}.at(-1)?.dataset.state === 'uploading'`);
      await page.click(`Remove ${SLOW_UPLOAD}-two.txt`, dialogButton(`Remove ${SLOW_UPLOAD}-two.txt`));
      await page.waitFor('the row to go', `${ROW_COUNT} === 8`);
      const deadline = Date.now() + 3000;
      while (!server.records.uploads.some((upload) => upload.name === `${SLOW_UPLOAD}-two.txt`) && Date.now() < deadline) await page.settle(50);
      t.expectEqual(server.records.uploads.find((upload) => upload.name === `${SLOW_UPLOAD}-two.txt`)?.status, 'aborted', 'its upload was aborted');
      t.expect(!(await page.evaluate<boolean>(START_OFF)), 'Start session is on');
    });

    await t.step('a failed upload says so, with Try again, and Start session waits for it', async () => {
      t.allow(/\/api\/attachments$/, 'the fake server fails a file the first time it is sent, with 500');
      await dropOnPrompt(t, [{ name: `${FAIL_UPLOAD}-notes.txt`, type: 'text/plain', text: 'fails once' }]);
      await page.waitFor('it to fail', `${ROWS}.at(-1)?.dataset.state === 'failed'`);
      t.expectEqual(await page.evaluate(problemOf(`${FAIL_UPLOAD}-notes.txt`)), "Couldn't upload it. Made up: pitwall couldn't write it.", 'why');
      t.expectEqual(await page.evaluate(describedText(dialogButton('Start session'))), "A file didn't upload. Try it again, or remove it.", 'Start session says why it is off');
      await t.shot('failed');
      await page.click('Try again', `${ROWS}.at(-1).querySelector('button.button')`);
      await page.waitFor('it to upload', `${ROWS}.at(-1)?.dataset.state === 'uploaded'`);
      t.expect((await page.evaluate(`document.activeElement?.getAttribute('aria-label')`)) === `Remove ${FAIL_UPLOAD}-notes.txt`, 'focus is on its Remove', await page.evaluate(focused));
      t.expect(!(await page.evaluate<boolean>(START_OFF)), 'Start session is on');
    });

    await t.step("Start session sends the uploaded files' ids, in the list's order", async () => {
      const listed = (await page.evaluate<string[][]>(LISTED)).filter(([, state]) => state === 'uploaded').map(([name]) => name);
      const ids = listed.map((name) => server.records.uploads.find((upload) => upload.name === name && upload.status === 201)?.id);
      t.expectEqual(listed, ['pitwall-test-notes.txt', 'pitwall-test-plan.md', 'image.png', 'pitwall-test-data.json', `${SLOW_UPLOAD}-one.txt`, `${FAIL_UPLOAD}-notes.txt`], 'the uploaded files');
      const cwd = (await page.evaluate<string>(`${DIRECTORY}.value`)).replace(/^~/, '/Users/example');
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns, [{ cwd, ...BUILD, promptLength: FIRST_PROMPT.length, attachments: ids }], 'the fake server got the start, with their ids');
      await page.settle(300);
      t.expectEqual(server.records.deletes.length, 1, "closing after the start asked the server to remove none of the session's files");
    });

    await t.step('code goes as text, whatever type the browser gives it, and closing without starting asks the server to remove the files it kept', async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      t.expect(
        await page.evaluate(
          pasteIntoPrompt([
            { name: 'pitwall-test-main.py', type: 'text/x-python', text: 'print("made up")\n' },
            { name: 'pitwall-test-index.ts', type: 'video/mp2t', text: 'export const madeUp = true;\n' },
          ]),
        ),
        'the page took the paste',
      );
      await page.waitFor('both uploaded', `${settledRows(2)} && ${ROWS}.every((row) => row.dataset.state === 'uploaded')`);
      t.expectEqual(
        server.records.uploads.map(({ name, type }) => [name, type]).sort(),
        [
          ['pitwall-test-index.ts', 'text/plain'],
          ['pitwall-test-main.py', 'text/plain'],
        ],
        'each went as text/plain, under its own name',
      );
      const ids = server.records.uploads.map((upload) => upload.id).sort();
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      const deadline = Date.now() + 3000;
      while (server.records.deletes.length < 2 && Date.now() < deadline) await page.settle(50);
      t.expectEqual(
        server.records.deletes.map((removed) => removed.id).sort(),
        ids,
        'each one, with DELETE attachmentPath()',
      );
      t.expect(server.records.deletes.every((removed) => removed.status === 204), 'and the fake server removed each', server.records.deletes);
    });

    await t.step('an upload that stalled, 408, has failed, with Try again, and holds up Start session', async () => {
      t.allow(/\/api\/attachments$/, 'the fake server answers 408, as W79 does an upload that stalls');
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      await dropOnPrompt(t, [{ name: `${STALLED_UPLOAD}.txt`, type: 'text/plain', text: 'made up' }]);
      await page.waitFor('it to fail', `${ROWS}[0]?.dataset.state === 'failed'`);
      t.expectEqual(await page.evaluate(problemOf(`${STALLED_UPLOAD}.txt`)), "Couldn't upload it. Made up: the upload stalled, so pitwall kept nothing.", 'why');
      t.expect(await page.evaluate(`!!${ROWS}[0].querySelector('button.button')`), 'it has Try again');
      t.expect(await page.evaluate(START_OFF), 'Start session is off');
      // Chrome sends a request again when a reused connection answers 408, a few times, before the page hears it.
      t.expect(server.records.uploads.length > 0 && server.records.uploads.every((upload) => upload.status === 408 && upload.id === undefined), 'the fake server answered 408 to each send, keeping nothing', server.records.uploads);
    });

    await t.step("an attachments folder Claude Code doesn't trust: a warning beside the files, with the command, or the repository and no command, until an upload says nothing (W198)", async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      const NOTICE = `${DIALOG}?.querySelector('.attach-untrusted')`;
      const CHIP = `${NOTICE}?.querySelector('code.command-chip')?.textContent`;
      t.expect(!(await page.evaluate(`!!${NOTICE}`)), 'no notice before an upload');
      await dropOnPrompt(t, [{ name: `${UNTRUSTED_UPLOAD}.txt`, type: 'text/plain', text: 'made up' }]);
      await page.waitFor('the notice', `!!${NOTICE}`);
      t.expect(await page.evaluate(`${NOTICE}.classList.contains('warning')`), 'a warning');
      t.expect((await page.evaluate<string>(`${NOTICE}.textContent`)).includes(UNTRUSTED_FOLDER), 'it names the folder');
      t.expectEqual(await page.evaluate(CHIP), `cd ${UNTRUSTED_FOLDER} && claude`, 'the command, in a chip');
      t.expect(!(await page.evaluate<boolean>(START_OFF)), "advisory: it doesn't hold up Start session");
      await page.evaluate(`${NOTICE}.scrollIntoView({ block: 'center' })`);
      await page.settle(100);
      await t.shot('attach-untrusted');
      await dropOnPrompt(t, [{ name: `${UNTRUSTED_REPO_UPLOAD}.txt`, type: 'text/plain', text: 'made up' }]);
      await page.waitFor('the repository', `(${NOTICE}?.querySelector('.spawn-trust')?.textContent ?? '').includes(${q(UNTRUSTED_REPO)})`);
      t.expectEqual(await page.evaluate(`${CHIP} ?? null`), null, 'no command: the trust prompt there would trust the whole repository');
      await page.evaluate(`${NOTICE}.scrollIntoView({ block: 'center' })`);
      await page.settle(100);
      await t.shot('attach-untrusted-repo');
      await dropOnPrompt(t, [{ name: 'pitwall-test-trusted.txt', type: 'text/plain', text: 'made up' }]);
      await page.waitFor('the notice to go', `!${NOTICE}`);
    });

    await t.step('Cancel closes it, with focus back on New session', async () => {
      await t.fresh({ search: '?view=all' });
      await openDialog(t, 'New session');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expect(await page.evaluate(`document.activeElement === ${headerButton('New session')}`), 'focus is back on New session', await page.evaluate(focused));
    });

    await t.step('n opens it', async () => {
      await page.evaluate(`(document.activeElement?.blur(), true)`);
      await page.key('n');
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      await page.key('Escape');
      await page.waitFor('the dialog to close', `!${DIALOG}`);
    });

    const sessionOf = (sessionName: string) => server.world.byName(sessionName);

    await t.step('with a repo selected, + New session starts in it, with nothing else filled in (W147)', async () => {
      await t.fresh({ search: `?repo=${API_SERVER}` });
      await openDialog(t, 'New session');
      const values = await page.evaluate<string[]>(DIRECTORY_LABELS);
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), shortPath(API_SERVER), 'the selected repo is chosen');
      t.expect(values[0] !== shortPath(API_SERVER), 'which is not the first choice, so it was chosen for the selection', values);
      t.expectEqual(values.filter((value) => value === shortPath(API_SERVER)).length, 1, 'and listed once');
      t.expectEqual(await page.evaluate(`${PROMPT}.value`), '', 'the prompt is blank');
      await t.shot('repo-selected');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
    });

    await t.step("n with the repo selected and a worktree's session open: the repo, not the session's worktree, and the start sends it", async () => {
      await openFromRow(t, NAMES.inApi);
      server.world.move(sessionOf(NAMES.inApi).sessionId, WORKTREE);
      server.broadcast();
      await page.waitFor('the moved session', `${viewName} === ${q(NAMES.inApi)}`);
      await page.settle(100);
      await page.evaluate(`(document.activeElement?.blur(), true)`);
      await page.key('n');
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), shortPath(API_SERVER), 'the selected repo is chosen');
      t.expect(!(await page.evaluate<string[]>(DIRECTORY_LABELS)).includes(shortPath(WORKTREE)), "the session's worktree isn't offered");
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      server.clearRecords();
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns.map((spawn) => spawn.cwd), [API_SERVER], 'the start sent the repo');
    });

    await t.step("Start on a proposal's card checks it, then opens New session filled in with it; nothing starts until Start session (W163)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const button = (label: string) => `[...(${card}?.querySelectorAll('.approval-actions button') ?? [])].find((b) => b.textContent.trim() === ${q(label)})`;
      await t.fresh({ search: '?view=needs-you' });
      const id = server.world.byName(NAMES.conversation).sessionId;
      server.world.spinOff(id, SPIN_OFF);
      server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      server.clearRecords();
      await page.click('Start…', button('Start…'));
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      t.expectEqual(server.records.spinOffChecks, [{ name: NAMES.conversation, key: SPIN_OFF.key, status: 200 }], 'the server checked it, by its key');
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), shortPath(DEMO_APP_WEB), 'its folder chosen');
      t.expectEqual(await page.evaluate(`${field('Name')}.value`), 'pitwall-test-spin-off', 'its name');
      t.expectEqual(await page.evaluate(`${PROMPT}.value`), SPIN_OFF_PROMPT, 'its whole prompt');
      t.expect((await page.evaluate<string>(`${DIALOG}.textContent`)).includes(`as ${NAMES.conversation} proposed`), 'the subtitle names the session that proposed it');
      const box = await page.evaluate<{ left: number; right: number; top: number; bottom: number }>(dialogBox);
      t.expect(box.left >= 0 && box.right <= t.viewport.width && box.top >= 0 && box.bottom <= t.viewport.height, 'inside the window', box);
      t.expectEqual(server.records.spawns, [], 'nothing was started');
      await t.shot('spin-off-start');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expect(await page.evaluate(`!!${card}`), 'the card stays after Cancel');
      await page.click('Start…', button('Start…'));
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns, [{ cwd: DEMO_APP_WEB, name: 'pitwall-test-spin-off', ...BUILD, promptLength: SPIN_OFF_PROMPT.length }], 'Start session started it, as filled in');
      await page.waitFor('the card to go', `!${card}`);
    });

    await t.step("from one root's tab, a proposal for a folder under the other root opens New session there, and starts there (W256)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const button = (label: string) => `[...(${card}?.querySelectorAll('.approval-actions button') ?? [])].find((b) => b.textContent.trim() === ${q(label)})`;
      await t.fresh({ search: `?view=needs-you&root=${CODE}`, roots: 2 });
      const id = server.world.byName(NAMES.conversation).sessionId;
      server.world.spinOff(id, { kind: 'proposal', key: '1a2b3c4d5e6f7081', folder: BLOG, name: 'pitwall-test-spin-off', prompt: SPIN_OFF_PROMPT });
      server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      server.clearRecords();
      await page.click('Start…', button('Start…'));
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), shortPath(BLOG), "its folder chosen, under the other root");
      await t.shot('spin-off-other-root');
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns.map((spawn) => spawn.cwd), [BLOG], 'Start session started it in that folder');
    });

    await t.step("a proposal the server refuses says why on its card, and opens nothing (W163)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      await t.fresh({ search: '?view=needs-you' });
      const id = server.world.byName(NAMES.conversation).sessionId;
      t.allow(new RegExp(`/api/sessions/${id}/spin-off$`), 'the refused check this step asks for');
      server.world.spinOff(id, { kind: 'proposal', key: '0a1b2c3d4e5f6071', folder: '/Users/example/elsewhere', prompt: SPIN_OFF_PROMPT });
      server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      await page.click('Start…', `[...${card}.querySelectorAll('.approval-actions button')].find((b) => b.textContent.trim() === 'Start…')`);
      await page.waitFor('its alert', `!!${card}?.querySelector('[role="alert"]')`);
      t.expectEqual(await page.evaluate(`${card}.querySelector('[role="alert"]').textContent`), "The directory /Users/example/elsewhere isn't under one of your roots.", "the server's reason");
      t.expect(await page.evaluate(`!${DIALOG}`), 'no dialog opened');
      await t.shot('spin-off-refused');
    });

    await t.step("Clear and continue on a job's hand-off sends the server its key, and the card goes; nothing is spawned (W168)", async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      await t.fresh({ search: '?view=needs-you' });
      const job = server.world.byName(NAMES.running);
      const proposal = handoffProposal(job.sessionId);
      // Idle, so Clear and continue is on (W232).
      server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      server.world.spinOff(job.sessionId, proposal);
      server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      server.clearRecords();
      await page.click('Clear and continue', `[...${card}.querySelectorAll('.approval-actions button')].find((b) => b.textContent.trim() === 'Clear and continue')`);
      await page.waitFor('the card to go', `!${card}`);
      t.expectEqual(server.records.clears, [{ name: NAMES.running, key: (proposal as { key: string }).key, status: 200 }], 'the server was asked, by the proposal’s key');
      t.expectEqual(server.records.spawns, [], 'no new session was started');
      t.expect((await page.evaluate<string[]>(toasts)).some((message) => message.startsWith(`Cleared ${NAMES.running} and sent it the prompt`)), 'a toast says it');
      server.world.spinOff(job.sessionId, undefined);
    });

    await t.step('when Clear and continue fails, the card says why and Start new session… starts a new one, which the server is told continues it (W168)', async () => {
      const card = `document.querySelector('.session-list li.spin-off-card')`;
      const button = (label: string) => `[...${card}.querySelectorAll('.approval-actions button')].find((b) => b.textContent.trim() === ${q(label)})`;
      await t.fresh({ search: '?view=needs-you' });
      const job = server.world.byName(NAMES.running);
      t.allow(new RegExp(`/api/sessions/${job.sessionId}/clear-and-continue$`), 'the timeout this step asks for');
      server.world.need(job.sessionId, { state: 'done', status: 'idle' });
      server.world.spinOff(job.sessionId, handoffProposal(job.sessionId, true));
      server.broadcast();
      await page.waitFor('the card', `!!${card}`);
      server.clearRecords();
      await page.click('Clear and continue', button('Clear and continue'));
      await page.waitFor('its alert', `!!${card}?.querySelector('[role="alert"]')`);
      const alert = await page.evaluate<string>(`${card}.querySelector('[role="alert"]').textContent`);
      t.expect(alert.includes('the prompt was not typed') && alert.includes('Start new session…'), 'it says nothing was typed, and what to do', alert);
      t.expect(await page.evaluate(`!!${card}`), 'the card stays');
      t.expect(server.records.clears.length === 1 && server.records.clears[0]!.status === 504, 'the server answered 504', server.records.clears);
      await t.shot('handoff-failed');
      await page.click('Start new session…', button('Start new session…'));
      await page.waitFor('the dialog', `${dialogName} === 'New session'`);
      t.expectEqual(server.records.spawns, [], 'nothing started yet');
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
      t.expectEqual(server.records.spawns.length, 1, 'Start session started one');
      await page.waitFor('the link to be noted', `true`);
      t.expectEqual(server.records.continued.map((c) => c.name), [NAMES.running], 'the server was told it continues the old job’s session');
      server.world.spinOff(job.sessionId, undefined);
    });

    await t.step('with a view selected and a session open, no directory is chosen, and Start session asks for one', async () => {
      await t.fresh({ search: '?view=all' });
      await openFromRow(t, NAMES.inApi);
      await openDialog(t, 'New session');
      t.expectEqual(await page.evaluate(`${DIRECTORY}.value`), '', "no directory, not the session's");
      await page.click('First prompt', PROMPT);
      await page.type(FIRST_PROMPT);
      server.clearRecords();
      await page.click('Start session', dialogButton('Start session'));
      await page.waitFor('the problem', `!!${DIALOG}.querySelector('.field-problem')`);
      t.expectEqual(await page.evaluate(`${DIALOG}.querySelector('.field-problem')?.textContent`), 'Choose a directory.', 'it says to choose one');
      t.expect(await page.evaluate(`document.activeElement === ${DIRECTORY}`), 'focus goes to Directory', await page.evaluate(focused));
      t.expectEqual(server.records.spawns, [], 'nothing was started');
      await t.shot('view-selected');
      await page.click('Cancel', dialogButton('Cancel'));
      await page.waitFor('the dialog to close', `!${DIALOG}`);
    });
  },
};

export default part;
