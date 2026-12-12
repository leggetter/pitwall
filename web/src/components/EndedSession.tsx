// An ended interactive session in its view (W67; docs/design-system.md, 4: Session view: header, tabs
// and footer). Its Claude Code process has exited, as when its terminal closed or the Mac restarted,
// so there's nothing to attach to or message: where the message box would be, a note says so, with
// Resume in background, which resumes it with `claude --resume <id> --bg` through resumePath() (spike
// 006), and Copy command, which copies the command that resumes it in a terminal (resumeCommand()).
// A session whose directory has gone has the note alone: Claude Code resumes a session in its own
// directory. One whose directory's path has a `'` or `\` has Resume in background alone, and its note
// says why there's no command to copy (W87). The actions menu has both too (SessionView.tsx).
//
// Resume in background is busy while its request is out, and stays busy once Claude Code has resumed
// it, until the snapshot lists the session as running, or RESUME_LISTED_MS has passed. Resumed, a
// toast says so, and the view shows it as the background session it now is, whether the snapshot
// lists it as running before the server answers or after. Refused, an inline alert above the buttons
// says why: the server's or Claude Code's message, whatever the status, or the command to run when
// there's one, as New session's trust failure has it. A copy Claude Code started instead is a warning
// in the server's words, and an error toast too, which outlives the footer: the next snapshot most
// likely lists the session as running, which takes the footer away, and the copy keeps running. A
// result that arrives after the view has gone is a toast naming the session, as Stop and Remove's is.
//
// Since W107 a background session that isn't running, stopped or finished, has Resume in background
// too, through the same route, which wakes it under its own short id: its footer is this one, with
// the background note in the ended note's place and no Copy command.

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { SessionSummary } from '../../../src/shared/protocol.js';
import { ApiContext } from '../api.js';
import { couldNot, plainText } from '../format.js';
import { resumeSession, type ResumeOutcome } from '../spawn.js';
import { Alert, Detail } from './Alert.js';
import { Button } from './Button.js';
import { CopyCommand } from './CopyCommand.js';
import { useToast, type ToastInput } from './Toast.js';
import { TrustFolder } from './TrustFolder.js';
import '../actions.css';

/** The footer's note, where an interactive session has its message box. */
export const ENDED_NOTE = 'It ended when its Claude Code process exited. Resume it here in the background, or copy the command that resumes it in a terminal.';
/**
 * The note for one with no command to copy (resumeCommand()), as for a directory whose path has a `'`
 * or `\`, which zsh and bash read one way inside single quotes and fish another (W87). The server
 * lists no ended session that has none for any other reason. The `'` and `\` are in code style. It
 * covers the trust command too: a refused resume's alert for such a path has Claude Code's line alone.
 */
export const ENDED_NO_COMMAND_NOTE =
  "It ended when its Claude Code process exited. Resume it here in the background; its directory's path has a ' or \\, which shells don't all read the same way, so there's no command to copy.";
/** The note for one whose directory has gone (`cwdMissing`), which can't be resumed. */
export const ENDED_GONE_NOTE = "It ended when its Claude Code process exited, and its directory no longer exists, so it can't be resumed.";
/** The primary action's label, in the footer and the actions menu, and its busy label. */
export const RESUME_LABEL = 'Resume in background';
export const RESUMING = 'Resuming…';
/** The footer's secondary action. The actions menu calls it Copy resume command, beside Copy session ID. */
export const COPY_COMMAND_LABEL = 'Copy command';
export const COPY_RESUME_COMMAND = 'Copy resume command';
/** The toast once Claude Code has resumed it. */
export const resumedText = (name: string) => `Resumed ${plainText(name)} in the background.`;
/** pitwall's sentence before Claude Code's or the server's reason. */
export const RESUME_REFUSED = "Couldn't resume the session.";
/** The sentence before a command the server says to run, as New session's trust failure has it. */
export const RESUME_HINT_TEXT = "pitwall never trusts a directory for you. Run this in a terminal, accept Claude Code's trust prompt, then resume it again:";
/**
 * The warning's title when Claude Code started a copy instead. Its body is the server's message alone,
 * which is pitwall's own sentence and already names the copy and what to do about it (W66).
 */
export const COPY_STARTED = 'Claude Code started a copy instead';
/** How the server's sentence for a copy starts (W196). */
const NOT_RESUMED = 'Not resumed: ';

/**
 * How long a resumed session's button stays busy while the snapshot still lists it as ended: three of
 * the index's default 5 s polls (DEFAULT_POLL_INTERVAL_MS). After that it's Resume in background again.
 */
export const RESUME_LISTED_MS = 15_000;

/**
 * How long the page keeps a Resume press whose view went without ending it (W230's Resume case): the view
 * a follow replaces, or one you left while it waited. Past this, a follow from that view isn't the press's.
 */
export const RESUME_FOLLOW_MS = 60_000;

