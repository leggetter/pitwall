// Lead notices (W267): pitwall tells a lead you marked (W218) when one of its workers starts, starts
// waiting on you, or finishes, through the relay it uses to message a session (D8), so the lead doesn't
// hear only when a worker reports with SendMessage. On 2026-12-14 the lead missed a worker waiting on a
// permission prompt, and a worker it didn't know had started.
//
// What it watches: the snapshot the page gets, every LEAD_NOTICE_INTERVAL_MS and on each change to the links (observe()), each marked lead's workers in LeadStore's
// trusted tree, and each worker's phase there, by the rules the page uses (src/shared/needsYou.ts):
//
//   running    listed, alive and not in Needs you
//   waiting    in Needs you (needsAttention()), keyed by its reason and, for a prompt, Claude Code's kind
//   finished   finished or ended
//
// A notice is a change of phase, one per worker per change: a worker first seen under a lead (started,
// or now reports to you), a new waiting key, or finished. Back to running sends nothing and drops a
// waiting notice not yet sent. The first snapshot after pitwall starts only records what is there, so a
// restart doesn't tell every lead about every worker again; so does a snapshot while the setting is off.
//
// When (W269): queued per lead, the newest per worker. A start alone wakes nothing: it waits for the lead's
// next prompt, which the plugin's prompt hook asks for (takeForPrompt(), HOOK_NOTICES_PATH). A finish, a
// report or a wait is typed in at once, with whatever else is queued, in one message, while the lead is
// listed, alive, not at work (isBusy()) and not showing a prompt or a dialog that typing could answer
// (atPromptOrDialog()); a lead waiting on its own written question ('asked', Claude Code's needs line, a
// recap's to-do) is not held, since W267's hold left a lead that ends each reply with a question unable to
// hear anything. Held notices go with the next prompt too. A lead whose process has ended (Claude Code retires
// an idle background job) is resumed with the notice, through pitwall's resume path and its checks. Within the
// rate caps (W267's review, M3): NOTICE_GAP_MS between two messages or resumes to a lead, LEAD_HOUR_MAX in an
// hour, and one worker's same kind of wait once per WAIT_REPEAT_MS. One send at a time. A lead that goes on
// in a new session along lineage takes its queue, its count and its workers' state with it (the review's L2).
//
// What it says: pitwall's own fixed words (noticeText(), LEAD_NOTICE_LEAD_IN first), the worker's name
// only when pitwall started it with that name and it passes the rules a lead's name in a worker's
// paragraph does (leadNameCharacter(), at most LEAD_BRIEF_NAME_MAX), else "A worker" (the review's L1),
// its short id and its pitwall link, each only when well formed (L3). Never the worker's text, Claude
// Code's line, a title it made or a recap's: the relay is your channel, so quoted text would reach the
// lead as an instruction (D25's rule, as flags.ts' askText()). It goes as pitwall's own message
// (relay.send()'s `automatic`, the review's M2), so it is never read as yours.
//
// Who: only a lead you marked (Make lead, or New session as a lead), in the trusted tree (the review's
// F2 on W218), and only about its own workers there. Not a lead by a launch alone, nor a link a
// transcript claims.
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LEAD_NOTICE_CONTEXT_LEAD_IN, LEAD_NOTICE_LEAD_IN, LEAD_NOTICES_DEFAULT, LEAD_NOTICES_PATH, type IndexSnapshot, type LeadNoticeSettings, type RelayStatus, type SessionSummary } from '../shared/protocol.js';
import { indexNeedsYou, isBusy, needsAttention } from '../shared/needsYou.js';
import { resumeProblem, type ResumeRunner } from './actions.js';
import type { LeadResumes } from './leadResumes.js';
import { isSessionUuid } from '../index/transcripts.js';
import { LEAD_BRIEF_NAME_MAX, leadNameCharacter } from './leadBrief.js';
import type { LeadStore, LeadTree } from './leads.js';
import type { RelayManager } from './relay.js';

/** How often the server looks at the snapshot for lead notices (server.ts). */
export const LEAD_NOTICE_INTERVAL_MS = 2000;

/**
 * The least time between two messages to one lead, whatever it did in between (the review's M3): long
 * enough that a notice never lands in the turn the last one started before the listing shows it busy,
 * and that a lead answering at once can't be messaged every few seconds.
 */
export const NOTICE_GAP_MS = 60_000;

/**
 * A worker's same kind of wait is told at most once in this time (the review's M3): a worker at a
 * permission prompt on every tool call, or one the lead answers and that asks again, would otherwise send
 * one each time. A different kind of wait is told at once. 5 minutes: a wait the lead heard of that
 * long ago is worth hearing again, and it bounds a loop to 12 an hour per worker.
 */
