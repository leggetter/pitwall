// The fake pitwall server the app check drives the web UI against. It serves the production build
// with pitwall's own security headers and CSP, its Host and Origin checks, its static file rules and
// the v3 WebSocket challenge, all imported from the server build (dist/server, dist/shared), never
// copied. Behind them it answers the snapshot, the directory list, conversation pages, the relay,
// attach (a made-up terminal screen at the size the page gives, drawn again on each resize), spawn,
// stop, remove, resume and end session (W90), which signals nothing, and a session's sub-agents and
// their transcripts (W77), from the made-up
// World in fixtures.ts, the editor list and open in an editor (W72), which opens nothing, and New
// session's uploads (W82), with the contract's checks, keeping nothing of a file but its size, and
// your made-up open pull requests (W95): GET PRS_PATH, the 'prs' message right after the first
// snapshot and on each change, and POST PRS_REFRESH_PATH, with the contract's 409 and 429; and
// recaps (W111), off unless a case turns them on: GET recapPath() and POST recapRefreshPath().
// Clone and start (W107), POST CLONE_PATH, which clones nothing: the world places the repo's PRs under
// a made-up clone a moment later, as discovery would. The supervisor (W114), off unless a case turns
// it on: its conversation, a message, Start, Stop and a decision for each draft, which run no claude.
//
// It never runs `claude`, reads no transcript, `~/.claude`, `.env` or `~/.pitwall`, and holds no real
// token: the token is random per run and only ever reaches the page in its URL's fragment. It imports
// only security.js, static.js and protocol.js from the build, which read nothing but webRoot.
//
// What the page did is recorded in `records`, for the parts to check: attaches, keys and resizes sent
// to an attached session, the sizes it gave each one, spawns, relayed messages, stops and removes,
// resumes, opens in an editor, ends, uploads, refreshes of the PR list, and every request.

import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import type {
  PermissionAnswerResult,
  ActionResult,
  CloneResult,
  AttachClientMessage,
  AttachmentResult,
  AttachmentType,
  ConversationPage,
  DirectoryList,
  EditorId,
  EditorList,
  EndSessionResult,
  IndexSnapshot,
  LeadBriefResult,
  LeadResult,
  PullRequestList,
  RecapRefreshResult,
  RelayResult,
  SessionRecap,
  ResumeResult,
  SessionSummary,
  SpawnRequest,
  SpawnResult,
  SubagentList,
  SupervisorDecision,
  TrustOutcome,
  UsageWindowKey,
} from '../../src/shared/protocol.js';
import { ownedPrsBySession, prNeedKind } from '../../src/shared/needsYou.js';
import { CLEAR_TIMEOUT_MARKER, COPY_SHORT_ID, NAMES, RECAP_CALL_MS, SUPERVISOR_HELD_ERROR, SUPERVISOR_STEP_MS, terminalScreen, trustScreen, UNTRUSTED_DIR, World, type ResetOptions, type TerminalSize } from './fixtures.js';

type Security = typeof import('../../src/server/security.js');
type Static = typeof import('../../src/server/static.js');
type Protocol = typeof import('../../src/shared/protocol.js');
type Work = typeof import('../../src/server/work.js');
type ContextLimitsModule = typeof import('../../src/server/contextLimits.js');
type HandoffModeModule = typeof import('../../src/server/handoffMode.js');
type LeadNoticesModule = typeof import('../../src/server/leadNotices.js');
type ClaudeDefaultsModule = typeof import('../../src/server/claudeDefaults.js');
type LinkCodesModule = typeof import('../../src/server/linkCodes.js');
type TrustModule = typeof import('../../src/server/trust.js');
type LeadBriefModule = typeof import('../../src/server/leadBrief.js');

/** pitwall's own modules, from the build. */
export interface Built {
  security: Security;
  static: Static;
  protocol: Protocol;
  /** The model and effort store and its checks (W119), so the fake server answers WORK_PATH as the real one. */
  work: Work;
  /** The context limits' store and checks (W246), so the fake server answers CONTEXT_LIMITS_PATH as the real one. */
  contextLimits: ContextLimitsModule;
  /** The hand-off mode's store and checks (W217), so the fake server answers HANDOFF_MODE_PATH and HANDOFF_THREAD_PATH as the real one. */
  handoffMode: HandoffModeModule;
  /** Lead notices' setting (W267), so the fake server answers LEAD_NOTICES_PATH as the real one. */
  leadNotices: LeadNoticesModule;
  /** Claude Code's defaults (W122), worked out from made-up settings files, never this machine's. */
  claudeDefaults: ClaudeDefaultsModule;
  /** The one-time codes for a pitwall link opened in a new tab (W175), so the fake issues and redeems them as the real server does. */
  linkCodes: LinkCodesModule;
  /** The trust terminal's message parser, key filter and busy answer (W214), so the fake takes and drops what the real one does. */
  trust: TrustModule;
  /** The lead's name check (W226, W253), so the fake refuses the names the real server does, in its words. */
  leadBrief: LeadBriefModule;
}

/** Imports the modules the fake server uses from a server build, such as dist. */
export async function importBuilt(dist: string): Promise<Built> {
  const load = (path: string) => import(pathToFileURL(join(dist, path)).href);
  const [security, staticFiles, protocol, work, claudeDefaults, linkCodes, trust, contextLimits, leadBrief, handoffMode, leadNotices] = await Promise.all([
    load('server/security.js'),
    load('server/static.js'),
    load('shared/protocol.js'),
    load('server/work.js'),
    load('server/claudeDefaults.js'),
    load('server/linkCodes.js'),
    load('server/trust.js'),
    load('server/contextLimits.js'),
    load('server/leadBrief.js'),
    load('server/handoffMode.js'),
    load('server/leadNotices.js'),
  ]);
  return { security: security as Security, static: staticFiles as Static, protocol: protocol as Protocol, work: work as Work, contextLimits: contextLimits as ContextLimitsModule, handoffMode: handoffMode as HandoffModeModule, leadNotices: leadNotices as LeadNoticesModule, claudeDefaults: claudeDefaults as ClaudeDefaultsModule, linkCodes: linkCodes as LinkCodesModule, trust: trust as TrustModule, leadBrief: leadBrief as LeadBriefModule };
}

export interface Records {
  /** Each attach socket's `open` the server accepted. */
  attaches: Array<{ sessionId: string; name: string; restart: boolean }>;
  /** Every key and resize the page sent an attached session. */
  inputs: Array<{ name: string; type: 'input' | 'resize'; data: string }>;
  /** Every size the page gave an attached session, in order: its `open`'s, then each resize's (W74). */
  sizes: Array<{ name: string; from: 'open' | 'resize' } & TerminalSize>;
  /** `attachments` only when the request had them (W82). */
  spawns: Array<{
    cwd: string;
    name?: string | undefined;
    profile?: string | undefined;
    model?: string | undefined;
    effort?: string | undefined;
    subagentModel?: string | undefined;
    promptLength: number;
    attachments?: string[] | undefined;
    /** Start a worker…'s lead (W218 piece 2), when the request named one. */
    lead?: string | undefined;
    /** With it, the lead's name the dialog's paragraph showed (the review's F3). */
    leadName?: string | undefined;
    /** New session's Role, Lead (W261), when the request asked for it. */
    role?: 'lead' | undefined;
  }>;
  /** Each POST of WORK_PATH (W119): the overrides sent, and the status they got. */
  workPosts: Array<{ overrides: unknown; status: number }>;
  /** Each POST of CONTEXT_LIMITS_PATH (W246): the overrides sent, and the status they got. */
  contextLimitPosts: Array<{ overrides: unknown; status: number }>;
  /** Each POST of HANDOFF_MODE_PATH or HANDOFF_THREAD_PATH (W217): the path, the body sent, and the status it got. */
  handoffModePosts: Array<{ path: string; body: unknown; status: number }>;
  /** Each POST of LEAD_NOTICES_PATH (W267): the body sent, and the status it got. */
  leadNoticePosts: Array<{ body: unknown; status: number }>;
  /**
   * Each upload to ATTACHMENTS_PATH (W82), in the order they were answered: its name, type and size,
   * the status it got, and its id when kept. `aborted` is one the page gave up on before its answer.
   */
  uploads: Array<{ name: string; type: string; size: number; status: number | 'aborted'; id?: string }>;
  /** Each DELETE of attachmentPath() (W82), by the id asked for, and the status it got: 204, 404 or 409. */
  deletes: Array<{ id: string; status: number }>;
  relays: Array<{ name: string; length: number }>;
  /** Each flag and unflag the server answered (W153), by the session's name, with the flag's reason and where it came from. */
  flags: Array<{ action: 'flag' | 'unflag'; name: string; reason?: string; from?: string }>;
  /** Each Not for me and Undo the server answered (W188), by the PR's key, with the status it got. */
  prDismissals: Array<{ action: 'dismiss' | 'undismiss'; key: string; status: number }>;
  /** Each snooze and unsnooze the server answered (W154), by the session's name, with its `until`, if any. */
  snoozes: Array<{ action: 'snooze' | 'unsnooze'; name: string; until?: string }>;
  /** Each spin-off check the server answered (W163), by the asking session's name, with the key asked for and the status. */
  spinOffChecks: Array<{ name: string; key: unknown; status: number }>;
  /** Each Start or Dismiss the server was told of (W212), by the asking session's name. */
  spinOffSettles: Array<{ name: string; key: unknown; how: unknown }>;
  /** Each Clear and continue the server answered (W168), by the asking session's name, with the key asked for and the status. */
  clears: Array<{ name: string; key: unknown; status: number }>;
  /** Each started session the page said continues another (W168), by the old session's name. */
  continued: Array<{ name: string; shortId: unknown }>;
  actions: Array<{ action: 'stop' | 'remove'; name: string }>;
  /** Each resume of an ended session the server answered (W67), by the session's name. */
  resumes: string[];
  /** Each open in an editor the server answered (W72), by the session's name and the editor's id. Nothing is opened. */
  opens: Array<{ name: string; editor: EditorId }>;
  /** Each open of a file the server accepted (W211): its request body, as sent. Nothing is opened. */
  fileOpens: unknown[];
  /** Each End session the server answered (W90), by the session's name, whether it was sent with `whileWorking`, and its status. Nothing is signalled. */
  ends: Array<{ name: string; whileWorking: boolean; status: number }>;
  /** Each refresh of the PR list the server answered (W95), by its status: 200, 409 or 429. */
  refreshes: number[];
  /** Each GET of a session's recap (W111), by the session's name and its status: 200 or 404. */
  recapFetches: Array<{ name: string; status: number }>;
  /** Each Make lead or Not a lead (W218, POST leadPath(id)), by the session's name, as W239's spin-off card sends it. */
  leadMarks: Array<{ name: string; on: unknown }>;
  /** Each answer to a permission prompt (W263), by the session's name, with the prompt's id, the body and the status. */
  permissionAnswers: Array<{ name: string; id: string; body: unknown; status: number }>;
  /** Each POST asking for a new recap (W111), by the session's name and its status: 200, 404, 409 or 429. */
  recapRefreshes: Array<{ name: string; status: number }>;
  /** Each Clone and start the server answered (W107): the repo the page sent, and the status it got. */
  clones: Array<{ repo: unknown; status: number }>;
  /** Each message to the supervisor (W114), by its length and the status it got. Never its text. */
  supervisorMessages: Array<{ length: number; status: number }>;
  /** Each Start and Stop of the supervisor, and each decision for one of its drafts, with the status each got (W114). */
  supervisorStarts: number[];
  supervisorStops: number[];
  /** Each New conversation (W136), with the status it got. */
  supervisorNewConversations: number[];
  decisions: Array<{ id: string; decision: string; length?: number; profile?: string | null; status: number }>;
  /** Every HTTP request and upgrade, as `METHOD /path status`. */
  requests: string[];
  /** Every `link-confirm` a signed-in tab sent (W175), and whether this server had issued that code and not seen it used. */
  linkConfirms: Array<{ hash: string; confirmed: boolean }>;
  /** Each trust terminal's `open` the fake took (W214): the folder, and the size the page gave it. */
  trustOpens: Array<{ cwd: string; cols: number; rows: number }>;
  /** Every key the page sent a trust terminal, and which of the four trustKey() read it as, or 'dropped'. */
  trustKeys: Array<{ data: string; key: string }>;
  /** How each trust terminal ended: the outcome the fake sent, or 'closed' when the page closed it first. */
  trustEnds: Array<{ cwd: string; how: TrustOutcome | 'closed' }>;
}

