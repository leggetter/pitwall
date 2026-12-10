// Session rows and the Finished section (W19, W21, W23): the real SessionRow and FinishedSection,
// with fixture sessions, in the session list's own surface, and rows with their star toggles (W53),
// rows with their snooze menus, snoozed and not, and back from a snooze (W154), ended sessions' rows and Show older
// among them (W67). Each row is shown as it is in a group,
// and as it is in Needs you and All sessions, where line 2 starts with its group's label. Each
// specimen keeps its own open state, so it can be clicked.

import { useState } from 'react';
import type { SessionGroup, SessionSnooze, SessionSummary } from '../../../src/shared/protocol.js';
import { FinishedSection, type OlderEnded } from '../components/SessionList.js';
import { SessionRow } from '../components/SessionRow.js';
import { listScope, type Listed } from '../sessions.js';
import { formatTokens } from '../context.js';
import { CONTEXT_LIMIT_DEFAULT } from '../../../src/shared/protocol.js';
import { ago, APP_DIR, AWKWARD_ROWS, ENDED_ROWS, FINISHED_ROWS, group, JOBS_DIR, OLDER_ENDED_ROWS, ROOT, session, STATE_ROWS, STATUS_ROWS, statusRow, WORKED_SNAPSHOT } from './fixtures.js';
import { Specimen } from './kit.js';

/** Rows all in one group, as a group's own list has them. */
export const inGroup = (label: string, sessions: SessionSummary[], key = APP_DIR): Listed[] => {
  const shown = group(label, sessions, { key });
  return sessions.map((session) => ({ session, group: shown }));
};

/** Groups for the views' rows, so their labels differ: a repo, another repo, and the root's own directory. */
const VIEW_GROUPS: Pick<SessionGroup, 'root' | 'key' | 'label' | 'kind'>[] = [
  { root: ROOT, key: APP_DIR, label: 'pitwall-test-app', kind: 'git' },
  { root: ROOT, key: JOBS_DIR, label: 'pitwall-test-jobs', kind: 'git' },
  { root: ROOT, key: ROOT, label: 'code', kind: 'directory' },
];

/** Rows from several groups, as Needs you and All sessions have them. */
export const acrossGroups = (sessions: SessionSummary[]): Listed[] =>
  sessions.map((session, index) => {
    const { root, key, label, kind } = VIEW_GROUPS[index % VIEW_GROUPS.length]!;
    return { session, group: { root, key, label, kind, sessions: [session] } };
  });

/**
 * Rows as the session list shows them; clicking one marks it open. With `starred`, each has its star
 * toggle, the ids in it starred to start with, and pressing one stars or unstars it (W53). With
 * `snoozed`, each that needs you has its snooze menu, the sessions in it snoozed to start with, Later,
 * and choosing from one snoozes it, or pressing its toggle wakes it (W154), here and nowhere else; with
 * `leave` too, a snoozed row leaves, as in Needs you.
 */
