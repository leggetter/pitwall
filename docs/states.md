# How pitwall decides a session's state and badges

This is pitwall's own account of what each badge on a session row means and which rule sets it. The rules live in `src/shared/sessionState.ts` and `src/shared/needsYou.ts`, which the web page and the server both import, so this page, the page and the supervisor's `why_state` tool say the same thing. A test (`src/shared/states.test.ts`) checks that every state the protocol has is named here. The supervisor reads this page through its `pitwall_states` tool.

Where Claude Code gives a value, it is quoted as Claude Code gives it: process status (`busy`, `waiting`, `idle`) and a background job's state (`working`, `blocked`, `done`, `failed`, `stopped`).

## Inputs

- **Process status:** `busy`, `waiting` or `idle`, from `claude agents --json`. `waiting` means a prompt is on screen.
- **Background state:** `working`, `blocked`, `done`, `failed` or `stopped`. Interactive sessions have none.
- **Flags on the session:** `alive` (its process is running), `finished`, `ended` (an interactive session whose process exited), `stale` (blocked with no activity for over 7 days) and `turnEnded` (the transcript says its turn is over).
- **The index's Needs you reason:** one of `prompt`, `claude-code`, `asked`, `handed-off`, `recap`, `restarted`, `blocked` (below).
- **Its recap:** pitwall's own, made after the session's newest activity, says what it waits on.
- **Its pull requests:** the open PRs it owns (`review-requested`, `checks-failing`, `conflicts`, `changes-requested`).

## The status badge

The first rule that holds wins. A row shows no badge for `idle`; the session view says Idle.

