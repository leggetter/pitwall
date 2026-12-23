# Using pitwall

The command line, its options and variables, and a tour of the page.

## The command

```
pitwall [root...] [--config <path>] [--port <n>] [--interval <seconds>] [--no-open] [--no-prs] [--no-recaps] [--no-supervisor] [--no-connectors] [--no-usage] [--no-lead-notices]
pitwall --connector-tools <name> [--config <path>]
```

- **From npm:** `npx @leggetter/pitwall [root...]`, with the same options, once pitwall is published to npm. It isn't yet. `npm install -g @leggetter/pitwall` puts `pitwall` on your `PATH` instead. The package carries an `npm-shrinkwrap.json`, so both install exactly the dependency versions pitwall was tested with.
- **From a clone,** after `npm ci` and `npm run build`: `node dist/cli.js [root...]`, or `npm start -- [root...]`, with the same options.
- **Run `npx` from a folder you trust,** such as your home directory, or use `npm install -g`. `npx` and `npm exec` put the package's own `node_modules/.bin`, then the `node_modules/.bin` of the folder you run them from and of every folder above it, up to `/`, first on `PATH`. A dependency in a repo you're in could put its own `claude`, `git` or `gh` there. pitwall drops every `node_modules/.bin` folder, and npm's `node-gyp-bin`, from its `PATH` when it starts, before it runs anything, and from every child's, so it never runs those. But `#!/usr/bin/env node` and `npx`'s own lookup read that `PATH` before pitwall starts, so a `node` there would still run.
- **Don't `sudo npm install -g`:** into a prefix root owns, such as some system Node installs, `node-pty`'s `spawn-helper` is owned by root without its execute bit, and pitwall won't change a file it doesn't own, so the Terminal tab fails. Install into a prefix your user owns: a Node version manager such as nvm or fnm, Homebrew's Node, or `npm config set prefix ~/.npm-global` with that folder's `bin` on your `PATH`.

| Option | What it does | Default |
| --- | --- | --- |
| `root...` | The directories to watch. Sessions whose working directory is in a root or below it are listed. Two or more roots get a tab each. They replace the config file's roots | The config file's roots, or the current directory |
| `--config <path>` | Read this [config file](configuration.md) instead of `~/.pitwall/config.json`. It must exist | `~/.pitwall/config.json`, if it's there |
| `--port <n>` | The port on 127.0.0.1. A busy default falls back to a free port; a port you give fails if it's busy. `0` always picks a free one | 4517 |
| `--interval <seconds>` | How often to poll `claude agents`, in whole seconds from 1 to 300 | 5 |
| `--no-open` | Don't open the browser. `PITWALL_NO_OPEN=1` does the same | Opens it |
| `--no-prs` | Don't list your open pull requests, so pitwall never runs `gh`. Without it, pitwall runs `gh api graphql` at start, every 3 minutes and on Refresh, for your open PRs on github.com, and those that ask your review or mention you; `gh` must be installed and logged in | Lists them |
| `--no-recaps` | Don't recap your sessions, so pitwall never runs a recap call. Without it, pitwall sends excerpts of a session's transcript to Haiku 5.5 with `claude -p`, on your Claude login unless pitwall's environment gives `claude` other credentials, once its turn has ended and it's been idle 5 minutes (15 for an update), once per activity for a finished session whose pull request needs you, and when you ask, at most 500 calls a day, and keeps each session's newest recap in `~/.pitwall/recap-store/`; with it, pitwall reads and writes neither ([D26](decisions.md#d26---recaps-whats-sent-when-and-what-they-can-change)) | Recaps them |
| `--no-supervisor` | Turn the supervisor off, so pitwall never runs it. Without it, pitwall starts the supervisor, a `claude -p` session on Opus 5.6, only when you open it or send it a message, and it reads what pitwall knows of your sessions and pull requests through pitwall's own MCP server, and proposes messages, new sessions and resuming finished ones that go only after your click ([D4](decisions.md#d4---the-supervisor-is-a-headless-claude-code-session-that-pitwall-runs-with-read-only-tools-from-its-own-mcp-server)) | Runs it when asked |
| `--no-connectors` | Give the supervisor none of the [connectors](configuration.md) in the config file, so pitwall never starts one | Starts each with the supervisor |
| `--connector-tools <name>` | Ask a connector's server for its tools, once, print them with the ones its server says are read-only preselected, and the `tools` and `otherTools` lists to paste into the config file, then exit. It says first what it will run. For an OAuth connector, a URL with no headers, it lists them through a short `claude -p` on Haiku with the sign-in Claude Code keeps, or prints how to sign in | |
| `--no-usage` | Don't read your plan's usage percentages, so pitwall never runs Claude Code's `/usage`. Without it, while a pitwall page is open and visible, pitwall runs `/usage` with `claude -p`, which answers without a model call, at most every 5 minutes, for the header's run rate and the Usage view's plan's week. The Usage view's token totals from your transcripts work either way, its week then the last 7 days. |
| `--no-lead-notices` | Never type a notice into a lead's session, add one to its next prompt or resume it for one (W267, W269). Without it, pitwall tells a session you marked as a lead when one of its workers starts, waits on you or finishes, in pitwall's fixed words: a start with the lead's next prompt, the rest typed in through its relay, or by resuming a lead whose process has ended, at most one message a minute and 12 an hour. The config file's `leadNotices` and Preferences can't turn them back on for the run. See [privacy](privacy.md). |
| `-h`, `--help` | Show the help, with every option and variable | |
| `-v`, `--version` | Show the version | |

