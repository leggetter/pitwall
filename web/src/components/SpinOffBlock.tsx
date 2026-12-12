// A spin-off block in a session's Conversation tab (W209; docs/design-system.md, 4: Spin-off proposals):
// the card in place of the code block. Folder, name, the whole prompt and Start, which asks the server to
// find the block in the session's transcript and check it (checkSpinOff(…, 'conversation')), then hands
// what it checked to New session, as Needs you's Start does. The block is the session's text, so it's
// shown as text in <bdi>, never markdown, each character that wouldn't show as itself as its code.
//
// - A continuation (the session's own hand-off, W217) has Clear and continue as its main button, with Start
//   new session… beside it, when the session is a running background job and the block is the session's
//   current proposal (its key is the snapshot's `spinOff.key`, W209's safety): an older block in the
//   history has Start only. New work has Start only. The server checks all of it again, as for Needs you.
// - When the hand-off's folder isn't the job's, a note says the job stays in its own folder (W217).
// - A proposal W212 settled (`settled` on the snapshot, for the session's current one) says "Started as
//   <name>", linked to that session when pitwall knows it, in place of Start; a dismissed one says it was
//   dismissed from Needs you, and can still be started from here. An older block has no settled state.

import { useContext, useId, useState } from 'react';
import { visibleParts, visibleString } from '../../../src/shared/hiddenText.js';
import type { NewSessionStarted, SpinOff, SpinOffSettled } from '../../../src/shared/protocol.js';
import { ApiContext } from '../api.js';
import { plainText } from '../format.js';
import { SPIN_OFF_BLOCK_CLASS } from '../spinOffBlock.js';
import { endsWithBackslash } from '../../../src/shared/handoff.js';
import { checkSpinOff, clearedText, PINNED_CONTINUE_LABEL, pinnedContinueNote, startedInFolderText, offersLeadAndStart, workerCardNote, clearFailedNote, clearWaitNote, continuationTitle, folderDiffers, handoffTitle, isHandoffProposal, SPIN_OFF_CLEAR_NOTE, SPIN_OFF_FOLDER_NOTE, SPIN_OFF_HANDOFF_START_NOTE, SPIN_OFF_NOTE, spinOffTitle } from '../spinOff.js';
import { typedPromptNotes } from '../supervisor.js';
import type { SessionSummary } from '../../../src/shared/protocol.js';
import { Alert } from './Alert.js';
import { ExactText, hiddenNote, lengthNote } from './ApprovalCards.js';
import { Button } from './Button.js';
import { ScrollBox, useOverflowing } from './ScrollBox.js';
import { LeadAndStartButton, useLeadAndStart, WorkerCardNote, type CheckedSpinOff } from './SpinOffCards.js';
import { useClearAndContinue, type OnCleared } from '../useClearAndContinue.js';
import '../supervisor.css';
import './SpinOffCards.css';

export interface SpinOffBlockCardProps {
  session: Pick<SessionSummary, 'sessionId' | 'name' | 'worktreePin'>;
  /** Whether the session is a lead you set, or a worker, for the card's "Worker: reports to…" note (W218 piece 3). */
  trustedLead?: boolean | undefined;
  isWorker?: boolean | undefined;
  /** It shows as a lead you haven't confirmed: the note says Confirm as lead, not Make lead. */
  unconfirmedLead?: boolean | undefined;
  spinOff: Extract<SpinOff, { kind: 'proposal' }>;
  settled?: SpinOffSettled | undefined;
  /** This block is the session's current proposal, not an older one in the history: only it can clear and continue. */
  current?: boolean | undefined;
  /** The session is a running background job (sessionCanContinue()), and the folder it runs in. */
  continuable?: boolean | undefined;
  /** Why Clear and continue is off now (W232, clearWaitReason()), or undefined when the job is idle. */
  clearWait?: string | undefined;
  /** While it's on, that the job's Monitors keep running after the /clear (W262, clearKeepsNote()). */
  clearKeeps?: string | undefined;
  jobFolder?: string | undefined;
  onStart: (checked: CheckedSpinOff) => void;
  onOpenSession?: ((sessionId: string) => void) | undefined;
  /** Clear and continue worked: the job has its new session and the prompt. */
  onCleared?: OnCleared | undefined;
}

