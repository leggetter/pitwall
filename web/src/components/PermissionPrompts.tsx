// A session's permission prompts, answered from the page (W263; docs/design-system.md, 4: Permission
// prompts): a card for each, in Needs you over its rows and in the Session view under its header, with the
// tool, its whole input and Allow and Deny.
//
// - The card shows every field of the input, exactly as it goes: a character that wouldn't show as itself is
//   drawn as its code, as on the supervisor's drafts (ExactText), and a field taller than its box says how
//   long it is. The input is the session's, untrusted: text in <bdi>, never markdown or a link.
// - It says whether the session's transcript has the same call, and when the session has several prompts.
// - Allow and Deny are off for ARM_MS each time the cards change, so a click meant for a card that has just
//   gone can't land on the one that took its place.
// - And when a card goes, the others take no answer until you've seen their heading again: a click before that
//   goes to the heading.
// - After a click the card stays busy until the snapshot drops it, or STUCK_MS passes.
// - Focus in a card that goes moves to the next card's heading, or the last's, else to the caller's onEmpty.
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PermissionAnswer } from '../../../src/shared/protocol.js';
import { visibleParts, visibleString } from '../../../src/shared/hiddenText.js';
import { ApiContext } from '../api.js';
import { plainText } from '../format.js';
import {
  answerPermission,
  cardsMoved,
  inputFields,
  inputLengthNote,
  MATCHES_NOTE,
  NO_INPUT,
  NOT_FOUND_NOTE,
  PERMISSION_GONE,
  PERMISSION_NOTE,
  PERMISSION_UNANSWERED,
  PERMISSIONS_LABEL,
  permissionTitle,
  severalNote,
  SUBAGENT_NOTE,
  type InputField,
  type ListedPermissionPrompt,
} from '../permissionPrompts.js';
import { Alert } from './Alert.js';
import { ExactText, hiddenNote, STUCK_MS } from './ApprovalCards.js';
import { Button } from './Button.js';
import { ScrollBox, useOverflowing } from './ScrollBox.js';
import { Timestamp } from './Timestamp.js';
import './PermissionPrompts.css';

/** How long Allow and Deny stay off after the cards change. */
export const ARM_MS = 500;
/** How much of a card's heading counts as seen. */
const HEADING_SEEN = 0.9;

export interface PermissionPromptsProps {
  items: readonly ListedPermissionPrompt[];
  /** In Needs you: opens the session. Without it, the cards are in the session's own view, and don't name it. */
  onOpen?: ((sessionId: string) => void) | undefined;
  /** The last card went with focus in it. */
  onEmpty?: (() => void) | undefined;
}

export function PermissionPrompts({ items, onOpen, onEmpty }: PermissionPromptsProps) {
  const headingId = useId();
  const root = useRef<HTMLElement>(null);
  const ids = items.map((item) => item.prompt.id).join(' ');
  // What moves the buttons: a card that comes or goes, or its transcript line changing.
  const layout = items.map((item) => `${item.prompt.id}:${item.prompt.inTranscript}`).join(' ');
  const [armedFor, setArmedFor] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => setArmedFor(layout), ARM_MS);
    return () => clearTimeout(timer);
  }, [layout]);

  // How many times the cards have moved: after each, a card takes an answer only once you've seen its heading.
  const [order, setOrder] = useState({ ids, moves: 0 });
  if (order.ids !== ids) setOrder({ ids, moves: order.moves + (cardsMoved(split(order.ids), split(ids)) ? 1 : 0) });

  // The card focus was last in, until focus goes somewhere else.
  const focused = useRef<string | undefined>(undefined);
  const last = useRef<string[]>([]);
  useLayoutEffect(() => {
    const now = split(ids);
    const gone = last.current.indexOf(focused.current ?? '');
    last.current = now;
    const left = focused.current;
    if (left === undefined || now.includes(left)) return;
    focused.current = undefined;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected) return;
    const headings = root.current?.querySelectorAll<HTMLElement>('[data-permission-prompt] h4') ?? [];
    const heading = headings[Math.min(Math.max(gone, 0), headings.length - 1)];
    if (heading) heading.focus();
    else onEmpty?.();
  }, [ids, onEmpty]);

  if (items.length === 0) return null;
  const cards = (
    <ul
      className="approval-cards"
      onFocus={(event) => {
        focused.current = event.target.closest<HTMLElement>('[data-permission-prompt]')?.dataset.permissionPrompt;
      }}
      onBlur={(event) => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) focused.current = undefined;
      }}
    >
      {items.map((item) => (
        <PermissionCard key={item.prompt.id} item={item} armed={armedFor === layout} moves={order.moves} onOpen={onOpen} />
      ))}
    </ul>
  );
  return (
    <section ref={root} className={onOpen === undefined ? 'permission-prompts permission-prompts-in-view' : 'permission-prompts'} aria-labelledby={headingId}>
      <h3 className="permission-prompts-title" id={headingId}>
        {PERMISSIONS_LABEL} <span className="spin-offs-count">({items.length})</span>
      </h3>
      {onOpen === undefined ? (
        <ScrollBox className="permission-prompts-scroll" label={PERMISSIONS_LABEL}>
          {cards}
        </ScrollBox>
      ) : (
        cards
      )}
    </section>
  );
}

/** Whether nothing covers the middle of what shows of the entry's element. Something inert is never on top. */
function isOnTop({ target, intersectionRect: { left, top, width, height } }: IntersectionObserverEntry): boolean {
  return target.contains(document.elementFromPoint(left + width / 2, top + height / 2));
}

/** The ids in a list of them. */
const split = (ids: string): string[] => (ids === '' ? [] : ids.split(' '));