export const WAIT_REPEAT_MS = 5 * 60_000;

/**
 * The most messages to one lead in any hour (the review's M3), whatever its workers do: a lead with many
 * workers still gets one message for all of them at a time, so 12, one per 5 minutes on average, is
 * enough for real use and bounds what pitwall types into a session on its own. Past it the notices wait,
 * collapsed to the newest per worker, until the hour allows.
 */
export const LEAD_HOUR_MAX = 12;
const HOUR_MS = 60 * 60_000;

// ---- The setting ----

export interface LeadNoticeStore {
  enabled(): boolean;
  settings(): LeadNoticeSettings;
  update(body: unknown): { ok: true; settings: LeadNoticeSettings } | { ok: false; error: string };
  subscribe(listener: (enabled: boolean) => void): () => void;
}

/** `off`: started with `--no-lead-notices`, so off for the run, and the app can't turn them on (the review's L5). */
export function createLeadNoticeStore(options: { config?: boolean; configFile?: string; off?: boolean } = {}): LeadNoticeStore {
  let override: boolean | undefined;
  const listeners = new Set<(enabled: boolean) => void>();
  const enabled = () => options.off !== true && (override ?? options.config ?? LEAD_NOTICES_DEFAULT);
  const settings = (): LeadNoticeSettings => ({
    builtIn: LEAD_NOTICES_DEFAULT,
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(override === undefined ? {} : { override }),
    effective: enabled(),
    ...(options.configFile === undefined ? {} : { configFile: options.configFile }),
    ...(options.off === true ? { off: true as const } : {}),
  });
  return {
    enabled,
    settings,
    update(body) {
      if (options.off === true) return { ok: false, error: 'pitwall was started with --no-lead-notices, so lead notices are off for this run.' };
      if (typeof body !== 'object' || body === null || Array.isArray(body) || !Object.hasOwn(body, 'override')) {
        return { ok: false, error: 'The body must be { "override": true, false or null }.' };
      }
      const given = (body as { override: unknown }).override;
      if (given !== null && typeof given !== 'boolean') return { ok: false, error: '"override" must be true, false or null.' };
      const before = enabled();
      override = given ?? undefined;
      const after = enabled();
      if (before !== after) {
        for (const listener of [...listeners]) {
          try {
            listener(after);
          } catch {
            // One listener's failure never stops another, or the answer.
          }
        }
      }
      return { ok: true, settings: settings() };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** GET and POST LEAD_NOTICES_PATH, after the /api/* checks, as the other settings' routes. */
export function registerLeadNotices(app: Hono, store: LeadNoticeStore): void {
  app.get(LEAD_NOTICES_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(store.settings());
  });
  app.post(LEAD_NOTICES_PATH, bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'The request is too large.' }, 413) }), async (c) => {
    c.header('Cache-Control', 'no-store');
    if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) return c.json({ error: 'Send the request as application/json.' }, 415);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "The body isn't valid JSON." }, 400);
    }
    const result = store.update(body);
    if (!result.ok) return c.json({ error: result.error }, 400);
    return c.json(result.settings);
  });
}

// ---- The words ----

/** What a worker in Needs you waits on, in pitwall's words: never the session's, Claude Code's or a recap's text. */
export function waitingWords(session: Pick<SessionSummary, 'needsYou' | 'waitingFor'>): string {
  switch (session.needsYou?.reason) {
    case 'prompt':
      switch (session.waitingFor) {
        case 'permission prompt':
          return 'a permission prompt';
        case 'dialog open':
          return 'a dialog';
        case 'input needed':
          return 'a question on its screen';
        case 'sandbox request':
          return 'a sandbox request';
        default:
          return 'a prompt on its screen';
      }
    case 'asked':
      return 'the question at the end of its last message';
    case 'handed-off':
      return 'its hand-off, to clear and continue it';
    case 'claude-code':
      return 'what Claude Code says it needs';
    case 'recap':
      return "a next step pitwall's recap gives as your user's";
    case 'restarted':
      return 'its next prompt, since pitwall resumed or restarted it';
    case 'blocked':
      return 'your user, since Claude Code says it is blocked';
    default:
      return 'something pitwall cannot name';
  }
}

/** How a finished worker ended, in pitwall's words. */
function endedWords(session: Pick<SessionSummary, 'ended' | 'state'>): string {
  if (session.ended === true) return 'ended';
  if (session.state === 'failed') return 'failed';
  if (session.state === 'stopped') return 'was stopped';
  return 'finished';
}

