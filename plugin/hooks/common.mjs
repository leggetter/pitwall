// @ts-check
// What the pitwall plugin's context hooks share (W197): handoffNudge.mjs (a session's own context),
// subagentGuard.mjs (a message to a finished sub-agent) and subagentNudge.mjs (a sub-agent's context).
//
// Every hook here runs in each session on the machine, so each fails soft and quiet: a problem means
// no output and exit 0, never a blocked tool call. What they read, all as untrusted:
//
// - the hook's own input on stdin, at most INPUT_MAX_BYTES;
// - `$PITWALL_HOME/server.json` or `~/.pitwall/server.json`, through sessionNote.mjs' checks (pitwallRunning());
// - the tail of a transcript or a sub-agent's transcript, `agent-<id>.jsonl`: opened with O_NOFOLLOW and
//   O_NONBLOCK, a regular file of this user's, read through the end only, in at most three steps;
// - a sub-agent's `agent-<id>.meta.json`, the same way, at most META_MAX_BYTES;
// - the nudge state: one small file per session or sub-agent under os.tmpdir(), a folder that has to be a
//   real folder of this user's;
// - for the hooks that post to pitwall: `hook-token.json` beside server.json, a 0600 file of this user's
//   naming the server file's URL. Nothing else is read. The hooks write nothing but the nudge state, and the
//   only requests are sessionEvent.mjs' POST to /hooks/event (W264), leadNotices.mjs' to /hooks/notices
//   (W269) and permissionPrompt.mjs' to /hooks/permission (W263).
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTEXT_LIMIT_DEFAULT, envLimit, homeOf, isAlive, listening, readServer } from './sessionNote.mjs';

/**
 * pitwall's own tokens of context at which a session, or a sub-agent, is told to wrap up; twice it is the
 * second level. The running pitwall's setting (W246), from its server file, replaces it.
 */
export const THRESHOLD = CONTEXT_LIMIT_DEFAULT;

/** The most hook input read, and how long to wait for it. A PostToolUse input carries the tool's result. */
export const INPUT_MAX_BYTES = 8 * 1024 * 1024;
export const INPUT_TIMEOUT_MS = 2000;

/** The most a sub-agent's `meta.json` may hold; Claude Code's own are a few hundred bytes. */
export const META_MAX_BYTES = 64 * 1024;

/**
 * How much of a transcript's end is read: a little first, then more while no usage is found.
 * Each call writes request lines of a MB or more after the last usage (spike 012), so the tail
 * has to be able to reach past a few of them.
 */
export const TAIL_BYTES = [256 * 1024, 4 * 1024 * 1024, 32 * 1024 * 1024];

/** Claude Code's session ids are UUIDs; anything else is refused before it names a file. */
export const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;
/** A sub-agent's id: letters and digits only, as src/index/subagents.ts has it. */
export const AGENT_ID = /^[A-Za-z0-9]{1,64}$/;

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

/**
 * The threshold: `env[name]` when it's a positive whole number (for tests, and for a person who wants
 * another), else `setting`, the running pitwall's limit from its server file (W246), already checked
 * (sessionNote.mjs' limitOf()), else THRESHOLD.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {number} [setting]
 */
export function thresholdOf(env, name, setting = THRESHOLD) {
  return envLimit(env, name) ?? setting;
}

/**
 * The highest level the context has reached: 0 under the threshold, 1 past it, 2 past twice it.
 * @param {number} context
 * @param {number} threshold
 */
export const levelOf = (context, threshold) => (context >= 2 * threshold ? 2 : context >= threshold ? 1 : 0);

/** @param {number} n */
export const kilo = (n) => `${Math.round(n / 1000)}K`;

/**
 * The running pitwall's server file for this environment, with its context limits (W246), while the
 * file is fresh and trusted, its process lives and its port accepts a connection (sessionNote.mjs'
 * checks). Undefined otherwise, and when `wanted` says the file's limits leave nothing to do, before
 * any connection to its port.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean, listening?: (port: number) => Promise<boolean> }} [deps]
 * @param {(server: NonNullable<ReturnType<typeof readServer>>) => boolean} [wanted]
 * @returns {Promise<ReturnType<typeof readServer>>}
 */
