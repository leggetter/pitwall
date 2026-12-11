// A job pinned to a worktree it entered (W238): the session row's "in worktree docs-fix" and the Session
// view's sentence. Made-up sessions and paths only.

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../../src/shared/protocol.js';
import { SessionRow } from './components/SessionRow.js';
import { SessionView } from './components/SessionView.js';
import { group, minutesAgo, session } from './test/fixtures.js';
import { WORKTREE_PIN_HINT, worktreePinOf, worktreePinRowText, worktreePinViewText } from './worktreePin.js';

const START = '/Users/example/work';
const TREE = '/Users/example/work/docs/.claude/worktrees/docs-fix';
const pinned = (overrides: Partial<SessionSummary> = {}) =>
  session({ kind: 'background', shortId: 'pt0w238', state: 'blocked', cwd: TREE, worktreePin: { path: TREE, startedIn: START }, lastActivityAt: minutesAgo(3), ...overrides });

describe('worktreePinOf', () => {
  it("names the worktree's folder and where it started, home as ~", () => {
    expect(worktreePinOf(pinned())).toEqual({ name: 'docs-fix', startedIn: '~/work' });
    expect(worktreePinOf(pinned({ worktreePin: { path: `${TREE}/`, startedIn: '/srv/work' } }))).toEqual({ name: 'docs-fix', startedIn: '/srv/work' });
    expect(worktreeTexts(pinned())).toEqual(['in worktree docs-fix', 'In worktree docs-fix, started in ~/work.']);
  });

  it('says nothing for a session with no pin, or a pin with no folder name', () => {
    expect(worktreeTexts(session({ cwd: START }))).toEqual([undefined, undefined]);
    expect(worktreePinOf(pinned({ worktreePin: { path: '/', startedIn: START } }))).toBeUndefined();
  });

  it('drops control characters from the names it shows', () => {
    expect(worktreePinOf(pinned({ worktreePin: { path: `${START}/.claude/worktrees/a\u001b[31mb`, startedIn: START } }))?.name).toBe('ab');
  });
});

function worktreeTexts(s: SessionSummary) {
  return [worktreePinRowText(s), worktreePinViewText(s)];
}

describe('the session row (W238)', () => {
  const line2 = (s: SessionSummary) => {
    render(
      <ul>
        <SessionRow session={s} group={group({ key: START, label: 'work', kind: 'directory', root: START, sessions: [s] })} />
      </ul>,
    );
    return document.querySelector<HTMLElement>('li.session .session-what');
  };

  it('says "in worktree docs-fix", quietly at the end of line 2', () => {
    const pin = line2(pinned())?.querySelector('.session-pinned');
    expect(pin?.textContent).toMatch(/in worktree docs-fix$/);
  });

  it('adds nothing for a session that is not pinned', () => {
    expect(line2(session({ cwd: START, lastActivityAt: minutesAgo(3) }))?.querySelector('.session-pinned') ?? null).toBeNull();
  });
});

describe('the Session view (W238)', () => {
  const note = (s: SessionSummary) => render(<SessionView session={s} listed onClose={() => {}} />).container.querySelector<HTMLElement>('.session-view-pinned');

  it('says where the job is pinned, where it started, and why it matters', () => {
    expect(note(pinned())?.textContent).toBe(`In worktree docs-fix, started in ~/work. ${WORKTREE_PIN_HINT}`);
  });

  it('says nothing for a session that is not pinned', () => {
    expect(note(session({ cwd: START }))).toBeNull();
  });
});
