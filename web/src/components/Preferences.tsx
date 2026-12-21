// The Preferences dialog (docs/design-system.md, 4: Preferences), W59, in place of W42's View
// preferences menu. Phil, 2026-10-23: "the preferences pane should be a dialog with sections covering
// the area that's being configured." The header's `preferences` icon button opens it.
//
// A Dialog, with no footer: each choice applies as it's made, as the menu's did, and the page behind
// shows it at once, so there's nothing to save or cancel. Its sections follow the page, left to right:
//
// - Repo list: Group sessions by (W42), which decides the repo list's groups and their counts.
// - Session view: Open running background sessions on (W54), and The terminal takes the keyboard (W57).
// - Models and effort (W119): the model and effort for each kind of work pitwall starts, a Model and
//   an Effort select for each, the first option the default and where it's from, Claude Code's own
//   resolved from its settings and environment by the server (W122), and what recaps and
//   the supervisor have cost, so a choice rests on numbers. Unlike the others, these are kept by
//   pitwall's server for its run, never in the browser, and never written to the config file. A
//   change is sent at once; a refusal is an inline alert, and the choice goes back.
//
// The settings that have buttons of their own aren't repeated here (W62; Phil, 2026-10-23: "I don't
// think we should duplicate settings that already have their own standalone buttons"): the single-key
// shortcuts are the keyboard shortcuts dialog's off switch, and the theme is the header's switch.
//
// The large dialog, 840 px (W122), so a kind of work, its model and its effort share a line, with
// Claude Code's resolved defaults in full, and from 900 px never over the repo list (W62,
// Preferences.css). Each section is a <section> named by
// its <h3> (in the dialog, its tab names it instead), and each setting a RadioGroup, its options as tiles, each with its line, side by side where they fit,
// so every line shows and stays short (W244).
//
// W244 made it scannable: a tab per section, so nothing scrolls at desktop sizes; Models and effort
// a table, one Model and Effort header over the rows, each row's hint a few words under its name with
// the cost after it, the rest behind an info icon by the name, each cell its value with where it comes
// from under it, every kind in the table (Relay too), a changed cell marked and a Reset by its row's
// name, Reset all for the section, and a row whose work is off this run disabled.
// Sort stays in the session list's header and the view's width on the divider: both are view
// controls, used in place. Each setting keeps its own key and validation, the AppShell's, passed in.

import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { moveTabFocus } from '../tabs.js';
import { WORK_KINDS, type IndexSnapshot, type WorkChoices, type WorkKind, type WorkSettings } from '../../../src/shared/protocol.js';
import { ApiContext } from '../api.js';
import {
  choiceText,
  choiceValues,
  CLAUDE_DEFAULTS_TEXT,
  defaultParts, defaultText,
  fetchWorkSettings,
  saveWorkOverrides,
  SUBAGENTS_EFFORT_TEXT,
  usdText,
  withOverride,
  WORK_DETAILS,
  WORK_HINTS,
  WORK_LABELS,
  WORK_SECTION_TEXT,
} from '../modelEffort.js';
import { BACKGROUND_TAB_DESCRIPTIONS, BACKGROUND_TAB_LABELS, BACKGROUND_TAB_TITLE, BACKGROUND_TABS, type BackgroundTab } from '../backgroundTab.js';
import { GROUP_BY_DESCRIPTIONS, GROUP_BY_LABELS, GROUP_BY_MODES, GROUP_BY_TITLE, type GroupBy } from '../groupBy.js';
import { TERMINAL_FOCUS_DESCRIPTIONS, TERMINAL_FOCUS_LABELS, TERMINAL_FOCUS_TITLE, TERMINAL_FOCUSES, type TerminalFocus } from '../terminalFocus.js';
import { Alert } from './Alert.js';
import { ContextLimitPreferences } from './ContextLimitPreferences.js';
import { HandoffModePreferences } from './HandoffModePreferences.js';
import { LeadNoticePreferences } from './LeadNoticePreferences.js';
import { Button } from './Button.js';
import { Dialog } from './Dialog.js';
import { Icon } from './Icon.js';
import { InfoTip } from './InfoTip.js';
import { RadioGroup, type RadioOption } from './RadioGroup.js';
import { Tooltip } from './Tooltip.js';
import '../actions.css';
import './Preferences.css';

/** The header button's name and tooltip, and the dialog's title. */
export const PREFERENCES_LABEL = 'Preferences';

/** The dialog's subtitle, which describes it: why there's no Save button, and where the choices are kept. */
export const PREFERENCES_SUBTITLE = 'Each change applies at once. This browser remembers the view settings; pitwall keeps the models and context limits for this run.';

