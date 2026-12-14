# Spike 027: answering a permission prompt and pushing session state through hooks

For W263 (answer an interactive session's permission prompt from the page) and W264 (hooks tell pitwall at once when a session starts waiting or ends its turn), 2026-12-14, Claude Code 2.1.346.

**Questions:** which documented hook can answer a permission prompt, and how; what the session shows while that hook waits; what happens when pitwall isn't running, restarts or never answers; and which hooks tell pitwall "waiting for permission", "waiting for you" and "turn ended", how fast, and at what cost.

**Answer:** the `PermissionRequest` hook answers it, in interactive sessions and background jobs alike. It runs alongside Claude Code's own dialog, not in front of it: the dialog shows at once, the person can answer it in the terminal, and whichever answer comes first applies. A hook that can't reach pitwall, exits 1 or times out leaves the dialog where it is; none of the three produced an allow or a deny. For W264, `PermissionRequest` itself is the fastest "waiting for permission" signal (about 0.1 s after the tool call), `Notification` with `permission_prompt` comes about 6 s later, and `Stop` marks the end of the turn. A command hook that posts to `127.0.0.1` costs about 55 to 85 ms of wall time, node's start-up included.

## What was read

- **Hooks:** <https://code.claude.com/docs/en/hooks> (`https://docs.claude.com/en/docs/claude-code/hooks` redirects there), fetched 2026-12-14.
- **Permissions:** <https://code.claude.com/docs/en/permissions> (redirected from `https://docs.claude.com/en/docs/claude-code/permissions`), fetched 2026-12-14.
- **What the docs say** (quoted where the words matter):
  - `PermissionRequest` "Runs when Claude Code is about to ask you for permission to use a tool." Its input has the common fields (`session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`) plus `tool_name`, `tool_input` and, optionally, `permission_suggestions`. It answers with `hookSpecificOutput.decision`: `behavior` `allow` or `deny`; with allow, optionally `updatedInput` (the whole input, checked again against deny and ask rules) and `updatedPermissions`; with deny, optionally `message` and `interrupt`. Exit code 2 is not a decision on this event. It supports `command`, `http`, `mcp_tool` and `prompt` hooks, not `agent` hooks.
  - In a `-p` run with nothing to answer prompts, a call that would prompt is denied unless something approves it, such as a `PermissionRequest` hook. The docs don't say how it behaves in background jobs, or whether the dialog waits for the hook. Both were tested (below).
  - `PreToolUse` can return `permissionDecision` `allow`, `deny`, `ask` or `defer`; deny and ask rules still apply whatever it returns, and `defer` works only with `-p` (it is ignored with a warning in interactive sessions). So `PreToolUse` can pre-empt a prompt but can't wait for a click without holding the tool call before the dialog shows; `PermissionRequest` is the event for this.
  - Timeouts: "By default, a command, http, or mcp_tool hook can run for 600 seconds"; `timeout` is "Seconds before canceling", and on timeout "Claude Code cancels it and discards its output". A non-zero exit other than 2 is a "Non-blocking error. The action proceeds unless the hook is one whose failure blocks the action." `onFailure` (`continue` or `block`) needs 2.1.295 or later.
  - `Notification`'s `notification_type` values include `permission_prompt`, `idle_prompt`, `elicitation_dialog`, `agent_needs_input` and `agent_completed`; its input carries `message`, an optional `title` and the type, and it can't block anything. `permission_prompt` fires once you haven't typed for about six seconds, and not if a `PermissionRequest` hook answers sooner. `Stop`'s input has `stop_hook_active`, `last_assistant_message`, `background_tasks` and `session_crons`.
  - `http` hooks post the hook's input as JSON to `url`; `headers` may use `$VAR`, resolved only for variables listed in `allowedEnvVars`. A non-2xx answer or a failed connection is a non-blocking error.
  - "When an event fires, its matching hooks run in parallel." An `async: true` command hook "runs in the background without blocking", and then can't decide anything.

## How it ran

One throwaway folder under `~/tmp` (trusted, not a git repo), a throwaway listener and two throwaway hook scripts in the job's temp folder, and three sessions, all named `pitwall-test-027-*`, on Haiku at low effort with `--permission-mode default` and `--strict-mcp-config`. The hooks came from `--settings <file>`; nothing went into the pitwall plugin, and neither port 4518 nor pitwall's server was used.

- **The listener:** a small node HTTP server on a free port of `127.0.0.1`. It wrote its port to its own `server.json`, checked an `x-pitwall-token` header against a 0600 token file, logged every request (path, Host, Origin, user agent, the hook's fields) and answered `POST /permission` from a mode file: allow, deny, never, or allow or deny after a delay.
- **The permission hook** (`PermissionRequest`, command, timeout 25 s): read its input, read the port and token, posted the input to `/permission`, printed `{ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }` on a 200, and otherwise exited 0 with no output. A second mode file made it exit 1, or sleep past its timeout without asking.
- **The state hook** (`UserPromptSubmit`, `PreToolUse`, `Notification`, `Stop`, command, timeout 5 s): posted its input to `/event` with a 2 s abort, and failed soft. `Notification` and `Stop` also had an `http` hook to the same listener, with the token header from an environment variable.
- **The sessions:** `pitwall-test-027-i1`, interactive, run in a detached tmux session so its screen could be read with `tmux capture-pane` and keys sent with `tmux send-keys` (a first start of it came up in the user's default auto mode, was exited at once and started again in `default`); `pitwall-test-027-b1` and `-b2`, background jobs (`claude --bg`). Each was asked to run one Bash command that writes a file, so the file's presence shows whether the call ran.
- **Afterwards:** `/exit` for the interactive session, `claude stop` and `claude rm` for the two jobs, their transcripts and project folder under `~/.claude/projects` deleted, and the throwaway folder, scripts and listener removed. `claude agents --json --all` listed no `pitwall-test-027` session, and no tmux session or listener process remained.

## Findings

| # | Session | Set-up | What the terminal showed | Result |
|---|---|---|---|---|
| 1 | interactive | listener allows at once (23 ms) | no dialog; "Allowed by PermissionRequest hook" | ran |
| 2 | interactive | listener denies at once | "Not run · permission denied", the listener's message as the reason, "Denied by PermissionRequest hook" | not run; the model saw the message |
| 3 | interactive | listener never answers | the normal dialog (Yes, Yes and always allow, Yes and switch to auto mode, No) at once, while the hook waited | dialog stays |
| 4 | interactive | as 3, then the listener is killed (pitwall restarting) | the hook's fetch failed after 21.8 s, it exited 0 with no output; the dialog stayed | Yes in the terminal ran it |
| 5 | interactive | hook sleeps past its 25 s timeout | the dialog stayed past 31 s, no deny, no error shown | dialog stays |
| 6 | interactive | hook exits 1 at once | the dialog stayed; no error shown | dialog stays |
| 7 | interactive | listener denies after 9 s, nobody touches the terminal | the dialog showed, then closed with "Denied by PermissionRequest hook" | not run |
| 8 | interactive | listener denies after 12 s; Yes pressed in the terminal at about 4 s | the call ran at once; the hook kept running and got its deny at 12 s | ran; the late deny was ignored |
| 9 | background | listener allows at once | (not attached) | ran |
| 10 | background | listener allows after 20 s | (not attached); `claude agents` listed `"status":"waiting","waitingFor":"permission prompt","state":"blocked"` while the hook waited | ran after 20 s |

### 1. Which hook answers a permission prompt

- **`PermissionRequest`, in both kinds of session** (rows 1, 2, 9, 10). Its input, as received: `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `prompt_id`, `permission_mode`, `effort`, `model`, `context_window`, `hook_event_name`, `tool_name`, `tool_input` and `permission_suggestions`. For Bash, `tool_input` held `command` and `description`; the `description` is the model's own words ("Write "three" into c.txt in the working directory").
- **`permission_suggestions`** offered what the dialog's second option would add (`{ type: 'addDirectories', directories: [...], destination: 'session' }`). Answering with it, as `updatedPermissions`, wasn't tested.
- **Allow and deny both work** with `{ behavior: 'allow' }` and `{ behavior: 'deny', message }`; the deny's message reaches the model as the reason.
- **Timing:** the hook started 80 to 200 ms after the `PreToolUse` hook for the same call, and the listener's answer was applied at once.

### 2. What the session shows while the hook waits

- **The dialog doesn't wait for the hook** (row 3): Claude Code shows its own dialog at once and runs the hook beside it. Nothing in the terminal says a hook is waiting.
- **The person can still answer in the terminal** (rows 4, 8), and **the first answer wins**: a hook answer while the dialog is open closes it and applies (row 7); a terminal answer first applies, and the hook's later answer is ignored (row 8).
- **Claude Code doesn't cancel the hook when the terminal answers** (row 8): the hook kept waiting until its own answer or its timeout. So pitwall has to learn the prompt is gone some other way (below).
- **A background job is listed as blocked on the prompt** while the hook waits (row 10), as before; attaching would show the same dialog.

### 3. When pitwall isn't running, restarts or never answers

- **Every failure fell back to the dialog, never to an allow or a deny** in these runs: the listener killed mid-wait, so the hook's request failed (row 4), the hook timing out (row 5) and the hook exiting 1 (row 6). A refused connection takes the same path in the hook's code (exit 0, no output) as row 4, but wasn't run for the permission hook on its own.
- **One caveat from the docs:** the fetched hooks page was read partly through a summary, which said a failing `PermissionRequest` hook denies the request. Rows 5 and 6 showed the dialog instead, in an interactive session. In a `-p` run, where nobody can answer the dialog, a failure presumably ends in a deny, which is still not an allow. Background jobs (rows 9, 10) were tested only with answers, not failures.
- **An `http` hook isn't quiet when pitwall is down:** with the listener gone, the `Stop` http hook printed "Stop hook failed / connect ECONNREFUSED 127.0.0.1:<port>" in the terminal and "stop hook problem · ctrl+o to see" in the footer after every turn. Its URL is also fixed when the session's settings load, so a pitwall that restarts on another port is never reached again (seen after the listener came back on a new port). The command hooks, which read the port each time and exit 0 on any failure, showed nothing.

### 4. Hooks for W264

| State | Hook | When it fired, in these runs |
|---|---|---|
| Turn started (busy) | `UserPromptSubmit` | at once; its input carries the prompt and `session_title` |
| Waiting for permission | `PermissionRequest` | 80 to 200 ms after the tool call's `PreToolUse` |
| Waiting for permission, the reminder | `Notification`, `permission_prompt` | 5.9 to 6.1 s after the dialog showed (three runs), in both kinds of session, even while a `PermissionRequest` hook was waiting; not at all when the prompt was answered sooner |
| Waiting for you | `Notification`, `idle_prompt` | in background job b2, 0.5 s after its dialog showed and again 30 s later; none in the interactive session over about 90 s idle after its last turn. Not a reliable signal from these runs |
| Turn ended | `Stop` | about 0.8 s after the tool's answer, as the reply ended; carries `last_assistant_message` and `background_tasks` |

- **What a hook can send:** a command hook ran `node` with `fetch` to `http://127.0.0.1:<port>`, with a token header it read from a 0600 file. The listener saw `Host: 127.0.0.1:<port>`, no `Origin`, user agent `node`. Claude Code's own `http` hook arrived the same way, with no `Origin` and user agent `axios/1.15.2`.
- **Cost:** inside the script, a post took 20 to 130 ms; the whole `node event.mjs` run, start-up included, took 54 to 84 ms of wall time (10 runs, median 59 ms). Hooks for one event run in parallel, so this adds to the slowest of them, and only where a hook blocks: `Stop` waits for it, while `async: true` (documented, not tested here) would take it out of the turn.
- **Background jobs' hooks don't see the shell's environment** (docs/plugin.md), so an `http` hook's `$VAR` header can't carry a token there; a command hook reading a file can.

## Security points for W263's review

- **Who can answer:** two paths, the terminal and pitwall, and the first wins. pitwall's answer must come only from a click on the page (the apiKey, `Host` and `Origin` checks every state-changing request has), never from the supervisor (D4, its tools are read-only), and never from the hook's own token, which only lets a hook ask.
- **A separate token for hooks:** `server.json` holds no token, by design (docs/plugin.md), and should stay that way. The hook route should follow the supervisor's MCP route (`src/server/mcp.ts`): refuse any `Origin` (a browser always sends one, Claude Code and node's fetch sent none), require `Host: 127.0.0.1:<port>`, and a bearer token of its own, not the page's token or apiKey, compared in constant time. That token would live in a 0600 file under `$PITWALL_HOME` (and `~/.pitwall` for background jobs, whose hooks read only that one). Any process of the same user can read it, which the Security section already puts out of scope.
- **What is shown:** the card shows `tool_name` and the whole `tool_input` (for Bash, the command), not only the model's `description`, which is the model's words and can disagree with the command. It shows the session (name, folder) from pitwall's own list, not from the hook's input.
- **What a click can do:** Allow and Deny only, `{ behavior }` and a fixed message; no `updatedInput` and no `updatedPermissions` (the dialog's "always allow" and "switch to auto mode") in the first version, since each widens what later runs without a prompt.
- **Each prompt is its own request:** the hook's request gets an id, and a click answers that id only. A prompt answered in the terminal leaves its hook waiting (row 8), so a click after it must not land on a newer prompt of the same session. The server retires a pending prompt when that session's next `PostToolUse`, `Stop` or `UserPromptSubmit` arrives, or its hook's request closes, and the card goes.
- **The fallback:** the hook exits 0 with no output on anything unexpected (no `server.json`, a stale one, refused connection, a non-200, a malformed answer, its own timeout), which leaves Claude Code's dialog in place. Rows 3 to 6 showed that path never allowed or denied. The hook must never print an allow it didn't get from the server.
- **A forged prompt:** a process with the hook token could post a made-up prompt for a session pitwall lists. A click on it answers only that forger's request, never the real session. The server should accept a pending prompt only for a session id it lists, with a cap on how many are pending.
- **Visible to the person in the terminal:** an allow from pitwall shows "Allowed by PermissionRequest hook" under the call, so a terminal user can tell it was answered elsewhere.

## Recommended shape

**W264, the channel:**

- **Command hooks in the pitwall plugin, not `http` hooks:** a plugin's `hooks.json` can't know the port, an `http` hook prints a failure in the terminal on every turn while pitwall is down, and background jobs can't pass it a token header. A `node` script finds pitwall through `server.json` as `sessionNote.mjs` does, reads the hook token file, posts with a short abort (2 s) and exits 0 on any failure, silently.
- **Events:** `UserPromptSubmit` (busy), `PermissionRequest` (waiting for permission, which W263's hook already sends), `Notification` (`permission_prompt`, `elicitation_dialog`, `idle_prompt`, as hints), `PostToolUse` (a prompt was answered, or the call ran), `Stop` (turn ended). Mark all but `PermissionRequest` `async: true`, so none adds to the turn; check that `async` works for plugin hooks before relying on it.
- **One route, e.g. `POST /api/hooks/event`,** taking only the session id, the event, the notification type and the time, never `last_assistant_message`, the prompt or tool input. The server applies it only to a session it lists, and the poll stays the source of truth.

**W263, the hook:**

- **A `PermissionRequest` command hook in the plugin,** with a timeout of a few minutes rather than the 600 s default, that long-polls `POST /api/hooks/permission` with the session id, `tool_name` and `tool_input`, and prints `{ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior } } }` only from a 200 with a well-formed allow or deny.
- **The server holds the request** until the page answers that prompt's id, the session moves on (the retiring events above), the hook's connection closes, or its own cap passes; every end but a click answers 204, which leaves the dialog.
- **The page** shows the card in Needs you and the Session view from the held request, as the security points say, and the click is an ordinary state-changing `POST` with the apiKey.

## Limits

- **One model, one tool:** Haiku at low effort, a Bash write in `default` mode. Edit, Write, MCP tools, `AskUserQuestion` (`elicitation_dialog`) and plan approval weren't tried, and neither were `acceptEdits` or `auto` mode, where fewer calls prompt.
- **`updatedInput`, `updatedPermissions`, `interrupt`, `async: true` and `onFailure` weren't tested.**
- **Background jobs** were tested with answers only, not with a hook that fails or times out, and not with a person attached and answering.
- **Two prompts at once** (parallel tool calls, or a second prompt while the first prompt's hook still waits) weren't tested, so it isn't shown that a late answer can't reach the second.
- **The hooks came from `--settings`, not a plugin;** the pitwall plugin's own hooks ran beside them, which is why the terminal reported four `Stop` hooks.
- **`idle_prompt`** fired in the background job but not the interactive session in these short runs; its timing isn't settled.
