// A background session's terminal, the session view's Terminal tab (W10, D3, D9; W22; W29):
// xterm.js over an attach socket running `claude attach`. Mounting attaches and unmounting
// detaches, so switching to the Conversation tab, closing the view or closing the browser tab
// leaves the session running.
//
// docs/design-system.md, 4: Terminal. The bar has the status badge, a hint, and ghost sm "Attach
// again" and "Detach" buttons. The hint is "F6 to leave the terminal", or, while it's attached and
// the screen doesn't have focus, how to type to it (W57). Below it, the screen: xterm.js on
// --pw-term-bg, its font and colours from the tokens (xterm.ts). A notice for an attach that ended
// is an inline alert above the screen, neutral when it ended as asked and danger when it failed.
//
// Keys: every key goes to the terminal, Escape included (it interrupts Claude), so Escape never
// closes the view from here. Some are taken before xterm.js sees them. F6 moves focus to the Terminal
// tab, so the terminal isn't a keyboard trap (WCAG 2.1.2), and never reaches the session. Shift+Enter
// sends a line feed (Ctrl+J), a new line in Claude Code's prompt (W41), where xterm.js would send
// Enter's carriage return, which submits. ⌘+Backspace, ⌘+← and ⌘+→ send Ctrl+U, Ctrl+A and Ctrl+E,
// as a Mac text field would have them: delete to the line's start, go to its start, go to its end
// (W151), where xterm.js sends a plain Backspace for the first and nothing for the others.
//
// Focus shows as the focus ring around the screen (Terminal.css), since Claude Code seems to draw its
// own cursor, so xterm.js's unfocused outline cursor doesn't show. A paste while the terminal is attached
// and focus is in the session view but not in a field, or nowhere after a click in the view, goes to
// the terminal and gives it focus, so a paste never just vanishes; not while a modal dialog is open (W151).
//
// A session that isn't running asks first, as an inline confirmation under the bar (W24): Cancel
// takes focus, and goes back to the conversation; "Restart and attach" stays busy until the attach
// has started or failed.
//
// Once attached, the terminal takes focus if the view says it may: only right after you asked for it
// in this page, and while focus is still in the view (focusGesture.ts, W57). Attach again and a
// confirmed restart are asked for here, so it tells the view of each (onAsk). A terminal the view
// opened on by stepping (j, k, ↑, ↓) waits --pw-delay-attach before it attaches, so a session only
// passed through is never attached, and doesn't take focus when it does, so the next step is still a
// step (W54). It shows "Attaching…" while it waits.
//
// Reconnecting (W206, spike 024): once attached, a connection that drops without saying why, as when
// pitwall restarts or the Mac sleeps, is opened again by itself with the page connection's backoff
// (startReconnectingAttach, attach.ts). The badge says "Reconnecting…" and the screen keeps the last
// picture until the new attach repaints it. A reconnect never takes focus: focus in the screen when it
// drops goes to the Terminal tab, as F6 sends it, and keys go nowhere, while it reconnects and after,
// until you click the screen or Tab to it (the review's M1), so a stray Enter can't approve a permission
// prompt raised while it was away (W57's intent). When reconnecting gives up, or the connection closed
// before the first attach, a click in the screen that isn't the end of a drag-select, or a key while it
// has focus, does what Attach again does: that key is swallowed and counts as the gesture (focusGesture.ts).
//
// Keys that detach (W206): `claude attach` detaches on Ctrl+Z, and on a second Ctrl+C or Ctrl+D. In
// pitwall, leaving the tab is the detach (Phil, 2026-12-10), so Ctrl+Z never reaches the session, and
// a Ctrl+C or Ctrl+D within DETACH_WINDOW_MS of one that did is swallowed. The first still interrupts.
//
// Claude Code's agent view (W258): ← at an empty prompt in `claude attach` leaves the session for the
// agent view, which lists every background session on the machine, where space replies to one, Ctrl+X
// removes one and typing starts a new one. The Terminal tab is for one session, so while the view
// shows, spotted by the terminal title it sets (isAgentViewTitle), no key or paste reaches it: Esc, or
// Back to this session, attaches to this session again, as Attach again does. Claude Code has no way to
// turn the view off for `claude attach` alone: `disableAgentView` turns off `claude attach` too.

import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ATTACH_COMMAND, attachSocketUrl, endMessage, startReconnectingAttach, type AttachEnd, type AttachEnv, type AttachSession, type AttachStatus, type EndNotice } from '../attach.js';
import { isAgentViewTitle } from '../../../src/shared/agentView.js';
import { isComposing } from '../composing.js';
import { plainText } from '../format.js';
import type { BadgeLook } from '../sessions.js';
import { ATTACH_DELAY_MS, cssTime } from '../timing.js';
import type { XtermOptions } from '../xterm.js';
import { Alert, Detail } from './Alert.js';
import { Badge, type BadgeProps } from './Badge.js';
import { Button } from './Button.js';
import { FileLinksContext } from './FileLinks.js';
import { InlineConfirm } from './InlineConfirm.js';
import { KeyCaps, modEnter, usesCommandKey } from './KeyCaps.js';
import { Tooltip } from './Tooltip.js';
import { AUTO_ASK_LABEL, AUTO_ASK_TIP, autoBarText, CLEAR_RESUME_LABEL, CLEAR_RESUME_TIP, CLEARED_BAR_TEXT, clearResumeWaitNote, HANDED_OFF_LABEL, PINNED_CONTINUE_LABEL, startedInFolderText } from '../spinOff.js';
import { isSessionClearing, useClearAndContinue, type OnCleared } from '../useClearAndContinue.js';
import './Terminal.css';

