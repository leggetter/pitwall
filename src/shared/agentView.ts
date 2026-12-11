// Claude Code's agent view (W258): `claude attach` shows it after ← at an empty prompt, or after it detaches
// on a second Ctrl+C, Ctrl+D or Ctrl+Z. It lists every background session on the machine, and keys there
// act on them, not on the attached one. The Terminal tab (W258) and Clear and continue's own PTY (W260) spot
// it by the terminal title it sets.

/**
 * Whether a terminal title is Claude Code's agent view's (W258): "claude agents", or "<n> awaiting
 * input · claude agents" once it has counted (Claude Code 2.1.345, spike in PLAN.md's W258). A session's
 * own screen sets an empty title, or none. Anchored to a count and lower-case words before the dot, so a
 * title such as "Fix · claude agents" doesn't freeze the tab (W258's review); other counters, such as
 * "1 working", still match.
 */
export function isAgentViewTitle(title: string): boolean {
  return /^(?:\d+ [a-z ]+?\s*·\s*)?claude agents$/.test(title.trim());
}
