// The New session dialog (docs/design-system.md, 4: Dialogs): starts a background session with
// `claude --bg` in a directory under a root, with an optional name and model, and the first prompt.
// The API call and the server's checks are M2's (spawn.ts); the dialog repeats the checks so it can
// say what's wrong before sending.
//
// - Fields: Directory, one combobox (W70, W140): the groups' directories and the roots first, then
//   the directories under the roots, fetched once per opening, as the dialog opens, and narrowed as
//   you type (directories.ts). It opens showing its first choice, whose text focus selects, so typing
//   replaces it; while it shows the chosen one, the list offers every directory, as a select would.
//   Name, optional; Profile (W155), which starts on Build and fills Model, Effort and Sub-agents with
//   its own, and shows Customized once any of them changes (Phil, 2026-11-09), keeping the profile's
//   skill, which the line after Sub-agents names; Model, with "Other…" revealing a field, Effort
//   (W119) and Sub-agents (W155), which with a profile that leaves one out, or on its first option,
//   are pitwall's defaults for sessions and their sub-agents, which the first option names once
//   they've loaded, or Claude Code's own, resolved for the directory chosen (W122, modelEffort.ts);
//   and the first prompt. The request names the profile and sends the three fields as shown; the
//   server takes the skill from its own profiles, never from the page. With a root tab open (W38), the
//   directories are that tab's, and a typed one must be in that tab, so the session is listed where
//   it was started from. A chosen directory is sent as its absolute path; a typed one as before, or
//   from a `~/` path under a root.
// - Problems show after the first submit, then follow the typing; a submit puts focus on the first
//   field with one. ⌘/Ctrl + Enter submits from any field.
// - While the request is out, Start session is busy, every other control is aria-disabled, and
//   Escape, Close and the backdrop do nothing.
// - A failure is an inline danger alert at the end of the body. When Claude Code hasn't trusted the
//   directory, it has the command to run, in a command chip with its copy button, or, for a path with
//   a `'` or `\`, which has none, a sentence that says why (W87).
// - Files for the first prompt (W82, spike 008): dropped on the prompt, with a drop target over it
//   while files are dragged over the page, pasted into it, or chosen with Attach files, a native file
//   input behind a real button. Each is checked and uploaded as it's added (attachments.ts), and
//   listed under the prompt (Attachments.tsx). Start session sends the uploaded ones' ids, and is off,
//   saying why, while one is uploading or has failed. A drop anywhere else in the page does nothing,
//   rather than the browser opening the file in pitwall's place. Closing the dialog without starting
//   drops them, and asks the server to remove the uploaded ones.
// - For a pull request (W107, prStart.ts): opened prefilled, with the PR's directory chosen, added to
//   the choices when no group has it, as a new clone's, its name and its prompt, all of which you can
//   change, a subtitle that names the PR, and a notice at the top of the body, as after a clone, which
//   says how to trust the new folder. What was typed is measured against the prefill, so a click on
//   the backdrop still closes it until you change something.
// - From the repo list's selection (W147, D27): + New session opens with the selected repo or
//   directory chosen (newSessionDirectory(), AppShell), never the open session's, and with a view
//   selected, with no directory chosen (`noDirectory`): the field is empty, showing its placeholder,
//   and its list offers every directory. The rest as usual.

import {
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  DEFAULT_PROFILE,
  EFFORT_LEVELS,
  isWorkModel,
  WORK_DEFAULT,
  type DirectoryList,
  type EffortLevel,
  type IndexSnapshot,
  type SpawnRequest,
  type WorkProfile,
  type WorkSettings,
} from '../../../src/shared/protocol.js';
import { ApiContext } from '../api.js';
import { ATTACH_TEXT, attachmentsProblem, draggingFiles, pastedFiles, useAttachments } from '../attachments.js';
import {
  directoryCount,
  directoryOptions,
  withChoices,
  fetchDirectories,
  matchDirectories,
  MAX_SHOWN,
  resolveTypedDirectory,
  typedDirectoryProblem,
  type DirectoryOption,
} from '../directories.js';
import { plainText, shortenHome } from '../format.js';
import {
  claudeChoiceText,
  CUSTOM_PROFILE_TEXT,
  fetchWorkSettings,
  modelInEffect,
  profileHint,
  sessionDefaultText,
  SUBAGENTS_HINT,
  subagentsDefaultText,
} from '../modelEffort.js';
import {
  directoryChoices,
  directoryProblem,
  MAX_PROMPT_LENGTH,
  modelProblem,
  nameProblem,
  promptProblem,
  spawnSession,
  type StartedSession,
} from '../spawn.js';
import { Alert, Detail } from './Alert.js';
import { AttachmentList, DropTarget } from './Attachments.js';
import { Button } from './Button.js';
import { Combobox } from './Combobox.js';
import { CopyCommand } from './CopyCommand.js';
import { Dialog } from './Dialog.js';
import { Icon } from './Icon.js';
import { KeyCaps, modEnter } from './KeyCaps.js';
import { Spinner } from './Spinner.js';
import { Tooltip } from './Tooltip.js';
import { TrustFolder } from './TrustFolder.js';
import '../actions.css';