/** The restart confirmation: open, or busy once confirmed, until the attach has started or failed. */
export type RestartPhase = 'asking' | 'restarting';

export const RESTART = {
  question: 'Restart and attach?',
  consequence: 'This session has finished, or its process has exited. Attaching restarts it.',
  confirm: 'Restart and attach',
  busy: 'Restarting…',
} as const;

/** The key that leaves the terminal, for the Terminal tab (6.1 rule 14, 6.2). */
export const LEAVE_KEY = 'F6';

/**
 * The bar's hint while it's attached and the screen doesn't have focus (W57): what's typed goes
 * elsewhere until you click the screen or Tab to it, as after a reload, a step, or F6.
 */
export const TYPE_HINT = 'Click the terminal, or Tab to it, to type to the session';

/** What the view needs from a terminal. createXterm() (xterm.ts) is the real one. */
export interface TerminalHandle {
  readonly cols: number;
  readonly rows: number;
  /** PTY output, as UTF-8 bytes. */
  write(data: Uint8Array): void;
  /** Keystrokes and pastes. */
  onData(listener: (data: string) => void): void;
  /** Pastes text as xterm.js does, bracketed when the program asked for it; it arrives through onData. */
  paste(data: string): void;
  /** Resizes the terminal to fill its container. */
  fit(): void;
  focus(): void;
  /** Whether text is selected in it, so a click that ends a drag-select doesn't attach again (W206 review, L1). */
  hasSelection?(): boolean;
  /** The title the program sets (OSC 0 or 2), each time it sets one (W258). */
  onTitleChange?(listener: (title: string) => void): void;
  dispose(): void;
}

/** Whether a terminal title is Claude Code's agent view's (W258); shared with Clear and continue's PTY (W260). */
export { isAgentViewTitle };

/** xterm.js (xterm.ts), loaded on first use so the dashboard doesn't download it up front. */
async function createTerminal(container: HTMLElement, options: XtermOptions): Promise<TerminalHandle> {
  return (await import('../xterm.js')).createXterm(container, options);
}

/** A notice's text, with `claude attach` in code style wherever it's named, then the server's reason as its detail. */
function NoticeText({ notice }: { notice: EndNotice }): ReactNode {
  const parts = plainText(notice.text).split(ATTACH_COMMAND);
  return (
    <>
      {parts.map((part, index) => (
        <span key={index}>
          {index > 0 && <code>{ATTACH_COMMAND}</code>}
          {part}
        </span>
      ))}
      {notice.detail !== undefined && (
        <>
          {' '}
          <Detail>{plainText(notice.detail)}</Detail>
        </>
      )}
    </>
  );
}

/** The bar's status badge for each attach status (4: Terminal). */
export const STATUS_BADGES: Record<AttachStatus['kind'], { label: string; look: BadgeLook; lead?: BadgeProps['lead'] }> = {
  connecting: { label: 'Attaching…', look: 'subtle-neutral', lead: 'spinner' },
  reconnecting: { label: 'Reconnecting…', look: 'subtle-neutral', lead: 'spinner' },
  attached: { label: 'Attached', look: 'subtle-success', lead: 'dot' },
  ended: { label: 'Detached', look: 'subtle-neutral' },
  'confirm-restart': { label: 'Not running', look: 'outline' },
};

/**
 * A notice's tone: neutral when `claude attach` ended as it should (it exited cleanly, as it does
 * when you detach inside it), danger when it failed: a non-zero exit, the server refusing or
 * failing, too many attached, the proof refused, or the connection lost.
 */
export function noticeTone(end: AttachEnd): 'neutral' | 'danger' {
  return end.kind === 'detached' || end.kind === 'not-running' || (end.kind === 'exit' && (end.code === null || end.code === 0)) ? 'neutral' : 'danger';
}

/**
 * Whether a click in the screen, or a key while it has focus, attaches again after this end (W206): a
 * connection that closed, a reconnect that found the process gone (which then asks before restarting),
 * or `claude attach` ending cleanly. Not a failure that would fail the same way again.
 */
export function attachesOnGesture(end: AttachEnd): boolean {
  return end.kind === 'closed' || end.kind === 'not-running' || (end.kind === 'exit' && (end.code === null || end.code === 0));
}

/**
 * How long after a Ctrl+C or Ctrl+D reaches the session another is swallowed (W206), since `claude
 * attach` detaches on the second ("ctrl+c again to detach"). Claude Code doesn't document its own
 * window; this is longer than a double press, so the one that would detach never gets through.
 */
export const DETACH_WINDOW_MS = 5_000;

/** The physical keys for Ctrl+Z, Ctrl+C and Ctrl+D, for a layout whose letters aren't Latin. */
const CTRL_CODES: Readonly<Record<string, string>> = { KeyZ: 'z', KeyC: 'c', KeyD: 'd' };

/**
 * Ctrl with Z, C or D and no other modifier, not while an input method composes. A Latin letter is
 * read from `key`, so Dvorak's or AZERTY's letters count where they are; any other, such as a Cyrillic
 * or Greek layout's, from `code`, the physical key, since xterm.js sends the control character for it
 * from the key's code too (W206 review, L3).
 */
