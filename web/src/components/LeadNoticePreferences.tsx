// Lead notices in Preferences' Context limits tab (W267): whether pitwall tells a lead you marked when one
// of its workers starts, starts waiting on you, or finishes. One row in the hand-off mode's shape, under
// it: its name and hint, a Reset while it has a choice of its own, and a native select out of sight over
// the cell. A choice is kept by pitwall's server for this run (LEAD_NOTICES_PATH); the config file's
// `leadNotices` keeps one across restarts. In this tab because, like the hand-off mode, it's about how a
// session hands work on.

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { LEAD_NOTICES_PATH, type LeadNoticeSettings } from '../../../src/shared/protocol.js';
import { ApiContext, type ApiClient } from '../api.js';
import { Alert } from './Alert.js';
import { Icon } from './Icon.js';
import { InfoTip } from './InfoTip.js';
import { Tooltip } from './Tooltip.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const LEAD_NOTICE_TEXT = {
  name: 'Tell a lead about its workers',
  hint: 'When a worker starts, waits on you, or finishes',
  details:
    "pitwall sends a lead you marked a short message through its relay, as its own automatic notice, not as yours, when one of its workers starts, starts waiting on you, or finishes. It names the worker only by a name pitwall started it with, and links it, in pitwall's own words, never the worker's text. Messages wait while the lead is at work or waiting on you, then go together: at most one a minute and 12 an hour to a lead, and the same wait of one worker once in 5 minutes. The config file's leadNotices keeps a choice across restarts; --no-lead-notices turns them off for a run.",
  head: 'Notices',
  on: 'On',
  off: 'Off',
  fromDefault: 'Default',
  changed: 'Changed for this run',
  fromConfig: 'config file',
  builtIn: "pitwall's own",
  reset: 'Reset lead notices to the default',
  loading: 'Loading lead notices…',
  failed: "pitwall couldn't load lead notices. Close Preferences and open it again to retry.",
  saveFailed: "pitwall couldn't save lead notices. Try again.",
  offForRun: 'Off for this run: pitwall was started with --no-lead-notices',
  flag: '--no-lead-notices',
} as const;

/** The settings in a server's answer, or undefined when it isn't one. */
export function readLeadNoticeSettings(body: unknown): LeadNoticeSettings | undefined {
  if (!isRecord(body) || typeof body.builtIn !== 'boolean' || typeof body.effective !== 'boolean') return undefined;
  for (const key of ['config', 'override'] as const) if (body[key] !== undefined && typeof body[key] !== 'boolean') return undefined;
  return {
    builtIn: body.builtIn,
    ...(typeof body.config === 'boolean' ? { config: body.config } : {}),
    ...(typeof body.override === 'boolean' ? { override: body.override } : {}),
    effective: body.effective,
    ...(typeof body.configFile === 'string' ? { configFile: body.configFile } : {}),
    ...(body.off === true ? { off: true as const } : {}),
  };
}

/** POSTs the override, or null for none. The server's answer, or why not. */
export async function saveLeadNotices(api: Pick<ApiClient, 'post'>, override: boolean | null): Promise<{ ok: true; settings: LeadNoticeSettings } | { ok: false; error: string }> {
  const result = await api.post(LEAD_NOTICES_PATH, { override });
  const settings = result.kind === 'ok' ? readLeadNoticeSettings(result.body) : undefined;
  if (settings) return { ok: true, settings };
  const error = result.kind === 'failed' && isRecord(result.body) && typeof result.body.error === 'string' ? result.body.error : undefined;
  return { ok: false, error: error ?? LEAD_NOTICE_TEXT.saveFailed };
}

const word = (on: boolean) => (on ? LEAD_NOTICE_TEXT.on : LEAD_NOTICE_TEXT.off);

/** The lead notices' row (W267). `initial` skips the load, for tests. */
export function LeadNoticePreferences({ initial }: { initial?: LeadNoticeSettings }) {
  const api = useContext(ApiContext);
  const id = useId();
  const [settings, setSettings] = useState<LeadNoticeSettings | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string>();
  // One save at a time, the last choice sent last, as the hand-off mode does.
  const confirmed = useRef<LeadNoticeSettings | undefined>(initial);
  const saving = useRef(false);
  const queued = useRef<{ override: boolean | null } | undefined>(undefined);

  useEffect(() => {
    if (initial !== undefined || !api) return;
    const controller = new AbortController();
    void api.get(LEAD_NOTICES_PATH, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      const loaded = result.kind === 'ok' ? readLeadNoticeSettings(result.body) : undefined;
      if (loaded === undefined) setFailed(true);
      else {
        confirmed.current = loaded;
        setSettings(loaded);
      }
    });
    return () => controller.abort();
  }, [api, initial]);

  const save = (override: boolean | null) => {
    if (!api) return;
    saving.current = true;
    void saveLeadNotices(api, override).then((outcome) => {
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

  const change = (override: boolean | null) => {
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
        {LEAD_NOTICE_TEXT.failed}
      </Alert>
    ) : (
      <p className="field-hint">{LEAD_NOTICE_TEXT.loading}</p>
    );
  }
  const value = settings.override;
  const fallback = settings.config ?? settings.builtIn;
  const source = settings.config !== undefined ? LEAD_NOTICE_TEXT.fromConfig : LEAD_NOTICE_TEXT.builtIn;
  const from = settings.off === true ? LEAD_NOTICE_TEXT.flag : value !== undefined ? LEAD_NOTICE_TEXT.changed : `${LEAD_NOTICE_TEXT.fromDefault} · ${source}`;
  return (
    <div className="work-table lead-notices" data-lead-notices={settings.effective ? 'on' : 'off'}>
      <div className="work-row" role="group" aria-labelledby={`${id}-name`} aria-describedby={`${id}-hint`}>
        <div className="work-row-head">
          <div className="work-row-name">
            <span id={`${id}-name`}>{LEAD_NOTICE_TEXT.name}</span>
            <InfoTip text={LEAD_NOTICE_TEXT.details} />
            {value !== undefined && (
              <Tooltip content={LEAD_NOTICE_TEXT.reset} relation="label">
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
            <span>{settings.off === true ? LEAD_NOTICE_TEXT.offForRun : LEAD_NOTICE_TEXT.hint}</span>
          </p>
        </div>
        <div className="work-row-fields">
          <div className="field">
            <label className="field-label work-field-label" htmlFor={`${id}-mode`}>
              {LEAD_NOTICE_TEXT.head}
            </label>
            <span className={value === undefined ? 'select work-select' : 'select work-select is-changed'}>
              <select
                id={`${id}-mode`}
                className={value === undefined ? 'select-input' : 'select-input is-changed'}
                value={value === undefined ? '' : value ? 'on' : 'off'}
                disabled={settings.off === true}
                onChange={(event) => {
                  const picked = event.currentTarget.value;
                  change(picked === 'on' ? true : picked === 'off' ? false : null);
                }}
              >
                <option value="">{`Default: ${word(fallback)} (${source})`}</option>
                <option value="on">{LEAD_NOTICE_TEXT.on}</option>
                <option value="off">{LEAD_NOTICE_TEXT.off}</option>
              </select>
              <span className="work-select-value" aria-hidden="true">
                <span className="work-select-main">{word(settings.effective)}</span>
                <span className="work-select-from">{from}</span>
              </span>
              <Icon name="select" className="select-icon" />
            </span>
          </div>
        </div>
      </div>
      {error !== undefined && (
        <Alert tone="danger" role="alert" onDismiss={() => setError(undefined)}>
          {error}
        </Alert>
      )}
    </div>
  );
}
