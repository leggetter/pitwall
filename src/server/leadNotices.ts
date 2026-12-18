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
// listed, alive, not at work (isBusy()) and not needing you by the index (indexNeedsYou(), flagged or
// snoozed too: the review's M1), within the rate caps (the review's M3): NOTICE_GAP_MS between two
// messages to a lead, LEAD_HOUR_MAX in an hour, and one worker's same kind of wait once per
// WAIT_REPEAT_MS. One send at a time. A lead that goes on in a new session along lineage takes its queue,
// its count and its workers' state with it (the review's L2).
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
import { LEAD_NOTICE_LEAD_IN, LEAD_NOTICES_DEFAULT, LEAD_NOTICES_PATH, type IndexSnapshot, type LeadNoticeSettings, type RelayStatus, type SessionSummary } from '../shared/protocol.js';
import { indexNeedsYou, isBusy, needsAttention } from '../shared/needsYou.js';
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
      const report = at === undefined ? 'without a report to you' : `; its newest report to you was at ${at}`;
      return `${who} ${notice.ended} ${report}${notice.waiting === undefined ? '.' : `, and is waiting on your user for ${notice.waiting}.`}`;
    }
  }
}

/** The whole message: pitwall's own lead-in, then one sentence per worker, on one line. */
export function noticeText(lines: readonly string[]): string {
  return [LEAD_NOTICE_LEAD_IN, ...lines].join(' ');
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

/** What came of a message, for the diagnostics log: the relay's status, `busy`, or a rate cap's. */
export type LeadNoticeOutcome = RelayStatus | 'busy' | 'repeat-wait' | 'hour-cap';

export interface LeadNoticesOptions {
  relay: Pick<RelayManager, 'send'>;
  leads: Pick<LeadStore, 'trustedTree' | 'trustedLead'>;
  setting: Pick<LeadNoticeStore, 'enabled'>;
  /** pitwall's port, for the links; undefined until it listens. */
  port: () => number | undefined;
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
    // A worker no longer in the tree is forgotten; one only missing from this listing is kept.
    for (const workerId of [...this.#seen.keys()]) {
      if (tree.leadOf.has(workerId)) continue;
      this.#seen.delete(workerId);
      this.#waitTold.delete(workerId);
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
    if (quiet) return;
    // New to this lead, unless its lead went on as this one along lineage (the review's L2).
    const fresh = before === undefined || (before.lead !== lead && this.#continued(before.lead, leads) !== lead);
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
      if (!lead.alive || lead.pid === undefined || lead.finished || lead.ended === true) continue;
      // Not while its turn runs, nor while it waits on you itself, flagged or snoozed or not (the review's
      // M1): a notice would type into its prompt, and its arrival would end your snooze.
      if (isBusy(lead) || indexNeedsYou(lead)) continue;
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
      this.#send(leadId, { sessionId: lead.sessionId, name: lead.name, pid: lead.pid, cwd: lead.cwd }, items, port, now);
    }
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
          const queue = [...this.#queues.values()].find((each) => each.sent.includes(at)) ?? this.#queues.get(leadId);
          if (queue !== undefined) {
            for (const item of items) if (!queue.notices.has(item.worker.sessionId)) queue.notices.set(item.worker.sessionId, item);
            for (const item of items) if (this.#waitTold.get(item.worker.sessionId)?.at === at) this.#waitTold.delete(item.worker.sessionId);
            const index = queue.sent.indexOf(at);
            if (index !== -1) queue.sent.splice(index, 1);
            queue.retryAt = this.#now() + outcome.retryAfterSeconds * 1000;
          }
        }
        // Delivered, held, refused, uncertain or failed: each change is told at most once, never again.
      } catch {
        // relay.send never rejects; a notice lost is never retried.
      } finally {
        this.#sending = false;
        this.#options.onSent?.(leadId, items.length, status);
      }
    })();
  }
}