function ctrlLetter(event: KeyboardEvent): string | undefined {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || isComposing(event)) return undefined;
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) return key === 'z' || key === 'c' || key === 'd' ? key : undefined;
  return Object.hasOwn(CTRL_CODES, event.code) ? CTRL_CODES[event.code] : undefined;
}

/** How far the pointer may move between press and click for the click to attach again (W206 review, L1), in CSS pixels. */
const CLICK_SLOP_PX = 4;

/** A key that never attaches again by itself: a modifier alone, Tab, Escape (which leaves), or one with ⌘, the browser's. F6 leaves. */
function isGestureKey(event: KeyboardEvent): boolean {
  return !['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape'].includes(event.key) && !event.metaKey && !isComposing(event);
}

/** Ignores F6 with a modifier, which goes to the terminal like any other key. */
function isLeaveKey(event: KeyboardEvent): boolean {
  return event.key === LEAVE_KEY && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

/**
 * What Shift+Enter sends: a line feed, which is Ctrl+J. Claude Code's terminal docs give Ctrl+J as
 * the way to add a line break without submitting, in every terminal with no setup
 * (code.claude.com/docs/en/terminal-config, "Enter multiline prompts"). xterm.js sends a carriage
 * return for Enter with or without Shift, and that submits.
 */
export const NEW_LINE = '\n';

/** What the Terminal tab says while Claude Code's agent view shows in it (W258). */
export const AGENT_VIEW_TEXT =
  "Claude Code's agent view opened here. It lists every background session, so pitwall sends it no keys. Press Esc, or Back to this session, to attach to this session again.";

/** RIS, a full reset, written before a reconnect's repaint (W206). */
const RESET = new TextEncoder().encode('\u001bc');

/**
 * Shift+Enter with no other modifier, and not while an input method composes. With Ctrl, Alt or ⌘
 * too, or while composing, it goes to xterm.js like any other key.
 */
function isNewLineKey(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !isComposing(event);
}

/**
 * What ⌘ with Backspace, ← or → sends (W151): Ctrl+U, Ctrl+A and Ctrl+E, the readline keys Claude
 * Code's prompt and shells share for delete to the line's start, the line's start and its end. The
 * same as iTerm2's "Natural Text Editing" preset. xterm.js 6.0.0 sends a plain Backspace's DEL for
 * ⌘+Backspace, and nothing for ⌘+← or ⌘+→.
 */
export const LINE_EDIT_KEYS: Readonly<Record<string, string>> = {
  Backspace: '\u0015',
  ArrowLeft: '\u0001',
  ArrowRight: '\u0005',
};

/**
 * The bytes for ⌘ (Meta) with Backspace, ← or →, and no other modifier, not while an input method
 * composes; undefined for any other key, which goes to xterm.js.
 */
export function lineEditKey(event: KeyboardEvent): string | undefined {
  if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || isComposing(event)) return undefined;
  return Object.hasOwn(LINE_EDIT_KEYS, event.key) ? LINE_EDIT_KEYS[event.key] : undefined;
}

