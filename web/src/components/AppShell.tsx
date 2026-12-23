// The app (docs/design-system.md, 3): the header, then three columns, the repo list, the session list
// and the session view. The page doesn't scroll; each column does. Below 1,200 px the session view
// overlays the session list, below the header, and what it covers is inert while it's open; below
// 900 px the repo list is a drawer opened from the header.
//
// The session view is always rendered in the same place, the third column's pane, whatever the
// layout: CSS takes it out of the grid and over the list below 1,200 px. So crossing 1,200 px with a
// session open changes how it sits, not the view itself, which keeps its conversation and terminal.
// The open session is in the URL, as ?session= (openSession.ts).
//
// Before the first snapshot, the repo list and the session list show skeletons, and a ?session= from
// the URL opens the session view in its waiting state, all after --pw-delay-spinner, with a line
// saying what's slow after --pw-delay-long (Waiting.tsx). Once there's a snapshot, an empty selection
// shows its empty state in place of the rows (4: Empty states).
//
// The app strip goes above the header while the relay is off until restart, and the page alerts sit at
// the top of the session list (3: App strip and page alerts). The toasts' stack is inside the app, from
// the first render, so its live region is there before any toast (4: Toasts). Relative times tick on
// the shared clock (clock.ts), each on its own, so the dashboard doesn't re-render every second.
//
// A group can be hidden from the repo list with the session list header's Hide from repo list button,
// and shown again there or from the Hidden section at the list's foot (W35, hidden.ts). Hiding changes
// the repo list alone: the views, their counts, other groups and the session view are as they were.
// Each hide and unhide is confirmed by a toast that says where the group went, and the button keeps
// focus, as the same button with its other name.
//
// Sessions can be starred (W53, starred.ts), from the star toggle on each row and in the session
// view's header, and the repo list's Starred view lists the starred sessions under the open root tab.
// Starring never selects or opens a session. Unstarred in Starred, a row leaves at once, and focus
// goes to the star toggle of the row that took its place (SessionList.tsx).
//
// A session that needs you can be snoozed (W154, snooze.ts), from the snooze menu on its row or its
// view's actions menu, and it leaves everything needsAttention() drives: Needs you, the repo list's
// badges, the session list's "N need you", the root tabs' badges, the document title's count and the
// urgency sort, as a flagged one does (W153). The server keeps it, and ends it when its time is up or
// the session is woken, so it's back in Needs you by itself. Each snooze says so in a toast with Undo;
// a row snoozed in Needs you leaves once the snapshot says so, and focus goes to the snooze menu of
// the row that took its place. W88's marks, which the browser kept, are removed once, as it loads.
//
// The single-key shortcuts (6.2) are handled here: `/` focuses the filter field, `n` opens the New
// session dialog, `?` the keyboard shortcuts dialog, `j` and `k` move through the session list as
// shown, and `s` stars or unstars the open session, with a toast, since focus isn't on its toggle. shortcuts.ts says which key is which, and when a key isn't one, such as while typing; here,
// they act only on this dashboard's keys, never over a dialog or the repo drawer, and only while
// they're on. One that moves focus closes an open menu first.
//
// Preferences (W59, Preferences.tsx), from the header, sets how sessions are grouped (W42,
// groupBy.ts): Main repo, the default, Where it started, or Every repo it worked in. The page
// groups the snapshot for the chosen mode, and everything that lists groups or sessions, the repo
// list, the views, the root tabs and their badges, ?session= and the document title, uses those
// groups, each session counted once. The session view's "Started in" line and the New session
// dialog's directories use the snapshot's own, where each session started. A switch keeps the
// selected group when the new mode has it; when it hasn't, All sessions in the same root tab is
// selected instead, a toast says so, and focus stays on the choice in Preferences. An open session
// view stays open.
//
// Preferences also sets which tab a running background session's view opens on: Terminal, the
// default, or Conversation (W54, backgroundTab.ts), which the view reads as it opens. Stepping onto a
// session with `j`, `k`, ↑ or ↓ tells its view so, and a terminal it opens on waits a moment before
// attaching, so passing through attaches nothing. A click or Enter on a row tells the view it opened
// so too, and only then may its terminal take focus as it attaches (W57), unless Preferences says
// never. The dialog is rendered here, as the other dialogs are, and changes the AppShell's own
// settings, so the views read what it sets.
//
// With two or more roots, the header has a tab per root (W38, rootTabs.ts), and the open tab narrows
// the repo list, the session list, the filter, `j` and `k`, and the New session dialog to its root.
// Each tab keeps its own place, its selection, its open session and its filter, and the open session
// views of the tabs that aren't open stay mounted, hidden, so switching never detaches a terminal,
// drops a draft, or stops a send or an action in flight. The header, the page alerts, the app strip,
// the toasts, the Sort setting and the document title's count are the whole page's. Switching tabs
// pushes one history entry, with the tab's selection and open session; the back button switches back.
//
// A session started from New session is selected once it's listed (W63): its root tab, the group the
// repo list lists it under in the viewer's Group sessions by, and its view, in one pushed history
// entry, as opening a row pushes one. Its terminal takes no focus (W57), and focus stays where it was
// unless the switch took it away. Not over what you're in the middle of, though: a draft, a running
// Stop or Remove, an open confirmation or restart prompt, in the view open here or in the session's
// tab, or typing in the columns. Then a toast says it's listed, with Open, in place of the one that
// said it started.
//
// Ended interactive sessions (W67) are listed in their groups' Finished sections. Those last active
// more than ENDED_SHOWN_DAYS before the snapshot's time are left out of the snapshot's groups here,
// before anything groups or counts them, so every list, count, badge and the repo list leave them out,
// and a group with nothing else goes from the repo list, until Show older is on: one switch for the
// page, in the selection's Finished section and its empty states, never stored. The session view finds
// a session among all of them, so one that's hidden still shows in a view that's open, or a URL's.
//
// Pull requests (M4, W95, W106): a row is a piece of work, a session, an open PR, or both (work.ts).
// From the connection's latest 'prs' message and every session in the snapshot, each open PR's owner
// is the session that acted on it last (prOwner()); its row carries the PR, wherever the session is
// listed. A PR no session owns is a row of its own (PrRow.tsx), under the group the server placed it
// in: a cloned repo's, built when no session is listed there, or a not-cloned repo's under the root
// that claims its owner. Those no root claims are only counted. The groups carry their PR rows from
// here on, so the repo list, the views, their counts, the root tabs' badges and the page title count
// them, and Needs you counts a row that needs you through a PR. A finished session that owns an open
// PR isn't finished work: it's listed with the rest, and stays in the ended sessions' window.
//
// Pull requests, under Starred in the repo list, is the session list showing every row with an open
// PR (PrList.tsx has its filters, notices and foot). A PR opens in the session view's place
// (PrView.tsx), as ?pr= (openPr.ts). The third column shows one thing: a PR opened takes the place of
// the open session, and a session opened takes the place of the open PR, each in one pushed history
// entry, so the back button goes back to the other. Neither changes the selection, as opening a
// session never has. Its filter, chips, Show older and Refresh are the page's, whatever the root tab.
// `j` and `k`, and ↑ and ↓ on a row or in a view's header, step through the rows as shown, sessions'
// and PRs' alike, and show each in the view while one is open.
//
// The supervisor (M5, W114, supervisor.ts): while pitwall runs one, the header's Supervisor button,
// last on its right (W182), opens its panel (SupervisorPanel.tsx, W177), as ?supervisor, beside the
// open session's or PR's view, which stays, in one pushed history entry. It stays open as the
// selection, the open session or the root tab changes, until it's closed. From 1,200 px it's a column
// of its own that pushes the other columns left, covering none of them, and below 1,520 px folds the
// repo list into the header's Repos drawer while it's open (W187); below 1,200 px it's over the page,
// over the view over the list, which is inert under it.
// Nothing starts it but its Start and a message you send it: not opening the view, the URL or a
// reload. Its drafts that wait on you count in Needs you's badge, in every root tab, and in the page
// title; Needs you says they're there, with a way to open the view. While it's held or has failed, the
// app strip says so, with Open.

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiContext } from '../api.js';
import { flaggedText, flagSession, UNDO_FLAG, unflaggedText, unflagSession } from '../flags.js';
import { dismissedToast, dismissPr, UNDO_DISMISS, undismissedToast, undismissPr } from '../prDismiss.js';
import { dropOldMarks, snoozedToast, snoozeSession, UNDO_SNOOZE, unsnoozeSession, wokenText } from '../snooze.js';
import { handoffLimitOf, type NewSessionStarted, type PullRequestRelation, type PullRequestSummary, type SessionSummary, type SpawnRequest } from '../../../src/shared/protocol.js';
import { ContextLimitContext } from '../context.js';
import {
  composeWork,
  countNeeds,
  countRows,
  filterRows,
  hiddenOwners,
  isDone,
  isPrRow,
  listWork,
  matchesRelations,
  notClonedKey,
  olderPrRows,
  ownerIds,
  prNeeding,
  prRowCounts,
  prRowKey,
  rowNeedsYou,
  rowOrder,
  withPrRows,
  type ListGroup,
  type WorkScope,
} from '../work.js';
import { useBackgroundTab } from '../backgroundTab.js';
import type { ConnectionView } from '../connection.js';
import { focusGesture, type FocusGesture } from '../focusGesture.js';
import { useTerminalFocus } from '../terminalFocus.js';
import { formatRoots, plainText, shortenHome } from '../format.js';
import { everyGroupId, groupByPhrase, groupSessions, useGroupBy, type GroupBy } from '../groupBy.js';
import { browserStorage, FINISHED_STATE_KEY, readGroupState, writeGroupState, type GroupState, type StorageSource } from '../groupState.js';
import { absentGroup, useHiddenGroups, type HiddenGroup } from '../hidden.js';
import { useLayout } from '../layout.js';
import { supervisorLast, useOpenSession, withSession, type OpenSession } from '../openSession.js';
import { useOpenPr, withPr } from '../openPr.js';
import { useOpenUsage } from '../usage.js';
import { RunRateContext, useRunRate } from '../runRate.js';
import { approvalsWaiting, askAboutPr, askAboutSession, asSupervisorState, type AskSeed, SUPERVISOR_DRAFT_ID, SUPERVISOR_VIEW_ID, useOpenSupervisor, withSupervisor } from '../supervisor.js';
import { usePrRefresh } from '../prRefresh.js';
import { listNow, prKey, prListState, prName, prsOff, SEARCH_NAMES, sessionsFor, strongPrsOf } from '../prs.js';
import { pendingLink, prPrefill, withPendingLinks, type PendingLinks } from '../prStart.js';
import { PaneFillContext, usePaneFill } from '../paneFill.js';
import { createSessionPaneWidthStore } from '../sessionPaneWidth.js';
import { relayAlertText } from '../relay.js';
import { serverClearingIds, setServerClearing } from '../useClearAndContinue.js';
import { tabAttention, tabGroups, writeStoredTab } from '../rootTabs.js';
import { AUTO_CONTINUED_TOAST_MS, autoContinuedText, autoFailedText, clearedText, leadStateOf, startedInFolderText, noteContinued, openSpinOffs, spinOffCount, useDismissedSpinOffs, WORKER_NOT_STARTED, workerStartKind, type WorkerCardNote } from '../spinOff.js';
import {
  browserNavigation,
  findGroup,
  finishedStateId,
  groupSelection,
  isPrsSelection,
  keepsOpenSession,
  sameSelection,
  scopeFor,
  selectionHref,
  selectionName,
  selectionShowing,
  useSelection,
  viewIn,
  withSelection,
  writeStoredSelection,
  type NavigationEnv,
  type Selection,
} from '../selection.js';
import {
  FILTER_CHIPS,
  filterNeedle,
  groupLabel,
  isOlderEnded,
  listedOnce,
  NO_FILTERS,
  noMatchText,
  sessionsIn,
  startLabel,
  withoutOlderEnded,
  workedInLabels,
  type Filters,
} from '../sessions.js';
import { useSort } from '../sort.js';
import { isTyping, shortcutFor, useShortcutsStore, type Shortcut } from '../shortcuts.js';
import { useStarred } from '../starred.js';
import { newSessionDirectory, prefilledTab, useOpenWhenListed, type StartedSession } from '../spawn.js';
import { Alert, Detail } from './Alert.js';
import { AppStrips } from './AppStrip.js';
import { Button } from './Button.js';
import { Divider } from './Divider.js';
import { EmptyState } from './EmptyState.js';
import { FilterControls } from './Filters.js';
import { Header } from './Header.js';
import { HideButton } from './HideButton.js';
import { HighlightContext } from './Highlight.js';
import { closeMenus } from './Menu.js';
import { ClonedNotice, CloneDialog } from './CloneDialog.js';
import { NewSessionDialog } from './NewSessionDialog.js';
import { SpinOffCards, type CheckedSpinOff } from './SpinOffCards.js';
import { PermissionPrompts } from './PermissionPrompts.js';
import { permissionPromptsOf } from '../permissionPrompts.js';
import { NO_RELATION, PrListFilters, PrListFoot, PrNotices, prSourceBody, RefreshAction } from './PrList.js';
import { PrView, UnlistedPrView, WaitingPrView, type PrMissing } from './PrView.js';
import { PreferencesDialog } from './Preferences.js';
import { UsageDialog } from './UsageDialog.js';
import { PaneRail } from './PaneRail.js';
import { RepoDrawer } from './RepoDrawer.js';
import { RepoList } from './RepoList.js';
import { olderText, SessionList, type SessionListHeading } from './SessionList.js';
import { useLeadsOpen } from './LeadRows.js';
import { arrangeLeads, leadActions, leadChoices, leadDoneText, leadPicks, makeLead, reportedText, reportTo, workerStarted, type LeadAction, type LeadScope } from '../leads.js';
import { ReportToDialog } from './ReportToDialog.js';
import { NewSessionRoleDialog, StartWorkerDialog } from './StartWorkerDialog.js';
import { SessionView, UnlistedSessionView, WaitingSessionView, type Tab as SessionTab } from './SessionView.js';
import { RESUME_FOLLOW_MS } from './EndedSession.js';
import { SupervisorOffPanel, SupervisorPanel } from './SupervisorPanel.js';
import { ShortcutsDialog } from './ShortcutsDialog.js';
import { SortMenu } from './SortMenu.js';
import { ToastContext, ToastRegion, useToastStack } from './Toast.js';
import { focusQuietly } from './Tooltip.js';
import { SkeletonRows, useWaiting, WaitingStatus } from './Waiting.js';

/**
 * How many dashboards are on the page: one in the app, and several in the #uikit gallery. A shortcut
 * pressed with nothing focused belongs to a dashboard only when it's the only one.
 */
let dashboards = 0;

/** The session list's chips without Has PR, while there's no list of pull requests (W106). */
const KIND_CHIPS = FILTER_CHIPS.filter((chip) => chip !== 'has-pr');

/** The empty state's sentence for a selected group that has left the snapshot, a root's own included (4: Empty states). */
export const GROUP_GONE = 'Its sessions are no longer listed under these roots.';

/**
 * The empty state's sentence for a root's own group that the snapshot still has, but Group sessions
 * by, in Preferences, doesn't: every session started there worked in repos, so it's listed under them (W42).
 */
export const groupMovedText = (mode: GroupBy) =>
  `Its sessions are listed under the repos they ${mode === 'main-repo' ? 'changed most' : 'worked in'}, as Preferences groups them.`;

/** The toast once the server has started a session (5: Success). */
export const startedText = (name: string) => `Started ${plainText(name)}. Its view opens when it shows up in the list.`;

/**
 * The toast once a started session is listed, when showing it would have taken over what you're in
 * the middle of (W63). It replaces the one that said it started, and has OPEN_LISTED.
 */
export const listedText = (name: string) => `${plainText(name)} is listed now. It didn't open, so you keep your place.`;

/** That toast's action: it selects and opens the session, as it would have been. */
export const OPEN_LISTED = 'Open';

/** What a started session's toasts are about, so the one that says it's listed replaces the one that said it started. */
const startedKey = (shortId: string) => `started:${shortId}`;

/** The toast for `s`, which stars or unstars the open session while focus is elsewhere (W53). */
export const starredText = (name: string, on: boolean) => `${on ? 'Starred' : 'Unstarred'} ${plainText(name)}.`;

/** What a session's snooze toasts are about, so each replaces the last (W154). */
const snoozeKey = (sessionId: string) => `snooze:${sessionId}`;

/** Starred's empty state, with nothing starred under the root (W53, 4: Empty states). */
export const NO_STARRED = { title: 'No starred sessions', sentence: 'Star a session from its row or its view to keep it here.' } as const;

