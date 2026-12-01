# pitwall

The pit wall for your Claude Code sessions: watch every one on your machine, steer it, and start new ones, from a local web UI.

Run many Claude Code sessions at once, across terminals and repos, and it's hard to see which ones need you. pitwall shows them all in one place, including the sessions it didn't start: the third-party session managers checked before it was built see only the sessions they launch themselves ([D1](docs/decisions.md#d1---the-session-list-comes-from-claude-agents---json---all)).

![pitwall in the light theme: Needs you, All sessions, Starred and the repos on the left; the starred sessions in the middle, each with its repo, its status and what it needs from you; and on the right, an open session's recap, why it started and where it is, then its to-dos, each tagged with who it waits on, then its conversation, ending with the question it asked you, above the message box](docs/images/pitwall-light.png)

*The sessions and the conversation in the screenshot are made up.*

## What it does

Claude Code has two kinds of session, and pitwall handles both. Interactive sessions run in your terminals. Background sessions are started with `claude --bg` and run by Claude Code itself, with no terminal of their own.

- **Lists every Claude Code session under a directory,** wherever it was started: Warp, Cursor or any other terminal. Sessions are grouped by git repo, with worktrees under the repo they belong to. Finished background sessions, and interactive sessions that ended recently, stay listed.
- **Shows which sessions need you, and why:** a prompt on screen, a question it asked you, what Claude Code says a background session needs, or what its recap says it's waiting on you for. Snooze one for 1 or 3 hours, until tomorrow or Monday at 9:00, or until it's woken; or flag one with "It doesn't need me", which pitwall logs and asks the session what's still open. A pull request you're not taking on, such as a review you won't do, is Not for me: it leaves Needs you until something new happens on it.
- **Recaps each session, for someone with no context:** what it's doing, its goal and why it matters, what's done, what it's working on now, then what's next and who acts, with what's waiting on you written as questions you can answer. The recap's Plan section shows where the session is in the plan it's working through: the milestones or work items done, the one it's on, the ones still to come, and how the plan changed.
- **Shows how big each session's context is:** a row flags a session whose last call carried over 200K tokens of context, in amber, or over 400K, in red, since every call sends all of it again; its view has the number and suggests handing off or `/compact`.
- **Opens a session** to read its conversation, and its sub-agents' in a tab of their own. While it works, the conversation ends with what it's doing and for how long, such as "Working · 2m 14s, Running Bash: npm test", or what it's waiting on you for.
- **Lets you steer it:** send an interactive session a message, or drive a background session in a terminal in the page, permission prompts and dialogs included.
- **Starts new sessions** in any directory under a root, with files attached to the first prompt. It also stops and removes background sessions, ends a running interactive session, leaving its terminal at the shell, and brings an ended interactive session back in the background.
- **Opens a session's directory** in VS Code or Cursor.
- **Has a supervisor you talk to** instead of visiting each session: a Claude Code session pitwall runs, which reads your sessions and drafts messages to them, new sessions and resumes, each sent only when you approve it. Attach a text file to a message, see how big its context is, and start a new conversation when it grows.
- **Takes a session's proposal for a new session:** with the [pitwall plugin](#the-pitwall-plugin), a session can end its turn proposing a separate session, for work whose result it doesn't need back. The proposal waits in Needs you, and you start it, after reading and changing it if you like.

**Status:** in daily use by its author, on macOS only so far, and still changing quickly. It runs from a clone of this repo and isn't published to npm. The [roadmap](#roadmap) says what's next.

## Try it

### What you need

- **macOS.** It's only been used on macOS. CI builds and tests it on Ubuntu, but nobody has run it on Linux or Windows.
- **Node 22 or later,** with npm. CI uses Node 22.
- **Claude Code,** logged in, with `claude` on your `PATH`. pitwall has been used with Claude Code 2.1.312. The one version it checks: messaging an interactive session needs 2.1.295 or later.
- **git,** to clone the repo, and for grouping sessions by repo.

### Run it

```
git clone https://github.com/leggetter/pitwall.git
cd pitwall
npm ci
npm run build
node dist/cli.js ~/code
```

- **The root:** `~/code` stands for the directory that holds your work. pitwall lists every session whose working directory is in it or below it. Give two or more roots, such as `~/work ~/oss`, to get a tab for each, or none for the current directory. To stop typing them, list them in the [config file](#configuration).
- **npm's notes:** `npm ci` may say it skipped install scripts for `esbuild`, `fsevents` and `node-pty`, as recent npm 11 releases do by default. On macOS that's fine: `node-pty`, the one native module, loads the macOS build it ships with, and pitwall makes its helper executable the first time it attaches. It may also report advisories in two dev dependencies, Vite and happy-dom. pitwall uses Vite only to build the web UI, never its dev server, and happy-dom only in `npm test`.
- **On Linux,** which is untried, `node-pty` ships no build and compiles in its install script, which needs Python, `make` and a C++ compiler. npm 10 runs that script, as CI does; npm 11 skips it unless it's approved (`npm help install-scripts`). Without it, attaching to a session fails with a message, and the rest of pitwall works.

### What happens

- **Your browser opens pitwall** at `http://127.0.0.1:4517/`, with a token: a random secret for this run, which the page needs to talk to pitwall. pitwall opens it through a launch file in `~/.pitwall/`, so the token is never in a command line that other users can see with `ps`. The page then moves the token out of the address bar.
- **If it doesn't open,** use the link pitwall prints: `pitwall is running at http://127.0.0.1:4517/#token=…`.
- **A new token every run.** A tab from an earlier run can't reconnect, so use the new link. `PITWALL_TOKEN` fixes the token, for a pinned tab on a single-user machine (see [Use](#use)).
- **If port 4517 is busy,** pitwall uses a free port and says so. `--port <n>` picks one, and fails if it's busy.
- **To stop pitwall,** press Ctrl+C in its terminal. Your sessions keep running: a terminal open in the page detaches without stopping its session, and pitwall's relay and supervisor sessions, if it started them, stop with it. The supervisor's conversation is resumed the next time you open it.

### What it reads, and what it does only when you ask

- **It reads, and changes nothing:**
  - `claude agents --json --all`, every 5 seconds, for the list of sessions.
  - Each session's transcript in `~/.claude/projects/`, its sub-agents' transcripts beside it, and a background job's state in `~/.claude/jobs/`, for what it's doing, whether it needs you, a new session it proposes, how big its context is, which repos it worked in, and the pull requests it opened, pushed to, was linked to by Claude Code, was given in a prompt or named in Claude's replies.
  - To find ended sessions, the start and end of every transcript in `~/.claude/projects/` changed in the last 30 days, whatever its directory, kept in memory. Only those under your roots are listed.
  - To tell a `/clear` from a new session, the same listing's changes, and for what happened while pitwall was off, a background job's two session IDs in `~/.claude/jobs/` and the first 64 KiB of its newest transcript, only for whether it opens with `/clear`. It keeps the links, IDs and paths only, in `~/.pitwall/lineage.jsonl`.
  - `ps` for when a session's process started, and, before End session, its command name and the parent pids, never a command line; `claude --version` before its relay starts; and `/Applications` and `~/Applications` for VS Code and Cursor.
  - Read-only `git` in the repos under your roots, to group sessions and find the repos each one worked in, and the directories under each root, for New session's list.
  - The git remotes of every repo under your roots, two levels down, and of every repo your sessions worked in, with `git config --local --no-includes --get-regexp`, at start, every 5 minutes, when the roots change and on Refresh, to place each pull request under the clone of its repo, or under the root whose GitHub owners cover it. It never fetches, pulls or changes a repo, and only with pull requests on.
  - For the Usage view, only while you have it open and ask: the token counts in the transcripts of the last 30 days, never their text, each file read on from where the last read stopped, for every project in `~/.claude/projects/`, not only those under your roots, so the view, and the supervisor's usage tool, cover every session on the machine; read-only `git -C` in each directory those transcripts name, to group them by repo; and the plan's weekly percentage and reset from Claude Code's `/usage`, which `claude -p` answers without a model call, at most once every 5 minutes, whether or not a read works, shared with the run rate. Each day's totals, numbers only, are kept in `~/.pitwall/usage-days.json`, so a day still counts after Claude Code deletes its transcripts.
  - For the header's run rate, only while a pitwall page is open and visible: the same `/usage` percentages, at most once every 5 minutes however many pages are open, whether or not a read works. That's for each pitwall: two running at once each run `/usage`. Each reading of the week, its time, percentage and reset only, is kept for 8 days in `~/.pitwall/usage-readings.json`, for the pace's projection. **`--no-usage` turns every `/usage` call off;** the Usage view's token totals still work.
  - **One exception, in pitwall's own install:** on macOS, before each terminal attach, pitwall adds the execute bits to node-pty's `spawn-helper` in its `node_modules`, which node-pty 1.1.0 ships without them and `npm ci` puts back so. Only a regular file of yours, never through a link, and only the execute bits.
  - `gh api graphql` on github.com, with your GitHub login, at start, every 3 minutes and on Refresh, at most once a minute: three searches, each in pages of 25, for your open pull requests, the open ones that ask your review, or a team's you're on, and the open ones that mention you. `--no-prs` turns it off, and pitwall then never runs `gh`.
- **It sends excerpts of your sessions' transcripts to a model, Anthropic's by default, for recaps** ([D26](docs/decisions.md#d26---recaps-whats-sent-when-and-what-they-can-change)):
  - **What:** for each recap, one `claude -p` call to Haiku 5.5, with whatever credentials and provider `claude` finds in pitwall's environment: your Claude login, as your sessions use, unless `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, or Bedrock's or Vertex's variables are set where you start pitwall, in which case they're used. A first recap sends the session's name and repo; its first prompt, up to 3,000 characters; your later messages to it, up to 6,000 characters; Claude Code's own short recap of it; its newest compaction summary, up to 12,000 characters; and its latest turns, up to 24,000 characters, one line each, where a tool call is Claude Code's one-line summary of it, such as `Bash: npm test`. An update sends the name, repo and your messages, the first prompt, up to 1,500 characters, the previous recap and the turns since instead, up to 8,000 characters, and your own lines among older turns since, up to 8,000 more, so an answer of yours isn't left out; a compaction since the previous recap makes the next one a first recap. Every recap also sends the state of up to 5 of the session's pull requests from pitwall's list of open pull requests: yours, those that ask your review and those that mention you, private repos' included: each one's repo, number, title, draft, checks and review, or that one it opened is no longer open. It gets back why the session was started, what it's working on and why, the plan it's working through in a line, with its items in order, each done, now, next or dropped, and how the plan changed, a short summary, its to-dos in order with who each waits on (you, the session, CI or someone else), what it's waiting on, and a title.
  - **When:** once a running session's turn has ended and it's been idle 5 minutes since something new, or 15 for an update to a recap it has (5 for a background job that says it's done, with its process still running); once for each new activity of a finished or ended session that owns an open pull request needing you, by itself, so that session's transcript excerpts are sent without a click; and when you ask for one, which a session's view does as it opens when it has no recap, or a stale one and its turn has ended. At most 2 at a time and 500 a day, each about $0.001 at API list prices, or about $0.002 for a first recap; on a Claude subscription they count against its usage limits instead. The day's count is kept in `~/.pitwall/recap-budget.json`, the day, the calls and their cost and nothing else, so a restart, or a second pitwall, shares it. `npm run dev` turns recaps off unless `PITWALL_DEV_RECAPS=1`.
  - **How it's fenced:** the call has no tools, loads none of your settings, hooks, plugins, `CLAUDE.md` or MCP servers, saves no session, runs at low effort unless you choose another, may write at most 8,192 tokens, and runs in `~/.pitwall/recap/`, where nothing is written. Each session's newest recap is kept in `~/.pitwall/recap-store/`, a 0700 folder of one 0600 file per session, with only the recap, when it was made and how far into the transcript it reads, so a restart doesn't make them again; a recap is removed when its session leaves the list, or when pitwall starts and it's more than 30 days old, and pitwall reads the files back as strictly as a model's answer.
  - **What a recap can change:** what the page shows: the recap, the session's title, Needs you, which a recap can add a session to but never take one out of, and a done background job's badge, "Waiting on someone else", "Waiting on CI" or "Waiting on another session" in Done's place, with line 2 then naming the job's own pull request. Text in a transcript can steer what a recap says, as with any summary: at worst it chooses a session's title and, with Needs you, its line 2, up to 400 characters, shown as plain text. A recap can't run or send anything.
  - **`--no-recaps` turns them off,** and pitwall then never runs a recap call.
- **It sends what it knows of your sessions to a model, Anthropic's by default, when you talk to its supervisor** ([D4](docs/decisions.md#d4---the-supervisor-is-a-headless-claude-code-session-that-pitwall-runs-with-read-only-tools-from-its-own-mcp-server)):
  - **What:** the supervisor is one `claude -p` session on Opus 5.5, `pitwall-supervisor`, with whatever credentials and provider `claude` finds in pitwall's environment, as for recaps. It sends your messages, its system prompt, and what its tools return when it calls them: the sessions pitwall lists, each one's name, id, repo, state, why it needs you, its recap's summary, the pull requests it owns and its last activity, filtered by repo, pull request or words, and each one's directory and whole recap when it asks for detail; a session's latest turns when it reads one, at most 40 entries or about 30,000 characters a call, each entry cut to 2,000; your open pull requests, with their titles, failing checks' names, where pitwall lists them and the session that owns each; and a session's whole recap. Each tool's answer is at most 40,000 characters, and marks everything that came from a session, a recap or GitHub as untrusted data.
  - **When:** only once you open it or send it a message. It doesn't start with pitwall, and isn't started again when it stops: your next message, or Start, does that. A short turn costs about $0.002 to $0.06 at API list prices, the first of a conversation the most, and a turn that reads several sessions in full more; on a Claude subscription it counts against its usage limits instead.
  - **How it's fenced:** its one built-in tool is Claude Code's `SendMessage`, so no Bash, files or web; beside it, the five read-only tools of pitwall's own MCP server, its `spawn_session` and its `resume_session`; it loads none of your settings, hooks, plugins, `CLAUDE.md` or MCP servers, refuses messages from other sessions, and runs in `~/.pitwall/supervisor/session/`, where nothing is written. pitwall's MCP server answers only with a token made for each supervisor process and kept in a 0600 file, never the page's token or key, and refuses any request a browser could send.
  - **What it can do:** read, answer you, and propose a message to a running session or a new background session in a folder under your roots. Each proposal waits as a card in its view, with its whole text, until you Send it, edit it or press Don't send: Claude Code asks pitwall before each such call, and pitwall holds it for your click (W115). Nothing else it asks for is allowed, and it can't run a command or change a file. A card you don't answer is declined after 29 minutes, and one pitwall can't check, such as to a session that has ended, never shows. Text in a session's transcript could still talk it into proposing something, which is why you see every word before it goes: the card shows the exact text that would be sent, pitwall refuses any proposal with a character that wouldn't show on screen, such as a terminal escape, a zero-width or a tag character, and a long one says how many lines it has, to scroll through before you Send. A message ends with one fixed line of pitwall's, shown on the card, saying it's from the supervisor with your approval and that a reply to it will be refused, since the supervisor takes no messages from sessions; a reply a session sends it anyway shows in that session's conversation, with the refusal in pitwall's words. Turning approvals off isn't possible yet.
  - **What's kept:** its session id and its system prompt's version, in `~/.pitwall/supervisor/state.json`, so it resumes the same conversation, everything you've sent it included; a new version of the prompt starts a new one. Claude Code keeps its transcript in `~/.claude/projects/`, as for any session.
  - **A new conversation:** its header shows how much context its last call carried, "Context 84K", and New conversation, after you confirm, stops it and forgets the conversation, so your next message starts afresh. The old transcript stays on disk.
  - **Connectors, if you add them:** `supervisor.connectors` in the [config file](#configuration) can give it read-only tools from services such as Slack or Notion, the ones you choose. Then what those tools return, other people's messages, pages and emails included, goes to the model too, and its queries go to that service; pitwall can't mark that text untrusted as it does its own, so the supervisor's instructions say to treat all of it as data. Off unless you list one; `--no-connectors` turns them off.
  - **`--no-supervisor` turns it off,** and pitwall then never runs it or a connector.
- **It acts only when you ask:**
  - **Message** a running session (an interactive one with your text; a background one only with pitwall's own fixed texts), through a headless Haiku session it runs, `pitwall-relay`, which can send only the exact message you wrote, to the session you picked. The session sees it as a message from another session, so a message can't approve a permission prompt.
  - **Attach** to a background session, in a terminal in the page. Opening a running one's view attaches to it by default, since that's where it takes input. One that has finished asks first, because attaching restarts it.
  - **Start** a session with `claude --bg`, and **stop** or **remove** a background one with `claude stop` or `claude rm`, after a confirmation. A session pitwall starts or resumes gets your environment without pitwall's own variables, and with PATH's absolute entries only, a leading `~` expanded, so a relative entry such as `./node_modules/.bin` isn't on it ([D23](docs/decisions.md#d23---a-childs-path-keeps-only-its-absolute-directories)).
  - **End** a running interactive session, after a confirmation, by sending its Claude Code process SIGTERM, never SIGKILL. Its terminal goes back to the shell, and its conversation is kept, but a reply in progress is lost. One that's still working asks again, naming what's running. pitwall never ends a relay, its own or another pitwall's, or a process it runs under.
  - **Resume** an ended interactive session, or a background one that has stopped, in the background, with `claude --resume <id> --bg`.
  - **Clone** a pull request's repo, when no root has a clone of it, with `gh repo clone` and your GitHub login, into the root that claims its owner, after a click that shows where and whose it is: a pull request that isn't yours gets a warning that cloning it puts someone else's code on this machine. pitwall picks the folder itself, refuses one that exists, and never clones into your home folder or a folder above it, where a new folder could be `~/bin` or `~/Applications`. It clones into a hidden temporary folder in the root and moves it into place only then, and removes only that temporary folder when anything fails, or when pitwall stops mid-clone ([D25](docs/decisions.md#d25---cloning-a-pull-requests-repo-is-the-servers-decision-after-a-click)).
  - **Open** a session's directory in VS Code or Cursor.
- **Its own files are in `~/.pitwall/`:** the launch file, its relay's folders, the empty folder its recap calls run in and the day's recap count, the supervisor's folder, the files you attach to a new session's first prompt, `server.json` with its address and process id while it runs (for the [plugin](#the-pitwall-plugin)), and what each session pitwall started with a profile used, in `session-launches.json`, so its resume uses it again. An attachment is deleted after an hour if it's unused, or 7 days after its session started. `PITWALL_HOME` moves the folder, and the [config file](#configuration) you may keep there. The relay and the supervisor are Claude Code sessions too, so Claude Code keeps their transcripts in `~/.claude/projects/`, as it does for every session.

### Security, in brief

A page that can type into your sessions can run code as you, so pitwall guards it. "Security" in [`PLAN.md`](PLAN.md) has the rules, and [`docs/decisions.md`](docs/decisions.md) the reasoning.

- **Localhost only:** the server listens on 127.0.0.1 alone, and trusts no other host name, not even `localhost`.
- **A token:** every API request and the WebSocket need it. The page proves it holds the token over the WebSocket instead of sending it, and anything that changes state also needs a key that only that page gets.
- **`Host` and `Origin` checks:** `Host` must be `127.0.0.1:<port>` on every request, against DNS rebinding. A WebSocket must come from pitwall's own page, an API request from another origin is refused, and there's no CORS.
- **A strict Content Security Policy:** the page loads only pitwall's own files, and no other site can put it in a frame.
- **Recaps leave your machine:** unless you start pitwall with `--no-recaps`, it sends excerpts of your sessions' transcripts to the model `claude` reaches from pitwall's environment, Anthropic's on your Claude login by default, for each session's recap, as [above](#what-it-reads-and-what-it-does-only-when-you-ask). The call can't use a tool, and what comes back is only shown.
- **So does what the supervisor reads,** once you start it or message it, unless you start pitwall with `--no-supervisor`: your sessions' list, recaps and pull requests, and a session's latest turns when it reads them. It reads through pitwall's own MCP server, which takes only a token made for each supervisor process, refuses any request with an `Origin`, so no web page can reach it, and checks `Host` as every route does; and it messages a session, starts one or resumes a finished one only after your click on its card.

### Caveats

- **Undocumented rows:** pitwall finds the interactive sessions running in your terminals through their rows in `claude agents --json`, which Claude Code's docs don't describe: they describe background sessions only. If a release drops those rows, pitwall loses most of its value ([D1](docs/decisions.md#d1---the-session-list-comes-from-claude-agents---json---all)).
- **Internal files:** transcripts, sub-agents' folders and job state are Claude Code's internal formats, which change between versions. pitwall reads them read-only, behind adapters that fail soft: a file it can't read shows as unavailable, or as less detail, never as a crash.
- **A running interactive session can only be messaged, not driven.** For anything more, such as answering a prompt, type `/bg` in the session's terminal to move it to the background, and pitwall can then attach to it ([D2](docs/decisions.md#d2---interactive-sessions-relay-messages-or-bg-for-full-control)).
- **Untrusted directories:** Claude Code won't start a session from a script in a directory you haven't trusted. New session, or Resume in background, then shows Claude Code's error, the command to run, and **Trust this folder…**, which opens Claude Code's own trust prompt in a small terminal in the page. Only the arrow keys, Enter and Esc reach it, and only while Claude Code is asking a question, and once you answer Yes the session starts, or resumes, by itself. pitwall never writes trust itself: Claude Code does, when you answer its prompt. A repo pitwall clones isn't trusted either, even under a root you trust, since Claude Code's trust in a folder doesn't cover a git repo inside it: run `claude` in it once, as New session says after the clone. Trusting it lets the repo's own Claude Code settings, hooks and MCP servers run, so only trust a repo whose code you'd run.
- **Cost:** each message you send starts a turn on the target session's own model, plus a Haiku turn in the relay. Each message to the supervisor is a turn on Opus 5.5, and each of its messages you send starts a turn on the target session's model too.

## Use

From the clone, after `npm run build`:

```
node dist/cli.js [root...] [--config <path>] [--port <n>] [--interval <seconds>] [--no-open] [--no-prs] [--no-recaps] [--no-supervisor] [--no-connectors] [--no-usage]
node dist/cli.js --connector-tools <name> [--config <path>]
```

`npm start -- [root...]`, with the same options, runs the same thing.

| Option | What it does | Default |
| --- | --- | --- |
| `root...` | The directories to watch. Sessions whose working directory is in a root or below it are listed. Two or more roots get a tab each. They replace the config file's roots | The config file's roots, or the current directory |
| `--config <path>` | Read this [config file](#configuration) instead of `~/.pitwall/config.json`. It must exist | `~/.pitwall/config.json`, if it's there |
| `--port <n>` | The port on 127.0.0.1. A busy default falls back to a free port; a port you give fails if it's busy. `0` always picks a free one | 4517 |
| `--interval <seconds>` | How often to poll `claude agents`, in whole seconds from 1 to 300 | 5 |
| `--no-open` | Don't open the browser. `PITWALL_NO_OPEN=1` does the same | Opens it |
| `--no-prs` | Don't list your open pull requests, so pitwall never runs `gh`. Without it, pitwall runs `gh api graphql` at start, every 3 minutes and on Refresh, for your open PRs on github.com, and those that ask your review or mention you; `gh` must be installed and logged in | Lists them |
| `--no-recaps` | Don't recap your sessions, so pitwall never runs a recap call. Without it, pitwall sends excerpts of a session's transcript to Haiku 5.5 with `claude -p`, on your Claude login unless pitwall's environment gives `claude` other credentials, once its turn has ended and it's been idle 5 minutes (15 for an update), once per activity for a finished session whose pull request needs you, and when you ask, at most 500 calls a day, and keeps each session's newest recap in `~/.pitwall/recap-store/`; with it, pitwall reads and writes neither ([D26](docs/decisions.md#d26---recaps-whats-sent-when-and-what-they-can-change)) | Recaps them |
| `--no-supervisor` | Turn the supervisor off, so pitwall never runs it. Without it, pitwall starts the supervisor, a `claude -p` session on Opus 5.5, only when you open it or send it a message, and it reads what pitwall knows of your sessions and pull requests through pitwall's own MCP server, and proposes messages, new sessions and resuming finished ones that go only after your click ([D4](docs/decisions.md#d4---the-supervisor-is-a-headless-claude-code-session-that-pitwall-runs-with-read-only-tools-from-its-own-mcp-server)) | Runs it when asked |
| `--no-connectors` | Give the supervisor none of the [connectors](#configuration) in the config file, so pitwall never starts one | Starts each with the supervisor |
| `--connector-tools <name>` | Ask a connector's server for its tools, once, print them with the ones its server says are read-only preselected, and the `tools` and `otherTools` lists to paste into the config file, then exit. It says first what it will run. For an OAuth connector, a URL with no headers, it lists them through a short `claude -p` on Haiku with the sign-in Claude Code keeps, or prints how to sign in | |
| `--no-usage` | Don't read your plan's usage percentages, so pitwall never runs Claude Code's `/usage`. Without it, while a pitwall page is open and visible, pitwall runs `/usage` with `claude -p`, which answers without a model call, at most every 5 minutes, for the header's run rate and the Usage view's plan's week. The Usage view's token totals from your transcripts work either way, its week then the last 7 days. |
| `-h`, `--help` | Show the help, with every option and variable | |
| `-v`, `--version` | Show the version | |

- **`PITWALL_TOKEN`:** a fixed token instead of a new one every run, so a pinned tab keeps working across restarts on the same port. It must be at least 32 characters from `A-Z`, `a-z`, `0-9`, `-` and `_`, with at least 8 different ones and not one piece repeated, as in `abcabc…`. It isn't printed. Any page or script that ever saw it can drive every later run that uses it, so use it only on a single-user machine ([D7](docs/decisions.md#d7---the-browser-is-opened-through-a-launch-file-not-a-url-with-the-token-in-it)). pitwall reads it from the environment only, never from a `.env` file.
- **`PITWALL_HOME`:** where pitwall keeps its own files and reads its config file, instead of `~/.pitwall`.

### Configuration

With `--config <path>`, pitwall reads that file, which must exist. Without it, pitwall reads `config.json` in `~/.pitwall`, or in `PITWALL_HOME` when that's set, if it's there; with no file, every setting is its default. It's JSON, with `//` and `/* */` comments and trailing commas allowed. For now it holds the roots, each root's GitHub owners, the model and effort for each kind of work pitwall starts, work profiles for New session, the run rate's weekend reserve, and the supervisor's connectors:

```jsonc
{
  "roots": [
    // A path: absolute, or starting with ~/
    "~/oss",
    // Or an object, with the GitHub owners whose pull requests it lists
    { "path": "~/work", "github": { "owners": ["example-co"] } },
  ],
  // Each optional, and each field in it
  "work": {
    "session":    { "model": "opus", "effort": "high" },
    "subagents":  { "model": "sonnet" },
    "supervisor": { "model": "claude-opus-5-5", "effort": "medium" },
    "recaps":     { "effort": "low" },
  },
  // The header's weekend reserve: at most this share of the plan's week by this day and time
  "runRate": { "percent": 80, "day": "friday", "time": "18:00" },
  // The editor a file link opens in when you haven't chosen one in this browser: "vscode" or "cursor"
  "editor": "cursor",
  // Work profiles for New session and the supervisor, by name; each field optional
  "profiles": {
    // Replaces the built-in Review
    "Review": { "model": "sonnet", "effort": "high", "subagentModel": "sonnet", "skill": "agent-roles:role-reviewer" },
    "Quick fix": { "model": "haiku", "effort": "low" },
  },
  // The supervisor's read-only connectors: made-up examples
  "supervisor": {
    "connectors": [
      // Signed in through Claude Code's OAuth: pitwall --connector-tools docs prints how
      { "name": "docs", "server": { "url": "https://mcp.example.com/mcp" }, "tools": ["search", "fetch"], "otherTools": ["create_page"] },
      // A header from a variable in pitwall's environment
      { "name": "tickets", "server": { "url": "https://tickets.example.com/mcp", "headers": { "Authorization": "Bearer ${TICKETS_API_KEY}" } }, "tools": ["search_tickets"] },
      // A command pitwall runs, with only the variables it names
      { "name": "chat", "server": { "command": "npx", "args": ["-y", "example-chat-mcp"], "env": ["CHAT_TOKEN_VALUE", "HOME"] }, "tools": ["search_messages"], "otherTools": ["post_message"] },
      // A connector your Claude account already has on claude.ai, by its display name: no credential here
      { "name": "team-chat", "claudeAi": "Team Chat", "tools": ["chat_search", "chat_read_channel"] },
    ],
  },
}
```

- **`roots`:** the roots to watch when you give none as arguments. Each is a path, absolute or starting with `~/`, or an object with a `path` and `github`.
- **`github.owners`:** whose pull requests a root lists for repos it has no clone of: a list of GitHub users and organizations, `"all"` for every owner no other root lists, or `"none"` for pull requests in its own clones only. Without it, each owner goes to the root with the most clones whose `origin` remote points at it; another remote, such as `upstream`, never counts, since it can name anyone, and a stranger's pull request that mentions you would then be offered for Clone. List an owner here to claim it anyway. An owner can be listed for one root only, and only one root can have `"all"`. The page lists each pull request under its clone's group, or under the root that claims its owner as a repo that isn't cloned.
- **`work`:** the model and effort for each kind of work pitwall starts, each `{ "model", "effort" }`, both optional:
  - **`session`:** where no dialog chooses, as `--model` and `--effort` on `claude --bg`: one pitwall started without a profile that you resume, and the fields a profile leaves out. New session fills its Model and Effort from a profile, and offers these as each field's first option, Default. A session pitwall started with a profile resumes on what it started with (below), and one started elsewhere resumes as it was. pitwall drops an inherited `CLAUDE_CODE_EFFORT_LEVEL`, which Claude Code puts before `--effort`, wherever it passes an effort or `default`, but one set in your settings' `env` (such as `~/.claude/settings.json`) still beats it for sessions, which load your settings.
  - **`subagents`:** the same sessions' sub-agents' model, as `CLAUDE_CODE_SUBAGENT_MODEL` on their environment, for sub-agents whose definition names no model. New session fills its Sub-agents from a profile, and offers this as the field's first option, Default. Model only: Claude Code has no effort setting for sub-agents apart from the session's own, so an `effort` here is an error.
  - **`supervisor`, `recaps` and `relay`:** `--model` and `--effort` on their `claude -p`, which load none of your settings. Recaps take `low`, `medium` or `high` only: a recap may write 4,096 tokens, thinking included, and `xhigh` or `max` could use them up.
  - **Values:** a model is one of Claude Code's aliases (`opus`, `sonnet`, `haiku`, `fable`, `best`, `opusplan`, `opus[1m]`, `sonnet[1m]`; sub-agents take the first four) or a full model name such as `claude-opus-5-5`; an effort is `low`, `medium`, `high`, `xhigh` or `max`; `"default"` for either means Claude Code's own, with no flag. pitwall checks each against these before passing it on, never as free text. Without them: no flags for sessions, as before, the supervisor on Opus 5.5, recaps on Haiku 5.5 and the relay on `haiku`, each at its model's default effort.
  - **In the app:** Preferences' Models and effort changes any of them for the run, and New session's Model, Effort and Sub-agents for one session. For sessions and their sub-agents, Preferences reaches resumes of sessions pitwall started without a profile, where no dialog chooses, the fields a profile leaves out, and New session's Default options. pitwall's server keeps those until it stops; they don't change the file. Preferences shows what recaps cost today and the supervisor this run. A change reaches the next session, recap or start of the supervisor or relay, never one that's running. If Claude Code refuses a model all the same, recaps and the supervisor say so in pitwall's words, naming the setting to change.
  - **Claude Code's own defaults:** where pitwall passes no flag, Preferences and New session say what Claude Code would use and why, such as "Default: Opus 5.5 (your Claude Code settings)" or "Default: high (CLAUDE_CODE_EFFORT_LEVEL)". pitwall's server works it out as they open from what Claude Code documents, read-only: `ANTHROPIC_MODEL`, the `model`, `effortLevel`, `modelSettings` and `maxEffortLevel` settings in your managed, project, local and user settings files, in their order of precedence, their `env` blocks, `ANTHROPIC_DEFAULT_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL` and `CLAUDE_CODE_SUBAGENT_MODEL` (that one from the settings files' `env` blocks only, since pitwall doesn't pass its own environment's on: W221), and each model's documented default effort. New session reads the chosen directory's project settings too. It never runs a model to find out: Claude Code has no command that prints it without one. What it can't see, it says: with nothing set, the model is "set by your Claude account" (your plan's default, or your organization's), and so is its effort; a policy from claude.ai or an MDM profile can change any of them. A model it doesn't recognise as one of Claude Code's is never shown, only where it's set, since a cloned repo's settings could hold any text there; and a top-level `effortLevel` in your user settings, which Claude Code's docs say Opus 5.5 and later ignore, is marked "may not apply" on models the docs don't cover.
- **`profiles`:** work profiles, a new session's launch settings by the kind of work, which New session's Profile picker and the supervisor's drafts offer. Each is `{ "model", "effort", "subagentModel", "skill" }`, every field optional:
  - **Built in:** Build (`claude-opus-5-5`, high, sub-agents on `sonnet`), Review (`sonnet`, high, sub-agents on `sonnet`), Security review (`claude-opus-5-5`, xhigh, sub-agents on `opus`) and Docs (`sonnet`, medium, sub-agents on `sonnet`), none with a skill. New session starts on Build. A profile in the file with a built-in's name, ignoring case, replaces it whole; the others follow the built-ins, in the file's order. At most 30; a name is 1 to 40 letters, digits, spaces, `.`, `_` and `-`, and `Customized` and `Custom` are New session's.
  - **`model` and `effort`:** as `work.session`'s, and checked the same way. Picking a profile fills New session's Model, Effort and Sub-agents with its own; change any of them and the picker shows Customized, and the profile's skill still applies. Picking a profile again fills all three again. A field a profile leaves out is on its Default, `work.session`'s or `work.subagents`', or the app's override for the run.
  - **`subagentModel`:** the session's sub-agents' model, as `CLAUDE_CODE_SUBAGENT_MODEL`, with `work.subagents`'s values, which fills New session's Sub-agents. A default only: a sub-agent whose definition or call names a model keeps it, and pitwall never sets `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`. Whenever pitwall passes a sub-agents' model, `default` included, it drops `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` from its own environment too, so the session runs on what New session showed; for `default`, that's Claude Code's own choice. pitwall never passes on its own environment's `CLAUDE_CODE_SUBAGENT_MODEL`, since a Claude Code session it runs inside sets it for itself (W221); one in a settings file's `env` still applies.
  - **`skill`:** a skill the session starts with, by name, without its `/`: letters, digits and hyphens, with one optional `plugin:` part, such as `agent-roles:role-reviewer`. The first prompt becomes `/<skill> <your prompt>`, which Claude Code runs as if you'd typed it. It must be installed where the session runs: if Claude Code doesn't find it, it says "Unknown command" and the prompt never reaches the model. pitwall refuses one of Claude Code's own commands or their aliases, such as `clear`, `compact` or `logout`, which would run instead of a skill; its bundled skills, such as `simplify` or `code-review`, are fine. pitwall keeps no prompts of its own; the instructions stay in the skill.
  - **On the server:** New session sends the profile's name and the model, effort and sub-agents' model it shows. pitwall's server checks each as it checks `work`'s, and takes the skill from its own profiles, never from the page.
  - **The supervisor:** it names a profile for each new session it proposes, by its exact name, and may name one to resume a finished session on; a name pitwall doesn't have is refused, never swapped for another. Its draft card shows the profile and exactly what it starts or resumes on, and you can pick another before you send it; what goes is what the card shows. With no profile named, a new session's card starts on Build, and a resume's on As it started. A resume on a profile uses its model, effort and sub-agents' model, never its skill, and keeps them for the next resume.
  - **Resume:** a session pitwall started with a profile, Customized included, resumes from pitwall on the model, effort and sub-agents' model it started with, never its skill again, across restarts too. pitwall keeps them in `~/.pitwall/session-launches.json`, at 0600: the profile's name, the short and session ids, a time and those three values, no prompt or other session content, for the 500 sessions most recently started or resumed. It checks them again as it reads them, and drops any that doesn't pass, which then takes the defaults; the supervisor's resume card says them.
- **`runRate`:** the weekend reserve the header's run rate measures against: at most `percent` of the plan's week used by `day` at `time`, local time, each optional. `percent` is a whole number from 1 to 100, `day` a day of the week in English, any case, and `time` `HH:MM`, 24-hour. Without it: 80% by Friday 18:00. The pace's line runs from 0 at the week's reset to `percent` at that time, then on to 100% at the next reset; the week is ahead of pace 3 points or more over it.
- **`supervisor.connectors`:** read-only tools for the supervisor from other services ([D28](docs/decisions.md#d28---the-supervisor-can-read-through-connectors-you-choose-read-only-and-nothing-else-changes)), at most 8, each `{ "name", "server", "tools", "otherTools" }`:
  - **`name`:** lowercase letters, digits and `-`, not `pitwall`; its tools are `mcp__<name>__<tool>` to Claude Code.
  - **`server`**, one of three: `{ "url", "oauth" }`, an HTTP server you sign in to once through Claude Code, which keeps the sign-in, so pitwall holds no secret (`oauth`, optional, takes a `clientId`, `callbackPort` and `scopes`, to narrow the grant where the service allows it); `{ "url", "headers" }`, where `Authorization` takes a variable from pitwall's environment as `${NAME}`, the only header that may carry a credential, since Claude Code drops it, and only it, when a server redirects to another host; or `{ "command", "args", "env" }`, a server pitwall runs with only `PATH` and the variables `env` names. A URL is `https`, or `http` to this machine only. The file holds variable names, never values: pitwall reads them at each start of the supervisor and writes them only into its 0600 MCP config. A connector whose variable isn't set is left out of that start. Nothing in it may hold `${` but a header, since Claude Code would fill that in from its own environment. A stdio connector's `command` runs as you.
  - **`tools`:** the tools you chose as read-only, the only ones the supervisor may call. `otherTools`: every other tool its server listed, kept out of the model's view. `pitwall --connector-tools <name>` prints both, with the ones the server says are read-only preselected; that's the server's claim, so keep only the tools that read. A tool in neither, such as one the server added since, stops the supervisor at its next turn until you run it again and update the lists.
  - **A claude.ai connector** (W191), `{ "name", "claudeAi", "tools" }`: a connector your Claude account already has, such as Slack or Notion, chosen by its display name in `claudeAi`, with no credential in the file: the sign-in is Claude Code's, from claude.ai. `pitwall --claude-ai-connectors` lists the names your account has. `pitwall --connector-tools <name>` lists the connector's tools with no model turn, so no tokens, marking `[read-only]` (the connector's own claim) or `[no hint]`, and `[may take a URL]` on a name that looks like it takes or fetches one, and prints the `tools` list to paste: every read-only tool except those. At each start of the supervisor, pitwall asks Claude Code for your account's connectors and their tools, and denies every connector you didn't choose and every other tool of the ones you did, so a connector you add on claude.ai later never reaches the model. There is no `otherTools`: pitwall works that out. If that look-up fails, or a chosen connector is `needs-auth` or `failed`, the supervisor starts without it and says why in pitwall's log. It uses `--setting-sources ""` and drops `--strict-mcp-config` only when you list one.
  - **Never choose a tool that takes a URL or fetches one,** even if it only reads: what the supervisor puts in a read's arguments goes to that address with no card, and a steered model could put your sessions' text there. `--connector-tools` marks the common shapes `[takes a URL]` and leaves them out of `tools`, but it can't catch every one, so check a tool's inputs yourself.
  - **Results:** each goes to the model as it comes, cut at 11,000 tokens rather than saved to a file. Claude Code otherwise saves a large tool result under `~/.claude/projects/`; pitwall logs it if that still happens.
- **Precedence:** a flag, then an environment variable, then the file, then the default. Roots you give as arguments replace the file's, not add to them, but each still keeps its `github` settings when it's the same directory as a root in the file, by its real path, so `pitwall ~/work` alone keeps `~/work`'s owners.
- **Mistakes:** a bad value stops pitwall with a message naming the key and the file, as a bad flag does. An unknown key is a warning, so an older pitwall can read a newer file.
- **Security** ([D24](docs/decisions.md#d24---a-config-file-beside-the-flags)): the file decides which directories pitwall reads, so on macOS and Linux it must be yours and not writable by group or others, or pitwall refuses it. It never holds a token: a key named like one, or a GitHub token anywhere in it, is an error, since `PITWALL_TOKEN` comes from the environment only and GitHub's stays in `gh`. No message quotes a value from the file. Nothing in it can turn off the token, the `Host` and `Origin` checks or listening on 127.0.0.1 alone, and pitwall reads no config file from inside a repo.

### The pitwall plugin

pitwall ships a Claude Code plugin, in [`plugin/`](plugin/), for the sessions it watches. Install it once and every session on the machine gets these (a session pitwall starts, or resumes from an ended interactive session, gets the plugin with no install: pitwall adds `--plugin-dir` for the copy of its plugin folder that `npm run build` makes in `dist/plugin`, and Claude Code loads it once even where it is also installed. A stopped background job wakes with its own saved options, which hold the folder when pitwall started it after W197, since any flag on its resume would start a copy):

- **A short note at its start, while pitwall runs:** pitwall watches this session, at its link; a session it mentions gets a few words on what it is and its short ID linked in pitwall; and the `pitwall` skill proposes a new session. A `SessionStart` hook adds it, at a session's start and at `/clear`, compact, resume and fork. With no pitwall running it adds nothing. It is six lines, about 330 tokens by estimate, plus about 160 for the skill's listing; the first four measured about 200 on a fresh session's first call (W176). Two of them say to give each piece of work to a fresh sub-agent.
- **A fresh sub-agent for each piece of work (W197):** while pitwall runs, a message to a sub-agent that has finished and whose context is past 200K tokens is refused, with a reason that tells the session to start a new Agent call with a brief built from the repo and the agent's last report. A message to a running sub-agent, or to a finished one under 200K, goes through; a running one past 200K gets a warning with it. Past 200K and again past 400K, a sub-agent is told to finish its piece and report, and a session is told to hand off (the hand-off nudge, W133, now the plugin's). The hooks read each session's transcript and its `subagents/` folder (internal files, so any problem allows the message and prints nothing), and do nothing while pitwall isn't running. `PITWALL_SUBAGENT_THRESHOLD` and `PITWALL_HANDOFF_THRESHOLD`, in a session's environment, change the 200K.
- **The `pitwall` skill (`pitwall:pitwall`)**, which teaches a session to propose a new one: it ends its turn with a fenced `spin-off` block naming a folder, a name and the first prompt. Ask a session to spin off a piece of work, or let it propose one when it finds separate work. The block is the session's text, so pitwall treats it as untrusted: it shows nothing that doesn't show as itself, checks the folder is under a root, and starts nothing until you click Start session.

**Install it from a folder that only changes when you update it.** A local marketplace's plugin runs in place, read straight from its folder: a change to its files, the hook included, takes effect at the next session start, or at `/reload-plugins` in a session, with no `claude plugin update` ([Claude Code's docs](https://code.claude.com/docs/en/plugin-marketplaces#test-an-edit-to-a-plugin), and spike 015, finding 1). The hooks run in every session on the machine, and one of them can refuse a message, so install from a dedicated clone you keep on `main`, or from a copy, never from the clone you work in: there, checking out a branch or someone else's pull request (`gh pr checkout`) would run that branch's hook in every new session.

A dedicated clone, kept on `main` (or `cp -R plugin ~/pitwall-plugin` from a clone on `main`, and install that folder instead). Either way installs at user scope, for every repo:

```
git clone https://github.com/leggetter/pitwall.git ~/pitwall-plugin-source
claude plugin marketplace add ~/pitwall-plugin-source/plugin
claude plugin install pitwall@pitwall-local
```

`claude plugin install pitwall --marketplace ~/pitwall-plugin-source/plugin` does the last two in one step. To update, `git -C ~/pitwall-plugin-source pull` (or copy the folder again), and sessions started after it get the change. To try it in one session without installing it, start that session with `claude --plugin-dir <folder>`. `claude plugin uninstall pitwall@pitwall-local` removes it.

**How pitwall is found:** pitwall writes its address and process id, never its token, to `~/.pitwall/server.json` while it runs, and deletes it on close. pitwall writes it again every 30 s, and the hook adds the note only while the file is under 90 s old, that process runs and its port answers. A background session's hooks get Claude Code's background service's environment, not your shell's, so they read only `~/.pitwall/server.json`; a pitwall started with another `PITWALL_HOME` reaches only foreground sessions started with the same `PITWALL_HOME`. A session that was already running gets the note at its next `/clear`, compact or resume; attaching to it, from a terminal or pitwall's Terminal tab, adds nothing.

**The `spin-off` skill it replaces:** before the plugin, the same skill was `skills/spin-off/`, to install as a personal skill. It's now the plugin's `pitwall` skill, with the same block, so pitwall reads proposals from either. If you linked or copied it into `~/.claude/skills/spin-off`, remove that once the plugin is installed, so a session doesn't see the skill twice: `rm -r ~/.claude/skills/spin-off`.

### In the page

- **Three columns:** repos, then the selected repo's sessions, then the open session. Needs you, All sessions and Starred head the repo list. On a narrower window the session view lies over the list, and the repo list becomes a drawer.
- **A session's view** has its conversation, a Terminal tab for a background session, and a Sub-agents tab once it has any. An interactive session's view ends with a message box, where ⌘↵ (Ctrl+Enter elsewhere) sends and Enter adds a line. Its actions menu stops or removes a background session, ends a running interactive one, opens the directory in an editor and copies the session's commands. With a session open, New session starts in its directory, which you can change. An ended session's view offers Resume in background.
- **The supervisor** is first in the repo list: its view, in the third column, is your conversation with it, with questions to start from, a message box with Stop, and its status and cost. Opening it starts nothing; Start or a message does. It answers first and drafts a message to a session, a new session, or a message to a finished session that pitwall resumes to take it, only when you ask; each waits as a card for you to send, edit or not send, and counts in Needs you. It never sees a session's reply: Sent and started lists each session it messaged, started or resumed, with its state, whether it needs you, and Open, so you carry on in the session.
- **Proposed sessions** are cards at the top of Needs you, one for each session that proposed one with the [pitwall plugin's skill](#the-pitwall-plugin), naming that session, with the folder, the name and the whole prompt, and counted in Needs you. Start checks the proposal, then opens New session filled in with it, to change before you start it. Dismiss, or starting it, takes the card away; so does the session's next turn, if it proposes nothing.
- **Finished and ended sessions** sit in a Finished section at the end of each list. A snooze takes a session that needs you out of Needs you for an hour, three hours, until tomorrow or next week, or until it's woken by a turn you didn't start, such as another session's message or a background task finishing. Its flag, "It doesn't need me", says Needs you got it wrong: pitwall logs it for counting the false calls, takes the session out of Needs you, and asks the session what, if anything, it needs (`npx tsx scripts/flag-report.ts` reads the log).
- **Pull requests** are listed with the session that worked on them last, or as rows of their own, under their repos. A pull request with no session has a New session button on its row and in its view, which opens New session in its clone, named `pr-<number>`, with a first prompt that names the pull request and why it needs you, all of which you can change; the new session then owns it. For a repo you haven't cloned, Clone and start says where it will clone it first, then opens New session there. A finished or ended session that owns an open pull request stays in the list, with Resume on its row. Not for me, on a pull request's row or in its view, takes it out of Needs you and every count, into a Dismissed section at the end of the list, until something new happens: a new review request or mention of you, or on your own, a new review or failing CI. pitwall keeps it in `~/.pitwall/pr-dismissals.json`, and never acts on GitHub.
- **Open in an editor:** a path in a message, or a link to a file in the Conversation or Terminal tab, opens in VS Code or Cursor at its line. It uses the editor you last used, else the config file's `editor`, else asks. A file outside your workspaces asks first.
- **Keyboard:** `/` filters, `n` starts a session, `j` and `k` step to the next or previous session, `s` stars the open session and `?` lists every shortcut. F6 leaves the terminal. The shortcuts dialog can turn the single-key ones off.
- **Usage,** from the header's chart button: what's using your plan's week, from this week's reset (or the last 24 hours, 14 or 30 days), by day or hour, repo, session and model, and main sessions against sub-agents, with the plan's weekly percentage when Claude Code's `/usage` gives it. Cache reads and writes have their own columns, and cost is an estimate at API list prices.
- **The run rate,** on the header's Usage button: the plan's week, such as "Week 45%", and the five hours' when Claude Code reports one, amber from 70% and red from 90%, with "Ahead of pace" while the week is over the line to your weekend reserve, 80% by Friday 18:00 unless the config file's `runRate` says otherwise. Its tooltip and the Usage view say how far from the line, and, once the week has 6 hours of readings, when it would reach 100% at this rate, as a range. A figure over 10 minutes old says how old. The Usage view's This week draws it as a chart: the week's readings, the trend, the line to your reserve and 100%.
- **Preferences:** how to group sessions (by main repo, where they started, or every repo they worked in), which tab a running background session opens on, whether the terminal takes the keyboard, and the model and effort for each kind of work, with what recaps and the supervisor have cost. The header's theme switch follows the system, or sets light or dark.

## How it works

pitwall is one Node process, started by `node dist/cli.js`, with the child processes it runs, and a page in your browser. It works through Claude Code's own commands, and adds no hooks or settings to the sessions it lists. Its one hook is on its own relay session, and a new session started with attachments gets `--add-dir` for each attachment's folder.

```mermaid
flowchart TB
  page["Your browser: pitwall's page"]

  subgraph pitwall["pitwall: one Node process and its children"]
    index["Session index"]
    server["Server, on 127.0.0.1: HTTP and WebSocket"]
    pty["node-pty: claude attach id"]
    relay["Relay: pitwall-relay"]
    prs["PR poller"]
    recaps["Recaps: claude -p, pitwall-recap"]
    supervisor["Supervisor: claude -p, pitwall-supervisor"]
  end

  subgraph machine["On your machine"]
    state["claude agents, and transcripts and job state in ~/.claude"]
    bg["Background sessions"]
    interactive["Interactive sessions, in your terminals"]
    editor["VS Code or Cursor"]
  end

  github["github.com, through gh api graphql"]
  model["Haiku 5.5, through claude's login"]
  opus["Opus 5.5, through claude's login"]

  page ~~~ index
  page <-->|"HTTP and WebSocket, with the token"| server
  index -->|snapshots| server
  index -->|"polls every 5 s, and reads"| state
  server -->|"start, stop, remove, resume"| bg
  server --> pty
  pty -->|attach| bg
  server -->|"your message"| relay
  relay -->|"SendMessage, through the gate"| interactive
  server -->|opens| editor
  prs -->|"every 3 min, and on Refresh"| github
  prs -->|"your open PRs"| server
  index -->|"what it read"| recaps
  recaps -->|"excerpts, once idle, and on Refresh"| model
  recaps -->|"each session's recap"| server
  server -->|"your message, on stdin"| supervisor
  supervisor -->|"MCP tools, with its own token; approve holds each proposal for your click"| server
  supervisor -->|"SendMessage, after your click, through its gate"| interactive
  supervisor -->|"your messages and what its tools return"| opus
```

- **The index** turns what it reads into a snapshot of the sessions under your roots: each one grouped by repo, with read-only `git`, and whether it needs you. The server pushes a snapshot to the page only when something changed.
- **A conversation** comes over HTTP, a page at a time, and only when you open the session. While the session works and its conversation is on screen, the newest page is fetched every 2 s, read backwards from the end of its transcript.
- **The PR poller** runs three `gh api graphql` searches, one call each, for your open pull requests and those that ask your review or mention you, on its own timer, never with the session poll, so `gh` keeps your GitHub token and pitwall never reads it. The server pushes the list to the page when it changes.
- **The terminal in the page** is xterm.js, on its own WebSocket, connected to a pseudo-terminal (PTY) that runs `claude attach <id>`. So you get Claude Code's whole interface, permission prompts included.
- **Recaps** are one short `claude -p` call per session on Haiku 5.5, with no tools and no session saved, once its turn has ended and it's been idle 5 minutes, 15 for an update (5 when a background job says it's done), or when you ask, and kept on disk across restarts. The server adds each session's recap to the snapshot, its title from the recap, and Needs you when the recap says it's waiting on you, and pushes the snapshot again when one lands. While a call runs, Claude Code lists it as a session, `pitwall-recap`, which pitwall leaves out of its list ([D26](docs/decisions.md#d26---recaps-whats-sent-when-and-what-they-can-change)). The recap carries the plan's items too, so there's no call of its own for the plan (W172).
- **The supervisor** is one headless `claude -p` session, `pitwall-supervisor`, on Opus 5.5, that pitwall starts when you open it or message it, owns, and resumes by its session id across restarts. It answers from pitwall's own MCP server, served at `/mcp` by the same server, whose five read-only tools give the sessions with their recaps, a session's latest turns, your pull requests, a recap, and the plan's run rate with the week's heaviest sessions (W160). It can propose a message, with Claude Code's `SendMessage`, a new session, with the server's `spawn_session`, or resuming a finished session with a message as its next turn, with the server's `resume_session`, which runs `claude --resume <id> --bg` as Resume does; Claude Code asks the server's `approve` tool before each, which holds the call as a card until you answer. The server shows its state, cards included, in the snapshot ([D4](docs/decisions.md#d4---the-supervisor-is-a-headless-claude-code-session-that-pitwall-runs-with-read-only-tools-from-its-own-mcp-server)).
- **The relay** exists because the documented way to message an interactive session is Claude Code's cross-session messaging, which only a Claude session can use. So pitwall runs a headless one, `claude -p` named `pitwall-relay`, with `SendMessage` as its only tool, and a gate hook that lets it send only the message you wrote ([D8](docs/decisions.md#d8---messages-to-interactive-sessions-go-through-one-headless-relay-session)).

### Messaging an interactive session

The relay starts on your first message and stops with pitwall. For each message, pitwall checks in `claude agents` that exactly one live session has the name, then writes down what it expects the relay to send: that name and a hash of your text. The gate allows a `SendMessage` only when it matches, once, and blocks anything else, such as a send that another session talked the relay into. The session gets your message as one from another session, and acts on it within its own permissions.

```mermaid
sequenceDiagram
  participant page as Your browser
  participant server as pitwall's server
  participant relay as pitwall-relay
  participant gate as Gate hook
  participant session as Interactive session

  page->>server: Send, with the page's key
  server->>server: Check claude agents
  server->>gate: Expect this name and hash
  server->>relay: Your message, on stdin
  relay->>gate: SendMessage
  gate-->>relay: Allowed, once
  relay->>session: Your message, from a session
  relay-->>server: Its result, on stdout
  server-->>page: Delivered, held or refused
  session->>session: A turn
  session-->>relay: Its reply, with SendMessage
  Note over page,session: The reply shows in the session's conversation, read from its transcript
```

## Roadmap

- **Built and in `main`, M1 to M5.1:** the read-only index (M1), interacting with sessions from the page (M2), the design system (M3), your open pull requests with their sessions, CI and review state (M4), and the supervisor, a Claude Code session in its own panel that you talk to instead of visiting each session, which lists and summarises sessions and messages or starts them once you approve, with a recap of each session (M5). Then the work after M5 (M5.1), what daily use turned up: snoozing a session in Needs you, or flagging one that doesn't need you; a recap strip with the session's goal, what it's working on, its plan and its pull requests' state; a context gauge on each session; attaching a file in the supervisor's message box; and a session proposing a new session for you to start (spin-off proposals).
- **Now, efficiency (M5.2):** work profiles, a session's model, effort and starting skill chosen by the kind of work; a Usage view of tokens by session, repo, model and day; and a run rate against your plan's weekly limit, with a reserve you set.
- **Triage (M6):** urgency with reasons, from the index, the supervisor and M4's pull requests. The supervisor reads each idle session's latest turns to judge whether it really needs you. Triage tells "blocked on you" from "blocked on someone else", and pairs pull requests with sessions: "CI is failing on your PR, and the session that opened it is idle."
- **Peers, part of M6 ([#99](https://github.com/leggetter/pitwall/issues/99)).** Sessions already message each other with Claude Code's cross-session messaging. pitwall could show who a session has talked to, and both sides of each exchange as one thread, apart from sub-agents. The supervisor's messages would show the same way, as its audit trail.

The detail is in [`PLAN.md`](PLAN.md), and what's been decided in [`docs/decisions.md`](docs/decisions.md).

## Licence

Apache-2.0: see [`LICENSE`](LICENSE). The bundled fonts and icons keep their own licences, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

## More

- **[`docs/decisions.md`](docs/decisions.md):** the settled decisions, D1 to D28, with their reasoning.
- **[`NOW.md`](NOW.md):** where the work stands and what is next.
- **[`PLAN.md`](PLAN.md):** the living design: architecture, security rules, open milestones and open questions.
- **[`docs/plan-archive.md`](docs/plan-archive.md):** history: the finished milestones M0 to M5, their work breakdowns and findings.
- **[`docs/design-system.md`](docs/design-system.md):** the web UI's design system: tokens, layout, components, content and accessibility.
- **[`docs/spikes/`](docs/spikes/):** the experiments behind the decisions, one write-up each.
- **[`AGENTS.md`](AGENTS.md):** for contributors, people and agents alike: the repo's rules, its commands, such as `npm run dev` and `npm test`, and its layout.