/** Whether focus is in a field of its own, which keeps its paste. */
function isEditable(element: Element): boolean {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  return (element instanceof HTMLElement && element.isContentEditable) || element.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/**
 * Whether a paste with focus on `active` goes to the terminal in `screen` (W151): only when the screen
 * is shown, not in a hidden root tab's view, and no modal dialog or the repo drawer is open (the rule
 * the dashboard's shortcuts follow); and focus is in the same session view, but not in the screen,
 * whose own paste xterm.js handles, in a field, which keeps its own, or in the message box's footer,
 * whose paste is the message box's; or focus is nowhere (the page's body) and the last click wasn't
 * outside the view (`clickedOutside`), since a click on text in the session list or the supervisor
 * leaves focus nowhere too. Focus anywhere else, such as the session list or the supervisor, keeps its
 * paste.
 */
export function pasteGoesToTerminal(active: Element | null, screen: HTMLElement, clickedOutside = false): boolean {
  if (!screen.isConnected || screen.closest('[hidden]') !== null) return false;
  const doc = screen.ownerDocument;
  if (doc.querySelector('[aria-modal="true"]') !== null) return false;
  if (active === null || active === doc.body || active === doc.documentElement) return !clickedOutside;
  if (screen.contains(active) || isEditable(active) || active.closest('.session-view-foot') !== null) return false;
  const view = screen.closest('.session-view');
  return view !== null && view.contains(active);
}

/**
 * Clear context and resume's shortcut on the Terminal tab (W217 option B): ⌘ ↵ on Apple platforms, Ctrl ↵
 * elsewhere, the design system's "submit" pair (modEnter()), with no other modifier and not while an input
 * method composes. It runs Clear context and resume only with focus on the Terminal tab outside the screen,
 * where pasteGoesToTerminal() sends a paste: the tab itself, as F6 leaves it, or the bar. In the screen it
 * does nothing and never reaches the session, whether or not the button shows: xterm.js would send it as a
 * plain Enter, and ⌘ ↵ is pitwall's submit key elsewhere, so a reply typed in the screen and sent with it
 * would otherwise be replaced by /clear and the hand-off prompt (W217's review).
 */
export function isClearKey(event: KeyboardEvent, command = usesCommandKey()): boolean {
  if (event.key !== 'Enter' || event.altKey || event.shiftKey || isComposing(event)) return false;
  return command ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

/** The session has handed off and Clear and continue can type into it (canClearAndContinue()): the bar offers it. */
export interface TerminalHandoff {
  /** The proposal's key, which the server checks against the session's current one. */
  key: string;
  /** The session's name, as plain text, for the toast. */
  from: string;
  /** Why it's off now (clearWaitReason()), or undefined when the job is idle. */
  wait?: string | undefined;
  /** While it's on: that the job's Monitors keep running after the /clear (W262, clearKeepsNote()). */
  keeps?: string | undefined;
  /** W238: the job is pinned to a worktree, so the button starts a new session where it started; what it does (pinnedContinueNote()). */
  pinned?: string | undefined;
  onCleared: OnCleared;
  /** An `auto` thread's wait (W217 option A, the review's L1): when it continues, and the switch to Ask that stops it. */
  auto?: { at: string; onAsk: () => void } | undefined;
}

/** Clear context and resume's tooltip on the bar: the cards' text, and where its shortcut works (isClearKey()). */
const CLEAR_SHORTCUT_TIP = 'The shortcut works from the Terminal tab or this bar (F6 leaves the screen), not in the screen.';
export const CLEAR_RESUME_BAR_TIP = `${CLEAR_RESUME_TIP} ${CLEAR_SHORTCUT_TIP}`;

export interface SessionTerminalProps {
  sessionId: string;
  /** The token and socket factory for the attach. The view shows the Terminal tab only when it has one. */
  env: AttachEnv;
  /** Leaves the terminal for the conversation. Unmounting detaches. */
  onClose: () => void;
  /** F6 in the terminal: focus goes to the Terminal tab, and the terminal stays attached. */
  onLeave?: () => void;
  /** Each status as it changes, for the Terminal tab's dot and Escape's layering in the session view. */
  onStatus?: (status: AttachStatus) => void;
  /** The restart confirmation's phase as it changes, for Escape's layering in the session view. */
  onRestartChange?: (phase: RestartPhase | undefined) => void;
  /**
   * Opened by stepping onto the session (W54): the first attach starts only once --pw-delay-attach has
   * passed with the terminal still open, and doesn't take focus. Read as the terminal opens. Attach
   * again starts at once.
   */
  wait?: boolean;
  /** Whether the terminal may take focus now that it has attached. Always, unless this says no. */
  canFocus?: () => boolean;
  /**
   * Attach again, or a confirmed Restart and attach, with the element pressed when there's one: asked
   * for in this page, so the view lets the attach that follows take focus (W57).
   */
  onAsk?: (target: Element | undefined) => void;
  /** The id for the hint that says how to type to it, which the view's Terminal tab is described by (W57). */
  typeHintId?: string;
  /** The session's own hand-off, when Clear and continue can type into it: "Handed off" and Clear context and resume on the bar (W217). */
  handoff?: TerminalHandoff | undefined;
}

export function SessionTerminal({ sessionId, env, onClose, onLeave, onStatus, onRestartChange, wait = false, canFocus, onAsk, typeHintId, handoff }: SessionTerminalProps) {
  // The box xterm.js opens in, inside the screen's padding: what the fit addon measures, and what a
  // resize is watched on (W74).
  const container = useRef<HTMLDivElement>(null);
  // The F6 hint, which describes xterm.js's textarea, so a screen reader in the terminal hears how to leave.
  const hintId = useId();
  const ownTypeHintId = useId();
  // Clear context and resume (W217 option B): Clear and continue's one path, the cards' too.
  const handoffWaitId = useId();
  const { clearing, run: runClear } = useClearAndContinue(handoff?.onCleared);
  const [clearError, setClearError] = useState<{ key: string; text: string }>();
  const [clearedKey, setClearedKey] = useState<string>();
  // W238: what the bar says once a pinned job carried on in a new session, instead of "Cleared and sent the prompt".
  const [startedText, setStartedText] = useState<string>();
  const handoffKey = handoff?.key;
  // Not while a click is clearing it: the job's own /clear changes its state, and the reason would flash up (W232's review).
  const handoffWaitShown = handoff?.wait !== undefined && !clearing;
  // After a click that clears it, the button gives way to "Cleared…": focus goes to the Terminal tab, as F6 sends it, not to the page's body.
  const refocusAfterClear = useRef(false);
  const clearResume = async () => {
    if (!handoff || handoff.wait !== undefined || clearedKey === handoff.key) return;
    const { key } = handoff;
    setClearError(undefined);
    const outcome = await runClear(sessionId, key, handoff.from);
    if (outcome?.kind === 'failed') setClearError({ key, text: outcome.error });
    else if (outcome?.kind === 'cleared' || outcome?.kind === 'started') {
      const active = document.activeElement;
      refocusAfterClear.current = active !== null && active.closest('[data-clear-resume]') !== null;
      setStartedText(outcome.kind === 'started' ? startedInFolderText(handoff.from, outcome.started) : undefined);
      setClearedKey(key);
    }
  };
  const clearResumeRef = useRef(clearResume);
  clearResumeRef.current = clearResume;
  // Whether focus is in the screen, xterm.js's textarea, for which hint the bar shows.
  const [focused, setFocused] = useState(false);
  const onAskRef = useRef(onAsk);
  onAskRef.current = onAsk;
  // Files named in the output open in an editor (W211); read at the click, so the terminal needn't be made again for it.
  const fileLinks = useContext(FileLinksContext);
  const fileLinksRef = useRef(fileLinks);
  fileLinksRef.current = fileLinks;
  const session = useRef<AttachSession | undefined>(undefined);
  // The open terminal, for a paste from outside it (W151).
  const screenTerminal = useRef<TerminalHandle | undefined>(undefined);
  const [status, setStatus] = useState<AttachStatus>({ kind: 'connecting' });
  // For the screen's key handler, which is set once.
  const statusRef = useRef(status);
  statusRef.current = status;
  // When the last Ctrl+C or Ctrl+D reached the session (W206).
  const lastInterrupt = useRef<number | undefined>(undefined);
  // After a dropped connection, keys go nowhere until you click the screen or Tab to it once it has
  // attached again (W206 review, M1). W57's rule for a first attach is that only a gesture in this page
  // puts keys into the session; a reconnect is no gesture, and the screen it repaints may show a prompt,
  // a permission one too, raised while it was away. Without this, a key typed just before the repaint,
  // or an Enter before you've read the new screen, would go in, and could approve something.
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  const hold = (on: boolean) => {
    heldRef.current = on;
    setHeld(on);
  };
  const holdRef = useRef(hold);
  holdRef.current = hold;
  // Claude Code's agent view shows in the screen (W258): no key or paste reaches it.
  const [agentView, setAgentView] = useState(false);
  const agentViewRef = useRef(false);
  const showAgentView = (on: boolean) => {
    agentViewRef.current = on;
    setAgentView(on);
  };
  const agentViewSetRef = useRef(showAgentView);
  agentViewSetRef.current = showAgentView;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  /**
   * Sends keys to the session, unless they're held after a reconnect, the agent view shows, or Clear and
   * continue is typing /clear and the prompt into it from any place on the page (W217's review), which a
   * key of yours would land in the middle of.
   */
  const sendRef = useRef((data: string) => {
    if (!heldRef.current && !agentViewRef.current && !isSessionClearing(sessionIdRef.current)) session.current?.input(data);
  });
  // Where the last press in the screen was, so a click that ends a drag doesn't attach again (L1).
  const pressedAt = useRef<{ x: number; y: number } | undefined>(undefined);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  const canFocusRef = useRef(canFocus);
  canFocusRef.current = canFocus;
  // Read once, for the first attach: a later change, as the view's own state settles, starts nothing over.
  const waits = useRef(wait);
  // This attach waited, and so takes no focus, until a confirmed restart asks for it.
  const quiet = useRef(false);
  useEffect(() => {
    onStatusRef.current?.(status);
  }, [status]);
  // Bumped by "Attach again", which starts over with a new terminal and socket.
  const [attempt, setAttempt] = useState(0);
  // Confirmed, and waiting for the attach to start or fail.
  const [restarting, setRestarting] = useState(false);
  const attachAgain = useRef<HTMLButtonElement>(null);
  // Attach again, from the button, or a click or key in the screen after a dropped connection (W206): asked for, so it may take focus.
  const reattach = () => {
    onAskRef.current?.(container.current ?? undefined);
    setAttempt((count) => count + 1);
  };
  const reattachRef = useRef(reattach);
  reattachRef.current = reattach;
  const phase: RestartPhase | undefined =
    status.kind === 'confirm-restart' ? 'asking' : restarting && status.kind === 'connecting' ? 'restarting' : undefined;
  const onRestartRef = useRef(onRestartChange);
  onRestartRef.current = onRestartChange;
  useEffect(() => {
    onRestartRef.current?.(phase);
  }, [phase]);
  useEffect(() => () => onRestartRef.current?.(undefined), []);
  // The restart has started or failed. Attached, the terminal takes focus; ended, Attach again does,
  // since the busy button that had it has gone.
  useEffect(() => {
    if (!restarting || status.kind === 'connecting') return;
    setRestarting(false);
    if (status.kind === 'ended') attachAgain.current?.focus();
  }, [restarting, status]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    let disposed = false;
    let terminal: TerminalHandle | undefined;
    let observer: ResizeObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Whether the wait, if any, is over; and whether this run has started its attach.
    let waited = true;
    let started = false;
    setStatus({ kind: 'connecting' });
    // A new screen, which has no focus yet: the last one's went with it, with or without a blur.
    setFocused(false);
    // A new attach was asked for: nothing to hold, and a new `claude attach` opens on the session.
    holdRef.current(false);
    agentViewSetRef.current(false);
    // Only the first attempt waits: Attach again is asked for.
    quiet.current = attempt === 0 && waits.current;

    /** Attaches once the terminal is there and the wait is over, whichever comes last. */
    const begin = () => {
      const created = terminal;
      if (disposed || started || !waited || !created) return;
      started = true;
      session.current = startReconnectingAttach({
        url: attachSocketUrl(env.host),
        token: env.token,
        sessionId,
        createSocket: env.createSocket,
        size: () => ({ cols: created.cols, rows: created.rows }),
        onStatus: (next) => {
          if (disposed) return;
          setStatus(next);
          // A new `claude attach` opens on the session, and an ended one shows nothing (W258).
          agentViewSetRef.current(false);
          if (next.kind === 'reconnecting') {
            // Hold keys from here until a click or Tab after the attach (M1), and take focus off the
            // screen, to the Terminal tab as F6 does, so the next key you type can't go to it.
            holdRef.current(true);
            const active = document.activeElement;
            if (active !== null && element.contains(active)) {
              if (onLeaveRef.current) onLeaveRef.current();
              else if (active instanceof HTMLElement) active.blur();
            }
          }
          if (next.kind === 'attached') {
            // A new `claude attach` process, whose double-press count starts over (W206 review, L2):
            // a Ctrl+C sent to the last one doesn't swallow the first one to this one.
            lastInterrupt.current = undefined;
            // A first attach, or a confirmed restart, was asked for: nothing to hold.
            if (!next.reconnected) holdRef.current(false);
            // A reconnect repaints the whole screen: start it from a clean one (RIS), not on top of the old picture.
            if (next.reconnected) created.write(RESET);
            // The panel may have changed size while the socket was opening.
            created.fit();
            session.current?.resize(created.cols, created.rows);
            // A reconnect never takes focus (W206); focus the screen already had stays.
            if (!next.reconnected && !quiet.current && (canFocusRef.current?.() ?? true)) created.focus();
          }
        },
        onOutput: (data) => created.write(data),
      });
    };

    // Stepped onto: attach once the session has stayed open for the delay, counted from when the
    // terminal opened, while it loads. Moving on unmounts the view, which clears the timer, so nothing
    // attaches for a session only passed through.
    if (quiet.current) {
      waited = false;
      timer = setTimeout(() => {
        timer = undefined;
        waited = true;
        begin();
      }, cssTime(element, '--pw-delay-attach', ATTACH_DELAY_MS));
    }

    Promise.resolve()
      .then(() =>
        createTerminal(element, {
          describedBy: hintId,
          // A font that arrived late changed the cells' size: the session gets the new one.
          onResize: (cols, rows) => session.current?.resize(cols, rows),
          // File links (W211): OSC 8 links to a file and paths in the output, opened through the session view's opener.
          onFileLink: (ref, shown) => fileLinksRef.current?.open(ref, shown),
        }),
      )
      .then(
        (created) => {
          if (disposed) {
            created.dispose();
            return;
          }
          terminal = created;
          screenTerminal.current = created;
          // Keys before the attach has started go nowhere, as every key does then.
          created.onData((data) => sendRef.current(data));
          // The agent view sets its title as it opens; going back to a session sets another (W258).
          created.onTitleChange?.((title) => {
            if (!disposed) agentViewSetRef.current(isAgentViewTitle(title));
          });
          if (typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(() => {
              created.fit();
              session.current?.resize(created.cols, created.rows);
            });
            observer.observe(element);
          }
          begin();
        },
        () => {
          if (!disposed) setStatus({ kind: 'ended', end: { kind: 'error', error: "the terminal couldn't be loaded." } });
        },
      );

    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      observer?.disconnect();
      session.current?.detach();
      session.current = undefined;
      screenTerminal.current = undefined;
      terminal?.dispose();
    };
  }, [env, sessionId, attempt, hintId]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    // F6 and Shift+Enter, before xterm.js sees them: capturing on the screen runs ahead of xterm.js's
    // own listener on its textarea. Cancelling the keydown also stops the keypress and the textarea's
    // input that would follow it.
    const onScreenKey = (event: KeyboardEvent) => {
      const current = statusRef.current;
      if (current.kind === 'ended' && attachesOnGesture(current.end) && !isLeaveKey(event) && isGestureKey(event)) {
        // The fallback (W206): this key attaches again, as Attach again does, and goes no further.
        event.preventDefault();
        event.stopPropagation();
        reattachRef.current();
        return;
      }
      if (agentViewRef.current && event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        // Out of the agent view, back to this session, by attaching again (W258). Nothing reaches the view.
        event.preventDefault();
        event.stopPropagation();
        reattachRef.current();
        return;
      }
      const letter = ctrlLetter(event);
      if (letter !== undefined) {
        const now = Date.now();
        const second = (letter === 'c' || letter === 'd') && lastInterrupt.current !== undefined && now - lastInterrupt.current < DETACH_WINDOW_MS;
        if (letter === 'z' || second) {
          // Ctrl+Z, and a second Ctrl+C or Ctrl+D, would detach `claude attach`: they never reach the session (W206).
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        // The first Ctrl+C or Ctrl+D goes on to xterm.js, and to the session if it's attached and keys aren't held.
        if (current.kind === 'attached' && !heldRef.current) lastInterrupt.current = now;
        return;
      }
      if (isLeaveKey(event)) {
        // F6 never reaches the session.
        event.preventDefault();
        event.stopPropagation();
        onLeaveRef.current?.();
      } else if (isNewLineKey(event)) {
        // A line feed alone, never xterm.js's carriage return too. Held down, it repeats as Enter
        // does: one line feed for each keydown, the repeats included. Before the attach has started,
        // or after it has ended, it goes nowhere, as every key does then.
        event.preventDefault();
        event.stopPropagation();
        sendRef.current(NEW_LINE);
      } else {
        // ⌘+Backspace, ⌘+← and ⌘+→, as a Mac text field has them (W151); before the attach has
        // started, or after it has ended, they go nowhere, as every key does then.
        const edit = lineEditKey(event);
        if (edit === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        sendRef.current(edit);
      }
    };
    // Escape belongs to the terminal (it interrupts Claude), so it doesn't close the view.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') event.preventDefault();
    };
    element.addEventListener('keydown', onScreenKey, true);
    element.addEventListener('keydown', onKey);
    return () => {
      element.removeEventListener('keydown', onScreenKey, true);
      element.removeEventListener('keydown', onKey);
    };
  }, []);

  // ⌘ ↵ (Ctrl ↵), isClearKey(): captured on the document, ahead of the screen's own listeners and xterm.js.
  // In the screen it does nothing and never reaches the session (W217's review: a reply sent with ⌘ ↵ must
  // not clear the job). With focus where a paste would go to the terminal (pasteGoesToTerminal()), the
  // Terminal tab or the bar, it runs Clear context and resume once when the bar offers it and it's on; a
  // held key's repeats do nothing.
  const offered = useRef(false);
  offered.current = handoff !== undefined;
  useEffect(() => {
    // Where the last click was: outside the session view, a key with focus nowhere stays there, as a paste does.
    let clickedOutside = false;
    const onPointer = (event: PointerEvent) => {
      const view = container.current?.closest('.session-view');
      clickedOutside = !(event.target instanceof Node && view?.contains(event.target));
    };
    const onKey = (event: KeyboardEvent) => {
      const screen = container.current;
      if (!screen || !isClearKey(event)) return;
      const active = document.activeElement;
      const inScreen = (event.target instanceof Node && screen.contains(event.target)) || (active !== null && screen.contains(active));
      if (inScreen) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.defaultPrevented || !offered.current || !pasteGoesToTerminal(active, screen, clickedOutside)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void clearResumeRef.current();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);

  // Once a click has cleared it, focus goes to the Terminal tab, as F6 sends it (onLeave), if it was left on the page's body.
  useEffect(() => {
    if (clearedKey === undefined || !refocusAfterClear.current) return;
    refocusAfterClear.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) onLeaveRef.current?.();
  }, [clearedKey]);

  // A paste while it's attached and focus isn't in the screen: to the terminal, which takes focus,
  // when pasteGoesToTerminal() says so (W151). A paste in the screen is xterm.js's own, and stops there.
  const attached = status.kind === 'attached';
  useEffect(() => {
    if (!attached) return;
    // Where the last click since the attach was: outside the session view, a paste with focus nowhere stays there.
    let clickedOutside = false;
    const onPointer = (event: PointerEvent) => {
      const view = container.current?.closest('.session-view');
      clickedOutside = !(event.target instanceof Node && view?.contains(event.target));
    };
    const onPaste = (event: ClipboardEvent) => {
      const element = container.current;
      const terminal = screenTerminal.current;
      if (event.defaultPrevented || !element || !terminal || !pasteGoesToTerminal(document.activeElement, element, clickedOutside)) return;
      const text = event.clipboardData?.getData('text/plain') ?? '';
      if (text === '') return;
      event.preventDefault();
      // A paste is a gesture of its own: it ends a hold after a reconnect (M1).
      holdRef.current(false);
      terminal.paste(text);
      terminal.focus();
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('paste', onPaste);
    };
  }, [attached]);

  const ended = status.kind === 'ended';
  const gestureAttaches = ended && attachesOnGesture(status.end);
  const notice = ended ? endMessage(status.end) : undefined;
  const tone = ended ? noticeTone(status.end) : 'neutral';
  const badge = STATUS_BADGES[status.kind];
  // How to type to it while it's attached and the screen doesn't have focus; F6 otherwise, as before,
  // since the screen takes every key, attached or not.
  // Keys held after a reconnect show it too, with focus in the screen or not (M1).
  const typeHint = status.kind === 'attached' && (!focused || held);

  return (
    <div className="attach">
      <div className="attach-bar">
        {/* A status region, so each change is announced, as the connection badge's is. */}
        <span className="attach-status" data-status={status.kind} role="status">
          <Badge look={badge.look} lead={badge.lead}>
            {badge.label}
          </Badge>
        </span>
        {/*
          One place for both hints: the one that doesn't apply is hidden but keeps its room, so focus
          moving in or out of the screen never changes the bar's size, which would resize the session.
          Plain text, never a live region: it's read in place, and as the Terminal tab's description.
        */}
        <span className="attach-hints">
          <span className="attach-hint" id={hintId} data-shown={!typeHint}>
            <KeyCaps keys={[LEAVE_KEY]} label={LEAVE_KEY} /> to leave the terminal
          </span>
          <span className="attach-hint attach-type-hint" id={typeHintId ?? ownTypeHintId} data-shown={typeHint}>
            {TYPE_HINT}
          </span>
        </span>
        <span className="attach-actions">
          {handoff && (
            <span className="attach-handoff" data-handoff={handoff.key}>
              <span className="attach-handoff-label">{HANDED_OFF_LABEL}</span>
              {handoff.auto !== undefined && clearedKey !== handoff.key && (
                <>
                  <span className="attach-handoff-label" data-auto-continue-bar="">
                    {autoBarText(handoff.auto.at)}
                  </span>
                  <Tooltip content={AUTO_ASK_TIP}>
                    <Button variant="outline" size="sm" data-auto-ask="" onClick={handoff.auto.onAsk}>
                      {AUTO_ASK_LABEL}
                    </Button>
                  </Tooltip>
                </>
              )}
              {clearedKey === handoff.key ? (
                <span className="attach-handoff-label" role="status" data-handoff-cleared="">
                  {startedText ?? CLEARED_BAR_TEXT}
                </span>
              ) : (
                <Tooltip content={handoff.pinned === undefined ? CLEAR_RESUME_BAR_TIP : `${handoff.pinned} ${CLEAR_SHORTCUT_TIP}`} keys={modEnter()}>
                  <Button
                    variant="primary"
                    size="sm"
                    icon="restart"
                    busy={clearing}
                    busyLabel={handoff.pinned === undefined ? 'Clearing…' : 'Starting…'}
                    disabled={handoffWaitShown}
                    aria-describedby={handoffWaitShown ? handoffWaitId : undefined}
                    aria-keyshortcuts={usesCommandKey() ? 'Meta+Enter' : 'Control+Enter'}
                    data-clear-resume=""
                    onClick={() => void clearResume()}
                  >
                    {handoff.pinned === undefined ? CLEAR_RESUME_LABEL : PINNED_CONTINUE_LABEL}
                  </Button>
                </Tooltip>
              )}
            </span>
          )}
          {ended && (
            <Button
              ref={attachAgain}
              variant="ghost"
              size="sm"
              icon="retry"
              onClick={() => {
                onAskRef.current?.(attachAgain.current ?? undefined);
                setAttempt((count) => count + 1);
              }}
            >
              Attach again
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            {ended ? 'Back to the conversation' : 'Detach'}
          </Button>
        </span>
      </div>
      {handoff && handoffWaitShown && clearedKey !== handoff.key && (
        <p className="attach-handoff-note" id={handoffWaitId} data-clear-wait="">
          {clearResumeWaitNote(handoff.wait!)}
        </p>
      )}
      {handoff && !handoffWaitShown && handoff.keeps !== undefined && clearedKey !== handoff.key && (
        <p className="attach-handoff-note" data-clear-keeps="">
          {handoff.keeps}
        </p>
      )}
      {handoff && clearError !== undefined && clearError.key === handoffKey && (
        <Alert tone="danger" role="alert" className="attach-notice attach-handoff-error">
          {clearError.text}
        </Alert>
      )}
      {phase && (
        <InlineConfirm
          question={RESTART.question}
          consequence={RESTART.consequence}
          confirmLabel={RESTART.confirm}
          busyLabel={RESTART.busy}
          icon="restart"
          variant="primary"
          tone="warning"
          role="alertdialog"
          busy={phase === 'restarting'}
          onConfirm={() => {
            setRestarting(true);
            // Asked for: the terminal takes focus once it's attached, as Restart and attach had it.
            quiet.current = false;
            onAskRef.current?.(undefined);
            session.current?.confirmRestart();
          }}
          onCancel={onClose}
        />
      )}
      {agentView && status.kind === 'attached' && (
        <Alert
          tone="warning"
          role="status"
          className="attach-notice attach-agent-view"
          actions={
            <Button variant="outline" size="sm" icon="retry" onClick={() => reattachRef.current()}>
              Back to this session
            </Button>
          }
        >
          {AGENT_VIEW_TEXT}
        </Alert>
      )}
      {notice && (
        // It arrives live: an alert when it failed, a status when it ended as asked (4: Alerts and banners).
        <Alert tone={tone} role={tone === 'danger' ? 'alert' : 'status'} className="attach-notice">
          <NoticeText notice={notice} />
        </Alert>
      )}
      {/*
        The screen: its padding, edge and fill on the outer box, and xterm.js in a box of its own that
        fills the outer one's content box, with no padding (W74). The fit addon sizes the terminal to
        its parent's computed height and width, less only the terminal element's own padding: given
        the outer box, whose padding the page's border-box sizing counts in, it took up to 12 px more
        than there's room for, so the last row ran into the padding and was cut off, and the last
        column ran under the scrollbar's track.
      */}
      <div
        className="attach-terminal"
        data-reattach={gestureAttaches || undefined}
        onPointerDown={(event) => {
          pressedAt.current = { x: event.clientX, y: event.clientY };
          // A press in the screen once it has attached again is the gesture that ends a hold (M1).
          if (statusRef.current.kind === 'attached') hold(false);
        }}
        onClick={(event) => {
          // The fallback (W206): a click in the screen does what Attach again does. Not one that ends a
          // drag-select, or leaves text selected, which you meant to copy (W206 review, L1).
          if (!gestureAttaches) return;
          const from = pressedAt.current;
          pressedAt.current = undefined;
          const moved = from !== undefined && Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_SLOP_PX;
          if (moved || screenTerminal.current?.hasSelection?.() === true) return;
          reattachRef.current();
        }}
        onFocus={() => {
          setFocused(true);
          // Tabbing or clicking to the screen once it has attached again ends a hold (M1). Nothing in a
          // reconnect focuses it: focus that arrives then came from you.
          if (statusRef.current.kind === 'attached') hold(false);
        }}
        onBlur={(event) => setFocused(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))}
      >
        <div className="attach-terminal-fit" ref={container} />
      </div>
    </div>
  );
}