/** The sections' titles, in the dialog's order. */
export const PREFERENCE_SECTIONS = {
  repoList: 'Repo list',
  sessionView: 'Session view',
  work: 'Models and effort',
  contextLimits: 'Context limits',
} as const;

const GROUP_BY_OPTIONS: readonly RadioOption<GroupBy>[] = GROUP_BY_MODES.map((mode) => ({ value: mode, label: GROUP_BY_LABELS[mode], description: GROUP_BY_DESCRIPTIONS[mode] }));
const BACKGROUND_TAB_OPTIONS: readonly RadioOption<BackgroundTab>[] = BACKGROUND_TABS.map((tab) => ({ value: tab, label: BACKGROUND_TAB_LABELS[tab], description: BACKGROUND_TAB_DESCRIPTIONS[tab] }));
const TERMINAL_FOCUS_OPTIONS: readonly RadioOption<TerminalFocus>[] = TERMINAL_FOCUSES.map((choice) => ({
  value: choice,
  label: TERMINAL_FOCUS_LABELS[choice],
  description: TERMINAL_FOCUS_DESCRIPTIONS[choice],
}));

/** Whether a section shows its own heading: alone, as in the gallery, yes; in the dialog its tab names it. */
interface Headed {
  headed?: boolean;
}

/**
 * A section: a <section> named by its <h3>, then its settings. Without its heading, as a tab panel's
 * content (W244), a plain block: the tab names it, and a heading would say the tab's name again.
 */
function PreferencesSection({ title, headed = true, children }: { title: string; children: ReactNode } & Headed) {
  const id = useId();
  if (!headed) return <div className="preferences-section">{children}</div>;
  return (
    <section className="preferences-section" aria-labelledby={id}>
      <div className="preferences-section-head">
        <h3 className="preferences-section-title" id={id}>
          {title}
        </h3>
      </div>
      {children}
    </section>
  );
}

export interface RepoListPreferencesProps {
  groupBy: GroupBy;
  onGroupBy: (mode: GroupBy) => void;
}

/** Repo list: Group sessions by (W42). */
export function RepoListPreferences({ groupBy, onGroupBy, headed }: RepoListPreferencesProps & Headed) {
  return (
    <PreferencesSection title={PREFERENCE_SECTIONS.repoList} headed={headed}>
      <RadioGroup variant="tiles" legend={GROUP_BY_TITLE} value={groupBy} options={GROUP_BY_OPTIONS} onChange={onGroupBy} />
    </PreferencesSection>
  );
}

export interface SessionViewPreferencesProps {
  /** The tab a running background session's view opens on (W54). */
  backgroundTab: BackgroundTab;
  onBackgroundTab: (tab: BackgroundTab) => void;
  /** When the terminal takes the keyboard as it attaches (W57). */
  terminalFocus: TerminalFocus;
  onTerminalFocus: (choice: TerminalFocus) => void;
}

/** Session view: Open running background sessions on (W54), and The terminal takes the keyboard (W57). */
export function SessionViewPreferences({ backgroundTab, onBackgroundTab, terminalFocus, onTerminalFocus, headed }: SessionViewPreferencesProps & Headed) {
  return (
    <PreferencesSection title={PREFERENCE_SECTIONS.sessionView} headed={headed}>
      <RadioGroup variant="tiles" legend={BACKGROUND_TAB_TITLE} value={backgroundTab} options={BACKGROUND_TAB_OPTIONS} onChange={onBackgroundTab} />
      <RadioGroup variant="tiles" legend={TERMINAL_FOCUS_TITLE} value={terminalFocus} options={TERMINAL_FOCUS_OPTIONS} onChange={onTerminalFocus} />
    </PreferencesSection>
  );
}

/** What the Models and effort section says while it loads, when it can't, and of the costs. */
export const WORK_TEXT = {
  loading: 'Loading the models…',
  failed: "pitwall couldn't load the models and effort. Close Preferences and open it again to retry.",
  noApi: "They can't be changed from here.",
  recapsOff: 'Recaps are off for this run (--no-recaps).',
  supervisorOff: 'The supervisor is off for this run (--no-supervisor).',
  resetAll: 'Reset all',
  /** A cell's second line: where its default comes from, or that it's a choice of this run's. */
  fromDefault: 'Default',
  changed: 'Changed for this run',
} as const;

/** A row's Reset button's name and tooltip. */
export const resetText = (kind: WorkKind): string => `Reset ${WORK_LABELS[kind]} to the defaults`;