/** What a resume can come back with that the view shows: why it didn't resume. */
export type ResumeFailure = Extract<ResumeOutcome, { kind: 'copied' | 'refused' | 'failed' }>;

/** 'running' while the request is out; 'waiting' once it resumed, until the snapshot lists it as running. */
export type ResumePhase = 'idle' | 'running' | 'waiting';

export interface Resume {
  phase: ResumePhase;
  /** Why the last one didn't resume, shown in the footer until the next. */
  failure: ResumeFailure | undefined;
  /** Resumes the session, unless a resume is out or waiting. */
  run: () => void;
  /**
   * Takes the press: true if Resume was pressed here and the resume hasn't failed or been given up on
   * since, then false until the next press. The view takes it once the snapshot lists the session as
   * running, before the server's answer or after, to open its Terminal tab, so it can't fire later.
   */
  takePressed: () => boolean;
}

/**
 * The toast for a result that arrived after the view had gone, naming the session, since nothing on
 * screen says which it was; nothing for one the app already shows (unauthorized).
 */
export function resumeToast(name: string, outcome: ResumeOutcome): ToastInput | undefined {
  const named = `resume ${plainText(name)}`;
  switch (outcome.kind) {
    case 'resumed':
      return { tone: 'success', message: resumedText(name) };
    case 'copied':
      // The server's sentence starts "Not resumed:" (W196), which the toast's own start already says.
      if (outcome.error.startsWith(NOT_RESUMED)) return { tone: 'error', message: `${couldNot(named, undefined).replace(/\.$/, ':')} ${plainText(outcome.error.slice(NOT_RESUMED.length))}` };
      return { tone: 'error', message: `${couldNot(named, undefined)} ${plainText(outcome.error)}` };
    case 'refused':
      return { tone: 'error', message: `${couldNot(named, undefined)} ${plainText(outcome.error)}` };
    case 'failed':
      return { tone: 'error', message: couldNot(named, outcome.status) };
    case 'unauthorized':
      return undefined;
  }
}

/** Whether a session isn't running in a way Resume in background brings back: ended (D17), or a background session with no process (W107). */
export function isDormant(session: Pick<SessionSummary, 'ended' | 'kind' | 'alive'>): boolean {
  return session.ended === true || (session.kind === 'background' && !session.alive);
}