- **`PITWALL_TOKEN`:** a fixed token instead of a new one every run, so a pinned tab keeps working across restarts on the same port. It must be at least 32 characters from `A-Z`, `a-z`, `0-9`, `-` and `_`, with at least 8 different ones and not one piece repeated, as in `abcabc…`. It isn't printed. Any page or script that ever saw it can drive every later run that uses it, so use it only on a single-user machine ([D7](decisions.md#d7---the-browser-is-opened-through-a-launch-file-not-a-url-with-the-token-in-it)). pitwall reads it from the environment only, never from a `.env` file.
- **`PITWALL_HOME`:** where pitwall keeps its own files and reads its config file, instead of `~/.pitwall`.

### Install scripts

pitwall's one native dependency, `node-pty`, ships prebuilt binaries for macOS and Windows, so pitwall doesn't need its install script there. What npm does with a dependency's install scripts depends on its version:

- **npm 10, and `npx` on npm 10 and 11:** runs them.
- **npm 11.19 and later:** still runs a script nobody has approved, and warns that it isn't "covered by allowScripts". It skips only a script set to `false`.

Either way, `node-pty`'s `spawn-helper` came out without its execute bit in every install we checked, so pitwall sets the bit itself on the first terminal it opens, when it owns the file. On Linux, `node-pty` has no prebuilt binary and builds from source with its install script, which needs a C++ toolchain. Nobody has run pitwall on Linux yet.

In a clone, `package.json`'s `allowScripts` approves `node-pty`, `esbuild` and `fsevents` at their pinned versions. That records that the scripts were reviewed and silences npm 11.19's warning in `npm ci`; npm ran them before and runs them still.

## Run pitwall as a LaunchAgent on macOS

A LaunchAgent is a job that macOS's `launchd` runs for you when you log in. Running pitwall as one keeps it up independent of any terminal or session: closing the terminal, or a session whose shell started pitwall ending, doesn't stop it, and launchd starts it again if it crashes. The scripts are in `scripts/launchagent/`.

Install it from the clone, after `npm run build`:

```sh
scripts/launchagent/install.sh --port 4518 --path "$(zsh -lc 'echo $PATH')" ~/work ~/oss
```

