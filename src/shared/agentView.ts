// Claude Code's agent view (W258): `claude attach` shows it after ← at an empty prompt, or after it detaches
// on a second Ctrl+C, Ctrl+D or Ctrl+Z. It lists every background session on the machine, and keys there
// act on them, not on the attached one. The Terminal tab (W258) and Clear and continue's own PTY (W260) spot
// it by the terminal title it sets.

/** The longest title read as the agent view's; a real one is under 40 characters (W260's review). */
export const AGENT_VIEW_TITLE_MAX = 64;

/**
 * Whether a terminal title is Claude Code's agent view's (W258): "claude agents", or "<n> awaiting
 * input · claude agents" once it has counted (Claude Code 2.1.345, spike in PLAN.md's W258). Anchored to a
 * count and lower-case words before the dot, so a title such as "Fix · claude agents" doesn't freeze the tab
 * (W258's review); other counters, such as "1 working", still match. A title over AGENT_VIEW_TITLE_MAX is
 * never the agent view's, and isn't matched, since the pattern's backtracking is quadratic in its length.
 */
export function isAgentViewTitle(title: string): boolean {
  const trimmed = title.trim();
  if (trimmed.length > AGENT_VIEW_TITLE_MAX) return false;
  return /^(?:\d+ [a-z ]+?\s*·\s*)?claude agents$/.test(trimmed);
}

/**
 * Whether a terminal title says the attached session is in a turn (W260's review). A session's own screen
 * sets no title until its first turn while attached, then `<glyph> <name>`: ◐ and ◑ (U+25D0, U+25D1)
 * alternating about once a second while it works, and ✳ (U+2733) once the turn ends, waiting on a reply
 * included (Claude Code 2.1.345, measured on a `pitwall-test-*` job). Any glyph in the Geometric Shapes
 * block (U+25A0 to U+25FF) counts, so another frame of a spinner refuses too; a pattern in the Claude Code
 * binary also takes one glyph of that block, or ✳, as a status mark.
 */
export function isWorkingTitle(title: string): boolean {
  const first = title.trimStart().codePointAt(0);
  return first !== undefined && first >= 0x25a0 && first <= 0x25ff;
}
