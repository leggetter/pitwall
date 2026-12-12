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

  it('has a hand-off link line that continues, not starts, and no other proposal in the hand-off turn (W217, 2026-12-09)', () => {
    expect(skill).toContain('Continue it in pitwall: <pitwall URL>/?session=<your session id>&spinoff=latest');
    expect(skill).toMatch(/No other proposal in the turn that hands off/);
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

  it('edits a repo in a git worktree add worktree, not EnterWorktree, and keeps workers and spin-offs for leads (W238, spike 026)', () => {
    expect(skill).toMatch(/## Edit a repo in a worktree, not with EnterWorktree/);
    expect(skill).toMatch(/A background session doesn't call `EnterWorktree`/);
    expect(skill).toMatch(/every `\/clear` afterwards starts there too/);
    expect(skill).toContain('git -C <repo> worktree add <repo>/.worktrees/<name> -b <branch>');
    expect(skill).toMatch(/repo's own worktree convention if its `AGENTS\.md` or `CLAUDE\.md` names one/);
    expect(skill).toMatch(/edit there by absolute path/);
    expect(skill).toMatch(/An edit in another repo isn't by itself a reason for a worker or a spin-off/);
    expect(skill).toMatch(/for work that will become a lead or needs a session of its own, not for every edit in another repo/);
    expect(skill).not.toMatch(/needs its own context, repo or worktree/);
  });

  it('ends a session whose item went to the lead, and sends scope calls to the owner (W231)', () => {
    expect(skill).toMatch(/## Handing an item to the lead/);
    expect(skill).toMatch(/goes to the lead or worker, with your recommendation, not to the user/);
    expect(skill).toMatch(/say it's done and suggest ending the session/);
    expect(skill).toMatch(/directly, not back through this session/);
  });
});

describe('.claude/skills/handoff/SKILL.md', () => {
  const handoff = readFileSync(new URL('../../.claude/skills/handoff/SKILL.md', import.meta.url), 'utf8');
  it('has the continue link line and no other proposal in the hand-off turn (W217, 2026-12-09)', () => {
    expect(handoff).toContain("Continue it in pitwall: <pitwall URL>/?session=<this session's id>&spinoff=latest");
    expect(handoff).toMatch(/No other spin-off proposal in the hand-off's turn/);
  });
});
