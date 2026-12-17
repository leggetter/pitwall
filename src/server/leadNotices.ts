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
// When: queued per lead, the newest per worker, and sent together in one message only while the lead is
// listed, alive, not at work (isBusy()) and not in Needs you itself (needsAttention()), and not within
// NOTICE_SETTLE_MS of the last message unless pitwall has seen the lead start and end a turn since, so
// a notice never lands while the turn the last one started still runs. One send at a time.
//
// What it says: pitwall's own fixed words (noticeText()), the worker's name only when it passes the
// rules a lead's name in a worker's paragraph does (leadNameCharacter(), at most LEAD_BRIEF_NAME_MAX),
// else "a worker", its short id and its pitwall link. Never the worker's text, Claude Code's line or a
// recap's: the relay sends it as yours, so quoted text would reach the lead as your instruction (D25's
// rule, as flags.ts' askText()).
//
// Who: only a lead you marked (Make lead, or New session as a lead), in the trusted tree (the review's
// F2 on W218), and only about its own workers there. Not a lead by a launch alone, nor a link a
// transcript claims.
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LEAD_NOTICES_DEFAULT, LEAD_NOTICES_PATH, type IndexSnapshot, type LeadNoticeSettings, type RelayStatus, type SessionSummary } from '../shared/protocol.js';
import { isBusy, needsAttention } from '../shared/needsYou.js';
import { LEAD_BRIEF_NAME_MAX, leadNameCharacter } from './leadBrief.js';
import type { LeadStore, LeadTree } from './leads.js';
import type { RelayManager } from './relay.js';

/** How often the server looks at the snapshot for lead notices (server.ts). */
export const LEAD_NOTICE_INTERVAL_MS = 2000;

/** After a message, how long the next waits for the lead to be seen at work and done, before it goes anyway. */
export const NOTICE_SETTLE_MS = 30_000;

// ---- The setting ----

export interface LeadNoticeStore {
  enabled(): boolean;
  settings(): LeadNoticeSettings;
  update(body: unknown): { ok: true; settings: LeadNoticeSettings } | { ok: false; error: string };
  subscribe(listener: (enabled: boolean) => void): () => void;
}