export function SpinOffBlockCard({ session, spinOff, settled, current, continuable, clearWait, clearKeeps: keepsNote, jobFolder, trustedLead, isWorker, unconfirmedLead, onStart, onOpenSession, onCleared }: SpinOffBlockCardProps) {
  const api = useContext(ApiContext);
  const ids = { heading: useId(), notes: useId(), wait: useId() };
  const [busy, setBusy] = useState(false);
  // Clear and continue's one path, shared with Needs you's card and the Terminal tab's bar (W217).
  const { clearing, run: runClear } = useClearAndContinue(onCleared);
  const [cleared, setCleared] = useState(false);
  // W238: the new session a pinned job's hand-off started in, once it has.
  const [startedIn, setStartedIn] = useState<NewSessionStarted>();
  const [error, setError] = useState<string>();
  const [box, setBox] = useState<HTMLElement | null>(null);
  const overflowing = useOverflowing(box);
  const from = plainText(session.name);
  const handoff = isHandoffProposal(session, spinOff);
  const canClear = handoff && current === true && continuable === true && !endsWithBackslash(spinOff.prompt) && onCleared !== undefined && settled?.how !== 'started';
  // Not while a click is clearing it: the job's own /clear changes its state, and the reason would flash up (W232's review).
  const waitShown = clearWait !== undefined && !clearing;
  // W262: on, with only Monitors running, which keep running after the /clear.
  // W238: a job pinned to a worktree carries on in a new session where it started, not by /clear in this one.
  const pinnedNote = canClear ? pinnedContinueNote(session) : undefined;
  const clearKeeps = canClear && clearWait === undefined && pinnedNote === undefined ? keepsNote : undefined;
  const parts = visibleParts(spinOff.prompt);
  const notes = [overflowing ? lengthNote(spinOff.prompt) : undefined, hiddenNote(parts), ...typedPromptNotes(spinOff.prompt)].filter((note) => note !== undefined);

  // The server's check, as Start and W239's action both run it: what to hand on, or the refusal to show.
  const check = async (): Promise<CheckedSpinOff | string> => {
    const outcome = await checkSpinOff(api!, session.sessionId, spinOff.key, 'conversation');
    if (outcome.kind === 'failed') return outcome.error;
    return { sessionId: session.sessionId, key: spinOff.key, from, cwd: outcome.cwd, prompt: outcome.prompt, ...(handoff ? { handoff: true } : {}), ...(outcome.reportsBack === true ? { reportsBack: true as const } : {}), ...(outcome.name === undefined ? {} : { name: outcome.name }) };
  };
  const leadState = { trustedLead: trustedLead === true, isWorker: isWorker === true, unconfirmedLead: unconfirmedLead === true };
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
    if (outcome?.kind === 'failed') setError(clearFailedNote(outcome.error));
    else if (outcome?.kind === 'cleared') setCleared(true);
    else if (outcome?.kind === 'started') setStartedIn(outcome.started);
  };

  const startedName = settled?.how === 'started' ? (settled.name === undefined ? 'a new session' : plainText(settled.name)) : undefined;
  return (
    <div className={`approval-card spin-off-card ${SPIN_OFF_BLOCK_CLASS}`} role="group" aria-labelledby={ids.heading} aria-busy={busy || clearing || lead.running || undefined} data-key={spinOff.key}>
      <h4 className="approval-title" id={ids.heading}>
        <bdi>{canClear && pinnedNote === undefined ? continuationTitle(from) : handoff ? handoffTitle(from) : spinOffTitle(from)}</bdi>
      </h4>
      <p className="approval-note" {...(pinnedNote === undefined ? {} : { 'data-pinned-note': '' })}>
        {pinnedNote ?? (canClear ? SPIN_OFF_CLEAR_NOTE : handoff ? SPIN_OFF_HANDOFF_START_NOTE : SPIN_OFF_NOTE)}
      </p>
      {canClear && pinnedNote === undefined && folderDiffers(jobFolder, spinOff.folder) && (
        <p className="approval-note" data-folder-note>
          {SPIN_OFF_FOLDER_NOTE} It runs in <bdi className="approval-folder">{visibleString(jobFolder ?? '')}</bdi>.
        </p>
      )}
      {canClear && waitShown && (
        <p className="approval-note" id={ids.wait} data-clear-wait>
          {clearWaitNote(clearWait)}
        </p>
      )}
      {clearKeeps !== undefined && (
        <p className="approval-note" data-clear-keeps>
          {clearKeeps}
        </p>
      )}
      <WorkerCardNote session={session} spinOff={spinOff} {...leadState} offersLead={offersLead} />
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
        <p className="approval-label">First prompt</p>
        <ScrollBox ref={setBox} as="p" className="approval-text" label="First prompt" aria-describedby={notes.length > 0 ? ids.notes : undefined}>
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
      {error !== undefined && (
        <Alert tone="danger" role="alert" className="approval-error">
          {error}
        </Alert>
      )}
      {settled?.how === 'dismissed' && <p className="approval-note spin-off-block-settled">Dismissed from Needs you. You can still start it here.</p>}
      <div className="approval-actions">
        {startedIn !== undefined ? (
          <p className="approval-note spin-off-block-settled" role="status" data-started-in="">
            {startedInFolderText(from, startedIn)}
          </p>
        ) : cleared ? (
          <p className="approval-note spin-off-block-settled" role="status">
            {clearedText(from)}
          </p>
        ) : startedName !== undefined ? (
          <p className="approval-note spin-off-block-settled" role="status">
            Started as{' '}
            {settled?.sessionId !== undefined && onOpenSession ? (
              <button type="button" className="link-button" data-open-started={settled.sessionId} onClick={() => onOpenSession(settled.sessionId!)}>
                <bdi>{startedName}</bdi>
              </button>
            ) : (
              <bdi>{startedName}</bdi>
            )}
          </p>
        ) : (
          <>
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
            <Button variant={canClear || offersLead ? 'outline' : 'primary'} size="sm" icon="add" busy={busy} busyLabel="Checking…" disabled={clearing || lead.running} onClick={() => void start()}>
              {handoff ? 'Start new session…' : 'Start…'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
