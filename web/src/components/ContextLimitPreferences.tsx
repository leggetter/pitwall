// Preferences' Context limits tab (W246): the tokens of context at which a session is told to hand off,
// and a sub-agent to finish and report. Each row is the Models and effort table's (W244): its name and
// hint, a Reset while it has a choice of its own, and one cell, a native select out of sight over the
// cell, which shows the value and where it comes from. A choice is kept by pitwall's server for this
// run (CONTEXT_LIMITS_PATH), as a model or effort is, and reaches the context badge, the supervisor and
// the plugin's hooks; the config file's `contextLimits` keeps one across restarts. Its styles are
// Preferences.css's, which the dialog imports: importing them here too would move them ahead of
// actions.css in the bundle, and the select's own text would show over the cell.

import { useContext, useEffect, useId, useRef, useState } from 'react';
import {
  CONTEXT_LIMIT_KINDS,
  CONTEXT_LIMITS_PATH,
  contextHighOf,
  supervisorSessionLimitOf,
  isContextLimit,
  type ContextLimitKind,
  type ContextLimits,
  type ContextLimitSettings,
} from '../../../src/shared/protocol.js';
import { ApiContext, type ApiClient } from '../api.js';
import { formatTokens } from '../context.js';
import { Alert } from './Alert.js';
import { Icon } from './Icon.js';
import { InfoTip } from './InfoTip.js';
import { Tooltip } from './Tooltip.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The choices each select offers, besides the default. A value from the config file outside them is added. */
export const CONTEXT_LIMIT_CHOICES: readonly number[] = [100_000, 150_000, 200_000, 250_000, 300_000, 400_000, 500_000, 600_000, 800_000, 1_000_000];

/** The supervisor's (W179) adds smaller ones: its default is 100K, and a question rarely needs more. */
export const SUPERVISOR_LIMIT_CHOICES: readonly number[] = [50_000, 75_000, ...CONTEXT_LIMIT_CHOICES.filter((choice) => choice <= 400_000)];

export const CONTEXT_LIMIT_LABELS: Readonly<Record<ContextLimitKind, string>> = {
  handoff: 'Sessions',
  subagents: 'Sub-agents',
  supervisor: 'Supervisor',
};

export const CONTEXT_LIMIT_HINTS: Readonly<Record<ContextLimitKind, string>> = {
  handoff: 'Told to hand off; flagged in the list',
  subagents: 'Told to finish; no more messages once done',
  supervisor: 'Starts a new conversation; half this for another session',
};

export const CONTEXT_LIMIT_DETAILS: Readonly<Record<ContextLimitKind, string>> = {
  handoff:
    "Past this many tokens of context, pitwall's hand-off hook tells a session to finish to a safe point and hand off, and again past twice it. The context badge flags it in warning over the limit and in red over twice it, and the supervisor lists it as large.",
  subagents:
    "Past this many tokens of context, pitwall's hooks tell a sub-agent to finish its piece and report, and again past twice it, and refuse a SendMessage to a finished one, so the next piece goes to a fresh sub-agent.",
  supervisor:
    "Past this many tokens of context, the next message you send the supervisor begins a new conversation, and past half of it, so does one that asks about a session the conversation hasn't been about. Never while it works or a draft waits for you. The panel says when pitwall did it, and the conversation it left stays on disk.",
};

export const CONTEXT_LIMIT_TEXT = {
  intro: 'When a session or a sub-agent is told to wrap up, and when the supervisor starts a new conversation. Every call sends the whole context again, so a big one costs on every turn.',
  overridesNote:
    "PITWALL_HANDOFF_THRESHOLD and PITWALL_SUBAGENT_THRESHOLD in a session's environment still beat these in its hooks. A choice here lasts for this run; contextLimits in the config file keeps one.",
  loading: 'Loading the limits…',
  failed: "pitwall couldn't load the context limits. Close Preferences and open it again to retry.",
  noApi: "They can't be changed from here.",
  fromDefault: 'Default',
  changed: 'Changed for this run',
  fromConfig: 'config file',
  builtIn: "pitwall's own",
  head: 'Limit',
  saveFailed: "pitwall couldn't save that limit. Try again.",
} as const;

/** A row's Reset button's name and tooltip. */
export const contextLimitResetText = (kind: ContextLimitKind): string => `Reset ${CONTEXT_LIMIT_LABELS[kind]} to the default`;

