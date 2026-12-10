// A session's context gauge (docs/design-system.md, 4: Context gauge, W133): how many tokens of
// context its newest call carried, from SessionSummary.contextTokens.
//
// The thresholds are pitwall's hand-off limit and twice it (W246, ContextLimitContext); 200K and 400K
// by default, as below.
//
// - In a row, a subtle badge, "412K", only over 200K: warning, then danger over 400K. Below that, and
//   when it can't be read, nothing, so the list stays calm. Screen readers hear "Context 412K, over 400K".
// - In the session view's line 2, always: "Context 85K" as meta text, or the badge, "Context 412K",
//   over 200K, or "Context unavailable", each with an info button; and, over 200K, a note under line 2
//   on what to do (ContextNote).
// - In the supervisor's header (W136), the same item, with the supervisor's own info text, once its
//   first call of the run has said how big it is.
//
// Colour is never the only signal: the number says how big, and the level is in the badge's hidden
// text, its tooltip and the note.

import { useContext } from 'react';
import { CONTEXT_LOOKS, CONTEXT_UNAVAILABLE_INFO, ContextLimitContext, contextHint, contextInfo, contextLevel, formatTokens, levelText, levelThreshold } from '../context.js';
import { Badge } from './Badge.js';
import { InfoTip } from './InfoTip.js';

/** The row's badge: nothing at or below the hand-off limit, or when the size isn't known. */
export function ContextBadge({ tokens }: { tokens: number | undefined }) {
  const limit = useContext(ContextLimitContext);
  if (tokens === undefined) return null;
  const level = contextLevel(tokens, limit);
  if (level === 'ok') return null;
  return (
    <Badge look={CONTEXT_LOOKS[level]} hint={contextHint(tokens, limit)} className="context-badge context-badge-row">
      <span className="visually-hidden">Context </span>
      {formatTokens(tokens)}
      <span className="visually-hidden">{levelText(level, limit)}</span>
    </Badge>
  );
}

/** The session view's line 2 item: the number, the badge over the limit, or "unavailable", with its info button, saying `info` for the limit (contextInfo() by default). */
export function ContextMeta({ tokens, info = contextInfo }: { tokens: number | undefined; info?: (limit: number) => string }) {
  const limit = useContext(ContextLimitContext);
  if (tokens === undefined) {
    return (
      <span className="session-view-context">
        Context unavailable
        <InfoTip text={CONTEXT_UNAVAILABLE_INFO} className="session-view-info" />
      </span>
    );
  }
  const level = contextLevel(tokens, limit);
  return (
    <span className="session-view-context">
      {level === 'ok' ? (
        <span className="session-view-context-value">Context {formatTokens(tokens)}</span>
      ) : (
        <Badge look={CONTEXT_LOOKS[level]} className="context-badge">
          Context {formatTokens(tokens)}
          <span className="visually-hidden">{levelText(level, limit)}</span>
        </Badge>
      )}
      <InfoTip text={info(limit)} className="session-view-info" />
    </span>
  );
}

/** Under the session view's line 2, over the hand-off limit: what to do about it. Nothing below. Read once, in place. */
export function ContextNote({ tokens }: { tokens: number | undefined }) {
  const limit = useContext(ContextLimitContext);
  if (tokens === undefined) return null;
  const level = contextLevel(tokens, limit);
  if (level === 'ok') return null;
  const over = formatTokens(levelThreshold(level, limit));
  return (
    <p className="session-view-context-note" data-level={level}>
      Its last call carried {formatTokens(tokens)} tokens of context, over {over}, and every call sends all of it again.{' '}
      {level === 'high' ? 'Hand it off to a new session now' : 'Hand it off to a new session'}, with the <code>handoff</code> skill where its
      repo has one, or run <code>/compact</code> in it.
    </p>
  );
}