- **It writes** `~/Library/LaunchAgents/dev.pitwall.4518.plist` and prints the `launchctl` commands that load it. Pass `--load` to load it straight away, which starts pitwall now and at every login.
- **The token** is fixed, so open tabs reconnect after a restart. It's read from `~/.pitwall/token-<port>`, which `install.sh` makes, mode 0600, if it isn't there. It's never in the plist. Before it starts pitwall, `run.sh` checks the token with pitwall's own rule.
- **Files it makes** are private: `~/.pitwall` 0700, the log and the token file 0600. pitwall won't start with a `~/.pitwall` that others can read, and `install.sh` warns if yours is one. Open pitwall with `open "http://127.0.0.1:4518/#token=$(cat ~/.pitwall/token-4518)"`, which keeps the token out of your shell history.
- **The roots** are the arguments. With none, pitwall uses the config file's roots.
- **Options:** `--node-bin <dir>` picks a Node, such as one from asdf or nvm, instead of `node` on `PATH`. `--path` sets the job's `PATH`, which defaults to the shell's you install from: pitwall needs `node`, `claude` and, for pull requests, `gh` on it, and launchd's own is only `/usr/bin:/bin:/usr/sbin:/sbin`. The command above passes a login shell's `PATH`, since a shell that a tool or a Claude Code session started can have a `PATH` of its own; or run `install.sh` from a login terminal and leave `--path` out. `--label`, `--checkout`, `--token-file` and `--log` change the rest. `--print` prints the plist and does nothing else. `install.sh --help` lists them.

Once it's loaded, with `gui/$(id -u)/dev.pitwall.4518` as the job:

| To | Run |
| --- | --- |
| Restart after a build | `launchctl kickstart -k gui/$(id -u)/dev.pitwall.4518`, which sends pitwall SIGTERM, so it shuts down as on Ctrl+C, and starts it again |
| Stop it until you start it again or log in again | `launchctl kill SIGTERM gui/$(id -u)/dev.pitwall.4518`. It starts again at the next login; to keep it stopped, remove it |
| Start it again | `launchctl kickstart gui/$(id -u)/dev.pitwall.4518` |
| See whether it's running | `launchctl print gui/$(id -u)/dev.pitwall.4518`, its `state` and `pid` |
| Read its log | `tail -f ~/.pitwall/pitwall-4518.log` |
| Remove it | `scripts/launchagent/uninstall.sh --port 4518`, which keeps the token file and the log |

- **What launchd restarts:** pitwall exits 0 when it's stopped with SIGTERM, Ctrl+C or SIGHUP, and launchd leaves it stopped. But a shutdown that takes more than 3 seconds, or an error while closing the server, exits 1, so launchd starts it again. A crash, or any other exit that isn't 0, is restarted, at most once every 10 seconds. A port that's already in use is such an exit, so while another pitwall holds the port, the job tries every 10 seconds and starts once the port is free.
- **A setting that can't work,** such as a missing token file, one others can read, a token pitwall refuses, or no `dist/cli.js`, is written to the log and the job stays stopped. Fix it, then `launchctl kickstart` it.
- **Its resource class is Interactive,** the same as an app, so macOS doesn't throttle its CPU or disk the way it does a background job's when the machine is busy.

## In the page