/** Resume in background for `session`, an ended interactive session or a background one that isn't running. */
export function useResume(session: SessionSummary, onPressChange?: (pressed: boolean) => void): Resume {
  const api = useContext(ApiContext);
  const toast = useToast();
  const alive = useRef(true);
  const [phase, setPhase] = useState<ResumePhase>('idle');
  const phaseRef = useRef<ResumePhase>('idle');
  const [failure, setFailure] = useState<ResumeFailure>();
  // Set on the press, not on the answer: the snapshot can list the session as running before the server answers.
  const pressed = useRef(false);
  // Told whenever the press starts or ends (W230): the page keeps it past this view, which a Resume that gives the session a
  // new id replaces with the new session's view before the press can open its Terminal tab here.
  const pressChanged = useRef(onPressChange);
  pressChanged.current = onPressChange;
  const press = useCallback((value: boolean) => {
    if (pressed.current !== value) pressChanged.current?.(value);
    pressed.current = value;
  }, []);
  const { sessionId, name } = session;
  // Until it's running again: the snapshot then lists it as a running background session.
  const dormant = isDormant(session);
  const moveTo = useCallback((next: ResumePhase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const takePressed = useCallback(() => {
    const was = pressed.current;
    press(false);
    return was;
  }, [press]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Resumed: busy until the snapshot lists it as running, or RESUME_LISTED_MS has passed.
  useEffect(() => {
    if (phase !== 'waiting') return;
    if (!dormant) {
      moveTo('idle');
      return;
    }
    // Given up on: a listing after this didn't come from the press, as far as the view knows.
    const timer = setTimeout(() => {
      press(false);
      moveTo('idle');
    }, RESUME_LISTED_MS);
    return () => clearTimeout(timer);
  }, [phase, dormant, moveTo, press]);

  const run = useCallback(() => {
    if (phaseRef.current !== 'idle') return;
    setFailure(undefined);
    if (!api) {
      setFailure({ kind: 'failed', error: "This can't be done from here." });
      return;
    }
    moveTo('running');
    press(true);
    void resumeSession(api, sessionId).then((outcome) => {
      if (!alive.current) {
        // The view went while the request was out: the result is a toast from the app's stack, which is still there.
        const gone = resumeToast(name, outcome);
        if (gone) toast(gone);
        return;
      }
      if (outcome.kind === 'resumed') {
        toast({ tone: 'success', message: resumedText(name) });
        // If the snapshot already lists it as running, the wait ends at once.
        moveTo('waiting');
        return;
      }
      press(false);
      moveTo('idle');
      // A copy keeps running whatever the footer does, so it's a toast too, which stays until it's
      // dismissed: the snapshot that lists the session as running takes the footer and its warning
      // away, and may have already. The toast is what announces it (ResumeAlert).
      if (outcome.kind === 'copied' && outcome.removed !== true) {
        const copied = resumeToast(name, outcome);
        if (copied) toast(copied);
      }
      // On 'unauthorized' the app has already replaced the dashboard with the token notice.
      if (outcome.kind !== 'unauthorized') setFailure(outcome);
    });
  }, [api, sessionId, name, toast, moveTo, press]);

  return { phase, failure, run, takePressed };
}

export interface EndedFooterProps {
  session: SessionSummary;
  resume: Resume;
  /** Copies the command that resumes it in a terminal, or undefined when there's none (resumeCommand()). */
  onCopy: (() => void) | undefined;
  /** In place of the ended note: a background session's, which resumes too (W107). */
  note?: ReactNode;
  /**
   * Called as the footer goes with focus inside it, as when the snapshot lists the session as running
   * while Resume in background has focus: the view then says where focus goes, rather than the page.
   */
  onFocusLeaving?: (() => void) | undefined;
}

/**
 * The note, then why the last resume didn't happen, then Copy command and Resume in background, at
 * the right, secondary then primary, as a dialog's footer has them. A missing directory leaves the note.
 */
export function EndedFooter({ session, resume, onCopy, note, onFocusLeaving }: EndedFooterProps) {
  const gone = session.cwdMissing === true;
  const busy = resume.phase !== 'idle';
  const root = useRef<HTMLDivElement>(null);
  const leaving = useRef(onFocusLeaving);
  leaving.current = onFocusLeaving;
  // A layout effect's cleanup runs before React takes the footer out of the page, so focus is still in it.
  useLayoutEffect(() => {
    const node = root.current;
    return () => {
      if (node?.contains(document.activeElement)) leaving.current?.();
    };
  }, []);
  return (
    <div className="ended-foot" ref={root}>
      <p className="session-view-note">{gone ? ENDED_GONE_NOTE : (note ?? (onCopy ? ENDED_NOTE : <NoCommandNote />))}</p>
      {!gone && resume.failure && <ResumeAlert failure={resume.failure} cwd={session.cwd} onTrusted={resume.run} />}
      {!gone && (
        <div className="ended-actions">
          {onCopy && (
            <Button icon="copy" onClick={onCopy}>
              {COPY_COMMAND_LABEL}
            </Button>
          )}
          <Button variant="primary" icon="restart" disabled={busy} busy={busy} busyLabel={RESUMING} onClick={resume.run}>
            {RESUME_LABEL}
          </Button>
        </div>
      )}
    </div>
  );
}

/** ENDED_NO_COMMAND_NOTE, with its `'` and `\` in code style (5: Casing and style): the same text. */
function NoCommandNote() {
  const [before, rest] = ENDED_NO_COMMAND_NOTE.split(" ' or \\, ") as [string, string];
  return (
    <>
      {before} <code>&apos;</code> or <code>\</code>, {rest}
    </>
  );
}

/**
 * A refusal or failure in danger, with the command to run when there's one, and Trust this folder…
 * beside it (W214); a copy Claude Code
 * started, in warning, with no role: its toast, which outlives the footer, is what announces it, so
 * it isn't announced twice.
 */
function ResumeAlert({ failure, cwd, onTrusted }: { failure: ResumeFailure; cwd: string; onTrusted: () => void }) {
  if (failure.kind === 'copied') {
    const body = (
      <>
        {plainText(failure.error)}
        {/* Claude Code's own note, under Details (W196): its words, so in code style. */}
        {failure.details !== undefined && (
          <details className="resume-copy-details">
            <summary>Details</summary>
            <Detail>{plainText(failure.details)}</Detail>
          </details>
        )}
      </>
    );
    // A removed copy has no toast (nothing is left running), so the alert announces it.
    return failure.removed === true ? (
      <Alert tone="warning" role="alert" title={COPY_STARTED} className="resume-failure">
        {body}
      </Alert>
    ) : (
      // The server's sentence names the copy, so it's the body alone: pitwall's words, not Claude Code's, so not in code style.
      <Alert tone="warning" title={COPY_STARTED} className="resume-failure">
        {body}
      </Alert>
    );
  }
  return (
    <Alert tone="danger" role="alert" className="resume-failure">
      {failure.kind === 'refused' ? (
        <>
          {RESUME_REFUSED} <Detail>{plainText(failure.error)}</Detail>
        </>
      ) : (
        plainText(failure.error)
      )}
      {failure.kind === 'refused' && failure.hint !== undefined && (
        <>
          <p className="spawn-trust">{RESUME_HINT_TEXT}</p>
          {/* Its own name: the footer's Copy command is the resume command's. */}
          <CopyCommand command={failure.hint} label="Copy trust command" />
          {/* Claude Code's trust prompt in the page (W214): once trusted, the resume goes again, and a second 422 brings this back. */}
          <TrustFolder cwd={cwd} onTrusted={onTrusted} resume />
        </>
      )}
    </Alert>
  );
}