function PermissionCard({ item, armed, moves, onOpen }: { item: ListedPermissionPrompt; armed: boolean; moves: number; onOpen: PermissionPromptsProps['onOpen'] }) {
  const api = useContext(ApiContext);
  const headingId = useId();
  const { session, prompt } = item;
  const [answer, setAnswer] = useState<PermissionAnswer['behavior']>();
  const [error, setError] = useState<string>();
  // Whether its heading has been on the screen since the cards last moved. Whatever a browser does with the scroll
  // when a card goes, another's Allow can land under the pointer; until you've seen whose it is, it answers nothing.
  const heading = useRef<HTMLHeadingElement>(null);
  const seen = useRef(false);
  const watcher = useRef<IntersectionObserver | undefined>(undefined);
  useLayoutEffect(() => {
    seen.current = false;
    if (heading.current === null) return;
    const observer = new IntersectionObserver((entries) => {
      // An observer doesn't know what's over it, such as the Session view over the list in a narrow window.
      if (entries.some((entry) => entry.intersectionRatio >= HEADING_SEEN && isOnTop(entry))) seen.current = true;
    }, { threshold: HEADING_SEEN });
    observer.observe(heading.current);
    watcher.current = observer;
    return () => observer.disconnect();
  }, [moves]);
  const requests = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    return () => controller.abort();
  }, []);
  // Answered, it waits for the snapshot to drop it; one still here after STUCK_MS can be answered again.
  useEffect(() => {
    if (answer === undefined) return;
    const timer = setTimeout(() => {
      setAnswer(undefined);
      setError(PERMISSION_UNANSWERED);
    }, STUCK_MS);
    return () => clearTimeout(timer);
  }, [answer]);

  const send = async (behavior: PermissionAnswer['behavior']) => {
    const signal = requests.current?.signal;
    if (!api || !armed || answer !== undefined) return;
    // To its heading instead, focused, so it's plain which card this is.
    if (!seen.current) {
      const el = heading.current;
      if (el === null) return;
      el.focus();
      // Looked at again, since one that was covered where it is tells the observer nothing when it's uncovered.
      watcher.current?.unobserve(el);
      watcher.current?.observe(el);
      return;
    }
    setAnswer(behavior);
    setError(undefined);
    const outcome = await answerPermission(api, session.sessionId, prompt.id, behavior, signal);
    if (signal?.aborted === true || outcome.kind === 'answered') return;
    setAnswer(undefined);
    if (outcome.kind === 'gone') setError(PERMISSION_GONE);
    else if (outcome.kind === 'failed') setError(outcome.error);
  };

  const several = session.permissionPrompts?.length ?? 0;
  const fields = inputFields(prompt.input);
  const off = !armed || !api || answer !== undefined;
  return (
    <li className="approval-card" data-permission-prompt={prompt.id} aria-labelledby={headingId} aria-busy={answer !== undefined || undefined}>
      <h4 ref={heading} className="approval-title" id={headingId} tabIndex={-1}>
        <bdi>{permissionTitle(prompt.toolName, onOpen === undefined ? undefined : plainText(session.name))}</bdi>
      </h4>
      <p className="approval-meta">
        Asked <Timestamp at={prompt.at} />
      </p>
      {prompt.subagent === true && <p className="approval-note">{SUBAGENT_NOTE}</p>}
      <p className={prompt.inTranscript ? 'approval-note' : 'approval-note permission-prompt-warning'}>{prompt.inTranscript ? MATCHES_NOTE : NOT_FOUND_NOTE}</p>
      {several > 1 && <p className="approval-note permission-prompt-warning">{severalNote(several)}</p>}
      {fields.length === 0 && <p className="approval-where">{NO_INPUT}</p>}
      {fields.map((field) => (
        <Field key={field.key} field={field} />
      ))}
      <p className="approval-note">{PERMISSION_NOTE}</p>
      {error !== undefined && (
        <Alert tone={error === PERMISSION_GONE ? 'neutral' : 'danger'} role="alert" className="approval-error">
          {error}
        </Alert>
      )}
      <div className="approval-actions">
        <Button variant="primary" size="sm" disabled={off && answer !== 'allow'} busy={answer === 'allow'} busyLabel="Allowing…" onClick={() => void send('allow')}>
          Allow
        </Button>
        <Button size="sm" disabled={off && answer !== 'deny'} busy={answer === 'deny'} busyLabel="Denying…" onClick={() => void send('deny')}>
          Deny
        </Button>
        {onOpen && (
          <Button variant="ghost" size="sm" onClick={() => onOpen(session.sessionId)}>
            Open session
          </Button>
        )}
      </div>
    </li>
  );
}

/** One field of the input: its name, then all of it. */
function Field({ field }: { field: InputField }) {
  const notesId = useId();
  const [box, setBox] = useState<HTMLElement | null>(null);
  const overflowing = useOverflowing(box);
  const parts = visibleParts(field.text);
  const name = visibleString(field.key);
  const notes = [overflowing ? inputLengthNote(field.text) : undefined, hiddenNote(parts)].filter((note) => note !== undefined);
  return (
    <div className="approval-body" data-input-field={name}>
      <p className="approval-label">
        <bdi>{name}</bdi>
        {field.note !== undefined && ` (${field.note})`}
      </p>
      <ScrollBox ref={setBox} as="p" className="approval-text" label={name} aria-describedby={notes.length > 0 ? notesId : undefined}>
        <bdi>
          <ExactText parts={parts} />
        </bdi>
      </ScrollBox>
      {notes.length > 0 && (
        <p className="approval-length" id={notesId}>
          {notes.join(' ')}
        </p>
      )}
    </div>
  );
}