/** A limit as an option says it: "400K, then 800K". */
export const limitText = (limit: number, kind?: ContextLimitKind): string =>
  kind === 'supervisor' ? `${formatTokens(limit)}, ${formatTokens(supervisorSessionLimitOf(limit))} for another session` : `${formatTokens(limit)}, then ${formatTokens(contextHighOf(limit))}`;

/** The settings in a server's answer, or undefined when it isn't one. */
export function readContextLimitSettings(body: unknown): ContextLimitSettings | undefined {
  if (!isRecord(body)) return undefined;
  const limits = (value: unknown, whole: boolean): Partial<ContextLimits> | undefined => {
    if (!isRecord(value)) return undefined;
    const result: Partial<ContextLimits> = {};
    for (const kind of CONTEXT_LIMIT_KINDS) {
      const limit = value[kind];
      if (limit === undefined && !whole) continue;
      if (!isContextLimit(limit)) return undefined;
      result[kind] = limit;
    }
    return result;
  };
  const builtIn = limits(body.builtIn, true);
  const config = limits(body.config, false);
  const overrides = limits(body.overrides, false);
  const effective = limits(body.effective, true);
  if (builtIn === undefined || config === undefined || overrides === undefined || effective === undefined) return undefined;
  return {
    builtIn: builtIn as ContextLimits,
    config,
    overrides,
    effective: effective as ContextLimits,
    ...(typeof body.configFile === 'string' ? { configFile: body.configFile } : {}),
  };
}

export async function fetchContextLimits(api: Pick<ApiClient, 'get'>, signal?: AbortSignal): Promise<ContextLimitSettings | undefined> {
  const result = await api.get(CONTEXT_LIMITS_PATH, signal === undefined ? {} : { signal });
  return result.kind === 'ok' ? readContextLimitSettings(result.body) : undefined;
}

/** POSTs the whole set of overrides. The server's answer, or why not, in its words or pitwall's. */
export async function saveContextLimits(
  api: Pick<ApiClient, 'post'>,
  overrides: Partial<ContextLimits>,
): Promise<{ ok: true; settings: ContextLimitSettings } | { ok: false; error: string }> {
  const result = await api.post(CONTEXT_LIMITS_PATH, { overrides });
  if (result.kind === 'ok') {
    const settings = readContextLimitSettings(result.body);
    if (settings) return { ok: true, settings };
  }
  const error = result.kind === 'failed' && isRecord(result.body) && typeof result.body.error === 'string' ? result.body.error : undefined;
  return { ok: false, error: error ?? CONTEXT_LIMIT_TEXT.saveFailed };
}

interface RowProps {
  kind: ContextLimitKind;
  settings: ContextLimitSettings;
  onChange: (kind: ContextLimitKind, value: number | undefined) => void;
}

function LimitRow({ kind, settings, onChange }: RowProps) {
  const id = useId();
  const value = settings.overrides[kind];
  const fromConfig = settings.config[kind];
  const fallback = fromConfig ?? settings.builtIn[kind];
  const source = fromConfig !== undefined ? CONTEXT_LIMIT_TEXT.fromConfig : CONTEXT_LIMIT_TEXT.builtIn;
  const choices = [...new Set([...(kind === 'supervisor' ? SUPERVISOR_LIMIT_CHOICES : CONTEXT_LIMIT_CHOICES), ...(fromConfig === undefined ? [] : [fromConfig]), ...(value === undefined ? [] : [value])])].sort((a, b) => a - b);
  const shown = value ?? fallback;
  const from = value !== undefined ? CONTEXT_LIMIT_TEXT.changed : `${CONTEXT_LIMIT_TEXT.fromDefault} · ${source}`;
  return (
    <div className="work-row" role="group" aria-labelledby={`${id}-name`} aria-describedby={`${id}-hint`}>
      <div className="work-row-head">
        <div className="work-row-name">
          <span id={`${id}-name`}>{CONTEXT_LIMIT_LABELS[kind]}</span>
          <InfoTip text={CONTEXT_LIMIT_DETAILS[kind]} />
          {value !== undefined && (
            <Tooltip content={contextLimitResetText(kind)} relation="label">
              <button
                type="button"
                className="icon-button ghost sm work-row-reset"
                onClick={() => {
                  onChange(kind, undefined);
                  // The button goes with the choice: focus its row's select, so focus stays in the dialog.
                  document.getElementById(`${id}-limit`)?.focus();
                }}
              >
                <Icon name="undo" />
              </button>
            </Tooltip>
          )}
        </div>
        <p className="field-hint work-row-hint" id={`${id}-hint`}>
          <span>{CONTEXT_LIMIT_HINTS[kind]}</span>
        </p>
      </div>
      <div className="work-row-fields">
        <div className="field">
          <label className="field-label work-field-label" htmlFor={`${id}-limit`}>
            {CONTEXT_LIMIT_TEXT.head}
          </label>
          <span className={value === undefined ? 'select work-select' : 'select work-select is-changed'}>
            <select
              id={`${id}-limit`}
              className={value === undefined ? 'select-input' : 'select-input is-changed'}
              value={value === undefined ? '' : String(value)}
              onChange={(event) => {
                const picked = event.currentTarget.value;
                onChange(kind, picked === '' ? undefined : Number(picked));
              }}
            >
              <option value="">{`Default: ${limitText(fallback, kind)} (${source})`}</option>
              {choices.map((choice) => (
                <option key={choice} value={String(choice)}>
                  {limitText(choice, kind)}
                </option>
              ))}
            </select>
            {/* For the eye: the select's own option says the same, which a screen reader reads. */}
            <span className="work-select-value" aria-hidden="true">
              <span className="work-select-main">{limitText(shown, kind)}</span>
              <span className="work-select-from">{from}</span>
            </span>
            <Icon name="select" className="select-icon" />
          </span>
        </div>
      </div>
    </div>
  );
}

