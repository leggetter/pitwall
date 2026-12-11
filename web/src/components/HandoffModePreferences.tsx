// The hand-off mode in Preferences' Context limits tab (W217): what pitwall does once a session has
// handed off, for all of pitwall. One row in the Models and effort table's shape (W244), as the context
// limits' rows above it: its name and hint, a Reset while it has a choice of its own, and a native select
// out of sight over the cell. A choice is kept by pitwall's server for this run (HANDOFF_MODE_PATH); the
// config file's `handoffMode` keeps one across restarts. A thread's own choice, in the Session view's
// actions menu, beats it. In the Context limits tab because both are about a session handing off: the
// limits say when, this says what happens then.

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { HANDOFF_MODE_PATH, HANDOFF_MODE_DEFAULT, HANDOFF_MODES, HANDOFF_THREAD_PATH, isHandoffMode, type HandoffMode, type HandoffModeSettings, type HandoffThreadSettings } from '../../../src/shared/protocol.js';
import { ApiContext, type ApiClient } from '../api.js';
import { Alert } from './Alert.js';
import { Icon } from './Icon.js';
import { InfoTip } from './InfoTip.js';
import { Tooltip } from './Tooltip.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Each mode's name, as the select and the Session view's menu say it. */
export const HANDOFF_MODE_LABELS: Readonly<Record<HandoffMode, string>> = {
  ask: 'Ask',
  auto: 'Automatic',
  off: 'Off',
};

/** One line on what each mode does. */
export const HANDOFF_MODE_DESCRIPTIONS: Readonly<Record<HandoffMode, string>> = {
  ask: 'The Terminal tab offers Clear context and resume',
  auto: 'Clears and continues with no click, at most 3 in a row',
  off: "Only the session's hand-off card",
};

export const HANDOFF_MODE_TEXT = {
  name: 'When a session hands off',
  hint: 'Ask, continue automatically, or leave it to the card',
  details:
    "Once a background session has written its hand-off, Ask shows Clear context and resume on its Terminal tab's bar; Off leaves only its hand-off card. Automatic clears the session's context and sends it its own hand-off with no click, 30 seconds after the hand-off appears, at most 3 times in a row until you send it a message or click; the bar is there too. A conversation thread's own choice, in the Session view's actions menu, beats this one and follows the thread across a /clear.",
  head: 'Mode',
  fromDefault: 'Default',
  changed: 'Changed for this run',
  fromConfig: 'config file',
  builtIn: "pitwall's own",
  reset: 'Reset the hand-off mode to the default',
  loading: 'Loading the hand-off mode…',
  failed: "pitwall couldn't load the hand-off mode. Close Preferences and open it again to retry.",
  saveFailed: "pitwall couldn't save the hand-off mode. Try again.",
  /** The Session view's menu: its group's title, and the option that follows pitwall's setting. */
  threadTitle: 'Hand-off for this thread',
  threadDefault: (mode: HandoffMode) => `pitwall's setting (${HANDOFF_MODE_LABELS[mode]})`,
  threadDefaultDescription: 'Preferences, Context limits',
  threadSaveFailed: "pitwall couldn't save this thread's hand-off mode. Try again.",
  /** The automatic continue is off: its lock names a running process that may not be a pitwall (W217 option A's re-review). */
  lockHeld: (pid: number) =>
    `Automatic is off on this pitwall: its lock, auto-continue.lock in pitwall's home, names process ${pid}, which runs but hasn't renewed it for 5 minutes, so it may not be a pitwall. If no other pitwall runs on this home, delete that file.`,
} as const;

/** The settings in a server's answer, or undefined when it isn't one. */
export function readHandoffModeSettings(body: unknown): HandoffModeSettings | undefined {
  if (!isRecord(body) || !isHandoffMode(body.builtIn) || !isHandoffMode(body.effective)) return undefined;
  for (const key of ['config', 'override'] as const) if (body[key] !== undefined && !isHandoffMode(body[key])) return undefined;
  return {
    builtIn: body.builtIn,
    ...(isHandoffMode(body.config) ? { config: body.config } : {}),
    ...(isHandoffMode(body.override) ? { override: body.override } : {}),
    effective: body.effective,
    ...(typeof body.configFile === 'string' ? { configFile: body.configFile } : {}),
    ...(typeof body.autoLockHeldBy === 'number' && Number.isSafeInteger(body.autoLockHeldBy) && body.autoLockHeldBy > 0 ? { autoLockHeldBy: body.autoLockHeldBy } : {}),
  };
}

const errorOf = (result: Awaited<ReturnType<ApiClient['post']>>): string | undefined =>
  result.kind === 'failed' && isRecord(result.body) && typeof result.body.error === 'string' ? result.body.error : undefined;

/** POSTs the override, or null for none. The server's answer, or why not. */
export async function saveHandoffMode(api: Pick<ApiClient, 'post'>, override: HandoffMode | null): Promise<{ ok: true; settings: HandoffModeSettings } | { ok: false; error: string }> {
  const result = await api.post(HANDOFF_MODE_PATH, { override });
  const settings = result.kind === 'ok' ? readHandoffModeSettings(result.body) : undefined;
  return settings ? { ok: true, settings } : { ok: false, error: errorOf(result) ?? HANDOFF_MODE_TEXT.saveFailed };
}