/** The picker's "type one" choice. No path can contain a NUL, so it can't collide with one. */
const OTHER = '\u0000other';
const MODELS = ['sonnet', 'opus', 'haiku'] as const;
/** The Profile picker's Customized: shown, never chosen. A NUL, so no profile's name can be it. */
const CUSTOM = '\u0000custom';

/** The sentence before the trust command (4: Dialogs, New session dialog). */
export const TRUST_TEXT = "pitwall never trusts a directory for you. Run this in a terminal, accept Claude Code's trust prompt, then start the session again:";
/**
 * For Claude Code's "Added folder not trusted" (W198): the folder is pitwall's attachments folder, which
 * every attachment's folder is in, so trusting it once covers them all. pitwall's trust prompt in the page
 * (W214) runs only in a folder under a root, so it's the command alone.
 */
export const ADDED_TRUST_TEXT =
  "Claude Code doesn't trust pitwall's attachments folder, which this session's files are in. pitwall never trusts a folder for you. Run this in a terminal once, accept Claude Code's trust prompt, then start the session again:";
/** The notice beside the files, before Start session, when Claude Code's config doesn't show the attachments folder as trusted (W198). */
export const ATTACH_UNTRUSTED_TEXT = {
  title: 'Claude Code may refuse these files',
  /** In a repository (`inRepo`) the second sentence goes: the repo text says why there's no command. */
  body: (folder: string, inRepo = false) =>
    `Its config doesn't show pitwall's attachments folder, ${folder}, as trusted, so a session started with files would fail.${inRepo ? '' : ' Trust it once and every later upload is covered: start claude in that folder and accept its trust prompt.'}`,
  command: 'Run this in a terminal:',
  /** When the folder is inside a git repository (W198's review, L1): no command, since Claude Code's trust prompt there trusts the whole repository. */
  repo: (repo: string) =>
    `It's inside the git repository ${repo}, so Claude Code's trust prompt there would trust that whole repository, and pitwall gives no command for it. Set PITWALL_HOME outside a repository, or trust the repository yourself if you mean to.`,
} as const;
/**
 * In its place for a 422 with no command, a directory whose path has a `'` or `\`, which zsh and bash
 * read one way inside single quotes and fish another (W87). pitwall's own words, after Claude Code's
 * line, so as text, with the `'` and `\` in code style.
 */
export const NO_TRUST_COMMAND_TEXT = "pitwall never trusts a directory for you, and there's no command to copy for this one: its path has a ' or \\, which shells don't all read the same way.";

type Failure = { kind: 'refused'; error: string; hint?: string; status?: number; folder?: string; repo?: string } | { kind: 'failed'; error: string };

/** NO_TRUST_COMMAND_TEXT, with its `'` and `\` in code style: the same text. */
function NoTrustCommand() {
  const [before, rest] = NO_TRUST_COMMAND_TEXT.split(" ' or \\, ") as [string, string];
  return (
    <p className="spawn-trust">
      {before} <code>&apos;</code> or <code>\</code>, {rest}
    </p>
  );
}

/** The directory list, fetched as the dialog opens. */
type Listing = { kind: 'idle' } | { kind: 'loading' } | { kind: 'ready'; list: DirectoryList } | { kind: 'failed' };

/** What the field says under the list while it loads, when it's cut short, and when nothing matches (4: Combobox). */
export const DIRECTORY_TEXT = {
  loading: 'Loading directories…',
  failed: "Couldn't list the directories. Type a path.",
  truncated: 'Not every directory is listed. You can type a path.',
  none: 'No directories match. A typed path still works.',
  empty: 'No directories to list. You can type a path.',
  narrow: 'Keep typing to narrow them.',
} as const;

/** What the dialog opens with: a PR's directory, name and prompt (W107), or the selected group's directory (W147), each one you can change. */
export interface NewSessionPrefill {
  /** Absolute: chosen in Directory, and added to its choices when no group has it, as a new clone's or a worktree's. */
  cwd: string;
  name?: string;
  prompt?: string;
}

export interface NewSessionDialogProps {
  /** For the roots and the groups' directories. */
  snapshot: Pick<IndexSnapshot, 'roots' | 'groups'>;
  onClose: () => void;
  /** The server started a session, from `request`. The dialog is done; the caller closes it. */
  onStarted: (started: StartedSession, request: SpawnRequest) => void;
  /** With two or more roots, the open root tab, whose directories alone it offers (W38). */
  tab?: string | undefined;
  /** Opened for a pull request (W107), or with a repo or directory selected (W147): the fields it starts with. */
  prefill?: NewSessionPrefill | undefined;
  /** Without a prefilled directory, opens with none chosen, as from a view (W147), not the first choice. */
  noDirectory?: boolean | undefined;
  /** In place of the subtitle, as one that names the pull request. */
  subtitle?: ReactNode;
  /** At the top of the body: what happened before it opened, such as a clone, and what to do next. */
  notice?: ReactNode;
  /**
   * Start a worker… (W218 piece 2): the lead's session id and the name its paragraph showed, sent as the
   * request's `lead` and `leadName`, so the server adds its own paragraph about the lead to the first
   * prompt, and starts nothing if the name is no longer the one shown (the review's F3). Never the text.
   */
  lead?: { id: string; name: string } | undefined;
  /** Why Start session waits, such as Start a worker…'s paragraph still loading: it's off until this is undefined. */
  waiting?: string | undefined;
  /** New session's Role, Lead (W261): sent as the request's `role`, so the server adds its lead paragraph and marks the job a lead. */
  role?: 'lead' | undefined;
  /** New session's Role control (W261, StartWorkerDialog.tsx), after Name: a session's role, and what it adds to the first prompt. */
  roleField?: ReactNode;
  /** Why Start session refuses, said when it's pressed, such as a Worker of lead that isn't a lead any more (W261). */
  blocked?: string | undefined;
}