const emptyRecords = (): Records => ({
  attaches: [],
  inputs: [],
  sizes: [],
  spawns: [],
  workPosts: [],
  contextLimitPosts: [],
  handoffModePosts: [],
  leadNoticePosts: [],
  relays: [],
  flags: [],
  prDismissals: [],
  snoozes: [],
  spinOffChecks: [],
  spinOffSettles: [],
  clears: [],
  continued: [],
  actions: [],
  resumes: [],
  opens: [],
  fileOpens: [],
  ends: [],
  refreshes: [],
  recapFetches: [],
  leadMarks: [],
  permissionAnswers: [],
  recapRefreshes: [],
  clones: [],
  supervisorMessages: [],
  supervisorStarts: [],
  supervisorStops: [],
  supervisorNewConversations: [],
  decisions: [],
  uploads: [],
  deletes: [],
  requests: [],
  linkConfirms: [],
  trustOpens: [],
  trustKeys: [],
  trustEnds: [],
});

/** How long a made-up clone takes, so Clone shows it's busy (W107). */
const CLONE_MS = 600;

/** The made-up paragraph a worker is given about its lead (W218 piece 2), in the real one's shape, not its words. */
export const briefText = (leadName: string) =>
  `Made up for the app check: you're a worker for the Claude Code session named "${leadName}". When you finish a piece of work, or need a decision, send a short report to "${leadName}" with SendMessage, then carry on.`;

/** How long a refresh's made-up fetch takes, so Refresh shows its spinner (W95). */
const PRS_FETCH_MS = 700;

