// A session row (docs/design-system.md, 4: Session rows), two lines at most: which session it is,
// its badges, when it was last active and its star toggle (W53); then what it needs or asked, or what
// it was last asked, after its group's label in Needs you, All sessions and Starred, and "You flagged
// this" (W153) or "Snoozed until 14:30" (W154) while it's set aside, or "Snooze ended" or "Woken: a
// new turn" once a snooze ended by itself, and, quietly at its end, how many of its sub-agents are
// running while any are (W77), and "also in" a repo under another root it worked in (W149), then,
// while it needs you or is set aside, its flag toggle and its snooze menu, under the star. A finished session's row
// is muted, an ended interactive session's too (W67), with Ended as its status. The rest, such as its
// replies, its relay exchange, its directory, the repos it worked in and the message box, is in the
// session view, one click away. A session whose last call carried more tokens of context than the
// hand-off limit (W246) has a context badge first among its badges (W133, ContextGauge.tsx).
//
// A session is a piece of work (W106, work.ts): its row carries the open pull requests it owns, the
// most urgent as a badge, "#128 CI failing", with "+2" for more. It needs you when the session does
// or when one of those PRs needs attention while the session isn't busy (W161), and then line 2 says
// so, "Needs you for example/demo-app#128: CI failing" (W128), or its recap's first "For you" item
// when it has one (W161), unless the session needs you itself, which comes first. A finished or ended session that owns an open PR
// isn't finished work, so its row isn't muted; its badge still says Ended, and, where the list offers
// it, its line 2 ends with Resume (W107, RowResume.tsx), where a session that needs you has its flag
// and snooze controls: it resumes an ended interactive session, or a background one that isn't running.
//
// Tooltips, on hover only, since none of them is on the name's button: the session's id and start
// time on its name; the whole title and where it came from; Stale's and a finished Asked you's
// explanations; the last activity's absolute time; and line 2 in full when it's cut short. The full
// title and line 2 are in the DOM too, so screen readers have them. The session view has them all:
// the title in its heading, the question or prompt in its conversation, and Stale and Asked you in
// its line 2, each with an info button whose name is its explanation, so the keyboard reaches it.