export function createLeadNoticeStore(options: { config?: boolean; configFile?: string } = {}): LeadNoticeStore {
  let override: boolean | undefined;
  const listeners = new Set<(enabled: boolean) => void>();
  const enabled = () => override ?? options.config ?? LEAD_NOTICES_DEFAULT;
  const settings = (): LeadNoticeSettings => ({
    builtIn: LEAD_NOTICES_DEFAULT,
    ...(options.config === undefined ? {} : { config: options.config }),
    ...(override === undefined ? {} : { override }),
    effective: enabled(),
    ...(options.configFile === undefined ? {} : { configFile: options.configFile }),
  });
  return {
    enabled,
    settings,
    update(body) {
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
  name?: string | undefined;
}

/** The sentence for one worker's change. */
export function noticeLine(worker: NoticeWorker, notice: Notice, port: number): string {
  const name = quotableName(worker.name);
  const short = worker.shortId ?? worker.sessionId.slice(0, 8);
  const who = `${name === undefined ? 'A worker' : `Worker "${name}"`} (${short}, http://127.0.0.1:${port}/?session=${worker.sessionId})`;
  switch (notice.kind) {
    case 'started':
      return `${who} ${notice.how === 'reported' ? 'now reports to you' : 'started'}${notice.waiting === undefined ? '.' : `, and is waiting on your user for ${notice.waiting}.`}`;
    case 'waiting':
      return `${who} is waiting on your user for ${notice.waiting}.`;
    case 'finished': {
      const at = notice.reportedAt === undefined ? undefined : clockTime(notice.reportedAt);
      const report = at === undefined ? 'without a report to you' : `; its newest report to you was at ${at}`;
      return `${who} ${notice.ended} ${report}${notice.waiting === undefined ? '.' : `, and is waiting on your user for ${notice.waiting}.`}`;
    }
  }
}

/** The whole message: pitwall's own lead-in, then one sentence per worker, on one line. */
export function noticeText(lines: readonly string[]): string {
  return [`pitwall's automatic notice about your workers, not a message from your user:`, ...lines].join(' ');
}

// ---- The watcher ----

type Phase = { phase: 'running' } | { phase: 'waiting'; key: string; words: string } | { phase: 'finished' };

interface Seen {
  lead: string;
  phase: Phase['phase'];
  key?: string;
}

interface LeadQueue {
  /** By worker, the newest change not sent yet. */
  notices: Map<string, { worker: NoticeWorker; notice: Notice }>;
  /** When the last message went, and whether the lead has been seen at work since. */
  sentAt?: number;
  busySince?: boolean;
  /** Not before this, after the relay said it was busy. */
  retryAt?: number;
}

export interface LeadNoticesOptions {
  relay: Pick<RelayManager, 'send'>;
  leads: Pick<LeadStore, 'trustedTree'>;
  setting: Pick<LeadNoticeStore, 'enabled'>;
  /** pitwall's port, for the links; undefined until it listens. */
  port: () => number | undefined;
  now?: () => number;
  /** Told each message's outcome, for tests and the diagnostics log. Never the text. */
  onSent?: (leadId: string, workers: number, status: RelayStatus | 'busy') => void;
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
  #baseline = false;
  #sending = false;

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
    if (!enabled) this.#queues.clear();
  }

  /** The notices waiting for each lead, by lead id, for tests. */
  queued(): Map<string, number> {
    return new Map([...this.#queues].map(([lead, queue]) => [lead, queue.notices.size]));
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
    for (const lead of tree.marked) {
      if (!tree.leads.has(lead)) continue;
      leads.add(lead);
      for (const workerId of tree.workersOf.get(lead) ?? []) {
        if (tree.leadOf.get(workerId)?.lead !== lead) continue;
        const worker = listed.get(workerId);
        if (worker === undefined) continue;
        this.#look(lead, worker, tree.leadOf.get(workerId)?.how ?? 'started', quiet);
      }
    }
    // A worker no longer in the tree is forgotten; one only missing from this listing is kept.
    for (const workerId of [...this.#seen.keys()]) if (!tree.leadOf.has(workerId)) this.#seen.delete(workerId);
    // A lead no longer marked, or unmarked: nothing more goes to it.
    for (const lead of [...this.#queues.keys()]) if (!leads.has(lead)) this.#queues.delete(lead);
    if (enabled) this.#flush(listed);
  }

  #look(lead: string, worker: SessionSummary, how: 'started' | 'reported' | 'launched', quiet: boolean): void {
    const phase = phaseOf(worker);
    const before = this.#seen.get(worker.sessionId);
    const key = phase.phase === 'waiting' ? phase.key : undefined;
    this.#seen.set(worker.sessionId, { lead, phase: phase.phase, ...(key === undefined ? {} : { key }) });
    if (quiet) return;
    const fresh = before === undefined || before.lead !== lead;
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
      notice = { kind: 'waiting', waiting: phase.words };
    } else {
      // Back at work: a waiting notice not sent yet is out of date, and nothing new goes.
      const queue = this.#queues.get(lead);
      if (before.phase === 'waiting' && queue?.notices.get(worker.sessionId)?.notice.kind === 'waiting') queue.notices.delete(worker.sessionId);
      return;
    }
    const queue = this.#queues.get(lead) ?? { notices: new Map() };
    const held = queue.notices.get(worker.sessionId);
    // A worker that started and changed before the lead heard: it still says it started.
    if (held?.notice.kind === 'started' && notice.kind === 'waiting') notice = { ...held.notice, waiting: notice.waiting };
    queue.notices.delete(worker.sessionId);
    queue.notices.set(worker.sessionId, { worker: { sessionId: worker.sessionId, shortId: worker.shortId, name: worker.name }, notice });
    this.#queues.set(lead, queue);
  }

  #flush(listed: ReadonlyMap<string, SessionSummary>): void {
    const port = this.#options.port();
    if (port === undefined) return;
    const now = this.#now();
    for (const [leadId, queue] of this.#queues) {
      const lead = listed.get(leadId);
      if (lead === undefined) continue;
      if (queue.sentAt !== undefined && isBusy(lead)) queue.busySince = true;
      if (this.#sending || queue.notices.size === 0) continue;
      if (!lead.alive || lead.pid === undefined || lead.finished || lead.ended === true) continue;
      // Not while its turn runs, nor while it waits on you itself.
      if (isBusy(lead) || needsAttention(lead)) continue;
      if (queue.retryAt !== undefined && now < queue.retryAt) continue;
      if (queue.sentAt !== undefined && queue.busySince !== true && now - queue.sentAt < NOTICE_SETTLE_MS) continue;
      const items = [...queue.notices.values()];
      queue.notices.clear();
      this.#send(leadId, { sessionId: lead.sessionId, name: lead.name, pid: lead.pid, cwd: lead.cwd }, items, port);
    }
  }

  #send(leadId: string, target: { sessionId: string; name: string; pid: number; cwd: string }, items: { worker: NoticeWorker; notice: Notice }[], port: number): void {
    this.#sending = true;
    const text = noticeText(items.map((item) => noticeLine(item.worker, item.notice, port)));
    void (async () => {
      let status: RelayStatus | 'busy' = 'failed';
      try {
        const outcome = await this.#options.relay.send(target, text);
        status = outcome.status;
        const queue = this.#queues.get(leadId);
        if (outcome.retryAfterSeconds !== undefined) {
          // Too busy to take it, so nothing went: put them back, behind anything newer for the same worker.
          status = 'busy';
          if (queue !== undefined) {
            for (const item of items) if (!queue.notices.has(item.worker.sessionId)) queue.notices.set(item.worker.sessionId, item);
            queue.retryAt = this.#now() + outcome.retryAfterSeconds * 1000;
          }
        } else if (queue !== undefined) {
          // Delivered, held, refused, uncertain or failed: each change is told at most once, never again.
          queue.sentAt = this.#now();
          queue.busySince = false;
          delete queue.retryAt;
        }
      } catch {
        // relay.send never rejects; a notice lost is never retried.
      } finally {
        this.#sending = false;
        this.#options.onSent?.(leadId, items.length, status);
      }
    })();
  }
}
