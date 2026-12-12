// Spin-off proposals in Needs you (W163; spinOff.ts; docs/design-system.md, 4: Spin-off proposals):
// a card for each new session a session proposes, over Needs you's rows, newest first. The card names
// the session that asked, and shows the folder, the name and the whole prompt as text in <bdi>, never
// markdown, since it's the session's and untrusted: drawn as the supervisor's drafts are
// (ApprovalCards.tsx), each character that wouldn't show as itself as its code, though the index
// already refuses those.
//
// - Start asks the server to check the proposal (checkSpinOff()), then hands what it checked to the
//   caller, which opens New session filled in. A refusal is an inline alert on the card, the server's
//   reason as text. Open session opens the session that asked; Dismiss takes the card away.
// - A proposal pitwall couldn't read says why, in pitwall's words, with Open session and Dismiss.
// - A list with headings: a region named "Proposed sessions", a <ul>, each card an <li> named by its <h4>.

import { useContext, useEffect, useId, useRef, useState } from 'react';
import type { SessionSummary, SpinOff } from '../../../src/shared/protocol.js';
import { visibleParts, visibleString } from '../../../src/shared/hiddenText.js';
import { ApiContext } from '../api.js';
import { plainText } from '../format.js';
import { makeLead } from '../leads.js';
import {
  canClearAndContinue,
  clearFailedNote,
  autoContinueCardNote,
  clearWaitNote,
  clearKeepsNote,
  clearWaitReason,
  checkSpinOff,
  continuationTitle,
  folderDiffers,
  handoffTitle,
  isHandoffProposal,
  SPIN_OFF_CLEAR_NOTE,
  PINNED_CONTINUE_LABEL,
  pinnedContinueNote,
  SPIN_OFF_FOLDER_NOTE,
  SPIN_OFF_HANDOFF_START_NOTE,
  SPIN_OFF_RECAP_NOTE,
  SPIN_OFF_NOTE, SPIN_OFF_UNREADABLE, SPIN_OFF_UNREADABLE_NEXT, spinOffTitle,
  leadAndStartLabel,
  leadNotShownText,
  leadStateOf,
  LEAD_NOT_ASKED,
  LEAD_WAIT_MS,
  offersLeadAndStart,
  workerCardNote,
  type LeadAndStartKind,
  type LeadState,
  type ListedSpinOff,
} from '../spinOff.js';
import { typedPromptNotes } from '../supervisor.js';
import { Alert } from './Alert.js';
import { ExactText, hiddenNote, lengthNote } from './ApprovalCards.js';
import { Button } from './Button.js';
import { SessionConfirm, useSessionActions } from './SessionActions.js';
import { ScrollBox, useOverflowing } from './ScrollBox.js';
import { Timestamp } from './Timestamp.js';
import { useClearAndContinue, type OnCleared } from '../useClearAndContinue.js';
import '../supervisor.css';
import './SpinOffCards.css';

/** What Start hands on once the server has checked it: New session's prefill. */
export interface CheckedSpinOff {
  sessionId: string;
  key: string;
  /** The session that asked, by name, for New session's subtitle. */
  from: string;
  cwd: string;
  name?: string;
  prompt: string;
  /** It is the session's own hand-off (W168, W210), so its Start is noted as continuing it. */
  handoff?: boolean;
  /** The server's word that the block asked for a worker that reports back (W218 piece 3): Start opens Start a worker… when `sessionId` is a lead you set. */
  reportsBack?: true;
}

/**
 * What a card says about a block's `reports-back: yes` (W218 piece 3): "Worker: reports to <lead> when
 * done" when the proposing session is a lead you set, else why Start starts a plain session. Nothing
 * for a plain spin-off or a hand-off. The lead is the proposing session, by its name here, as text.
 */