/** The toasts for hiding a group from the repo list and showing it again, saying where it went (W35). */
export const hiddenText = (label: string) => `Hid ${plainText(label)}. It's under Hidden, at the foot of the repo list.`;
export const unhiddenText = (label: string, listed: boolean) =>
  `Unhid ${plainText(label)}. ${listed ? "It's back in the repo list." : "It's back in the repo list once it has sessions."}`;

/**
 * The toast when a switch of Group sessions by leaves the selected group out of the repo list, so All
 * sessions is selected instead (W42).
 */
export const groupGoneText = (label: string, mode: GroupBy) =>
  `Selected All sessions: ${plainText(label)} has no sessions when grouped by ${groupByPhrase(mode)}.`;

/**
 * What's slow when the first snapshot takes long (4: Skeletons and spinners): the index's first poll,
 * which runs `claude agents`, or, once the connection has dropped, reaching pitwall at all.
 */
export function slowFirstSnapshot(state: ConnectionView['state']): ReactNode {
  return state === 'reconnecting' ? (
    'Still trying to reach pitwall…'
  ) : (
    <>
      Still waiting for <code>claude agents</code>…
    </>
  );
}

/**
 * Whether each page alert arrived after the first snapshot, given its key (what it says, or its time
 * and count), so the caller can give it role="alert". One that was there when the page loaded has no
 * role, so it isn't announced over everything else (4: Alerts and banners). Once its key changes or
 * it goes, it's no longer the one from the page's load.
 */
function useArrivedLive(keys: Record<string, string | undefined>, loaded: boolean): (name: string) => boolean {
  const initial = useRef<Map<string, string> | undefined>(undefined);
  if (loaded && initial.current === undefined) {
    initial.current = new Map(Object.entries(keys).filter((entry): entry is [string, string] => entry[1] !== undefined));
  }
  for (const [name, key] of initial.current ?? []) if (keys[name] !== key) initial.current?.delete(name);
  return (name) => !(initial.current?.has(name) ?? false);
}

/**
 * New session for a PR (W107): Clone and start's confirmation, for a repo that isn't cloned, then New
 * session prefilled in `cwd`, the clone's directory, with how to trust a new clone when it is one.
 */
type PrStart = { pr: PullRequestSummary; step: 'clone' } | { pr: PullRequestSummary; step: 'new'; cwd: string; cloned?: { hint?: string } };

/** New session's subtitle for a PR: which one it's for. */
const prSubtitle = (pr: PullRequestSummary) => (
  <>
    Starts a background session for <bdi>{plainText(prName(pr))}</bdi> with <code>claude --bg</code>. Its prompt names the pull request, so the session owns it until another acts on it.
  </>
);

/** New session's subtitle for a spin-off proposal (W163): which session proposed it. */
const spinOffSubtitle = (from: string) => (
  <>
    Starts a background session with <code>claude --bg</code>, as <bdi>{from}</bdi> proposed. Read the prompt and change anything before you start it.
  </>
);

/** A proposal's Start, with which of the four a `reports-back: yes` block came to when Start was clicked (the security review's F2). */
type StartingSpinOff = CheckedSpinOff & { workerKind?: WorkerCardNote['kind'] };

export interface AppShellProps {
  view: ConnectionView;
  /** Where the selection and the Finished sections are remembered. Tests pass their own; localStorage otherwise. */
  storage?: StorageSource;
  /** The address bar and history, for the selection. Tests and the gallery pass their own; the window's otherwise. */
  navigation?: NavigationEnv;
}

