// Answering a session's permission prompt from the page (W263): what a card says, how it draws a tool's
// input, and the POST. The server puts the prompts on the snapshot (SessionSummary.permissionPrompts)
// while they wait; a card's Allow or Deny answers that one call, by the server's own id for it.
import { permissionAnswerPath, type PermissionAnswer, type PermissionPrompt, type SessionGroup, type SessionSummary } from '../../src/shared/protocol.js';
import type { ApiClient } from './api.js';

/** A prompt and the session that shows it. */
export interface ListedPermissionPrompt {
  session: SessionSummary;
  prompt: PermissionPrompt;
}

/** The prompts Needs you shows as cards, oldest first: not a session's you flagged or snoozed, whose row isn't there either. A session listed under two groups counts once. */
export function permissionPromptsOf(groups: readonly SessionGroup[]): ListedPermissionPrompt[] {
  const found = new Map<string, ListedPermissionPrompt>();
  for (const group of groups) {
    for (const session of group.sessions) {
      if (session.flagged !== undefined || session.snoozed !== undefined) continue;
      for (const prompt of session.permissionPrompts ?? []) found.set(prompt.id, { session, prompt });
    }
  }
  return [...found.values()].sort((a, b) => Date.parse(a.prompt.at) - Date.parse(b.prompt.at));
}

/** One field of a tool's input, as its card shows it. */
export interface InputField {
  /** The field's own name. */
  key: string;
  /** Exactly what goes: a string as it is, anything else as JSON. */
  text: string;
  /** What its label adds: that it's the session's words, or a list or an object drawn as JSON. */
  note?: string;
}

export const DESCRIPTION_NOTE = "the session's own words";
export const JSON_NOTE = 'as JSON';

/** A string that would read as another kind of value, or as nothing, so it's drawn as JSON: "", "true", "12", and "\"true\"", its own quotes in it. Linear: a long run of spaces mustn't stall the page. */
const READS_AS_VALUE = /^[\s"]*(?:(?:true|false|null|-?\d[\d.eE+-]*)[\s"]*)?$/;

/**
 * Every field of `input`, each once and whole, never shortened. A `description` goes last: in Claude
 * Code's own tools it's the session's words about the call, which can disagree with what runs.
 */
export function inputFields(input: Record<string, unknown>): InputField[] {
  const keys = Object.keys(input);
  const ordered = [...keys.filter((key) => key !== 'description'), ...keys.filter((key) => key === 'description')];
  return ordered.map((key) => {
    const value = input[key];
    const text = typeof value === 'string' && !READS_AS_VALUE.test(value) ? value : JSON.stringify(value, null, 2);
    const note = key === 'description' ? DESCRIPTION_NOTE : typeof value === 'object' && value !== null ? JSON_NOTE : undefined;
    return { key, text, ...(note === undefined ? {} : { note }) };
  });
}

/** Where a card is, from the top of the box it scrolls in: its heading's top and its own bottom. */
export interface CardPlace {
  heading: number;
  bottom: number;
}

/**
 * After cards went, the first of them at `gone` in the order they were in: the card to show from its heading,
 * if any. It's the one the box's top edge cuts through, with its Allow maybe under the pointer, when it moved:
 * one after a card that went, or any once the box is at its end, which pulled it down. A card that didn't
 * move is left where it's being read.
 */
export function cardMoved(places: readonly CardPlace[], gone: number, atEnd: boolean): number | undefined {
  if (gone < 0) return undefined;
  const cut = places.findIndex((each) => each.heading < 0 && each.bottom > 0);
  return cut !== -1 && (cut >= gone || atEnd) ? cut : undefined;
}

export const PERMISSIONS_LABEL = 'Permission prompts';
export const NO_INPUT = 'It has no input.';
export const SUBAGENT_NOTE = 'One of its sub-agents asks.';
export const PERMISSION_NOTE = 'Allow lets this one call run, as shown. The session shows the same prompt in its terminal: the first answer counts, even while this card is still here.';

/** Whether the session's transcript has the call too: often Claude Code writes it there only once it's answered (W263). */
export const MATCHES_NOTE = "Matches the session's transcript.";
export const NOT_FOUND_NOTE = "pitwall couldn't find this call in the session's transcript, so it only has the session's hook to go by. Claude Code often writes a call there after you answer.";

/** On each card of a session with more than one: parallel calls and sub-agents do this, and so would a made-up request. */
export function severalNote(count: number): string {
  return `${count} prompts name this session at once. Each answer goes only to its own card's call, so check the input of each.`;
}

/** The card's heading: with the session's name in Needs you, without it in the session's own view. */
export function permissionTitle(toolName: string, sessionName?: string): string {
  return sessionName === undefined ? `Allow ${toolName}?` : `${sessionName} asks to use ${toolName}`;
}

/** Under a field taller than its box. */
export function inputLengthNote(text: string): string {
  const lines = text.split('\n').length;
  return `${lines.toLocaleString('en')} ${lines === 1 ? 'line' : 'lines'}, ${text.length.toLocaleString('en')} ${text.length === 1 ? 'character' : 'characters'}: scroll to read it all before you allow it.`;
}

export const PERMISSION_GONE = "It's no longer waiting here. If the session still shows the prompt, answer it in its terminal.";
export const PERMISSION_UNANSWERED = "pitwall didn't answer, so the session may not have been told. If this card is still here, try again.";

export type PermissionOutcome = { kind: 'answered' } | { kind: 'gone' } | { kind: 'unauthorized' } | { kind: 'failed'; error: string };

export async function answerPermission(api: ApiClient, sessionId: string, promptId: string, behavior: PermissionAnswer['behavior'], signal?: AbortSignal): Promise<PermissionOutcome> {
  const body: PermissionAnswer = { behavior };
  const result = await api.post(permissionAnswerPath(sessionId, promptId), body, signal ? { signal } : {});
  if (result.kind === 'ok') return { kind: 'answered' };
  if (result.kind === 'unauthorized') return { kind: 'unauthorized' };
  if (result.status === 404) return { kind: 'gone' };
  return { kind: 'failed', error: result.status === undefined ? PERMISSION_UNANSWERED : `pitwall couldn't pass on your answer (${result.status}). If this card is still here, try again.` };
}