/**
 * The lines under the directory list: loading, how many of how many, none to list or none match, and
 * not every one listed. `listed` is how many the root or roots offer, `total` how many match.
 */
function directoryStatus(listing: Listing, truncated: boolean, listed: number, total: number) {
  if (listing.kind === 'loading') {
    return (
      <p className="combobox-status-line">
        <Spinner /> {DIRECTORY_TEXT.loading}
      </p>
    );
  }
  if (listing.kind !== 'ready') return undefined;
  const lines: string[] = [];
  if (listed === 0) lines.push(DIRECTORY_TEXT.empty);
  else if (total === 0) lines.push(DIRECTORY_TEXT.none);
  else if (total > MAX_SHOWN) lines.push(`${MAX_SHOWN} of ${total.toLocaleString('en')}. ${DIRECTORY_TEXT.narrow}`);
  if (truncated) lines.push(DIRECTORY_TEXT.truncated);
  if (lines.length === 0) return undefined;
  return lines.map((line) => (
    <p key={line} className="combobox-status-line">
      {line}
    </p>
  ));
}

/** What a screen reader hears once the typing stops: the same, with the count always. */
function directoryAnnouncement(listing: Listing, truncated: boolean, listed: number, total: number): string | undefined {
  if (listing.kind === 'loading') return DIRECTORY_TEXT.loading;
  const count =
    listed === 0
      ? 'No directories to list.'
      : total === 0
      ? 'No directories match.'
      : total > MAX_SHOWN
        ? `${MAX_SHOWN} of ${directoryCount(total)}. ${DIRECTORY_TEXT.narrow}`
        : `${directoryCount(total)}.`;
  return truncated ? `${count} Not every directory is listed.` : count;
}

