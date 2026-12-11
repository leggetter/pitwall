// The pitwall skill's text (W209): the link line before a spin-off block, and no repeated blocks.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const skill = readFileSync(new URL('../../plugin/skills/pitwall/SKILL.md', import.meta.url), 'utf8');

describe('plugin/skills/pitwall/SKILL.md', () => {
  it('asks for a link line just before the block, from the pitwall note, and none without a note', () => {
    expect(skill).toContain('Start it in pitwall: <pitwall URL>/?session=<your session id>&spinoff=latest');
    expect(skill).toMatch(/Just before the block/);
    expect(skill).toMatch(/no pitwall note, write no line/);
  });

  it('tells the session not to repeat a proposal to keep its card', () => {
    expect(skill).toMatch(/don't repeat a proposal in a later message/);
  });

  it('teaches the rule, inline, a sub-agent, a worker or a spin-off, and the reports-back line (W218 piece 3)', () => {
    expect(skill).toMatch(/\*\*Inline:\*\*/);
    expect(skill).toMatch(/\*\*A sub-agent\*\*[^\n]*result back in this session's context/);
    expect(skill).toMatch(/\*\*A worker\*\*[^\n]*reports-back: yes/);
    expect(skill).toMatch(/\*\*A spin-off\*\*[^\n]*result you don't need at all/);
    expect(skill).toMatch(/\*\*`reports-back:`\*\* \(optional\)[^\n]*names no session/);
  });

  it('ends a session whose item went to the lead, and sends scope calls to the owner (W231)', () => {
    expect(skill).toMatch(/## Handing an item to the lead/);
    expect(skill).toMatch(/goes to the lead or worker, with your recommendation, not to the user/);
    expect(skill).toMatch(/say it's done and suggest ending the session/);
    expect(skill).toMatch(/directly, not back through this session/);
  });
});
