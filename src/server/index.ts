import type { Indexer } from '../index/index.js';
import type { PrSource } from '../prs/index.js';
import type { RecapEngine } from '../recaps/engine.js';
import type { Supervisor } from '../supervisor/supervisor.js';
import type { UsageSource } from '../usage/service.js';
import type { DiagnosticsLog } from './diagnostics.js';
import type { LineageStore } from './lineage.js';
import type { SpinOffStore } from './spinOffs.js';
import type { OwnPids } from './trust.js';
import type { RelayManager } from './relay.js';
import { startServerWithInternals } from './server.js';
import type { WorkStore } from './work.js';
import type { ContextLimitStore } from './contextLimits.js';
import type { LeadNoticeStore } from './leadNotices.js';
import type { LeadResumes } from './leadResumes.js';
import type { HandoffModeStore } from './handoffMode.js';

export { DEFAULT_PORT, PortInUseError } from './server.js';
export { createRelayManager, type RelayManager } from './relay.js';

export interface ServerOptions {
  indexer: Indexer;
  /** Default 4517. 0 picks a free port. The host is always 127.0.0.1 and is not configurable. */
  port?: number;
  /** Per-run secret, required on API and WebSocket requests. */
  token: string;
  /** The config file's `editor` (W211): the editor a file link opens in when none was chosen before. */
  defaultEditor?: 'vscode' | 'cursor';
  /** Directory of the built web UI. */
  webRoot: string;
  /**
   * The relay for messaging interactive sessions (W11, D8). The CLI makes it,
   * so the indexer can hide the relay's own session. Default: a new one. The
   * server stops it on close().
   */
  relay?: RelayManager;
  /**
   * Called each time a WebSocket client, on WS_PATH or ATTACH_PATH, answers
   * its challenge with a valid proof. The CLI deletes a per-run token's launch
   * file at the first. A hook that throws is ignored.
   */
  onAuthenticated?: () => void;
  /**
   * pitwall's own folder, `$PITWALL_HOME` or `~/.pitwall`, which the CLI
   * passes (pitwallHome()). Uploads for New session's first prompt (W79) are
   * kept in its `attachments` folder, which is swept at startup and every 10
   * minutes. Without it, ATTACHMENTS_PATH answers 503, spawn knows no
   * attachment ids, and nothing on disk is touched, so a test never reaches
   * the real ~/.pitwall.
   */
  pitwallHome?: string;
  /**
   * The diagnostics log (W165), which the CLI also gives the PR poller. Without one, the server makes
   * its own in `pitwallHome`, and without that, nothing is written.
   */
  diagnostics?: DiagnosticsLog;
  /**
   * The lineage store (W167), which the CLI also gives the indexer's listing hook. Without one, the
   * server makes its own in `pitwallHome`, and without that, links are held in memory only.
   */
  lineage?: LineageStore;
  /** The started and dismissed spin-off proposals (W212), which the CLI also gives the recap engine. Without one, the server makes its own. */
  spinOffs?: SpinOffStore;
  /**
   * The trust terminal's pids (W214, trust.ts), which the CLI also gives the indexer's exclude
   * (isPitwallOwn), so the trust terminal's `claude` never shows in the list. Without one, the server
   * makes its own, and the index doesn't hide its row.
   */
  trustPids?: OwnPids;
  /**
   * Your open pull requests (M4): the poller the CLI makes with createPrPoller(), which the
   * server starts once it's listening and stops on close(). Without it, pull requests are off, as
   * with `--no-prs`: GET PRS_PATH answers the 'off' list, Refresh answers 409, and nothing runs
   * gh, so a test never reaches GitHub.
   */
  prs?: PrSource;
  /**
   * Per-session recaps (M5, W110): the engine the CLI makes with createRecapEngine(), so the indexer
   * can hide its calls and hand it what it read. The server starts it once it's listening, composes
   * its view of the snapshot under W105's, serves recapPath() and recapRefreshPath(), and closes it on
   * close(). Without it, recaps are off, as with `--no-recaps`: no snapshot has `recap` or `recaps`,
   * GET recapPath() answers 404, Refresh answers 409, and nothing runs a recap call, so a test never
   * reaches the model.
   */
  recaps?: RecapEngine;
  /**
   * The supervisor (M5, W113): the one the CLI makes with createSupervisor(), so the indexer can
   * hide it. The server gives it its MCP server's URL once listening, composes its state into the
   * snapshot, serves its routes and pitwall's MCP server (W112), and closes it on close(). It starts
   * only when the page asks. Without it, the supervisor is off, as with `--no-supervisor`: no
   * snapshot has `supervisor`, its routes answer 409 or 404, the MCP route 404, and nothing runs it,
   * so a test never reaches the model.
   */
  supervisor?: Supervisor;
  /**
   * The model and effort for each kind of work (W119): the config file's defaults and the app's
   * overrides, for this run. The CLI makes it, so the relay, recaps and the supervisor read the same
   * one. Default: a new one with no config, which is pitwall's own defaults.
   */
  work?: WorkStore;
  /**
   * The context limits (W246): the config file's and the app's overrides, for this run. The CLI makes
   * it, so the server file the plugin's hooks read follows it. Default: a new one with pitwall's own.
   */
  contextLimits?: ContextLimitStore;
  /** The hand-off mode (W217): the config file's and the app's, and each thread's. Default: a new one on pitwallHome. */
  handoffMode?: HandoffModeStore;
  /** Lead notices (W267): the config file's `leadNotices` and the app's override. Default: on. */
  leadNotices?: LeadNoticeStore;
  /** pitwall's record of the leads it resumed with a notice (W269's review, L1), shared with the recaps. Default: the server's own. */
  leadResumes?: LeadResumes;
  /**
   * The Usage view's source (W158): the one the CLI makes with createUsageSource(), so the indexer can
   * hide its `/usage` call. The server serves USAGE_PATH from it, End session refuses its call, and
   * close() stops a call in flight. Without it, USAGE_PATH answers 404 and nothing runs `claude` or
   * reads a transcript for it, so a test never does.
   */
  usage?: UsageSource;
}

export interface RunningServer {
  url: string;
  port: number;
  /**
   * This run's hook token (W264), for the CLI to write to `$PITWALL_HOME/hook-token.json` (serverFile.ts) and
   * nowhere else: never logged, never sent to the page. It is taken only by POST /hooks/event (hookEvents.ts).
   */
  hookToken: string;
  /** This run's answer key (W263), for the same file: it signs an answer to a permission prompt. */
  answerKey: string;
  close(): Promise<void>;
}

/**
 * Serves the index on 127.0.0.1. With no port, tries 4517 and falls back to a
 * free port if it's busy; an explicit port that's busy rejects with
 * PortInUseError. `url` is `http://127.0.0.1:<port>`, the real port.
 * close() closes WebSocket clients and the HTTP server, but not the indexer.
 */
export function startServer(options: ServerOptions): Promise<RunningServer> {
  return startServerWithInternals(options);
}
