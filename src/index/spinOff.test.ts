import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isHandoffOf } from '../shared/handoff.js';
import { SPAWN_PROMPT_MAX, SPIN_OFF_FOLDER_MAX, SPIN_OFF_NAME_MAX } from '../shared/protocol.js';
import { detectSpinOff, detectSpinOffBlocks, SPIN_OFF_BLOCKS_MAX } from './spinOff.js';

// Made-up messages only, in the shape the pitwall plugin's skill (plugin/skills/pitwall/SKILL.md, W176) asks for.

const HOME = '/home/dev';
const lines = (...parts: string[]) => parts.join('\n');
const block = (...body: string[]) => lines('```spin-off', ...body, '```');
const read = (text: string) => detectSpinOff(text, HOME);

describe('detectSpinOff', () => {
  it('reads the folder, the name and the prompt of a block that ends the message', () => {
    const text = lines('Done with the export.', '', block('folder: /home/dev/oss/demo-app', 'name: fix-export-test', 'prompt:', 'Fix the flaky export test.', '', 'Run npm test after.'));
    expect(read(text)).toEqual({
      kind: 'proposal',
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
      folder: '/home/dev/oss/demo-app',
      name: 'fix-export-test',
      prompt: 'Fix the flaky export test.\n\nRun npm test after.',
    });
  });

  it('expands ~ to the home folder, and leaves the name out when there is none', () => {
    expect(read(block('folder: ~/oss/demo-app', 'prompt: Tidy the README.'))).toEqual({ kind: 'proposal', key: expect.any(String), folder: '/home/dev/oss/demo-app', prompt: 'Tidy the README.' });
    expect(read(block('folder: ~', 'name:', 'prompt:', 'Hi there.'))).toMatchObject({ folder: HOME, prompt: 'Hi there.' });
    expect(read(block('folder: ~', 'prompt:', 'Hi there.'))).not.toHaveProperty('name');
  });

  it('reads an optional reports-back line, yes or no in any case (W218 piece 3)', () => {
    expect(read(block('folder: /tmp/x', 'reports-back: yes', 'prompt: Go.'))).toMatchObject({ kind: 'proposal', reportsBack: true });
    expect(read(block('folder: /tmp/x', 'Reports-Back:  YES ', 'name: x', 'prompt: Go.'))).toMatchObject({ reportsBack: true });
    expect(read(block('folder: /tmp/x', 'reports-back: no', 'prompt: Go.'))).not.toHaveProperty('reportsBack');
    expect(read(block('folder: /tmp/x', 'prompt: Go.'))).not.toHaveProperty('reportsBack');
    // The line before prompt: only; after it, the prompt's own text.
    expect(read(block('folder: /tmp/x', 'prompt: Go.', 'reports-back: yes'))).not.toHaveProperty('reportsBack');
    // Another line's key changes with it, so a card for the old block isn't the new one.
    expect((read(block('folder: /tmp/x', 'reports-back: yes', 'prompt: Go.')) as { key: string }).key).not.toBe((read(block('folder: /tmp/x', 'prompt: Go.')) as { key: string }).key);
  });

  it('reads fields in any case and order, with blank lines between them', () => {
    expect(read(block('', 'Name: x', '', 'FOLDER: /tmp/x', 'Prompt:', '  indented line', ''))).toMatchObject({ folder: '/tmp/x', name: 'x', prompt: '  indented line' });
  });

  it('keeps a fence inside the prompt when the block uses a longer one', () => {
    const prompt = lines('Run this:', '```sh', 'npm test', '```', 'Then report.');
    expect(read(lines('````spin-off', 'folder: /tmp/x', 'prompt:', prompt, '````'))).toMatchObject({ prompt });
  });

  it('takes the fence’s own indent off each line', () => {
    expect(read(lines('- Next:', '  ```spin-off', '  folder: /tmp/x', '  prompt:', '  Line one.', '    Line two.', '  ```'))).toMatchObject({ prompt: 'Line one.\n  Line two.' });
  });

  it('accepts tildes and an info string in any case', () => {
    expect(read(lines('~~~Spin-Off', 'folder: /tmp/x', 'prompt: Go.', '~~~'))).toMatchObject({ kind: 'proposal', prompt: 'Go.' });
  });

  it('finds nothing without a block, or with one that doesn’t end the message', () => {
    expect(read('All done.')).toBeUndefined();
    expect(read(lines(block('folder: /tmp/x', 'prompt: Go.'), '', 'Start it from pitwall.'))).toBeUndefined();
    expect(read(lines('```sh', 'npm test', '```'))).toBeUndefined();
    // Only blank lines after it is still the end.
    expect(read(lines(block('folder: /tmp/x', 'prompt: Go.'), '', '  '))).toMatchObject({ kind: 'proposal' });
  });

  it('never reads a block quoted inside another fence', () => {
    const quoted = lines('````markdown', block('folder: /tmp/x', 'prompt: Go.'), '````');
    expect(read(quoted)).toBeUndefined();
  });

  it('reads the last block when there are two', () => {
    const text = lines(block('folder: /tmp/a', 'prompt: First.'), '', block('folder: /tmp/b', 'prompt: Second.'));
    expect(read(text)).toMatchObject({ folder: '/tmp/b', prompt: 'Second.' });
  });

  it('keys a proposal by its text', () => {
    const a = read(block('folder: /tmp/x', 'prompt: Go.'));
    expect(read(lines('Other words.', block('folder: /tmp/x', 'prompt: Go.')))?.key).toBe(a?.key);
    expect(read(block('folder: /tmp/x', 'prompt: Go now.'))?.key).not.toBe(a?.key);
  });

  describe('unreadable, with why in pitwall’s words and none of the block’s text', () => {
    const problem = (text: string) => {
      const found = read(text);
      expect(found?.kind).toBe('unreadable');
      return found?.kind === 'unreadable' ? found.problem : undefined;
    };

    it('a block with no closing fence', () => {
      expect(problem(lines('```spin-off', 'folder: /tmp/x', 'prompt: Go.'))).toMatch(/closing fence/);
    });

    it('a fence in the prompt that closed the block early, three backticks around three', () => {
      const early = lines('Done.', '', '```spin-off', 'folder: /tmp/x', 'prompt:', 'Run this:', '```bash', 'npm test', '```', 'Then fix it.', '```', '');
      expect(problem(early)).toMatch(/close early/);
      expect(problem(early.replace(/\n/g, '\r\n'))).toMatch(/close early/);
      // A block quoted earlier, then a stray fence of another kind with text in it, isn't this case.
      expect(read(lines(block('folder: /tmp/x', 'prompt: Go.'), 'More text.', '```', 'code'))).toBeUndefined();
    });

    it('no folder, no prompt line, an empty prompt', () => {
      expect(problem(block('prompt: Go.'))).toMatch(/no folder/);
      expect(problem(block('folder: /tmp/x', 'Go.'))).toMatch(/before prompt:/);
      expect(problem(block('folder: /tmp/x'))).toMatch(/no prompt: line/);
      expect(problem(block('folder: /tmp/x', 'prompt:', '', '  '))).toMatch(/empty/);
    });

    it('a line it doesn’t know, or a field twice', () => {
      expect(problem(block('folder: /tmp/x', 'model: opus', 'prompt: Go.'))).toMatch(/isn’t folder:, name: or reports-back:/);
      expect(problem(block('folder: /tmp/x', 'folder: /tmp/y', 'prompt: Go.'))).toMatch(/folder: twice/);
    });

    it('a reports-back that is neither yes nor no, or given twice', () => {
      expect(problem(block('folder: /tmp/x', 'reports-back: lead-7', 'prompt: Go.'))).toMatch(/reports-back: must be yes or no/);
      expect(problem(block('folder: /tmp/x', 'reports-back: yes', 'reports-back: no', 'prompt: Go.'))).toMatch(/reports-back: twice/);
    });

    it('a relative folder', () => {
      expect(problem(block('folder: oss/demo-app', 'prompt: Go.'))).toMatch(/absolute/);
      expect(problem(block('folder: ~other/x', 'prompt: Go.'))).toMatch(/absolute/);
    });

    it('a field over its limit', () => {
      expect(problem(block(`folder: /${'a'.repeat(SPIN_OFF_FOLDER_MAX)}`, 'prompt: Go.'))).toMatch(/folder is over 1,024/);
      expect(problem(block('folder: /tmp/x', `name: ${'n'.repeat(SPIN_OFF_NAME_MAX + 1)}`, 'prompt: Go.'))).toMatch(/name is over 64/);
      expect(problem(block('folder: /tmp/x', 'prompt:', 'p'.repeat(SPAWN_PROMPT_MAX + 1)))).toMatch(/prompt is over 16,384/);
      expect(read(block('folder: /tmp/x', 'prompt:', 'p'.repeat(SPAWN_PROMPT_MAX)))).toMatchObject({ kind: 'proposal' });
    });

    it.each([
      ['a zero-width space in the prompt', block('folder: /tmp/x', 'prompt: Go​ now.')],
      ['a tag character in the prompt', block('folder: /tmp/x', 'prompt: Go \u{e0041}now.')],
      ['a bidi override in the folder', block('folder: /tmp/‮x', 'prompt: Go.')],
      ['an escape in the name', block('folder: /tmp/x', 'name: a\u001b[31mb', 'prompt: Go.')],
      ['a NUL in the prompt', block('folder: /tmp/x', 'prompt: Go\u0000.')],
    ])('%s', (_label, text) => {
      const found = problem(text);
      expect(found).toMatch(/doesn’t show as itself/);
      // Never the block's own text.
      expect(found).not.toMatch(/Go|tmp/);
    });
  });

  it('reads a hostile message quickly', () => {
    const many = '```spin-off\n'.repeat(5000) + '`'.repeat(60_000);
    const started = performance.now();
    read(many);
    read(block('folder: /tmp/x', 'prompt:', `${' '.repeat(60_000)}x`));
    // A fence line of 64 KiB of spaces with two words after them: seconds with the old opening regex (W164, F2).
    read(`\`\`\`${' '.repeat(65_000)}a b`);
    read(`\`\`\`spin-off${' '.repeat(65_000)}a b`);
    // And of tildes, which an info string could take back from the run (W164's re-review).
    read(`${'~'.repeat(65_000)} a b`);
    read(`${'~'.repeat(65_000)}\``);
    read(`${'`'.repeat(65_000)} a b`);
    read(`${' '.repeat(65_000)}x`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('the pitwall plugin’s skill (W176)', () => {
  it('teaches a block this parser reads: its own example, ending a message, is a proposal', () => {
    const skill = readFileSync(new URL('../../plugin/skills/pitwall/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toMatch(/^---\nname: pitwall\n/);
    const example = /^```spin-off\n[\s\S]*?\n```$/m.exec(skill)?.[0];
    expect(example).toBeDefined();
    expect(read(lines('A separate fix, so a new session.', '', example as string))).toEqual({
      kind: 'proposal',
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
      folder: '/home/dev/code/demo-app',
      name: 'fix-export-test',
      prompt: expect.stringMatching(/^Fix the flaky export test[\s\S]*tell me what the cause was\.$/),
    });
  });
});

describe('the hand-off skill (W168)', () => {
  it('ends with a block this parser reads as a hand-off: its prompt starts with the continues line', () => {
    const skill = readFileSync(new URL('../../.claude/skills/handoff/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toMatch(/^---\nname: handoff\n/);
    expect(skill).not.toMatch(/Run `\/clear`, then/);
    const example = /^ {3}```spin-off\n[\s\S]*?\n {3}```$/m.exec(skill)?.[0];
    expect(example).toBeDefined();
    const unindented = (example as string).replace(/^ {3}/gm, '').replace('<this repo\'s absolute path, from git rev-parse --show-toplevel>', '/home/dev/code/pitwall').replace('<this session\'s id>', '00000000-0000-4000-8000-000000000001');
    const found = read(lines('Work is committed.', '', unindented));
    expect(found).toMatchObject({ kind: 'proposal', folder: '/home/dev/code/pitwall' });
    expect(found).toHaveProperty('prompt', expect.stringMatching(/^Continues session 00000000-0000-4000-8000-000000000001\.\n/));
    expect(isHandoffOf('00000000-0000-4000-8000-000000000001', (found as { prompt: string }).prompt)).toBe(true);
  });

  it('the plugin’s skill teaches the continues line too', () => {
    const skill = readFileSync(new URL('../../plugin/skills/pitwall/SKILL.md', import.meta.url), 'utf8');
    expect(skill).toContain('Continues session <this session\'s id>.');
    expect(skill).toContain('Clear and continue');
  });
});

describe('isHandoffOf', () => {
  it('takes only the continues line with the session’s own id, as the prompt’s first line', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(isHandoffOf(id, `Continues session ${id}.\nGo on.`)).toBe(true);
    expect(isHandoffOf(id, `Continues session ${id}.`)).toBe(true);
    expect(isHandoffOf(id, `Continues session ${id}.x`)).toBe(false);
    expect(isHandoffOf(id, `Continues session 00000000-0000-4000-8000-000000000002.\nGo on.`)).toBe(false);
    expect(isHandoffOf(id, ` Continues session ${id}.`)).toBe(false);
    expect(isHandoffOf(id, 'Fix the test.')).toBe(false);
  });
});

describe('detectSpinOffBlocks (W209)', () => {
  const all = (text: string) => detectSpinOffBlocks(text, HOME);

  it('finds a block mid-message, and each of two', () => {
    const text = lines('Intro.', block('folder: ~/a', 'prompt: One.'), 'Words after it.', block('folder: ~/b', 'name: two', 'prompt:', 'Two.'));
    const found = all(text);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ lines: 2, spinOff: { kind: 'proposal', folder: '/home/dev/a', prompt: 'One.' } });
    expect(found[1]).toMatchObject({ lines: 4, spinOff: { kind: 'proposal', name: 'two' } });
    // The key is the same as when the block ends the message.
    expect(found[1]!.spinOff.key).toBe(read(text)!.key);
  });

  it('leaves out a block quoted inside another fence, and lists an unreadable one with why', () => {
    expect(all(lines('````md', block('folder: ~/a', 'prompt: One.'), '````'))).toEqual([]);
    expect(all(lines('~~~', block('folder: ~/a', 'prompt: One.'), '~~~'))).toEqual([]);
    expect(all(block('name: x', 'prompt: One.'))[0]!.spinOff).toMatchObject({ kind: 'unreadable', problem: 'The block names no folder.' });
  });

  it('reads a block a fence in its prompt closed early as unreadable, as detectSpinOff does (F1)', () => {
    const early = lines('Done.', '', '```spin-off', 'folder: /tmp/x', 'prompt:', 'Run this:', '```', 'Then fix it.', '```', '');
    expect(read(early)).toMatchObject({ kind: 'unreadable', problem: expect.stringMatching(/close early/) });
    const found = all(early);
    expect(found).toHaveLength(1);
    expect(found[0]!.spinOff).toMatchObject({ kind: 'unreadable', problem: expect.stringMatching(/close early/) });
    // A later fence that opens real code, with text in it, is not this case.
    expect(all(lines(block('folder: /tmp/x', 'prompt: Go.'), 'More text.', '```', 'code'))[0]!.spinOff.kind).toBe('proposal');
  });

  it('gives each block a fingerprint of its body with the fence’s indent off (F2)', () => {
    const [plain] = all(block('folder: ~/a', 'prompt: One.'));
    const [indented] = all(lines('- x', '  ```spin-off', '  folder: ~/a', '  prompt: One.', '  ```'));
    expect(plain!.check).toMatch(/^[0-9a-f]{8}$/);
    expect(indented!.check).toBe(plain!.check);
  });

  it('reads a block that never closes as unreadable, and stops at the most blocks one message gives', () => {
    expect(all(lines('```spin-off', 'folder: ~/a', 'prompt: One.'))[0]!.spinOff).toMatchObject({ kind: 'unreadable' });
    const many = Array.from({ length: SPIN_OFF_BLOCKS_MAX + 3 }, () => block('folder: ~/a', 'prompt: One.')).join('\n\n');
    expect(all(many)).toHaveLength(SPIN_OFF_BLOCKS_MAX);
  });
});