export function NewSessionDialog({ snapshot, onClose, onStarted, tab, prefill, noDirectory = false, subtitle, notice, lead, waiting, role, blocked, roleField }: NewSessionDialogProps) {
  const api = useContext(ApiContext);
  const ids = { dir: useId(), name: useId(), profile: useId(), model: useId(), customModel: useId(), effort: useId(), subagents: useId(), prompt: useId() };
  const alive = useRef(true);
  const submitting = useRef(false);
  // The last request sent, which Trust this folder… sends again once Claude Code has trusted the folder (W214).
  const lastRequest = useRef<SpawnRequest | undefined>(undefined);

  // A prefilled directory no group has, as a new clone or a worktree, goes first.
  const prefilledCwd = prefill?.cwd;
  const choices = useMemo(() => {
    const listed = directoryChoices(snapshot, tab);
    if (prefilledCwd === undefined || listed.some((choice) => choice.path === prefilledCwd)) return listed;
    return [{ path: prefilledCwd, label: shortenHome(prefilledCwd) }, ...listed];
  }, [snapshot, tab, prefilledCwd]);
  // The roots it offers directories under: the open tab's, or every one.
  const roots = tab === undefined ? snapshot.roots : [tab];
  // The directory it opens with: the prefill's, none with `noDirectory`, or the first choice. Taken once, as it opens.
  const [first] = useState(() => (prefilledCwd === undefined && noDirectory ? undefined : choices.find((choice) => choice.path === (prefilledCwd ?? choices[0]?.path))));
  const [customDir, setCustomDir] = useState(first?.label ?? '');
  // The option chosen from the list, or the first, while the field still shows it.
  const [accepted, setAccepted] = useState<{ label: string; path: string } | undefined>(first);
  const [listing, setListing] = useState<Listing>({ kind: 'idle' });
  const listAbort = useRef<AbortController | undefined>(undefined);
  const [name, setName] = useState(prefill?.name ?? '');
  const [modelChoice, setModelChoice] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [effort, setEffort] = useState<'' | EffortLevel | typeof WORK_DEFAULT>('');
  // The sub-agents' default model (W155): '' for pitwall's default for them, or Claude Code's.
  const [subagents, setSubagents] = useState('');
  // pitwall's defaults for sessions (W119), for the first options' words. Without them, "Default".
  // With the directory they were asked for (W122), so an answer for an earlier choice never shows.
  const [loadedWork, setWork] = useState<{ settings: WorkSettings; dir: string | undefined }>();
  // The work profiles (W155), from the first answer, and the one picked: Build, until the answer
  // says there's no such profile. The Profile field shows only once they've loaded. Picking one fills Model, Effort and Sub-agents, as does the first
  // answer, unless one of them was changed before it came.
  const [profiles, setProfiles] = useState<WorkProfile[]>();
  const [picked, setPicked] = useState<string | undefined>(DEFAULT_PROFILE);
  const changedWork = useRef(false);
  // The latest answer for any directory: its profiles and defaults for sessions don't depend on it.
  const [latestWork, setLatestWork] = useState<WorkSettings>();
  const [prompt, setPrompt] = useState(prefill?.prompt ?? '');
  const [busy, setBusy] = useState(false);
  // Problems show once a submit has been tried, then follow the typing.
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const attachments = useAttachments(api);
  // Files dragged over the page, and whether they're over the prompt, where they can be dropped.
  const [drag, setDrag] = useState<'none' | 'page' | 'target'>('none');
  const dropTarget = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachButton = useRef<HTMLButtonElement>(null);
  const fileList = useRef<HTMLUListElement>(null);
  // After Remove or Try again, the row whose Remove takes focus, by its place in the list.
  const focusRow = useRef<number | undefined>(undefined);
  const busyNow = useRef(busy);
  busyNow.current = busy;
  const { add: addFiles } = attachments;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      listAbort.current?.abort();
    };
  }, []);

  /** Fetches the directory list, once per opening of the dialog. */
  const listDirectories = () => {
    if (listing.kind !== 'idle') return;
    if (!api) {
      setListing({ kind: 'failed' });
      return;
    }
    const controller = new AbortController();
    listAbort.current = controller;
    setListing({ kind: 'loading' });
    void fetchDirectories(api, controller.signal).then((list) => {
      // An aborted request, as when the dialog closed, says nothing.
      if (alive.current && !controller.signal.aborted) setListing(list ? { kind: 'ready', list } : { kind: 'failed' });
    });
  };


  // Once, as the dialog opens: focus starts in the field.
  useEffect(() => {
    listDirectories();
  }, []);

  // Files dragged over the page while the dialog is open: the drop target shows over the prompt, a
  // drop on it attaches them, and a drop anywhere else does nothing, rather than the browser opening
  // the file in pitwall's place. Enters and leaves are counted, since each element fires its own,
  // over the dialog's backdrop, which covers the page (and in the gallery, its own specimen alone).
  useEffect(() => {
    let depth = 0;
    const within = (event: DragEvent, element: Element | null | undefined) => event.target instanceof Node && element?.contains(event.target) === true;
    const onTarget = (event: DragEvent) => within(event, dropTarget.current);
    const overDialog = (event: DragEvent) => within(event, dropTarget.current?.closest('.dialog-backdrop'));
    const enter = (event: DragEvent) => {
      if (!draggingFiles(event.dataTransfer) || !overDialog(event)) return;
      depth += 1;
      setDrag(onTarget(event) && !busyNow.current ? 'target' : 'page');
    };
    const leave = (event: DragEvent) => {
      if (!draggingFiles(event.dataTransfer) || !overDialog(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDrag('none');
    };
    const over = (event: DragEvent) => {
      if (!draggingFiles(event.dataTransfer)) return;
      event.preventDefault();
      const here = onTarget(event) && !busyNow.current;
      if (event.dataTransfer) event.dataTransfer.dropEffect = here ? 'copy' : 'none';
      if (overDialog(event)) setDrag(here ? 'target' : 'page');
    };
    const drop = (event: DragEvent) => {
      if (!draggingFiles(event.dataTransfer)) return;
      event.preventDefault();
      depth = 0;
      setDrag('none');
      if (onTarget(event) && !busyNow.current) addFiles([...(event.dataTransfer?.files ?? [])]);
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragleave', leave);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, [addFiles]);

  // Files added: the last one's row is scrolled into the body's view, the least that shows it.
  const listed = useRef(0);
  useEffect(() => {
    const count = attachments.items.length;
    if (count > listed.current) fileList.current?.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
    listed.current = count;
  }, [attachments.items.length]);

  // Remove takes its row away, and Try again its own button: focus goes to the Remove of the row now
  // in that place, the next one, or else to Attach files.
  useEffect(() => {
    const index = focusRow.current;
    if (index === undefined) return;
    focusRow.current = undefined;
    const next = fileList.current?.querySelectorAll<HTMLElement>('.attachment-remove')[index];
    (next ?? attachButton.current)?.focus();
  }, [attachments.items]);

  const walked = useMemo(() => (listing.kind === 'ready' ? directoryOptions(listing.list, snapshot.roots, tab) : undefined), [listing, snapshot.roots, tab]);
  const offered = useMemo(() => withChoices(choices, walked?.options ?? [], snapshot.roots), [choices, walked, snapshot.roots]);
  // The field shows the chosen directory, untrimmed: the list offers every one, as a select would.
  const showingChosen = accepted !== undefined && customDir === accepted.label;
  const matches = useMemo(() => matchDirectories(offered, showingChosen ? '' : customDir), [offered, showingChosen, customDir]);
  const comboOptions = useMemo(
    () => matches.shown.map((option): DirectoryOption & { marker: string | undefined } => ({ ...option, marker: option.repo ? 'repo' : undefined })),
    [matches],
  );

  const typed = customDir.trim();
  // The chosen option's path only while the field shows exactly its label, untrimmed, so what's sent is what's shown.
  const cwd = showingChosen ? accepted.path : resolveTypedDirectory(typed, snapshot.roots);
  const model = modelChoice === OTHER ? customModel.trim() : modelChoice;

  // The defaults for sessions (W119), and Claude Code's own for the directory chosen (W122), whose
  // project settings can change them: as the dialog opens, then a quarter second after the directory
  // last changed, so typing one doesn't ask at each key. Only a directory without a problem is sent;
  // the server checks it again, and reads none it doesn't find under a root. Until the answer for the
  // directory chosen comes, or when it fails, the first options say "Default", which the server still
  // applies.
  const settingsDir = directoryProblem(cwd, snapshot.roots, tab) === undefined ? cwd : undefined;
  const firstFetch = useRef(true);
  const profilesLoaded = useRef(false);
  /** Model, Effort and Sub-agents as `profile` has them: each it leaves out on its first option, pitwall's defaults. */
  const fill = (profile: WorkProfile) => {
    setModelChoice(profile.model ?? '');
    setCustomModel('');
    setEffort(profile.effort ?? '');
    setSubagents(profile.subagentModel ?? '');
  };
  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    const load = () =>
      void fetchWorkSettings(api, controller.signal, settingsDir).then((loaded) => {
        if (loaded === undefined || controller.signal.aborted) return;
        // An answer that read another directory's project settings is someone else's: leave it.
        if (loaded.claude?.dir !== undefined && loaded.claude.dir !== settingsDir) return;
        setWork({ settings: loaded, dir: settingsDir });
        setLatestWork(loaded);
        if (!profilesLoaded.current) {
          profilesLoaded.current = true;
          const list = loaded.profiles ?? [];
          setProfiles(list);
          const first = list.find((profile) => profile.name === DEFAULT_PROFILE);
          if (first === undefined) setPicked(undefined);
          else if (!changedWork.current) fill(first);
        }
      });
    if (firstFetch.current) {
      firstFetch.current = false;
      load();
      return () => controller.abort();
    }
    const timer = setTimeout(load, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [api, settingsDir]);
  // Only the answer for the directory chosen now: until it comes, or when it fails, "Default", never
  // the last directory's.
  const work = loadedWork !== undefined && loadedWork.dir === settingsDir ? loadedWork.settings : undefined;
  const defaults = work?.effective.session;
  const pickedProfile = picked === undefined ? undefined : profiles?.find((profile) => profile.name === picked);
  // Customized: the model, effort or sub-agents' model isn't the profile's any more. Its skill still applies.
  const custom =
    pickedProfile !== undefined &&
    (model !== (pickedProfile.model ?? '') || effort !== (pickedProfile.effort ?? '') || subagents !== (pickedProfile.subagentModel ?? ''));
  // The profile's skill, which Customized keeps, on a line after Sub-agents.
  const hint = pickedProfile === undefined ? undefined : profileHint(pickedProfile, custom);
  const subagentDefault = work?.effective.subagents.model;
  // The models offered: the aliases, and any other a profile names, such as Build's claude-opus-5-5, so filling one never needs "Other…".
  const named = (profiles ?? []).flatMap((profile) => [profile.model, profile.subagentModel]);
  const extra = (one: string | undefined): one is string => one !== undefined && one !== WORK_DEFAULT && !(MODELS as readonly string[]).includes(one);
  const models = [...MODELS, ...new Set((profiles ?? []).map((profile) => profile.model).filter(extra))];
  // Sub-agents' the same, as far as CLAUDE_CODE_SUBAGENT_MODEL takes them: no opusplan or [1m] (W119).
  const subagentModels = [...MODELS, ...new Set(named.filter(extra))].filter((one) => isWorkModel(one, 'subagents'));
  // The model a session would run on, for its effort's default: the choice, else the default's.
  const effortModel = modelChoice === '' ? undefined : modelChoice === OTHER ? model || undefined : modelChoice;
  const problems = {
    cwd: showingChosen ? directoryProblem(cwd, snapshot.roots, tab) : typedDirectoryProblem(typed, cwd, snapshot.roots, tab),
    name: nameProblem(name),
    model: modelChoice === OTHER && model === '' ? 'Type a model alias, or choose the default.' : modelProblem(model),
    prompt: promptProblem(prompt),
    attachments: attachmentsProblem(attachments.pending, attachments.failed),
  };
  const shown: Partial<typeof problems> = checked ? problems : {};
  // Something typed, or a file added: a click on the backdrop leaves the dialog open. A prefill isn't typing.
  const dirty =
    customDir !== (first?.label ?? '') || name !== (prefill?.name ?? '') || customModel !== '' || prompt !== (prefill?.prompt ?? '') || attachments.items.length > 0;
  // Why Start session is off: what it waits for, or a file uploading or failed. Busy says so itself, with its label.
  const startOff = busy ? undefined : (waiting ?? problems.attachments);

  const submit = async () => {
    if (submitting.current || waiting !== undefined) return;
    setChecked(true);
    const firstProblem = (['cwd', 'name', 'model', 'prompt', 'attachments'] as const).find((field) => problems[field] !== undefined);
    if (firstProblem === 'attachments') {
      // The list, described by the problem, rather than a row's Remove, which a second Enter would press.
      fileList.current?.focus();
      return;
    }
    if (firstProblem) {
      const target = { cwd: ids.dir, name: ids.name, model: ids.customModel, prompt: ids.prompt }[firstProblem];
      document.getElementById(target)?.focus();
      return;
    }
    if (blocked !== undefined) {
      setFailure({ kind: 'failed', error: blocked });
      return;
    }
    if (!api) {
      setFailure({ kind: 'failed', error: "Sessions can't be started from here." });
      return;
    }
    const request: SpawnRequest = { cwd, prompt };
    if (name !== '') request.name = name;
    // The profile by name (W155), only once the profiles have loaded: before that, or if they never do,
    // the fields show pitwall's defaults, so none is sent and the server applies those. Its skill is
    // the server's; the three fields go as shown (Phil, 2026-11-09).
    if (pickedProfile !== undefined) request.profile = pickedProfile.name;
    // A field on its first option is pitwall's defaults for sessions. With a profile that sets the field,
    // that has to be said, or the server would take the profile's: the defaults' value, or Claude Code's.
    const session = latestWork?.effective.session;
    if (model !== '') request.model = model;
    else if (request.profile !== undefined && pickedProfile?.model !== undefined) request.model = session?.model ?? WORK_DEFAULT;
    if (effort !== '') request.effort = effort;
    else if (request.profile !== undefined && pickedProfile?.effort !== undefined) request.effort = session?.effort ?? WORK_DEFAULT;
    if (subagents !== '') request.subagentModel = subagents;
    else if (request.profile !== undefined && pickedProfile?.subagentModel !== undefined) request.subagentModel = latestWork?.effective.subagents.model ?? WORK_DEFAULT;
    if (attachments.ids.length > 0) request.attachments = [...attachments.ids];
    if (lead !== undefined) {
      request.lead = lead.id;
      request.leadName = lead.name;
    }
    if (role === 'lead') request.role = 'lead';
    await send(request);
  };

  /**
   * Sends `request`, as Start session built it, or again, unchanged, once Claude Code has trusted the
   * folder from the card (W214): its answer is the proof, and a second 422 brings the card back.
   */
  const send = async (request: SpawnRequest) => {
    if (submitting.current || !api) return;
    lastRequest.current = request;
    submitting.current = true;
    setBusy(true);
    setFailure(undefined);
    const outcome = await spawnSession(api, request);
    submitting.current = false;
    if (!alive.current) return;
    setBusy(false);
    switch (outcome.kind) {
      case 'started':
        // Its files are the session's now: closing mustn't ask the server to remove them.
        attachments.started();
        onStarted({ shortId: outcome.shortId, name: outcome.name }, request);
        return;
      case 'refused':
        setFailure(outcome);
        return;
      case 'failed':
        setFailure({ kind: 'failed', error: outcome.error });
        return;
      case 'unauthorized':
        // The app has already replaced the dashboard with the token notice.
        return;
    }
  };

  // ⌘/Ctrl + Enter starts the session from any field (6.2).
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    void submit();
  };

  /** While the request is out, the fields keep what they have. */
  const edit = (set: (value: string) => void) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    if (!busy) set(event.target.value);
  };
  const disabled = { 'aria-disabled': busy || undefined };
  /** A change to Model, Effort or Sub-agents: the first answer's profile no longer fills them over it. */
  const changeWork = (set: (value: string) => void) => (value: string) => {
    changedWork.current = true;
    set(value);
  };
  const describedBy = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ') || undefined;
  const keys = modEnter();
  const filesProblem = `${ids.prompt}-files-problem`;

  /** Files pasted into the prompt are attached; text, or text that came with files, pastes as text (pastedFiles). */
  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(event.clipboardData);
    if (!files) return;
    event.preventDefault();
    if (!busy) attachments.add(files);
  };
  const chooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // Emptied, so choosing the same file again is a change too.
    event.target.value = '';
    if (!busy) attachments.add(files);
  };
  const removeFile = (key: string) => {
    focusRow.current = attachments.items.findIndex((item) => item.key === key);
    attachments.remove(key);
  };
  const retryFile = (key: string) => {
    focusRow.current = attachments.items.findIndex((item) => item.key === key);
    attachments.retry(key);
  };

  return (
    <Dialog
      title="New session"
      subtitle={
        subtitle ?? (
          <>
            Starts a background session with <code>claude --bg</code>, which you can open from the list.
          </>
        )
      }
      onClose={onClose}
      busy={busy}
      dirty={dirty}
      onSubmit={() => void submit()}
      onKeyDown={onKeyDown}
      className="new-session"
      footerMeta={
        <>
          <KeyCaps keys={keys.keys} label={keys.label} /> to start
        </>
      }
      actions={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Tooltip content={startOff} relation="description">
            <Button type="submit" variant="primary" disabled={startOff !== undefined} busy={busy} busyLabel="Starting…">
              Start session
            </Button>
          </Tooltip>
        </>
      }
    >
      {notice}
      <div className="field">
        <label className="field-label" htmlFor={ids.dir}>
          Directory
        </label>
        <Combobox
          id={ids.dir}
          label="Directory"
          listLabel="Directories"
          placeholder={`${roots[0] === undefined ? '' : shortenHome(roots[0])}/…`}
          value={customDir}
          onInput={setCustomDir}
          options={comboOptions}
          onAccept={(option) => {
            setCustomDir(option.label);
            setAccepted({ label: option.label, path: option.path });
          }}
          status={directoryStatus(listing, walked?.truncated ?? false, offered.length, matches.total)}
          announcement={directoryAnnouncement(listing, walked?.truncated ?? false, offered.length, matches.total)}
          selectOnFocus={showingChosen}
          // Typing part of a directory then Enter takes the best match (W142). Not while the text is
          // the chosen one, typed back to it: the list then offers every directory, unnarrowed.
          autoSelect={!showingChosen}
          chevron
          busy={busy}
          invalid={shown.cwd !== undefined}
          describedBy={describedBy(`${ids.dir}-roots`, listing.kind === 'failed' && `${ids.dir}-list`, shown.cwd && `${ids.dir}-problem`)}
        />
        <p className="field-hint" id={`${ids.dir}-roots`}>
          Under {roots.map((root) => plainText(shortenHome(root))).join(' or ')}.
        </p>
        {listing.kind === 'failed' && (
          <p className="field-hint" id={`${ids.dir}-list`}>
            {DIRECTORY_TEXT.failed}
          </p>
        )}
        {shown.cwd && (
          <p className="field-problem" id={`${ids.dir}-problem`}>
            {shown.cwd}
          </p>
        )}
      </div>

      <div className="field">
        <label className="field-label" htmlFor={ids.name}>
          Name <span className="field-optional">optional</span>
        </label>
        <input
          id={ids.name}
          type="text"
          className="field-input"
          maxLength={64}
          autoComplete="off"
          spellCheck={false}
          placeholder="Claude Code names it from the prompt"
          value={name}
          onChange={edit(setName)}
          readOnly={busy}
          {...disabled}
          aria-invalid={shown.name !== undefined || undefined}
          aria-describedby={describedBy(shown.name && `${ids.name}-problem`)}
        />
        {shown.name && (
          <p className="field-problem" id={`${ids.name}-problem`}>
            {shown.name}
          </p>
        )}
      </div>

      {roleField}

      {/* Only once the profiles have loaded: before that, or if they never do, none is sent (W155). */}
      {pickedProfile !== undefined && (
        <div className="field">
          <label className="field-label" htmlFor={ids.profile}>
            Profile
          </label>
          <span className="select">
            <select
              id={ids.profile}
              className="select-input"
              value={custom ? CUSTOM : picked}
              onChange={edit((value) => {
                const profile = profiles?.find((one) => one.name === value);
                if (profile === undefined) return;
                setPicked(profile.name);
                fill(profile);
              })}
              aria-describedby={hint === undefined ? undefined : `${ids.profile}-hint`}
              {...disabled}
            >
              {(profiles ?? []).map((profile) => (
                <option key={profile.name} value={profile.name}>
                  {profile.name}
                </option>
              ))}
              {custom && (
                <option value={CUSTOM} disabled>
                  {CUSTOM_PROFILE_TEXT}
                </option>
              )}
            </select>
            <Icon name="select" className="select-icon" />
          </span>
        </div>
      )}

      <div className="field">
        <label className="field-label" htmlFor={ids.model}>
          Model <span className="field-optional">optional</span>
        </label>
        <span className="select">
          <select id={ids.model} className="select-input" value={modelChoice} onChange={edit(changeWork(setModelChoice))} {...disabled}>
            <option value="">{sessionDefaultText(work, 'model')}</option>
            {((defaults?.model !== undefined && defaults.model !== WORK_DEFAULT) || modelChoice === WORK_DEFAULT) && (
              <option value={WORK_DEFAULT}>{claudeChoiceText(work, 'session', 'model')}</option>
            )}
            {models.map((alias) => (
              <option key={alias} value={alias}>
                {alias}
              </option>
            ))}
            <option value={OTHER}>Other…</option>
          </select>
          <Icon name="select" className="select-icon" />
        </span>
        {modelChoice === OTHER && (
          <input
            id={ids.customModel}
            type="text"
            className="field-input mono"
            aria-label="Model alias or full name"
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            value={customModel}
            onChange={edit(changeWork(setCustomModel))}
            readOnly={busy}
            {...disabled}
            aria-invalid={shown.model !== undefined || undefined}
            aria-describedby={describedBy(shown.model && `${ids.model}-problem`)}
          />
        )}
        {shown.model && (
          <p className="field-problem" id={`${ids.model}-problem`}>
            {shown.model}
          </p>
        )}
      </div>

      <div className="field">
        <label className="field-label" htmlFor={ids.effort}>
          Effort <span className="field-optional">optional</span>
        </label>
        <span className="select">
          <select id={ids.effort} className="select-input" value={effort} onChange={edit(changeWork((value) => setEffort(value as typeof effort)))} {...disabled}>
            <option value="">{sessionDefaultText(work, 'effort', effortModel)}</option>
            {((defaults?.effort !== undefined && defaults.effort !== WORK_DEFAULT) || effort === WORK_DEFAULT) && (
              <option value={WORK_DEFAULT}>{claudeChoiceText(work, 'session', 'effort', effortModel ?? (work === undefined ? undefined : modelInEffect(work, 'session')))}</option>
            )}
            {EFFORT_LEVELS.map((level) => (
              <option key={level} value={level}>
                {level}
              </option>
            ))}
          </select>
          <Icon name="select" className="select-icon" />
        </span>
      </div>

      <div className="field">
        <label className="field-label" htmlFor={ids.subagents}>
          Sub-agents <span className="field-optional">optional</span>
        </label>
        <span className="select">
          <select
            id={ids.subagents}
            className="select-input"
            value={subagents}
            onChange={edit(changeWork(setSubagents))}
            aria-describedby={`${ids.subagents}-hint`}
            {...disabled}
          >
            <option value="">{subagentsDefaultText(work)}</option>
            {((subagentDefault !== undefined && subagentDefault !== WORK_DEFAULT) || subagents === WORK_DEFAULT) && (
              <option value={WORK_DEFAULT}>{claudeChoiceText(work, 'subagents', 'model')}</option>
            )}
            {subagentModels.map((alias) => (
              <option key={alias} value={alias}>
                {alias}
              </option>
            ))}
          </select>
          <Icon name="select" className="select-icon" />
        </span>
        <p className="field-hint" id={`${ids.subagents}-hint`}>
          {SUBAGENTS_HINT}
        </p>
        {hint !== undefined && (
          <p className="field-hint" id={`${ids.profile}-hint`}>
            {hint}
          </p>
        )}
      </div>

      <div className="field">
        <label className="field-label" htmlFor={ids.prompt}>
          First prompt
        </label>
        <div className="prompt-drop" ref={dropTarget}>
          <textarea
            id={ids.prompt}
            className="field-input field-prompt"
            rows={6}
            maxLength={MAX_PROMPT_LENGTH}
            value={prompt}
            onChange={edit(setPrompt)}
            onPaste={paste}
            readOnly={busy}
            {...disabled}
            aria-invalid={shown.prompt !== undefined || undefined}
            aria-describedby={describedBy(shown.prompt && `${ids.prompt}-problem`)}
          />
          {drag !== 'none' && !busy && <DropTarget over={drag === 'target'} />}
        </div>
        {shown.prompt && (
          <p className="field-problem" id={`${ids.prompt}-problem`}>
            {shown.prompt}
          </p>
        )}
        {attachments.items.length > 0 && (
          <AttachmentList
            ref={fileList}
            items={attachments.items}
            onRemove={removeFile}
            onRetry={retryFile}
            busy={busy}
            describedBy={describedBy(shown.attachments && filesProblem)}
          />
        )}
        <div className="attach-row">
          <Button ref={attachButton} size="sm" icon="attach" disabled={busy} aria-describedby={`${ids.prompt}-files`} onClick={() => fileInput.current?.click()}>
            Attach files
          </Button>
          {/* No accept: a picker filtering by type would hide source files with no type of their own, such as a Go file. */}
          <input ref={fileInput} type="file" multiple hidden tabIndex={-1} onChange={chooseFiles} />
          <p className="field-hint" id={`${ids.prompt}-files`}>
            {ATTACH_TEXT.hint}
          </p>
        </div>
        {shown.attachments && (
          <p className="field-problem" id={filesProblem}>
            {shown.attachments}
          </p>
        )}
        {attachments.items.length > 0 && attachments.untrusted !== undefined && (
          <Alert tone="warning" title={ATTACH_UNTRUSTED_TEXT.title} className="attach-untrusted">
            {ATTACH_UNTRUSTED_TEXT.body(plainText(attachments.untrusted.folder), attachments.untrusted.repo !== undefined)}
            {attachments.untrusted.repo !== undefined && <p className="spawn-trust">{ATTACH_UNTRUSTED_TEXT.repo(plainText(attachments.untrusted.repo))}</p>}
            {attachments.untrusted.hint !== undefined && (
              <>
                <p className="spawn-trust">{ATTACH_UNTRUSTED_TEXT.command}</p>
                <CopyCommand command={attachments.untrusted.hint} />
              </>
            )}
          </Alert>
        )}
        {/* There from the start, empty, so what each file comes to is announced; two taking turns, so a sentence said twice is read twice. */}
        {attachments.announcements.map((text, region) => (
          <p key={region} className="visually-hidden" role="status">
            {text}
          </p>
        ))}
      </div>

      {failure && (
        <Alert tone="danger" role="alert" className="spawn-failure">
          {failure.kind === 'refused' ? (
            <>
              Couldn&apos;t start the session. <Detail>{plainText(failure.error)}</Detail>
            </>
          ) : (
            plainText(failure.error)
          )}
          {failure.kind === 'refused' && failure.hint !== undefined && failure.folder !== undefined && (
            <>
              <p className="spawn-trust">{ADDED_TRUST_TEXT}</p>
              <CopyCommand command={failure.hint} />
            </>
          )}
          {failure.kind === 'refused' && failure.hint !== undefined && failure.folder === undefined && (
            <>
              <p className="spawn-trust">{TRUST_TEXT}</p>
              <CopyCommand command={failure.hint} />
              {lastRequest.current !== undefined && (
                <TrustFolder
                  cwd={lastRequest.current.cwd}
                  onTrusted={() => {
                    const request = lastRequest.current;
                    if (request) void send(request);
                  }}
                />
              )}
            </>
          )}
          {failure.kind === 'refused' && failure.hint === undefined && failure.repo !== undefined && <p className="spawn-trust">{ATTACH_UNTRUSTED_TEXT.repo(plainText(failure.repo))}</p>}
          {failure.kind === 'refused' && failure.hint === undefined && failure.repo === undefined && failure.status === 422 && <NoTrustCommand />}
        </Alert>
      )}
    </Dialog>
  );
}
