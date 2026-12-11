// The context limits (W246): the tokens of context at which a session is told to hand off, and a
// sub-agent to finish and report. pitwall's own default, CONTEXT_LIMIT_DEFAULT; the config file's
// `contextLimits` (D24); and the app's overrides from Preferences, which the server keeps for its run,
// as W119's models and effort are.
//
//   "contextLimits": { "handoff": 400000, "subagents": 400000, "supervisor": 100000 }
//
// `supervisor` (W179) is the supervisor's own conversation's: the server reads it at each message you
// send it (src/supervisor/supervisor.ts), and it isn't written to the server file.
//
//   GET  CONTEXT_LIMITS_PATH   ContextLimitSettings: each layer, and what applies
//   POST CONTEXT_LIMITS_PATH   a ContextLimitUpdate, the whole set of overrides; answers ContextLimitSettings, or 400 { error }
//
// Both are under /api/*, so the server's checks come first (server.ts): Host, then Origin, then the
// token or the apiKey, and for POST, the apiKey and an Origin. The overrides are never written to the
// config file (D24: a Save to config file is a follow-up) and never kept in the browser.
//
// Where the numbers go: the snapshot's `contextLimits`, for the badge and the supervisor's tools, and
// the server file (serverFile.ts), for the plugin's hooks, which read it as untrusted and fall back to
// the default for a value out of range. A session's PITWALL_HANDOFF_THRESHOLD and
// PITWALL_SUBAGENT_THRESHOLD still beat it in the hooks.
import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  CONTEXT_LIMIT_KINDS,
  CONTEXT_LIMIT_MAX,
  CONTEXT_LIMIT_MIN,
  CONTEXT_LIMITS_DEFAULT,
  CONTEXT_LIMITS_PATH,
  isContextLimit,
  type ContextLimits,
  type ContextLimitSettings,
} from '../shared/protocol.js';

/** The words for a bad limit, after its key. Never the value itself (D24). */
export const CONTEXT_LIMIT_PROBLEM = `must be a whole number of tokens from ${CONTEXT_LIMIT_MIN.toLocaleString('en-US')} to ${CONTEXT_LIMIT_MAX.toLocaleString('en-US')}, such as 400000`;

/**
 * Checks a `contextLimits` object, from the config file or the app: `handoff` and `subagents`, each
 * optional, each isContextLimit(). `fail` throws, naming the key; `unknown` notes a key it doesn't know.
 */
export function parseContextLimits(
  value: unknown,
  key: string,
  fail: (key: string, message: string) => never,
  unknown: (key: string) => void,
): Partial<ContextLimits> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail(key, 'must be an object, such as { "handoff": 400000, "subagents": 400000, "supervisor": 100000 }');
  const given = value as Record<string, unknown>;
  const result: Partial<ContextLimits> = {};
  for (const name of Object.keys(given)) {
    if (!(CONTEXT_LIMIT_KINDS as readonly string[]).includes(name)) {
      unknown(`${key}.${name}`);
      continue;
    }
    const limit = given[name];
    if (!isContextLimit(limit)) return fail(`${key}.${name}`, CONTEXT_LIMIT_PROBLEM);
    result[name as keyof ContextLimits] = limit;
  }
  return result;
}

/** The overrides, and what applies, for this run. */
export interface ContextLimitStore {
  /** What applies now: the override, else the config file's, else pitwall's own, limit by limit. */
  limits(): ContextLimits;
  settings(): ContextLimitSettings;
  /** Replaces the overrides with `body`'s, a ContextLimitUpdate, once it passes every check. */
  update(body: unknown): { ok: true; settings: ContextLimitSettings } | { ok: false; error: string };
  /** Calls `listener` after each update that changes what applies. Returns the unsubscribe. */
  subscribe(listener: (limits: ContextLimits) => void): () => void;
  /** Goes up by one on each change, for the snapshot's decorated view. */
  version(): number;
}

export interface ContextLimitStoreOptions {
  /** The config file's `contextLimits`, checked (LoadedConfig.contextLimits). */
  config?: Partial<ContextLimits>;
  /** The config file's path, when one was read. */
  configFile?: string;
}

export function createContextLimitStore(options: ContextLimitStoreOptions = {}): ContextLimitStore {
  const config = { ...options.config };
  let overrides: Partial<ContextLimits> = {};
  let version = 0;
  const listeners = new Set<(limits: ContextLimits) => void>();
  const limits = (): ContextLimits => ({
    handoff: overrides.handoff ?? config.handoff ?? CONTEXT_LIMITS_DEFAULT.handoff,
    subagents: overrides.subagents ?? config.subagents ?? CONTEXT_LIMITS_DEFAULT.subagents,
    supervisor: overrides.supervisor ?? config.supervisor ?? CONTEXT_LIMITS_DEFAULT.supervisor,
  });
  const settings = (): ContextLimitSettings => ({
    builtIn: { ...CONTEXT_LIMITS_DEFAULT },
    config: { ...config },
    overrides: { ...overrides },
    effective: limits(),
    ...(options.configFile === undefined ? {} : { configFile: options.configFile }),
  });
  return {
    limits,
    settings,
    update(body) {
      if (typeof body !== 'object' || body === null || Array.isArray(body) || !Object.hasOwn(body, 'overrides')) {
        return { ok: false, error: 'The body must be { "overrides": { ... } }.' };
      }
      class Refused extends Error {}
      const fail = (key: string, message: string): never => {
        throw new Refused(`${JSON.stringify(key)} ${message}.`);
      };
      let next: Partial<ContextLimits>;
      try {
        next = parseContextLimits((body as { overrides: unknown }).overrides, 'overrides', fail, (key) => fail(key, "isn't a setting pitwall knows"));
      } catch (error) {
        if (error instanceof Refused) return { ok: false, error: error.message };
        throw error;
      }
      const before = limits();
      overrides = next;
      const after = limits();
      if (CONTEXT_LIMIT_KINDS.some((kind) => before[kind] !== after[kind])) {
        version += 1;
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
    version: () => version,
  };
}

/** The longest POST body: two numbers fit in well under 1 KiB. */
const MAX_BODY_BYTES = 1024;

/** GET and POST CONTEXT_LIMITS_PATH. Call it after the /api/* checks, as ServerInternals.routes does. */
export function registerContextLimits(app: Hono, store: ContextLimitStore): void {
  app.get(CONTEXT_LIMITS_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(store.settings());
  });
  app.post(
    CONTEXT_LIMITS_PATH,
    bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'The request is too large.' }, 413) }),
    async (c) => {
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
    },
  );
}
