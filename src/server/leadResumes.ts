// pitwall's own record of the leads it resumed with a notice (W269's review, L1). `claude --resume <id> --bg
// -- <notice>` writes the notice into the lead's transcript as a plain user prompt, so the index reads it as a
// turn you started (attendedAt, which ends a snooze) and a recap as a `User:` line. Only this record, made by
// LeadNotices as it resumes, says a prompt was pitwall's, never the prompt's words, as sentAutomatically()
// does for the relay's notices.
//
// In memory, for the run: a restart forgets it, so a notice resumed before it reads as a prompt again.

/** How long after a resume starts the woken lead's prompt is read as pitwall's: the resume's own run is at most about a minute. */
export const LEAD_RESUME_WINDOW_MS = 2 * 60_000;
/** Resumes kept per lead; LEAD_HOUR_MAX bounds them to 12 an hour. */
const PER_LEAD_MAX = 12;
/** Leads kept. */
const LEADS_MAX = 200;

interface Resume {
  atMs: number;
  text: string;
}

export class LeadResumes {
  readonly #byLead = new Map<string, Resume[]>();

  /**
   * Records that pitwall is resuming `sessionId` with `text` as its prompt, at `atMs`, trimmed as matches()
   * trims the prompt. Never dropped by age: inWindow() and matches() are asked about a prompt's time long after
   * the resume, for as long as that notice is the lead's newest prompt (the snooze check, the recap), so a
   * record pruned once its window passed made the notice read as your prompt again (W269's fresh security
   * re-review, Medium). PER_LEAD_MAX and LEADS_MAX bound it.
   */
  record(sessionId: string, text: string, atMs: number): void {
    const list = [...(this.#byLead.get(sessionId) ?? []), { atMs, text: text.trim() }].slice(-PER_LEAD_MAX);
    this.#byLead.delete(sessionId);
    this.#byLead.set(sessionId, list);
    while (this.#byLead.size > LEADS_MAX) this.#byLead.delete(this.#byLead.keys().next().value!);
  }

  /**
   * Forgets the resume recorded for `sessionId` at `atMs`: LeadNotices calls it when that resume was refused
   * with nothing run ("too busy", 409 or 422), so attempts that never reached the lead don't pile up and push
   * out a record whose notice is still the lead's newest prompt (W269's second fresh re-review, Low). With
   * PER_LEAD_MAX already held, record() drops the oldest before forget() runs, so one refusal can still push
   * one out; the next ones push out nothing.
   */
  forget(sessionId: string, atMs: number): void {
    const list = this.#byLead.get(sessionId);
    if (list === undefined) return;
    const index = list.findIndex((resume) => resume.atMs === atMs);
    if (index !== -1) list.splice(index, 1);
    if (list.length === 0) this.#byLead.delete(sessionId);
  }

  /** Whether a prompt at `atMs` in the lead's transcript falls in a resume's window, so it may be pitwall's. */
  inWindow(sessionId: string, atMs: number): boolean {
    return (this.#byLead.get(sessionId) ?? []).some((resume) => atMs >= resume.atMs && atMs - resume.atMs <= LEAD_RESUME_WINDOW_MS);
  }

  /** Whether a prompt with this text, at this time, is the notice pitwall resumed the lead with: the exact text, in the window. */
  matches(sessionId: string, text: string, at: string | undefined): boolean {
    const atMs = at === undefined ? NaN : Date.parse(at);
    if (!Number.isFinite(atMs)) return false;
    return (this.#byLead.get(sessionId) ?? []).some((resume) => resume.text === text.trim() && atMs >= resume.atMs && atMs - resume.atMs <= LEAD_RESUME_WINDOW_MS);
  }
}