import { useContext, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { PullRequestSummary, SessionGroup, SessionSummary } from '../../../src/shared/protocol.js';
import { absoluteTime, clockTime, plainText } from '../format.js';
import { prNeedText, sessionPrBadge } from '../prs.js';
import { ENDED_RECAP_HINT, FINISHED_RECAP_HINT, finishedWaitingOnYou, forYouLabel, quietWaitingOn, recapForYou, WAITING_ON_TEXT, waitingPr } from '../recap.js';
import { elsewhereRepos } from '../groupBy.js';
import { worktreePinRowText } from '../worktreePin.js';
import { canFlag, canSnooze, finishedAsked, groupLabel, handedOffNeedsYou, HANDED_OFF_NEXT_TEXT, isFlagged, isSnoozed, needsAttention, needsText, recapNeedsText, rowStatusBadge, snoozeBack } from '../sessions.js';
import { SNOOZE_BACK_TEXT, snoozeBackPrText, snoozedText } from '../snooze.js';
import { prNeedOf } from '../work.js';
import { FLAGGED_TEXT } from '../flags.js';
import { FlagButton } from './FlagButton.js';
import { PrDismissButton } from './PrRow.js';
import { runningText } from '../subagents.js';
import { ContextLimitContext, contextLevel } from '../context.js';
import { Badge, StatusBadge } from './Badge.js';
import { Icon } from './Icon.js';
import { REPORTED, reportedLinkLabel, underText } from '../leads.js';
import { ContextBadge } from './ContextGauge.js';
import { Highlight } from './Highlight.js';
import { canResumeFromRow, RowResume } from './RowResume.js';
import { SessionPrBadgeView } from './PrBadges.js';
import { SnoozeButton } from './SnoozeButton.js';
import { StarButton } from './StarButton.js';
import { Timestamp } from './Timestamp.js';
import { Tooltip } from './Tooltip.js';

export const STALE_HINT =
  'Blocked with no activity for more than 7 days, whether or not its process is running. Usually waiting on a question that no longer matters.';
export const FINISHED_ASKED_HINT = "Its last message asked you something. It has finished, so it isn't counted as needing you.";
/** The same, for an ended interactive session (W67), whose badge says Ended rather than finished. */
export const ENDED_ASKED_HINT = "Its last message asked you something. It has ended, so it isn't counted as needing you.";

/** The hint for a finished session's Asked you: an ended one's, or a finished background session's. */
export function finishedAskedHint(session: SessionSummary): string {
  return session.ended ? ENDED_ASKED_HINT : FINISHED_ASKED_HINT;
}
const TITLE_HINTS: Record<NonNullable<SessionSummary['titleSource']>, string> = {
  'claude-code': "Claude Code's title, from the session's first prompt",
  pitwall: "pitwall's title, from your prompts in this session",
};

/** Line 2's label for what a recap says you need to do (W111), as "Asked:" and "Needs:" are. */
export const RECAP_NEXT_LABEL = 'Next:';

/** The hint for a finished or ended session's Waiting on you (W111): it isn't counted as needing you. */
export function finishedRecapHint(session: SessionSummary): string {
  return session.ended ? ENDED_RECAP_HINT : FINISHED_RECAP_HINT;
}

/**
 * What a row says on line 2, quietly, after its group's label, while a flag or a snooze sets it aside,
 * or once a snooze ended by itself: why it's back. Undefined for neither.
 */
export function asideText(session: SessionSummary, now: Date = new Date()): string | undefined {
  if (isFlagged(session)) return FLAGGED_TEXT;
  if (isSnoozed(session)) return snoozedText(session.snoozed!, now);
  const back = snoozeBack(session);
  if (back === undefined) return undefined;
  return back === 'pr' ? snoozeBackPrText(session.snoozeEnded!) : SNOOZE_BACK_TEXT[back];
}

/** Whether a row shows its context badge: over the hand-off limit (W133, W246). */
function contextOver(tokens: number | undefined, limit: number): boolean {
  return tokens !== undefined && contextLevel(tokens, limit) !== 'ok';
}

/** The id of the session view, which every row's name controls. */
export const SESSION_VIEW_ID = 'session-view';

/** The title's tooltip: the whole title, which may be cut short on screen, and where it came from. The session view's heading has it too. */
export function titleHint(title: string, source: SessionSummary['titleSource']): string {
  const from = source === undefined ? undefined : TITLE_HINTS[source];
  return from === undefined ? title : `${title}\n${from}`;
}

/** Clicks on these inside a row do their own thing, rather than opening the session. */
const OWN_CLICK = 'a, button, input, select, textarea, label, summary, [role="button"]';

/**
 * Line 2: what a background job's own line says it needs (W69), or what its recap says it's waiting
 * on you for (M5, W111), or what the session asked you, or else what you last asked it, or why the
 * transcript can't say.
 */
/**
 * Line 2 of a row that needs you through a PR it owns alone (W106, W128): its current recap's first
 * "For you" item, "For you (3): …", when it has one (W161), since that's what the session waits on
 * you for and the PR's badge already says the PR's state; or else "Needs you for example/demo-app#128:
 * CI failing" (prNeedText()). Not the recap's while you've flagged or snoozed what the session needs
 * (`aside`): only the PR keeps it in Needs you then.
 */
function prWants(session: SessionSummary, pr: PullRequestSummary, aside: boolean): { content: ReactNode; hint?: string } | undefined {
  const yours = aside ? undefined : recapForYou(session);
  if (yours !== undefined) {
    const text = plainText(yours.next);
    return {
      content: (
        <span className="asked for-you">
          <span className="asked-label">{forYouLabel(yours.count)}</span> {text}
        </span>
      ),
      hint: text,
    };
  }
  const reason = prNeedText(pr);
  return reason === undefined ? undefined : { content: <span className="asked pr-reason">{reason}</span>, hint: reason };
}

function whatItWants(session: SessionSummary): { content: ReactNode; hint?: string } | undefined {
  // Claude Code's line, from the job's file, not the transcript: shown whatever the transcript's state.
  const needs = needsText(session);
  if (needs !== undefined) {
    const text = plainText(needs);
    return {
      content: (
        <span className="asked">
          <span className="asked-label">Needs:</span> {text}
        </span>
      ),
      hint: text,
    };
  }
  // Its recap's `next`, from the index's recap, not the transcript: shown whatever the transcript's
  // state, as Needs is. "Next:", as Asked and Needs have theirs: the badge already says it waits on you.
  // With no next, the badge says it all, and line 2 says what it did last.
  const next = recapNeedsText(session);
  if (next !== undefined) {
    const text = plainText(next);
    return {
      content: (
        <span className="asked">
          <span className="asked-label">{RECAP_NEXT_LABEL}</span> {text}
        </span>
      ),
      hint: text,
    };
  }
  // A hand-off (W225): the badge says Handed off, and its card in Needs you has the prompt.
  if (handedOffNeedsYou(session)) {
    return {
      content: (
        <span className="asked">
          <span className="asked-label">{RECAP_NEXT_LABEL}</span> {HANDED_OFF_NEXT_TEXT}
        </span>
      ),
      hint: HANDED_OFF_NEXT_TEXT,
    };
  }
  if (session.transcript !== 'ok') {
    return { content: <span className="transcript-note">Transcript {session.transcript === 'missing' ? 'not found' : 'unreadable'}</span> };
  }
  if (session.askedYou) {
    const excerpt = plainText(session.askedYou.excerpt);
    return {
      content: (
        <span className="asked">
          <span className="asked-label">Asked:</span> {excerpt}
        </span>
      ),
      hint: excerpt,
    };
  }
  if (session.lastUserPrompt) {
    const prompt = plainText(session.lastUserPrompt);
    return {
      content: (
        <span className="prompt">
          <span className="who">You:</span> {prompt}
        </span>
      ),
      hint: prompt,
    };
  }
  return undefined;
}

export interface SessionRowProps {
  session: SessionSummary;
  /** The group it's listed under: in Needs you and All sessions, its home group as Group sessions by says (W42). */
  group: Pick<SessionGroup, 'root' | 'key' | 'label'>;
  /**
   * Start line 2 with the group's label: in Needs you and All sessions, which list every group. In a
   * group's own list there's no label, since the heading names the group.
   */
  showGroup?: boolean;
  /** Opens the session view. Clicking the name, or anywhere on the row that isn't a control, calls it. */
  onOpen?: ((sessionId: string) => void) | undefined;
  /** ↑ or ↓ on the name: the next or previous row (docs/design-system.md, 6.2). */
  onStep?: ((sessionId: string, by: 1 | -1) => void) | undefined;
  /** This session's view is open. */
  isOpen?: boolean;
  /** Whether it's starred (W53), for its star toggle. */
  starred?: boolean;
  /** Stars or unstars it: the star toggle at the end of line 1, which there's none without. */
  onStar?: ((sessionId: string, on: boolean) => void) | undefined;
  /**
   * Snoozes it until a time, or Later without one, or, with `false`, takes the snooze off (W154): its
   * snooze menu, while it can be snoozed, or its pressed toggle, while it's snoozed. None without.
   */
  onSnooze?: ((session: SessionSummary, until: Date | undefined | false) => void) | undefined;
  /** Flags it as not needing you, or takes the flag away (W153): its flag toggle, while it can be flagged or is, which there's none without. */
  onFlag?: ((session: SessionSummary, on: boolean) => void) | undefined;
  /**
   * Not for me on the PR it owns that puts it in Needs you (W195, W188): while line 2 explains that PR's
   * need and the session doesn't need you itself, line 2 ends with the PR row's toggle for it. None without.
   */
  onDismissPr?: ((pr: PullRequestSummary, on: boolean) => void) | undefined;
  /**
   * The open pull requests it owns (W106, work.ts), most urgent first: a badge before its status
   * badge for the first, "#128 CI failing", with "+2" for more, in subtle danger while that PR needs
   * attention. One it's only linked to, or that another session has taken over, isn't here.
   */
  owned?: readonly PullRequestSummary[] | undefined;
  /**
   * Offer Resume on the row of a finished session that owns an open PR (W107): the list's current rows,
   * where such a session stays until its PR closes. Not in the Finished section, which never lists one.
   */
  offerResume?: boolean;
  /**
   * A lead's row (W218, leads.ts): "Lead" first among its badges, and its workers' count first on line 2,
   * with the most urgent state among them while they're closed. With workers, a caret before its name
   * opens and closes them: a button with aria-expanded, controlling their list, `listId`.
   */
  lead?: { text: string; open: boolean; onToggle: () => void; listId: string; hasWorkers: boolean } | undefined;
  /** A worker whose lead isn't shown with it (W218): "under <lead>" on line 2, after its group's label. */
  under?: string | undefined;
  /**
   * A worker's "reported 10:42" (W218 piece 2), after its group's label and "under <lead>": the time of its
   * newest report to its lead, a link that opens its view on the Conversation tab. Not shown without it.
   */
  onReported?: ((sessionId: string) => void) | undefined;
}

export function SessionRow({ session, group, showGroup = false, onOpen, onStep, isOpen = false, starred = false, onStar, onSnooze, onFlag, onDismissPr, owned, offerResume = false, lead, under, onReported }: SessionRowProps) {
  // Snoozed (W154) or flagged as not needing you (W153): it still needs you, by the index, but has no
  // bar, its badge is outlined, and line 2 says so.
  const snoozed = isSnoozed(session);
  const flagged = isFlagged(session);
  const quiet = snoozed || flagged;
  // The hand-off limit (W246), for the context badge.
  const handoffLimit = useContext(ContextLimitContext);
  // That, or why it's back from a snooze, quietly, first on line 2 after the group's label.
  const aside = asideText(session);
  // It needs you itself, or a PR it owns does (W106), while it isn't busy (W161, prNeedOf()).
  const own = needsAttention(session);
  const prNeed = prNeedOf(session, owned);
  const attention = own || prNeed !== undefined;
  // An ended or finished session that owns an open PR isn't finished work (W106).
  const finished = session.finished && (owned?.length ?? 0) === 0;
  const badge = rowStatusBadge(session);
  const name = plainText(session.name);
  const title = session.title ? plainText(session.title) : '';
  // Through a PR alone: what its recap says is for you, first (W161), or why the PR needs you.
  const wants: { content: ReactNode; hint?: string } | undefined = (!own && prNeed !== undefined ? prWants(session, prNeed, quiet) : undefined) ?? whatItWants(session);
  // What an idle session's recap says it waits on, when that isn't you (W111): quiet, first on line 2, never needing you.
  // Then the PR its job's own file links (W170), "#6089", alone for a done job, whose badge says what it waits on.
  const waitingText = quietWaitingOn(session, attention);
  const waitingOnPr = waitingPr(session, attention, owned);
  const waitingOn = waitingText !== undefined && waitingOnPr !== undefined ? `${waitingText}: ${waitingOnPr}` : (waitingText ?? waitingOnPr);
  const pr = sessionPrBadge(owned);
  // Line 2's label: the group's, in Needs you and All sessions.
  const label = [showGroup ? plainText(groupLabel(group)) : undefined, under === undefined ? undefined : underText(plainText(under))].filter((part) => part !== undefined).join(' · ') || undefined;
  // A worker's newest report to its lead (W218 piece 2): "reported 10:42", after the label.
  const reportedAt = session.workerOf?.reportedAt;
  const reportedTime = onReported === undefined || reportedAt === undefined ? undefined : clockTime(reportedAt);
  const reported = reportedAt !== undefined && reportedTime !== undefined ? { at: reportedAt, time: reportedTime } : undefined;
  // A lead's workers (W218): "3 workers", first on line 2.
  const workers = lead?.text;
  // How many of its sub-agents are running, at the end of line 2, while any are (W77).
  const running = session.subagentsRunning !== undefined && session.subagentsRunning > 0 ? runningText(session.subagentsRunning) : undefined;
  // The repos it worked in under another root (W149): Main repo keeps it in its own root's tab, so the row says where else it worked.
  const elsewhere = elsewhereParts(session, group);
  // A job pinned to a worktree it entered (W238): "in worktree docs-fix", last, as quiet as "also in".
  const pinned = worktreePinRowText(session);

  const openFromRow = (event: MouseEvent<HTMLLIElement>) => {
    if (!onOpen) return;
    if (event.target instanceof Element && event.target.closest(OWN_CLICK)) return;
    // Selecting text to copy it isn't a click on the row.
    if ((window.getSelection()?.toString() ?? '') !== '') return;
    onOpen(session.sessionId);
  };
  const onNameKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!onStep || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // Not the list's scroll: focus moves, and the browser scrolls the row it lands on into view.
    event.preventDefault();
    onStep(session.sessionId, event.key === 'ArrowDown' ? 1 : -1);
  };
  const className = ['session', lead && 'lead', attention && 'attention', quiet && 'set-aside', finished && 'finished', onOpen && 'openable', isOpen && 'open', onStar && starred && 'starred']
    .filter(Boolean)
    .join(' ');
  const badges = [
    lead && (
      <Badge key="lead" look="subtle-neutral" className="session-lead-badge">
        Lead
      </Badge>
    ),
    // Its context, over the hand-off limit (W133, W246), first, as the PR badge is, so the status badges still line up. Not on a muted row.
    !finished && contextOver(session.contextTokens, handoffLimit) && <ContextBadge key="context" tokens={session.contextTokens} />,
    // First, so the status badges still line up down the list against the time's slot (W95).
    pr && <SessionPrBadgeView key="pr" badge={pr} />,
    badge && <StatusBadge key="status" badge={badge} />,
    finishedAsked(session) && (
      <Badge key="asked" look="outline" hint={finishedAskedHint(session)}>
        Asked you
      </Badge>
    ),
    finishedWaitingOnYou(session) && (
      <Badge key="recap" look="outline" hint={finishedRecapHint(session)}>
        {WAITING_ON_TEXT.you}
      </Badge>
    ),
    session.stale && (
      <Badge key="stale" look="subtle-neutral" className="stale" hint={STALE_HINT}>
        Stale
      </Badge>
    ),
  ].filter(Boolean);

  // Line 2, when there's anything to say (the flag and snooze controls have a line 2 to themselves when there isn't).
  const line2 = (workers !== undefined || label !== undefined || reported !== undefined || wants || running || aside !== undefined || waitingOn !== undefined || elsewhere !== undefined || pinned !== undefined) && (
    <Tooltip content={wants?.hint} relation="none" onlyIfCut>
      <p className="session-what">
        {/* What gives way, with an ellipsis, before the running count does. */}
        <span className="session-what-text">
          {workers !== undefined && (
            <>
              <span className="session-lead-workers">{workers}</span>
              {(label !== undefined || reported !== undefined || aside !== undefined || wants || waitingOn !== undefined) && (
                <span className="session-what-sep" aria-hidden="true">
                  {' · '}
                </span>
              )}
            </>
          )}
          {label !== undefined && (
            <>
              <span className="session-group">
                <Highlight text={label} />
              </span>
              {(reported !== undefined || aside !== undefined || wants || waitingOn !== undefined) && (
                <span className="session-what-sep" aria-hidden="true">
                  {' · '}
                </span>
              )}
            </>
          )}
          {reported !== undefined && (
            // Quiet, as the label is: a link to its conversation, at the newest place, not at the report.
            <>
              <button
                type="button"
                className="link-button session-reported"
                data-reported={session.sessionId}
                aria-label={reportedLinkLabel(reported.time)}
                onClick={() => onReported?.(session.sessionId)}
              >
                {REPORTED} <time dateTime={reported.at}>{reported.time}</time>
              </button>
              {(aside !== undefined || wants || waitingOn !== undefined) && (
                <span className="session-what-sep" aria-hidden="true">
                  {' · '}
                </span>
              )}
            </>
          )}
          {waitingOn !== undefined && (
            // Quiet, as the group's label is, and before what it last did, so it's seen when that's cut short.
            <>
              <span className="session-waiting-on">{waitingOn}</span>
              {wants && (
                <span className="session-what-sep" aria-hidden="true">
                  {' · '}
                </span>
              )}
            </>
          )}
          {aside !== undefined && (
            // Quiet, as the group's label is, and before what it needs, so it's seen when that's cut short.
            <>
              <span className="session-set-aside">{aside}</span>
              {wants && (
                <span className="session-what-sep" aria-hidden="true">
                  {' · '}
                </span>
              )}
            </>
          )}
          {wants?.content}
        </span>
        {running !== undefined && (
          // Quiet, and never cut: "· 2 sub-agents running", after whatever is before it.
          <span className="session-running">
            {(workers !== undefined || label !== undefined || reported !== undefined || wants || aside !== undefined || waitingOn !== undefined) && (
              <span className="session-what-sep" aria-hidden="true">
                {' · '}
              </span>
            )}
            {running}
          </span>
        )}
        {elsewhere !== undefined && (
          // Quiet, as the count is, after it: "· also in phil-skills", "+1" for each more.
          <span className="session-elsewhere">
            {(workers !== undefined || label !== undefined || reported !== undefined || wants || aside !== undefined || waitingOn !== undefined || running !== undefined) && (
              <span className="session-what-sep" aria-hidden="true">
                {' · '}
              </span>
            )}
            <Highlight text={elsewhere.text} />
            {elsewhere.more > 0 && (
              <>
                <span aria-hidden="true">{` +${elsewhere.more}`}</span>
                <span className="visually-hidden">{` and ${elsewhere.more} more ${elsewhere.more === 1 ? 'repo' : 'repos'}`}</span>
              </>
            )}
          </span>
        )}
        {pinned !== undefined && (
          <span className="session-pinned">
            {(workers !== undefined || label !== undefined || reported !== undefined || wants || aside !== undefined || waitingOn !== undefined || running !== undefined || elsewhere !== undefined) && (
              <span className="session-what-sep" aria-hidden="true">
                {' · '}
              </span>
            )}
            <Highlight text={pinned} />
          </span>
        )}
      </p>
    </Tooltip>
  );
  // W153's flag: while it can be flagged, or is. Shown while it's flagged, otherwise on hover and focus.
  // W154's snooze, after it: while it can be snoozed, or is. A snooze is for what the session needs, never its PRs'.
  const flag = onFlag && (canFlag(session) || flagged) && (
    <FlagButton sessionId={session.sessionId} name={session.name} flagged={flagged} onChange={(on) => onFlag(session, on)} className="session-set-aside-toggle session-flag-toggle" />
  );
  const snooze = onSnooze && (canSnooze(session) || snoozed) && (
    <SnoozeButton
      sessionId={session.sessionId}
      name={session.name}
      snoozed={snoozed}
      onSnooze={(until) => onSnooze(session, until)}
      onWake={() => onSnooze(session, false)}
      className="session-set-aside-toggle"
    />
  );
  // W195: Not for me on the PR that puts it in Needs you, when the session doesn't need you itself (the flag is for that).
  // Once dismissed, that PR no longer needs you, so the row leaves Needs you and the toast's Undo brings it back.
  const notForMe = onDismissPr && !own && prNeed !== undefined && <PrDismissButton pr={prNeed} onChange={onDismissPr} className="session-set-aside-toggle session-pr-dismiss" />;
  const rest =
    flag || snooze ? (
      <>
        {flag}
        {snooze}
      </>
    ) : (
      // Its place, on a finished session that owns an open PR (W107): it never needs you itself.
      offerResume && (owned?.length ?? 0) > 0 && canResumeFromRow(session) && <RowResume session={session} className="session-set-aside-toggle session-row-resume" />
    );
  // Not for me goes before the rest, so a finished session's Resume stays beside it (W195).
  const toggle = notForMe ? (
    <>
      {notForMe}
      {rest}
    </>
  ) : (
    rest
  );

  return (
    <li className={className} data-attention={attention || undefined} onClick={openFromRow}>
      <div className="session-line">
        <div className="session-ident">
          {lead?.hasWorkers === true && (
            <button
              type="button"
              className="session-lead-toggle"
              aria-expanded={lead.open}
              aria-controls={lead.listId}
              aria-label={`Workers of ${name}`}
              data-lead-toggle={session.sessionId}
              onClick={lead.onToggle}
            >
              <Icon name="expand" className="chevron" />
            </button>
          )}
          <Tooltip content={`Session ${session.sessionId}, started ${absoluteTime(session.startedAt)}`} relation="none">
            <h3 className="session-name">
              {onOpen ? (
                <button
                  type="button"
                  className="session-open"
                  data-open-session={session.sessionId}
                  aria-controls={SESSION_VIEW_ID}
                  aria-current={isOpen || undefined}
                  onClick={() => onOpen(session.sessionId)}
                  onKeyDown={onNameKey}
                >
                  <Highlight text={name} />
                </button>
              ) : (
                <Highlight text={name} />
              )}
            </h3>
          </Tooltip>
          {title && (
            // The " · " before it is drawn by CSS, so it goes with the title when the row is narrow.
            <Tooltip content={titleHint(title, session.titleSource)} relation="none" onlyIfCut={session.titleSource === undefined}>
              <span className="session-title">
                <Highlight text={title} />
              </span>
            </Tooltip>
          )}
        </div>
        {badges.length > 0 && <span className="session-badges">{badges}</span>}
        {session.lastActivityAt && <Timestamp className="activity" at={session.lastActivityAt} />}
        {/* Always shown while it's starred; otherwise on hover and focus, so the list stays calm. */}
        {onStar && <StarButton sessionId={session.sessionId} name={session.name} starred={starred} onStar={onStar} size="sm" className="session-star" />}
      </div>
      {toggle ? (
        // While it needs you, or is marked: line 2 ends with the toggle, under the star, and gives way before it.
        <div className="session-line-2">
          {line2}
          {toggle}
        </div>
      ) : (
        line2
      )}
    </li>
  );
}

/**
 * "also in phil-skills", or "also in phil-skills +2" for more: the repos a session worked in under a
 * root other than its group's (W149, elsewhereRepos()), the most changed named. Undefined when none.
 */
export function elsewhereText(session: Pick<SessionSummary, 'workedIn'>, group: Pick<SessionGroup, 'root'>): string | undefined {
  const parts = elsewhereParts(session, group);
  return parts === undefined ? undefined : `${parts.text}${parts.more > 0 ? ` +${parts.more}` : ''}`;
}

/** The same in two parts, so the row can read "+2" out as "and 2 more repos": "also in phil-skills", and how many more. */
export function elsewhereParts(session: Pick<SessionSummary, 'workedIn'>, group: Pick<SessionGroup, 'root'>): { text: string; more: number } | undefined {
  const repos = elsewhereRepos(session, group);
  const first = repos[0];
  if (first === undefined) return undefined;
  return { text: `also in ${plainText(groupLabel(first))}`, more: repos.length - 1 };
}
