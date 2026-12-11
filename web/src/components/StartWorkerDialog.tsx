// New session with a Role (W261): Session, Lead or Worker of a lead you set, at the top of New session's
// fields. Start a worker… (W218; piece 2, leads.ts) is the same dialog with Worker of its lead chosen.
//
//   - Session: today's New session, nothing added.
//   - Lead: the request's `role: 'lead'`. The server adds its own copy of LEAD_ROLE_BRIEF after the prompt, a
//     lead's rules, shown here read-only, and marks the job a lead once it's listed, by the short id its own
//     `claude --bg` reported. The page never sends the text, and never names a job to mark.
//   - Worker of: Start a worker…'s request. The paragraph the server adds after the first prompt is shown
//     read-only above the fields. The request names the lead by id, `lead`, with `leadName`, the lead's name
//     the paragraph showed, and the server writes its own copy of the paragraph; the page never sends the
//     text. Start session waits while the paragraph loads, and the server starts nothing when the lead's name
//     has changed since (the review's F3). When the server has no paragraph for that lead, the dialog says
//     why and starts the worker without it. A lead that isn't one you set any more when Start is pressed,
//     by the snapshot the page has, refuses here; the server refuses one by its own reading too (409).

import { useId, useMemo, useRef, useState } from 'react';
import { BRIEF_LABEL, ROLE_LEAD_LABEL, ROLE_LEAD_GONE, ROLE_LEAD_NONE, ROLE_LEGEND, ROLE_NO_LEADS, ROLE_OPTIONS, ROLE_PICK_LEAD, roleLeadGone, startWorkerSubtitle, WORKER_RULE, type LeadPick, type SessionRole } from '../leads.js';
import { plainText } from '../format.js';
import { LEAD_ROLE_BRIEF, leadBriefPath, type SpawnRequest } from '../../../src/shared/protocol.js';
import type { StartedSession } from '../spawn.js';
import { Alert } from './Alert.js';
import { NewSessionDialog, type NewSessionDialogProps } from './NewSessionDialog.js';
import { RadioGroup } from './RadioGroup.js';
import { BRIEF_LOADING, BriefText, useWorkerBrief, WorkerBriefNotice } from './WorkerBrief.js';

export interface NewSessionRoleDialogProps extends Omit<NewSessionDialogProps, 'notice' | 'lead' | 'waiting' | 'role' | 'blocked' | 'onStarted' | 'roleField'> {
  /**
   * The server started a session, from `request`. With Worker of, `workerOf` is the lead picked, even when the
   * server had no paragraph and the request carried no `lead`, as Start a worker… has always linked it.
   */
  onStarted: (started: StartedSession, request: SpawnRequest, workerOf?: string) => void;
  /** The leads Worker of offers: leadPicks(), the leads you set that the snapshot lists. */
  leads: readonly LeadPick[];
  /** The role it opens with. Default Session. */
  initialRole?: SessionRole;
  /** With Worker of, the lead it opens with: Start a worker…'s. */
  initialLead?: string;
}

export function NewSessionRoleDialog({ leads, initialRole = 'session', initialLead, subtitle, onStarted, ...props }: NewSessionRoleDialogProps) {
  const selectId = useId();
  const [role, setRole] = useState<SessionRole>(initialRole);
  const [leadId, setLeadId] = useState<string>(initialLead ?? '');
  // The names of the leads seen while open, so a refusal can name a lead the list no longer has.
  const seen = useRef(new Map<string, string>());
  for (const lead of leads) seen.current.set(lead.id, lead.name);
  const picked = useMemo(() => leads.find((lead) => lead.id === leadId), [leads, leadId]);
  // The lead picked, by the name it was seen with: still shown, with its paragraph, after it stops being a
  // lead, so the dialog doesn't change under what's typed (W218 piece 3's F2); Start refuses instead.
  const pickedName = leadId === '' ? undefined : (picked?.name ?? seen.current.get(leadId));
  const worker = role === 'worker';
  const briefReady = worker && pickedName !== undefined;
  const brief = useWorkerBrief(briefReady ? leadBriefPath(leadId) : undefined);

  // Why Start refuses: Worker of with no lead, or one that isn't a lead you set any more.
  const blocked = !worker ? undefined : pickedName === undefined ? (leads.length === 0 ? ROLE_NO_LEADS : ROLE_PICK_LEAD) : picked === undefined ? roleLeadGone(pickedName) : undefined;

  return (
    <NewSessionDialog
      {...props}
      onStarted={(started, request) => onStarted(started, request, worker && pickedName !== undefined ? leadId : undefined)}
      subtitle={subtitle ?? (worker && pickedName !== undefined ? startWorkerSubtitle(plainText(pickedName)) : undefined)}
      roleField={
        <div className="session-role" data-session-role={role}>
          <RadioGroup legend={ROLE_LEGEND} value={role} options={ROLE_OPTIONS} onChange={setRole} variant="tiles" />
          {worker && (
            <>
              {leads.length === 0 && pickedName === undefined ? (
                <Alert tone="warning">{ROLE_NO_LEADS}</Alert>
              ) : (
                <div className="field">
                  <label className="field-label" htmlFor={selectId}>
                    {ROLE_LEAD_LABEL}
                  </label>
                  <select id={selectId} className="select-input" value={pickedName === undefined ? '' : leadId} onChange={(event) => setLeadId(event.target.value)} data-role-lead>
                    {pickedName === undefined && <option value="">{ROLE_LEAD_NONE}</option>}
                    {pickedName !== undefined && picked === undefined && <option value={leadId}>{plainText(pickedName)} ({ROLE_LEAD_GONE})</option>}
                    {leads.map((lead) => (
                      <option key={lead.id} value={lead.id}>
                        {plainText(lead.name)} ({plainText(lead.where)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <p className="worker-rule field-hint" data-worker-rule>
                {WORKER_RULE}
              </p>
              {briefReady && <WorkerBriefNotice state={brief} />}
            </>
          )}
          {role === 'lead' && (
            <div className="worker-brief field" data-lead-brief>
              <p className="field-label">{BRIEF_LABEL}</p>
              <BriefText text={LEAD_ROLE_BRIEF} />
            </div>
          )}
        </div>
      }
      waiting={briefReady && brief.kind === 'loading' ? BRIEF_LOADING : undefined}
      lead={briefReady && brief.kind === 'ok' ? { id: leadId, name: brief.leadName } : undefined}
      role={role === 'lead' ? 'lead' : undefined}
      blocked={blocked}
    />
  );
}

export interface StartWorkerDialogProps extends Omit<NewSessionRoleDialogProps, 'initialRole' | 'initialLead'> {
  /** The lead's session id: the session whose menu, or spin-off card, it was opened from. */
  leadId: string;
}

/** Start a worker…: New session with Worker of `leadId` chosen. */
export function StartWorkerDialog({ leadId, ...props }: StartWorkerDialogProps) {
  return <NewSessionRoleDialog {...props} initialRole="worker" initialLead={leadId} />;
}