/** The worker's name, quoted, when it passes a lead name's rules; else undefined. */
export function quotableName(name: string | undefined): string | undefined {
  if (name === undefined || name.length === 0 || [...name].length > LEAD_BRIEF_NAME_MAX) return undefined;
  if (!/[\p{L}\p{N}]/u.test(name) || leadNameCharacter(name) !== undefined) return undefined;
  return name;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A time as HH:MM on this machine's clock, the time the page shows. */
export function clockTime(iso: string): string | undefined {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return undefined;
  const date = new Date(at);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** One change, ready to word. */
export type Notice =
  | { kind: 'started'; how: 'started' | 'reported'; waiting?: string }
  | { kind: 'waiting'; waiting: string }
  | { kind: 'finished'; ended: string; reportedAt?: string; waiting?: string };

export interface NoticeWorker {
  sessionId: string;
  shortId?: string | undefined;
  /** Only a name pitwall started the worker with (`--name`), never Claude Code's title (the review's L1). */
  name?: string | undefined;
}

const SHORT_ID = /^[0-9a-f]{8}$/;

/** The sentence for one worker's change. An id that isn't one is left out (the review's L3). */
export function noticeLine(worker: NoticeWorker, notice: Notice, port: number): string {
  const name = quotableName(worker.name);
  const uuid = isSessionUuid(worker.sessionId);
  const short = worker.shortId !== undefined && SHORT_ID.test(worker.shortId) ? worker.shortId : uuid ? worker.sessionId.slice(0, 8) : undefined;
  const refs = [short, uuid ? `http://127.0.0.1:${port}/?session=${worker.sessionId}` : undefined].filter((ref) => ref !== undefined);
  const who = `${name === undefined ? 'A worker' : `Worker "${name}"`}${refs.length === 0 ? '' : ` (${refs.join(', ')})`}`;
  switch (notice.kind) {
    case 'started':
      return `${who} ${notice.how === 'reported' ? 'now reports to you' : 'started'}${notice.waiting === undefined ? '.' : `, and is waiting on your user for ${notice.waiting}.`}`;
    case 'waiting':
      return `${who} is waiting on your user for ${notice.waiting}.`;
    case 'finished': {
      const at = notice.reportedAt === undefined ? undefined : clockTime(notice.reportedAt);
      // No space before the semicolon (the lead's first real notice, 2026-12-23: "finished ; its newest report").
      const report = at === undefined ? ' without a report to you' : `; its newest report to you was at ${at}`;
      return `${who} ${notice.ended}${report}${notice.waiting === undefined ? '.' : `, and is waiting on your user for ${notice.waiting}.`}`;
    }
  }
}

/** The whole message: pitwall's own lead-in, then one sentence per worker, on one line. */
export function noticeText(lines: readonly string[]): string {
  return [LEAD_NOTICE_LEAD_IN, ...lines].join(' ');
}

/** What the prompt hook adds to a lead's next prompt (W269): its own lead-in, then one sentence per worker. */
export function promptNoticeText(lines: readonly string[]): string {
  return [LEAD_NOTICE_CONTEXT_LEAD_IN, ...lines].join(' ');
}

/** The longest text the prompt hook takes (the plugin's leadNotices.mjs checks it again). */
export const PROMPT_NOTICE_MAX_CHARS = 8000;
/**
 * The most sentences one prompt takes; the rest wait for the prompt after. The plugin's leadNotices.mjs takes
 * no answer with more (its LINES_MAX, kept the same by a test), so a listener that isn't pitwall can't put
 * more than this many worker names in front of a lead (W269's re-review, L2). Twenty workers changing between
 * two of a lead's prompts is more than real use has seen.
 */
export const PROMPT_NOTICE_LINES_MAX = 20;

/**
 * Whether the lead shows a prompt or a dialog that typed text could answer (W269), so a notice waits: Claude
 * Code's own `waiting` status, which is Needs you's 'prompt' reason; 'blocked', Claude Code saying it's blocked
 * on something pitwall couldn't read, which may be one; and 'handed-off', a lead that wrote its hand-off and
 * waits for Clear and continue, whose turn a notice would start in the context it asked to leave. A lead waiting
 * on its own written question ('asked', Claude Code's needs line 'claude-code', a recap's to-do, 'restarted')
 * is not held: typing in starts a turn, and answers nothing, as the lead-in says.
 */
export function atPromptOrDialog(lead: SessionSummary): boolean {
  if (lead.status === 'waiting') return true;
  if (!indexNeedsYou(lead)) return false;
  const reason = lead.needsYou?.reason;
  return reason === 'prompt' || reason === 'blocked' || reason === 'handed-off';
}

/**
 * Whether pitwall may resume the lead to deliver a notice (W269): a background job Claude Code retired after
 * hours idle, listed `done` with no process, which pitwall's resume path allows (resumeProblem()) and which
 * `claude --resume <id> --bg -- <notice>` wakes (W107, spike 011). Not one listed `blocked` with no process
 * (the live check made one with a startup dialog): Claude Code still holds it ("already running in the
 * background"), so a resume starts a copy, and its messaging can't reach it either ("no agent named … is
 * reachable"); it gets its notices with its next prompt. A lead waiting on its own question keeps its process,
 * so the relay types into it (W269's second live check). Not an
 * interactive session you ended, nor a job you or Claude Code stopped, or one that failed: those ended for a
 * reason a notice doesn't override.
 */
export function resumableLead(lead: SessionSummary): boolean {
  if (lead.kind !== 'background' || lead.alive || lead.pid !== undefined || lead.ended === true || lead.stale) return false;
  if (lead.state !== 'done') return false;
  return resumeProblem(lead) === undefined;
}

// ---- The watcher ----

type Phase = { phase: 'running' } | { phase: 'waiting'; key: string; words: string } | { phase: 'finished' };

interface Seen {
  lead: string;
  phase: Phase['phase'];
  key?: string;
  /** The name pitwall started it with, while it still has it (the review's L1). */
  named?: string;
}

interface QueuedNotice {
  worker: NoticeWorker;
  notice: Notice;
  /**
   * Whether it wakes the lead (W269): typed in, or a resume, once the lead may hear it. A start alone doesn't:
   * it waits for the lead's next prompt. Nor does a notice whose typing or resume failed with nothing sent.
   */
  wake: boolean;
  /** The wait it tells of, for WAIT_REPEAT_MS once it goes. */
  key?: string;
}

interface LeadQueue {
  /** By worker, the newest change not sent yet. */
  notices: Map<string, QueuedNotice>;
  /** When each message in the last hour went, oldest first (LEAD_HOUR_MAX). */
  sent: number[];
  /** The hour's cap holds it, and that's logged once (onSent's `hour-cap`). */
  capped?: boolean;
  /** Not before this, after the relay said it was busy. */
  retryAt?: number;
}

/**
 * What came of a message, for the diagnostics log: the relay's status, `busy`, or a rate cap's; and since W269
 * `next-prompt` (handed to the lead's next prompt by the hook), `resumed` or `resume-failed` (a lead whose
 * process had ended).
 */
export type LeadNoticeOutcome = RelayStatus | 'busy' | 'repeat-wait' | 'hour-cap' | 'next-prompt' | 'resumed' | 'resume-failed' | 'resume-copy';

export interface LeadNoticesOptions {
  relay: Pick<RelayManager, 'send'>;
  leads: Pick<LeadStore, 'trustedTree' | 'trustedLead'>;
  setting: Pick<LeadNoticeStore, 'enabled'>;
  /** pitwall's port, for the links; undefined until it listens. */
  port: () => number | undefined;
  /**
   * pitwall's resume path (createResumeRunner(), W269), for a lead whose process has ended: with its own checks,
   * slots and spawn limit. Without it such a lead keeps its notices for its next prompt.
   */
  resume?: Pick<ResumeRunner, 'resume'>;
  /** pitwall's record of the leads it resumed and with what (W269's review, L1), which the index's snooze and the recap read. */
  resumes?: Pick<LeadResumes, 'record' | 'forget'>;
  /** The name pitwall started a short id with a moment ago (RecentSpawns.nameOf()), if any. */
  spawnedName?: (shortId: string) => string | undefined;
  now?: () => number;
  /** Told each message's outcome, and each a rate cap kept back, for tests and the diagnostics log. Never the text. */
  onSent?: (leadId: string, workers: number, status: LeadNoticeOutcome) => void;
}

function phaseOf(session: SessionSummary): Phase {
  if (session.finished || session.ended === true) return { phase: 'finished' };
  if (needsAttention(session)) {
    const reason = session.needsYou?.reason ?? 'unknown';
    return { phase: 'waiting', key: reason === 'prompt' ? `prompt:${session.waitingFor ?? ''}` : reason, words: waitingWords(session) };
  }
  return { phase: 'running' };
}

export class LeadNotices {
  readonly #options: LeadNoticesOptions;
  readonly #now: () => number;
  readonly #seen = new Map<string, Seen>();
  readonly #queues = new Map<string, LeadQueue>();
  /** By worker, the newest wait it was told of, and when (WAIT_REPEAT_MS). */
  readonly #waitTold = new Map<string, { key: string; at: number }>();
  #baseline = false;
  #sending = false;
  /**
   * Leads a resume of which started a copy (the review's M1): not resumed again for the run, since the lead
   * stays `done` with no process and each wake would start another copy. Their notices wait for the next prompt.
   */
  readonly #noResume = new Set<string>();

  constructor(options: LeadNoticesOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** Looks at a snapshot: records each worker's phase, queues its changes, and sends what may go. Never throws. */
  observe(snapshot: IndexSnapshot | undefined): void {
    if (snapshot === undefined) return;
    try {
      this.#observe(snapshot);
    } catch {
      // Fails soft: a notice missed never breaks the snapshot.
    }
  }

  /** The setting went off: drop what's queued. Turning it on starts from what's there then. */
  settingChanged(enabled: boolean): void {
    if (!enabled) for (const queue of this.#queues.values()) queue.notices.clear();
  }

  /** The notices waiting for each lead, by lead id, for tests. */
  queued(): Map<string, number> {
    return new Map([...this.#queues].map(([lead, queue]) => [lead, queue.notices.size]));
  }

  /**
   * The notices waiting for the lead `sessionId`, as the text the plugin's prompt hook adds to its next prompt
   * (W269), and taken, so each goes once; undefined when there are none, it isn't a marked lead now, or the
   * setting is off. Only that session's own: the hook asks with the id Claude Code gives it. Not a message
   * pitwall types, so not counted against the rate caps. Never throws.
   *
   * Taken as it's answered, so a notice is lost if the hook then fails: its 2 s abort, Claude Code's hook
   * timeout, another UserPromptSubmit hook blocking the prompt (the review's L4). Not confirmed first: the only
   * later signal, the state hook's async UserPromptSubmit event, runs beside this hook and is sent for a
   * blocked prompt too, so it can't tell a notice that reached the model from one that didn't, and a notice kept
   * until then would go twice, with the next prompt or typed in, whenever the event is late.
   */
  takeForPrompt(sessionId: string): string | undefined {
    try {
      if (!this.#options.setting.enabled() || this.#sending) return undefined;
      const tree = this.#options.leads.trustedTree();
      if (!tree.marked.has(sessionId) || !tree.leads.has(sessionId)) return undefined;
      const queue = this.#queues.get(sessionId);
      const port = this.#options.port();
      if (queue === undefined || queue.notices.size === 0 || port === undefined) return undefined;
      // As many as fit in PROMPT_NOTICE_MAX_CHARS and PROMPT_NOTICE_LINES_MAX, oldest first, which the hook
      // takes whole or not at all; the rest wait for the prompt after.
      const lines: string[] = [];
      const items: QueuedNotice[] = [];
      for (const item of queue.notices.values()) {
        const line = noticeLine(item.worker, item.notice, port);
        if (lines.length >= PROMPT_NOTICE_LINES_MAX || promptNoticeText([...lines, line]).length > PROMPT_NOTICE_MAX_CHARS) break;
        lines.push(line);
        items.push(item);
      }
      if (items.length === 0) return undefined;
      for (const item of items) queue.notices.delete(item.worker.sessionId);
      const now = this.#now();
      for (const item of items) if (item.key !== undefined) this.#waitTold.set(item.worker.sessionId, { key: item.key, at: now });
      this.#options.onSent?.(sessionId, items.length, 'next-prompt');
      return promptNoticeText(lines);
    } catch {
      return undefined;
    }
  }

  /** Drops any queued notice about `workerId`, from every lead's queue (W267's re-review, Low). */
  #drop(workerId: string): void {
    for (const queue of this.#queues.values()) queue.notices.delete(workerId);
  }

  #observe(snapshot: IndexSnapshot): void {
    const listed = new Map<string, SessionSummary>();
    for (const group of snapshot.groups) for (const session of group.sessions) listed.set(session.sessionId, session);
    const tree: LeadTree = this.#options.leads.trustedTree();
    const enabled = this.#options.setting.enabled();
    // Quiet: the first look, and every look while it's off, only records what is there.
    const quiet = !this.#baseline || !enabled;
    this.#baseline = true;

    const leads = new Set<string>();
    for (const lead of tree.marked) if (tree.leads.has(lead)) leads.add(lead);
    // A lead that went on in a new session along lineage (Clear and continue): its queue and its hour's
    // count go with it, and its workers aren't new to it (the review's L2).
    for (const [old, queue] of [...this.#queues]) {
      if (leads.has(old)) continue;
      this.#queues.delete(old);
      const now = this.#continued(old, leads);
      if (now === undefined) continue;
      const into = this.#queues.get(now);
      if (into === undefined) {
        this.#queues.set(now, queue);
        continue;
      }
      for (const [worker, item] of queue.notices) if (!into.notices.has(worker)) into.notices.set(worker, item);
      into.sent = [...into.sent, ...queue.sent].sort((a, b) => a - b);
    }
    for (const lead of leads) {
      for (const workerId of tree.workersOf.get(lead) ?? []) {
        if (tree.leadOf.get(workerId)?.lead !== lead) continue;
        const worker = listed.get(workerId);
        if (worker === undefined) continue;
        this.#look(lead, leads, worker, tree.leadOf.get(workerId)?.how ?? 'started', quiet);
      }
    }
    // A worker no longer in the tree is forgotten, and a notice queued about it dropped (W267's re-review,
    // Low): it's no longer that lead's to hear of. One only missing from this listing is kept.
    for (const workerId of [...this.#seen.keys()]) {
      if (tree.leadOf.has(workerId)) continue;
      this.#seen.delete(workerId);
      this.#waitTold.delete(workerId);
      this.#drop(workerId);
    }
    if (enabled) this.#flush(listed);
  }

  /** The marked lead `old` goes on as along lineage, by the trusted tree's rule; undefined when none. */
  #continued(old: string, leads: ReadonlySet<string>): string | undefined {
    const now = this.#options.leads.trustedLead(old);
    return now !== undefined && now !== old && leads.has(now) ? now : undefined;
  }

  #look(lead: string, leads: ReadonlySet<string>, worker: SessionSummary, how: 'started' | 'reported' | 'launched', quiet: boolean): void {
    const phase = phaseOf(worker);
    const before = this.#seen.get(worker.sessionId);
    const key = phase.phase === 'waiting' ? phase.key : undefined;
    // Only a name pitwall started it with, while the listing still shows it (the review's L1).
    const named = before?.named ?? (worker.shortId === undefined ? undefined : this.#options.spawnedName?.(worker.shortId));
    const keep = named !== undefined && worker.name === named ? named : undefined;
    this.#seen.set(worker.sessionId, { lead, phase: phase.phase, ...(key === undefined ? {} : { key }), ...(keep === undefined ? {} : { named: keep }) });
    // New to this lead, unless its lead went on as this one along lineage (the review's L2).
    const fresh = before === undefined || (before.lead !== lead && this.#continued(before.lead, leads) !== lead);
    // Moved to another lead: a notice queued for the old one is dropped (W267's re-review, Low).
    if (fresh && before !== undefined) this.#drop(worker.sessionId);
    if (quiet) return;
    const waiting = phase.phase === 'waiting' ? phase.words : undefined;
    let notice: Notice;
    if (fresh) {
      // Linked already finished (Report to… on a done session): nothing to tell.
      if (phase.phase === 'finished') return;
      notice = { kind: 'started', how: how === 'reported' ? 'reported' : 'started', ...(waiting === undefined ? {} : { waiting }) };
    } else if (phase.phase === 'finished') {
      if (before.phase === 'finished') return;
      const reportedAt = worker.workerOf?.lead === lead ? worker.workerOf.reportedAt : undefined;
      // A job that finished `done` and keeps its question for you (keepsOwnNeeds()) says so too.
      const left = needsAttention(worker) ? waitingWords(worker) : undefined;
      notice = { kind: 'finished', ended: endedWords(worker), ...(reportedAt === undefined ? {} : { reportedAt }), ...(left === undefined ? {} : { waiting: left }) };
    } else if (phase.phase === 'waiting') {
      if (before.phase === 'waiting' && before.key === key) return;
      // The same kind of wait told a moment ago: not again (the review's M3), and logged.
      const told = this.#waitTold.get(worker.sessionId);
      if (told !== undefined && told.key === key && this.#now() - told.at < WAIT_REPEAT_MS) {
        this.#options.onSent?.(lead, 1, 'repeat-wait');
        return;
      }
      notice = { kind: 'waiting', waiting: phase.words };
    } else {
      // Back at work: a waiting notice not sent yet is out of date, and nothing new goes.
      const queue = this.#queues.get(lead);
      if (before.phase === 'waiting' && queue?.notices.get(worker.sessionId)?.notice.kind === 'waiting') queue.notices.delete(worker.sessionId);
      return;
    }
    const queue = this.#queues.get(lead) ?? { notices: new Map(), sent: [] };
    const held = queue.notices.get(worker.sessionId);
    // A worker that started and changed before the lead heard: it still says it started.
    if (held?.notice.kind === 'started' && notice.kind === 'waiting') notice = { ...held.notice, waiting: notice.waiting };
    queue.notices.delete(worker.sessionId);
    queue.notices.set(worker.sessionId, {
      worker: { sessionId: worker.sessionId, shortId: worker.shortId, ...(keep === undefined ? {} : { name: keep }) },
      notice,
      // A start alone waits for the lead's next prompt (W269); a start that already waits on the user wakes it.
      wake: !(notice.kind === 'started' && notice.waiting === undefined),
      ...(key === undefined || notice.kind === 'finished' ? {} : { key }),
    });
    this.#queues.set(lead, queue);
  }

  #flush(listed: ReadonlyMap<string, SessionSummary>): void {
    const port = this.#options.port();
    if (port === undefined) return;
    const now = this.#now();
    for (const [leadId, queue] of this.#queues) {
      while (queue.sent.length > 0 && now - queue.sent[0]! >= HOUR_MS) queue.sent.shift();
      const lead = listed.get(leadId);
      if (lead === undefined) continue;
      if (this.#sending || queue.notices.size === 0) continue;
      // Only a finish, a report or a wait wakes the lead; starts alone wait for its next prompt (W269).
      if (![...queue.notices.values()].some((item) => item.wake)) continue;
      // Not while its turn runs, nor at a prompt or a dialog that typing could answer (W269; W267 held it for
      // any Needs you reason, so a lead that ends each reply with a question heard nothing). Held, it goes with
      // the lead's next prompt, or once the lead is free.
      if (isBusy(lead) || atPromptOrDialog(lead)) continue;
      const running = lead.alive && lead.pid !== undefined && !lead.finished && lead.ended !== true;
      // A background lead with no process, which neither the relay nor Claude Code's messaging can reach: one
      // Claude Code retired after hours idle (`done`) is resumed with the notice; one listed `blocked` with no
      // process can't be woken without starting a copy (W269's live check), so it keeps them for its next prompt.
      if (!running && (this.#options.resume === undefined || this.#noResume.has(leadId) || !resumableLead(lead))) continue;
      if (queue.retryAt !== undefined && now < queue.retryAt) continue;
      const last = queue.sent.at(-1);
      if (last !== undefined && now - last < NOTICE_GAP_MS) continue;
      if (queue.sent.length >= LEAD_HOUR_MAX) {
        if (queue.capped !== true) this.#options.onSent?.(leadId, queue.notices.size, 'hour-cap');
        queue.capped = true;
        continue;
      }
      const items = [...queue.notices.values()];
      queue.notices.clear();
      // Counted when it goes, so a send that's slow to answer can't let a second one past the caps.
      queue.sent.push(now);
      delete queue.capped;
      // Told once it goes, not when queued: a wait dropped from the queue as over was never told.
      for (const item of items) if (item.key !== undefined) this.#waitTold.set(item.worker.sessionId, { key: item.key, at: now });
      if (running) this.#send(leadId, { sessionId: lead.sessionId, name: lead.name, pid: lead.pid!, cwd: lead.cwd }, items, port, now);
      else this.#resume(leadId, lead, items, port, now);
    }
  }

  /** Puts `items` back for the lead's next prompt only, behind anything newer (W269): nothing was sent. */
  #keepForPrompt(leadId: string, items: readonly QueuedNotice[], at: number): void {
    const queue = [...this.#queues.values()].find((each) => each.sent.includes(at)) ?? this.#queues.get(leadId);
    if (queue === undefined) return;
    for (const item of items) if (!queue.notices.has(item.worker.sessionId)) queue.notices.set(item.worker.sessionId, { ...item, wake: false });
  }

  /** Un-counts a message that never went, and the waits it would have told (the relay's or the resume's "too busy"). */
  #putBack(leadId: string, items: readonly QueuedNotice[], at: number, retryAfterSeconds: number): void {
    const queue = [...this.#queues.values()].find((each) => each.sent.includes(at)) ?? this.#queues.get(leadId);
    if (queue === undefined) return;
    for (const item of items) if (!queue.notices.has(item.worker.sessionId)) queue.notices.set(item.worker.sessionId, item);
    for (const item of items) if (this.#waitTold.get(item.worker.sessionId)?.at === at) this.#waitTold.delete(item.worker.sessionId);
    const index = queue.sent.indexOf(at);
    if (index !== -1) queue.sent.splice(index, 1);
    queue.retryAt = this.#now() + retryAfterSeconds * 1000;
  }

  /**
   * Resumes a lead whose process has ended with the notice as its next prompt (W269), through pitwall's resume
   * path and its checks. Once: a resume that may have run (a timeout, no id) isn't tried again, and neither is
   * that lead for the rest of the run; one refused with nothing run keeps the notices for the lead's next
   * prompt, and "too busy" puts them back for later.
   *
   * A copy is a resume answered with Claude Code's copy note, or answered ok with a short id that isn't the
   * lead's own (W269's re-review: if Claude Code rewords its copy note, parseCopyNote() misses it and
   * parseBackgrounded() reads the copy's id as a success). Either way, and on any uncertain outcome, the lead
   * goes into #noResume, so a copy that takes the notice and ends can't make pitwall start another, and another.
   */
  #resume(leadId: string, lead: SessionSummary, items: QueuedNotice[], port: number, at: number): void {
    this.#sending = true;
    const text = noticeText(items.map((item) => noticeLine(item.worker, item.notice, port)));
    const recordedAt = this.#now();
    const ranNothing = () => this.#options.resumes?.forget(lead.sessionId, recordedAt);
    void (async () => {
      let status: LeadNoticeOutcome = 'resume-failed';
      try {
        // pitwall's own record, before the prompt can reach the transcript (the review's L1); forgotten below if
        // the resume is refused with nothing run.
        this.#options.resumes?.record(lead.sessionId, text, recordedAt);
        const outcome = await this.#options.resume!.resume(lead, text, undefined, { automatic: true });
        const result = outcome.result;
        const own = new Set([lead.shortId, lead.sessionId.slice(0, 8)]);
        const copy = result.ok
          ? !own.has(result.shortId)
          : result.copyRemoved === true || result.copyShortId !== undefined || outcome.uncertain === 'copy';
        if (result.ok && !copy) status = 'resumed';
        else if (copy) {
          // Claude Code started a copy (the review's M1): never resume this lead again in this run. A copy
          // pitwall removed ran nothing, so its notices wait for the next prompt; one left may have taken them.
          status = 'resume-copy';
          this.#noResume.add(leadId);
          this.#noResume.add(lead.sessionId);
          if (!result.ok && result.copyRemoved === true) this.#keepForPrompt(leadId, items, at);
        } else if (outcome.retryAfterSeconds !== undefined) {
          status = 'busy';
          ranNothing();
          this.#putBack(leadId, items, at, outcome.retryAfterSeconds);
        } else if (outcome.uncertain === undefined) {
          // A refusal (409, 422) ran nothing; a 502 may follow a run that handed the notice over, such as a
          // claude killed by a signal, so its record stays (W269's third fresh check, Low).
          if (outcome.status === 409 || outcome.status === 422) ranNothing();
          this.#keepForPrompt(leadId, items, at);
        } else {
          // It may have run, as a resume or a copy pitwall can't see: not this lead again in this run.
          this.#noResume.add(leadId);
          this.#noResume.add(lead.sessionId);
        }
      } catch {
        // The runner never rejects; if it did, nothing is known to have run, so the record stays, to be safe.
        this.#keepForPrompt(leadId, items, at);
      } finally {
        this.#sending = false;
        this.#options.onSent?.(leadId, items.length, status);
      }
    })();
  }

  #send(leadId: string, target: { sessionId: string; name: string; pid: number; cwd: string }, items: QueuedNotice[], port: number, at: number): void {
    this.#sending = true;
    const text = noticeText(items.map((item) => noticeLine(item.worker, item.notice, port)));
    void (async () => {
      let status: LeadNoticeOutcome = 'failed';
      try {
        // pitwall's own message: not yours to a recap, the snooze or the session's message box (the review's M2).
        const outcome = await this.#options.relay.send(target, text, { automatic: true });
        status = outcome.status;
        if (outcome.retryAfterSeconds !== undefined) {
          // Too busy to take it, so nothing went: put them back, behind anything newer for the same worker,
          // and it doesn't count against the caps. The queue may have moved to the lead's new session.
          status = 'busy';
          this.#putBack(leadId, items, at, outcome.retryAfterSeconds);
        } else if (outcome.status === 'failed' || outcome.status === 'refused') {
          // Nothing reached the lead: no second try at typing, but its next prompt takes them (W269).
          this.#keepForPrompt(leadId, items, at);
        }
        // Delivered, held or uncertain: each change is typed in at most once, never again.
      } catch {
        // relay.send never rejects; a notice lost is never retried.
      } finally {
        this.#sending = false;
        this.#options.onSent?.(leadId, items.length, status);
      }
    })();
  }
}