export function WorkerCardNote({ session, spinOff, trustedLead, isWorker, unconfirmedLead, offersLead }: { session: Pick<SessionSummary, 'sessionId' | 'name'>; spinOff: SpinOff; offersLead?: boolean | undefined } & Partial<LeadState>) {
  const note = workerCardNote(session.sessionId, spinOff, { trustedLead: trustedLead === true, isWorker: isWorker === true, unconfirmedLead: unconfirmedLead === true });
  if (note === undefined) return null;
  const name = <bdi>{plainText(session.name)}</bdi>;
  return (
    <p className="approval-note spin-off-worker" data-worker-note={note.kind}>
      {note.kind === 'worker' ? (
        <>
          <strong>Worker:</strong> reports to {name} when done.
        </>
      ) : note.kind === 'not-a-lead' && offersLead === true ? (
        <>
          <strong>Asks to report back</strong> to {name} when done, but {name} isn’t a lead you set. Choose {leadAndStartLabel('not-a-lead')} to make it one and start this as its worker (it stays a lead if you then cancel), or Start for a plain session.
        </>
      ) : note.kind === 'unconfirmed-lead' && offersLead === true ? (
        <>
          <strong>Asks to report back</strong> to {name} when done, but you haven’t confirmed {name} as a lead. Choose {leadAndStartLabel('unconfirmed-lead')} to confirm it and start this as its worker (it stays a lead if you then cancel), or Start for a plain session.
        </>
      ) : note.kind === 'not-a-lead' ? (
        <>
          <strong>Asks to report back</strong> to {name} when done, but {name} isn’t a lead you set, so Start begins a plain session. Choose Make lead on it first to start a worker.
        </>
      ) : note.kind === 'unconfirmed-lead' ? (
        <>
          <strong>Asks to report back</strong> to {name} when done, but you haven’t confirmed {name} as a lead, so Start begins a plain session. Choose Confirm as lead on it first to start a worker.
        </>
      ) : (
        <>
          <strong>Asks to report back</strong> to {name}, which is a worker itself and can’t have workers, so Start begins a plain session.
        </>
      )}
    </p>
  );
}

/**
 * W239: a card's Make lead and start worker, or Confirm as lead and start worker. `check` is the card's own
 * server check, as its Start runs it. Then it marks the proposing session a lead with Make lead's own request
 * (makeLead(), the authenticated leadPath() POST, so the mark is yours and trusted as Make lead's is, and the
 * server refuses a worker), and waits for the list to show the session as a lead you set before handing the
 * proposal on. AppShell's startSpinOff() then decides Start a worker… from the snapshot, once, as it does for
 * a lead you set already (W218 piece 3's F2), so W261's dialog, paragraph and link apply unchanged.
 */