export function Rows({
  rows,
  showGroup = false,
  openSessionId,
  starred,
  snoozed,
  leave = false,
}: {
  rows: Listed[];
  showGroup?: boolean;
  openSessionId?: string;
  starred?: readonly string[];
  snoozed?: readonly SessionSummary[];
  leave?: boolean;
}) {
  const [open, setOpen] = useState(openSessionId);
  const [snoozes, setSnoozes] = useState<ReadonlyMap<string, SessionSnooze>>(() => new Map((snoozed ?? []).map((session) => [session.sessionId, { at: SNOOZED_AT }])));
  const onSnooze = (session: SessionSummary, until: Date | undefined | false) =>
    setSnoozes((current) => {
      const next = new Map(current);
      if (until === false) next.delete(session.sessionId);
      else next.set(session.sessionId, { at: SNOOZED_AT, ...(until === undefined ? {} : { until: until.toISOString() }) });
      return next;
    });
  const withSnooze = (session: SessionSummary): SessionSummary => {
    const snooze = snoozes.get(session.sessionId);
    return snooze === undefined ? session : { ...session, snoozed: snooze };
  };
  const shownRows = leave ? rows.filter(({ session }) => !snoozes.has(session.sessionId)) : rows;
  const [stars, setStars] = useState<ReadonlySet<string>>(() => new Set(starred));
  const onStar = (id: string, on: boolean) =>
    setStars((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <div className="session-list uikit-rows">
      <div className="session-list-body">
        <ul className="sessions">
          {shownRows.map(({ session, group: shown }) => (
            <SessionRow
              key={session.sessionId}
              session={withSnooze(session)}
              group={shown}
              showGroup={showGroup}
              onOpen={(id) => setOpen((current) => (current === id ? undefined : id))}
              isOpen={session.sessionId === open}
              starred={stars.has(session.sessionId)}
              onStar={starred ? onStar : undefined}
              onSnooze={snoozed ? onSnooze : undefined}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * A Finished section at the foot of a list, opening and closing as in the app. With `older`, the
 * selection's ended sessions older than ENDED_SHOWN_DAYS, behind Show older, which shows them after
 * the rows, or from the start with `olderShown` (W67).
 */
function Finished({
  rows,
  collapsed = false,
  showGroup = false,
  older = [],
  olderShown = false,
}: {
  rows: Listed[];
  collapsed?: boolean;
  showGroup?: boolean;
  older?: Listed[];
  olderShown?: boolean;
}) {
  const [isCollapsed, setCollapsed] = useState(collapsed);
  const [open, setOpen] = useState<string>();
  const [shown, setShown] = useState(olderShown);
  const toggle: OlderEnded | undefined = older.length > 0 ? { count: older.length, shown, onToggle: () => setShown((value) => !value) } : undefined;
  return (
    <div className="session-list uikit-rows">
      <div className="session-list-body">
        <ul className="sessions">
          <FinishedSection
            finished={shown ? [...rows, ...older] : rows}
            collapsed={isCollapsed}
            onToggle={() => setCollapsed((value) => !value)}
            showGroup={showGroup}
            onOpen={(id) => setOpen((current) => (current === id ? undefined : id))}
            openSessionId={open}
            older={toggle}
          />
        </ul>
      </div>
    </div>
  );
}

/** One row, captioned with its state. `hovered` draws it as the pointer would (gallery.css). `starred` gives it its star toggle, on or off (W53). */
function StateRow({
  caption,
  session,
  open = false,
  hovered = false,
  showGroup,
  starred,
}: {
  caption: string;
  session: SessionSummary;
  open?: boolean;
  hovered?: boolean;
  showGroup: boolean;
  starred?: boolean;
}) {
  const rows = showGroup ? acrossGroups([session]) : inGroup('pitwall-test-states', [session]);
  const stars = starred === undefined ? {} : { starred: starred ? [session.sessionId] : [] };
  return (
    <div className={hovered ? 'uikit-hovered' : undefined}>
      <p className="uikit-note">{caption}</p>
      <Rows rows={rows} showGroup={showGroup} {...(open ? { openSessionId: session.sessionId } : {})} {...stars} />
    </div>
  );
}

/** A starred row, and the star on the others: on hover or focus alone, so the list stays calm (W53). */
function StarredStates({ showGroup }: { showGroup: boolean }) {
  return (
    <div className="uikit-stack">
      <StateRow caption="Starred: the filled star, always shown" session={STATE_ROWS.default} showGroup={showGroup} starred />
      <StateRow caption="Starred and open" session={STATE_ROWS.open} open showGroup={showGroup} starred />
      <StateRow caption="Starred, needs you" session={STATE_ROWS.needsYou} showGroup={showGroup} starred />
      <StateRow caption="Not starred: no star until the row is hovered or focused" session={STATE_ROWS.hover} showGroup={showGroup} starred={false} />
      <StateRow caption="Not starred, hovered: the outlined star" session={STATE_ROWS.hover} hovered showGroup={showGroup} starred={false} />
      <StateRow caption="Finished and starred" session={STATE_ROWS.finished} showGroup={showGroup} starred />
      <StateRow caption="Ended and starred (W67)" session={STATE_ROWS.ended} showGroup={showGroup} starred />
    </div>
  );
}

/** When the gallery's snoozes were made. */
const SNOOZED_AT = '2026-11-06T10:00:00.000Z';

/** The rows that need you, one for each kind of need, for the snooze specimens (W154). */
const NEEDING_ROWS = [statusRow('waiting'), statusRow('blocked'), statusRow('asked-you')];

/** The same rows, back from a snooze: one whose time was up, one woken, and one more woken. */
const BACK_ROWS = NEEDING_ROWS.map((session, index) => ({ ...session, snoozeEnded: { at: SNOOZED_AT, why: index === 0 ? ('time' as const) : ('woken' as const) } }));

/**
 * Snooze (W154): rows that need you, with the snooze menu on hover or focus, rows snoozed, quiet: no
 * bar, the badge outlined, "Snoozed until it's woken" on line 2, the toggle filled; and rows back
 * from a snooze, saying why.
 */
function SnoozeStates({ showGroup }: { showGroup: boolean }) {
  const rows = (sessions: SessionSummary[]) => (showGroup ? acrossGroups(sessions) : inGroup('pitwall-test-snooze', sessions));
  return (
    <div className="uikit-stack">
      <div>
        <p className="uikit-note">Needs you: no snooze menu until the row is hovered or focused</p>
        <Rows rows={rows([STATE_ROWS.needsYou])} showGroup={showGroup} snoozed={[]} starred={[]} />
      </div>
      <div className="uikit-hovered">
        <p className="uikit-note">Needs you, hovered: the outlined snooze menu's button, under the star</p>
        <Rows rows={rows([STATE_ROWS.needsYou])} showGroup={showGroup} snoozed={[]} starred={[]} />
      </div>
      <div>
        <p className="uikit-note">Snoozed, one for each need: no bar, the badge outlined, "Snoozed until it's woken" before what it needs, and the filled toggle, always shown</p>
        <Rows rows={rows(NEEDING_ROWS)} showGroup={showGroup} snoozed={NEEDING_ROWS} starred={[]} />
      </div>
      <div>
        <p className="uikit-note">Back from a snooze: in Needs you again, with "Snooze ended" or "Woken: a new turn" before what it needs</p>
        <Rows rows={rows(BACK_ROWS)} showGroup={showGroup} snoozed={[]} starred={[]} />
      </div>
      <div>
        <p className="uikit-note">Snoozed and open</p>
        <Rows rows={rows([STATE_ROWS.needsYouOpen])} showGroup={showGroup} snoozed={[STATE_ROWS.needsYouOpen]} starred={[STATE_ROWS.needsYouOpen.sessionId]} openSessionId={STATE_ROWS.needsYouOpen.sessionId} />
      </div>
    </div>
  );
}

function States({ showGroup }: { showGroup: boolean }) {
  return (
    <div className="uikit-stack">
      <StateRow caption="Default" session={STATE_ROWS.default} showGroup={showGroup} />
      <StateRow caption="Hover" session={STATE_ROWS.hover} hovered showGroup={showGroup} />
      <StateRow caption="Open: the selected fill and ring" session={STATE_ROWS.open} open showGroup={showGroup} />
      <StateRow caption="Needs you: the bar and the badge, no tint" session={STATE_ROWS.needsYou} showGroup={showGroup} />
      <StateRow caption="Needs you and open: the ring and the bar" session={STATE_ROWS.needsYouOpen} open showGroup={showGroup} />
      <StateRow caption="Finished: the name at 400, muted" session={STATE_ROWS.finished} showGroup={showGroup} />
      <StateRow caption="Ended (W67): muted as finished, with Ended where a finished session has its state" session={STATE_ROWS.ended} showGroup={showGroup} />
    </div>
  );
}

/** Sessions with sub-agents running (W77): the count ends line 2, quietly, and never gives way. */
const RUNNING_ROWS = [
  session('agents-two', { subagentsRunning: 2, lastActivityAt: ago(0.2) }),
  session('agents-one', { subagentsRunning: 1, status: 'busy', lastActivityAt: ago(0.4) }),
  session('agents-long-prompt', {
    subagentsRunning: 12,
    lastUserPrompt: 'Review every made-up export job for retries, the batch writer and the CSV export, and report what is missing from their tests.',
    lastActivityAt: ago(1),
  }),
  session('agents-none', { lastActivityAt: ago(3) }),
];

/** The default hand-off limit and twice it, as the context specimens are drawn (W246). */
const LIMIT = formatTokens(CONTEXT_LIMIT_DEFAULT);
const TWICE = formatTokens(2 * CONTEXT_LIMIT_DEFAULT);

/** Sessions' context (W133): nothing at or below the hand-off limit (W246, the default here) or when unknown, a warning badge over it, danger over twice it. */
const CONTEXT_ROWS = [
  session('context-85k', { contextTokens: 85_000, lastActivityAt: ago(0.5) }),
  session('context-unknown', { lastActivityAt: ago(1) }),
  session('context-212k', { contextTokens: 212_000, lastActivityAt: ago(2) }),
  session('context-760k', { contextTokens: 760_000, status: 'busy', lastActivityAt: ago(0.1) }),
  session('context-916k-asked', {
    contextTokens: 916_000,
    title: 'A made-up long-running coordinator',
    askedYou: { reason: 'question', excerpt: 'Shall I merge the made-up PR?' },
    needsYou: { reason: 'asked' },
    lastActivityAt: ago(4),
  }),
  session('context-ended', { contextTokens: 640_000, ended: true, finished: true, alive: false, pid: undefined, status: undefined, lastActivityAt: ago(60 * 24) }),
];

/** Long text and narrow lists, at the widths the session list has from 1,200 px. */
const NARROW_ROWS = [statusRow('waiting'), statusRow('blocked'), statusRow('asked-you'), statusRow('stale'), ...AWKWARD_ROWS.slice(0, 4)];

export function SessionRows() {
  return (
    <>
      <Specimen
        title="Every status, in a group"
        note="One row per status, named after it: waiting, blocked with Claude Code's own line on line 2, asked you, busy, working, idle, unknown, not running, done, stopped, failed, stale and ended (W67), then waiting for your prompt after a restart, blocked with a job file pitwall couldn't read, and blocked with nothing that needs you, which has no badge (W69). Idle has no badge in the list; the session view shows it. Click a row to mark it open."
      >
        <Rows rows={inGroup('pitwall-test-statuses', STATUS_ROWS)} />
      </Specimen>
      <Specimen title="Every status, in Needs you and All sessions" note="Line 2 starts with the group's label; the root's own directory shows its path.">
        <Rows rows={acrossGroups(STATUS_ROWS)} showGroup />
      </Specimen>
      <Specimen title="States, in a group" note="Each state in the Session rows table. Hover any row, or Tab to a name, for the live hover and focus.">
        <States showGroup={false} />
      </Specimen>
      <Specimen title="States, in Needs you and All sessions">
        <States showGroup />
      </Specimen>
      <Specimen
        title="Starred, in a group"
        note="Each row's star toggle at the end of line 1, after the time, in a slot every row keeps: filled and shown while the session is starred, outlined and shown on hover and focus otherwise, and always on a touch screen. Press a star to toggle it; it never opens the session. Tab to a name to see its row's star."
      >
        <StarredStates showGroup={false} />
      </Specimen>
      <Specimen title="Starred, in Needs you, All sessions and Starred" note="The same, with line 2 starting with the group's label.">
        <StarredStates showGroup />
      </Specimen>
      <Specimen
        title="Snooze (W154), in a group"
        note="On the row of a session that needs you, at the end of line 2, under the star: the snooze menu's button, outlined and shown on hover and focus, with For 1 hour, For 3 hours, Until tomorrow, 9:00, Until Monday, 9:00 and Later, until it's woken. While it's snoozed, a filled toggle, always shown, that wakes it. A snoozed row has no bar, its badge keeps its text, outlined, and line 2 says until when, quietly, before what it needs, which is muted. Neither opens the session."
      >
        <SnoozeStates showGroup={false} />
      </Specimen>
      <Specimen title="Snooze, in All sessions and Starred" note="The same, with line 2 starting with the group's label: the snooze's words come after it.">
        <SnoozeStates showGroup />
      </Specimen>
      <Specimen
        title="Snooze, in Needs you, 360 px wide"
        note="Every row needs you, so every row has the snooze menu. Choose from one: the row leaves, as it leaves Needs you once the snapshot says so, and focus goes to the next row's snooze menu in the app. Line 1 still gives way title first, then name."
        width={360}
      >
        <Rows rows={acrossGroups(NEEDING_ROWS)} showGroup snoozed={[]} starred={[]} leave />
      </Specimen>
      <Specimen
        title="Starred rows, 360 px wide"
        note="The session list's width at 1,200 px: the star keeps its place, and line 1 still gives way title first, then name."
        width={360}
      >
        <Rows rows={acrossGroups(NARROW_ROWS)} showGroup starred={NARROW_ROWS.filter((_, index) => index % 2 === 0).map((row) => row.sessionId)} />
      </Specimen>
      <Specimen
        title="Long and awkward text, in a group"
        note="A long title, a long name, a long Asked line, a long waiting reason, unbroken text, no prompt yet, and the two transcript notes. Each stays on its line, with an ellipsis."
      >
        <Rows rows={inGroup('pitwall-test-awkward', AWKWARD_ROWS)} />
      </Specimen>
      <Specimen title="Long and awkward text, in Needs you and All sessions">
        <Rows rows={acrossGroups(AWKWARD_ROWS)} showGroup />
      </Specimen>
      <Specimen
        title="Sessions that worked in other repos, in All sessions"
        note="Each session once, its line 2 naming the group it started in, the only one it's listed under: pitwall-test-across-repos under pitwall-test-app, pitwall-test-from-root under ~/code, though both worked in pitwall-test-api and pitwall-test-docs. The session view names those."
      >
        <Rows rows={listScope(WORKED_SNAPSHOT.groups, { kind: 'all' }).current} showGroup />
      </Specimen>
      <Specimen
        title="Sub-agents running (W77)"
        note="While any of a session's sub-agents run, line 2 ends with how many, quietly, in the group label's colour: 2 sub-agents running, or 1 sub-agent running, after a · when something comes before it. What it was last asked gives way first; the count is never cut. Nothing when none runs."
      >
        <Rows rows={inGroup('pitwall-test-app', RUNNING_ROWS)} />
      </Specimen>
      <Specimen title="Sub-agents running, in Needs you and All sessions, 360 px wide" note="After the group's label and what it was last asked, at the session list's width at 1,200 px." width={360}>
        <Rows rows={acrossGroups(RUNNING_ROWS)} showGroup />
      </Specimen>
      <Specimen
        title="Context (W133)"
        note={`Over the hand-off limit, ${LIMIT} by default, tokens of context on its last call, a subtle warning badge first among the badges, 212K; over twice it, ${TWICE}, subtle danger. Nothing at or below the limit, when it can't be read, or on a finished row. Screen readers hear Context 212K, over ${LIMIT}; the tooltip has the number in full and what to do.`}
      >
        <Rows rows={inGroup('pitwall-test-app', CONTEXT_ROWS)} />
      </Specimen>
      <Specimen title="Context, in Needs you and All sessions, 360 px wide" note="The badge stays whole; the title, then the name, give way first." width={360}>
        <Rows rows={acrossGroups(CONTEXT_ROWS)} showGroup />
      </Specimen>
      <Specimen title="360 px wide" note="The session list's width at 1,200 px. Line 1 stays one line: the title gives way first, then the name." width={360}>
        <Rows rows={acrossGroups(NARROW_ROWS)} showGroup />
      </Specimen>
      <Specimen title="440 px wide" note="The session list's width at 1,440 px." width={440}>
        <Rows rows={acrossGroups(NARROW_ROWS)} showGroup />
      </Specimen>
    </>
  );
}

export function FinishedSections() {
  return (
    <>
      <Specimen title="Collapsed" note="As it starts. The line counts the finished sessions that asked you something, which never count as needing you.">
        <Finished rows={inGroup('pitwall-test-finished', FINISHED_ROWS, JOBS_DIR)} collapsed />
      </Specimen>
      <Specimen title="Open, in a group" note="Finished rows are muted. One that asked you something has an outline badge saying so.">
        <Finished rows={inGroup('pitwall-test-finished', FINISHED_ROWS, JOBS_DIR)} />
      </Specimen>
      <Specimen title="Open, in All sessions" note="With each row's group label.">
        <Finished rows={acrossGroups(FINISHED_ROWS)} showGroup />
      </Specimen>
      <Specimen
        title="With ended sessions, and Show older (W67)"
        note="Ended interactive sessions from the last 7 days, muted, with Ended where a finished background session has its state, sorted with them. Those older than 7 days are behind Show older, an outline sm button after the rows, described by the line after it. Press it: they're listed after the rest, and it reads Hide older sessions, the same button, so focus stays on it. In the app it's one switch for the page, and isn't kept across reloads."
      >
        <Finished rows={inGroup('pitwall-test-app', ENDED_ROWS)} older={inGroup('pitwall-test-app', OLDER_ENDED_ROWS)} />
      </Specimen>
      <Specimen title="Show older on" note="The older ended sessions listed, last, and Hide older sessions in Show older's place.">
        <Finished rows={inGroup('pitwall-test-app', ENDED_ROWS)} older={inGroup('pitwall-test-app', OLDER_ENDED_ROWS)} olderShown />
      </Specimen>
      <Specimen title="With ended sessions, in All sessions" note="With each row's group label, and the count of every older one in the view.">
        <Finished rows={acrossGroups(ENDED_ROWS)} older={acrossGroups(OLDER_ENDED_ROWS)} showGroup />
      </Specimen>
      <Specimen
        title="Only older ended sessions"
        note="A group with other sessions, whose finished ones all ended more than 7 days ago: Finished (0), with Show older inside it. A group with nothing else isn't in the repo list until Show older is on."
      >
        <Finished rows={[]} older={inGroup('pitwall-test-app', OLDER_ENDED_ROWS)} />
      </Specimen>
      <Specimen title="With ended sessions, 375 px wide" note="The session list's width at 375 px. The line after Show older wraps under it when there's no room beside it." width={375}>
        <Finished rows={acrossGroups(ENDED_ROWS)} older={acrossGroups(OLDER_ENDED_ROWS)} showGroup />
      </Specimen>
    </>
  );
}