/** A name the contract's 400 refuses: a path separator, a control or a bidi control (ATTACHMENTS_PATH). */
const UNSAFE_NAME = /[/\\\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** The first bytes an image or a PDF starts with; text types have none to check. */
const SIGNATURES: Partial<Record<AttachmentType, (head: Buffer) => boolean>> = {
  'image/png': (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (head) => head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/gif': (head) => /^GIF8[79]a/.test(head.subarray(0, 6).toString('latin1')),
  'image/webp': (head) => head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (head) => head.subarray(0, 5).toString('latin1') === '%PDF-',
};

/**
 * Names the fake server answers differently, for the steps that check an upload's busy state and a
 * failure: one starting SLOW_UPLOAD is answered after a moment; one starting FAIL_UPLOAD gets a 500,
 * a file that couldn't be written, the first time it's sent; one starting UNAVAILABLE_UPLOAD a
 * 503, as from a pitwall that keeps no attachments on its machine; and STALLED_UPLOAD below a 408.
 */
export const SLOW_UPLOAD = 'pitwall-test-slow';
export const FAIL_UPLOAD = 'pitwall-test-fail';
export const UNAVAILABLE_UPLOAD = 'pitwall-test-unavailable';
/** A name the fake server answers 408, as W79's route does an upload that stalls, keeping nothing. */
export const STALLED_UPLOAD = 'pitwall-test-stalled';
/**
 * Names the fake server keeps, answering with `untrusted` as W198's route does when Claude Code doesn't
 * trust the attachments folder: one starting UNTRUSTED_REPO_UPLOAD with the git repository it's in and
 * no command (its review's L1), one starting UNTRUSTED_UPLOAD with the command. The paths are made up.
 */
export const UNTRUSTED_UPLOAD = 'pitwall-test-untrusted';
export const UNTRUSTED_REPO_UPLOAD = 'pitwall-test-in-repo';
export const UNTRUSTED_FOLDER = '/Users/example/.pitwall/attachments';
export const UNTRUSTED_REPO = '/Users/example/dotfiles';

/** Text that's UTF-8 with no NUL, as W79's route wants of a text or JSON file. */
function isText(body: Buffer): boolean {
  try {
    return !new TextDecoder('utf-8', { fatal: true }).decode(body).includes('\u0000');
  } catch {
    return false;
  }
}

/** The session whose opens in an editor the fake server answers with 429, past the opens a minute (W87), and what it says. */
export const OPEN_LIMITED = NAMES.running2;
export const OPEN_LIMITED_ERROR = 'pitwall opens at most 10 directories in an editor every 60 seconds. Try again in 42s.';

/**
 * End session's answers (W90), by the session's name, in the server's words (src/server/end.ts):
 * END_WORKING's turn is running, as a prompt on screen makes it, and END_SUBAGENTS' sub-agents are,
 * so each gets the 409 with `working` until it's sent `whileWorking`; END_REFUSED's process changed
 * while pitwall checked it; END_LIMITED is past the 5 ends a minute. Every other running interactive
 * session ends, and is listed as ended a moment later.
 */
export const END_WORKING = NAMES.waiting;
export const END_SUBAGENTS = NAMES.inApi;
export const END_REFUSED = NAMES.conversation;
export const END_REFUSED_ERROR = "Its process changed while pitwall checked it, so pitwall didn't signal it.";
export const END_LIMITED = NAMES.fromRoot;
export const END_LIMITED_ERROR = 'pitwall ends at most 5 sessions every 60 seconds. Try again in 42s.';

/** The editors the fake server says it found at startup (W72), as pitwall's would on a Mac with both. */
export const EDITORS: EditorList = { editors: [{ id: 'vscode', label: 'VS Code' }, { id: 'cursor', label: 'Cursor' }] };

export interface FakeServerOptions {
  port: number;
  webRoot: string;
  built: Built;
  /** Made up per run. The page gets it in its URL's fragment; it's never logged. */
  token: string;
  /** How long a relayed message takes to come back delivered, so Send shows it's busy. */
  relayDelayMs?: number;
  /** How long a spawned session takes to be listed, as the index lists it on a later poll. */
  listDelayMs?: number;
}

export interface FakeServer {
  readonly origin: string;
  readonly port: number;
  readonly world: World;
  readonly records: Records;
  /** The made-up data back to the start, with one root or two, and the records cleared. */
  reset(options?: ResetOptions): void;
  /** The records cleared, and nothing else. */
  clearRecords(): void;
  /** As `--no-lead-notices` (W267's review, L5): lead notices off for the run, POST refused, until reset(). */
  leadNoticesOff(): void;
  /** Closes every attach socket with 1001, as pitwall does when it restarts (W206). */
  dropAttaches(): void;
  /** Writes made-up output to every open attach, as `claude attach` would draw it (W258). */
  writeAttaches(output: string): void;
  /** Sends the snapshot to every authenticated index socket, as the index does after a poll that changed it. */
  broadcast(): void;
  /** Sends the PR list to every authenticated index socket, as the PR poller does after a change (W95). */
  broadcastPrs(): void;
  /**
   * The order a resume's answer and the snapshot that follows it arrive in (W67), for the steps that
   * check the other order; reset() puts both back to false. `listedFirst`: NAMES.ended is listed as
   * running before the 200, which comes a moment later, as a poll can beat the answer. `copyReopens`:
   * a moment after NAMES.endedCopy's 409, the snapshot lists the original as running in its terminal,
   * as the next poll most likely does, since the server polls soon before it answers.
   */
  readonly resumeOrder: { listedFirst: boolean; copyReopens: boolean };
  /**
   * The trust terminal (W214). `running`: the folder of the one that's open, past `started`, if any.
   * `end(outcome)` sends it `outcome` and closes it 1000, as the real one does once `claude` exits; once
   * trusted, its folder is trusted until the next reset, so a start there gets 201, and NAMES.endedAsked
   * resumes. False when none is running.
   */
  readonly trust: { readonly running: string | undefined; end(outcome: TrustOutcome): boolean };
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 64 * 1024;
/** A message to the supervisor's body limit, as the real server's SUPERVISOR_MAX_BODY_BYTES (W134), so the fake takes a 100,000-character message. */
const SUPERVISOR_MESSAGE_BODY_BYTES = 800 * 1024;
/** The real server's handshake limit (DEFAULT_AUTH_TIMEOUT_MS). */
const AUTH_TIMEOUT_MS = 5000;

/** A page the fake serves as another process's stale page (W175's app check part, link-new-tab). */
export const STALE_PAGE_PATH = '/__stale.html';

export async function startFakeServer(options: FakeServerOptions): Promise<FakeServer> {
  const { port, webRoot, token, built } = options;
  const { security, protocol } = built;
  const codes = new built.linkCodes.LinkCodes();
  const origin = security.serverOrigin(port);
  const apiKey = security.randomSecret();
  const headers = Object.entries(security.securityHeaders(port));
  const world = new World();
  world.setRecapBudget(protocol.RECAP_DAILY_BUDGET);
  let records = emptyRecords();
  // The model and effort (W119): a made-up config file's defaults, sessions at high effort and their
  // sub-agents on haiku; and Claude Code's own (W122), from made-up settings: your settings' Opus 5.5,
  // and a project that saves Opus 5.5 at xhigh, for New session's directory.
  const madeUpWork = () =>
    built.work.createWorkStore({
      config: { ...built.work.emptyChoices(), session: { effort: 'high' }, subagents: { model: 'haiku' } },
      // Review replaced by a made-up config file's, with a skill, as Phil's mockup has it (W155).
      profiles: [{ name: 'Review', model: 'sonnet', effort: 'high', subagentModel: 'sonnet', skill: 'agent-roles:role-reviewer', source: 'config' }],
      configFile: '/Users/example/.pitwall/config.json',
      claude: async (layers, dir) => {
        const user = { scope: 'user' as const, model: 'claude-opus-5-5' };
        const project = { scope: 'project' as const, modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } } };
        return built.claudeDefaults.claudeDefaults({ session: dir === undefined ? [user] : [project, user], managed: [] }, {}, layers, dir);
      },
    });
  let work = madeUpWork();
  // The context limits (W246): a made-up config file's sub-agent limit, 300K; the hand-off limit pitwall's own.
  const madeUpLimits = () => built.contextLimits.createContextLimitStore({ config: { subagents: 300_000 }, configFile: '/Users/example/.pitwall/config.json' });
  let limits = madeUpLimits();
  // The hand-off mode (W217): pitwall's own, `ask`, with no config file's and no lineage: each session is its own thread.
  let handoffModes = new built.handoffMode.HandoffModeStore();
  let leadNotices = built.leadNotices.createLeadNoticeStore();
  /** The world's snapshot with the limits and hand-off mode that apply, as the real server's decorated views give it. */
  const snapshotNow = (): IndexSnapshot => handoffModes.decorate({ ...world.snapshot(), contextLimits: limits.limits() }, undefined);
  // The uploads kept (W82), by id, and the names that have had their one failure.
  const uploaded = new Map<string, { used: boolean }>();
  const failedOnce = new Set<string>();
  const resumeOrder = { listedFirst: false, copyReopens: false };
  const timers = new Set<NodeJS.Timeout>();
  const indexSockets = new Set<WebSocket>();
  const attachSockets = new Set<WebSocket>();
  // The trust terminal (W214): the one socket past the handshake, and the one running, with its folder;
  // and the folders its terminals trusted, until the next reset.
  let trustAdmitted: WebSocket | undefined;
  let trustRunning: { ws: WebSocket; cwd: string } | undefined;
  const trusted = new Set<string>();
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };

  const broadcast = () => {
    const message = JSON.stringify({ type: 'snapshot', snapshot: snapshotNow() });
    for (const ws of indexSockets) ws.send(message);
  };
  const broadcastPrs = () => {
    const message = JSON.stringify({ type: 'prs', prs: world.prList() satisfies PullRequestList });
    for (const ws of indexSockets) ws.send(message);
  };

  const server = createServer((req, res) => {
    for (const [name, value] of headers) res.setHeader(name, value);
    const path = req.url?.split('?')[0] ?? '';
    res.on('finish', () => records.requests.push(`${req.method} ${path} ${res.statusCode}`));
    // As the real server's gateStatus(): Host first, then an origin-form target.
    if (!security.isAllowedHost(req.headers.host, port)) return end(res, 403);
    if (!req.url?.startsWith('/')) return end(res, 400);
    if (path.startsWith('/api/')) return void api(req, res).catch(() => end(res, 500));
    if (path === protocol.WS_PATH || path === protocol.ATTACH_PATH) return end(res, 426);
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405);
    // Only in this fake (W175's check): a stale page another process served on this origin, which sends the
    // opener policy itself so a window it opens onto pitwall keeps its handle. The real server has no such path.
    if (path === STALE_PAGE_PATH) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      return void res.end('<!doctype html><title>stale</title>');
    }
    void serveStatic(req, res).catch(() => end(res, 500));
  });

  async function serveStatic(req: IncomingMessage, res: ServerResponse) {
    const result = await built.static.resolveStaticFile(webRoot, new URL(req.url ?? '/', origin).pathname);
    if (result.kind !== 'file') return end(res, 404);
    res.setHeader('Content-Type', result.contentType);
    if (result.isIndex) res.setHeader('Cache-Control', 'no-store');
    // As the real server: a page loaded by a navigation, and no other request, is given a link code (W175).
    const { linkCodes } = built;
    if (result.isIndex && req.method === 'GET' && linkCodes.isDocumentNavigation((name) => [req.headers[name]].flat()[0])) {
      const html = result.body.toString('utf8');
      if (linkCodes.hasLinkTag(html)) return void res.end(linkCodes.withLinkCode(html, codes.issue()));
    }
    res.end(result.body);
  }

  /** The real server's /api/* checks, in its order, then the routes. */
  async function api(req: IncomingMessage, res: ServerResponse) {
    const requestOrigin = req.headers.origin;
    if (requestOrigin !== undefined && !security.isAllowedOrigin(requestOrigin, port)) return end(res, 403);
    const presented = security.bearerToken(req.headers.authorization);
    const credential = presented === undefined ? undefined : security.identifyCredential(presented, apiKey, token);
    if (credential === undefined) return end(res, 401);
    const method = req.method ?? 'GET';
    if (security.isStateChanging(method) && (credential !== 'apiKey' || requestOrigin === undefined)) return end(res, 403);
    res.setHeader('Cache-Control', 'no-store');

    const url = new URL(req.url ?? '/', origin);
    if (method === 'GET' && url.pathname === protocol.SNAPSHOT_PATH) return json(res, 200, snapshotNow() satisfies IndexSnapshot);
    if (method === 'GET' && url.pathname === protocol.DIRECTORIES_PATH) return json(res, 200, world.directories() satisfies DirectoryList);
    if (method === 'GET' && url.pathname === protocol.EDITORS_PATH) return json(res, 200, EDITORS);
    if (method === 'GET' && url.pathname === protocol.PRS_PATH) return json(res, 200, world.prList() satisfies PullRequestList);
    if (method === 'POST' && url.pathname === protocol.PRS_REFRESH_PATH) return refreshPrs(req, res);
    if (method === 'POST' && (url.pathname === protocol.PR_DISMISS_PATH || url.pathname === protocol.PR_UNDISMISS_PATH)) {
      // Not for me and its Undo (W188), as src/server/prDismissals.ts answers them: the PR by repo and
      // number, and to dismiss, the state hash the page saw, which must be its hash now.
      const on = url.pathname === protocol.PR_DISMISS_PATH;
      const raw = await readJson(req);
      const body = isRecord(raw) ? raw : {};
      const key = typeof body.repo === 'string' && typeof body.number === 'number' ? `${body.repo}/${body.number}` : undefined;
      const answer = (status: number, result: unknown) => {
        records.prDismissals.push({ action: on ? 'dismiss' : 'undismiss', key: key ?? '', status });
        return json(res, status, result);
      };
      if (key === undefined || (on && typeof body.seen !== 'string')) return answer(400, { ok: false, error: 'Made up: not a PrDismissRequest.' });
      const pr = world.prByKey(key);
      if (on && pr === undefined) return answer(404, { ok: false, error: "That pull request isn't among your open pull requests." });
      if (on && (pr?.stateHash !== body.seen || pr?.redHash !== body.seenRed)) return answer(409, { ok: false, error: 'Something new happened on it since the page showed it. Look again before you dismiss it.' });
      world.dismissPr(key, on);
      broadcastPrs();
      return answer(200, on ? { ok: true, dismissed: world.prByKey(key)?.dismissed } : { ok: true });
    }
    if (method === 'POST' && url.pathname === protocol.CLONE_PATH) return clone(req, res);
    if (method === 'GET' && url.pathname === protocol.WORK_PATH) return json(res, 200, await work.describe(url.searchParams.get('dir') || undefined));
    if (method === 'GET' && url.pathname === protocol.USAGE_PATH) {
      // The Usage view (W158): made-up figures for the window, or the failure the world is set to.
      const key = url.searchParams.get('window') ?? 'week';
      if (!(protocol.USAGE_WINDOWS as readonly string[]).includes(key)) return end(res, 400);
      const answer = world.usage(key as UsageWindowKey);
      return answer.body === undefined ? end(res, answer.status) : json(res, answer.status, answer.body);
    }
    // The header's run rate (W159): the made-up state the world is set to.
    if (method === 'GET' && url.pathname === protocol.RUN_RATE_PATH) return json(res, 200, world.runRate());
    if (method === 'GET' && url.pathname === protocol.CONTEXT_LIMITS_PATH) return json(res, 200, limits.settings());
    if (method === 'GET' && url.pathname === protocol.HANDOFF_MODE_PATH) return json(res, 200, handoffModes.settings());
    if (method === 'GET' && url.pathname === protocol.LEAD_NOTICES_PATH) return json(res, 200, leadNotices.settings());
    if (method === 'POST' && url.pathname === protocol.LEAD_NOTICES_PATH) {
      const body = await readJson(req);
      const result = leadNotices.update(body);
      records.leadNoticePosts.push({ body, status: result.ok ? 200 : 400 });
      return result.ok ? json(res, 200, result.settings) : json(res, 400, { error: result.error });
    }
    if (method === 'POST' && url.pathname === protocol.HANDOFF_MODE_PATH) {
      const body = await readJson(req);
      const result = handoffModes.update(body);
      records.handoffModePosts.push({ path: url.pathname, body, status: result.ok ? 200 : 400 });
      if (result.ok) broadcast();
      return result.ok ? json(res, 200, result.settings) : json(res, 400, { error: result.error });
    }
    if (method === 'POST' && url.pathname === protocol.HANDOFF_THREAD_PATH) {
      const body = await readJson(req);
      const ok = isRecord(body) && typeof body.sessionId === 'string' && (body.mode === null || protocol.isHandoffMode(body.mode)) && world.snapshot().groups.some((g) => g.sessions.some((s) => s.sessionId === body.sessionId));
      records.handoffModePosts.push({ path: url.pathname, body, status: ok ? 200 : 400 });
      if (!ok) return json(res, 400, { error: 'Not a listed session and a mode.' });
      const { saveFailed: _saveFailed, ...settings } = handoffModes.setThread(body.sessionId as string, body.mode as 'ask' | 'auto' | 'off' | null, undefined);
      broadcast();
      return json(res, 200, settings);
    }
    if (method === 'POST' && url.pathname === protocol.CONTEXT_LIMITS_PATH) {
      const body = await readJson(req);
      const result = limits.update(body);
      records.contextLimitPosts.push({ overrides: isRecord(body) ? body.overrides : undefined, status: result.ok ? 200 : 400 });
      if (result.ok) broadcast();
      return result.ok ? json(res, 200, result.settings) : json(res, 400, { error: result.error });
    }
    if (method === 'POST' && url.pathname === protocol.WORK_PATH) {
      const body = await readJson(req);
      const result = work.update(body);
      records.workPosts.push({ overrides: isRecord(body) ? body.overrides : undefined, status: result.ok ? 200 : 400 });
      return result.ok ? json(res, 200, await work.describe()) : json(res, 400, { error: result.error });
    }
    if (url.pathname.startsWith('/api/supervisor/')) return supervisor(req, res, method, url);
    if (method === 'POST' && url.pathname === protocol.SPAWN_PATH) return spawn(req, res);
    if (method === 'POST' && url.pathname === protocol.ATTACHMENTS_PATH) return upload(req, res);
    // An unused upload removed (W82): attachmentPath(id).
    const kept = /^\/api\/attachments\/([^/]+)$/.exec(url.pathname);
    if (kept && method === 'DELETE') return removeUpload(res, decodeURIComponent(kept[1]!));

    // A sub-agent's transcript (W77): 404 unless the session is listed and the agent is one of its sub-agents.
    const agent = /^\/api\/sessions\/([^/]+)\/subagents\/([^/]+)\/conversation$/.exec(url.pathname);
    if (agent && method === 'GET') {
      const before = url.searchParams.get('before') ?? undefined;
      const page = world.subagentConversation(decodeURIComponent(agent[1]!), decodeURIComponent(agent[2]!), before);
      // A cursor it doesn't know is stale, as the real route's is.
      if (!page) return end(res, before === undefined ? 404 : 410);
      return json(res, 200, page satisfies ConversationPage);
    }

    // Refresh a session's recap (W111): recapRefreshPath(id).
    const recapRefresh = /^\/api\/sessions\/([^/]+)\/recap\/refresh$/.exec(url.pathname);
    if (recapRefresh && method === 'POST') return refreshRecap(req, res, decodeURIComponent(recapRefresh[1]!));

    // Allow or Deny on a permission prompt (W263): permissionAnswerPath(id, prompt). Answered, the prompt goes and the session works on.
    const permission = /^\/api\/sessions\/([^/]+)\/permission-prompts\/([^/]+)$/.exec(url.pathname);
    if (permission && method === 'POST') {
      const session = world.session(decodeURIComponent(permission[1]!));
      if (!session) return end(res, 404);
      const id = decodeURIComponent(permission[2]!);
      const body = await readJson(req);
      const prompts = session.permissionPrompts ?? [];
      const status = prompts.some((prompt) => prompt.id === id) ? 200 : 404;
      records.permissionAnswers.push({ name: session.name, id, body, status });
      if (status === 404) return json(res, 404, { ok: false, error: 'Made up: no longer waiting.' } satisfies PermissionAnswerResult);
      world.permissionPrompts(session.sessionId, prompts.filter((prompt) => prompt.id !== id));
      json(res, 200, { ok: true } satisfies PermissionAnswerResult);
      return void broadcast();
    }

    const match = /^\/api\/sessions\/([^/]+)\/(conversation\/spin-off|conversation|relay|flag|unflag|snooze|unsnooze|spin-off\/settle|spin-off|clear-and-continue|continued|stop|remove|resume|open|open-file|subagents|end|recap|worker|worker-started|lead|lead-brief|worker-brief)$/.exec(url.pathname);
    if (!match) return end(res, 404);
    const session = world.session(decodeURIComponent(match[1]!));
    if (!session) return end(res, 404);
    const route = match[2];
    if (route === 'conversation' && method === 'GET') return json(res, 200, world.conversation(session.sessionId) satisfies ConversationPage | undefined);
    if (route === 'conversation/spin-off' && method === 'POST') {
      // conversationSpinOffPath(id) (W209): the block is found in the session's conversation by its key, never the request's text.
      const body = await readJson(req);
      const key = isRecord(body) ? body.key : undefined;
      const answer = (status: number, result: Record<string, unknown>) => {
        records.spinOffChecks.push({ name: session.name, key, status });
        return json(res, status, result);
      };
      const found = (world.conversation(session.sessionId)?.entries ?? []).flatMap((entry) => entry.spinOffs ?? []).find((each) => each.spinOff.key === key);
      if (typeof key !== 'string') return answer(400, { ok: false, error: 'The body must be { key }, the block’s key.' });
      if (found === undefined) return answer(409, { ok: false, error: 'That block isn’t in the session’s recent messages now. Reload the conversation and read it again.' });
      if (found.spinOff.kind !== 'proposal') return answer(409, { ok: false, error: found.spinOff.problem });
      if (world.rootFor(found.spinOff.folder) === undefined) return answer(409, { ok: false, error: `The directory ${found.spinOff.folder} isn't under one of your roots.` });
      return answer(200, { ok: true, cwd: found.spinOff.folder, prompt: found.spinOff.prompt, ...(found.spinOff.name === undefined ? {} : { name: found.spinOff.name }), ...(found.spinOff.reportsBack === true ? { reportsBack: true } : {}) });
    }
    if (route === 'subagents' && method === 'GET') return json(res, 200, world.subagents(session.sessionId) satisfies SubagentList | undefined);
    if (route === 'recap' && method === 'GET') {
      // recapPath(id) (W111): the session's whole recap, or 404 while it has none, as the contract says.
      const recap = world.recapHealth() ? world.recap(session.sessionId) : undefined;
      records.recapFetches.push({ name: session.name, status: recap ? 200 : 404 });
      return recap ? json(res, 200, recap satisfies SessionRecap) : end(res, 404);
    }
    // Report to… (W218): POST workerPath(id), { lead }, links it to a listed lead; { lead: null } unlinks it.
    if (route === 'worker' && method === 'POST') {
      const body = await readJson(req);
      if (!isRecord(body) || (body.lead !== null && typeof body.lead !== 'string')) return json(res, 400, { ok: false, error: 'Made up: no lead.' } satisfies LeadResult);
      if (body.lead !== null && !world.session(body.lead)?.lead) return json(res, 409, { ok: false, error: 'Made up: that lead isn’t in pitwall’s list.' } satisfies LeadResult);
      // Only a trusted lead (the review's F2), in the real server's words.
      if (body.lead !== null && world.session(body.lead)?.lead?.trusted !== true) {
        return json(res, 409, { ok: false, error: 'That session is a lead only by its own transcript’s word. Choose Confirm as lead on it first.' } satisfies LeadResult);
      }
      world.reportTo(session.sessionId, body.lead);
      json(res, 200, { ok: true } satisfies LeadResult);
      return void broadcast();
    }
    // Make lead (W218; W239's spin-off card): { on: true } marks a listed session a lead you set, then the list shows it.
    // A worker is refused in the real server's words (W218's one level).
    if (route === 'lead' && method === 'POST') {
      const body = await readJson(req);
      records.leadMarks.push({ name: session.name, on: isRecord(body) ? body.on : undefined });
      if (!isRecord(body) || body.on !== true) return json(res, 400, { ok: false, error: 'Made up: only Make lead.' } satisfies LeadResult);
      if (session.workerOf) return json(res, 409, { ok: false, error: 'It’s a worker. Choose Not a worker first, then Make lead.' } satisfies LeadResult);
      world.leads(session.sessionId, session.lead?.workers ?? [], true);
      json(res, 200, { ok: true } satisfies LeadResult);
      return void broadcast();
    }
    // Start a worker…'s link once the job is listed (W218): taken, as the real server takes it.
    if (route === 'worker-started' && method === 'POST') return json(res, 200, { ok: true } satisfies LeadResult);
    // The paragraph a worker is given about its lead (W218 piece 2): made up, for a listed, trusted lead, or a worker's.
    if ((route === 'lead-brief' || route === 'worker-brief') && method === 'GET') {
      const lead = route === 'lead-brief' ? session : session.workerOf ? world.session(session.workerOf.lead) : undefined;
      if (lead?.lead?.trusted !== true) return json(res, 409, { ok: false, error: 'Made up: pitwall can’t name the lead it reports to.' } satisfies LeadBriefResult);
      const problem = built.leadBrief.leadNameProblem(world.snapshot(), lead, undefined, route === 'lead-brief' ? built.leadBrief.LEAD_AGAIN.startWorker : built.leadBrief.LEAD_AGAIN.reportTo);
      if (problem !== undefined) return json(res, 409, { ok: false, error: problem } satisfies LeadBriefResult);
      return json(res, 200, { ok: true, leadId: lead.sessionId, leadName: lead.name, text: briefText(lead.name) } satisfies LeadBriefResult);
    }
    if (route === 'relay' && method === 'POST') {
      if (!session.alive) return json(res, 409, { status: 'failed', detail: 'Made up: only a running session.' } satisfies RelayResult);
      const body = await readJson(req);
      if (!isRecord(body) || typeof body.text !== 'string' || body.text.trim() === '') return json(res, 400, { status: 'failed', detail: 'Made up: no text.' } satisfies RelayResult);
      records.relays.push({ name: session.name, length: body.text.length });
      const sentAt = new Date().toISOString();
      return later(options.relayDelayMs ?? 400, () => {
        world.relayed(session.sessionId, { sentAt, status: 'delivered' });
        json(res, 200, { status: 'delivered' } satisfies RelayResult);
        broadcast();
      });
    }
    if (route === 'flag' && method === 'POST') {
      // flagPath(id) (W153): flagged at once, and the ask delivered, as the real route says.
      const body = await readJson(req);
      if (!isRecord(body) || typeof body.reason !== 'string' || typeof body.from !== 'string') return json(res, 400, { ok: false, error: 'Made up: not a FlagRequest.' });
      if (session.needsYou?.reason !== body.reason) return json(res, 409, { ok: false, error: 'What it needs you for has just changed. Look again before you flag it.' });
      records.flags.push({ action: 'flag', name: session.name, reason: body.reason, from: body.from });
      world.flag(session.sessionId, { at: new Date().toISOString() });
      broadcast();
      return json(res, 200, { ok: true, asked: { status: 'delivered' } });
    }
    if (route === 'unflag' && method === 'POST') {
      records.flags.push({ action: 'unflag', name: session.name });
      world.flag(session.sessionId, undefined);
      broadcast();
      return json(res, 200, { ok: true });
    }
    if (route === 'spin-off/settle' && method === 'POST') {
      // spinOffSettlePath(id) (W212): the server keeps the Start or Dismiss, so the snapshot says it's settled.
      const body = await readJson(req);
      const key = isRecord(body) ? body.key : undefined;
      const how = isRecord(body) ? body.how : undefined;
      records.spinOffSettles.push({ name: session.name, key, how });
      const proposal = session.spinOff;
      if (proposal === undefined || proposal.key !== key || (how !== 'started' && how !== 'dismissed')) return json(res, 409, { ok: false, error: 'That session has proposed something else since.' });
      world.spinOff(session.sessionId, { ...proposal, settled: { how, at: new Date().toISOString() } });
      broadcast();
      return json(res, 200, { ok: true });
    }
    if (route === 'spin-off' && method === 'POST') {
      // spinOffPath(id) (W163): the session's own proposal, by its key, checked as the real route does,
      // here only that the folder is under a root; never the request's text.
      const body = await readJson(req);
      const key = isRecord(body) ? body.key : undefined;
      const answer = (status: number, result: Record<string, unknown>) => {
        records.spinOffChecks.push({ name: session.name, key, status });
        return json(res, status, result);
      };
      const proposal = session.spinOff;
      if (typeof key !== 'string') return answer(400, { ok: false, error: 'The body must be { key }, the proposal’s key.' });
      if (proposal === undefined || proposal.key !== key) return answer(409, { ok: false, error: 'That session has proposed something else since. Read its new proposal first.' });
      if (proposal.kind !== 'proposal') return answer(409, { ok: false, error: proposal.problem });
      if (world.rootFor(proposal.folder) === undefined) return answer(409, { ok: false, error: `The directory ${proposal.folder} isn't under one of your roots.` });
      return answer(200, { ok: true, cwd: proposal.folder, prompt: proposal.prompt, ...(proposal.name === undefined ? {} : { name: proposal.name }), ...(proposal.reportsBack === true ? { reportsBack: true } : {}) });
    }
    if (route === 'clear-and-continue' && method === 'POST') {
      // clearAndContinuePath(id) (W168): the session's own hand-off, by its key; a made-up job that clears at once,
      // or one that times out when the prompt holds CLEAR_TIMEOUT_MARKER. Never the request's text.
      const body = await readJson(req);
      const key = isRecord(body) ? body.key : undefined;
      const answer = (status: number, result: Record<string, unknown>) => {
        records.clears.push({ name: session.name, key, status });
        return json(res, status, result);
      };
      const proposal = session.spinOff;
      if (typeof key !== 'string') return answer(400, { ok: false, error: 'The body must be { key }, the proposal’s key.' });
      if (proposal === undefined || proposal.key !== key) return answer(409, { ok: false, error: 'That session has proposed something else since. Read its new proposal first.' });
      if (proposal.kind !== 'proposal') return answer(409, { ok: false, error: proposal.problem });
      if (session.kind !== 'background' || (proposal.source !== 'recap' && !proposal.prompt.startsWith(`Continues session ${session.sessionId}.`))) return answer(409, { ok: false, error: 'Clear and continue is for a running background session. Start a new session instead.' });
      if (proposal.prompt.includes(CLEAR_TIMEOUT_MARKER)) return answer(504, { ok: false, error: 'The job didn’t list a new session id in time, so the prompt was not typed. /clear may or may not have run: check the job.' });
      // W238: a job pinned to a worktree carries on in a new session where it started; nothing is typed.
      if (session.worktreePin !== undefined) return answer(200, { ok: true, started: { shortId: 'ab238c01', name: 'next-item', cwd: session.worktreePin.startedIn } });
      return answer(200, { ok: true, sessionId: '00000000-0000-4000-8000-0000000168ff' });
    }
    if (route === 'continued' && method === 'POST') {
      const body = await readJson(req);
      records.continued.push({ name: session.name, shortId: isRecord(body) ? body.shortId : undefined });
      return json(res, 200, { ok: true });
    }
    if (route === 'snooze' && method === 'POST') {
      // snoozePath(id) (W154): snoozed at once, as the real route says, with `until` or Later.
      const body = await readJson(req);
      if (!isRecord(body) || (body.until !== undefined && (typeof body.until !== 'string' || Number.isNaN(Date.parse(body.until))))) return json(res, 400, { ok: false, error: 'Made up: not a SnoozeRequest.' });
      if (session.needsYou === undefined) return json(res, 409, { ok: false, error: "It doesn't need you now, so there's nothing to snooze." });
      // W199: it holds the PRs the session owns that need you, with their hashes, as the real store does.
      const owned = ownedPrsBySession(world.snapshot().groups.flatMap((group) => group.sessions), world.prList().prs).get(session.sessionId) ?? [];
      const heldPrs = owned
        .filter((pr) => prNeedKind(pr) !== undefined && pr.stateHash !== undefined)
        .map((pr) => ({ key: `${pr.repo}#${pr.number}`, stateHash: pr.stateHash!, ...(pr.redHash === undefined ? {} : { redHash: pr.redHash }) }));
      const snoozed = { at: new Date().toISOString(), ...(typeof body.until === 'string' ? { until: body.until } : {}), heldPrs };
      records.snoozes.push({ action: 'snooze', name: session.name, ...(typeof body.until === 'string' ? { until: body.until } : {}) });
      world.snooze(session.sessionId, snoozed);
      broadcast();
      return json(res, 200, { ok: true, snoozed });
    }
    if (route === 'unsnooze' && method === 'POST') {
      records.snoozes.push({ action: 'unsnooze', name: session.name });
      world.snooze(session.sessionId, undefined);
      broadcast();
      return json(res, 200, { ok: true });
    }
    if ((route === 'stop' || route === 'remove') && method === 'POST') {
      if (session.kind !== 'background') return json(res, 409, { ok: false, error: 'Made up: background sessions only.' });
      records.actions.push({ action: route, name: session.name });
      return json(res, 200, { ok: true });
    }
    if (route === 'resume' && method === 'POST') return resume(req, res, session.sessionId);
    if (route === 'open' && method === 'POST') return openInEditor(req, res, session.sessionId);
    if (route === 'open-file' && method === 'POST') return openFile(req, res);
    if (route === 'end' && method === 'POST') return endSession(req, res, session.sessionId);
    return end(res, 405);
  }

  /**
   * End session (W90), with the server's body check and words (src/server/end.ts): JSON, `{}` or
   * `{ whileWorking: true }`, for a running interactive session. It answers each by its name (END_*),
   * records the end, signals nothing, and lists one it ended as ended a moment later, as the index
   * lists it on the poll after (W67).
   */
  async function endSession(req: IncomingMessage, res: ServerResponse, sessionId: string) {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return json(res, 400, { ok: false, error: 'Send the request as application/json.' } satisfies EndSessionResult);
    const body = await readJson(req);
    const keys = isRecord(body) ? Object.keys(body) : undefined;
    const whileWorking = keys?.length === 1 && keys[0] === 'whileWorking' && isRecord(body) && body.whileWorking === true;
    if (!(keys?.length === 0 || whileWorking)) return json(res, 400, { ok: false, error: 'The body must be {} or { "whileWorking": true }.' } satisfies EndSessionResult);
    const session = world.session(sessionId);
    if (!session) return end(res, 404);
    const answer = (status: number, result: EndSessionResult) => {
      records.ends.push({ name: session.name, whileWorking, status });
      return json(res, status, result);
    };
    if (session.kind !== 'interactive' || session.ended || !session.alive) {
      return answer(409, { ok: false, error: 'Only a running interactive session can be ended from pitwall. Stop a background session instead.' });
    }
    if (session.name === END_REFUSED) return answer(409, { ok: false, error: END_REFUSED_ERROR });
    if (session.name === END_LIMITED) {
      res.setHeader('Retry-After', '42');
      return answer(429, { ok: false, error: END_LIMITED_ERROR });
    }
    if (!whileWorking && session.name === END_WORKING) {
      return answer(409, { ok: false, error: "pitwall didn't end it: its turn is still running. Ending it now loses a reply being written and stops what it's running.", working: { turn: 'running' } });
    }
    if (!whileWorking && session.name === END_SUBAGENTS) {
      return answer(409, { ok: false, error: "pitwall didn't end it: 2 sub-agents are running. Ending it now loses a reply being written and stops what it's running.", working: { subagents: 2 } });
    }
    // Checked, signalled and gone within the server's wait, so it answers after a moment.
    later(300, () => {
      answer(200, { ok: true, ended: true });
      later(options.listDelayMs ?? 800, () => {
        world.end(sessionId);
        broadcast();
      });
    });
  }

  /**
   * Refresh the PR list (W95), as the contract and W93's route (src/server/prs.ts) have it, in its
   * words: no body is read; 409 with pull requests off; 200 while a fetch runs, which it leaves to finish;
   * 429 with Retry-After within PRS_REFRESH_MIN_MS of the latest fetch's start; otherwise 200, and the
   * list as a 'prs' message, refreshing, then fetched a moment later.
   */
  async function refreshPrs(req: IncomingMessage, res: ServerResponse) {
    await readJson(req);
    const answer = world.refreshPrs(protocol.PRS_REFRESH_MIN_MS);
    if (answer.result === 'off') {
      records.refreshes.push(409);
      return json(res, 409, { ok: false, error: 'Pull requests are off: pitwall was started with --no-prs, so it never runs gh.' } satisfies ActionResult);
    }
    // A fetch is running: ok, and its list comes as a 'prs' message, as the real route answers.
    if (answer.result === 'running') {
      records.refreshes.push(200);
      return json(res, 200, { ok: true } satisfies ActionResult);
    }
    if (answer.result === 'soon') {
      records.refreshes.push(429);
      res.setHeader('Retry-After', String(answer.seconds));
      return json(res, 429, { ok: false, error: `Your pull requests were fetched moments ago. Try again in ${answer.seconds} ${answer.seconds === 1 ? 'second' : 'seconds'}.` } satisfies ActionResult);
    }
    records.refreshes.push(200);
    json(res, 200, { ok: true } satisfies ActionResult);
    broadcastPrs();
    later(PRS_FETCH_MS, () => {
      answer.done();
      broadcastPrs();
    });
  }

  /**
   * Ask for a new recap (W111), as the contract has recapRefreshPath() answer, in made-up words: no
   * body is read; 404 for a session it doesn't list or with no transcript, 409 with recaps off, 429,
   * with `busy`, with the day's budget spent or a call for it running, otherwise 200, and the new recap in the snapshot a moment
   * later, or, while recaps are failing, none.
   */
  async function refreshRecap(req: IncomingMessage, res: ServerResponse, sessionId: string) {
    await readJson(req);
    const session = world.session(sessionId);
    const answer = session ? world.refreshRecap(sessionId) : ({ result: 'not-recapped' } as const);
    const record = (status: number) => {
      if (session) records.recapRefreshes.push({ name: session.name, status });
    };
    if (answer.result === 'off') {
      record(409);
      return json(res, 409, { ok: false, error: 'Made up: recaps are off, as with --no-recaps.' } satisfies ActionResult);
    }
    if (answer.result === 'not-recapped') {
      record(404);
      return json(res, 404, { ok: false, error: "Made up: pitwall can't recap this session: it has no transcript pitwall can read." } satisfies ActionResult);
    }
    if (answer.result === 'spent' || answer.result === 'running') {
      record(429);
      return json(res, 429, { ok: false, error: answer.result === 'spent' ? "Made up: today's recaps are used up." : 'Made up: a recap of it is already being made.', busy: answer.result } satisfies RecapRefreshResult);
    }
    record(200);
    json(res, 200, { ok: true } satisfies ActionResult);
    later(RECAP_CALL_MS, () => {
      answer.done();
      broadcast();
    });
  }

  /**
   * The supervisor's routes (W114), as the contract answers them, in made-up words, running no claude:
   * its conversation, 404 while it has none; a message, `{ text }` as JSON, 409 with none or while it's
   * held, 413 over SUPERVISOR_MESSAGE_MAX, then the made-up turn's steps a moment apart; Start, 409 the
   * same; Stop; New conversation (W136), 409 with the world's reason; and a decision for a draft, 404 for one it doesn't have, then the draft gone a moment later.
   */
  async function supervisor(req: IncomingMessage, res: ServerResponse, method: string, url: URL) {
    // A step, then a longer one, so a part sees each state: working lasts twice as long as starting.
    const run = (steps: Array<() => void>) =>
      steps.forEach((step, index) =>
        later(SUPERVISOR_STEP_MS * (2 * index + 1), () => {
          step();
          broadcast();
        }),
      );
    if (method === 'GET' && url.pathname === '/api/supervisor/conversation') {
      const page = world.supervisorConversation(url.searchParams.get('before') ?? undefined);
      return page ? json(res, 200, page satisfies ConversationPage) : end(res, url.searchParams.has('before') ? 410 : 404);
    }
    if (method !== 'POST') return end(res, 405);
    if (url.pathname === protocol.SUPERVISOR_MESSAGE_PATH) {
      if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return json(res, 415, { ok: false, error: 'Send the request as application/json.' } satisfies ActionResult);
      const body = await readJson(req, SUPERVISOR_MESSAGE_BODY_BYTES);
      const text = isRecord(body) && typeof body.text === 'string' ? body.text : undefined;
      const answer = (status: number, result: ActionResult) => {
        records.supervisorMessages.push({ length: text?.length ?? 0, status });
        json(res, status, result);
      };
      if (text === undefined || text.trim() === '') return answer(400, { ok: false, error: 'The message must be { "text": "…" }, with some text.' });
      if (text.length > protocol.SUPERVISOR_MESSAGE_MAX) return answer(413, { ok: false, error: `Messages to the supervisor are at most ${protocol.SUPERVISOR_MESSAGE_MAX} characters.` });
      const taken = world.supervisorMessage(text);
      if (taken.result === 'refused') return answer(409, { ok: false, error: SUPERVISOR_HELD_ERROR });
      answer(200, { ok: true });
      broadcast();
      run(taken.steps);
      return;
    }
    if (url.pathname === protocol.SUPERVISOR_START_PATH) {
      await readJson(req);
      const taken = world.supervisorStart();
      records.supervisorStarts.push(taken.result === 'refused' ? 409 : 200);
      if (taken.result === 'refused') return json(res, 409, { ok: false, error: SUPERVISOR_HELD_ERROR } satisfies ActionResult);
      json(res, 200, { ok: true } satisfies ActionResult);
      broadcast();
      run(taken.steps);
      return;
    }
    if (url.pathname === protocol.SUPERVISOR_INTERRUPT_PATH) {
      await readJson(req);
      // As the real route: 409 when no turn is running.
      if (world.supervisorState()?.status !== 'working') {
        records.supervisorStops.push(409);
        return json(res, 409, { ok: false, error: "The supervisor isn't working on anything." } satisfies ActionResult);
      }
      records.supervisorStops.push(200);
      json(res, 200, { ok: true } satisfies ActionResult);
      later(SUPERVISOR_STEP_MS, () => {
        if (world.supervisorInterrupt()) broadcast();
      });
      return;
    }
    if (url.pathname === protocol.SUPERVISOR_NEW_CONVERSATION_PATH) {
      await readJson(req);
      // As the real route (W136): 409 with pitwall's reason when refused, else done, starting nothing.
      const taken = world.supervisorNewConversation();
      records.supervisorNewConversations.push(taken.result === 'refused' ? 409 : 200);
      if (taken.result === 'refused') return json(res, 409, { ok: false, error: taken.error } satisfies ActionResult);
      json(res, 200, { ok: true } satisfies ActionResult);
      broadcast();
      return;
    }
    const approval = /^\/api\/supervisor\/approvals\/([^/]+)$/.exec(url.pathname);
    if (approval) {
      const id = decodeURIComponent(approval[1]!);
      const body = await readJson(req);
      const decision = asDecision(body);
      const answer = (status: number, result: ActionResult) => {
        records.decisions.push({
          id,
          decision: decision?.decision ?? 'invalid',
          ...(decision?.decision === 'edit' ? { length: decision.text.length } : {}),
          ...(decision !== undefined && decision.decision !== 'decline' && decision.profile !== undefined ? { profile: decision.profile } : {}),
          status,
        });
        json(res, status, result);
      };
      if (!decision) return answer(400, { ok: false, error: 'The decision must be send, edit with its text, or decline.' });
      const taken = world.supervisorDecide(id, decision);
      if (taken.result === 'missing') return answer(404, { ok: false, error: 'There is no such approval.' });
      answer(200, { ok: true });
      later(SUPERVISOR_STEP_MS / 2, () => {
        taken.done();
        broadcast();
      });
      return;
    }
    return end(res, 404);
  }

  /**
   * Clone and start (W107), with src/server/clone.ts's statuses and words: the page sends only the repo,
   * and the world decides where. Cloned, it answers 201 with the new directory and the command that
   * trusts it a moment later, and the PR list then places the repo's PRs under the made-up clone.
   */
  async function clone(req: IncomingMessage, res: ServerResponse) {
    const answer = (status: number, body: CloneResult, repo: unknown) => {
      records.clones.push({ repo, status });
      json(res, status, body);
    };
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return answer(415, { ok: false, error: 'Send the request as application/json.' }, undefined);
    const body = await readJson(req);
    const repo = isRecord(body) ? body.repo : undefined;
    if (!isRecord(body) || typeof repo !== 'string' || Object.keys(body).length !== 1) return answer(400, { ok: false, error: 'The repo must be owner/name, as GitHub names it.' }, repo);
    const cloned = world.clone(repo);
    if (cloned.result === 'missing') return answer(404, { ok: false, error: `${repo} isn't the repo of any of your open pull requests that pitwall lists.` }, repo);
    if (cloned.result === 'placed') return answer(409, { ok: false, error: `${repo} is cloned already.` }, repo);
    later(CLONE_MS, () => {
      if (cloned.result !== 'cloned') {
        answer(502, { ok: false, error: `gh couldn't clone ${repo} (exit code 1). Check that you can open it on GitHub and that gh auth status works, then try again.` }, repo);
        return;
      }
      answer(201, { ok: true, cwd: cloned.cwd, hint: `cd ${cloned.cwd} && claude` }, repo);
      broadcastPrs();
    });
  }

  /**
   * Open in an editor (W72), with pitwall's own checks and words (src/server/editors.ts): JSON, `{ editor }`
   * alone with an editor in EDITORS, and a directory that's there. It records the open and opens nothing.
   */
  async function openInEditor(req: IncomingMessage, res: ServerResponse, sessionId: string) {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return json(res, 400, { ok: false, error: 'Send the request as application/json.' } satisfies ActionResult);
    const body = await readJson(req);
    const editor = isRecord(body) && Object.keys(body).length === 1 ? EDITORS.editors.find((each) => each.id === body.editor) : undefined;
    if (!editor) return json(res, 400, { ok: false, error: "That isn't an editor pitwall knows." } satisfies ActionResult);
    const session = world.session(sessionId);
    if (!session) return end(res, 404);
    if (session.cwdMissing) return json(res, 409, { ok: false, error: `Its directory, ${session.cwd}, no longer exists.` } satisfies ActionResult);
    // Past the opens a minute (W87), for one session by its name, in pitwall's words: it opened nothing.
    if (session.name === OPEN_LIMITED) {
      res.setHeader('Retry-After', '42');
      return json(res, 429, { ok: false, error: OPEN_LIMITED_ERROR } satisfies ActionResult);
    }
    records.opens.push({ name: session.name, editor: editor.id });
    return json(res, 200, { ok: true } satisfies ActionResult);
  }

  /**
   * Open a file in an editor (W211), as src/server/editors.ts answers it but by the path's look: a path
   * under /elsewhere/ is outside the roots (409 with its made-up realpath) until the request says
   * `outside: true`, and one under /missing/ isn't there (404). It records each accepted open and opens nothing.
   */
  async function openFile(req: IncomingMessage, res: ServerResponse) {
    const body = await readJson(req);
    if (!isRecord(body) || typeof body.path !== 'string' || !EDITORS.editors.some((each) => each.id === body.editor)) return json(res, 400, { ok: false, error: 'Send an editor and a path.' } satisfies ActionResult);
    if (body.path.startsWith('/missing/')) return json(res, 404, { ok: false, error: 'No such file.' });
    if (body.path.startsWith('/elsewhere/') && body.outside !== true) return json(res, 409, { ok: false, error: 'That file is outside your workspaces.', outside: true, path: `/private${body.path}` });
    records.fileOpens.push(body);
    return json(res, 200, { ok: true });
  }

  /**
   * The 422 for a directory Claude Code doesn't trust, in W66's words (untrustedResult() in
   * src/server/actions.ts): Claude Code's line, with the command that trusts it, or, for a path with a
   * `'` or `\`, which shells don't all read the same way, with none (W87). Every made-up path but those
   * is a plain word.
   */
  function untrusted(cwd: string): ResumeResult {
    const line = `Workspace not trusted. Run \`claude\` in ${cwd} once and accept the trust prompt, then retry.`;
    return /['\\]/.test(cwd) ? { ok: false, error: line } : { ok: false, error: line, hint: `cd ${cwd} && claude` };
  }

  /**
   * Resume in background (W67): NAMES.ended resumes, and is listed as a running background session a
   * moment later, as the index lists it on a later poll; each other ended session fails one way, by
   * its name, with W66's status and words (src/server/actions.ts), the paths made up.
   */
  function resume(req: IncomingMessage, res: ServerResponse, sessionId: string) {
    const session = world.session(sessionId);
    // An ended session, or since W107 a background one that isn't running.
    if (!session?.ended && !(session?.kind === 'background' && !session.alive)) {
      return json(res, 409, { ok: false, error: "Only an interactive session that has ended, or a background session that isn't running, can be resumed from pitwall." } satisfies ResumeResult);
    }
    if (session.cwdMissing) {
      return json(res, 409, { ok: false, error: `It started in ${session.cwd}, which no longer exists, and Claude Code resumes a session only from where it started.` } satisfies ResumeResult);
    }
    records.resumes.push(session.name);
    switch (session.name) {
      case NAMES.endedAsked:
        // Until a trust terminal trusted its folder (W214); then it resumes, as NAMES.ended does.
        if (trusted.has(session.cwd)) break;
        return json(res, 422, untrusted(session.cwd) satisfies ResumeResult);
      case NAMES.endedCopy:
        // A copy pitwall stopped and removed (W196), in settleCopy()'s words, with Claude Code's note as Details.
        json(res, 409, {
          ok: false,
          error:
            "Not resumed: it's open in another Claude Code process, so Claude Code started a copy, which pitwall stopped and removed, so nothing changed. Close it there, then resume it here.",
          copyRemoved: true,
          details: `note: session ${session.sessionId.slice(0, 8)} is open in another Claude Code process, so this started a copy as ${COPY_SHORT_ID}. The original conversation is unchanged.`,
        } satisfies ResumeResult);
        if (resumeOrder.copyReopens) {
          later(options.listDelayMs ?? 800, () => {
            world.reopen(sessionId);
            broadcast();
          });
        }
        return;
      case NAMES.endedBusy:
        res.setHeader('Retry-After', '1');
        return json(res, 429, { ok: false, error: 'pitwall is already running 4 stop, remove, resume or open commands. Try again in a moment.' } satisfies ResumeResult);
      case NAMES.endedRefused:
        return json(res, 409, { ok: false, error: "It's running again, in a terminal or in the background, so pitwall didn't resume it: that would start a copy." } satisfies ResumeResult);
      case NAMES.endedSlow:
        return json(res, 504, { ok: false, error: "claude --resume didn't finish within 30s. The session may still appear in the list." } satisfies ResumeResult);
      case NAMES.endedNoAnswer:
        // No answer at all: the connection closes, as when pitwall stops in the middle of one.
        req.socket.destroy();
        return;
    }
    const resumed = world.resume(sessionId);
    const answer = () => json(res, 200, { ok: true, shortId: resumed.shortId } satisfies ResumeResult);
    const list = () => {
      resumed.list();
      broadcast();
    };
    if (resumeOrder.listedFirst) {
      list();
      later(options.listDelayMs ?? 800, answer);
      return;
    }
    answer();
    later(options.listDelayMs ?? 800, list);
  }

  /**
   * An upload for New session's first prompt (W82), with the checks of W79's route
   * (src/server/attachments.ts), in its order: the type, a Content-Encoding other than identity, the
   * name, a Content-Length over the limit; then, as its store has them, no attachments here (503),
   * too many unused (429, with Retry-After), and, as the bytes arrive, a stall (408), the size, an
   * empty file, and that an image's or a PDF's first bytes are that type's and text is UTF-8 with no
   * NUL. It keeps the name, type and size, never the bytes.
   */
  async function upload(req: IncomingMessage, res: ServerResponse) {
    const type = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    const header = req.headers['x-pitwall-filename'];
    let name = '';
    try {
      name = typeof header === 'string' ? decodeURIComponent(header) : '';
    } catch {
      // Not URL-encoded: refused below, as an empty name.
    }
    const { size, body: bytes } = await readUpload(req);
    const head = bytes.subarray(0, 16);
    const answer = (status: number, body: AttachmentResult) => {
      records.uploads.push({ name, type, size, status, ...(body.ok ? { id: body.attachment.id } : {}) });
      json(res, status, body);
    };
    if (!(protocol.ATTACHMENT_TYPES as readonly string[]).includes(type)) return answer(415, { ok: false, error: 'Made up: pitwall takes images, PDFs and text files.' });
    const encoding = req.headers['content-encoding'];
    if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') return answer(415, { ok: false, error: 'Made up: no Content-Encoding.' });
    const known = type as AttachmentType;
    const clean = name.normalize('NFC').trim();
    if (UNSAFE_NAME.test(name) || clean === '' || clean.length > 200) return answer(400, { ok: false, error: 'Made up: that name has a character pitwall refuses.' });
    if (Number(req.headers['content-length'] ?? 0) > protocol.ATTACHMENT_MAX_BYTES) return answer(413, { ok: false, error: 'Made up: it is over 10 MiB.' });
    if (name.startsWith(UNAVAILABLE_UPLOAD)) return answer(503, { ok: false, error: "Made up: this pitwall doesn't keep attachments." });
    if ([...uploaded.values()].filter((each) => !each.used).length >= protocol.ATTACHMENTS_MAX_PENDING) {
      res.setHeader('Retry-After', '3600');
      return answer(429, { ok: false, error: 'Made up: too many unused uploads.' });
    }
    if (name.startsWith(STALLED_UPLOAD)) return answer(408, { ok: false, error: 'Made up: the upload stalled, so pitwall kept nothing.' });
    if (size > protocol.ATTACHMENT_MAX_BYTES) return answer(413, { ok: false, error: 'Made up: it is over 10 MiB.' });
    if (size === 0) return answer(400, { ok: false, error: 'Made up: the file is empty.' });
    if (SIGNATURES[known] && !SIGNATURES[known](head)) return answer(415, { ok: false, error: `Made up: its first bytes aren't those of ${known}.` });
    if (!SIGNATURES[known] && !isText(bytes)) return answer(415, { ok: false, error: "Made up: it isn't UTF-8 text." });
    if (name.startsWith(FAIL_UPLOAD) && !failedOnce.has(name)) {
      failedOnce.add(name);
      return answer(500, { ok: false, error: "Made up: pitwall couldn't write it." });
    }
    const keep = () => {
      const id = randomUUID();
      uploaded.set(id, { used: false });
      const untrusted = name.startsWith(UNTRUSTED_REPO_UPLOAD)
        ? { folder: UNTRUSTED_FOLDER, repo: UNTRUSTED_REPO }
        : name.startsWith(UNTRUSTED_UPLOAD)
          ? { folder: UNTRUSTED_FOLDER, hint: `cd ${UNTRUSTED_FOLDER} && claude` }
          : undefined;
      answer(201, { ok: true, attachment: { id, name: clean, type: known, size }, ...(untrusted ? { untrusted } : {}) });
    };
    if (!name.startsWith(SLOW_UPLOAD)) return keep();
    // A slow one: the page may give up first, as Remove does.
    res.on('close', () => {
      if (!res.writableFinished) records.uploads.push({ name, type, size, status: 'aborted' });
    });
    later(1200, () => {
      if (!res.destroyed) keep();
    });
  }

  /** DELETE attachmentPath(id) (W82): 204 for an upload no spawn has used, 404 for one it doesn't know, 409 for one a spawn used. */
  function removeUpload(res: ServerResponse, id: string) {
    const kept = uploaded.get(id);
    const status = kept === undefined ? 404 : kept.used ? 409 : 204;
    records.deletes.push({ id, status });
    if (status === 204) {
      uploaded.delete(id);
      return end(res, 204);
    }
    return json(res, status, { ok: false, error: status === 404 ? 'Made up: no upload with that id.' : 'Made up: a session has used it.' } satisfies AttachmentResult);
  }

  /** New session: pitwall's JSON checks, a made-up background session, and its listing a moment later. */
  async function spawn(req: IncomingMessage, res: ServerResponse) {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return json(res, 415, { ok: false, error: 'Send the request as application/json.' } satisfies SpawnResult);
    const body = await readJson(req);
    if (!isRecord(body) || typeof body.cwd !== 'string' || typeof body.prompt !== 'string' || body.prompt.trim() === '') {
      return json(res, 400, { ok: false, error: 'Made up: a directory and a prompt.' } satisfies SpawnResult);
    }
    // A work profile (W155) only by a name the store has, as the real server checks it.
    if (body.profile !== undefined && (typeof body.profile !== 'string' || work.profile(body.profile) === undefined)) {
      return json(res, 400, { ok: false, error: "That profile isn't one pitwall has. Reopen New session to see the profiles now." } satisfies SpawnResult);
    }
    const root = world.rootFor(body.cwd);
    if (root === undefined) return json(res, 400, { ok: false, error: 'Made up: that directory is under no root.' } satisfies SpawnResult);
    // A folder Claude Code doesn't trust (W214): the 422 resume's endedAsked gets, until a trust terminal
    // trusted it. Not in `spawns`, which are the starts taken; `requests` has its 422.
    if (body.cwd === UNTRUSTED_DIR && !trusted.has(body.cwd)) {
      return json(res, 422, untrusted(body.cwd));
    }
    // The files (W82): uploads this server kept and no spawn has used, each once, at most ATTACHMENTS_MAX_PER_SESSION.
    let attachments: string[] | undefined;
    if (body.attachments !== undefined) {
      const ids = body.attachments;
      const usable =
        Array.isArray(ids) &&
        ids.length <= protocol.ATTACHMENTS_MAX_PER_SESSION &&
        new Set(ids).size === ids.length &&
        ids.every((id) => typeof id === 'string' && uploaded.get(id)?.used === false);
      if (!usable) return json(res, 400, { ok: false, error: 'Made up: an attachment that is unknown or already used.' } satisfies SpawnResult);
      attachments = ids as string[];
      for (const id of attachments) uploaded.set(id, { used: true });
    }
    // Start a worker… (the review's F3): the lead's name the dialog showed must be the paragraph's now, or nothing starts.
    if (typeof body.lead === 'string') {
      const lead = world.session(body.lead);
      if (lead?.lead?.trusted !== true) return json(res, 409, { ok: false, error: 'Made up: pitwall can’t name that lead.' } satisfies SpawnResult);
      if (body.leadName !== lead.name) {
        return json(res, 409, { ok: false, error: `The lead’s name is ${lead.name} now, not the name the dialog showed, so nothing started. Open Start a worker… again to see the paragraph pitwall would add.` } satisfies SpawnResult);
      }
    }
    const request: SpawnRequest = {
      cwd: body.cwd,
      prompt: body.prompt,
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.profile === 'string' ? { profile: body.profile } : {}),
      ...(typeof body.model === 'string' ? { model: body.model } : {}),
      ...(typeof body.effort === 'string' && (protocol.EFFORT_LEVELS as readonly string[]).includes(body.effort) ? { effort: body.effort as SpawnRequest['effort'] } : {}),
      ...(body.subagentModel === protocol.WORK_DEFAULT || protocol.isWorkModel(body.subagentModel, 'subagents') ? { subagentModel: body.subagentModel as string } : {}),
      ...(attachments ? { attachments } : {}),
      ...(typeof body.lead === 'string' ? { lead: body.lead } : {}),
      ...(typeof body.leadName === 'string' ? { leadName: body.leadName } : {}),
      ...(body.role === 'lead' ? { role: 'lead' as const } : {}),
    };
    // As pitwall's spawn route: another role, or a lead that is also a worker, is refused (W261).
    if (body.role !== undefined && (body.role !== 'lead' || body.lead !== undefined)) return json(res, 400, { ok: false, error: 'Made up: a role that isn’t lead, or a lead and a worker.' } satisfies SpawnResult);
    records.spawns.push({ cwd: request.cwd, name: request.name, profile: request.profile, model: request.model, effort: request.effort, subagentModel: request.subagentModel, promptLength: request.prompt.length, attachments: request.attachments, ...(request.lead === undefined ? {} : { lead: request.lead }), ...(request.leadName === undefined ? {} : { leadName: request.leadName }), ...(request.role === undefined ? {} : { role: request.role }) });
    const started = world.spawn(request, root);
    json(res, 201, { ok: true, shortId: started.summary.shortId ?? '', name: started.summary.name } satisfies SpawnResult);
    later(options.listDelayMs ?? 800, () => {
      started.list();
      // Marked a lead once listed, as LeadStore.expectLead() does (W261).
      if (request.role === 'lead') world.leads(started.summary.sessionId, [], true);
      broadcast();
    });
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    const path = req.url?.split('?')[0];
    const refuse = (status: number) => {
      records.requests.push(`UPGRADE ${path} ${status}`);
      socket.once('finish', () => socket.destroy());
      socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (!security.isAllowedHost(req.headers.host, port)) return refuse(403);
    if (path !== protocol.WS_PATH && path !== protocol.ATTACH_PATH && path !== protocol.TRUST_PATH) return refuse(404);
    // Browsers always send Origin on a WebSocket upgrade, so a missing one is refused, as pitwall does.
    if (!security.isAllowedOrigin(req.headers.origin, port)) return refuse(403);
    records.requests.push(`UPGRADE ${path} 101`);
    wss.handleUpgrade(req, socket, head, (ws) => (path === protocol.WS_PATH ? indexSocket(ws) : path === protocol.TRUST_PATH ? trustSocket(ws) : attachSocket(ws)));
  });

  /** The v3 challenge, then `then` once the page's proof, bound to this origin, is good; 4401 otherwise. */
  function handshake(ws: WebSocket, then: () => void, onMessage: (message: unknown) => void) {
    const nonce = security.randomSecret();
    let authed = false;
    const timer = setTimeout(() => ws.close(protocol.WS_CLOSE_UNAUTHORIZED), AUTH_TIMEOUT_MS);
    ws.on('close', () => clearTimeout(timer));
    ws.send(JSON.stringify({ type: 'challenge', version: protocol.PROTOCOL_VERSION, nonce }));
    ws.on('message', (data: RawData, binary: boolean) => {
      if (binary) return;
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        return ws.close(protocol.WS_CLOSE_UNAUTHORIZED);
      }
      if (!authed) {
        const proof = isRecord(message) && message.type === 'auth' && typeof message.proof === 'string' ? message.proof : undefined;
        if (proof === undefined || !security.proofMatches(proof, token, nonce, origin)) return ws.close(protocol.WS_CLOSE_UNAUTHORIZED);
        authed = true;
        clearTimeout(timer);
        then();
        return;
      }
      onMessage(message);
    });
  }

  function indexSocket(ws: WebSocket) {
    ws.on('close', () => indexSockets.delete(ws));
    handshake(
      ws,
      () => {
        ws.send(JSON.stringify({ type: 'authenticated', apiKey }));
        ws.send(JSON.stringify({ type: 'snapshot', snapshot: snapshotNow() }));
        // Right after the first snapshot, as the server sends it (W95).
        ws.send(JSON.stringify({ type: 'prs', prs: world.prList() }));
        indexSockets.add(ws);
      },
      (message) => {
        // A signed-in tab asking whether a link code is one this server issued (W175), as websocket.ts answers.
        if (!isRecord(message) || message.type !== 'link-confirm' || !built.linkCodes.isLinkCodeHash(message.hash)) return;
        const code = codes.redeem(message.hash);
        records.linkConfirms.push({ hash: message.hash, confirmed: code !== undefined });
        ws.send(JSON.stringify(code === undefined ? { type: 'link-denied', hash: message.hash } : { type: 'link-confirmed', hash: message.hash, code, mac: security.linkConfirmMac(token, message.hash, code, origin) }));
      },
    );
  }

  function attachSocket(ws: WebSocket) {
    let opened: { session: SessionSummary } | undefined;
    ws.on('close', () => attachSockets.delete(ws));
    /** The made-up screen at the session's size, drawn afresh, as Claude Code redraws on a resize. */
    const draw = (session: SessionSummary, size: TerminalSize) => ws.send(Buffer.from(terminalScreen(session, size), 'utf8'), { binary: true });
    handshake(
      ws,
      () => {
        if (attachSockets.size >= protocol.MAX_ATTACHED) return ws.close(protocol.WS_CLOSE_TOO_MANY);
        attachSockets.add(ws);
        ws.send(JSON.stringify({ type: 'ready' }));
      },
      (raw) => {
        const message = raw as AttachClientMessage;
        if (opened && (message.type === 'input' || message.type === 'resize')) {
          const { name } = opened.session;
          records.inputs.push({ name, type: message.type, data: message.type === 'input' ? message.data : `${message.cols}x${message.rows}` });
          if (message.type === 'resize') {
            records.sizes.push({ name, from: 'resize', cols: message.cols, rows: message.rows });
            draw(opened.session, message);
          }
          return;
        }
        if (message.type !== 'open' || opened) return;
        const session = world.session(message.sessionId);
        if (!session || session.kind !== 'background') {
          ws.send(JSON.stringify({ type: 'error', error: 'Made up: no such background session.' }));
          return ws.close(1008);
        }
        if ((session.finished || !session.alive) && message.restart !== true) return ws.send(JSON.stringify({ type: 'needs-restart' }));
        opened = { session };
        records.attaches.push({ sessionId: session.sessionId, name: session.name, restart: message.restart === true });
        records.sizes.push({ name: session.name, from: 'open', cols: message.cols, rows: message.rows });
        ws.send(JSON.stringify({ type: 'attached' }));
        draw(session, message);
      },
    );
  }

  /**
   * The trust terminal (W214), in the contract's order: the handshake, `ready`, or TRUST_BUSY and 4429
   * while another is past it; `open`, parsed by pitwall's own parseTrustMessage(), for a folder under a
   * root with a command to copy, then `started` and the made-up trust prompt as binary frames, drawn
   * again on each resize; each `input` read by pitwall's own trustKey(), and recorded, never written
   * anywhere. It ends when a step calls trust.end(), or when the page closes it.
   */
  function trustSocket(ws: WebSocket) {
    const { parseTrustMessage, trustKey, TRUST_BUSY } = built.trust;
    let cwd: string | undefined;
    let size: TerminalSize = { cols: 80, rows: 24 };
    const draw = () => cwd !== undefined && ws.readyState === ws.OPEN && ws.send(Buffer.from(trustScreen(cwd, size), 'utf8'), { binary: true });
    const fail = (error: string, code = 1008) => {
      ws.send(JSON.stringify({ type: 'error', error }));
      ws.close(code);
    };
    ws.on('close', () => {
      if (trustAdmitted === ws) trustAdmitted = undefined;
      if (trustRunning?.ws === ws) {
        records.trustEnds.push({ cwd: trustRunning.cwd, how: 'closed' });
        trustRunning = undefined;
      }
    });
    handshake(
      ws,
      () => {
        if (trustAdmitted !== undefined) return fail(TRUST_BUSY, protocol.WS_CLOSE_TOO_MANY);
        trustAdmitted = ws;
        ws.send(JSON.stringify({ type: 'ready' }));
      },
      (raw) => {
        const parsed = parseTrustMessage(Buffer.from(JSON.stringify(raw)));
        if ('error' in parsed) return fail(parsed.error);
        const message = parsed.message;
        if (cwd === undefined) {
          if (message.type !== 'open') return fail('Send open first.');
          if (world.rootFor(message.cwd) === undefined || /['\\]/.test(message.cwd)) return fail('Made up: no trust terminal for that folder.');
          cwd = message.cwd;
          size = { cols: message.cols, rows: message.rows };
          trustRunning = { ws, cwd };
          records.trustOpens.push({ cwd, ...size });
          ws.send(JSON.stringify({ type: 'started' }));
          draw();
          return;
        }
        if (message.type === 'resize') {
          size = { cols: message.cols, rows: message.rows };
          draw();
        } else if (message.type === 'input') {
          records.trustKeys.push({ data: message.data, key: trustKey(message.data) ?? 'dropped' });
        }
      },
    );
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: security.LOOPBACK_HOST }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const listening = (server.address() as AddressInfo).port;
  if (listening !== port) throw new Error(`the fake server listened on ${listening}, not ${port}`);

  let closed: Promise<void> | undefined;
  return {
    origin,
    port,
    world,
    get records() {
      return records;
    },
    resumeOrder,
    trust: {
      get running() {
        return trustRunning?.cwd;
      },
      end(outcome) {
        const running = trustRunning;
        if (!running) return false;
        trustRunning = undefined;
        if (outcome === 'trusted') trusted.add(running.cwd);
        records.trustEnds.push({ cwd: running.cwd, how: outcome });
        running.ws.send(JSON.stringify({ type: 'outcome', outcome }));
        running.ws.close(1000);
        return true;
      },
    },
    reset(resetOptions) {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      const trustSockets = [trustAdmitted, trustRunning?.ws].filter((ws) => ws !== undefined);
      trustAdmitted = undefined;
      trustRunning = undefined;
      for (const ws of [...indexSockets, ...attachSockets, ...trustSockets]) ws.terminate();
      world.reset(resetOptions);
      records = emptyRecords();
      work = madeUpWork();
      limits = madeUpLimits();
      handoffModes = new built.handoffMode.HandoffModeStore();
      leadNotices = built.leadNotices.createLeadNoticeStore();
      uploaded.clear();
      failedOnce.clear();
      resumeOrder.listedFirst = false;
      resumeOrder.copyReopens = false;
      trusted.clear();
    },
    dropAttaches() {
      for (const ws of attachSockets) ws.close(1001);
    },
    writeAttaches(output) {
      for (const ws of attachSockets) ws.send(Buffer.from(output, 'utf8'), { binary: true });
    },
    leadNoticesOff() {
      leadNotices = built.leadNotices.createLeadNoticeStore({ off: true });
    },
    clearRecords() {
      records = emptyRecords();
    },
    broadcast,
    broadcastPrs,
    close() {
      closed ??= (async () => {
        for (const timer of timers) clearTimeout(timer);
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      })();
      return closed;
    },
  };
}

/** A made-up token for one run: as long as the CLI's, random, and never printed. */
export function madeUpToken(): string {
  return randomBytes(32).toString('base64url');
}

function end(res: ServerResponse, status: number) {
  res.writeHead(status, { 'Content-Length': 0 }).end();
}

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body ?? null);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) }).end(text);
}