| Status | Label | Rule |
| --- | --- | --- |
| `ended` | Ended | An interactive session whose process has exited. Checked first. |
| `waiting` | Waiting: *reason* | Claude Code shows a prompt and the Needs you reason is `prompt`. The label adds what it waits for, such as a permission prompt. |
| `blocked` | Blocked | The Needs you reason is `claude-code` (the job's own line on what it needs) or `blocked` (blocked, and pitwall could not read why). |
| `restarted` | Waiting for your prompt | You resumed or restarted it in this run of pitwall and no prompt has been sent since. |
| `asked` | Asked you | Its last turn ended by asking you something. |
| `recap` | Waiting on you | Its current recap says it waits on you. A session that is also busy keeps Busy's dot. |
| `blocked-stale` | Blocked | Claude Code says blocked, nothing needs you, and it is stale. Outlined. |
| `failed` | Failed | The background state is `failed`. |
| `handed-off` | Handed off | Its newest message is its own hand-off (W210, a hand-off shows as Handed off): a `Continues session <id>.` block, or its recap's word-for-word quote of a hand-off written by hand. Whatever Claude Code's state, but not `failed` or `stopped`: it carries on after `/clear`, so it is not done. It is in Needs you itself (reason `handed-off`, W225), and its card there offers Clear and continue, until your next prompt, the job's new session id, or you start or dismiss the proposal. |
| `waiting-on` | Waiting on CI / another session / someone else | Claude Code says `done`, but pitwall's current recap says it waits on someone else. Never needs you. |
| `turn-ended` | Turn ended | The background state is `done`, its process is running or it finished by itself in the last 7 days (W252, below), but no recap of pitwall's has read its newest reply: there is none (as with `--no-recaps`), only Claude Code's away summary, or it is older than the newest activity (W249). Claude Code's `done` means the turn ended, not that the work is finished. For a running job it lasts about 30 seconds after the turn ends, plus the recap call's few seconds, then the recap decides (W257); up to 5 minutes when the job's previous recap call, successful or not, started less than 5 minutes before. A job that finished in the last 7 days is recapped once for its last activity, with the same waits. It also stays when a recap can't run: the day's recap budget is spent, a recap keeps failing, or the transcript can't be read. Subtle neutral. |
| `done` | Done | The background state is `done`, nothing it asked or its recap's to-do for you holds, and a recap of pitwall's has read its newest reply and names no one else, whether its process runs or has ended; or it finished over 7 days after its last activity, whatever it said (W252's review). |
| `stopped` | Stopped | The background state is `stopped`, or pitwall's Stop ended a job Claude Code still calls `done` (W252: `claude stop` leaves a `done` job at `done`). |
| `not-running` | Not running | Its process is not alive, and it is not done, failed or stopped. |
| `busy` | Busy | The process status is `busy`. |
| `working` | Working | The background state is `working`, the process is alive, and the status is not busy or idle. |
| `idle` | Idle | The process status is `idle`, or blocked with nothing needed from you. |
| `unknown` | Unknown | None of the rules above holds. |

A flagged or snoozed session keeps its status and label, drawn outlined. Solid badges are for Needs you only.

## At work

A session is at work (the Busy dot, and the reason a PR does not put it in Needs you) when Claude Code says `busy`, or its running background job is `working`, and it has not finished, ended, gone stale or ended its turn. A transcript whose turn ended wins over a status that a plugin's monitor can hold at `busy`.

## Needs you

A session is in Needs you when it needs you itself, or a pull request it owns does while it is not at work.

Its own reason, the first that holds:

- `prompt`: Claude Code is showing a prompt; the badge says which.
- `claude-code`: a background job's own line on what it needs.
- `asked`: the last turn ended by asking you something: an "Open questions" or "Needs your decision" section, or a last line that ends with a question mark.
- `handed-off`: the last turn ended with its own hand-off, so it waits for you to clear and continue it (W225). Whatever Claude Code's status, since a monitor can keep a job busy after its turn. It ends once you start or dismiss the proposal.
- `recap`: its current recap says it waits on you.
- `restarted`: you resumed or restarted it and have not sent a prompt since.
- `blocked`: Claude Code says blocked and pitwall could not read why. Kept so a question is never hidden.

Never counted: a stale, stopped, failed or ended session. Its question still shows on its row, muted.

A job that finished in state `done` keeps its own reasons (W252): its process ending, by itself or by the daemon, doesn't answer what its last turn left for you. So `asked` and `recap` still hold after its process is gone, and with no recap of pitwall's that has read its last reply it shows Turn ended, not Done, until the recap pitwall makes of it once reads that reply. Only for 7 days after its last activity, the cutoff a blocked job goes stale at (`finishedRecently`): an older one is Done and out of Needs you, as before W252. While it's in Needs you its row is listed with the current work, not under Finished, and its group's label isn't muted. A job stopped from pitwall's Stop is listed as `stopped` and leaves Needs you, since `claude stop` leaves a `done` job at `done` (Claude Code 2.1.345). pitwall's note of the stop is dropped when a later process runs the job or its transcript has activity after the stop. One stopped from a terminal can't be told apart: snooze it or remove it (Flag needs a running process), or it leaves after the 7 days.

A pull request puts a session in Needs you through one of these, when it is the session's own open PR and the session is not at work:

- `review-requested`: your review is asked for, directly or as a team.
- `checks-failing`: its checks fail (a PR you opened).
- `conflicts`: it has merge conflicts (a PR you opened).
- `changes-requested`: a reviewer asked for changes (a PR you opened).

A PR you dismissed with Not for me needs you nowhere. When a session needs you itself and through a PR, its second line explains its own reason.

## Flag and snooze

- **Flag:** you said a session does not need you. It holds only while the session needs what it needed when you flagged it; then it is cleared.
- **Snooze:** until a time, or Later until the session is woken by a turn you did not start. Its time ending, or a wake, puts it back in Needs you, and its row says why.
  It holds the PRs the session owned that needed you when you snoozed it (W199): while they are unchanged they don't keep the row in Needs you. Something new on one of them (its hash changes, or its head goes red), or another PR the session owns starting to need you, ends the snooze, and the row says which PR and why.

Either takes a session the index says needs you out of Needs you and every count. Its badge keeps its text and is outlined.

## Context

Every call re-sends the whole context. A badge appears once a session's last call carried over 200K tokens (warning) and a stronger one over 400K (danger). The thresholds are `CONTEXT_WARN_TOKENS` and `CONTEXT_HIGH_TOKENS` in `src/shared/protocol.ts`; past them it is time to hand off or compact.
