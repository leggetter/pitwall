// Clear and continue's one click path (W168, W217), for every place that offers it: Needs you's card, the
// Conversation tab's card and the Terminal tab's bar (W217 option B). It asks the server through
// clearAndContinue() (spinOff.ts), one request at a time, so a double click or a held ⌘ ↵ sends one, and on
// success hands the job's new session to AppShell's clearedSpinOff (the toast, and the proposal dismissed
// from Needs you). Each place shows the failure its own way: the cards add what Start new session… would do.

import { useContext, useRef, useState } from 'react';
import { ApiContext } from './api.js';
import { clearAndContinue, type ClearOutcome } from './spinOff.js';

export type OnCleared = (sessionId: string, key: string, from: string) => void;

export interface ClearAndContinueAction {
  /** A request is in flight. */
  clearing: boolean;
  /** Asks the server to clear `sessionId`'s job and type its hand-off's prompt. Undefined when one is already in flight, or the page has no API. */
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
    setClearing(true);
    try {
      const outcome = await clearAndContinue(api, sessionId, key);
      if (outcome.kind === 'cleared') onClearedRef.current?.(sessionId, key, from);
      return outcome;
    } finally {
      inFlight.current = false;
      setClearing(false);
    }
  };
  return { clearing, run };
}
