// The HTTP and WebSocket server. Which check applies where:
//
//   every request and upgrade   Host is 127.0.0.1:<port> (not localhost), else 403
//   /api/*                      Origin, when present, is this server's origin, else 403;
//                               then Authorization: Bearer <apiKey> or Bearer <token>, else 401.
//                               A state-changing method (anything but GET and HEAD) also needs
//                               the apiKey, not the token, and an Origin, else 403
//   GET /api/directories        then directories.ts: the directories under the snapshot's roots
//   GET /api/editors            then editors.ts: the editors found at startup, and the config's default
//   GET /api/prs                then prs.ts: your open PRs, the latest list the poller has (M4);
//                               POST /api/prs/refresh asks it for a fetch, at most one a minute,
//                               else 429, and 409 with --no-prs; POST /api/prs/clone, clone.ts,
//                               clones a not-cloned PR's repo into its root, one at a time and
//                               at most 3 a minute, else 429 (W107); POST /api/prs/dismiss and
//                               /api/prs/undismiss, prDismissals.ts, Not for me and its Undo (W188)
//   POST /api/attachments      then attachments.ts: the one body that isn't JSON, the file's bytes
//                               with its own Content-Type, at most 10 MiB, its type checked; DELETE
//                               /api/attachments/:id removes one no spawn has used
//   /api/sessions/:sessionId/*  then resolveSession() (sessions.ts): a safe id, else 400; a
//                               snapshot, else 503; the session in it, else 404. Every route that
//                               takes a session id, and every M2 input path, goes through it.
//                               At most 4 conversation reads at once, else 429: a session's
//                               conversation pages, its sub-agent list and its sub-agents' pages
//                               (W76) share the limit. A sub-agent's id is letters and digits
//                               and one of the session's, by a fresh listing of its folder, else
//                               404. Stop, remove, resume, open in an editor and end session
//                               share one limit of 4, else 429
//   WebSocket upgrade at /ws    Origin is required and must be this server's origin, else 403;
//                               at most 32 connections in the handshake at once, on /ws and
//                               /attach together, else close 1013 with no challenge; then the
//                               challenge-response handshake within 5 seconds, with a proof
//                               bound to this server's origin, else 4401 (handshake.ts)
//   WebSocket upgrade at /attach
//                               the same Origin rule and handshake, then attach.ts: at most 4
//                               sockets past the handshake, else 4429, and only a background
//                               session that resolveSession() finds
//   WebSocket upgrade at /trust the same Origin rule and handshake, then trust.ts (W214): one socket
//                               past the handshake, else 4429; a folder under the roots that
//                               checkDirectory() passes; at most 10 opens a minute; only Up, Down,
//                               Enter and Esc reach the PTY's bare `claude`
//   static files                Host only. They are the public build output.
//
// The snapshot, on GET /api/snapshot and /ws, carries each session's PR links only to PRs in the
// current list, and goes out again when the list changes that (snapshotLinks.ts, D14, W105). With
// recaps on, it carries each session's recap first, and goes out again when one lands
// (snapshotRecaps.ts, M5, W110):
//
//   GET /api/sessions/:sessionId/recap           then recapRoutes.ts: the session's SessionRecap, else 404
//   POST /api/sessions/:sessionId/recap/refresh  then recapRoutes.ts: a recap now; 409 with --no-recaps,
//                                                429 when the day's budget is spent or one is running
//                                                (W123's plan-status routes went in W172: the recap
//                                                carries the plan's items)
//
// With the supervisor on (M5, W112, W113), the snapshot carries its state too, and goes out again when
// that changes (snapshotSupervisor.ts):
//
//   POST /api/supervisor/message, /start, /interrupt   then supervisorRoutes.ts; 409 with --no-supervisor
//   GET /api/supervisor/conversation   its own transcript, paged as a session's, under the same limit;
//                                      404 before it has one, and with --no-supervisor
//   POST /api/supervisor/approvals/:id  your decision on one of its drafts (W115), supervisorRoutes.ts
//
// The model and effort for each kind of work (W119), pitwall's defaults, the config file's and the
// app's overrides for this run (work.ts):
//
//   GET /api/usage                      then usageRoutes.ts: the Usage view's figures (W158), read only when
//                                      asked; 404 without a usage source
//   GET /api/run-rate                   usageRoutes.ts too: the header's run rate (W159), asked by a visible
//                                      page; 'off' with --no-usage, 404 without a usage source
//   GET /api/work, POST /api/work       then work.ts: WorkSettings; POST replaces the overrides, JSON,
//                                      at most 4 KiB, each value checked, else 400 and nothing changes
//   GET /api/context-limits,            then contextLimits.ts: the hand-off and sub-agent context limits
//     POST /api/context-limits          (W246), pitwall's, the config file's and the app's for this run;
//                                      POST replaces the app's, JSON (else 415), at most 1 KiB (else 413),
//                                      each value checked, else 400 and nothing changes
//   GET /api/lead-notices,              then leadNotices.ts: lead notices (W267) on or off, pitwall's, the config file's
//     POST /api/lead-notices            and the app's for this run. JSON (else 415), at most 1 KiB (else 413), checked, else 400
//   GET /api/handoff-mode,              then handoffMode.ts: the hand-off mode (W217), pitwall's, the config
//     POST /api/handoff-mode,           file's and the app's for this run; POST /api/handoff-mode/thread sets a
//     POST /api/handoff-mode/thread     listed session's thread's, kept by its first session id. JSON (else 415),
//                                      at most 1 KiB (else 413), checked, else 400 and nothing changes
//   /mcp                                outside /api/*, so neither the token nor the apiKey is taken
//                                      there: Host only, then mcp.ts: no Origin, POST, the running
//                                      supervisor's own bearer token, JSON, at most 64 KiB. 404 with
//                                      --no-supervisor
//   /hooks/event                        outside /api/*, like /mcp (W264): Host only, then hookEvents.ts: no
//                                      Origin, POST, this run's hook token (never the token or the apiKey),
//                                      JSON, at most 1 KiB, a listed session, a per-session rate. It only
//                                      asks the index to poll sooner; it sets no state
//   /hooks/permission                   the same checks (W263), then permissionPrompts.ts: a session's
//                                      permission prompt, held until you answer it on the page. The hook
//                                      token only asks: POST /api/sessions/:sessionId/permission-prompts/:id,
//                                      with the apiKey, is the one way to answer
//
// The token can read the API, for scripts. The apiKey, which only a client
// that answered a challenge gets, can read it too, and is the only credential
// for state-changing requests. Neither is ever logged. No response carries
// CORS headers.
import { createServer, STATUS_CODES, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { getRequestListener } from '@hono/node-server';
import { Hono, type Context } from 'hono';
import { WebSocketServer, type WebSocket } from 'ws';
import { readFileSync } from 'node:fs';
import { createAgentsSource } from '../index/agents.js';
import { ConversationCursorError, isSafeAgentId, isWellFormedCursor, type Indexer } from '../index/index.js';
import { readSavedPermission } from '../index/jobs.js';
import { prsOff } from '../prs/index.js';
import {
  ATTACH_PATH,
  CONVERSATION_STALE_STATUS,
  conversationPath,
  MCP_PATH,
  SNAPSHOT_PATH,
  supervisorConversationPath,
  subagentConversationPath,
  subagentsPath,
  TRUST_PATH,
  WS_PATH,
  type ConversationPage,
} from '../shared/protocol.js';
import { checkDirectory, CommandSlots, createResumeRunner, createSpawnRunner, DEFAULT_MAX_CONCURRENT_COMMANDS, registerActions, untrustedAttachments, type ActionOptions } from './actions.js';
import { readFolderTrust, type FolderTrust } from './claudeTrust.js';
import { createAttachServer, REREAD_TIMEOUT_MS, type AttachOptions } from './attach.js';
import { AttachmentStore, registerAttachments, type AttachmentStoreOptions } from './attachments.js';
import { createCloneRoute, type CloneOptions } from './clone.js';
import { registerDirectories, type DirectoryOptions } from './directories.js';
import { registerEditors, type EditorOptions } from './editors.js';
import { registerEndSession, type EndOptions } from './end.js';
import type { RunningServer, ServerOptions } from './index.js';
import { registerMcp } from './mcp.js';
import { registerHookEvents, type HookEventHandle } from './hookEvents.js';
import { createPermissionPrompts, createPermissionView, registerPermissionPrompts, type PermissionPromptsOptions } from './permissionPrompts.js';
import { createSupervisorTools } from './mcpTools.js';
import { readStatesDoc } from './referenceDocs.js';
import { PrDismissalStore, registerPrDismissals, withDismissals } from './prDismissals.js';
import { registerPrs } from './prs.js';
import { registerRecaps } from './recapRoutes.js';
import { createSnapshotView, type SnapshotView } from './snapshotLinks.js';
import { createDecoratedView, createRecapView } from './snapshotRecaps.js';
import { createSupervisorView } from './snapshotSupervisor.js';
import { createApproveTool, createResumeSessionTool, createSpawnSessionTool, recipientNames, type SupervisorActionSources } from './supervisorActions.js';
import { registerSupervisor } from './supervisorRoutes.js';
import type { Supervisor } from '../supervisor/supervisor.js';
import { createRelayManager } from './relay.js';
import { registerRelay } from './relayRoute.js';
import { DIAGNOSTICS_INTERVAL_MS, DiagnosticsLog, NeedsYouRecorder } from './diagnostics.js';
import { createFlagView, FlagStore, registerFlags } from './flags.js';
import { createLeadsView, LeadStore, type LeadStoreOptions } from './leads.js';
import { createLeadNoticeStore, LEAD_NOTICE_INTERVAL_MS, LeadNotices, registerLeadNotices, type LeadNoticesOptions } from './leadNotices.js';
import { registerLeads } from './leadRoutes.js';
import { leadBrief, workerBrief, type LiveNames } from './leadBrief.js';
import { createLineageView, LineageStore } from './lineage.js';
import { createSnoozeView, registerSnoozes, SnoozeStore } from './snoozes.js';
import { LeadResumes } from './leadResumes.js';
import { SessionLaunches } from './sessionLaunches.js';
import { registerSpinOffs } from './spinOffRoutes.js';
import { createSpinOffView, registerSpinOffSettle, SpinOffStore } from './spinOffs.js';
import { AutoContinue, type AutoContinueOptions, createAutoContinueView } from './autoContinue.js';
import { createClearAndContinue, type ClearTimings, registerClearAndContinue, startInStartFolder } from './clearAndContinue.js';
import {
  bearerToken,
  identifyCredential,
  isAllowedHost,
  isAllowedOrigin,
  isStateChanging,
  LOOPBACK_HOST,
  MIN_TOKEN_LENGTH,
  randomSecret,
  securityHeaders,
  serverOrigin,
} from './security.js';
import { spawnPty } from './pty.js';
import { RecentSpawns } from './recentSpawns.js';
import { resolveSession } from './sessions.js';
import { hasLinkTag, isDocumentNavigation, LinkCodes, withLinkCode } from './linkCodes.js';
import { createPeerCheck, type PeerCheck } from './peerUid.js';
import { BUILDING_PAGE, BUILDING_SCRIPT, BUILDING_SCRIPT_PATH, resolveStaticFile } from './static.js';
import { HandshakeSlots } from './handshake.js';
import { createTrustServer, OwnPids, type TrustOptions } from './trust.js';
import { DEFAULT_AUTH_TIMEOUT_MS, handleClient, MAX_PAYLOAD_BYTES } from './websocket.js';
import { registerUsage } from './usageRoutes.js';
import { createWorkStore, registerWork } from './work.js';
import { createContextLimitStore, registerContextLimits } from './contextLimits.js';
import { createHandoffModeView, HandoffModeStore, registerHandoffMode } from './handoffMode.js';

export const DEFAULT_PORT = 4517;

/**
 * The conversation route as a Hono pattern. conversationPath() encodes its
 * argument, which would turn `:sessionId` into `%3AsessionId`, so the
 * pattern is decoded back.
 */
const CONVERSATION_ROUTE = decodeURIComponent(conversationPath(':sessionId'));
/** The sub-agent routes (W76), decoded the same way. */
const SUBAGENTS_ROUTE = decodeURIComponent(subagentsPath(':sessionId'));
const SUBAGENT_CONVERSATION_ROUTE = decodeURIComponent(subagentConversationPath(':sessionId', ':agentId'));
/** The supervisor's own conversation (W113). */
const SUPERVISOR_CONVERSATION_ROUTE = supervisorConversationPath();

/** pitwall's version, for the MCP server's serverInfo: package.json's, two folders up from src/server and dist/server alike. */
function packageVersion(): string {
  try {
    const parsed = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * The status for a `before` cursor made for another version of the
 * transcript: it was replaced, rotated, truncated or rewritten since. The UI
 * reloads the newest page.
 */
export const STALE_CURSOR_STATUS = CONVERSATION_STALE_STATUS;

/** How long close() waits for WebSocket clients to finish the close handshake. */
const CLOSE_GRACE_MS = 250;

/**
 * At most this many conversation pages are read at once, server-wide. Each
 * read can scan about 8 MiB of transcript; more get 429 with Retry-After.
 */
export const MAX_CONVERSATION_READS = 4;

/** Thrown when an explicitly requested port is taken. The default port falls back instead. */
export class PortInUseError extends Error {
  readonly port: number;

  constructor(port: number, options?: ErrorOptions) {
    super(`${LOOPBACK_HOST}:${port} is already in use`, options);
    this.name = 'PortInUseError';
    this.port = port;
  }
}

/** Knobs for tests. Not part of ServerOptions, so the public contract stays as declared. */
export interface ServerInternals {
  /** Whether the client of a request's socket is this server's own user (peerUid.ts, W175's F2). Tests pass a stand-in so none runs lsof. */
  peerCheck?: PeerCheck;
  authTimeoutMs?: number;
  /** How often the diagnostics log (W165) looks for a change in Needs you. Default DIAGNOSTICS_INTERVAL_MS; tests make it short. */
  diagnosticsIntervalMs?: number;
  /** The port tried when options.port is undefined. Default 4517. */
  defaultPort?: number;
  /**
   * Adds routes after the /api/* checks and before the catch-all 404, as
   * W10-W12's input routes will be. Tests use it for a state-changing route.
   */
  routes?: (app: Hono) => void;
  /** Spawn, stop, remove and resume (W12, W66, actions.ts): tests pass a fake command runner, agents source and limits. */
  actions?: ActionOptions;
  /**
   * For the attach socket. Tests pass a fake PTY spawner and agents source,
   * so they never run `claude`.
   */
  /** The only text the relay route sends a background session (W226). Tests pass their own; the server's is workerBrief()'s. */
  relayWorkerText?: (sessionId: string) => string | undefined;
  /** The hook token (W264); tests pass their own. Default randomSecret(). */
  hookToken?: string;
  /** The key that signs an answer to a permission prompt (W263). Default a new one. */
  answerKey?: string;
  /** Stand-in timings for the held permission prompts (W263). */
  permissionPrompts?: Omit<PermissionPromptsOptions, 'indexer'>;
  /** The hook route's clock and settle poll (W264); tests pass a clock and a short settle. */
  hookEvents?: { now?: () => number; settleMs?: number; notices?: (sessionId: string) => string | undefined };
  /** Clear and continue's waits (W168): tests shorten them. */
  clearTimings?: Partial<ClearTimings>;
  /** The automatic Clear and continue's delay, cap, clock and timers (W217 option A); tests make the delay short. */
  autoContinue?: Pick<AutoContinueOptions, 'delayMs' | 'cap' | 'now' | 'pollMs'>;
  attach?: Partial<Pick<AttachOptions, 'spawnPty' | 'env' | 'agents' | 'spawned' | 'resumed' | 'processAlive' | 'now'>>;
  /** For the trust socket (W214): tests pass a fake PTY spawner and shorter timings, so they never run `claude`. */
  trust?: Partial<Pick<TrustOptions, 'spawnPty' | 'env' | 'claudeBin' | 'timeLimitMs' | 'openTimeoutMs' | 'settleMs' | 'killGraceMs' | 'now'>>;
  /** The directory list (W70, directories.ts): tests pass a wrapped readdir, a clock and limits. */
  directories?: DirectoryOptions;
  /**
   * Open in an editor (W72, editors.ts): tests pass the editors found and a fake runFile, so nothing
   * depends on this machine's editors and none is ever opened. Its limit is `actions.maxConcurrentCommands`.
   */
  editors?: Omit<EditorOptions, 'slots'>;
  /**
   * End session (W90, end.ts): tests pass a fake agents source, process lookups and signaller, so no
   * test signals a process. Its limit of 4 at once is `actions.maxConcurrentCommands`.
   */
  end?: Omit<EndOptions, 'slots'>;
  /**
   * Attachments (W79, attachments.ts): tests pass a clock, a sweep interval, a uid, and the cap, the
   * clean-up's bounds and its log (W84). The folder is ServerOptions.pitwallHome's.
   */
  attachments?: Omit<AttachmentStoreOptions, 'home'>;
  /** Whether Claude Code trusts a folder (W198). Default: claudeTrust.ts' readFolderTrust(), from Claude Code's config. */
  folderTrust?: (folder: string) => Promise<FolderTrust>;
  /** Clone and start (W107, clone.ts): tests pass a fake runFile and file system calls, so no test runs gh or touches a real root. */
  clone?: CloneOptions;
  /**
   * A resume card's saved permission mode (W129), from a background job's state.json by the job-file
   * adapter (src/index/jobs.ts): tests pass a fake, so none reads the user's jobs folder.
   */
  savedPermission?: SupervisorActionSources['savedPermission'];
  /**
   * Reads a session's `derived-from` entry for leads and workers (W218, leads.ts): tests pass a fake, so
   * none reads the user's transcripts under ~/.claude/projects (W218 review, F6).
   */
  readDerived?: LeadStoreOptions['readDerived'];
  /** W218 piece 2: the reads of workers' reports to their leads, for tests. */
  readReport?: LeadStoreOptions['readReport'];
  /** W267: told each lead notice's outcome, for tests. */
  onLeadNotice?: LeadNoticesOptions['onSent'];
  /** W267: how often the server looks at the snapshot for lead notices. */
  leadNoticeIntervalMs?: number;
}

export async function startServerWithInternals(
  options: ServerOptions,
  internals: ServerInternals = {},
): Promise<RunningServer> {
  const { indexer, token, webRoot } = options;
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) {
    throw new Error(`startServer: the token must be at least ${MIN_TOKEN_LENGTH} characters`);
  }

  // Authorizes HTTP API calls for clients that answered a challenge. One per
  // server process, so it dies with the process, and a page that reconnects
  // to a restarted server gets the new one from a fresh handshake.
  const apiKey = randomSecret();
  // The plugin's state hooks' own token (W264): new each start, written only to $PITWALL_HOME/hook-token.json
  // by the CLI (serverFile.ts), never logged, never sent to the page. It lets a hook ask for a poll, nothing else.
  const hookToken = internals.hookToken ?? randomSecret();
  const answerKey = internals.answerKey ?? randomSecret();
  let hookEvents: HookEventHandle | undefined;
  // The one-time codes that let a tab opened at a pitwall link get the token from a tab that has it (W175).
  const linkCodes = new LinkCodes();
  const peerCheck = internals.peerCheck ?? createPeerCheck();

  // Set once the server is listening. Until then, nothing is allowed.
  let port: number | undefined;
  // Also set once listening, because the CSP names the WebSocket origins with the real port.
  let headers: [string, string][] = [];
  let closing = false;

  // Messages to interactive sessions (W11, D8). Started on the first one, stopped on close().
  const relay = options.relay ?? createRelayManager();
  // What spawn and resume started lately, so attach can tell a session that's starting from one that crashed.
  const spawned = new RecentSpawns();
  // The ended sessions resume brought back lately, by session id, which the snapshot shows as ended until its next poll.
  const resumed = new RecentSpawns();
  // Stop, remove, resume, open in an editor and end session, running now: one limit for all five.
  const commandSlots = internals.actions?.slots ?? new CommandSlots(internals.actions?.maxConcurrentCommands ?? DEFAULT_MAX_CONCURRENT_COMMANDS);
  // Uploads for New session's first prompt (W79), which spawn looks up. Swept once listening.
  const attachments = new AttachmentStore({ ...internals.attachments, home: options.pitwallHome });
  // The model and effort for each kind of work (W119): the CLI's store, or pitwall's own defaults.
  const work = options.work ?? createWorkStore();
  // The context limits (W246): the CLI's store, or pitwall's own. The snapshot carries what applies.
  const contextLimits = options.contextLimits ?? createContextLimitStore();
  // Your open PRs (M4): the CLI's poller, or off. Started once listening, stopped on close(). With
  // Not for me (W188): each PR you dismissed carries `dismissed` until something new happens, in every
  // list the page, the supervisor and recaps read.
  const prDismissals = new PrDismissalStore(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const prs = withDismissals(options.prs ?? prsOff(), prDismissals);
  // Per-session recaps (M5, W110), or off. Started once listening, closed on close().
  const recaps = options.recaps;
  // With recaps, each session's recap, its title and Needs you's 'recap' reason, under W105's view.
  // What each session started with a work profile used, kept in pitwall's home, for its resume (W155),
  // each linked to its session id as a snapshot read through the views lists its short id. The same
  // view adds the context limits (W246) and subscribes to them, so a change in Preferences sends the
  // snapshot again; linking launches changes nothing and adds no subscription.
  const launches = new SessionLaunches(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const linked = createDecoratedView(indexer, {
    decorate: (snapshot) => {
      try {
        launches.link(snapshot);
      } catch {
        // Fails soft: a record not linked yet is still found by its short id.
      }
      // The header's run rate (W159): the page asks for it only when the snapshot says it's on.
      // The context limits (W246), for the badge, why_state and the supervisor's large-context list.
      return { ...snapshot, ...(options.usage?.planReads === true ? { planUsage: 'on' as const } : {}), contextLimits: contextLimits.limits() };
    },
    // A change in Preferences sends the snapshot again, so every tab's badge follows it.
    version: () => contextLimits.version(),
    subscribe: (listener) => contextLimits.subscribe(() => listener()),
  });
  const recapped = recaps === undefined ? undefined : createRecapView(linked, recaps);
  // Flags, "It doesn't need me" (W153): each flagged session's `flagged`, over recaps, since a 'recap' flag is for its recap.
  const flags = new FlagStore(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const flagged = createFlagView(recapped ?? linked, flags);
  // Snoozes (W154): each snoozed session's `snoozed`, and why one came back, over flags. Ended by time or a wake.
  // pitwall's own record of the leads it resumed with a notice (W269's review, L1): such a prompt isn't a turn you started.
  const leadResumes = options.leadResumes ?? new LeadResumes();
  const snoozes = new SnoozeStore({ prs, pitwallPrompt: (id, atMs) => leadResumes.inWindow(id, atMs), ...(options.pitwallHome === undefined ? {} : { home: options.pitwallHome }) });
  const snoozed = createSnoozeView(flagged, snoozes);
  // Session lineage (W167): each session's `lineage`, the ids of the session it continues and the one that continues it.
  const lineage = options.lineage ?? new LineageStore(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const lineaged = createLineageView(snoozed, lineage);
  // The hand-off mode (W217): the snapshot's, for all of pitwall, and each session's thread's, over lineage, so a /clear keeps its thread's choice.
  const handoffModes = options.handoffMode ?? new HandoffModeStore(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const handed = createHandoffModeView(lineaged, handoffModes, lineage);
  // Leads and workers (W218): each lead's `lead` and each worker's `workerOf`, ids only, over lineage, since a lead keeps its workers through its chain.
  const leads = new LeadStore({ lineage, ...(options.pitwallHome === undefined ? {} : { home: options.pitwallHome }), ...(internals.readDerived === undefined ? {} : { readDerived: internals.readDerived }), ...(internals.readReport === undefined ? {} : { readReport: internals.readReport }) });
  const led = createLeadsView(handed, leads);
  // Started and dismissed spin-off proposals (W212): each one's `settled`, from a click on any page or a session found with its name and folder.
  const spinOffs = options.spinOffs ?? new SpinOffStore({ ...(options.pitwallHome === undefined ? {} : { home: options.pitwallHome }), predecessorOf: (id) => lineage.linksOf(id).from });
  const spunOff = createSpinOffView(led, spinOffs);
  // The supervisor (M5, W113), or off. Started only when the page asks, stopped on close().
  const supervisor = options.supervisor;
  // With it, the snapshot carries its state, under W105's view.
  const supervised = supervisor === undefined ? undefined : createSupervisorView(spunOff, supervisor);
  // The snapshot clients get: each session's PR links cut to those matching a PR in the list (D14, W105).
  const snapshots = createSnapshotView(supervised ?? spunOff, prs);
  // The diagnostics log (W165): why each row is in Needs you, from the snapshot the page gets and the PR list, with no off switch.
  // Written every DIAGNOSTICS_INTERVAL_MS, and on a PR list change, flag and snooze, and only when a session's state changes.
  const diagnostics = options.diagnostics ?? new DiagnosticsLog(options.pitwallHome === undefined ? {} : { home: options.pitwallHome });
  const recorder = new NeedsYouRecorder(diagnostics);
  const record = () => {
    try {
      const snapshot = snapshots.latest();
      if (snapshot !== undefined) recorder.observe(snapshot, prs.latest());
    } catch {
      // Diagnostics never break the timer, a flag or a snooze.
    }
  };
  // Not a subscription to the snapshot, which would be one more listener on the index (its clients are its listeners); a timer at the index's
  // own pace, with the PR list, flags and snoozes telling it sooner.
  const recordTimer = setInterval(record, internals.diagnosticsIntervalMs ?? DIAGNOSTICS_INTERVAL_MS);
  recordTimer.unref();
  const offDiagnostics = [() => clearInterval(recordTimer), prs.subscribe(record), flags.subscribe(record), snoozes.subscribe(record)];
  // Lead notices (W267): a lead you marked hears when one of its workers starts, waits on you or finishes, through
  // the relay as flags' asks go, but not through recordedRelay: a notice is pitwall's own, so it doesn't count as
  // your message for the automatic continues (W217). A timer, as the diagnostics log's, not a subscription to the
  // index, whose listeners are its clients; snapshots.latest() is cached, so a look at an unchanged one is cheap.
  // W264's hooks make the index poll at once, so the lead hears within LEAD_NOTICE_INTERVAL_MS of the poll.
  const leadNoticeSetting = options.leadNotices ?? createLeadNoticeStore();
  // W269: a lead whose process has ended is resumed with its notice through the resume path below (`resumer`,
  // declared later; only called from a look, after it exists).
  const leadNotices = new LeadNotices({ relay, leads, setting: leadNoticeSetting, port: () => port, resume: { resume: (session, prompt, launch, how) => resumer.resume(session, prompt, launch, how) }, resumes: leadResumes, spawnedName: (shortId) => spawned.nameOf(shortId), onSent: (leadId, workers, outcome) => {
      // Ids, counts and the outcome only (diagnostics.ts), so a notice that didn't go can be found.
      diagnostics.leadNotice({ sessionId: leadId, workers, outcome });
      internals.onLeadNotice?.(leadId, workers, outcome);
    },
  });
  const noticeLook = () => leadNotices.observe(snapshots.latest());
  const noticeTimer = setInterval(noticeLook, internals.leadNoticeIntervalMs ?? LEAD_NOTICE_INTERVAL_MS);
  noticeTimer.unref();
  const offLeadNotices = [() => clearInterval(noticeTimer), leads.subscribe(noticeLook), leadNoticeSetting.subscribe((on) => leadNotices.settingChanged(on))];
  // Every session this pitwall started or resumed, for its run: only those resume with the defaults for sessions (W119's review).
  const started = new Set<string>();
  // New sessions, from the spawn route and the supervisor's spawn_session (W115): one set of limits.
  const actionOptions: ActionOptions = {
    token,
    spawned,
    resumed,
    work,
    started,
    launches,
    diagnostics,
    ...(attachments.folder === undefined ? {} : { attachmentsFolder: attachments.folder }),
    ...internals.actions,
    slots: commandSlots,
    attachments,
  };
  const spawner = internals.actions?.spawner ?? createSpawnRunner(actionOptions);
  // The attachments folder's trust notice (W198), read afresh on each upload until Claude Code's config
  // shows it trusted, then not again for this run: Claude Code has no step that takes trust back.
  const folderTrust = internals.folderTrust ?? readFolderTrust;
  let attachmentsTrusted = false;
  const attachmentsTrust = async (folder: string) => {
    if (attachmentsTrusted) return undefined;
    const notice = await untrustedAttachments(folder, async (each) => {
      const trust = await folderTrust(each);
      if (trust === 'trusted') attachmentsTrusted = true;
      return trust;
    });
    return notice;
  };
  // Resuming, from the Resume route and the supervisor's resume_session (W127): one set of checks and limits.
  const resumer = internals.actions?.resumer ?? createResumeRunner(indexer, { ...actionOptions, slots: commandSlots, limiter: spawner.limiter });
  // What the supervisor can do behind your click (W115): its approvals, checked against this snapshot.
  const supervisorActions: SupervisorActionSources | undefined =
    supervisor === undefined
      ? undefined
      : {
          snapshots,
          ownSessionIds: () => supervisor.ownSessionIds(),
          approvals: supervisor.approvals(),
          spawner,
          onSpawned: () => indexer.pollSoon(),
          resumer,
          // The recipient's fresh, unfiltered check (W120), as the relay's and resume's.
          agents: internals.actions?.agents ?? createAgentsSource(internals.actions?.claudeBin === undefined ? {} : { claudeBin: internals.actions.claudeBin }),
          // What a resume card says of its permission mode (W129, L1), behind the job-file adapter, failing soft.
          savedPermission: internals.savedPermission ?? ((shortId, sessionId) => readSavedPermission(shortId, sessionId)),
          // What a resume card says it resumes on, for a session started with a profile (W155): what the resumer reads.
          ...(actionOptions.launches === undefined ? {} : { launches: actionOptions.launches }),
          // The work profiles spawn_session and resume_session take, and the defaults each card resolves them with (W156).
          work,
        };
  // pitwall's MCP server, for the supervisor alone (W112, W115): read-only tools over what pitwall
  // already has, spawn_session, resume_session (W127), and approve, the permission prompt tool.
  const mcp =
    supervisor === undefined || supervisorActions === undefined
      ? undefined
      : {
          token: () => supervisor.mcpToken(),
          version: packageVersion(),
          tools: [
            ...createSupervisorTools({
              snapshots,
              conversation: (sessionId, before) => indexer.conversation(sessionId, before),
              // W241: what list_sessions' query and activeAt also read, from the index's memory.
              findText: (sessionId) => indexer.findText?.(sessionId),
              activeIn: (sessionId, fromMs, toMs) => indexer.activeIn?.(sessionId, fromMs, toMs),
              // W247: search_transcripts reads only the file the index found for a listed session.
              transcriptFile: (sessionId) => indexer.transcriptFile?.(sessionId),
              ...(recaps === undefined ? {} : { recaps }),
              prs,
              // session_lineage (W167): the chain of sessions around one.
              lineage,
              // pitwall_states (W178): docs/states.md.
              reference: () => readStatesDoc(),
              // get_usage (W160): the usage source's one report, through its reader's cache.
              ...(options.usage === undefined ? {} : { usage: options.usage }),
              ownSessionIds: () => supervisor.ownSessionIds(),
            }),
            createSpawnSessionTool(supervisorActions),
            createResumeSessionTool(supervisorActions),
            createApproveTool(supervisorActions),
          ],
        };
  // The names its recipient gate lets through to an approval, kept up with the list (W115).
  const offRecipients =
    supervisor === undefined
      ? undefined
      : (() => {
          const update = () => supervisor.setRecipients(recipientNames(snapshots.latest(), supervisor.ownSessionIds(), indexer.liveRows?.()));
          update();
          return snapshots.subscribe(update);
        })();
  // Clone and start (W107): its route, its sweep of what a killed pitwall left once listening, and on close() its running clone stopped.
  const clone = createCloneRoute(indexer, prs, internals.clone);
  // The directory list (W70), your open PRs, Refresh (M4) and Clone and start (W107), then the input routes: attachments
  // (W79), spawn, stop and remove (W12), resume (W66), the editors and open in an editor (W72), whose
  // detection starts here, end session (W90), which never ends the relay or the supervisor, the relay
  // (W11), recaps (W110), the supervisor's routes and its MCP server (W112, W113), then any a test adds.
  // Clear and continue (W168): types /clear and a hand-off's prompt into a job through its own attach PTY.
  const clearAndContinue = createClearAndContinue({
    spawnPty: internals.attach?.spawnPty ?? spawnPty,
    token,
    ...(internals.attach?.env === undefined ? {} : { env: internals.attach.env }),
    agents: internals.attach?.agents ?? createAgentsSource({ timeoutMs: REREAD_TIMEOUT_MS }),
    lineage,
    // W238: a job pinned to a worktree carries on in a new session where it started, with spawn's checks and limits.
    startInFolder: startInStartFolder({ spawner, roots: () => snapshots.latest()?.roots }),
    ...(internals.clearTimings === undefined ? {} : { timings: internals.clearTimings }),
  });
  // The automatic Clear and continue (W217 option A): on the server, so it works with no page open. It
  // reads the routes' snapshots and the mode through observed lineage only, and runs the click's runner.
  // Never a recap-quoted hand-off (the review's H1), so it takes no recap check.
  const autoContinue = new AutoContinue({
    snapshots,
    modes: handoffModes,
    lineage,
    runner: clearAndContinue,
    log: diagnostics,
    onLockStuck: (pid) => handoffModes.setAutoLockHeldBy(pid),
    ...(options.pitwallHome === undefined ? {} : { home: options.pitwallHome }),
    ...(internals.autoContinue ?? {}),
  });
  // The snapshot clients get: with each session's AutoContinueNote, for the cards and the toast.
  const continuedSnapshots = createAutoContinueView(snapshots, autoContinue);
  // The permission prompts the page can answer (W263), last: every other reader on the server, the
  // supervisor's tools and the diagnostics included, reads a view without their inputs.
  const permissionPrompts = createPermissionPrompts({ indexer, ...internals.permissionPrompts });
  const clientSnapshots = createPermissionView(continuedSnapshots, permissionPrompts);
  // The relay, for the page's messages and a flag's: a message it sends starts the session's count of
  // automatic continues in a row again, as the server recorded it, not as the transcript names a sender (L3).
  const recordedRelay: Pick<typeof relay, 'send'> = {
    send: async (target, text) => {
      const outcome = await relay.send(target, text);
      if (outcome.status === 'delivered') autoContinue.relayed(target.sessionId);
      return outcome;
    },
  };
  const reads = createReadLimit(MAX_CONVERSATION_READS);
  // A lead's name in a worker's paragraph must be no other live session's (W218 piece 2, the review's F4):
  // every row of the last listing with a pid but the relay's, as the relay's name check reads it (the fix check's N3).
  const liveNames = (): LiveNames => ({ rows: indexer.liveRows?.(), isOwn: (row) => relay.isRelay(row) });
  const routes = (app: Hono) => {
    registerDirectories(app, indexer, internals.directories);
    registerPrs(app, prs);
    registerPrDismissals(app, { prs, store: prDismissals });
    clone.register(app);
    registerAttachments(app, attachments, attachmentsTrust);
    registerActions(app, indexer, { ...actionOptions, spawner, resumer, workerBrief: actionOptions.workerBrief ?? ((leadId) => leadBrief(leads, snapshots.latest(), leadId, liveNames())), leadStarted: actionOptions.leadStarted ?? ((shortId) => leads.expectLead(shortId)) });
    registerEditors(app, indexer, { token, ...(options.defaultEditor === undefined ? {} : { defaultEditor: options.defaultEditor }), ...internals.editors, slots: commandSlots });
    registerEndSession(app, indexer, {
      isRelay: (row) => relay.isRelay(row) || recaps?.isOwn(row) === true,
      isSupervisor: (row) => supervisor?.isOwn(row) === true,
      isOwnProcess: (row) => options.usage?.isOwn(row) === true,
      ...internals.end,
      slots: commandSlots,
    });
    registerRelay(app, indexer, recordedRelay, {
      workerText:
        internals.relayWorkerText ??
        ((id) => {
          const brief = workerBrief(leads, snapshots.latest(), id, liveNames());
          return brief.ok ? brief.text : undefined;
        }),
      leadOf: (id) => leads.reportTarget(id),
    });
    registerRecaps(app, indexer, recaps);
    registerFlags(app, { snapshots: flagged, store: flags, relay: recordedRelay, recaps });
    registerSnoozes(app, { snapshots: snoozed, store: snoozes });
    registerLeads(app, { snapshots, store: leads, spawned, live: liveNames });
    registerSpinOffs(app, { snapshots, conversation: (id, before) => indexer.conversation(id, before), reads });
    registerSpinOffSettle(app, { snapshots, store: spinOffs });
    registerClearAndContinue(app, { snapshots, runner: clearAndContinue, spawned, lineage, spinOffs, onClick: (id) => autoContinue.clicked(id), ...(recaps === undefined ? {} : { recapHandoff: (session) => recaps.handoffOf(session) }) });
    registerSupervisor(app, supervisor, supervisorActions);
    registerMcp(app, mcp);
    hookEvents = registerHookEvents(app, { token: hookToken, indexer, notices: (id) => leadNotices.takeForPrompt(id), ...internals.hookEvents });
    registerPermissionPrompts(app, { hookToken, answerKey, indexer, prompts: permissionPrompts });
    registerUsage(app, options.usage);
    registerContextLimits(app, contextLimits);
    registerLeadNotices(app, leadNoticeSetting);
    registerHandoffMode(app, {
      store: handoffModes,
      lineage,
      isListed: (id) => snapshots.latest()?.groups.some((group) => group.sessions.some((session) => session.sessionId === id)) ?? false,
    });
    registerWork(app, work, async (dir) => {
      const checked = await checkDirectory(dir, indexer.latest()?.roots ?? []);
      return checked.ok ? checked.path : undefined;
    });
    internals.routes?.(app);
  };
  const app = createApp({ snapshots: clientSnapshots, indexer, token, apiKey, linkCodes, peerCheck, webRoot, port: () => port ?? -1, routes, reads, ...(supervisor === undefined ? {} : { supervisor }) });
  const honoListener = getRequestListener(app.fetch);

  const server = createServer((req, res) => {
    for (const [name, value] of headers) res.setHeader(name, value);
    const status = gateStatus(req, port);
    if (status !== undefined) {
      res.writeHead(status, { 'Content-Length': 0 }).end();
      return;
    }
    void honoListener(req, res);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES, perMessageDeflate: false });
  const authTimeoutMs = internals.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  // Connections still in the handshake, on /ws, /attach and /trust together. Extras close with 1013.
  const slots = new HandshakeSlots();
  // The CLI's hook, which deletes the launch file. It must never break a handshake.
  const onAuthenticated = () => {
    try {
      options.onAuthenticated?.();
    } catch {
      // Ignored, as ServerOptions says.
    }
  };
  const attach = createAttachServer({
    indexer,
    token,
    origin: () => serverOrigin(port ?? -1),
    authTimeoutMs,
    spawnPty,
    onAuthenticated,
    spawned,
    resumed,
    slots,
    ...internals.attach,
  });
  // The trust terminal (W214): its pids go to the CLI's OwnPids, so the index hides its `claude`.
  const trust = createTrustServer({
    indexer,
    token,
    origin: () => serverOrigin(port ?? -1),
    authTimeoutMs,
    spawnPty,
    onAuthenticated,
    slots,
    own: options.trustPids ?? new OwnPids(),
    ...internals.trust,
  });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    if (closing) return rejectUpgrade(socket, 503);
    const status = gateStatus(req, port);
    if (status !== undefined) return rejectUpgrade(socket, status);
    const path = req.url?.split('?')[0];
    if (path !== WS_PATH && path !== ATTACH_PATH && path !== TRUST_PATH) return rejectUpgrade(socket, 404);
    // Browsers always send Origin on a WebSocket upgrade, so a missing one is refused.
    if (!isAllowedOrigin(req.headers.origin, port!)) return rejectUpgrade(socket, 403);
    if (path === ATTACH_PATH) return attach.handleUpgrade(req, socket, head);
    if (path === TRUST_PATH) return trust.handleUpgrade(req, socket, head);
    wss.handleUpgrade(req, socket, head, (ws) =>
      handleClient(ws, { indexer: clientSnapshots, token, origin: serverOrigin(port!), apiKey, authTimeoutMs, onAuthenticated, slots, prs, linkCodes }),
    );
  });

  const requested = options.port ?? internals.defaultPort ?? DEFAULT_PORT;
  try {
    port = await listen(server, requested);
  } catch (error) {
    if (!isAddressInUse(error)) throw error;
    if (options.port !== undefined) throw new PortInUseError(requested, { cause: error });
    port = await listen(server, 0);
  }
  headers = Object.entries(securityHeaders(port));
  // At startup, for anything an earlier run left, then on a timer.
  attachments.start();
  // Said once, before a session with an attachment fails on it (W198): the notice in New session says it again on each upload.
  const attachmentsFolder = attachments.folder;
  if (attachmentsFolder !== undefined) {
    void attachmentsTrust(attachmentsFolder).then((notice) => {
      if (notice === undefined) return;
      console.warn(
        `pitwall: Claude Code doesn't trust ${notice.folder}, so a new session with an attachment would fail. ${notice.repo !== undefined ? `It's inside the git repository ${notice.repo}, so Claude Code's trust prompt there would trust that whole repository: pitwall gives no command for it. Set PITWALL_HOME outside a repository, or trust the repository yourself if you mean to.` : `Once, ${notice.hint === undefined ? 'start claude in that folder' : `run \`${notice.hint}\``} and accept its trust prompt.`}`,
      );
    });
  }
  // The first fetch of your open PRs, now that there's a server to show them.
  prs.start();
  // Recaps from the index's snapshots, now that there's a server to show them, and from the PR list,
  // for a finished session that owns a PR that needs you (W128).
  recaps?.start(indexer, prs);
  // The supervisor's MCP config names this server's MCP URL, now that its port is known. Nothing starts yet.
  supervisor?.bind({ mcpUrl: `http://${LOOPBACK_HOST}:${port}${MCP_PATH}` });
  clone.start();
  // The automatic Clear and continue looks at the snapshots on a timer once there's a server (W217 option A).
  autoContinue.start();

  let closed: Promise<void> | undefined;
  return {
    url: `http://${LOOPBACK_HOST}:${port}`,
    port,
    hookToken,
    answerKey,
    close() {
      // The held prompts first, while their hooks can still be told to leave them to the terminal (W263).
      permissionPrompts.close();
      // The supervisor's drafts denied first, while their calls can still be answered (W115).
      supervisor?.approvals().cancelAll("pitwall is closing, so this wasn't sent.");
      offRecipients?.();
      // No more fetches, and no more 'prs' messages to clients that are closing.
      for (const off of offDiagnostics) off();
      for (const off of offLeadNotices) off();
      prs.stop();
      autoContinue.close();
      hookEvents?.close();
      clientSnapshots.stop();
      continuedSnapshots.stop();
      snapshots.stop();
      supervised?.stop();
      led.stop();
      leads.close();
      snoozed.stop();
      snoozes.close();
      flagged.stop();
      recapped?.stop();
      linked.stop();
      closed ??= Promise.all([
        closeAll(server, wss, () => {
          closing = true;
        }),
        attach.close(),
        // The trust terminal's socket closed with 1001 and its `claude` ended (W214).
        trust.close(),
        // A Clear and continue in flight types nothing further and kills its PTY (W168).
        clearAndContinue.close(),
        relay.close(),
        // gh and git run in a session of their own, so nothing else stops them: SIGTERM, then the temp folder removed.
        clone.close(),
        attachments.close(),
        recaps?.close(),
        // Its stdin closed, then SIGTERM and SIGKILL if it lingers; its MCP config removed.
        supervisor?.close(),
        // The Usage view's `/usage` call, if one is running (W158).
        options.usage?.close(),
      ]).then(() => undefined);
      return closed;
    },
  };
}

/** The status to refuse a request or upgrade with before routing, or undefined to let it through. */
function gateStatus(req: IncomingMessage, port: number | undefined): number | undefined {
  if (port === undefined) return 503;
  if (!isAllowedHost(req.headers.host, port)) return 403;
  // Origin-form only (`/path`), so Host is always the authority that was checked.
  // Browsers never send absolute-form request targets to a server that isn't a proxy.
  if (!req.url?.startsWith('/')) return 400;
  return undefined;
}

/** The one limit on transcript reads (MAX_CONVERSATION_READS), shared by every route that reads one. */
export interface ReadLimit {
  full(): boolean;
  take(): void;
  release(): void;
}

function createReadLimit(max: number): ReadLimit {
  let busy = 0;
  return { full: () => busy >= max, take: () => void (busy += 1), release: () => void (busy -= 1) };
}

interface AppContext {
  /** What GET SNAPSHOT_PATH answers: the index's snapshot with only the links to open PRs (snapshotLinks.ts). */
  snapshots: SnapshotView;
  indexer: Indexer;
  token: string;
  apiKey: string;
  linkCodes: LinkCodes;
  peerCheck: PeerCheck;
  webRoot: string;
  port(): number;
  routes: ServerInternals['routes'];
  /** Transcript reads being made now: the conversation's pages, sub-agents' and the spin-off check's (W209), under MAX_CONVERSATION_READS. */
  reads: ReadLimit;
  /** The supervisor, for its conversation's pages (W113). Absent with --no-supervisor. */
  supervisor?: Pick<Supervisor, 'conversation'>;
}

function createApp({ snapshots, indexer, token, apiKey, linkCodes, peerCheck, webRoot, port, routes, supervisor, reads }: AppContext): Hono {
  const app = new Hono();

  app.use('/api/*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isAllowedOrigin(origin, port())) return c.body(null, 403);
    const presented = bearerToken(c.req.header('authorization'));
    const credential = presented === undefined ? undefined : identifyCredential(presented, apiKey, token);
    if (credential === undefined) return c.body(null, 401);
    // Anything that can change state needs the apiKey, which only a page that
    // answered a challenge holds, and must come from this server's own page.
    // Browsers send Origin on every such request. 403, not 401: the web UI
    // takes a 401 to mean its apiKey is stale and reconnects.
    if (isStateChanging(c.req.method) && (credential !== 'apiKey' || origin === undefined)) return c.body(null, 403);
    await next();
  });

  app.get(SNAPSHOT_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    const snapshot = snapshots.latest();
    if (!snapshot) return c.body(null, 503);
    return c.json(snapshot);
  });

  /**
   * A page of a transcript, for the session's conversation and a sub-agent's (W76) alike: the
   * cursor is checked before the index sees it, the shared limit applies, and a cursor the index
   * can't use is 400, or 410 when it's stale.
   */
  async function pageOf(c: Context, read: (before: string | undefined) => Promise<ConversationPage | undefined>): Promise<Response> {
    const cursors = c.req.queries('before');
    if (cursors !== undefined && cursors.length !== 1) return c.body(null, 400);
    const before = cursors?.[0];
    if (before !== undefined && !isWellFormedCursor(before)) return c.body(null, 400);
    if (reads.full()) {
      c.header('Retry-After', '1');
      return c.body(null, 429);
    }
    reads.take();
    let page;
    try {
      page = await read(before);
    } catch (error) {
      if (error instanceof ConversationCursorError) {
        return c.body(null, error.reason === 'stale' ? STALE_CURSOR_STATUS : 400);
      }
      throw error;
    } finally {
      reads.release();
    }
    if (!page) return c.body(null, 404);
    return c.json(page);
  }

  // Read from the transcript, a page at a time and at most about 8 MiB per
  // page, only for sessions in the latest snapshot. The guard checks the id
  // first, and the cursor is checked before the index sees it.
  app.get(CONVERSATION_ROUTE, async (c) => {
    c.header('Cache-Control', 'no-store');
    const lookup = resolveSession(indexer, c.req.param('sessionId'));
    if (!lookup.ok) return c.body(null, lookup.status);
    return pageOf(c, (before) => indexer.conversation(lookup.session.sessionId, before));
  });

  // A listed session's sub-agents (W76), from its folder and its transcripts. Under the same limit
  // as the pages, since it can read what's new in every sub-agent's transcript.
  app.get(SUBAGENTS_ROUTE, async (c) => {
    c.header('Cache-Control', 'no-store');
    const lookup = resolveSession(indexer, c.req.param('sessionId'));
    if (!lookup.ok) return c.body(null, lookup.status);
    if (reads.full()) {
      c.header('Retry-After', '1');
      return c.body(null, 429);
    }
    reads.take();
    try {
      const list = await indexer.subagents(lookup.session.sessionId);
      return list === undefined ? c.body(null, 404) : c.json(list);
    } finally {
      reads.release();
    }
  });

  // One of a listed session's sub-agents' own transcript, paged as the session's is (W76). The
  // agent id is checked before the index sees it, and the index finds its file only by listing
  // the session's folder, never by building a path from the id.
  app.get(SUBAGENT_CONVERSATION_ROUTE, async (c) => {
    c.header('Cache-Control', 'no-store');
    const lookup = resolveSession(indexer, c.req.param('sessionId'));
    if (!lookup.ok) return c.body(null, lookup.status);
    const agentId = c.req.param('agentId');
    if (agentId === undefined || !isSafeAgentId(agentId)) return c.body(null, 404);
    return pageOf(c, (before) => indexer.subagentConversation(lookup.session.sessionId, agentId, before));
  });

  // The supervisor's own conversation (W113), from its transcript, which the index never lists, paged
  // and limited as a session's is. 404 before it has one, and with --no-supervisor.
  app.get(SUPERVISOR_CONVERSATION_ROUTE, async (c) => {
    c.header('Cache-Control', 'no-store');
    if (supervisor === undefined) return c.body(null, 404);
    return pageOf(c, (before) => supervisor.conversation(before));
  });

  routes?.(app);

  app.all('/api/*', (c) => c.body(null, 404));

  // A plain request to a WebSocket path, without an upgrade.
  app.all(WS_PATH, (c) => c.body(null, 426));
  app.all(ATTACH_PATH, (c) => c.body(null, 426));
  app.all(TRUST_PATH, (c) => c.body(null, 426));

  // Loaded by the "still building" page so it reloads itself, keeping the URL
  // and its #token fragment. Served from here because webRoot doesn't exist yet.
  app.get(BUILDING_SCRIPT_PATH, (c) => {
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    c.header('Cache-Control', 'no-store');
    return c.body(BUILDING_SCRIPT);
  });

  app.get('*', async (c) => {
    const result = await resolveStaticFile(webRoot, new URL(c.req.url).pathname);
    switch (result.kind) {
      case 'file':
        c.header('Content-Type', result.contentType);
        if (result.isIndex) c.header('Cache-Control', 'no-store');
        // A page loaded by a navigation is given a link code (W175), and no other request is.
        if (result.isIndex && c.req.method === 'GET' && isDocumentNavigation((name) => c.req.header(name))) {
          const html = result.body.toString('utf8');
          // And only when the client process is this server's own user's (W175's F2): any failure is no code.
          if (hasLinkTag(html) && (await peerCheck(((c.env as { incoming?: IncomingMessage } | undefined)?.incoming?.socket) ?? {}))) {
            return c.body(withLinkCode(html, linkCodes.issue()));
          }
        }
        return c.body(new Uint8Array(result.body));
      case 'building':
        c.header('Cache-Control', 'no-store');
        c.header('Retry-After', '1');
        return c.html(BUILDING_PAGE, 503);
      case 'not-found':
        return c.body(null, 404);
    }
  });

  app.all('*', (c) => c.body(null, 405));

  app.onError((error, c) => {
    console.error('pitwall: request failed:', error);
    return c.body(null, 500);
  });

  return app;
}

function rejectUpgrade(socket: Duplex, status: number): void {
  socket.once('finish', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ port, host: LOOPBACK_HOST });
  });
}

function isAddressInUse(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'EADDRINUSE';
}

async function closeAll(server: Server, wss: WebSocketServer, markClosing: () => void): Promise<void> {
  markClosing();
  const clients = [...wss.clients];
  for (const ws of clients) ws.close(1001);
  await settleWithin(clients.map(closedPromise), CLOSE_GRACE_MS);
  for (const ws of clients) if (ws.readyState !== ws.CLOSED) ws.terminate();
  wss.close();

  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

function closedPromise(ws: WebSocket): Promise<void> {
  if (ws.readyState === ws.CLOSED) return Promise.resolve();
  return new Promise((resolve) => ws.once('close', () => resolve()));
}

async function settleWithin(promises: Promise<void>[], ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.all(promises),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}
