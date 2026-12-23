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
   * trims the prompt. Drops every resume already past its window, and a lead left with none.
   */
  record(sessionId: string, text: string, atMs: number): void {
    for (const [lead, resumes] of this.#byLead) {
      const live = resumes.filter((resume) => atMs - resume.atMs <= LEAD_RESUME_WINDOW_MS);
      if (live.length === 0) this.#byLead.delete(lead);
      else if (live.length !== resumes.length) this.#byLead.set(lead, live);
    }
    const list = [...(this.#byLead.get(sessionId) ?? []), { atMs, text: text.trim() }].slice(-PER_LEAD_MAX);
    this.#byLead.delete(sessionId);
    this.#byLead.set(sessionId, list);
    while (this.#byLead.size > LEADS_MAX) this.#byLead.delete(this.#byLead.keys().next().value!);
  }

  /** How many resumes are kept, for tests. */
  get size(): number {
    let count = 0;
    for (const resumes of this.#byLead.values()) count += resumes.length;
    return count;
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
