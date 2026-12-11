// A background job pinned to a worktree (W238): it called EnterWorktree, and Claude Code keeps it in
// that worktree across /clear, so every later context starts there and may write only there. The
// session row and the Session view say so, from the snapshot's `worktreePin`.

import type { SessionSummary } from '../../src/shared/protocol.js';
import { plainText, shortenHome } from './format.js';

/** Why the pin matters, after the Session view's sentence. Claude Code's guard says the second half itself. */
export const WORKTREE_PIN_HINT = 'Claude Code keeps this job in that worktree across /clear, and limits its edits to it.';

/** The worktree's folder name and where the job started, home as ~, both plain text; undefined for none. */
export function worktreePinOf(session: Pick<SessionSummary, 'worktreePin'>): { name: string; startedIn: string } | undefined {
  const pin = session.worktreePin;
  if (pin === undefined) return undefined;
  const name = plainText(pin.path.replace(/\/+$/, '').split('/').pop() ?? '');
  if (name === '') return undefined;
  return { name, startedIn: plainText(shortenHome(pin.startedIn)) };
}

/** The session row's quiet item: "in worktree docs-fix". */
export function worktreePinRowText(session: Pick<SessionSummary, 'worktreePin'>): string | undefined {
  const pin = worktreePinOf(session);
  return pin === undefined ? undefined : `in worktree ${pin.name}`;
}

/** The Session view's line: "In worktree docs-fix, started in ~/work." */
export function worktreePinViewText(session: Pick<SessionSummary, 'worktreePin'>): string | undefined {
  const pin = worktreePinOf(session);
  return pin === undefined ? undefined : `In worktree ${pin.name}, started in ${pin.startedIn}.`;
}
