# Spike 025: a blocked job waiting on its reply, or at a dialog

For W254 (Clear and continue works when the job waits for your reply), 2026-12-11, Claude Code 2.1.345.

**Question:** `claude agents --json` lists a job as `blocked` both when its turn ended by asking you something and when it is at a permission prompt or another dialog. A typed `/clear` or Enter is safe only in the first case: at a dialog, it could answer it. Which signal tells them apart?

**Answer:** two independent ones, and both are used. The listing itself: a turn that ended with a question is `blocked` with status `idle` and no `waitingFor`, while both dialogs were `blocked` with status `waiting` and a `waitingFor`. And the job's `state.json`: the question left `state: "blocked"` with a `needsAsk` object, while both dialogs left `state: "working"` (the turn is still open), one of them with a `block`. Bracketed paste doesn't help: it was on at both dialogs too.

## How it ran

Three throwaway background jobs, on Haiku, in default permission mode, started with `claude --bg -n pitwall-test-w254-<case>` in a gitignored scratch folder of the W254 worktree (a folder under `$TMPDIR` is refused as an untrusted workspace):

- **(a) question:** asked to reply with one short question and end its turn, with no tools.
- **(b) permission:** asked to run `touch <file>` with the Bash tool, which needs approval in default mode.
- **(c) AskUserQuestion:** asked to ask the same question with the AskUserQuestion tool, which shows a choice dialog.

Each was read only: `claude agents --all --json`, the job's `~/.claude/jobs/<short id>/state.json` (field names and shapes, no text kept), the transcript's last entries (types and stop reasons only), and `claude attach` in a PTY that typed nothing and was hung up after 5 seconds. All three were then stopped with `claude stop` and removed with `claude rm`; the permission was never granted, so the file was never made. A fourth job, `pitwall-test-w254-live`, was the live check below, and was stopped and removed the same way.

## Findings

| | (a) question | (b) permission prompt | (c) AskUserQuestion |
|---|---|---|---|
| listing `state` / `status` | `blocked` / `idle` | `blocked` / `waiting` | `blocked` / `waiting` |
| listing `waitingFor` | absent | `"permission prompt"` | `"input needed"` |
| `state.json` `state` / `tempo` | `blocked` / `blocked` | `working` / `blocked` | `working` / `blocked` |
| `state.json` `needsAsk` | `{ id, text }` | absent | absent |
| `state.json` `block` | absent | absent | `{ questions }` |
| `state.json` `needs` | the question | `approve Bash: …` | `answer: …` |
| `state.json` `inFlight.tasks` | 0 | 0 | 0 |
| transcript's last message | assistant, `stop_reason: end_turn`, text only | the user's prompt | the user's prompt |
| attach: bracketed paste on | yes | yes | yes |
| attach: screen | the input box | the permission dialog (Yes, Yes and always, …, No) | the choice dialog (Red, Blue, Type something else) |

1. **The listing tells them apart.** Status `idle` with no `waitingFor` for (a); status `waiting` and a `waitingFor` for both dialogs. W254's plan entry said neither the listing nor `state.json` said which; on 2.1.345 both do.
2. **`state.json` tells them apart independently.** A dialog sits inside an open turn, so `state` stays `working`; a turn that ended asking something is `blocked`, with `needsAsk`, Claude Code's record of the question.
3. **The transcript is weaker than expected.** At both dialogs the assistant's `tool_use` hadn't been written yet: the last message was the user's prompt, so "a tool call with no result" isn't there to see. "The last message is an assistant `end_turn`" does separate them, but reading the transcript before each keystroke costs more than `state.json`, so it isn't used.
4. **Bracketed paste is on at a dialog too,** so the existing bracketed-paste check doesn't protect against one. Only the screen shows the dialog, and pitwall doesn't scrape it.
5. **A census of every background job on this machine** (field shapes only) agreed: the 2 running jobs `blocked` and `idle` all had `state.json` `blocked` with `needsAsk`; the 2 `blocked` and `waiting` were (b) and (c). 15 running jobs were `blocked` with status `busy`: each had a Monitor in flight (`inFlight.tasks: 1`), which can start a turn while pitwall types, so they stay refused (W232, a hand-off's card says why the job is busy, covers them).

## The signal chosen

A blocked job is typed into only when both say it waits on its reply, read again before `/clear`, its Enter, the paste and its Enter:

- **the listing:** `state: blocked`, `status: idle`, no `waitingFor` (`listingWaitsOnReply()`, `src/shared/handoff.ts`);
- **`state.json`, through the jobs adapter:** the file is the session's, `state: "blocked"`, `tempo: "blocked"`, a `needsAsk` object, no `block`, `inFlight` absent or with `tasks` 0 (and `queued` 0 if present), and no `needs` starting `approve ` or `answer` (`readReplyWait()`, `src/index/jobs.ts`). `state: "working"`, a `block` or one of those `needs` prefixes reads as a dialog; a task in flight, anything else, or a file that can't be read, is unknown. Only those fields' values and whether `needsAsk` is there are read, never its text. Both refuse.

The listing is the documented interface; `state.json` is internal, so it is a second check that can only refuse, never allow on its own.

## Live check

`pitwall-test-w254-live` asked its question and was listed `blocked`, `idle`, with `readReplyWait()` saying `reply`. `createClearAndContinue()` with the real PTY and listing typed `/clear`, saw the job list a new session id as `done` and `idle`, and typed a two-line prompt as one message: `{ ok: true }`, and the job's new session answered it. So after `/clear` a blocked job's new session is listed `done` and `idle`, as a done job's is.