export function AppShell({ view, storage = browserStorage, navigation = browserNavigation }: AppShellProps) {
  const { state, snapshot, serverError } = view;
  // A heartbeat brings a newer poll than the snapshot, with nothing else changed.
  const updatedAt = view.lastPoll?.generatedAt ?? snapshot?.generatedAt;
  const source = view.lastPoll?.source ?? snapshot?.source;
  const toasts = useToastStack();
  const app = useRef<HTMLDivElement>(null);
  const { layout, compact, overlayCoversRepos, panelFoldsRepos } = useLayout(app);
  // The session view's width as the third column: the divider and the actions menu's width items change it.
  const [paneWidth] = useState(() => createSessionPaneWidthStore(storage));
  const paneFill = usePaneFill(storage);
  // Group sessions by, from Preferences (W42, W59): the snapshot's groups, grouped again for the mode.
  const [groupBy, setGroupBy] = useGroupBy(storage);
  // Which tab a running background session's view opens on, from Preferences too (W54).
  const [backgroundTab, setBackgroundTab] = useBackgroundTab(storage);
  // When a terminal may take the keyboard (W57): after you open it here, or never, from Preferences
  // too. One hook, so the setting the dialog changes is the one the views read at each attach.
  const [terminalFocus, setTerminalFocus] = useTerminalFocus(storage);
  // The sessions started for a PR (W107), by short id, each with the 'prompted' link the index will
  // find in its first prompt a poll or two later: put on it now, so it owns the PR at once (prStart.ts).
  const [pendingLinks, setPendingLinks] = useState<PendingLinks>(() => new Map());
  const startGroups = useMemo(() => withPendingLinks(snapshot?.groups, pendingLinks), [snapshot?.groups, pendingLinks]);
  // Show older (W67): off at each load, and never stored (coordinator, W67).
  const [showOlder, setShowOlder] = useState(false);
  // "Now" for the ended sessions' window: the snapshot's own time, so what's hidden changes only with a snapshot.
  const endedNow = snapshot ? Date.parse(snapshot.generatedAt) : Number.NaN;
  // Your open pull requests (W95), the page's whatever the root tab: the latest 'prs' message's list.
  const prList = view.prs;
  const allPrs = useMemo(() => prList?.prs ?? [], [prList]);
  // The PR rows' 90-day window, from the list's own time, so what's hidden changes only with a fetch.
  const prNow = listNow(prList, Number.NaN);
  // Show older for PR rows: off at each load, and never stored, as the ended sessions' is.
  const [showOlderPrs, setShowOlderPrs] = useState(false);
  // Which session owns each open PR, over every session in the snapshot, and where each PR no session
  // owns is listed (W106). Off, the list has no PRs, so nothing is owned or placed.
  const snapshotSessions = useMemo(() => sessionsIn(startGroups ?? []), [startGroups]);
  // Show older for PRs doesn't change it: the older PR rows are the Pull requests view's alone (olderPrRows()).
  const work = useMemo(() => composeWork(snapshotSessions, allPrs, { now: prNow }), [snapshotSessions, allPrs, prNow]);
  const owners = useMemo(() => ownerIds(work), [work]);
  // The snapshot's groups without the older ended sessions, unless Show older is on: what everything
  // below lists and counts. An ended session that owns an open PR stays (W106).
  const windowedGroups = useMemo(
    () => (startGroups === undefined || showOlder ? startGroups : withoutOlderEnded(startGroups, endedNow, owners)),
    [startGroups, showOlder, endedNow, owners],
  );
  // Grouped for the mode, then with each placed PR under its group (W106).
  const grouped = useMemo(() => {
    const byMode = groupSessions(windowedGroups ?? [], groupBy);
    return { groups: withPrRows(byMode.groups, work), home: byMode.home };
  }, [windowedGroups, groupBy, work]);
  // Every session, the older ended ones too: for the session view, and for Show older's counts.
  const groupedAll = useMemo(() => {
    if (windowedGroups === startGroups) return grouped;
    const byMode = groupSessions(startGroups ?? [], groupBy);
    return { groups: withPrRows(byMode.groups, work), home: byMode.home };
  }, [windowedGroups, startGroups, grouped, groupBy, work]);
  const older = (session: SessionSummary) => isOlderEnded(session, endedNow) && !owners.has(session.sessionId);
  const anyOlder = useMemo(() => (startGroups ?? []).some((group) => group.sessions.some(older)), [startGroups, endedNow, owners]);
  // The New session dialog's directories are the repo list's groups', so not a group of older ended sessions alone.
  const dialogSnapshot = useMemo(() => (snapshot && windowedGroups ? { roots: snapshot.roots, groups: windowedGroups } : undefined), [snapshot, windowedGroups]);
  const viewSnapshot = useMemo(() => (snapshot ? { roots: snapshot.roots, groups: grouped.groups } : undefined), [snapshot, grouped]);
  // With two or more roots, `tab` is the open root tab: the selection's root (W38).
  const [selection, choose, { tab, follow: followSelection }] = useSelection(viewSnapshot, { navigation, storage, home: grouped.home });
  // Each root tab's own filter; with one root, the one filter.
  const [filtersByTab, setFiltersByTab] = useState<ReadonlyMap<string, Filters>>(() => new Map());
  const filterKey = tab ?? '';
  // Has PR is a chip only while there's a list of pull requests (W106): not before the server sends
  // one, as a pitwall from before M4 never does, nor while the first fetch runs, nor with pull
  // requests off or gh missing, not logged in or failing with no list, when it would only empty the
  // list. A filter it was on for drops it then.
  const hasPrChip = prListState(view.prs).kind === 'list';
  const tabFilters = filtersByTab.get(filterKey) ?? NO_FILTERS;
  const filters = useMemo(
    () => (hasPrChip || !tabFilters.chips.has('has-pr') ? tabFilters : { ...tabFilters, chips: new Set([...tabFilters.chips].filter((chip) => chip !== 'has-pr')) }),
    [hasPrChip, tabFilters],
  );
  const setFilters = useCallback((next: Filters) => setFiltersByTab((current) => new Map(current).set(filterKey, next)), [filterKey]);
  // Urgency, Recent or Name, for every selection.
  const [sort, setSort] = useSort(storage);
  // Each selection's Finished section starts collapsed, and is remembered.
  const [finishedOpen, setFinishedOpen] = useState<GroupState>(() => readGroupState(storage, FINISHED_STATE_KEY));
  const [dismissedError, setDismissedError] = useState<string>();
  // The relay alert dismissed, by its time and count: a later one shows again.
  const [dismissedAlert, setDismissedAlert] = useState<string>();
  // The open session, from ?session=. While it's listed, the live summary is shown.
  const sessionUrl = useOpenSession(navigation);
  // The open pull request, from ?pr= (W95), which a session opened takes the place of, and the other way round.
  const prUrl = useOpenPr(navigation);
  const { follow: followPr } = prUrl;
  // The supervisor's panel, from ?supervisor (W114), open beside a session or a PR (W177).
  const supervisorUrl = useOpenSupervisor(navigation);
  const { follow: followSupervisor } = supervisorUrl;
  const { open: openInUrl, close: closeInUrl, follow: followSession } = sessionUrl;
  // Opening a session drops ?pr= from the URL, so its state follows it.
  const opened = useMemo<OpenSession>(
    () => ({
      id: sessionUrl.id,
      open: (sessionId, mode) => {
        openInUrl(sessionId, mode);
        followPr();
        followSupervisor();
      },
      close: closeInUrl,
      follow: () => {
        followSession();
        followPr();
        followSupervisor();
      },
    }),
    [sessionUrl.id, openInUrl, closeInUrl, followSession, followPr, followSupervisor],
  );
  const openId = opened.id;
  // The open PR's key, while no session is open in its place.
  const prOpen = openId === undefined ? prUrl.key : undefined;
  // The supervisor (W114): the snapshot's state, read defensively; absent with --no-supervisor. Its
  // panel is open while the URL says so, whatever else is open beside it (W177).
  const supervisor = useMemo(() => asSupervisorState(snapshot?.supervisor), [snapshot?.supervisor]);
  const supervisorOpen = supervisorUrl.open;
  // Every listed session, for what the supervisor sent and started (W124).
  const supervisorSessions = useMemo(() => (snapshot?.groups ?? []).flatMap((group) => group.sessions), [snapshot?.groups]);
  // A session pitwall continued with no click (W217 option A): a toast, once per continue, for a recent one.
  const autoToasted = useRef(new Set<string>());
  useEffect(() => {
    // The Terminal tab holds its keys while the server types into a job (the review's L1).
    // Both the job's session and the one it's moving from, so a Terminal tab still on the old session is held too (the re-review).
    setServerClearing(serverClearingIds(supervisorSessions));
    for (const session of supervisorSessions) {
      const note = session.autoContinue;
      if (note?.kind === 'failed') {
        // A failed run (L2): a warning, once per failure, keyed by the job's short id it's shown on.
        const key = `auto-failed:${session.shortId ?? session.sessionId}:${note.at}`;
        if (autoToasted.current.has(key) || !(Date.now() - Date.parse(note.at) < AUTO_CONTINUED_TOAST_MS)) continue;
        autoToasted.current.add(key);
        toasts.show({ tone: 'error', key, message: autoFailedText(session.name) });
        continue;
      }
      if (note?.kind !== 'continued') continue;
      const key = `auto:${session.sessionId}:${note.at}`;
      if (autoToasted.current.has(key) || !(Date.now() - Date.parse(note.at) < AUTO_CONTINUED_TOAST_MS)) continue;
      autoToasted.current.add(key);
      toasts.show({ tone: 'info', key, message: autoContinuedText(session.name, note.inRow) });
    }
  }, [supervisorSessions, toasts]);
  // Its drafts that wait on you: each counts in Needs you's badge, in every root tab, and the page title.
  const approvals = approvalsWaiting(supervisor);
  const prsSelected = isPrsSelection(selection);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const reposButton = useRef<HTMLButtonElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const filterField = useRef<HTMLInputElement>(null);
  const shortcuts = useShortcutsStore();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  // The Usage view (W158), from the header, as ?usage, which no other parameter's rule knows of.
  const usageUrl = useOpenUsage(navigation);
  // Which open session views have a draft in the message box: no shortcut replaces or closes the view
  // then, just as Escape doesn't (6.2). By session, since each root tab keeps its view (W38).
  const drafts = useRef(new Map<string, boolean>());
  // Which have a Stop or Remove running: j, k, ↑ and ↓ wait for it, so its result isn't moved away from (6.2).
  const running = useRef(new Map<string, boolean>());
  // The supervisor's panel's draft is kept by its own id (W114), which no session's can be.
  const hasDraft = (sessionId = openId) => sessionId !== undefined && (drafts.current.get(sessionId) ?? false);
  /** Whether changing a session's view now would lose something: a draft, or a running action's place. The open one's, by default. */
  const holding = (sessionId = openId) => hasDraft(sessionId) || (sessionId !== undefined && (running.current.get(sessionId) ?? false));

  // Before the first snapshot: the skeletons after --pw-delay-spinner, and what's slow after --pw-delay-long.
  const waiting = useWaiting(app, snapshot === undefined);
  const slow = slowFirstSnapshot(state);

  // Every root's groups as the chosen grouping has them, and the open root tab's alone (W38): those
  // under its root.
  const groups = grouped.groups;
  const roots = snapshot?.roots ?? [];
  const shownGroups: readonly ListGroup[] = useMemo(() => tabGroups(groups, tab), [groups, tab]);
  // Each session once, whichever groups and root tabs list it. Every root's, for the open session and
  // the document title; the open tab's, for the lists.
  const everySession = useMemo(() => sessionsIn(groups), [groups]);
  // How many rows the open tab lists: its sessions, and its PR rows (W106).
  const tabRows = useMemo(() => countRows(shownGroups), [shownGroups]);
  // W88's Not needed now marks, which W154's snoozes replaced: removed once, not carried over.
  useEffect(() => dropOldMarks(storage), [storage]);
  // Every root's rows that need you, a PR's included (W106): the page title's count.
  const attention = countNeeds(groups, work);
  // The proposals for new sessions that wait on you (W163), every root's for the title and the root
  // tabs, and the open tab's for Needs you, its cards and its count. Settled ones, started or dismissed, are the server's (W212).
  const dismissedSpinOffs = useDismissedSpinOffs(useContext(ApiContext));
  const spinOffs = useMemo(() => openSpinOffs(groups, dismissedSpinOffs.set), [groups, dismissedSpinOffs.set]);
  // The permission prompts you can answer here (W263). Their sessions' rows are in Needs you already, so they add to no count.
  const tabPrompts = useMemo(() => permissionPromptsOf(shownGroups), [shownGroups]);
  const tabSpinOffs = useMemo(() => openSpinOffs(shownGroups, dismissedSpinOffs.set), [shownGroups, dismissedSpinOffs.set]);
  // Start on a proposal, once the server has checked it: New session, filled in with it.
  const [spinOffStart, setSpinOffStart] = useState<StartingSpinOff>();
  // Start on a card or in a conversation: which of the four a `reports-back: yes` block comes to is fixed now, at the click.
  const startSpinOff = (checked: CheckedSpinOff) =>
    setSpinOffStart({ ...checked, ...(checked.reportsBack === true && checked.handoff !== true ? { workerKind: workerStartKind(leadStateOf(everyListedById.get(checked.sessionId)?.session)) } : {}) });
  // Clear and continue worked, from Needs you's card or the Conversation tab's: the job has its new session and
  // the prompt, so the proposal goes, as a started one does (W168, W217).
  const clearedSpinOff = (sessionId: string, key: string, from: string, started?: NewSessionStarted) => {
    dismissedSpinOffs.dismiss(sessionId, key);
    toasts.show({ tone: 'success', key: `cleared:${sessionId}`, message: started === undefined ? clearedText(from) : startedInFolderText(from, started) });
  };
  const selectedGroup = findGroup(groups, selection);
  // Groups hidden from the repo list, under these roots, whether or not they're in the snapshot (W35).
  // The repo list shows the open tab's.
  const hidden = useHiddenGroups(roots, storage);
  const shownHidden = tab === undefined ? hidden.groups : hidden.groups.filter((group) => group.root === tab);
  const selectedHidden = 'view' in selection ? undefined : hidden.find(selection.repo, selection.root);
  // The starred sessions' ids, every root's, whether or not they're in the snapshot (W53).
  const starred = useStarred(storage);
  // Pull requests lists every row with an open PR (W106); the group a selection names is one of these groups, PR rows and all.
  const scopeOf = (from: readonly ListGroup[]): WorkScope | undefined => (prsSelected ? { kind: 'prs' } : (scopeFor(from, selection, starred.set) as WorkScope | undefined));
  const scope = scopeOf(shownGroups);
  // The root tab's older PR rows (W106): only the Pull requests view lists them, with Show older on, and nothing counts them.
  const olderPrs = useMemo(() => olderPrRows(shownGroups, work, tab), [shownGroups, work, tab]);
  const listed = useMemo(() => {
    const base = scope ? listWork(shownGroups, scope, sort, grouped.home, work) : { current: [], finished: [], dismissed: [] };
    if (scope?.kind !== 'prs' || !showOlderPrs || olderPrs.length === 0) return base;
    return { current: [...base.current, ...olderPrs].sort(rowOrder('urgency', work)), finished: [], dismissed: base.dismissed };
  }, [shownGroups, scope?.kind, selectedGroup, sort, grouped.home, starred.set, work, showOlderPrs, olderPrs]);
  const [prFilter, setPrFilter] = useState('');
  // The Pull requests view's chips (W101): the page's, none on at each load, never stored, as the filter's text.
  const [prRelations, setPrRelations] = useState<ReadonlySet<PullRequestRelation>>(() => new Set());
  // The Pull requests view's text and chips, or the session list's filters (W106).
  const prFilters = useMemo<Filters>(() => ({ text: prFilter, chips: new Set() }), [prFilter]);
  const current = useMemo(
    () => (prsSelected ? filterRows(listed.current, prFilters, work).filter((row) => matchesRelations(row, prRelations, work)) : filterRows(listed.current, filters, work)),
    [listed, filters, prsSelected, prFilters, prRelations, work],
  );
  const filteredFinished = useMemo(() => filterRows(listed.finished, filters, work), [listed, filters, work]);
  // Leads and their workers (W218, leads.ts): each lead's workers indented under it, in a repo group
  // with those listed under other groups too, and a pointer where a worker's lead is listed elsewhere.
  const everyListedById = useMemo(() => new Map(listedOnce(groups, grouped.home).map((each) => [each.session.sessionId, each])), [groups, grouped.home]);
  // New session's Worker of (W261): the leads you set, as Report to… lists them.
  // Over every session, the older ended ones too, so Start a worker… on a lead Show older hides still has it (W261 review).
  const rolePicks = useMemo(() => leadPicks(listedOnce(groupedAll.groups, groupedAll.home)), [groupedAll]);
  /** A worker started from New session's Worker of or Start a worker…: the server links the job to the lead picked once a snapshot lists it. */
  const noteWorkerStarted = (session: StartedSession, leadId: string | undefined) => {
    if (!api || leadId === undefined) return;
    void workerStarted(api, leadId, session.shortId).then((error) => {
      if (error !== undefined) toasts.show({ tone: 'error', key: leadKey(leadId), message: error });
    });
  };
  const leadScope: LeadScope | undefined = prsSelected ? { kind: 'prs' } : scope === undefined ? undefined : scope.kind === 'group' ? { kind: 'group', group: scope.group } : { kind: scope.kind };
  const arranged = useMemo(
    () =>
      leadScope === undefined
        ? { current, finished: filteredFinished }
        : arrangeLeads({ current, finished: filteredFinished }, leadScope, {
            every: everyListedById,
            matches: (each) => filterRows([each], filters, work).length > 0,
            isCurrent: (each) => !isDone(each.session, work),
          }),
    // leadScope is rebuilt each render; its kind and group say all of it.
    [current, filteredFinished, leadScope?.kind, selectedGroup, everyListedById, filters, work],
  );
  const finished = arranged.finished;
  const leadsOpen = useLeadsOpen(storage);
  // The actions menu's Report to… and Start a worker… (W218): the session each is for, while its dialog is open.
  const [reportingTo, setReportingTo] = useState<SessionSummary>();
  const [workerFor, setWorkerFor] = useState<SessionSummary>();
  // The PR rows you dismissed, Not for me (W188), as the filters show them: the Dismissed section's.
  const dismissedRows = useMemo(
    () => (prsSelected ? filterRows(listed.dismissed, prFilters, work).filter((row) => matchesRelations(row, prRelations, work)) : filterRows(listed.dismissed, filters, work)),
    [listed, filters, prsSelected, prFilters, prRelations, work],
  );
  // The Dismissed section is collapsed at each load, as nothing in it needs you.
  const [dismissedOpen, setDismissedOpen] = useState(false);
  // The selection's ended sessions older than ENDED_SHOWN_DAYS (W67), as the filters show them, with
  // Show older on or off: how many its button says, and whether the selection has one at all. Never
  // one that owns an open PR, which isn't finished work (W106).
  const olderCount = useMemo(() => {
    if (!anyOlder || prsSelected) return 0;
    const every = tabGroups(groupedAll.groups, tab);
    const everyScope = scopeOf(every);
    if (!everyScope) return 0;
    const old = listWork(every, everyScope, sort, groupedAll.home, work).finished.filter(({ session }) => older(session));
    return filterRows(old, filters, work).length;
  }, [anyOlder, prsSelected, groupedAll, tab, selection, starred.set, sort, endedNow, filters, work, owners]);
  // Every session pitwall lists, the older ended ones too, each once: the session view shows one
  // wherever it's listed, so Hide older never says an open one is no longer listed.
  const everyListed = useMemo(() => (groupedAll === grouped ? everySession : sessionsIn(groupedAll.groups)), [groupedAll, grouped, everySession]);
  // What pitwall last knew of each session, for one that leaves the snapshot while it's open, or that
  // the back button returns to: the view keeps showing it, and says it's no longer listed.
  const known = useRef(new Map<string, SessionSummary>());
  useEffect(() => {
    for (const session of everyListed) known.current.set(session.sessionId, session);
  }, [everyListed]);
  const listedSession = (sessionId: string) => everyListed.find((session) => session.sessionId === sessionId);
  const listedOpen = openId === undefined ? undefined : listedSession(openId);
  const shownOpen = listedOpen ?? (openId === undefined ? undefined : known.current.get(openId));

  // The repo list's Pull requests item, once the server has sent a list, unless pull requests are
  // off: the open tab's rows with an open PR, and those that need you through one (W106).
  const tabPrCounts = useMemo(() => prRowCounts(shownGroups, work), [shownGroups, work]);
  const repoListPrs =
    prList === undefined || prsOff(prList)
      ? undefined
      : { attention: tabPrCounts.attention, count: prList.fetchedAt === undefined || tabPrCounts.count === 0 ? undefined : tabPrCounts.count };
  const prRefresh = usePrRefresh(toasts.show);
  // What the page last knew of each PR, for one that leaves the list while it's open, merged or closed.
  const knownPrs = useRef(new Map<string, PullRequestSummary>());
  useEffect(() => {
    for (const pr of allPrs) knownPrs.current.set(prKey(pr), pr);
  }, [allPrs]);
  const listedPr = prOpen === undefined ? undefined : allPrs.find((pr) => prKey(pr) === prOpen);
  const shownPr = listedPr ?? (prOpen === undefined ? undefined : knownPrs.current.get(prOpen));
  const prState = prListState(prList);
  // Why an open PR the latest list doesn't have shows what it showed last: gone only from a list
  // fetched since, never from the empty list a restart's poller sends before its first fetch.
  const prMissing: PrMissing | undefined =
    listedPr !== undefined ? undefined : prState.kind === 'list' ? 'gone' : prState.kind === 'off' ? 'off' : prState.kind === 'failed' ? 'failed' : undefined;
  // Pull requests off, as after a restart with --no-prs, with Pull requests selected, as a stored
  // selection from an earlier run can have it: the repo list has no item to show it selected, so
  // All sessions in the same root tab takes its place, replacing the history entry. A ?pr= stays,
  // and its view says pull requests are off.
  const prsOffNow = prState.kind === 'off';
  useEffect(() => {
    if (!prsSelected || !prsOffNow) return;
    const instead = viewIn('all', tab);
    const { pathname, search, hash } = navigation.location;
    navigation.history.replaceState(navigation.history.state, '', `${pathname}${withSelection(search, instead)}${hash}`);
    writeStoredSelection(instead, storage);
    followSelection();
  }, [prsSelected, prsOffNow, tab, navigation, storage, followSelection]);
  // Pull requests before the first fetch: the list's skeletons after --pw-delay-spinner.
  const prsWaiting = useWaiting(app, prsSelected && prState.kind === 'loading');
  // A ?pr= before the list says what it is: the view's skeletons after --pw-delay-spinner.
  const prWaiting = useWaiting(app, prOpen !== undefined && shownPr === undefined && prState.kind === 'loading');

  // Each root tab's place, its selection and its open session, as it was last left (W38). The open
  // tab's is the URL's; the others' are kept here for switching back, and their open session views
  // stay mounted, hidden.
  // The supervisor's panel isn't a tab's: it's over the page, and stays as the tab changes (W177).
  const [places, setPlaces] = useState<ReadonlyMap<string, { selection: Selection; session: string | undefined; pr?: string | undefined }>>(() => new Map());
  useEffect(() => {
    if (tab === undefined) return;
    setPlaces((current) => {
      const was = current.get(tab);
      if (was && was.session === openId && was.pr === prOpen && sameSelection(was.selection, selection)) return current;
      return new Map(current).set(tab, { selection, session: openId, pr: prOpen });
    });
  }, [tab, selection, openId, prOpen]);
  /** Closes a tab's open session while that tab isn't open, as a Remove that finished there does. */
  const closeIn = useCallback((root: string) => {
    setPlaces((current) => {
      const was = current.get(root);
      return was && was.session !== undefined ? new Map(current).set(root, { ...was, session: undefined }) : current;
    });
  }, []);
  // Below 1,200 px the open session's view covers the session list, and below 1,000 px part of the
  // repo list beside it too (3: Session view). What it covers is inert while it's open, so nothing
  // hidden takes focus or a click. The header stays usable above it, and j and k still change the session.
  const overlaid = layout !== 'three-columns' && (openId !== undefined || prOpen !== undefined || supervisorOpen);
  const reposCovered = overlaid && overlayCoversRepos;
  // Below 1,200 px the supervisor's panel lies over the session's or PR's view over the list, as wide
  // as it, which is inert under it while it's open (W177). From 1,200 px the view beside it stays usable.
  const viewCovered = layout !== 'three-columns' && supervisorOpen;
  // From 1,200 px the supervisor's panel is a column of its own, which pushes the others left rather
  // than covering them (W187). Below 1,520 px that would leave the session view under its 560 px, so
  // the repo list folds into the header's Repos drawer, its form below 900 px, while the panel is open.
  const panelColumn = layout === 'three-columns' && supervisorOpen;
  const reposFolded = panelColumn && panelFoldsRepos;
  const reposInDrawer = layout === 'drawer' || reposFolded;
  // The session pane filling the window (W224), in three columns only: the repo list and the session list
  // each collapse to a rail, one that opens that column again on its own. The repo list has no rail while
  // W187 has folded it into the drawer; its drawer button is how it opens then.
  const listRail = layout === 'three-columns' && paneFill.collapsed.list;
  const reposRail = layout === 'three-columns' && !reposInDrawer && paneFill.collapsed.repos;
  const paneFillControl = layout === 'three-columns' ? { filled: paneFill.filled, onToggle: paneFill.toggle } : undefined;
  /** Whether closing what lies over the list would lose a draft: the open session's, or the supervisor panel's. */
  const overlayHolds = () => overlaid && (hasDraft() || (supervisorOpen && hasDraft(SUPERVISOR_DRAFT_ID)));
  // The New session dialog, and the session it started, selected once it's listed (W63). Opened in
  // the repo or directory selected in the repo list, or with none chosen from a view, never the open
  // session's (W147, D27), taken as it opens.
  const [newSession, setNewSession] = useState<{ cwd: string | undefined }>();
  const openNewSessionDialog = () => setNewSession({ cwd: snapshot ? newSessionDirectory(selection, snapshot.roots, tab) : undefined });
  // New session for a PR (W107): for a cloned repo, the dialog prefilled in its directory; for one
  // that isn't, Clone and start's confirmation first, then the dialog in the new clone.
  const [prStart, setPrStart] = useState<PrStart>();
  const startPr = useCallback((pr: PullRequestSummary) => {
    if (pr.place?.kind === 'cloned') setPrStart({ pr, step: 'new', cwd: pr.place.key });
    else if (pr.place?.kind === 'not-cloned') setPrStart({ pr, step: 'clone' });
  }, []);
  // Which open session views have a question open, a Stop or Remove confirmation or the terminal's
  // restart prompt: a started session doesn't replace them (W63). By session, as drafts are.
  const prompts = useRef(new Map<string, boolean>());
  /**
   * Whether showing a started session in this session's place would take over what you're in the
   * middle of (W63): what holding() keeps, a draft or a running Stop or Remove, or a question open in
   * its view.
   */
  const keepsPlace = (sessionId: string | undefined) => sessionId !== undefined && (holding(sessionId) || (prompts.current.get(sessionId) ?? false));
  /** Typing in the columns, where single-key shortcuts are off: the filter, the message box, the terminal. Not in a dialog, which a switch leaves alone. */
  const typingHere = () => {
    const active = document.activeElement;
    return active instanceof Element && isTyping(active) && active.closest('.columns') !== null && app.current?.contains(active) === true;
  };
  /**
   * Shows a session New session started (W63): its root tab; its group, the one the repo list lists
   * it under in the viewer's Group sessions by, which is its home group (groupBy.ts), as a ?session=
   * link selects it too; and its view, which its row marks as open. One history entry, pushed, as
   * opening a row pushes one, so the back button goes back to where you were. Its terminal takes no
   * focus (W57): nothing in the page asked for it.
   *
   * Focus, with `kept`: it stays where it is, as when a view opens from the URL, unless the switch took
   * away or hid what had it, as a row that's no longer listed, or it was on the page, as after the
   * no-sessions empty state's New session: then the view's heading takes it. With `heading`, from the
   * toast's Open, which goes with its toast, the heading takes it, as from a row (6.1, item 8).
   */
  const showStarted = (session: SessionSummary, focus: 'kept' | 'heading') => {
    const home = grouped.home.get(session.sessionId);
    const next = home ? groupSelection(home, roots) : selection;
    const active = document.activeElement;
    const unless = focus === 'kept' && active instanceof Element && active !== document.body && active !== document.documentElement ? active : undefined;
    focusView.current = unless === undefined ? { id: session.sessionId, on: 'heading' } : { id: session.sessionId, on: 'heading', unless };
    const { pathname, search, hash } = navigation.location;
    navigation.history.pushState(navigation.history.state, '', `${pathname}${withSession(withSelection(search, next), session.sessionId)}${hash}`);
    writeStoredSelection(next, storage);
    followSelection();
    opened.follow();
  };
  // The toast's Open, whenever it's used: the session as it's listed then, or its view alone once it isn't.
  const listedToast = useRef<{ sessionId: string; key: string } | undefined>(undefined);
  const openListed = useRef<(sessionId: string) => void>(() => {});
  openListed.current = (sessionId) => {
    listedToast.current = undefined;
    const listed = listedSession(sessionId);
    if (listed) {
      showStarted(listed, 'heading');
      return;
    }
    focusView.current = { id: sessionId, on: 'heading' };
    opened.open(sessionId);
  };
  // Once it's listed: shown, unless that would take over the view open here, typing in the columns,
  // or the view open in its root tab, which it would replace. Then the toast that said it started
  // says it's listed, with Open.
  const openStarted = (session: SessionSummary) => {
    // The root of the group it's listed under: a session just started has worked in no repo yet, so where it started.
    const root = grouped.home.get(session.sessionId)?.root;
    const there = tab !== undefined && root !== undefined && root !== tab ? places.get(root)?.session : undefined;
    // Below 1,200 px the supervisor's panel would cover it (W177): the toast says it's there instead.
    const supervisorKept = supervisorOpen && layout !== 'three-columns';
    if (!keepsPlace(openId) && !supervisorKept && !typingHere() && !keepsPlace(there)) {
      showStarted(session, 'kept');
      return;
    }
    const key = startedKey(session.shortId ?? session.sessionId);
    listedToast.current = { sessionId: session.sessionId, key };
    toasts.show({ tone: 'info', key, message: listedText(session.name), action: { label: OPEN_LISTED, onAction: () => openListed.current(session.sessionId) } });
  };
  const started = useOpenWhenListed(everySession, openStarted);
  // Opened some other way, from its row say, the toast's Open has nothing left to do, so it goes.
  useEffect(() => {
    const shown = listedToast.current;
    if (shown === undefined || shown.sessionId !== openId) return;
    listedToast.current = undefined;
    toasts.dismiss(shown.key);
  }, [openId]);

  // The view's heading, which takes focus when a session is opened from a row or the view's header;
  // or its conversation, when `j` or `k` was pressed there, so ↑ and ↓ go on scrolling it. A view that
  // opened on its Terminal tab (W54) has its conversation hidden, so its heading takes focus instead.
  const viewHeading = useRef<HTMLHeadingElement>(null);
  // `unless`: what had focus as a started session was shown (W63), which keeps it while it's still in sight.
  const focusView = useRef<{ id: string; on: 'heading' | 'conversation'; unless?: Element } | undefined>(undefined);
  useEffect(() => {
    const target = focusView.current;
    if (target === undefined || target.id !== openId) return;
    focusView.current = undefined;
    const { unless } = target;
    if (unless !== undefined && unless.isConnected && unless.closest('[hidden], [inert]') === null) return;
    // The shown view's, not one kept hidden for another root tab (W38).
    const conversation =
      target.on === 'conversation' ? app.current?.querySelector<HTMLElement>('section.session-view:not([hidden]) .session-view-body[role="tabpanel"]:not([hidden])') : undefined;
    (conversation ?? viewHeading.current)?.focus();
  });

  // The open view follows a /clear (W230): once the session it shows is no longer listed, or a ?session= names one that isn't,
  // and a session pitwall lists replaces it (lineage.replaces: its chain along links pitwall saw happen, one successor each),
  // it moves to that session, replacing the history entry so a reload and the back button stay on the live one. The tab it was
  // on carries over where the new session has it, and focus stays in the view if it was there.
  const viewTabs = useRef(new Map<string, SessionTab>());
  const [followedTo, setFollowedTo] = useState<{ sessionId: string; from: string; at: string; how: 'clear' | 'continue'; tab: SessionTab | undefined; resumed: boolean }>();
  // A Resume in background press in a view, kept here since the view goes with a follow (W230's Resume case): a stopped,
  // cleared job W245 couldn't list under its latest id wakes under that id, so the view follows, and the press, which
  // would have opened the Terminal tab in the old view, opens it in the new one. Cleared when the press ends in the view.
  const resumePress = useRef<{ sessionId: string; atMs: number } | undefined>(undefined);
  const onResumePress = useCallback((sessionId: string, pressed: boolean) => {
    if (pressed) resumePress.current = { sessionId, atMs: Date.now() };
    else if (resumePress.current?.sessionId === sessionId) resumePress.current = undefined;
  }, []);
  useEffect(() => {
    if (!snapshot || openId === undefined || listedOpen !== undefined) return;
    // More than one listed session can name the id (the server asks each of them): the one that carried on newest wins,
    // not the first in the list (the review's M1, in depth).
    let target: SessionSummary | undefined;
    let hop: { at: string; how: 'clear' | 'continue' } | undefined;
    for (const session of everyListed) {
      const replaces = session.lineage?.replaces;
      const found = Array.isArray(replaces) ? replaces.find((each) => each.sessionId === openId) : undefined;
      if (found !== undefined && (hop === undefined || Date.parse(found.at) > Date.parse(hop.at))) {
        target = session;
        hop = found;
      }
    }
    if (target === undefined || hop === undefined) return;
    const active = document.activeElement;
    const inView = active instanceof Element && active.closest('section.session-view') !== null;
    if (inView) focusView.current = { id: target.sessionId, on: active.closest('.session-view-body') !== null ? 'conversation' : 'heading' };
    const press = resumePress.current;
    // After a Resume press the followed view opens on the tab View preferences picks, as the press itself would (W67, W54):
    // no carried tab, since the old view was dormant on Conversation (the re-review's M1).
    const resumed = press?.sessionId === openId && Date.now() - press.atMs <= RESUME_FOLLOW_MS;
    if (press?.sessionId === openId) resumePress.current = undefined;
    setFollowedTo({ sessionId: target.sessionId, from: openId, at: hop.at, how: hop.how, tab: resumed ? undefined : viewTabs.current.get(openId), resumed });
    opened.open(target.sessionId, 'replace');
  }, [snapshot, openId, listedOpen, everyListed, opened.open]);
  // The note and the carried tab belong to the move, not to the session: once the view is on neither the old id nor the new
  // one, reopening the new session later shows neither (the review's L1).
  useEffect(() => {
    if (followedTo !== undefined && openId !== followedTo.sessionId && openId !== followedTo.from) setFollowedTo(undefined);
  }, [openId, followedTo]);
  const onViewTab = useCallback((sessionId: string, tab: SessionTab) => viewTabs.current.set(sessionId, tab), []);

  // The session the last step, by `j`, `k`, ↑ or ↓, moved the open view to (W54): its view waits
  // before its terminal attaches, and its terminal takes no focus. Any other way of opening one,
  // a click, Enter, the URL or the back button, isn't a step.
  const stepped = useRef<string | undefined>(undefined);
  const stepTo = (sessionId: string) => {
    stepped.current = sessionId;
    opened.open(sessionId, 'replace');
  };
  useEffect(() => {
    if (stepped.current !== openId) stepped.current = undefined;
  }, [openId]);

  // Focus in what the view has just covered, as when the back button opens it or the window narrows
  // past 1,200 px, would be lost as that goes inert: it moves to the view's heading instead. Before
  // the browser's own fix-up, which would put it on the page.
  // Below 1,200 px the supervisor's panel covers the view too (W177): its heading takes focus then.
  useLayoutEffect(() => {
    if (!overlaid) return;
    const active = document.activeElement;
    const covered =
      active instanceof Element &&
      (active.closest('.session-list') !== null || (reposCovered && active.closest('.columns > .repo-list') !== null) || (viewCovered && active.closest('.pane-views') !== null));
    if (covered && app.current?.contains(active)) (supervisorOpen ? supervisorHeading : viewHeading).current?.focus();
  }, [overlaid, reposCovered, viewCovered, supervisorOpen]);

  /**
   * The session list's heading, where focus goes when what had it goes away (a dismissed toast, the
   * drawer closing), or the view's heading while the view covers the list.
   */
  const focusList = () => (overlaid ? (supervisorOpen ? supervisorHeading : viewHeading).current : listHeading.current)?.focus();

  /**
   * The list's row buttons, a session's name or a PR row's title (W106), in the order shown, without
   * those in a collapsed Finished section.
   */
  /** Where focus goes in the session list: its heading, or its rail's button while it's collapsed (W224). */
  const listFocusTarget = (): HTMLElement | null | undefined =>
    listRail ? app.current?.querySelector<HTMLElement>('.pane-rail [data-open-rail="list"]') : listHeading.current;

  const rowButtons = useCallback(
    () => [...(app.current?.querySelectorAll<HTMLElement>('.session-list [data-open-session], .session-list [data-open-pr]') ?? [])].filter((button) => !button.closest('[hidden]')),
    [],
  );
  /** The row a button opens, as rowKey() names it: a session's id, or `pr:` and a PR's key. */
  const rowIdOf = (button: HTMLElement | undefined): string | undefined =>
    button === undefined ? undefined : (button.dataset.openSession ?? (button.dataset.openPr === undefined ? undefined : prRowKey(button.dataset.openPr)));
  const rowButton = (sessionId: string) => rowButtons().find((button) => button.dataset.openSession === sessionId);
  const prRowButton = (key: string) => rowButtons().find((button) => button.dataset.openPr === key);
  /** The row whose view is open: its session's, or its PR's. */
  const openRow = openId ?? (prOpen === undefined ? undefined : prRowKey(prOpen));
  /** The row `by` rows from `id`'s in the list as shown, stopping at either end. */
  const rowFrom = (id: string, by: 1 | -1) => {
    const buttons = rowButtons();
    const at = buttons.findIndex((button) => rowIdOf(button) === id);
    return at < 0 ? undefined : buttons[at + by];
  };
  /**
   * Shows a row in the third column, replacing the history entry, as a step does: a session's view,
   * or a PR's (W106). With `focus`, its heading takes focus, or for a session the conversation.
   */
  const showRow = (id: string, focus?: 'heading' | 'conversation') => {
    if (id.startsWith('pr:')) {
      const key = id.slice('pr:'.length);
      if (focus) focusPrView.current = key;
      showPr(key, 'replace');
      return;
    }
    if (focus) focusView.current = { id, on: focus };
    stepTo(id);
  };

  // The click or Enter on a row that opened the open session's view (W57, focusGesture.ts): a terminal
  // it opens on may take focus as it attaches, once, soon after. Any other way of opening a view, the
  // URL, a reload, back or forward, a root tab, a started session or a step, gives none, so its
  // terminal leaves focus where it is. It goes once another session is open, so back to this one
  // later gives none either.
  const opener = useRef<{ sessionId: string; gesture: FocusGesture } | undefined>(undefined);
  useEffect(() => {
    if (opener.current?.sessionId !== openId) opener.current = undefined;
  }, [openId]);

  // From a row, by a click or Enter: the view's heading takes focus (6.1, item 8).
  const openSession = useCallback(
    (sessionId: string) => {
      if (sessionId === openId) {
        viewHeading.current?.focus();
        return;
      }
      opener.current = { sessionId, gesture: focusGesture(rowButton(sessionId)) };
      focusView.current = { id: sessionId, on: 'heading' };
      opened.open(sessionId, 'push');
    },
    [openId, opened.open],
  );

  // A worker's "reported 10:42" on its row (W218 piece 2): opens it, on its Conversation tab. Each click a new number.
  const [conversationAsk, setConversationAsk] = useState<{ sessionId: string; n: number }>();
  useEffect(() => {
    if (conversationAsk !== undefined && openId !== conversationAsk.sessionId) setConversationAsk(undefined);
  }, [openId, conversationAsk]);
  const openConversation = useCallback(
    (sessionId: string) => {
      setConversationAsk((current) => ({ sessionId, n: (current?.n ?? 0) + 1 }));
      openSession(sessionId);
    },
    [openSession],
  );
  const listLeads = useMemo(() => ({ ...leadsOpen, onReported: openConversation }), [leadsOpen, openConversation]);

  // ↑ and ↓ on a row's name or a PR row's title: focus moves to the next or previous row, and stays in
  // the list. With a view open, it shows that row too, replacing the history entry. Nothing while the
  // message box has a draft, which changing session would lose, or while a Stop or Remove runs, as `j`
  // and `k` do (6.2).
  const stepFromRow = (id: string, by: 1 | -1) => {
    if (openId !== undefined && holding()) return;
    const next = rowFrom(id, by);
    const nextId = rowIdOf(next);
    if (!next || nextId === undefined) return;
    next.focus();
    if (openRow !== undefined) showRow(nextId);
  };

  // ↑ and ↓ in a view's header, a session's or a PR's: the next or previous row, with focus on its
  // view's heading. Nothing while the message box has a draft or a Stop or Remove runs, as on a row.
  const stepFromView = (by: 1 | -1) => {
    if (openRow === undefined || holding()) return;
    const next = rowFrom(openRow, by);
    const nextId = rowIdOf(next);
    if (!next || nextId === undefined) return;
    next.scrollIntoView?.({ block: 'nearest' });
    showRow(nextId, 'heading');
  };

  // `j` and `k`: the next or previous row in the list as shown, a session's or a PR's, from the
  // focused row, or else the open one, or else the first row. With no view open, focus moves to that
  // row. With one open, it shows that row too: focus stays in the list if it was there, stays in the
  // conversation if it was there and the next is a session, and otherwise goes to the view's heading,
  // as ↑ and ↓ in its header do.
  const stepByKey = (root: HTMLElement, by: 1 | -1): boolean => {
    const buttons = rowButtons();
    const active = document.activeElement;
    // A row's name button, its star toggle (W53), or its snooze menu or toggle (W154).
    const toggleOf = active instanceof HTMLElement ? (active.dataset.starSession ?? active.dataset.snoozeSession) : undefined;
    const onRow =
      active instanceof HTMLElement && active.closest('.session-list') !== null
        ? buttons.includes(active)
          ? rowIdOf(active)
          : rowIdOf(buttons.find((button) => toggleOf !== undefined && button.dataset.openSession === toggleOf))
        : undefined;
    const from = onRow ?? openRow;
    const at = from === undefined ? -1 : buttons.findIndex((button) => rowIdOf(button) === from);
    // A row open that the list doesn't show, filtered out or in a collapsed Finished section, has no next.
    if (from !== undefined && at < 0) return false;
    const next = from === undefined ? buttons[0] : buttons[at + by];
    const id = rowIdOf(next);
    if (!next || id === undefined) return false;
    if (openRow === undefined) {
      // A collapsed session list's rows can't take focus (W224): the key isn't one, so it isn't swallowed.
      if (listRail) return false;
      closeMenus(root);
      next.focus();
      return true;
    }
    if (holding()) return false;
    const inList = active instanceof Element && active.closest('.session-list') !== null;
    const inConversation = active instanceof Element && active.closest('.session-view-body') !== null;
    closeMenus(root);
    if (inList) {
      next.focus();
      showRow(id);
    } else {
      next.scrollIntoView?.({ block: 'nearest' });
      showRow(id, inConversation ? 'conversation' : 'heading');
    }
    return true;
  };

  // Closing with Close, Back or Escape gives focus back to the session's row (6.1, item 8).
  const returnFocus = useRef<string | undefined>(undefined);
  // Where focus goes once the view over the list has closed, in place of the session's row: the filter
  // field after `/`, or the relay alert after Details, which the view covered until then.
  const focusAfterClose = useRef<(() => void) | undefined>(undefined);
  const closeSession = useCallback(() => {
    returnFocus.current = openId;
    opened.close();
  }, [openId, opened.close]);

  const previousOpen = useRef(openId);
  // The root tab the previous render showed: a session that goes with its tab hasn't been closed.
  const previousTab = useRef(tab);
  useEffect(() => {
    const was = previousOpen.current;
    previousOpen.current = openId;
    const switched = previousTab.current !== tab;
    previousTab.current = tab;
    // A PR's view that took its place isn't a close: it has focus of its own to give (W95). Nor is
    // one the back button closed under the supervisor's panel, below 1,200 px, which keeps focus (W177).
    if (was === undefined || openId !== undefined || prOpen !== undefined || viewCovered || switched) return;
    const asked = returnFocus.current === was;
    returnFocus.current = undefined;
    const instead = focusAfterClose.current;
    focusAfterClose.current = undefined;
    if (instead) {
      // After the commit that closed it, so what the view covered is no longer inert.
      instead();
      return;
    }
    // The back button closed it: focus goes to the row only if it was inside the view, and so is lost now.
    const active = document.activeElement;
    if (!asked && active !== null && active !== document.body) return;
    // With the session list collapsed (W224) its rows can't take focus, so its rail's button does.
    const restore = () => (listRail ? listFocusTarget() : (rowButton(was) ?? listHeading.current))?.focus();
    if (layout === 'three-columns') {
      restore();
      return;
    }
    // Over the list, wait a frame, so the row is there to take it.
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [openId, layout, tab, prOpen, viewCovered]);

  // The PR view (W95): opened from a row, a session's link, or a step, its heading takes focus, as the
  // session view's does. Closed with Close, Back or Escape, focus goes back to the PR's row, or the
  // list's heading when the list doesn't show it.
  const focusPrView = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = focusPrView.current;
    if (key === undefined || key !== prOpen) return;
    focusPrView.current = undefined;
    viewHeading.current?.focus();
  });
  /** Opens a PR's view in the third column, in place of an open session's, so ?session= follows. */
  const showPr = (key: string, mode: 'push' | 'replace') => {
    prUrl.open(key, mode);
    followSession();
  };
  // From its row, or a session's link: the view's heading takes focus.
  const openPrView = (key: string) => {
    if (key === prOpen) {
      viewHeading.current?.focus();
      return;
    }
    focusPrView.current = key;
    showPr(key, 'push');
  };
  const returnPrFocus = useRef<string | undefined>(undefined);
  const closePr = () => {
    returnPrFocus.current = prOpen;
    prUrl.close();
  };
  /**
   * Closes everything over the list, below 1,200 px: the session's or PR's view and the supervisor's
   * panel (W177), in one pushed entry, as `/` and the relay alert's Details need the list itself.
   */
  const closeOverlays = () => {
    const { pathname, search, hash } = navigation.location;
    const next = withSupervisor(withPr(withSession(search, undefined), undefined), false);
    if (next === search) return;
    navigation.history.pushState(navigation.history.state, '', `${pathname}${next}${hash}`);
    opened.follow();
  };
  const previousPr = useRef(prOpen);
  const previousPrTab = useRef(tab);
  useEffect(() => {
    const was = previousPr.current;
    previousPr.current = prOpen;
    const switched = previousPrTab.current !== tab;
    previousPrTab.current = tab;
    // A session's view that took its place isn't a close either, nor one under the supervisor's panel (W177).
    if (was === undefined || prOpen !== undefined || openId !== undefined || viewCovered || switched) return;
    const asked = returnPrFocus.current === was;
    returnPrFocus.current = undefined;
    const instead = focusAfterClose.current;
    focusAfterClose.current = undefined;
    if (instead) {
      instead();
      return;
    }
    const active = document.activeElement;
    if (!asked && active !== null && active !== document.body) return;
    const restore = () => (listRail ? listFocusTarget() : (prRowButton(was) ?? listHeading.current))?.focus();
    if (layout === 'three-columns') {
      restore();
      return;
    }
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [prOpen, openId, layout, tab, viewCovered]);

  // The supervisor's panel (W114, W177): opened from the header's Supervisor button (W182), the app
  // strip's Open or Needs you's notice, its heading takes focus. Closed with Close, Back, Escape or the
  // button again, focus goes back to what opened it, or, when that's gone or covered, to the button,
  // or the heading of the view or list in sight.
  const supervisorHeading = useRef<HTMLHeadingElement>(null);
  const focusSupervisorView = useRef(false);
  const supervisorOpener = useRef<HTMLElement | undefined>(undefined);
  /** The header's Supervisor button (W182), which takes focus back when the panel closes. */
  const supervisorButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!focusSupervisorView.current || !supervisorOpen) return;
    focusSupervisorView.current = false;
    supervisorHeading.current?.focus();
  });
  /** Opens the supervisor's panel over the page, beside the open view, which stays: one pushed entry. */
  const openSupervisor = () => {
    if (supervisorOpen) {
      supervisorHeading.current?.focus();
      return;
    }
    const active = document.activeElement;
    supervisorOpener.current = active instanceof HTMLElement && active !== document.body ? active : undefined;
    focusSupervisorView.current = true;
    supervisorUrl.show('push');
  };
  // Ask the supervisor (W178), from a session's or PR's view: the panel opens and its box takes the question once.
  const [ask, setAsk] = useState<AskSeed>();
  const askCount = useRef(0);
  const askSupervisor = (text: string) => {
    askCount.current += 1;
    setAsk({ text, at: askCount.current });
    openSupervisor();
    // The box takes focus (SupervisorBox's ask), not the heading.
    focusSupervisorView.current = false;
  };
  const returnSupervisorFocus = useRef(false);
  const closeSupervisor = () => {
    returnSupervisorFocus.current = true;
    setAsk(undefined);
    supervisorUrl.close();
  };
  /** The header's button (W182): opens the panel, or closes it while it's open, focus staying on the button. */
  const toggleSupervisor = () => {
    if (!supervisorOpen) {
      openSupervisor();
      return;
    }
    supervisorOpener.current = supervisorButton.current ?? undefined;
    closeSupervisor();
  };
  const previousSupervisor = useRef(supervisorOpen);
  useEffect(() => {
    const was = previousSupervisor.current;
    previousSupervisor.current = supervisorOpen;
    if (!was || supervisorOpen) return;
    const asked = returnSupervisorFocus.current;
    returnSupervisorFocus.current = false;
    const opener = supervisorOpener.current;
    supervisorOpener.current = undefined;
    const instead = focusAfterClose.current;
    focusAfterClose.current = undefined;
    if (instead) {
      instead();
      return;
    }
    const active = document.activeElement;
    if (!asked && active !== null && active !== document.body) return;
    const usable = (element: HTMLElement | null | undefined) => (element && element.isConnected && element.closest('[hidden], [inert]') === null ? element : undefined);
    const restore = () =>
      (
        usable(opener) ??
        usable(supervisorButton.current) ??
        (overlaid ? viewHeading.current : listFocusTarget())
      )?.focus();
    if (layout === 'three-columns') {
      restore();
      return;
    }
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [supervisorOpen, overlaid, layout]);

  // A session from the PR view's Sessions or the supervisor's Sent and started: its view takes the
  // PR's place, or opens beside the supervisor's panel (W177), with focus on its heading. No focus gesture (W57): its terminal, if
  // it opens on one, leaves focus where it is. Its root tab and a group that lists it come with it, in
  // the one pushed entry, unless the selection already lists it (W144, selectionShowing(); Starred
  // and Needs you only if they do, W148); one no group lists yet opens alone.
  const openSessionFromPr = (sessionId: string, closePanel = false) => {
    focusView.current = { id: sessionId, on: 'heading' };
    // Starred or Needs you gives way when it doesn't list the session (W148), whatever the filters
    // and Show older show: so every session, as olderCount reads them.
    const every = tabGroups(groupedAll.groups, tab);
    const everyScope = scopeOf(every);
    const inView = everyScope ? listWork(every, everyScope, sort, groupedAll.home, work) : { current: [], finished: [], dismissed: [] };
    const viewLists = [...inView.current, ...inView.finished].some((row) => !isPrRow(row) && row.session.sessionId === sessionId);
    const next = snapshot ? selectionShowing({ roots, groups: groupedAll.groups }, selection, tab, sessionId, groupedAll.home, viewLists) : undefined;
    if (next === undefined && !closePanel) {
      opened.open(sessionId, 'push');
      return;
    }
    const { pathname, search, hash } = navigation.location;
    const placed = withSession(next === undefined ? search : withSelection(search, next), sessionId);
    navigation.history.pushState(navigation.history.state, '', `${pathname}${closePanel ? withSupervisor(placed, false) : placed}${hash}`);
    if (next !== undefined) {
      writeStoredSelection(next, storage);
      followSelection();
    }
    opened.follow();
  };
  // From the supervisor's panel (W124, W125): below 1,200 px the panel would cover the view it opens,
  // so it closes, in the same pushed entry; from 1,200 px it stays open beside it (W177).
  const openSessionFromSupervisor = (sessionId: string) => openSessionFromPr(sessionId, layout !== 'three-columns');
  const openPrFromSupervisor = (key: string) => {
    if (layout === 'three-columns') {
      openPrView(key);
      return;
    }
    focusPrView.current = key;
    const { pathname, search, hash } = navigation.location;
    navigation.history.pushState(navigation.history.state, '', `${pathname}${withSupervisor(withPr(search, key), false)}${hash}`);
    opened.follow();
  };
  // Show older for PRs: the same button with its other name keeps focus, or the list's heading once it's gone.
  const focusOlderPrs = useRef(false);
  const toggleOlderPrs = () => {
    setShowOlderPrs((shown) => !shown);
    focusOlderPrs.current = true;
  };
  useEffect(() => {
    if (!focusOlderPrs.current) return;
    focusOlderPrs.current = false;
    (app.current?.querySelector<HTMLElement>('.session-list [data-older-prs-toggle]') ?? listHeading.current)?.focus();
  });

  // The count is every root's, each session once, so what needs you under a tab that isn't open shows
  // in the browser's tab too; with root tabs, the open one's root follows the name (W38).
  // The supervisor's drafts count too (W114): each waits on you. So does each proposal (W163), but a
  // session already counted as a row needing you counts once.
  const titleCount = attention + approvals + spinOffCount(spinOffs, work);
  useEffect(() => {
    document.title = `${titleCount > 0 ? `(${titleCount}) ` : ''}pitwall${tab === undefined ? '' : ` · ${plainText(shortenHome(tab))}`}`;
    return () => {
      document.title = 'pitwall';
    };
  }, [titleCount, tab]);

  // The open root tab is remembered for a URL with no selection, as the one the CLI opens (W38).
  useEffect(() => {
    if (tab !== undefined) writeStoredTab(tab, storage);
  }, [tab, storage]);

  // Switching root tabs: one history entry with the tab's own place, its selection and open session,
  // or All sessions the first time. Focus stays on the tab (W38).
  const tabsId = useId();
  const tabId = (root: string) => `${tabsId}-tab-${roots.indexOf(root)}`;
  const panelId = `${tabsId}-panel`;
  const switchTab = (root: string) => {
    if (tab === undefined || root === tab || !roots.includes(root)) return;
    const place = places.get(root) ?? { selection: viewIn('all', root), session: undefined, pr: undefined };
    const { pathname, search, hash } = navigation.location;
    // The supervisor's panel, open or not, stays as it is (W177).
    const placed = supervisorLast(withPr(withSession(withSelection(search, place.selection), place.session), place.pr));
    navigation.history.pushState(navigation.history.state, '', `${pathname}${placed}${hash}`);
    writeStoredSelection(place.selection, storage);
    followSelection();
    opened.follow();
  };
  // The back button can switch tabs too. Focus in what that hid, the last tab's session view, or
  // dropped to the page, goes to the open tab, before the browser would leave it on the page.
  const shownTab = useRef(tab);
  useLayoutEffect(() => {
    const was = shownTab.current;
    shownTab.current = tab;
    if (was === undefined || tab === undefined || was === tab) return;
    const active = document.activeElement;
    const lost = active === null || active === document.body || !active.isConnected || active.closest('[hidden]') !== null;
    if (lost) focusQuietly(app.current?.querySelector<HTMLElement>('.root-tab[aria-selected="true"]'));
  }, [tab]);

  // The drawer only exists below the sidebar breakpoint, or while the supervisor's column folds the
  // repo list into it (W187): widening the window, or closing the panel, closes it.
  useEffect(() => {
    if (!reposInDrawer) setDrawerOpen(false);
  }, [reposInDrawer]);
  // Focus in the repo list as the supervisor's column folds it away, as when the back button opens the
  // panel, would be lost with it: it moves to the panel's heading, as focus in what the panel covers
  // does below 1,200 px. Tracked as it moves, since the list has gone by the time this runs.
  const focusInRepos = useRef(false);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      focusInRepos.current = event.target instanceof Element && event.target.closest('.columns > .repo-list') !== null;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  useLayoutEffect(() => {
    if (!reposFolded || !focusInRepos.current) return;
    focusInRepos.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body || !active.isConnected) supervisorHeading.current?.focus();
  }, [reposFolded]);

  // Opening a collapsed column from its rail, or by `/` for the session list (W224): the rail's button goes
  // with it, so focus moves into the column once it's back, to its filter field after `/`, else its first stop.
  const focusAfterOpen = useRef<'repos' | 'list' | undefined>(undefined);
  const filterAfterOpen = useRef(false);
  const openColumn = (column: 'repos' | 'list') => {
    focusAfterOpen.current = column;
    paneFill.open(column);
  };
  useEffect(() => {
    const column = focusAfterOpen.current;
    if (column === undefined || (column === 'list' ? listRail : reposRail)) return;
    focusAfterOpen.current = undefined;
    if (column === 'list') {
      const field = filterField.current;
      if (filterAfterOpen.current && field) field.focus();
      else listHeading.current?.focus();
      filterAfterOpen.current = false;
    } else {
      app.current?.querySelector<HTMLElement>('.repo-list a[tabindex="0"]')?.focus();
    }
  });

  const closeDrawer = () => {
    setDrawerOpen(false);
    focusQuietly(reposButton.current);
  };

  // Choosing in the drawer closes it, and focus goes to the session list's heading (6.1), once the drawer has gone.
  const focusHeading = useRef(false);
  useEffect(() => {
    if (drawerOpen || !focusHeading.current) return;
    focusHeading.current = false;
    focusList();
  }, [drawerOpen]);

  // `/`: the filter field. Below 1,200 px the view covers the list and its filter, so it closes first,
  // as Close would, unless the message box has a draft; focus goes to the field, not the row, once the
  // close has made the list usable again.
  const focusFilter = (root: HTMLElement): boolean => {
    // The session list collapsed (W224): it opens first, and focus goes to its field once it's back.
    if (listRail) {
      filterAfterOpen.current = true;
      openColumn('list');
      return true;
    }
    const field = filterField.current;
    if (!field) return false;
    if (overlayHolds()) return false;
    closeMenus(root);
    const place = () => {
      field.focus();
      try {
        field.setSelectionRange(field.value.length, field.value.length);
      } catch {
        // A field that can't place the caret keeps it where the browser put it.
      }
    };
    if (overlaid) {
      focusAfterClose.current = place;
      closeOverlays();
    } else {
      place();
    }
    return true;
  };

  // The session pane filling the window (W224): `f` collapses the two columns, or opens them again.
  const fillPane = (root: HTMLElement): boolean => {
    if (layout !== 'three-columns') return false;
    closeMenus(root);
    paneFill.toggle();
    // A column that collapses hides what had focus in it, and a rail that goes takes its button with it:
    // once the change has painted, focus goes to the control, else the view's heading, else the session
    // list's rail or heading, so it's never lost to the page (W224's review).
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body && active.isConnected && active.getClientRects().length > 0) return;
      const root = app.current;
      (
        root?.querySelector<HTMLElement>('.pane-fill-button') ??
        viewHeading.current ??
        root?.querySelector<HTMLElement>('.pane-rail [data-open-rail="list"]') ??
        listHeading.current
      )?.focus();
    });
    return true;
  };

  const openNewSession = (root: HTMLElement): boolean => {
    if (!snapshot) return false;
    closeMenus(root);
    openNewSessionDialog();
    return true;
  };

  const openShortcuts = (root: HTMLElement): boolean => {
    closeMenus(root);
    setShortcutsOpen(true);
    return true;
  };

  // `s`: stars or unstars the open session, as its view's toggle does, and says so in a toast. Focus
  // stays where it is. Nothing with no session open.
  const starOpen = (): boolean => {
    if (!shownOpen) return false;
    const on = !starred.set.has(shownOpen.sessionId);
    starred.star(shownOpen.sessionId, on);
    toasts.show({ tone: 'success', message: starredText(shownOpen.name, on) });
    return true;
  };

  // Flag, "It doesn't need me" (W153): from a row's flag toggle or the view's actions menu. The server
  // keeps it, so the snapshot says it's flagged as soon as it is; the toast says what came of asking
  // the session, with Undo. Taking it away from the row needs no toast, as the toggle shows it.
  const api = useContext(ApiContext);
  // The run rate on the header's Usage button (W159): asked for only while the server reads the plan's
  // percentages, the connection is live and this page is visible.
  const runRate = useRunRate(api, snapshot?.planUsage === 'on' && state === 'live');
  const flagKey = (sessionId: string) => `flag:${sessionId}`;
  const setFlag = (session: SessionSummary, on: boolean, from: 'row' | 'menu') => {
    if (!api) return;
    const key = flagKey(session.sessionId);
    if (!on) {
      void unflagSession(api, session.sessionId).then((error) => {
        if (error !== undefined) toasts.show({ tone: 'error', key, message: error });
        else if (from === 'menu') toasts.show({ tone: 'success', key, message: unflaggedText(session.name) });
        else toasts.dismiss(key);
      });
      return;
    }
    void flagSession(api, session, from === 'menu' ? 'view' : 'row').then((outcome) => {
      if (outcome.kind === 'failed') {
        toasts.show({ tone: 'error', key, message: outcome.error });
        return;
      }
      const { tone, message } = flaggedText(session.name, outcome.asked);
      toasts.show({ tone, key, message, action: { label: UNDO_FLAG, onAction: () => setFlag(session, false, 'row') } });
    });
  };
  // Snooze (W154): from a row's snooze menu or the view's actions menu. The server keeps it, so the
  // snapshot says it's snoozed as soon as it is; the toast says until when, with Undo. Taking it off
  // from the row needs no toast, as the toggle shows it; from the menu, which has closed, it's a toast.
  // A snooze's toast goes once the snooze ends by itself, since Undo would have nothing to do.
  const snoozeToasts = useRef(new Map<string, string>());
  const { dismiss: dismissToast } = toasts;
  useEffect(() => {
    for (const [sessionId, at] of snoozeToasts.current) {
      const ended = everySession.find((session) => session.sessionId === sessionId)?.snoozeEnded;
      if (ended === undefined || Date.parse(ended.at) < Date.parse(at)) continue;
      snoozeToasts.current.delete(sessionId);
      dismissToast(snoozeKey(sessionId));
    }
  }, [everySession, dismissToast]);
  // Undo from the toast puts focus, which the toast took with it, on the session's snooze menu, back
  // in the list, once the snapshot says it's woken, or where focusList() puts it when the list doesn't
  // show it or the view covers it. Focus that wasn't in the toast stays where it is.
  const [wakeFocus, setWakeFocus] = useState<string | undefined>(undefined);
  const setSnooze = (session: SessionSummary, until: Date | undefined | false, from: 'row' | 'menu' | 'toast') => {
    if (!api) return;
    const { sessionId } = session;
    const key = snoozeKey(sessionId);
    if (until === false) {
      snoozeToasts.current.delete(sessionId);
      const active = document.activeElement;
      const inToast = from === 'toast' && active instanceof Element && active.closest('.toasts') !== null;
      void unsnoozeSession(api, sessionId).then((error) => {
        if (error !== undefined) toasts.show({ tone: 'error', key, message: error });
        else if (from === 'menu') toasts.show({ tone: 'success', key, message: wokenText(session.name) });
        else toasts.dismiss(key);
        if (error === undefined && inToast) setWakeFocus(sessionId);
      });
      return;
    }
    void snoozeSession(api, sessionId, until).then((outcome) => {
      if (outcome.kind === 'failed') {
        toasts.show({ tone: 'error', key, message: outcome.error });
        return;
      }
      snoozeToasts.current.set(sessionId, outcome.snoozed.at);
      const message = snoozedToast(session.name, outcome.snoozed, new Date(), prNeeding({ ...session, snoozed: outcome.snoozed }, work)?.number);
      toasts.show({ tone: 'success', key, message, action: { label: UNDO_SNOOZE, onAction: () => setSnooze(session, false, 'toast') } });
    });
  };
  // Not for me (W188): from a PR row or the PR view. The server keeps it, so the list says it's
  // dismissed as soon as it is; the toast says it's under Dismissed and what brings it back, with Undo.
  // Undo from a dismissed row needs no toast, as the row moves back; from the view, it's a toast.
  // A dismissal's toast goes once it ends by itself, something new on the PR, since Undo would have nothing to do.
  const dismissKey = (pr: Pick<PullRequestSummary, 'repo' | 'number'>) => `pr-dismiss:${prKey(pr)}`;
  const dismissToasts = useRef(new Set<string>());
  useEffect(() => {
    for (const key of dismissToasts.current) {
      const pr = allPrs.find((each) => prKey(each) === key);
      if (pr?.dismissed !== undefined || pr?.dismissalEnded === undefined) continue;
      dismissToasts.current.delete(key);
      dismissToast(dismissKey(pr));
    }
  }, [allPrs, dismissToast]);
  const setDismissal = (pr: PullRequestSummary, on: boolean, from: 'row' | 'view' | 'toast') => {
    if (!api) return;
    const key = dismissKey(pr);
    if (!on) {
      dismissToasts.current.delete(prKey(pr));
      void undismissPr(api, pr).then((error) => {
        if (error !== undefined) toasts.show({ tone: 'error', key, message: error });
        else if (from === 'view') toasts.show({ tone: 'success', key, message: undismissedToast(pr) });
        else toasts.dismiss(key);
      });
      return;
    }
    void dismissPr(api, pr).then((outcome) => {
      if (outcome.kind === 'failed') {
        toasts.show({ tone: 'error', key, message: outcome.error });
        return;
      }
      dismissToasts.current.add(prKey(pr));
      toasts.show({ tone: 'success', key, message: dismissedToast(pr), action: { label: UNDO_DISMISS, onAction: () => setDismissal(pr, false, 'toast') } });
    });
  };
  useEffect(() => {
    if (wakeFocus === undefined) return;
    // The snapshot hasn't said it's woken yet: its row isn't back.
    if (everySession.find((session) => session.sessionId === wakeFocus)?.snoozed !== undefined) return;
    setWakeFocus(undefined);
    const toggle = overlaid
      ? undefined
      : [...(app.current?.querySelectorAll<HTMLElement>('.session-list [data-snooze-session]') ?? [])].find(
          (button) => button.dataset.snoozeSession === wakeFocus && !button.closest('[hidden]'),
        );
    if (toggle) toggle.focus();
    else focusList();
  });

  // The latest of each, for the one key listener. Each says whether it did anything.
  const actions = useRef<Record<Shortcut, (root: HTMLElement) => boolean> | undefined>(undefined);
  actions.current = {
    filter: focusFilter,
    'new-session': openNewSession,
    shortcuts: openShortcuts,
    // Through the rows as shown, sessions' and PRs' alike (W106).
    next: (root) => stepByKey(root, 1),
    previous: (root) => stepByKey(root, -1),
    star: starOpen,
    fill: fillPane,
  };

  // On the document, after every handler inside the app, so a key one of them handled isn't a shortcut.
  useEffect(() => {
    dashboards += 1;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = shortcutFor(event);
      const root = app.current;
      if (shortcut === undefined || !root || !shortcuts.get()) return;
      // A key inside this dashboard, or one with nothing focused when it's the only dashboard on the page.
      const target = event.target;
      const nowhere = target === document.body || target === document.documentElement;
      if (!(target instanceof Node && root.contains(target)) && !(nowhere && dashboards === 1)) return;
      // Nothing while a dialog or the repo drawer is open: both are modal.
      if (root.querySelector('[aria-modal="true"]')) return;
      // Handled, so `/` isn't typed into the field it focuses, and the browser's own `/` (Firefox's quick find) doesn't run.
      if (actions.current?.[shortcut](root)) event.preventDefault();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      dashboards -= 1;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [shortcuts]);

  /**
   * Choosing a selection in the repo list. A group keeps the open session only if it lists it, in the
   * chosen grouping, whatever the filter, Finished or Show older hides (W139, Phil's option B): otherwise
   * the view closes to "Select a session", in the same pushed history entry, so the back button returns
   * to the session and the group it was under. A view keeps it, as before.
   */
  const select = (next: Selection, from: 'list' | 'drawer' | 'elsewhere' = 'elsewhere') => {
    if (snapshot && openId !== undefined && !keepsOpenSession(groupedAll.groups, next, openId)) {
      const { pathname, search, hash } = navigation.location;
      navigation.history.pushState(navigation.history.state, '', `${pathname}${withSession(withSelection(search, next), undefined)}${hash}`);
      writeStoredSelection(next, storage);
      followSelection();
      opened.follow();
    } else {
      choose(next);
    }
    if (from === 'drawer') {
      focusHeading.current = true;
      setDrawerOpen(false);
    }
  };

  // Group sessions by, in Preferences (W42, W59). The selected group stays when the new mode lists it.
  // One that's listed now and won't be gives way to All sessions in its root tab: the open tab's with a
  // toast, since focus stays on the choice in Preferences; another tab's quietly, for when that tab is back.
  const chooseGroupBy = (next: GroupBy) => {
    if (next === groupBy) return;
    setGroupBy(next);
    if (!snapshot) return;
    const after = groupSessions(windowedGroups ?? snapshot.groups, next).groups;
    const instead = (current: Selection, root: string | undefined): Selection | undefined =>
      'view' in current || findGroup(groups, current) === undefined || findGroup(after, current) !== undefined ? undefined : viewIn('all', root);
    if (tab !== undefined) {
      setPlaces((current) => {
        let changed = false;
        const updated = new Map(current);
        for (const [root, place] of current) {
          const replacement = root === tab ? undefined : instead(place.selection, root);
          if (replacement === undefined) continue;
          updated.set(root, { ...place, selection: replacement });
          changed = true;
        }
        return changed ? updated : current;
      });
    }
    const replacement = instead(selection, tab);
    if (replacement === undefined) return;
    const gone = selectionName(groups, selection, roots);
    const { pathname, search, hash } = navigation.location;
    navigation.history.replaceState(navigation.history.state, '', `${pathname}${withSelection(search, replacement)}${hash}`);
    writeStoredSelection(replacement, storage);
    followSelection();
    toasts.show({ tone: 'info', message: groupGoneText(gone, next) });
  };

  const finishedId = finishedStateId(selection, selectedGroup);
  const setFinished = (id: string, open: boolean) => {
    const next = new Map(finishedOpen);
    next.set(id, open);
    setFinishedOpen(next);
    // Every group of every mode, so a switch of Group sessions by doesn't forget one's state.
    writeGroupState(next, new Set([...everyGroupId(startGroups ?? []), 'view:all', 'view:starred']), storage, FINISHED_STATE_KEY);
  };
  const toggleFinished = () => {
    if (finishedId !== undefined) setFinished(finishedId, !(finishedOpen.get(finishedId) ?? false));
  };

  // Show older and Hide older (W67): one switch for the page. Turning it on opens the selection's
  // Finished section, where they're listed, a group's whose only sessions were older included. The
  // button there keeps focus, as the same button with its other name. From an empty state, whose
  // button goes with it, focus goes to that one, Hide older now; and when Hide older takes the whole
  // selection away, as a group of older sessions alone, to the session list's heading.
  const focusOlder = useRef(false);
  const toggleOlder = () => {
    const next = !showOlder;
    setShowOlder(next);
    const id = finishedStateId(selection, selectedGroup ?? findGroup(groupedAll.groups, selection));
    if (next && id !== undefined && !(finishedOpen.get(id) ?? false)) setFinished(id, true);
    focusOlder.current = true;
  };
  useEffect(() => {
    if (!focusOlder.current) return;
    focusOlder.current = false;
    (app.current?.querySelector<HTMLElement>('.session-list [data-older-toggle]') ?? listHeading.current)?.focus();
  });
  /** An empty state's Show older, while the selection has older ended sessions it would list. */
  const showOlderAction =
    olderCount > 0 && !showOlder ? (
      <Button onClick={() => toggleOlder()}>{olderText(olderCount, false)}</Button>
    ) : undefined;

  const showError = serverError !== undefined && serverError !== dismissedError;
  const relayAlert = snapshot?.relayAlert;
  const relayOff = snapshot?.relayOff;
  const relayAlertKey = relayAlert ? `${relayAlert.at}#${relayAlert.count}` : undefined;
  const alertText = relayAlert && relayAlertKey !== dismissedAlert ? relayAlertText(relayAlert, relayOff) : undefined;
  const pollFailed = snapshot && source && !source.ok ? source.error : undefined;
  const live = useArrivedLive(
    { poll: pollFailed, relay: alertText ? relayAlertKey : undefined, error: showError ? serverError : undefined },
    snapshot !== undefined,
  );
  // A warning or danger alert that arrives live is announced; one that was there on load isn't.
  const role = (name: string) => (live(name) ? 'alert' : undefined);
  // Details in the app strip reopens the relay alert and takes focus to it, once it's rendered and
  // nothing covers it. Each press counts, so one with the alert already showing focuses it too.
  const relayAlertRef = useRef<HTMLDivElement>(null);
  const [relayAlertAsked, setRelayAlertAsked] = useState(0);
  useEffect(() => {
    if (relayAlertAsked === 0 || !relayAlertRef.current) return;
    relayAlertRef.current.scrollIntoView?.({ block: 'nearest' });
    relayAlertRef.current.focus();
  }, [relayAlertAsked]);
  // Below 1,200 px the view covers the list, where the alert is: it closes first, as `/` does, unless
  // the message box has a draft, which closing would lose. Then Details does nothing.
  const showRelayAlert = () => {
    if (overlayHolds()) return;
    if (overlaid) {
      // The alert's own effect focuses it; the row doesn't take focus back meanwhile.
      focusAfterClose.current = () => {};
      closeOverlays();
    }
    setDismissedAlert(undefined);
    setRelayAlertAsked((count) => count + 1);
  };
  // Dismiss goes with its alert, so focus goes to the session list's heading rather than the page.
  const dismiss = (apply: () => void) => () => {
    apply();
    listHeading.current?.focus();
  };
  const alerts = (
    <>
      {pollFailed !== undefined && (
        <Alert tone="warning" role={role('poll')} title="Couldn't list sessions">
          <code>claude agents --json --all</code> failed on the latest poll: <Detail>{plainText(pollFailed)}</Detail>
        </Alert>
      )}
      {relayAlert && alertText && (
        <Alert
          ref={relayAlertRef}
          tone={relayAlert.blocked ? 'warning' : 'danger'}
          role={role('relay')}
          title={alertText.title}
          className="relay-alert"
          onDismiss={dismiss(() => setDismissedAlert(relayAlertKey))}
        >
          {alertText.summary} {alertText.count} Latest: <Detail>{plainText(relayAlert.detail)}</Detail>
        </Alert>
      )}
      {showError && (
        <Alert tone="danger" role={role('error')} onDismiss={dismiss(() => setDismissedError(serverError))}>
          {plainText(serverError)}
        </Alert>
      )}
      {snapshot && state === 'reconnecting' && (
        <Alert tone="neutral" role="status">
          Lost the connection to pitwall. Reconnecting; this list may be out of date.
        </Alert>
      )}
    </>
  );
  const hasAlerts = pollFailed !== undefined || (relayAlert && alertText) || showError || (snapshot && state === 'reconnecting');

  // Needs you, while the supervisor's drafts wait on you (W114): they're in its count, so it says
  // where they are, with a way there. Not a live region: it's there while they are.
  const supervisorNotice = (
    <div className="supervisor-notice">
      <Alert tone="warning" actions={<Button size="sm" icon="supervisor" onClick={openSupervisor}>Open the supervisor</Button>}>
        {approvals === 1
          ? "The supervisor has a draft waiting for you. Send it, edit it or don't send it, in the supervisor's view."
          : `The supervisor has ${approvals} drafts waiting for you. Send, edit or don't send each one, in the supervisor's view.`}
      </Alert>
    </div>
  );

  // Needs you's notices: each permission prompt (W263), each proposal's card (W163), then the supervisor's notice.
  const needsYouNotices =
    tabPrompts.length > 0 || tabSpinOffs.length > 0 || approvals > 0 ? (
      <>
        <PermissionPrompts items={tabPrompts} onOpen={(sessionId) => openSession(sessionId)} />
        <SpinOffCards items={tabSpinOffs} onStart={startSpinOff} onDismiss={dismissedSpinOffs.dismiss}
          onOpen={(sessionId) => openSession(sessionId)}
          onCleared={clearedSpinOff}
        />
        {approvals > 0 && supervisorNotice}
      </>
    ) : undefined;

  const name = selectionName(groups, selection, roots);
  const heading: SessionListHeading =
    'view' in selection
      ? { label: name }
      : { label: name, kind: selectedGroup?.kind ?? selectedHidden?.kind, notCloned: selectedGroup?.notCloned === true };
  // A group's Hide from repo list, or Show in repo list once it's hidden, whether or not it's in the snapshot.
  const unhide = (group: HiddenGroup) => {
    hidden.unhide(group);
    const listed = groups.some((candidate) => candidate.root === group.root && candidate.key === group.key);
    toasts.show({ tone: 'success', message: unhiddenText(groupLabel(absentGroup(group)), listed) });
  };
  let headingAction: ReactNode;
  if (selectedHidden) {
    const group = selectedHidden;
    headingAction = (
      <HideButton
        hidden
        onClick={() => {
          unhide(group);
          // A group that has left the snapshot can't be hidden again, so the button goes: focus goes to the heading, not the page.
          if (!selectedGroup) listHeading.current?.focus();
        }}
      />
    );
  } else if (selectedGroup && !selectedGroup.notCloned) {
    // A repo that isn't cloned is listed only while it has PR rows, and its name stays out of storage (W106): it has no Hide.
    const group = selectedGroup;
    headingAction = (
      <HideButton
        hidden={false}
        onClick={() => {
          hidden.hide(group);
          toasts.show({ tone: 'success', message: hiddenText(groupLabel(group)) });
        }}
      />
    );
  }
  const total = listed.current.length + listed.finished.length + listed.dismissed.length;
  const shown = current.length + filteredFinished.length + dismissedRows.length;
  // No summary where it would only repeat the empty state below it: "0 sessions · Nothing needs you"
  // over no sessions at all, or "Nothing needs you" over Needs you's own "Nothing needs you right now",
  // or over Starred's "No starred sessions", or Pull requests' "No open pull requests", or its states
  // before there's a list.
  const prsListed = prState.kind === 'list';
  const summarised =
    snapshot !== undefined &&
    scope !== undefined &&
    tabRows > 0 &&
    !((scope.kind === 'needs-you' || scope.kind === 'starred' || scope.kind === 'prs') && total === 0) &&
    (scope.kind !== 'prs' || prsListed);
  const summaryAttention = listed.current.filter((row) => rowNeedsYou(row, work)).length;
  // The Pull requests view's Clear filters: its text and its chips, and focus in its field, since the button goes.
  const clearPrFilters = () => {
    setPrFilter('');
    setPrRelations(new Set());
    filterField.current?.focus();
  };
  const olderPrsNoteId = useId();
  const prsFoot = (
    <PrListFoot
      list={prList}
      older={olderPrs.length}
      showOlder={showOlderPrs}
      onToggleOlder={toggleOlderPrs}
      hidden={work.hidden.length}
      hiddenOwners={hiddenOwners(work)}
      olderNoteId={olderPrsNoteId}
    />
  );
  // The empty states' actions take their button away, so focus goes where the reader carries on: the
  // filter field after a filter action, the session list's heading otherwise.
  const focusField = () => filterField.current?.focus();
  const showAll = (
    <Button
      onClick={() => {
        select(viewIn('all', tab));
        listHeading.current?.focus();
      }}
    >
      Show all sessions
    </Button>
  );

  // What takes the rows' place, if anything (4: Empty states).
  let empty: ReactNode;
  const sourceBody = prsSelected ? prSourceBody(prState, { refresh: prRefresh, refreshing: prList?.refreshing ?? false, waiting: prsWaiting, onShowAll: () => select(viewIn('all', tab)) }) : undefined;
  const [onlyRelation] = prRelations.size === 1 ? prRelations : [];
  // A search that has failed every time (W101's review): with its chip on alone, not none of its kind, but none known.
  const unlistedSearch = onlyRelation === undefined || prState.kind !== 'list' ? undefined : prState.failed?.find((each) => each.relation === onlyRelation && each.fetchedAt === undefined);
  if (sourceBody !== undefined) {
    // Pull requests, before its first list, off, or failed with none (W95).
    empty = sourceBody;
  } else if (prsSelected && snapshot && total === 0) {
    empty = (
      <EmptyState
        icon="success"
        title="No open pull requests"
        sentence="Pull requests you open, that ask your review or that mention you on github.com show here, with the sessions that worked on them."
        actions={
          (olderPrs.length > 0 || work.hidden.length > 0) && (
            <div className="pr-empty-foot">
              {prsFoot}
            </div>
          )
        }
      />
    );
  } else if (prsSelected && snapshot && shown === 0 && prFilter.trim() === '' && unlistedSearch !== undefined && onlyRelation !== undefined) {
    empty = (
      <EmptyState
        icon="warning"
        title={`Couldn't list ${SEARCH_NAMES[onlyRelation].charAt(0).toLowerCase()}${SEARCH_NAMES[onlyRelation].slice(1)}`}
        sentence={
          <>
            <Detail>{plainText(unlistedSearch.error)}</Detail> Refresh to try again.
          </>
        }
        actions={
          <>
            <Button onClick={clearPrFilters}>Clear filters</Button>
            <RefreshAction refresh={prRefresh} refreshing={prList?.refreshing ?? false} />
          </>
        }
      />
    );
  } else if (prsSelected && snapshot && shown === 0 && prFilter.trim() === '' && onlyRelation !== undefined) {
    // One chip on, and none of its kind (W101).
    empty = <EmptyState icon="success" title={NO_RELATION[onlyRelation].title} sentence={NO_RELATION[onlyRelation].sentence} actions={<Button onClick={clearPrFilters}>Clear filters</Button>} />;
  } else if (prsSelected && snapshot && shown === 0) {
    const text = prFilter.trim();
    empty = (
      <EmptyState
        icon="search"
        title="No sessions match"
        sentence={text === '' ? 'Nothing in Pull requests matches these filters.' : `Nothing in Pull requests matches "${text}"${prRelations.size > 0 ? ' with these filters' : ''}.`}
        actions={<Button onClick={clearPrFilters}>{prRelations.size > 0 ? 'Clear filters' : 'Clear filter'}</Button>}
      />
    );
  } else if (!snapshot) {
    empty = (
      <div className="list-waiting">
        {waiting.shown && <SkeletonRows />}
        <WaitingStatus waiting={waiting} label="Loading sessions" slow={slow} />
      </div>
    );
  } else if (tabRows === 0) {
    empty = (
      <EmptyState
        icon="terminal"
        title={`No Claude Code sessions under ${plainText(formatRoots(tab === undefined ? snapshot.roots : [tab]))}`}
        sentence="Start one here, or start Claude Code in any terminal under these directories and it appears here."
        actions={
          <>
            <Button variant="primary" icon="add" aria-haspopup="dialog" onClick={openNewSessionDialog}>
              New session
            </Button>
            {/* Every session under the roots is an older ended one (W67). */}
            {showOlderAction}
          </>
        }
      />
    );
  } else if (!scope) {
    // Only Main repo and Every repo it worked in take sessions out of a group the snapshot has.
    const mode = groupBy === 'where-started' ? undefined : groupBy;
    // A group, a root's own included, goes once no session is listed under it, as the chosen grouping has them.
    empty = (
      <EmptyState
        icon="directory"
        title={`No sessions in ${plainText(name)} now`}
        sentence={'view' in selection || mode === undefined || findGroup(startGroups ?? [], selection) === undefined ? GROUP_GONE : groupMovedText(mode)}
        actions={
          <>
            {showAll}
            {/* A group whose only sessions are older ended ones (W67). */}
            {showOlderAction}
          </>
        }
      />
    );
  } else if (scope.kind === 'needs-you' && total === 0) {
    // With the supervisor's drafts waiting, the notice above says so (W114): nothing else needs you.
    empty = (
      <EmptyState
        icon="success"
        title={approvals > 0 || tabSpinOffs.length > 0 ? 'Nothing else needs you right now' : 'Nothing needs you right now'}
        sentence="Sessions that are waiting for you, or asked you something, show here."
        actions={showAll}
      />
    );
  } else if (scope.kind === 'starred' && total === 0) {
    empty = (
      <EmptyState
        icon="star"
        title={NO_STARRED.title}
        sentence={NO_STARRED.sentence}
        actions={
          <>
            {showAll}
            {showOlderAction}
          </>
        }
      />
    );
  } else if (shown === 0 && total > 0) {
    const { title, sentence } = noMatchText(filters, plainText(name));
    empty = (
      <EmptyState
        icon="search"
        title={title}
        sentence={sentence}
        actions={
          <>
            <Button
              onClick={() => {
                setFilters(NO_FILTERS);
                focusField();
              }}
            >
              Clear filters
            </Button>
            {scope.kind === 'group' && filters.text.trim() !== '' && (
              // Keeps the text: the same search, across every group.
              <Button
                onClick={() => {
                  select(viewIn('all', tab));
                  focusField();
                }}
              >
                Search all sessions
              </Button>
            )}
            {/* What the filter finds is all older ended sessions (W67). */}
            {showOlderAction}
          </>
        }
      />
    );
  }

  // Leads and workers from the session view's actions menu (W218): done, a toast; refused, the server's words in an error toast.
  const leadKey = (sessionId: string) => `lead:${sessionId}`;
  const onLeadAction = (session: SessionSummary, action: LeadAction) => {
    if (!api) return;
    if (action === 'report-to') return setReportingTo(session);
    if (action === 'start-worker') return setWorkerFor(session);
    const name = plainText(session.name);
    const request = action === 'not-worker' ? reportTo(api, session.sessionId, null) : makeLead(api, session.sessionId, action === 'make-lead' || action === 'confirm-lead');
    void request.then((error) => toasts.show({ tone: error === undefined ? 'success' : 'error', key: leadKey(session.sessionId), message: error ?? leadDoneText(action, name) }));
  };
  const leadsOf = (session: SessionSummary) => {
    const lead = session.workerOf === undefined ? undefined : everyListedById.get(session.workerOf.lead);
    return {
      actions: api ? leadActions(session, leadChoices(everyListedById.values(), session.sessionId).length > 0) : [],
      onAction: (action: LeadAction) => onLeadAction(session, action),
      workerFor: lead === undefined ? undefined : { sessionId: lead.session.sessionId, name: lead.session.name },
      onOpen: openSession,
    };
  };

  const repoList = (from: 'list' | 'drawer') => (
    <RepoList
      groups={snapshot ? shownGroups : undefined}
      roots={roots}
      selection={selection}
      onSelect={(next) => select(next, from)}
      autoFocus={from === 'drawer'}
      skeletons={waiting.shown}
      inert={from === 'list' && reposCovered}
      hidden={{ groups: shownHidden, open: hidden.open, onToggle: () => hidden.setOpen(!hidden.open), onUnhide: unhide }}
      tab={tab}
      starred={starred.set}
      prs={repoListPrs}
      work={work}
      spinOffs={spinOffCount(tabSpinOffs, work)}
      supervisorApprovals={approvals}
    />
  );

  // The open session's view, the same element in every layout so it's never remounted. It slides in
  // only when it opens, not when it goes from one session to the next.
  const viewLayout = layout === 'three-columns' ? 'column' : 'overlay';
  // Not when a root tab is switched to: its view was there all along, hidden. Nor when a PR's view takes a session's place, or the other way round (W95).
  const animate = previousOpen.current === undefined && previousPr.current === undefined && previousTab.current === tab;
  // At 600 px and narrower, a view over the PR list goes back to it.
  const backLabel = prsSelected ? 'Back to pull requests' : undefined;
  /**
   * A session's view: the open one, or, `hiddenIn` another root tab, that tab's, kept hidden (W38).
   * Keyed by the session alone, so switching tabs only hides or shows a view, never remounts it.
   */
  const viewOf = (session: SessionSummary, hiddenIn?: string) => (
    <SessionView
      key={session.sessionId}
      session={session}
      placement={{ startedIn: startLabel(startGroups ?? [], session), workedIn: workedInLabels(session, roots) }}
      listed={listedSession(session.sessionId) !== undefined}
      onClose={hiddenIn === undefined ? closeSession : () => closeIn(hiddenIn)}
      layout={viewLayout}
      compact={compact}
      headingRef={hiddenIn === undefined ? viewHeading : undefined}
      onStep={hiddenIn === undefined ? stepFromView : undefined}
      paneWidth={layout === 'three-columns' ? paneWidth : undefined}
      animate={hiddenIn === undefined && animate}
      hidden={hiddenIn !== undefined}
      onDraftChange={(has) => {
        drafts.current.set(session.sessionId, has);
      }}
      onRunningChange={(busy) => {
        running.current.set(session.sessionId, busy);
      }}
      onPromptChange={(open) => {
        prompts.current.set(session.sessionId, open);
      }}
      star={{ starred: starred.set.has(session.sessionId), onStar: starred.star }}
      onSnooze={api ? (changed, until) => setSnooze(changed, until, 'menu') : undefined}
      onFlag={api ? (changed, on) => setFlag(changed, on, 'menu') : undefined}
      onAskSupervisor={supervisor ? (asked) => askSupervisor(askAboutSession(asked)) : undefined}
      backgroundTab={backgroundTab}
      stepped={hiddenIn === undefined && stepped.current === session.sessionId}
      openedBy={hiddenIn === undefined && opener.current?.sessionId === session.sessionId ? opener.current.gesture : undefined}
      terminalFocus={terminalFocus}
      polledAt={updatedAt}
      followed={hiddenIn === undefined && followedTo?.sessionId === session.sessionId ? followedTo : undefined}
      onTabChange={(tab) => onViewTab(session.sessionId, tab)}
      onResumePress={(pressed) => onResumePress(session.sessionId, pressed)}
      lineage={
        session.lineage === undefined
          ? undefined
          : {
              ...(session.lineage.from === undefined ? {} : { from: { sessionId: session.lineage.from, name: listedSession(session.lineage.from)?.name } }),
              ...(session.lineage.to === undefined ? {} : { to: { sessionId: session.lineage.to, name: listedSession(session.lineage.to)?.name } }),
              onOpen: openSession,
            }
      }
      recaps={snapshot?.recaps}
      leads={leadsOf(session)}
      conversationAsk={conversationAsk?.sessionId === session.sessionId ? conversationAsk.n : undefined}
      spinOffs={api ? { onStart: startSpinOff, onOpenSession: (sessionId) => openSession(sessionId), onCleared: clearedSpinOff } : undefined}
      backLabel={hiddenIn === undefined ? backLabel : undefined}
      prs={{
        owned: work.owned.get(session.sessionId) ?? [],
        // The open PRs it's strongly linked to that another session owns (W106): listed with that session.
        linked: strongPrsOf(session, allPrs)
          .filter((pr) => work.ownerOf.get(prKey(pr))?.sessionId !== session.sessionId)
          .map((pr) => ({ pr, owner: work.ownerOf.get(prKey(pr)) })),
        onOpen: (pr) => openPrView(prKey(pr)),
        // W195: Not for me on the PR that puts it in Needs you, as the PR row's toggle does, with its toast and Undo.
        onDismiss: api ? (pr, on) => setDismissal(pr, on, 'row') : undefined,
      }}
    />
  );
  let sessionView: ReactNode;
  if (shownOpen) {
    sessionView = viewOf(shownOpen);
  } else if (openId !== undefined && !snapshot) {
    // A ?session= from the URL, before the first snapshot says what it is.
    sessionView = (
      <WaitingSessionView
        key={`waiting:${openId}`}
        waiting={waiting}
        slow={slow}
        onClose={closeSession}
        layout={viewLayout}
        compact={compact}
        headingRef={viewHeading}
        animate={animate}
      />
    );
  } else if (openId !== undefined) {
    sessionView = (
      <UnlistedSessionView
        key={`unlisted:${openId}`}
        sessionId={openId}
        roots={roots}
        onClose={closeSession}
        layout={viewLayout}
        compact={compact}
        headingRef={viewHeading}
        animate={animate}
      />
    );
  } else if (prOpen !== undefined && shownPr) {
    sessionView = (
      <PrView
        key={`pr:${prOpen}`}
        pr={shownPr}
        missing={prMissing}
        sessions={sessionsFor(shownPr, everyListed, work.ownerOf.get(prOpen)?.sessionId)}
        ownerId={work.ownerOf.get(prOpen)?.sessionId}
        onStart={snapshot && prMissing === undefined && work.ownerOf.get(prOpen) === undefined ? startPr : undefined}
        onDismiss={api && prMissing === undefined ? (pr) => setDismissal(pr, true, 'view') : undefined}
        onUndismiss={api && prMissing === undefined ? (pr) => setDismissal(pr, false, 'view') : undefined}
        onAskSupervisor={supervisor && prMissing === undefined ? (asked) => askSupervisor(askAboutPr(asked)) : undefined}
        onOpenSession={(sessionId) => openSessionFromPr(sessionId)}
        onClose={closePr}
        layout={viewLayout}
        compact={compact}
        headingRef={viewHeading}
        onStep={stepFromView}
        animate={animate}
        backLabel={prsSelected ? 'Back to pull requests' : 'Back to sessions'}
      />
    );
  } else if (prOpen !== undefined && prState.kind === 'loading') {
    // A ?pr= from the URL, before the list says what it is.
    sessionView = (
      <WaitingPrView
        key={`pr-waiting:${prOpen}`}
        waiting={prWaiting}
        onClose={closePr}
        layout={viewLayout}
        compact={compact}
        headingRef={viewHeading}
        animate={animate}
        backLabel={prsSelected ? 'Back to pull requests' : 'Back to sessions'}
      />
    );
  } else if (prOpen !== undefined) {
    sessionView = (
      <UnlistedPrView
        key={`pr-unlisted:${prOpen}`}
        prKey={prOpen}
        why={
          prState.kind === 'off' ? (
            <>
              Pull requests are off: pitwall was started with <code>--no-prs</code>, so it doesn't run <code>gh</code>.
            </>
          ) : prState.kind === 'failed' ? (
            "pitwall couldn't list your pull requests, so it can't show this one. The Pull requests list says why."
          ) : undefined
        }
        onClose={closePr}
        layout={viewLayout}
        compact={compact}
        headingRef={viewHeading}
        animate={animate}
        backLabel={prsSelected ? 'Back to pull requests' : 'Back to sessions'}
      />
    );
  } else if (layout === 'three-columns') {
    // With nothing open, the column stays, so the layout doesn't jump.
    sessionView = prsSelected ? (
      <section key="nothing-open" className="session-view-empty" aria-label="Session">
        <EmptyState icon="info" title="Select a session or pull request" sentence="A session's conversation and terminal, or a pull request's checks, review and sessions, open here." />
      </section>
    ) : (
      <section key="nothing-open" className="session-view-empty" aria-label="Session">
        <EmptyState icon="conversation" title="Select a session" sentence="Its conversation, terminal and actions open here." />
      </section>
    );
  }
  // The supervisor's panel (W114, W177): over the page, beside whatever the third column shows, which
  // stays. It slides in as it opens, not on a reload. At 600 px and narrower, Back goes back to the
  // view under it, or to the list.
  const panelAnimate = !previousSupervisor.current;
  const panelBack = openId !== undefined ? 'Back to the session' : prOpen !== undefined ? 'Back to the pull request' : backLabel;
  let supervisorPanel: ReactNode;
  if (supervisorOpen && supervisor) {
    supervisorPanel = (
      <SupervisorPanel
        key="supervisor"
        state={supervisor}
        onClose={closeSupervisor}
        layout={viewLayout}
        compact={compact}
        backLabel={panelBack}
        headingRef={supervisorHeading}
        animate={panelAnimate}
        onDraftChange={(has) => {
          drafts.current.set(SUPERVISOR_DRAFT_ID, has);
        }}
        sessions={supervisorSessions}
        onOpenSession={openSessionFromSupervisor}
        prs={prList?.prs}
        onOpenPr={openPrFromSupervisor}
        ask={ask}
        onAskUsed={() => setAsk(undefined)}
      />
    );
  } else if (supervisorOpen && !snapshot) {
    // A ?supervisor from the URL, before the first snapshot says whether pitwall runs one.
    supervisorPanel = (
      <WaitingSessionView
        key="supervisor-waiting"
        waiting={waiting}
        slow={slow}
        onClose={closeSupervisor}
        layout={viewLayout}
        compact={compact}
        backLabel={panelBack}
        headingRef={supervisorHeading}
        animate={panelAnimate}
        title="Supervisor"
        label="Loading the supervisor"
        frame={{ id: SUPERVISOR_VIEW_ID, className: 'supervisor-view', panel: true }}
      />
    );
  } else if (supervisorOpen) {
    // With --no-supervisor: the panel says so.
    supervisorPanel = (
      <SupervisorOffPanel key="supervisor-off" onClose={closeSupervisor} layout={viewLayout} compact={compact} backLabel={panelBack} headingRef={supervisorHeading} animate={panelAnimate} />
    );
  }
  // The other root tabs' open sessions, hidden, in their tabs' order, with the open tab's view in its
  // own tab's place, so switching tabs moves nothing in the page (W38). A session a URL opened in two
  // tabs has one view, the open tab's when it's one of them.
  const paneViews: ReactNode[] = [];
  if (tab === undefined) paneViews.push(sessionView);
  else {
    const placed = new Set(openId === undefined ? [] : [openId]);
    for (const root of roots) {
      if (root === tab) {
        paneViews.push(sessionView);
        continue;
      }
      const id = places.get(root)?.session;
      const session = id === undefined || placed.has(id) ? undefined : (listedSession(id) ?? known.current.get(id));
      if (!session) continue;
      placed.add(session.sessionId);
      paneViews.push(viewOf(session, root));
    }
  }

  return (
    <ToastContext.Provider value={toasts.show}>
    {/* The run rate for the supervisor's cards too (W160), so they show the header's figures and ask for none. */}
    <RunRateContext.Provider value={runRate}>
    {/* The hand-off limit (W246), for every context badge, from the snapshot, so a change in Preferences reaches each tab. */}
    <ContextLimitContext.Provider value={handoffLimitOf(snapshot)}>
    <div className="app" ref={app} data-layout={layout} data-repos={reposFolded ? 'folded' : undefined} data-repos-collapsed={reposRail ? '' : undefined} data-list-collapsed={listRail ? '' : undefined}>
      <AppStrips relayOff={relayOff} onRelayDetails={relayAlert ? showRelayAlert : undefined} recaps={snapshot?.recaps} supervisor={supervisor} onSupervisor={openSupervisor} />
      <Header
        state={state}
        roots={snapshot?.roots}
        updatedAt={snapshot ? updatedAt : undefined}
        onNewSession={snapshot ? openNewSessionDialog : undefined}
        onRepos={reposInDrawer ? () => setDrawerOpen(true) : undefined}
        reposOpen={drawerOpen}
        reposRef={reposButton}
        onShortcuts={() => setShortcutsOpen(true)}
        onPreferences={() => setPreferencesOpen(true)}
        onUsage={() => usageUrl.show()}
        runRate={runRate}
        supervisor={supervisor && { status: supervisor.status, approvals, open: supervisorOpen, dialog: layout !== 'three-columns', onToggle: toggleSupervisor, ref: supervisorButton }}
        narrow={layout === 'drawer' || overlayCoversRepos}
        tabs={
          tab === undefined
            ? undefined
            : { tabs: roots.map((root) => ({ root, attention: tabAttention(groups, root, work) + spinOffCount(openSpinOffs(tabGroups(groups, root), dismissedSpinOffs.set), work) })), active: tab, onSelect: switchTab, panelId, tabId }
        }
      />

      {/* With root tabs, the columns are the open tab's panel, named by it. */}
      <div className="columns" {...(tab === undefined ? {} : { role: 'tabpanel', id: panelId, 'aria-labelledby': tabId(tab) })}>
        {reposRail && <PaneRail column="repos" onOpen={() => openColumn('repos')} />}
        {!reposInDrawer && !reposRail && repoList('list')}
        {listRail && <PaneRail column="list" onOpen={() => openColumn('list')} />}
        {/* The Pull requests view is the session list too, with its own filters, notices and foot (W106). */}
        <HighlightContext.Provider value={filterNeedle(prsSelected ? prFilter : filters.text)}>
          <SessionList
            alerts={hasAlerts ? alerts : undefined}
            heading={heading}
            headingRef={listHeading}
            headingAction={headingAction}
            summary={summarised ? { total, shown, attention: summaryAttention } : undefined}
            filters={
              prsSelected ? (
                <PrListFilters
                  list={prList}
                  hasRows={total > 0}
                  filter={prFilter}
                  onFilter={setPrFilter}
                  relations={prRelations}
                  onRelations={setPrRelations}
                  fieldRef={filterField}
                  refresh={prRefresh}
                  onClear={clearPrFilters}
                />
              ) : (
                tabRows > 0 && (
                  <FilterControls filters={filters} onChange={setFilters} fieldRef={filterField} options={hasPrChip ? FILTER_CHIPS : KIND_CHIPS}>
                    <SortMenu value={sort} onChange={setSort} />
                  </FilterControls>
                )
              )
            }
            notices={prsSelected ? <PrNotices list={prList} /> : scope?.kind === 'needs-you' ? needsYouNotices : undefined}
            foot={prsSelected ? prsFoot : undefined}
            className={[prsSelected && 'pr-list', listRail && 'pane-collapsed'].filter(Boolean).join(' ') || undefined}
            current={arranged.current}
            finished={finished}
            leads={listLeads}
            empty={empty}
            finishedCollapsed={!(finishedId !== undefined && (finishedOpen.get(finishedId) ?? false))}
            onToggleFinished={toggleFinished}
            showGroup={scope !== undefined && scope.kind !== 'group'}
            holdOrder={prsSelected || sort !== 'name'}
            orderKey={`${selectionHref(selection)}|${prsSelected ? 'urgency' : sort}|${showOlderPrs}`}
            onOpen={openSession}
            onStep={stepFromRow}
            openSessionId={openId}
            starred={starred.set}
            onStar={starred.star}
            onSnooze={api ? (changed, until) => setSnooze(changed, until, 'row') : undefined}
            onFlag={api ? (changed, on) => setFlag(changed, on, 'row') : undefined}
            inert={overlaid}
            older={olderCount > 0 ? { count: olderCount, shown: showOlder, onToggle: toggleOlder } : undefined}
            owned={work.owned}
            onOpenPr={openPrView}
            onStepPr={(key, by) => stepFromRow(prRowKey(key), by)}
            openPrKey={prOpen}
            onStartPr={snapshot ? startPr : undefined}
            offerResume
            dismissed={dismissedRows}
            dismissedCollapsed={!dismissedOpen}
            onToggleDismissed={() => setDismissedOpen((open) => !open)}
            onDismissPr={api ? (pr, on) => setDismissal(pr, on, 'row') : undefined}
          />
        </HighlightContext.Provider>
        {/* The third column from 1,200 px; below that, display: contents, and the view overlays the list.
            The supervisor's panel is last, over the views, which are inert under it below 1,200 px (W177). */}
        <div className="session-pane" {...(supervisorPanel === undefined ? {} : { 'data-panel-open': '' })}>
          {layout === 'three-columns' && !listRail && <Divider store={paneWidth} beside={supervisorPanel !== undefined} />}
          <div className="pane-views" inert={viewCovered || undefined}>
            <PaneFillContext.Provider value={paneFillControl}>{paneViews}</PaneFillContext.Provider>
          </div>
          {supervisorPanel}
        </div>
      </div>

      {reposInDrawer && drawerOpen && <RepoDrawer onClose={closeDrawer}>{repoList('drawer')}</RepoDrawer>}

      {prStart?.step === 'clone' && (
        <CloneDialog
          key={`clone:${prKey(prStart.pr)}`}
          pr={prStart.pr}
          onClose={() => setPrStart(undefined)}
          onCloned={(cloned) => {
            // From the repo's own not-cloned group, which goes once the clone is found: its clone's group instead.
            const place = prStart.pr.place;
            if ('repo' in selection && selection.repo === notClonedKey(prStart.pr.repo) && place?.kind === 'not-cloned') {
              choose(groupSelection({ root: place.root, key: cloned.cwd }, roots));
            }
            setPrStart({ pr: prStart.pr, step: 'new', cwd: cloned.cwd, cloned: cloned.hint === undefined ? {} : { hint: cloned.hint } });
          }}
        />
      )}

      {prStart?.step === 'new' && snapshot && (
        <NewSessionDialog
          key={`pr:${prKey(prStart.pr)}:${prStart.cwd}`}
          snapshot={dialogSnapshot ?? snapshot}
          tab={prefilledTab(prStart.cwd, snapshot.roots, tab)}
          prefill={prPrefill(prStart.pr, prStart.cwd)}
          subtitle={prSubtitle(prStart.pr)}
          notice={prStart.cloned && <ClonedNotice repo={prStart.pr.repoLabel} cwd={prStart.cwd} hint={prStart.cloned.hint} />}
          onClose={() => setPrStart(undefined)}
          onStarted={(session, request) => {
            const link = pendingLink(prStart.pr, request.prompt, new Date().toISOString());
            if (link) setPendingLinks((current) => new Map(current).set(session.shortId, link));
            setPrStart(undefined);
            started.wait(session);
            toasts.show({ tone: 'success', key: startedKey(session.shortId), message: startedText(session.name) });
          }}
        />
      )}

      {spinOffStart && snapshot && (() => {
        // A block's `reports-back: yes` (W218 piece 3): Start opens Start a worker… for the session that proposed it,
        // when that session was a lead you set when you clicked Start; the server checks that again and writes its own
        // paragraph. Otherwise a plain session, with why. Decided once, at the click (startSpinOff), so the dialog
        // doesn't change under what's typed (the security review's F2). W239's Make lead and start worker… on the card
        // hands on only once the list shows the session as a lead you set, so it comes here as a lead's Start does.
        const workerKind = spinOffStart.workerKind;
        const asWorker = workerKind === 'worker';
        const props = {
          snapshot: dialogSnapshot ?? snapshot,
          // The folder's own root, not the open tab's (W256): the block names the folder, and you read it before Start.
          tab: prefilledTab(spinOffStart.cwd, snapshot.roots, tab),
          prefill: { cwd: spinOffStart.cwd, prompt: spinOffStart.prompt, ...(spinOffStart.name === undefined ? {} : { name: spinOffStart.name }) },
          subtitle: spinOffSubtitle(spinOffStart.from),
          onClose: () => setSpinOffStart(undefined),
          onStarted: (session: StartedSession, request: SpawnRequest, workerOf?: string) => {
            // Started: its card goes, as a dismissed one does. A hand-off's session continues the old one (W168): the server records it.
            if (api && spinOffStart.handoff === true) {
              void noteContinued(api, spinOffStart.sessionId, session.shortId);
            }
            // A worker is linked to the lead picked in Reports to, which the dialog lets you change from the one that
            // proposed it (W261 review), as Start a worker…'s is: the server links it once a snapshot lists the job.
            // Only when the request carried that lead: a refused paragraph starts a plain session, which isn't linked.
            if (asWorker && workerOf !== undefined && request.lead === workerOf) noteWorkerStarted(session, workerOf);
            dismissedSpinOffs.start(spinOffStart.sessionId, spinOffStart.key);
            setSpinOffStart(undefined);
            started.wait(session);
            toasts.show({ tone: 'success', key: startedKey(session.shortId), message: startedText(session.name) });
          },
        };
        const key = `spin-off:${spinOffStart.sessionId}:${spinOffStart.key}`;
        if (asWorker) return <StartWorkerDialog key={key} leadId={spinOffStart.sessionId} leads={rolePicks} {...props} />;
        return (
          <NewSessionDialog
            key={key}
            {...props}
            {...(workerKind !== undefined
              ? { notice: <Alert tone="warning">{plainText(spinOffStart.from)} {WORKER_NOT_STARTED[workerKind]}. This starts a plain session that won’t report back.</Alert> }
              : {})}
          />
        );
      })()}

      {reportingTo && api && (
        <ReportToDialog
          session={reportingTo}
          leads={leadChoices(everyListedById.values(), reportingTo.sessionId)}
          onClose={() => setReportingTo(undefined)}
          onReport={async (leadId) => {
            const error = await reportTo(api, reportingTo.sessionId, leadId);
            const leadName = everyListedById.get(leadId)?.session.name ?? '';
            if (error === undefined) toasts.show({ tone: 'success', key: leadKey(reportingTo.sessionId), message: reportedText(plainText(reportingTo.name), plainText(leadName)) });
            return error;
          }}
        />
      )}

      {workerFor && snapshot && (
        <StartWorkerDialog
          key={`worker:${workerFor.sessionId}`}
          leadId={workerFor.sessionId}
          leads={rolePicks}
          snapshot={dialogSnapshot ?? snapshot}
          tab={tab}
          prefill={{ cwd: workerFor.cwd }}
          onClose={() => setWorkerFor(undefined)}
          onStarted={(session, _request, workerOf) => {
            noteWorkerStarted(session, workerOf);
            setWorkerFor(undefined);
            started.wait(session);
            toasts.show({ tone: 'success', key: startedKey(session.shortId), message: startedText(session.name) });
          }}
        />
      )}

      {newSession && snapshot && (
        <NewSessionRoleDialog
          leads={rolePicks}
          snapshot={dialogSnapshot ?? snapshot}
          tab={tab}
          prefill={newSession.cwd === undefined ? undefined : { cwd: newSession.cwd }}
          noDirectory
          onClose={() => setNewSession(undefined)}
          onStarted={(session, _request, workerOf) => {
            noteWorkerStarted(session, workerOf);
            setNewSession(undefined);
            started.wait(session);
            toasts.show({ tone: 'success', key: startedKey(session.shortId), message: startedText(session.name) });
          }}
        />
      )}

      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}

      {usageUrl.open && <UsageDialog onClose={usageUrl.close} sessions={supervisorSessions} />}

      {preferencesOpen && (
        <PreferencesDialog
          onClose={() => setPreferencesOpen(false)}
          groupBy={groupBy}
          onGroupBy={chooseGroupBy}
          backgroundTab={backgroundTab}
          onBackgroundTab={setBackgroundTab}
          terminalFocus={terminalFocus}
          onTerminalFocus={setTerminalFocus}
          {...(snapshot?.recaps === undefined ? {} : { recaps: snapshot.recaps })}
          {...(snapshot?.supervisor === undefined ? {} : { supervisor: snapshot.supervisor })}
        />
      )}

      {/* Last, so it's above everything; focus that a dismissed toast had goes to the list's heading, or the view's while it covers the list. */}
      <ToastRegion {...toasts.region} onFocusLost={focusList} />
    </div>
    </ContextLimitContext.Provider>
    </RunRateContext.Provider>
    </ToastContext.Provider>
  );
}