function readJson(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(size > maxBytes ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(undefined);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

/** An upload's body, for its checks, and how many bytes it had: past the limit, only the count goes on. */
function readUpload(req: IncomingMessage, limit = 10 * 1024 * 1024): Promise<{ size: number; body: Buffer }> {
  return new Promise((resolve) => {
    const kept: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      if (size <= limit) kept.push(chunk);
      size += chunk.length;
    });
    const done = () => resolve({ size, body: Buffer.concat(kept) });
    req.on('end', done);
    req.on('error', done);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A SupervisorDecision, exactly: send or decline alone, or edit with its text and nothing else. */
function asDecision(body: unknown): SupervisorDecision | undefined {
  if (!isRecord(body)) return undefined;
  // W156: a profile's name, or null for a resume as it started, on Send and Send edit.
  const hasProfile = Object.hasOwn(body, 'profile');
  if (hasProfile && body.profile !== null && typeof body.profile !== 'string') return undefined;
  const picked = hasProfile ? { profile: body.profile as string | null } : {};
  const keys = Object.keys(body).filter((key) => key !== 'profile').sort().join(',');
  if (body.decision === 'send' && keys === 'decision') return { decision: 'send', ...picked };
  if (body.decision === 'decline' && keys === 'decision' && !hasProfile) return { decision: 'decline' };
  if (body.decision === 'edit' && keys === 'decision,text' && typeof body.text === 'string' && body.text.trim() !== '' && body.text.length <= 20_000) return { decision: 'edit', text: body.text, ...picked };
  return undefined;
}
