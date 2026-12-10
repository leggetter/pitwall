// A session's context (W133): how many tokens its newest call carried (SessionSummary.contextTokens),
// and how loud to be about it. Every call sends the whole context again, so a big one costs on every
// turn; over the hand-off limit it's time to hand off or compact, and over twice it it's overdue. The
// limit is pitwall's setting (W246), from the snapshot, through ContextLimitContext, so the server,
// the plugin's hooks and the page agree.

import { createContext } from 'react';
import { CONTEXT_LIMIT_DEFAULT, contextHighOf } from '../../src/shared/protocol.js';
import { contextLevel, type ContextLevel } from '../../src/shared/sessionState.js';
import type { BadgeLook } from './sessions.js';

export { contextLevel };
export type { ContextLevel };

/** The hand-off limit that applies (W246): the AppShell provides the snapshot's, handoffLimitOf(). */
export const ContextLimitContext = createContext<number>(CONTEXT_LIMIT_DEFAULT);

/** The badge's look at each level: warning, then danger. Below the first, no badge. */
export const CONTEXT_LOOKS: Record<Exclude<ContextLevel, 'ok'>, BadgeLook> = {
  warn: 'subtle-warning',
  high: 'subtle-danger',
};

/**
 * Tokens, short: "850", "85K", "412K", "1.2M". Rounded down, so a number over a threshold never
 * shows below it, and one under it never shows above it.
 */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.max(0, Math.floor(tokens)));
  if (tokens < 1_000_000) return `${Math.floor(tokens / 1000)}K`;
  return `${(Math.floor(tokens / 100_000) / 10).toFixed(1)}M`;
}

/** The threshold a level is over, for `limit`: the limit for warn, twice it for high. */
export function levelThreshold(level: Exclude<ContextLevel, 'ok'>, limit: number = CONTEXT_LIMIT_DEFAULT): number {
  return level === 'high' ? contextHighOf(limit) : limit;
}

/** What the level means, after the number, for screen readers and tooltips: ", over 200K". Empty below it. */
export function levelText(level: ContextLevel, limit: number = CONTEXT_LIMIT_DEFAULT): string {
  return level === 'ok' ? '' : `, over ${formatTokens(levelThreshold(level, limit))}`;
}

/** The row badge's tooltip, on hover: the number in full and what to do. */
export function contextHint(tokens: number, limit: number = CONTEXT_LIMIT_DEFAULT): string {
  return `Its last call carried ${tokens.toLocaleString('en-US')} tokens of context${levelText(contextLevel(tokens, limit), limit)}. Every call sends all of it again: hand it off to a new session, or compact it.`;
}

/** The session view's info button: what the number is, and when it's flagged, for the hand-off limit `limit`. */
export function contextInfo(limit: number = CONTEXT_LIMIT_DEFAULT): string {
  return `The tokens of context its last call carried, from its transcript: everything the model read again, cached or not. Flagged over ${formatTokens(limit)}, and in red over ${formatTokens(contextHighOf(limit))}, pitwall's hand-off limit and twice it (Preferences, Context limits).`;
}

/** The same, when it can't be read. */
export const CONTEXT_UNAVAILABLE_INFO =
  "pitwall couldn't read its last call's usage from its transcript, as before its first reply, or when the transcript isn't found.";