/** "Today: $0.04 for 37 of 500 calls", from the snapshot's recaps. */
export function recapCostText(health: IndexSnapshot['recaps']): string {
  if (health === undefined) return WORK_TEXT.recapsOff;
  const calls = `${health.calls} of ${health.budget} ${health.budget === 1 ? 'call' : 'calls'}`;
  return `Today: ${usdText(health.costUsd) ?? '$0.00'} for ${calls}, at API list prices.`;
}

/** "This run: $0.12", from the snapshot's supervisor. */
export function supervisorCostText(state: IndexSnapshot['supervisor']): string {
  if (state === undefined) return WORK_TEXT.supervisorOff;
  const cost = usdText(state.costUsd);
  return cost === undefined ? 'This run: nothing yet.' : `This run: ${cost}, at API list prices.`;
}

export interface WorkPreferencesProps extends Headed {
  /** The snapshot's recap health and supervisor state, for what each has cost. */
  recaps?: IndexSnapshot['recaps'];
  supervisor?: IndexSnapshot['supervisor'];
  /** For the gallery: settings to start from, without the API. */
  initial?: WorkSettings;
}

type Field = 'model' | 'effort';

/** Whether a kind has a choice of its own, over its defaults. */
const changed = (settings: WorkSettings, kind: WorkKind): boolean => settings.overrides[kind].model !== undefined || settings.overrides[kind].effort !== undefined;

interface WorkRowProps {
  kind: WorkKind;
  settings: WorkSettings;
  onChange: (kind: WorkKind, field: Field, value: string) => void;
  onReset: (kind: WorkKind) => void;
  cost?: string | undefined;
  /** The work is off for this run (--no-recaps, --no-supervisor): nothing it would start, so nothing to choose. */
  off?: boolean;
}

/** A cell's first line, capitalised for the eye: "High", "The model's own". The option keeps its own words. */
const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * One kind's row (W244): its name, with the rest of its hint behind an info icon and, while it has a
 * choice of its own, a Reset; under the name, its hint and cost. Then a cell each for Model and
 * Effort: a native select, out of sight over the cell, so the keyboard, the open list and a screen
 * reader's words are the browser's and the option's own ("Default: Opus 5.5 (your Claude Code
 * settings)"); the cell shows the value, "Opus 5.5", and under it where it comes from, "Default ·
 * your Claude Code settings", or "Changed for this run". Each select is named by its own label, which
 * the table's header row stands in for where the body is wide (Preferences.css).
 * Sub-agents have Model only: their effort is the session's.
 */
function WorkRow({ kind, settings, onChange, onReset, cost, off = false }: WorkRowProps) {
  const id = useId();
  const fields: readonly Field[] = kind === 'subagents' ? ['model'] : ['model', 'effort'];
  const isChanged = changed(settings, kind);
  const hint = WORK_HINTS[kind];
  const detail = WORK_DETAILS[kind];
  const classes = ['work-row', off && 'is-off'].filter(Boolean).join(' ');
  return (
    <div className={classes} role="group" aria-labelledby={`${id}-name`} aria-describedby={hint !== undefined || cost !== undefined ? `${id}-hint` : undefined}>
      <div className="work-row-head">
        <div className="work-row-name">
          <span id={`${id}-name`}>{WORK_LABELS[kind]}</span>
          {detail !== undefined && <InfoTip text={detail} />}
          {isChanged && !off && (
            <Tooltip content={resetText(kind)} relation="label">
              <button
                type="button"
                className="icon-button ghost sm work-row-reset"
                onClick={() => {
                  onReset(kind);
                  // The button goes with the choice: focus its row's Model, so it stays in the dialog.
                  document.getElementById(`${id}-model`)?.focus();
                }}
              >
                <Icon name="undo" />
              </button>
            </Tooltip>
          )}
        </div>
        {(hint !== undefined || cost !== undefined) && (
          <p className="field-hint work-row-hint" id={`${id}-hint`}>
            {hint !== undefined && <span>{hint}</span>}
            {cost !== undefined && <span className="work-row-cost">{cost}</span>}
          </p>
        )}
      </div>
      <div className="work-row-fields">
        {fields.map((field) => {
          const value = settings.overrides[kind][field];
          const fallback = defaultParts(settings, kind, field);
          const shown = value === undefined ? fallback.value : choiceText(value, settings, kind, field);
          const from = value !== undefined ? WORK_TEXT.changed : fallback.source === undefined ? WORK_TEXT.fromDefault : `${WORK_TEXT.fromDefault} · ${fallback.source}`;
          return (
            <div className="field" key={field}>
              <label className="field-label work-field-label" htmlFor={`${id}-${field}`}>
                {field === 'model' ? 'Model' : 'Effort'}
              </label>
              <span className={value === undefined ? 'select work-select' : 'select work-select is-changed'}>
                <select
                  id={`${id}-${field}`}
                  className={value === undefined ? 'select-input' : 'select-input is-changed'}
                  value={value ?? ''}
                  disabled={off}
                  onChange={(event) => onChange(kind, field, event.currentTarget.value)}
                >
                  <option value="">{defaultText(settings, kind, field)}</option>
                  {choiceValues(settings, kind, field).map((choice) => (
                    <option key={choice} value={choice}>
                      {choiceText(choice, settings, kind, field)}
                    </option>
                  ))}
                </select>
                {/* For the eye: the select's own option says the same, which a screen reader reads. */}
                <span className="work-select-value" aria-hidden="true">
                  <span className="work-select-main">{capitalise(shown)}</span>
                  <span className="work-select-from">{from}</span>
                </span>
                <Icon name="select" className="select-icon" />
              </span>
            </div>
          );
        })}
        {kind === 'subagents' && (
          <div className="field">
            <span className="field-label work-field-label">Effort</span>
            <p className="work-row-same">{SUBAGENTS_EFFORT_TEXT}</p>
          </div>
        )}
      </div>
    </div>
  );
}

