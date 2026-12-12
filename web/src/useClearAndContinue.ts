// Clear and continue's one click path (W168, W217), for every place that offers it: Needs you's card, the
// Conversation tab's card and the Terminal tab's bar (W217 option B). It asks the server through
// clearAndContinue() (spinOff.ts), one request at a time per place, so a double click or a held ⌘ ↵ sends
// one; two places on the same session can each send one, and the server answers the second with 429
// while the first runs. On success it hands the job's new session to AppShell's clearedSpinOff (the toast,
// and the proposal dismissed from Needs you). Each place shows the failure its own way: the cards add
// what Start new session… would do.
//
// It also records which sessions have a request in flight from any place on the page (isSessionClearing()),
// so the Terminal tab holds back its own keys while the server types /clear and the prompt (W217's review).

import { useContext, useRef, useState } from 'react';
import type { NewSessionStarted, SessionSummary } from '../../src/shared/protocol.js';
import { ApiContext } from './api.js';
import { clearAndContinue, type ClearOutcome } from './spinOff.js';

/** `started` is set when the job was pinned to a worktree and carried on in a new session instead (W238). */
export type OnCleared = (sessionId: string, key: string, from: string, started?: NewSessionStarted) => void;

// Requests in flight, per session id, from every place on the page.
const inFlightBySession = new Map<string, number>();

// Sessions the server is clearing with no click (W217 option A, the review's L1): its `running` note, from the snapshot.
let serverClearing: ReadonlySet<string> = new Set();

/** The sessions whose job an automatic continue is typing into now (AutoContinueNote `running`), from each snapshot. */
export function setServerClearing(sessionIds: Iterable<string>): void {
  serverClearing = new Set(sessionIds);
}

/**
 * The session ids to hold for each snapshot's `running` notes: the job's session and the one it's moving
 * from, `from`, so a Terminal tab still on the old session is held too (W217 option A's re-review).
 */
export function serverClearingIds(sessions: Iterable<Pick<SessionSummary, 'sessionId' | 'autoContinue'>>): string[] {
  const ids: string[] = [];
  for (const session of sessions) if (session.autoContinue?.kind === 'running') ids.push(session.sessionId, session.autoContinue.from);
  return ids;
}

/** Whether any place on the page, or the server's automatic continue, is clearing `sessionId` now: read in the same tick as a key, before React renders. */
export function isSessionClearing(sessionId: string): boolean {
  return (inFlightBySession.get(sessionId) ?? 0) > 0 || serverClearing.has(sessionId);
}

function track(sessionId: string, delta: 1 | -1): void {
  const count = (inFlightBySession.get(sessionId) ?? 0) + delta;
  if (count > 0) inFlightBySession.set(sessionId, count);
  else inFlightBySession.delete(sessionId);
}

export interface ClearAndContinueAction {
  /** A request from this place is in flight. */
  clearing: boolean;
  /** Asks the server to clear `sessionId`'s job and type its hand-off's prompt. Undefined when one from this place is already in flight, or the page has no API. */
  run: (sessionId: string, key: string, from: string) => Promise<ClearOutcome | undefined>;
}

export function useClearAndContinue(onCleared: OnCleared | undefined): ClearAndContinueAction {
  const api = useContext(ApiContext);
  const [clearing, setClearing] = useState(false);
  // Read and set in the same tick as the click or key, before React renders `clearing`.
  const inFlight = useRef(false);
  const onClearedRef = useRef(onCleared);
  onClearedRef.current = onCleared;
  const run = async (sessionId: string, key: string, from: string): Promise<ClearOutcome | undefined> => {
    if (inFlight.current || !api) return undefined;
    inFlight.current = true;
    track(sessionId, 1);
    setClearing(true);
    try {
      const outcome = await clearAndContinue(api, sessionId, key);
      if (outcome.kind === 'cleared') onClearedRef.current?.(sessionId, key, from);
      else if (outcome.kind === 'started') onClearedRef.current?.(sessionId, key, from, outcome.started);
      return outcome;
    } finally {
      inFlight.current = false;
      track(sessionId, -1);
      setClearing(false);
    }
  };
  return { clearing, run };
}