- **Three columns:** repos, then the selected repo's sessions, then the open session. Needs you, All sessions and Starred head the repo list. On a narrower window the session view lies over the list, and the repo list becomes a drawer.
- **A session's view** has its conversation, a Terminal tab for a background session, and a Sub-agents tab once it has any. An interactive session's view ends with a message box, where ⌘↵ (Ctrl+Enter elsewhere) sends and Enter adds a line. Its actions menu stops or removes a background session, ends a running interactive one, opens the directory in an editor and copies the session's commands. With a session open, New session starts in its directory, which you can change. An ended session's view offers Resume in background.
- **The supervisor** is first in the repo list: its view, in the third column, is your conversation with it, with questions to start from, a message box with Stop, and its status and cost. Opening it starts nothing; Start or a message does. It answers first and drafts a message to a session, a new session, or a message to a finished session that pitwall resumes to take it, only when you ask; each waits as a card for you to send, edit or not send, and counts in Needs you. It never sees a session's reply: Sent and started lists each session it messaged, started or resumed, with its state, whether it needs you, and Open, so you carry on in the session.
- **Permission prompts** of sessions with the [plugin](plugin.md) are cards at the top of Needs you, and in the session's own view, with the tool, its whole input, Allow and Deny (W263). A card says whether the session's transcript has the same call: Claude Code often writes it there only after you answer.
- **Proposed sessions** are cards at the top of Needs you, one for each session that proposed one with the [pitwall plugin's skill](plugin.md), naming that session, with the folder, the name and the whole prompt, and counted in Needs you. Start checks the proposal, then opens New session filled in with it, to change before you start it. Dismiss, or starting it, takes the card away; so does the session's next turn, if it proposes nothing.
- **Finished and ended sessions** sit in a Finished section at the end of each list. A snooze takes a session that needs you out of Needs you for an hour, three hours, until tomorrow or next week, or until it's woken by a turn you didn't start, such as another session's message or a background task finishing. Its flag, "It doesn't need me", says Needs you got it wrong: pitwall logs it for counting the false calls, takes the session out of Needs you, and asks the session what, if anything, it needs (`npx tsx scripts/flag-report.ts` reads the log).
- **Pull requests** are listed with the session that worked on them last, or as rows of their own, under their repos. A pull request with no session has a New session button on its row and in its view, which opens New session in its clone, named `pr-<number>`, with a first prompt that names the pull request and why it needs you, all of which you can change; the new session then owns it. For a repo you haven't cloned, Clone and start says where it will clone it first, then opens New session there. A finished or ended session that owns an open pull request stays in the list, with Resume on its row. Not for me, on a pull request's row or in its view, takes it out of Needs you and every count, into a Dismissed section at the end of the list, until something new happens: a new review request or mention of you, or on your own, a new review or failing CI. pitwall keeps it in `~/.pitwall/pr-dismissals.json`, and never acts on GitHub.
- **Open in an editor:** a path in a message, or a link to a file in the Conversation or Terminal tab, opens in VS Code or Cursor at its line. It uses the editor you last used, else the config file's `editor`, else asks. A file outside your workspaces asks first.
- **Keyboard:** `/` filters, `n` starts a session, `j` and `k` step to the next or previous session, `s` stars the open session and `?` lists every shortcut. F6 leaves the terminal. The shortcuts dialog can turn the single-key ones off.
- **Usage,** from the header's chart button: what's using your plan's week, from this week's reset (or the last 24 hours, 14 or 30 days), by day or hour, repo, session and model, and main sessions against sub-agents, with the plan's weekly percentage when Claude Code's `/usage` gives it. Cache reads and writes have their own columns, and cost is an estimate at API list prices.
- **The run rate,** on the header's Usage button: the plan's week, such as "Week 45%", and the five hours' when Claude Code reports one, amber from 70% and red from 90%, with "Ahead of pace" while the week is over the line to your weekend reserve, 80% by Friday 18:00 unless the config file's `runRate` says otherwise. Its tooltip and the Usage view say how far from the line, and, once the week has 6 hours of readings, when it would reach 100% at this rate, as a range. A figure over 10 minutes old says how old. The Usage view's This week draws it as a chart: the week's readings, the trend, the line to your reserve and 100%.
- **Preferences:** how to group sessions (by main repo, where they started, or every repo they worked in), which tab a running background session opens on, whether the terminal takes the keyboard, the model and effort for each kind of work, with what recaps and the supervisor have cost, the context limits, and what pitwall does once a session hands off (the hand-off mode; a background job's own, for its thread, is in the Session view's actions menu). The header's theme switch follows the system, or sets light or dark.