/** Models and effort (W119): each kind of work's model and effort, kept by pitwall's server for this run. */
export function WorkPreferences({ recaps, supervisor, initial, headed }: WorkPreferencesProps) {
  const api = useContext(ApiContext);
  const [settings, setSettings] = useState<WorkSettings | undefined>(initial);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string>();
  // The overrides as last chosen, so two quick changes don't send the first one's stale set.
  const latest = useRef<WorkChoices | undefined>(initial?.overrides);
  // What the server last confirmed, to go back to on a refusal; whether a save is out; and the set to
  // send once it's answered. One save at a time, so the server can't apply them out of order (W119's review).
  const confirmed = useRef<WorkSettings | undefined>(initial);
  const saving = useRef(false);
  const queued = useRef<WorkChoices | undefined>(undefined);

  useEffect(() => {
    if (initial !== undefined) return;
    if (!api) return;
    const controller = new AbortController();
    void fetchWorkSettings(api, controller.signal).then((loaded) => {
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

  /** Sends `overrides`, then whatever was chosen while it was out, so the last choice is the last sent. */
  const save = (overrides: WorkChoices) => {
    if (!api) return;
    saving.current = true;
    void saveWorkOverrides(api, overrides).then((outcome) => {
      saving.current = false;
      const next = queued.current;
      queued.current = undefined;
      if (outcome.ok) confirmed.current = outcome.settings;
      // A later choice replaces this one's whole set: send it, and show this answer only if it's the last.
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

  /** Applies `edits` to the overrides as last chosen, shows them, and sends the whole set. */
  const apply = (edits: readonly (readonly [WorkKind, Field, string])[]) => {
    if (settings === undefined || latest.current === undefined) return;
    const overrides = edits.reduce((set, [kind, field, value]) => withOverride(set, kind, field, value), latest.current);
    latest.current = overrides;
    setSettings({ ...settings, overrides });
    setError(undefined);
    if (saving.current) queued.current = overrides;
    else save(overrides);
  };

  const change = (kind: WorkKind, field: Field, value: string) => apply([[kind, field, value]]);
  const reset = (kinds: readonly WorkKind[]) => apply(kinds.flatMap((kind) => [[kind, 'model', ''] as const, [kind, 'effort', ''] as const]));

  const costs: Partial<Record<WorkKind, string>> = { recaps: recapCostText(recaps), supervisor: supervisorCostText(supervisor) };
  const off: Partial<Record<WorkKind, boolean>> = { recaps: recaps === undefined, supervisor: supervisor === undefined };
  const row = (kind: WorkKind) =>
    settings !== undefined && <WorkRow key={kind} kind={kind} settings={settings} onChange={change} onReset={(one) => reset([one])} cost={costs[kind]} off={off[kind] ?? false} />;
  const table = useRef<HTMLDivElement>(null);
  const anyChanged = settings !== undefined && WORK_KINDS.some((kind) => !off[kind] && changed(settings, kind));
  return (
    <PreferencesSection title={PREFERENCE_SECTIONS.work} headed={headed}>
      <div className="work-intro">
        <p className="field-hint">
          {WORK_SECTION_TEXT}
          {settings?.claude !== undefined && <InfoTip text={CLAUDE_DEFAULTS_TEXT} />}
        </p>
        {anyChanged && (
          <Button
            variant="ghost"
            size="sm"
            icon="undo"
            onClick={() => {
              reset(WORK_KINDS.filter((kind) => !off[kind]));
              // Reset all goes once nothing's changed: focus the first cell, so focus stays in the dialog.
              table.current?.querySelector<HTMLSelectElement>('select:not(:disabled)')?.focus();
            }}
          >
            {WORK_TEXT.resetAll}
          </Button>
        )}
      </div>
      {settings === undefined && !failed && <p className="field-hint">{api ? WORK_TEXT.loading : WORK_TEXT.noApi}</p>}
      {failed && (
        <Alert tone="danger" role="alert">
          {WORK_TEXT.failed}
        </Alert>
      )}
      {settings !== undefined && (
        <div className="work-table" ref={table}>
          {/* The columns' names, for the eye: each select is named by its own label (WorkRow). */}
          <div className="work-head" aria-hidden="true">
            <span />
            <span className="work-head-fields">
              <span>Model</span>
              <span>Effort</span>
            </span>
          </div>
          {WORK_KINDS.map(row)}
        </div>
      )}
      {error !== undefined && (
        <Alert tone="danger" role="alert" onDismiss={() => setError(undefined)}>
          {error}
        </Alert>
      )}
    </PreferencesSection>
  );
}

/** The settings the AppShell keeps, which the dialog shows and changes. */
export type PreferencesProps = RepoListPreferencesProps & SessionViewPreferencesProps;

export interface PreferencesDialogProps extends PreferencesProps, WorkPreferencesProps {
  onClose: () => void;
}

/** The dialog's tabs, one per section, in the page's order, left to right (W59's areas). */
const PREFERENCE_TABS = ['repoList', 'sessionView', 'work', 'contextLimits'] as const;
type PreferenceTab = (typeof PREFERENCE_TABS)[number];

/**
 * The dialog: a tab per section (W244; Martyn, 2026-12-09: "I don't like the scroll... tidy things up
 * into tabs inside the modal"), in the Usage dialog's look and the Tabs pattern's keys, opening on
 * Repo list. Every panel stays mounted, hidden but the open one's, so Models and effort loads as the
 * dialog opens and a choice in flight survives a switch.
 */
export function PreferencesDialog({ onClose, groupBy, onGroupBy, backgroundTab, onBackgroundTab, terminalFocus, onTerminalFocus, ...work }: PreferencesDialogProps) {
  const [open, setOpen] = useState<PreferenceTab>('repoList');
  const ids = { tab: useId(), panel: useId() };
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const panels: Record<PreferenceTab, ReactNode> = {
    repoList: <RepoListPreferences headed={false} groupBy={groupBy} onGroupBy={onGroupBy} />,
    sessionView: (
      <SessionViewPreferences headed={false} backgroundTab={backgroundTab} onBackgroundTab={onBackgroundTab} terminalFocus={terminalFocus} onTerminalFocus={onTerminalFocus} />
    ),
    work: <WorkPreferences headed={false} {...work} />,
    // W246: when a session hands off and a sub-agent finishes.
    // W217: what happens once a session has handed off, under the limits that say when.
    // W267: whether a lead hears about its workers, the other server setting on how work is handed on.
    contextLimits: (
      <>
        <ContextLimitPreferences />
        <HandoffModePreferences />
        <LeadNoticePreferences />
      </>
    ),
  };
  return (
    <Dialog title={PREFERENCES_LABEL} subtitle={PREFERENCES_SUBTITLE} size="lg" onClose={onClose} className="preferences-dialog">
      <div className="dialog-tabs preferences-tabs" role="tablist" aria-label={PREFERENCES_LABEL}>
        {PREFERENCE_TABS.map((key, index) => (
          <button
            key={key}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${ids.tab}-${key}`}
            className="session-tab"
            aria-selected={open === key}
            aria-controls={`${ids.panel}-${key}`}
            tabIndex={open === key ? 0 : -1}
            onClick={() => setOpen(key)}
            onKeyDown={(event) => moveTabFocus(event, tabs.current)}
          >
            {PREFERENCE_SECTIONS[key]}
          </button>
        ))}
      </div>
      {/* Every panel in one cell, so the card is as tall as the tallest panel on every tab (Preferences.css, W244). */}
      <div className="preferences-panels">
        {PREFERENCE_TABS.map((key) => (
          <div key={key} className="preferences-panel" role="tabpanel" id={`${ids.panel}-${key}`} aria-labelledby={`${ids.tab}-${key}`} hidden={open !== key}>
            {panels[key]}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