/** POSTs a thread's mode, by one of its sessions, or null to follow pitwall's. */
export async function saveThreadHandoffMode(api: Pick<ApiClient, 'post'>, sessionId: string, mode: HandoffMode | null): Promise<{ ok: true; settings: HandoffThreadSettings } | { ok: false; error: string }> {
  const result = await api.post(HANDOFF_THREAD_PATH, { sessionId, mode });
  if (result.kind === 'ok' && isRecord(result.body) && typeof result.body.thread === 'string' && isHandoffMode(result.body.effective)) {
    return { ok: true, settings: { thread: result.body.thread, effective: result.body.effective, ...(isHandoffMode(result.body.mode) ? { mode: result.body.mode } : {}) } };
  }
  return { ok: false, error: errorOf(result) ?? HANDOFF_MODE_TEXT.threadSaveFailed };
}

/** The hand-off mode's row (W217). `initial` skips the load, for the gallery and tests. */
export function HandoffModePreferences({ initial }: { initial?: HandoffModeSettings }) {
  const api = useContext(ApiContext);
  const id = useId();
  const [settings, setSettings] = useState<HandoffModeSettings | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string>();
  // One save at a time, the last choice sent last, as the context limits do.
  const confirmed = useRef<HandoffModeSettings | undefined>(initial);
  const saving = useRef(false);
  const queued = useRef<{ override: HandoffMode | null } | undefined>(undefined);

  useEffect(() => {
    if (initial !== undefined || !api) return;
    const controller = new AbortController();
    void api.get(HANDOFF_MODE_PATH, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      const loaded = result.kind === 'ok' ? readHandoffModeSettings(result.body) : undefined;
      if (loaded === undefined) setFailed(true);
      else {
        confirmed.current = loaded;
        setSettings(loaded);
      }
    });
    return () => controller.abort();
  }, [api, initial]);

  const save = (override: HandoffMode | null) => {
    if (!api) return;
    saving.current = true;
    void saveHandoffMode(api, override).then((outcome) => {
      saving.current = false;
      const next = queued.current;
      queued.current = undefined;
      if (outcome.ok) confirmed.current = outcome.settings;
      if (next !== undefined) return save(next.override);
      if (outcome.ok) setSettings(outcome.settings);
      else {
        setSettings(confirmed.current);
        setError(outcome.error);
      }
    });
  };

  const change = (override: HandoffMode | null) => {
    if (settings === undefined) return;
    const fallback = settings.config ?? settings.builtIn;
    const { override: _old, ...rest } = settings;
    setSettings({ ...rest, ...(override === null ? {} : { override }), effective: override ?? fallback });
    setError(undefined);
    if (saving.current) queued.current = { override };
    else save(override);
  };

  if (settings === undefined) {
    return failed ? (
      <Alert tone="danger" role="alert">
        {HANDOFF_MODE_TEXT.failed}
      </Alert>
    ) : (
      <p className="field-hint">{HANDOFF_MODE_TEXT.loading}</p>
    );
  }
  const value = settings.override;
  const fallback = settings.config ?? settings.builtIn ?? HANDOFF_MODE_DEFAULT;
  const source = settings.config !== undefined ? HANDOFF_MODE_TEXT.fromConfig : HANDOFF_MODE_TEXT.builtIn;
  const shown = value ?? fallback;
  const from = value !== undefined ? HANDOFF_MODE_TEXT.changed : `${HANDOFF_MODE_TEXT.fromDefault} · ${source}`;
  return (
    <div className="work-table handoff-mode" data-handoff-mode={settings.effective}>
      <div className="work-row" role="group" aria-labelledby={`${id}-name`} aria-describedby={`${id}-hint`}>
        <div className="work-row-head">
          <div className="work-row-name">
            <span id={`${id}-name`}>{HANDOFF_MODE_TEXT.name}</span>
            <InfoTip text={HANDOFF_MODE_TEXT.details} />
            {value !== undefined && (
              <Tooltip content={HANDOFF_MODE_TEXT.reset} relation="label">
                <button
                  type="button"
                  className="icon-button ghost sm work-row-reset"
                  onClick={() => {
                    change(null);
                    document.getElementById(`${id}-mode`)?.focus();
                  }}
                >
                  <Icon name="undo" />
                </button>
              </Tooltip>
            )}
          </div>
          <p className="field-hint work-row-hint" id={`${id}-hint`}>
            <span>{shown === 'auto' ? HANDOFF_MODE_DESCRIPTIONS.auto : HANDOFF_MODE_TEXT.hint}</span>
          </p>
        </div>
        <div className="work-row-fields">
          <div className="field">
            <label className="field-label work-field-label" htmlFor={`${id}-mode`}>
              {HANDOFF_MODE_TEXT.head}
            </label>
            <span className={value === undefined ? 'select work-select' : 'select work-select is-changed'}>
              <select
                id={`${id}-mode`}
                className={value === undefined ? 'select-input' : 'select-input is-changed'}
                value={value ?? ''}
                onChange={(event) => {
                  const picked = event.currentTarget.value;
                  change(isHandoffMode(picked) ? picked : null);
                }}
              >
                <option value="">{`Default: ${HANDOFF_MODE_LABELS[fallback]} (${source})`}</option>
                {HANDOFF_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {`${HANDOFF_MODE_LABELS[mode]}: ${HANDOFF_MODE_DESCRIPTIONS[mode]}`}
                  </option>
                ))}
              </select>
              <span className="work-select-value" aria-hidden="true">
                <span className="work-select-main">{HANDOFF_MODE_LABELS[shown]}</span>
                <span className="work-select-from">{from}</span>
              </span>
              <Icon name="select" className="select-icon" />
            </span>
          </div>
        </div>
      </div>
      {settings.autoLockHeldBy !== undefined && (
        <p className="field-hint" data-auto-lock>
          {HANDOFF_MODE_TEXT.lockHeld(settings.autoLockHeldBy)}
        </p>
      )}
      {error !== undefined && (
        <Alert tone="danger" role="alert" onDismiss={() => setError(undefined)}>
          {error}
        </Alert>
      )}
    </div>
  );
}