/** The Context limits tab's content (W246). `initial` skips the load, for the gallery and tests. */
export function ContextLimitPreferences({ initial }: { initial?: ContextLimitSettings }) {
  const api = useContext(ApiContext);
  const [settings, setSettings] = useState<ContextLimitSettings | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string>();
  // As Models and effort does (W119's review): one save at a time, the last choice sent last.
  const latest = useRef<Partial<ContextLimits> | undefined>(initial?.overrides);
  const confirmed = useRef<ContextLimitSettings | undefined>(initial);
  const saving = useRef(false);
  const queued = useRef<Partial<ContextLimits> | undefined>(undefined);

  useEffect(() => {
    if (initial !== undefined || !api) return;
    const controller = new AbortController();
    void fetchContextLimits(api, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (loaded === undefined) setFailed(true);
      else {
        latest.current = loaded.overrides;
        confirmed.current = loaded;
        setSettings(loaded);
      }
    });
    return () => controller.abort();
  }, [api, initial]);

  const save = (overrides: Partial<ContextLimits>) => {
    if (!api) return;
    saving.current = true;
    void saveContextLimits(api, overrides).then((outcome) => {
      saving.current = false;
      const next = queued.current;
      queued.current = undefined;
      if (outcome.ok) confirmed.current = outcome.settings;
      if (next !== undefined) return save(next);
      if (outcome.ok) {
        latest.current = outcome.settings.overrides;
        setSettings(outcome.settings);
      } else {
        const back = confirmed.current;
        latest.current = back?.overrides;
        setSettings(back);
        setError(outcome.error);
      }
    });
  };

  const change = (kind: ContextLimitKind, value: number | undefined) => {
    if (settings === undefined || latest.current === undefined) return;
    const overrides = { ...latest.current };
    if (value === undefined) delete overrides[kind];
    else overrides[kind] = value;
    latest.current = overrides;
    setSettings({ ...settings, overrides });
    setError(undefined);
    if (saving.current) queued.current = overrides;
    else save(overrides);
  };

  return (
    <div className="preferences-section context-limits">
      <p className="field-hint context-limits-intro">
        {CONTEXT_LIMIT_TEXT.intro}
        <InfoTip text={CONTEXT_LIMIT_TEXT.overridesNote} />
      </p>
      {settings === undefined && !failed && <p className="field-hint">{api ? CONTEXT_LIMIT_TEXT.loading : CONTEXT_LIMIT_TEXT.noApi}</p>}
      {failed && (
        <Alert tone="danger" role="alert">
          {CONTEXT_LIMIT_TEXT.failed}
        </Alert>
      )}
      {settings !== undefined && (
        <div className="work-table">
          {/* The column's name, for the eye: each select is named by its own label (LimitRow). */}
          <div className="work-head" aria-hidden="true">
            <span />
            <span className="work-head-fields">
              <span>{CONTEXT_LIMIT_TEXT.head}</span>
            </span>
          </div>
          {CONTEXT_LIMIT_KINDS.map((kind) => (
            <LimitRow key={kind} kind={kind} settings={settings} onChange={change} />
          ))}
        </div>
      )}
      {error !== undefined && (
        <Alert tone="danger" role="alert" onDismiss={() => setError(undefined)}>
          {error}
        </Alert>
      )}
    </div>
  );
}