export async function runningServer(env, deps = {}, wanted = () => true) {
  try {
    const server = readServer(path.join(homeOf(env, deps.home ?? os.homedir()), 'server.json'));
    if (server === undefined) return undefined;
    if (!(deps.alive ?? isAlive)(server.pid)) return undefined;
    if (!wanted(server)) return undefined;
    return (await (deps.listening ?? listening)(server.port)) ? server : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True while pitwall is running for this environment (runningServer()).
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean, listening?: (port: number) => Promise<boolean> }} [deps]
 * @returns {Promise<boolean>}
 */
export async function pitwallRunning(env, deps = {}) {
  return (await runningServer(env, deps)) !== undefined;
}

/**
 * The hook's input from stdin, whole: '' when it is over INPUT_MAX_BYTES or doesn't end in INPUT_TIMEOUT_MS.
 * @returns {Promise<string>}
 */
export function readInput() {
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    /** @param {string} text */
    const finish = (text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.destroy();
      resolve(text);
    };
    const timer = setTimeout(() => finish(''), INPUT_TIMEOUT_MS);
    process.stdin.on('data', (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size > INPUT_MAX_BYTES) finish('');
      else chunks.push(chunk);
    });
    process.stdin.once('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.once('error', () => finish(''));
  });
}

/**
 * Opens `file` for reading as a regular file of this user's: no link followed, no FIFO waited on.
 * Returns the descriptor, size and mode; the caller closes it. Throws on anything else.
 * @param {string} file
 * @returns {{ fd: number, size: number, mode: number }}
 */
