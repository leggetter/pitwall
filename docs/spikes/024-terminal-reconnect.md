# Spike 024: Why the Terminal tab detaches, and what attaching costs

Run on 2026-12-10 against Claude Code 2.1.341 on macOS, for W206 (the Terminal tab reconnects by itself). The questions: why does a background session's Terminal tab end up showing "Detached" when nobody left it, what does an attach cost, and how do other tools connect their UI to a running agent session.

It ran against one throwaway background job, `pitwall-test-attach-cost`, on Haiku, started with `claude --bg` and removed afterwards with `claude stop` and `claude rm`. The scripts beside this file (`024-terminal-reconnect/`) refuse any job whose name doesn't start with `pitwall-test-` (`guard.mjs`). No other session was touched.

## Questions

| # | Question | Answer |
| --- | --- | --- |
| 1 | What ends an attach that nobody left? | pitwall restarting, sleep and wake, Ctrl+Z, and a second Ctrl+C or Ctrl+D (below) |
| 2 | Does the Terminal tab reconnect after its socket closes? | No. `startAttach()` ends with `{ kind: 'closed' }` (`web/src/attach.ts`), and nothing retries. The page's own connection does reconnect, with backoff (`web/src/connection.ts`) |
| 3 | How long does an attach take to paint? | 102 to 141 ms to the first byte, in 4 runs; the screen had settled by then |
| 4 | What does it paint? | 1.7 to 3.3 KB: the current screen only. There is no scrollback replay |
| 5 | What does an attach process cost? | 94 to 110 MB of memory each, about 0.1 s of CPU to start, close to none while idle |
| 6 | How fast does it go away? | It exits about 5 ms after the PTY's hang-up |
| 7 | Does attaching change a running job? | No (spike 014, question 6, found the same) |

## What ends an attach

From the code and `attach-keys.mjs`, which sends one key sequence to a fresh attach and reports whether `claude attach` exits:

| Cause | What happens | What the tab shows |
| --- | --- | --- |
| pitwall restarts (each build, then `launchctl kickstart`) | The server closes every attach socket | "The connection to pitwall closed, so this terminal is detached." |
| The Mac sleeps and wakes | The WebSocket drops | The same |
| Ctrl+Z | `claude attach` exits at once, code 0 | "claude attach ended." |
| Ctrl+C, then Ctrl+C again | Claude Code says "ctrl+c again to detach (session keeps running)", and the second press detaches | "claude attach ended." |
| Ctrl+D, then Ctrl+D again | The same as Ctrl+C | "claude attach ended." |
| Escape | Nothing; the attach stays | Attached |
| ← at an empty prompt | The attach stays, but it switches to Claude Code's list of sessions (`claude attach --help`: "← to return to agent view") | Attached, showing the list |

The ← case ran with the PTY's working directory at `$HOME`, where the list showed a workspace trust prompt first. pitwall starts the PTY in the session's folder (`src/server/attach.ts`, `cwd`), so what it shows there is unverified. From that list you can open another session, so the Terminal tab could end up showing a session other than the one the view names.

The causes by design are unchanged: switching to Conversation or leaving the view detaches (D9), a fifth attach is refused, and a session that isn't running asks before attaching restarts it.

## What the cost means

Claude Code's daemon keeps each background session's terminal running itself (`claude --bg-pty-host` processes, one per job). `claude attach` is only a viewer on top of it, which is why it paints in about a tenth of a second and leaves the job alone. Attaching when you open a view and detaching when you leave, as pitwall does since W54, is cheap; memory is the only real cost, about 100 MB per open Terminal tab. A pool of attaches that pitwall holds open would save about 0.1 s per view and cost that memory for every session in it, so it isn't worth it.

## Other tools

From a research pass over each tool's source and docs on 2026-12-10:

| Tool | How the UI reaches the agent | Does the user see attach and detach? | After a drop or a restart |
| --- | --- | --- | --- |
| [T3 Code](https://github.com/pingdotgg/t3code) | Its server runs Claude through the Agent SDK and Codex through its app-server; there is no agent terminal. A separate shell terminal multiplexes viewers onto one PTY with bounded history | No | One client supervisor reconnects with jittered, capped backoff (`docs/internals/09_connection-runtime.md`) |
| [Herdr](https://herdr.dev/) | Its own core; holder processes own the PTYs; clients connect over a Unix socket or SSH | Yes, in its CLI and TUI (`hc attach`, `ctrl+b q`), framed as "detach without stopping work". Its desktop app's flow isn't documented | Programs survive a detach. A core restart ends them (handoff on update is experimental) |
| [VS Code's terminal](https://code.visualstudio.com/docs/terminal/advanced) | A pty host process | No | Reconnects on window reload and restores the screen |
| [Remote Control](https://code.claude.com/docs/en/remote-control) | The local session polls Anthropic's API; claude.ai and the phone connect through it | No; a disconnected state | Reconnects by itself |
| pitwall before W206 | One `claude attach` per open Terminal tab | Yes: Detached and Attach again | Stays detached until you click |

The pattern: a long-lived process on the machine owns the session, the UI subscribes to it, and the UI resubscribes by itself after a drop, saying "reconnecting" rather than "detached". pitwall already has the long-lived owner, Claude Code's daemon; it lacks the reconnect. T3 Code avoids the question by driving agents through a structured protocol instead of a terminal, which can't take over a session `claude --bg` started, and D3 chose the real terminal for its dialogs.

## Outcome

W206 was rewritten from this (Phil, 2026-12-10, "yes to both"): the Terminal tab reconnects by itself after a dropped connection, for a job whose process is still alive, and pitwall swallows Ctrl+Z and the second Ctrl+C or Ctrl+D. D9's attach on open, detach on leave and its cap of four stay. See `PLAN.md`, W206.