export function useLeadAndStart(trustedLead: boolean, onStart: (checked: CheckedSpinOff) => void, setError: (error: string | undefined) => void) {
  const api = useContext(ApiContext);
  const [running, setRunning] = useState(false);
  const [waiting, setWaiting] = useState<CheckedSpinOff>();
  const latest = useRef({ onStart, setError });
  latest.current = { onStart, setError };
  useEffect(() => {
    if (waiting === undefined) return;
    if (trustedLead) {
      setWaiting(undefined);
      setRunning(false);
      latest.current.onStart(waiting);
      return;
    }
    const timer = setTimeout(() => {
      setWaiting(undefined);
      setRunning(false);
      latest.current.setError(leadNotShownText(waiting.from));
    }, LEAD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, trustedLead]);

  const run = async (check: () => Promise<CheckedSpinOff | string>) => {
    if (running || !api) return;
    setRunning(true);
    setError(undefined);
    const checked = await check();
    // Refused, or the block no longer asks for a worker: no lead is made.
    const error = typeof checked === 'string' ? checked : checked.reportsBack !== true ? LEAD_NOT_ASKED : await makeLead(api, checked.sessionId, true);
    if (error !== undefined || typeof checked === 'string') {
      setError(error);
      setRunning(false);
      return;
    }
    setWaiting(checked);
  };
  return { running, run };
}

/** W239's button, beside Start: Make lead and start worker…, or Confirm as lead and start worker… (F3). */
export function LeadAndStartButton({ kind, running, disabled, onClick }: { kind: LeadAndStartKind; running: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button variant="primary" size="sm" icon="add" busy={running} busyLabel="Making lead…" disabled={disabled} data-lead-and-start={kind} onClick={onClick}>
      {leadAndStartLabel(kind)}
    </Button>
  );
}

export interface SpinOffCardsProps {
  items: readonly ListedSpinOff[];
  onStart: (checked: CheckedSpinOff) => void;
  onDismiss: (sessionId: string, key: string) => void;
  onOpen?: ((sessionId: string) => void) | undefined;
  /** Clear and continue worked (W168): the job has its new session and the prompt. */
  onCleared?: OnCleared | undefined;
}

export const SPIN_OFFS_LABEL = 'Proposed sessions';

export function SpinOffCards({ items, onStart, onDismiss, onOpen, onCleared }: SpinOffCardsProps) {
  const headingId = useId();
  if (items.length === 0) return null;
  return (
    <section className="spin-offs" aria-labelledby={headingId}>
      <h3 className="spin-offs-title" id={headingId}>
        {SPIN_OFFS_LABEL} <span className="spin-offs-count">({items.length})</span>
      </h3>
      <ul className="approval-cards spin-off-cards">
        {items.map((item) => (
          <SpinOffCard key={`${item.session.sessionId}:${item.spinOff.key}`} item={item} onStart={onStart} onDismiss={onDismiss} onOpen={onOpen} onCleared={onCleared} />
        ))}
      </ul>
    </section>
  );
}

function SpinOffCard({ item, onStart, onDismiss, onOpen, onCleared }: { item: ListedSpinOff } & Omit<SpinOffCardsProps, 'items'>) {
  const api = useContext(ApiContext);
  const ids = { heading: useId(), text: useId(), notes: useId(), wait: useId() };
  const [busy, setBusy] = useState(false);
  // Clear and continue's one path, shared with the Conversation tab's card and the Terminal tab's bar (W217).
  const { clearing, run: runClear } = useClearAndContinue(onCleared);
  const endButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string>();
  // A prompt longer than its box says so, as the supervisor's cards do: it's the session's text, and
  // an instruction below the fold is the one to read (W164, F3).
  const [textBox, setTextBox] = useState<HTMLElement | null>(null);
  const overflowing = useOverflowing(textBox);
  const { session, spinOff } = item;
  const endActions = useSessionActions(session, () => {});
  const from = plainText(session.name);

  // The server's check, as Start and W239's action both run it: what to hand on, or the refusal to show.
  const check = async (): Promise<CheckedSpinOff | string> => {
    const outcome = await checkSpinOff(api!, session.sessionId, spinOff.key);
    if (outcome.kind === 'failed') return outcome.error;
    return { sessionId: session.sessionId, key: spinOff.key, from, cwd: outcome.cwd, prompt: outcome.prompt, ...(isHandoffProposal(session, spinOff) ? { handoff: true } : {}), ...(outcome.reportsBack === true ? { reportsBack: true as const } : {}), ...(outcome.name === undefined ? {} : { name: outcome.name }) };
  };
  const leadState = leadStateOf(session);
  const lead = useLeadAndStart(leadState.trustedLead, onStart, setError);
  const leadKind = workerCardNote(session.sessionId, spinOff, leadState)?.kind;
  const offersLead = api !== undefined && offersLeadAndStart(leadKind);

  const start = async () => {
    if (busy || lead.running || !api) return;
    setBusy(true);
    setError(undefined);
    const checked = await check();
    setBusy(false);
    if (typeof checked === 'string') setError(checked);
    else onStart(checked);
  };

  const clear = async () => {
    if (busy || clearing) return;
    setError(undefined);
    const outcome = await runClear(session.sessionId, spinOff.key, from);
    // Start stays on the card: it starts a new session in the folder instead.
    if (outcome?.kind === 'failed') setError(clearFailedNote(outcome.error));
  };

  const handoff = isHandoffProposal(session, spinOff);
  const canClear = canClearAndContinue(session, spinOff) && onCleared !== undefined;
  // W232: offered on a running job's own hand-off, but off, with the reason, until the job is idle.
  const clearWait = canClear ? clearWaitReason(session) : undefined;
  // Not while a click is clearing it: the job's own /clear changes its state, and the reason would flash up (W232's review).
  const waitShown = clearWait !== undefined && !clearing;
  // W262: on, with only Monitors running, which keep running after the /clear.
  // W238: a job pinned to a worktree carries on in a new session where it started, not by /clear in this one.
  const pinnedNote = canClear ? pinnedContinueNote(session) : undefined;
  const clearKeeps = canClear && clearWait === undefined && pinnedNote === undefined ? clearKeepsNote(session) : undefined;
  // End session on the old interactive session is offered beside Start, never done for you (W168).
  const canEnd = handoff && session.kind === 'interactive' && session.alive && session.ended !== true && !session.stale;
  const parts = spinOff.kind === 'proposal' ? visibleParts(spinOff.prompt) : [];
  const notes = spinOff.kind === 'proposal' ? [overflowing ? lengthNote(spinOff.prompt) : undefined, hiddenNote(parts), ...typedPromptNotes(spinOff.prompt)].filter((note) => note !== undefined) : [];
  return (
    <li className="approval-card spin-off-card" data-session={session.sessionId} data-kind={spinOff.kind} aria-labelledby={ids.heading} aria-busy={busy || clearing || lead.running || undefined}>
      <h4 className="approval-title" id={ids.heading}>
        <bdi>{canClear && pinnedNote === undefined ? continuationTitle(from) : handoff ? handoffTitle(from) : spinOffTitle(from)}</bdi>
      </h4>
      {session.lastActivityAt !== undefined && (
        <p className="approval-meta">
          Proposed <Timestamp at={session.lastActivityAt} />
        </p>
      )}
      {spinOff.kind === 'proposal' ? (
        <>
          <p className="approval-note" {...(pinnedNote === undefined ? {} : { 'data-pinned-note': '' })}>
            {pinnedNote ?? (canClear ? SPIN_OFF_CLEAR_NOTE : handoff ? SPIN_OFF_HANDOFF_START_NOTE : SPIN_OFF_NOTE)}
          </p>
          {canClear && pinnedNote === undefined && folderDiffers(session.cwd, spinOff.folder) && (
            <p className="approval-note" data-folder-note>
              {SPIN_OFF_FOLDER_NOTE} It runs in <bdi className="approval-folder">{visibleString(session.cwd)}</bdi>.
            </p>
          )}
          {waitShown && (
            <p className="approval-note" id={ids.wait} data-clear-wait>
              {clearWaitNote(clearWait)}
            </p>
          )}
          {clearKeeps !== undefined && (
            <p className="approval-note" data-clear-keeps>
              {clearKeeps}
            </p>
          )}
          {autoContinueCardNote(session.autoContinue, spinOff.key, spinOff.kind === 'proposal' && spinOff.source === 'recap') !== undefined && (
            <p className="approval-note" data-auto-continue>
              {autoContinueCardNote(session.autoContinue, spinOff.key, spinOff.kind === 'proposal' && spinOff.source === 'recap')}
            </p>
          )}
          {spinOff.source === 'recap' && <p className="approval-note">{SPIN_OFF_RECAP_NOTE}</p>}
          <WorkerCardNote session={session} spinOff={spinOff} {...leadState} offersLead={offersLead} />
          {/* The whole path, as it is: the page can't know the real home, so it never shortens it to ~. */}
          <p className="approval-where">
            In <bdi className="approval-folder">{visibleString(spinOff.folder)}</bdi>
            {spinOff.name !== undefined && (
              <>
                , named <bdi className="approval-folder">{visibleString(spinOff.name)}</bdi>
              </>
            )}
            .
          </p>
          <div className="approval-body">
            <p className="approval-label" id={ids.text}>
              First prompt
            </p>
            <ScrollBox ref={setTextBox} as="p" className="approval-text" label="First prompt" aria-describedby={notes.length > 0 ? ids.notes : undefined}>
              <bdi>
                <ExactText parts={parts} />
              </bdi>
            </ScrollBox>
            {notes.length > 0 && (
              <p className="approval-length" id={ids.notes}>
                {notes.join(' ')}
              </p>
            )}
          </div>
        </>
      ) : (
        <p className="approval-where">
          {SPIN_OFF_UNREADABLE} {spinOff.problem} {SPIN_OFF_UNREADABLE_NEXT}
        </p>
      )}
      {error !== undefined && (
        <Alert tone="danger" role="alert" className="approval-error">
          {error}
        </Alert>
      )}
      {canEnd && <SessionConfirm actions={endActions} session={session} onReturnFocus={() => endButton.current?.focus()} />}
      <div className="approval-actions">
        {canClear && (
          <Button
            variant="primary"
            size="sm"
            icon={pinnedNote === undefined ? 'restart' : 'add'}
            busy={clearing}
            busyLabel={pinnedNote === undefined ? 'Clearing…' : 'Starting…'}
            disabled={busy || waitShown}
            aria-describedby={waitShown ? ids.wait : undefined}
            onClick={() => void clear()}
          >
            {pinnedNote === undefined ? 'Clear and continue' : PINNED_CONTINUE_LABEL}
          </Button>
        )}
        {offersLead && offersLeadAndStart(leadKind) && <LeadAndStartButton kind={leadKind} running={lead.running} disabled={busy || clearing} onClick={() => void lead.run(check)} />}
        {spinOff.kind === 'proposal' && (
          <Button variant={canClear || offersLead ? 'outline' : 'primary'} size="sm" icon="add" busy={busy} busyLabel="Checking…" disabled={clearing || lead.running} onClick={() => void start()}>
            {handoff ? 'Start new session…' : 'Start…'}
          </Button>
        )}
        {canEnd && (
          <Button ref={endButton} size="sm" icon="stop" disabled={busy || clearing || endActions.confirming !== undefined} onClick={() => endActions.ask('end')}>
            End session…
          </Button>
        )}
        {onOpen && (
          <Button size="sm" disabled={busy || clearing || lead.running} onClick={() => onOpen(session.sessionId)}>
            Open session
          </Button>
        )}
        <Button variant="ghost" size="sm" disabled={busy || clearing || lead.running} onClick={() => onDismiss(session.sessionId, spinOff.key)}>
          Dismiss
        </Button>
      </div>
    </li>
  );
}