function openRegular(file) {
  const fd = openSync(file, OPEN_FLAGS);
  try {
    const stat = fstatSync(fd);
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    if (!stat.isFile() || (uid !== undefined && stat.uid !== uid)) throw new Error('not a regular file of ours');
    return { fd, size: stat.size, mode: stat.mode };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/**
 * The context the last call sent, from the end of a transcript's text: input_tokens + cache_read_input_tokens
 * + cache_creation_input_tokens of the last assistant entry with usage. Undefined when there's none, or when
 * a compaction comes after it, since its usage is no longer the context. Synthetic messages and lines that
 * aren't JSON (such as a first line cut by the tail) are skipped. In a session's own transcript, sidechain
 * entries (a sub-agent's calls, as older versions wrote them in the main file) are skipped too; a sub-agent's
 * own file is all sidechain, so it asks for them.
 * @param {string} text
 * @param {{ sidechain?: boolean }} [options]
 * @returns {number | undefined}
 */
export function lastContext(text, options = {}) {
  // Line by line from the end, without splitting the whole tail into an array first (W197's review, F5).
  let end = text.length;
  while (end > 0) {
    const start = text.lastIndexOf('\n', end - 1);
    const line = text.slice(start + 1, end);
    end = start < 0 ? 0 : start;
    if (line.trim() === '') continue;
    // The request records are the large lines, and never the usage: skip them without parsing.
    if (line.startsWith('{"type":"api-request')) continue;
    /** @type {unknown} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry)) continue;
    if (entry.isCompactSummary === true || (entry.type === 'system' && entry.subtype === 'compact_boundary')) return undefined;
    if (entry.type !== 'assistant' || (entry.isSidechain === true && options.sidechain !== true)) continue;
    const message = entry.message;
    if (!isRecord(message) || message.model === '<synthetic>') continue;
    const usage = message.usage;
    if (!isRecord(usage)) continue;
    const total = count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
    if (total > 0) return total;
  }
  return undefined;
}

/**
 * Reads the transcript's tail, growing it while no usage is found, and returns the context. Throws when
 * the file can't be opened as a regular file; the hooks catch it and stay silent.
 * @param {string} file
 * @param {{ sidechain?: boolean }} [options]
 * @returns {number | undefined}
 */
export function contextOf(file, options = {}) {
  const { fd, size } = openRegular(file);
  try {
    for (const want of TAIL_BYTES) {
      const length = Math.min(want, size);
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const n = readSync(fd, buffer, read, length - read, size - length + read);
        if (n === 0) break;
        read += n;
      }
      const context = lastContext(buffer.toString('utf8', 0, read), options);
      if (context !== undefined || length === size) return context;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * A sub-agent's `meta.json`, parsed: a regular file of at most META_MAX_BYTES. Undefined when it can't
 * be read or isn't a JSON object.
 * @param {string} file
 * @returns {Record<string, unknown> | undefined}
 */
export function readMeta(file) {
  return readJsonRecord(file, META_MAX_BYTES);
}

/**
 * A small JSON object from a regular file of this user's, opened without following a link and
 * without blocking on a FIFO; undefined past `max` bytes or on any error. With `privateOnly`, also
 * undefined when anyone else may read or write it (not checked on Windows), checked on the same open
 * the contents are read from, so the file can't be swapped between the check and the read.
 * @param {string} file
 * @param {number} max
 * @param {{ privateOnly?: boolean }} [options]
 * @returns {Record<string, unknown> | undefined}
 */
function readJsonRecord(file, max, options = {}) {
  try {
    const { fd, size, mode } = openRegular(file);
    try {
      if (size > max) return undefined;
      if (options.privateOnly === true && process.platform !== 'win32' && (mode & 0o077) !== 0) return undefined;
      const buffer = Buffer.alloc(size);
      let read = 0;
      while (read < size) {
        const n = readSync(fd, buffer, read, size - read, read);
        if (n === 0) break;
        read += n;
      }
      const value = JSON.parse(buffer.toString('utf8', 0, read));
      return isRecord(value) ? value : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * The sub-agents folder beside a session's transcript, `<transcript minus .jsonl>/subagents`, or undefined
 * when the transcript path isn't an absolute `.jsonl` path or the folder, or the session folder above it,
 * isn't a real folder (a link is none, as in src/index/subagents.ts).
 * @param {unknown} transcriptPath
 * @returns {string | undefined}
 */
export function subagentsDirOf(transcriptPath) {
  if (typeof transcriptPath !== 'string' || !path.isAbsolute(transcriptPath) || !transcriptPath.endsWith('.jsonl')) return undefined;
  try {
    const sessionDir = transcriptPath.slice(0, -'.jsonl'.length);
    if (!lstatSync(sessionDir).isDirectory()) return undefined;
    const folder = path.join(sessionDir, 'subagents');
    return lstatSync(folder).isDirectory() ? folder : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The state folder: PITWALL_HANDOFF_STATE_DIR when set (for tests), else a per-user folder under
 * os.tmpdir(), which is per-user on macOS but can be a shared /tmp on Linux. A relative
 * PITWALL_HANDOFF_STATE_DIR, or a relative TMPDIR, gives none, so the hooks stay silent rather than write in the cwd.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | undefined}
 */
export const stateDirOf = (env) => {
  const set = env.PITWALL_HANDOFF_STATE_DIR;
  if (set) return path.isAbsolute(set) ? set : undefined;
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  // A relative TMPDIR would put the folder in the session's cwd (M5.4's security review, H4).
  const tmp = os.tmpdir();
  if (!path.isAbsolute(tmp)) return undefined;
  return path.join(tmp, uid === undefined ? 'pitwall-handoff-nudge' : `pitwall-handoff-nudge-${uid}`);
};

/** A state file is a few bytes: `{"v":1,"level":2}`. */
const STATE_MAX_BYTES = 256;

/**
 * Whether the state folder can be trusted, for reads and writes alike (W197's review, F2): a real
 * folder, not a link, of this user's, that no one else can write or read. On a shared /tmp another
 * user could plant the folder, and then a FIFO or a link to /dev/zero as a state file.
 * @param {string} dir
 */
function stateDirOk(dir) {
  const st = lstatSync(dir);
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  return st.isDirectory() && (uid === undefined || st.uid === uid) && (process.platform === 'win32' || (st.mode & 0o077) === 0);
}

/** The state file's key: letters, digits, dots and dashes only, so it names one file in the folder. */
const STATE_KEY = /^[A-Za-z0-9.-]{1,200}$/;

/**
 * The level last nudged for this key, 0 when there's no state.
 * @param {string | undefined} dir
 * @param {string} key
 */
export function readLevel(dir, key) {
  try {
    if (dir === undefined || !STATE_KEY.test(key) || !stateDirOk(dir)) return 0;
    const state = readJsonRecord(path.join(dir, `${key}.json`), STATE_MAX_BYTES);
    return state !== undefined && (state.level === 1 || state.level === 2) ? state.level : 0;
  } catch {
    return 0;
  }
}

/**
 * @param {string | undefined} dir
 * @param {string} key
 * @param {number} level
 */
export function writeLevel(dir, key, level) {
  if (dir === undefined || !STATE_KEY.test(key)) throw new Error('odd state key');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A shared /tmp (Linux) lets another user plant the folder or a link: use it only when it's
  // a real folder of ours that no one else can reach; otherwise throw, and the hook stays silent.
  if (!stateDirOk(dir)) throw new Error('state folder not ours');
  // No link followed and no FIFO waited on, as for reads.
  const fd = openSync(path.join(dir, `${key}.json`), WRITE_FLAGS, 0o600);
  try {
    writeSync(fd, JSON.stringify({ v: 1, level }));
  } finally {
    closeSync(fd);
  }
}

/** The hook token file beside server.json (W264, src/server/serverFile.ts' HOOK_TOKEN_FILE_NAME). */
export const HOOK_TOKEN_FILE = 'hook-token.json';
/** The hook route (src/server/hookEvents.ts' HOOK_EVENT_PATH). */
export const HOOK_EVENT_PATH = '/hooks/event';
/** How long a state hook waits for pitwall before it gives up (spike 027). */
export const POST_TIMEOUT_MS = 2000;
const HOOK_TOKEN = /^[A-Za-z0-9_-]{32,128}$/;

/**
 * The running pitwall's hook token, from `<home>/hook-token.json`, when the file is a regular file of this
 * user's that no one else can read or write, at most 1 KiB, and names `url`, the server file's own URL, so
 * a token from another run is never sent. Undefined otherwise.
 * @param {string} file
 * @param {string} url
 * @returns {string | undefined}
 */
export function readHookToken(file, url) {
  try {
    // The mode is checked on the open the token is read from (W264's security review, L3): checking one open
    // and reading a second let the file be swapped for a readable one between the two.
    const value = readJsonRecord(file, 1024, { privateOnly: true });
    if (value === undefined || value.url !== url || typeof value.token !== 'string' || !HOOK_TOKEN.test(value.token)) return undefined;
    return value.token;
  } catch {
    return undefined;
  }
}

/**
 * The running pitwall's answer key (W263), beside the hook token, by readHookToken()'s checks. It proves an
 * answer to a permission prompt is pitwall's, so no request may ever carry it.
 * @param {string} file
 * @param {string} url
 * @returns {string | undefined}
 */
export function readAnswerKey(file, url) {
  try {
    const value = readJsonRecord(file, 1024, { privateOnly: true });
    return value !== undefined && value.url === url && typeof value.answerKey === 'string' && HOOK_TOKEN.test(value.answerKey) ? value.answerKey : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The pitwall running for this environment, with its hook token and the file it's in, or undefined: the
 * checks postSessionEvent() makes.
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean }} [deps]
 * @returns {{ url: string, token: string, tokenFile: string } | undefined}
 */
export function runningPitwall(env, deps = {}) {
  try {
    const home = homeOf(env, deps.home ?? os.homedir());
    const server = readServer(path.join(home, 'server.json'));
    if (server === undefined || !(deps.alive ?? isAlive)(server.pid)) return undefined;
    const tokenFile = path.join(home, HOOK_TOKEN_FILE);
    const token = readHookToken(tokenFile, server.url);
    return token === undefined ? undefined : { url: server.url, token, tokenFile };
  } catch {
    return undefined;
  }
}

/**
 * Tells the running pitwall about a session event (W264): `{ session_id, event, notification_type?, at }` and
 * nothing else, to POST /hooks/event with the hook token, aborted after POST_TIMEOUT_MS. Resolves to the
 * answer's status, or undefined when pitwall isn't running for this environment (sessionNote.mjs' checks:
 * a fresh, trusted server.json whose pid lives), there's no token for it, or the request failed. Never rejects.
 * @param {{ sessionId: string, event: string, notificationType?: string }} event
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean, fetch?: typeof fetch, now?: () => number, timeoutMs?: number }} [deps]
 * @returns {Promise<number | undefined>}
 */
export async function postSessionEvent(event, env, deps = {}) {
  try {
    const home = homeOf(env, deps.home ?? os.homedir());
    const server = readServer(path.join(home, 'server.json'));
    if (server === undefined || !(deps.alive ?? isAlive)(server.pid)) return undefined;
    const token = readHookToken(path.join(home, HOOK_TOKEN_FILE), server.url);
    if (token === undefined) return undefined;
    const body = {
      session_id: event.sessionId,
      event: event.event,
      ...(event.notificationType === undefined ? {} : { notification_type: event.notificationType }),
      at: (deps.now ?? Date.now)(),
    };
    const response = await (deps.fetch ?? fetch)(`${server.url}${HOOK_EVENT_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? POST_TIMEOUT_MS),
    });
    // The body is never read; cancel it so the socket closes.
    await response.body?.cancel().catch(() => {});
    return response.status;
  } catch {
    return undefined;
  }
}

export const HOOK_NOTICES_PATH = '/hooks/notices';
/** The most of an answer's body the prompt hook reads (W269); pitwall's own is under 8,000 characters. */
export const NOTICES_MAX_BYTES = 16 * 1024;

/**
 * Asks the running pitwall for the lead notices waiting for this session's next prompt (W269), with the hook
 * token, sent only to the URL hook-token.json names. Resolves to the text with that URL's port, which the hook
 * pins the notices' links to, or undefined: no pitwall, no token, a non-200 answer, a body over
 * NOTICES_MAX_BYTES or not `{ text: string }`, or the abort. Never rejects.
 * @param {string} sessionId
 * @param {NodeJS.ProcessEnv} env
 * @param {{ home?: string, alive?: (pid: number) => boolean, fetch?: typeof fetch, timeoutMs?: number }} [deps]
 * @returns {Promise<{ text: string, port: number } | undefined>}
 */
export async function fetchLeadNotices(sessionId, env, deps = {}) {
  try {
    const home = homeOf(env, deps.home ?? os.homedir());
    const server = readServer(path.join(home, 'server.json'));
    if (server === undefined || !(deps.alive ?? isAlive)(server.pid)) return undefined;
    const token = readHookToken(path.join(home, HOOK_TOKEN_FILE), server.url);
    if (token === undefined) return undefined;
    const response = await (deps.fetch ?? fetch)(`${server.url}${HOOK_NOTICES_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId }),
      redirect: 'manual',
      signal: AbortSignal.timeout(deps.timeoutMs ?? POST_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const length = Number(response.headers.get('content-length') ?? NaN);
    if (!Number.isFinite(length) || length > NOTICES_MAX_BYTES) {
      await response.body?.cancel().catch(() => {});
      return undefined;
    }
    const body = JSON.parse(await response.text());
    return isRecord(body) && typeof body.text === 'string' ? { text: body.text, port: server.port } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when node runs the module at `moduleUrl` (its import.meta.url) as the script, by a path with links
 * in it or not (a plugin's root may have some).
 * @param {string} moduleUrl
 */
export function isMain(moduleUrl) {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
