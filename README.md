# pitwall

A pit wall for running many Claude Code sessions at once. Start sessions, see which ones need you, steer them, and split a piece of work across a lead session and its workers, from a local web UI.

[![CI](https://github.com/leggetter/pitwall/actions/workflows/ci.yml/badge.svg)](https://github.com/leggetter/pitwall/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)
![macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pitwall-dark.png">
  <img alt="pitwall's page: on the left, Needs you, All sessions, Starred, Pull requests and the repos; in the middle, the starred sessions, each with its repo, its status and what it needs from you, including a lead session, release-1.4, with its three workers indented under it; on the right, an open session's recap, with its to-dos tagged with who each waits on, then its conversation, ending with the question it asked you, above the message box" src="docs/images/pitwall-light.png">
</picture>

*The sessions and the conversation in the screenshot are made up.*

pitwall is a harness for Claude Code sessions, the ones you start from it and the ones already running in your terminals. It shows which sessions are waiting on you and why, and lets you message them, attach to them and start new ones. A lead session can hand parts of a piece of work to workers, in any repo, and a supervisor session reads all of them and drafts what to send next.

Every session is a normal Claude Code session. pitwall doesn't replace Claude Code or wrap the model. It runs Claude Code's own commands (`claude agents`, `claude --bg`, `claude attach`) with your existing Claude login.

**Status:** an early tool, in daily use by its author on macOS, and still changing quickly. It's packaged to run as `npx @leggetter/pitwall`, but isn't published to npm yet, so for now it runs from a clone of this repo.

## Install and run pitwall

You need:

- **macOS.** CI builds and tests on Ubuntu, but nobody has run pitwall on Linux or Windows yet.
- **Node 22 or later,** with npm.
- **Claude Code,** logged in, with `claude` on your `PATH`. Messaging an interactive session needs 2.1.295 or later.
- **git.** Optionally, **`gh`**, logged in, to see your open pull requests next to their sessions.

Then, once pitwall is published to npm (it isn't yet):

```sh
npx @leggetter/pitwall ~/code
```

Until then, run it from a clone:

```sh
git clone https://github.com/leggetter/pitwall.git
cd pitwall
npm ci
npm run build
node dist/cli.js ~/code
```

- **`~/code` is your workspace,** the directory your projects are in. pitwall lists every Claude Code session whose working directory is in it or below it. Give two or more workspaces, such as `~/work ~/oss`, to get a tab for each. The config file calls them roots.
- **Your browser opens** at `http://127.0.0.1:4517/`. If it doesn't, open the link pitwall prints. The link has a token that's new each run, so a tab from an earlier run needs the new link.
- **Stop pitwall** with Ctrl+C. Your sessions keep running. To keep pitwall running without a terminal, and start it at login, [run it as a LaunchAgent](docs/usage.md#run-pitwall-as-a-launchagent-on-macos).
- **Run `npx` from a folder you trust,** such as your home directory, or install with `npm install -g @leggetter/pitwall` and run `pitwall`. `npx` puts the `node_modules/.bin` folder of the folder you run it from, and of every folder above it, first on your `PATH` before pitwall starts. pitwall drops those folders from its own `PATH` and its children's, but `npx` has already used them to find `node`.
- **npm may warn** about `node-pty`'s install scripts. On macOS you can ignore it: pitwall uses `node-pty`'s prebuilt binary, and makes its `spawn-helper` executable itself on the first terminal it opens. [Install scripts](docs/usage.md#install-scripts) has the detail.

Recaps and the supervisor send excerpts of your sessions to a model with your Claude login. To keep session content on your machine, start pitwall with `--no-recaps --no-supervisor`. [Choose what pitwall sends off your machine](#choose-what-pitwall-sends-off-your-machine) has the detail.

## What you can do with pitwall

- **Steer and start sessions:** message a running interactive session, drive a background session in a terminal in the page, start a new session in any directory in a workspace, and stop, end or resume sessions.
- **See which sessions need you, and why:** a permission prompt, a question the session asked you, or what its recap says it's waiting on you for. Snooze a session, or flag one that doesn't need you.
- **Answer a permission prompt from the page:** with the [pitwall plugin](#add-the-pitwall-plugin-to-your-sessions), a card shows the tool and its exact input, with Allow and Deny. Claude Code's own dialog stays open in the terminal, and the first answer counts.
- **Run a piece of work as a lead and its workers:** mark one session as the lead. The sessions it starts, or that you assign to it, become its workers and are listed under it, even when they're in other repos. Each worker is told its lead in its first prompt, and reports back to it when it's done.
- **Ask the supervisor instead of visiting each session:** the supervisor is a Claude Code session that reads your sessions, their recaps and your pull requests. It drafts messages, new sessions and resumes, and sends each one only after you click Send.
- **Read a recap of any session:** why it started, what's done, what it's working on now, where it is in its plan, and the questions it's waiting on you to answer.
- **Pick up sessions you started elsewhere:** in Warp, Cursor, iTerm or any other terminal, or with `claude --bg`, alongside the ones pitwall starts. pitwall groups sessions into projects, a git repo or a plain directory, within each workspace. A repo's worktrees are listed under the repo.
- **See your pull requests next to their sessions:** your open pull requests, and those that ask for your review, each with its CI and review state and the session that worked on it.
- **Track context and usage:** each session's context size, a Usage view of tokens by repo, session and model, and your plan's weekly usage against a reserve you set.
- **Let sessions propose new sessions:** with the [pitwall plugin](#add-the-pitwall-plugin-to-your-sessions), a session can propose a separate session for you to start.

## How pitwall compares with T3 Code, Herdr, hub and n8n Werk

pitwall builds on Claude Code rather than replacing it. Claude Code's own agent view, `claude agents`, lists your background sessions too.

The table compares pitwall with four tools for running many coding agents. It's from each project's site, README and docs, read on 2026-11-26, and for n8n Werk its README and source code, read on 2026-12-21. ❔ means the pages read didn't mention the feature, not that the tool lacks it. If a row is wrong or out of date, please open an issue.

✅ has it · 🟡 has part of it · ❌ doesn't have it · ❔ not mentioned

| Feature | pitwall | [T3 Code](https://t3.codes/) | [Herdr](https://herdr.dev/) | [hub](https://github.com/icons8/hub) | [n8n Werk](https://github.com/n8n-io/werk) |
| --- | --- | --- | --- | --- | --- |
| Agents | Claude Code only | About ten agent CLIs, plus any ACP agent | Any terminal program | Claude Code or Codex | Its own harness, on any model provider. A Claude plan goes through `claude -p` with Claude Code's own tools turned off |
| Platforms | macOS | macOS, Windows, Linux | macOS, Linux, Windows (beta) | macOS, Linux, Windows | macOS (Apple Silicon) |
| Lead session with workers, or sessions that start sessions | ✅ | ✅ (beta) | ✅ | ✅ | ✅ Subthreads, and bots that message each other and your threads |
| A session you ask about all your sessions | ✅ Sends only on your click | 🟡 Outside agents over MCP | ❌ | ✅ Acts directly | ❔ |
| Shows which sessions need you, and why | ✅ | 🟡 Threads that need input move to the top | 🟡 Working, blocked or idle, as the agent reports it | ✅ Question cards with answer buttons | ❔ |
| Snooze a session | ✅ | ✅ | ❔ | ❔ | ❔ |
| Notifications | 🟡 A count in the tab title | ✅ Mobile | 🟡 | ✅ Telegram | ✅ Desktop |
| Recap of each session | ✅ | 🟡 Generated titles | ❔ | 🟡 A summary when you return | ❔ |
| Context size per session | ✅ | ❔ | ❔ | ❔ | ✅ |
| Message a running session | ✅ | ✅ | ✅ | ✅ | ✅ |
| Answer permission prompts from the app | 🟡 Background sessions only | ✅ | ✅ The real terminal | 🟡 Sessions run without prompts | ❔ |
| Lists sessions started outside it, while they run | ✅ From any terminal | 🟡 Imports the last 30 days once, at first run | ❌ | ❔ | 🟡 Imports Claude Code and Codex sessions when you ask |
| A worktree for each session | 🟡 Lists worktrees, doesn't create them | ✅ | 🟡 | ✅ | ✅ |
| Diff of a session's changes | ❌ | ✅ | ❔ | ❔ | ✅ A guided review walkthrough |
| Commit, push and open a PR from the app | ❌ | ✅ | ❔ | ❔ | ✅ |
| Your PRs, review requests and mentions, with their sessions | ✅ | 🟡 Its own threads' PRs | ❔ | ❔ | 🟡 Its own threads' PRs |
| Usage, plan limits and pace | ✅ | ✅ | ❔ | ✅ | 🟡 Spend by model; no plan limits found |
| Phone or remote access | ❌ | ✅ | ✅ | ✅ | 🟡 A mobile layout, through a server you run |
| Scheduled jobs | ❌ | ✅ (beta) | ❔ | ✅ | ✅ Bots on triggers and routines |
| License | Apache-2.0 | MIT | Apache-2.0 | Apache-2.0 | Apache-2.0 |

pitwall focuses on running many Claude Code sessions as one body of work, with leads and workers, a supervisor that waits for your click, and what each session needs from you. If you want several kinds of agent, a phone app, or diff and PR buttons, T3 Code has them today. If you want real terminals that keep running after you close the app, with phone access to them, try Herdr. If you want an agent workspace with its own harness, any model provider, scheduled bots and a review walkthrough, and don't need Claude Code's own sessions, try n8n Werk.

## Choose what pitwall sends off your machine

pitwall listens on 127.0.0.1 only, has no account, and sends no telemetry. Four features send data off your machine, and each has a flag that turns it off:

- **Recaps** send excerpts of each session's transcript to Haiku through `claude -p`, at most 500 calls a day. They use your Claude login unless pitwall's environment gives `claude` other credentials. `--no-recaps` turns them off.
- **The supervisor** sends your messages to Opus through `claude -p`, with what its read-only tools return: your sessions' list, their recaps, their latest turns, and short excerpts of what you and Claude said in them, up to 30 days back, when it searches. It starts only once you open it or message it. `--no-supervisor` turns it off.
- **Pull requests** come from `gh api graphql` on github.com, with your GitHub login. `--no-prs` turns it off.
- **Lead notices** tell a session you marked as a lead when one of its workers starts, waits on you or finishes: typed in through pitwall's relay, a Haiku session, added to the lead's next prompt by the plugin's hook, or as the prompt that resumes a lead whose process has ended; so the relay's call and the lead's next turn send it to Claude. pitwall's fixed words only: a name pitwall started the worker with, its short id and link, and what it waits on, never the worker's text. `--no-lead-notices` turns them off.

[What pitwall reads and sends](docs/privacy.md) lists every file and command pitwall reads, exactly what each call sends, and what pitwall does only when you click.

## How pitwall protects your sessions

A page that can type into your sessions can run code as you. These rules keep other websites and other machines from driving pitwall. "Security" in [`PLAN.md`](PLAN.md#security) has the full rules, [`docs/decisions.md`](docs/decisions.md) the reasoning, and [`SECURITY.md`](SECURITY.md) how to report a vulnerability.

- **Localhost only:** the server listens on 127.0.0.1 alone, and refuses any other host name, `localhost` included.
- **A token:** every API request and the WebSocket need it. The page proves it has the token over the WebSocket instead of sending it. A request that changes anything also needs a key that only that page gets.
- **`Host` and `Origin` checks:** `Host` must be `127.0.0.1:<port>` on every request, which blocks DNS rebinding. A WebSocket must come from pitwall's own page, an API request from another origin is refused, and there's no CORS.
- **A strict Content Security Policy:** the page loads only pitwall's own files, and no other site can show it in a frame.
- **Your click before anything is sent:** a message you write, and every message, new session or resume the supervisor drafts, goes only after you click Send. A recap can't use a tool, and pitwall only displays what comes back.

## Known limitations

- **Interactive sessions come from undocumented rows:** pitwall finds the sessions running in your terminals through their rows in `claude agents --json`. Claude Code's docs describe only the background sessions' rows. If a release drops the interactive rows, pitwall stops listing your terminal sessions ([D1](docs/decisions.md#d1---the-session-list-comes-from-claude-agents---json---all)).
- **Claude Code's internal files change between versions:** pitwall reads transcripts, sub-agents' folders and job state read-only, through adapters. A file it can't read shows as unavailable, or with less detail, and pitwall keeps running.
- **You can message a running interactive session, but not drive it.** To answer one of its prompts from pitwall, type `/bg` in the session's terminal to move it to the background, then attach to it in pitwall ([D2](docs/decisions.md#d2---interactive-sessions-relay-messages-or-bg-for-full-control)).
- **Messages cost model turns:** each message you send starts a turn on the target session's own model, plus a Haiku turn in the relay that delivers it. Each message to the supervisor is a turn on Opus. On a Claude subscription, these count against your usage limits.

<a id="configuration"></a>

## Configure pitwall

Put your workspaces, the GitHub owners each one lists pull requests for, the model and effort for each kind of work, work profiles for New session, your weekly reserve and the supervisor's read-only connectors in `~/.pitwall/config.json`. The file calls workspaces `roots`:

```jsonc
{
  "roots": [
    "~/oss",
    { "path": "~/work", "github": { "owners": ["example-co"] } },
  ],
}
```

[Configuration](docs/configuration.md) lists every setting. [Using pitwall](docs/usage.md) lists every command-line option and environment variable, with a tour of the page.

## Add the pitwall plugin to your sessions

The plugin, in [`plugin/`](plugin/), adds three things to the sessions pitwall watches:

- **A note at each session's start,** while pitwall runs, with the session's link in pitwall.
- **The `pitwall` skill,** which lets a session propose a separate session for you to start.
- **Hooks that tell a long session or sub-agent to hand off** once its context passes the limit you set, 200K tokens by default.

Sessions pitwall starts get the plugin without an install. For the others, install it from a clone you keep on `main`, not the one you work in, since its hooks run in every session on the machine:

```sh
git clone https://github.com/leggetter/pitwall.git ~/pitwall-plugin-source
claude plugin marketplace add ~/pitwall-plugin-source/plugin
claude plugin install pitwall@pitwall-local
```

[The pitwall plugin](docs/plugin.md) has the detail.

## How pitwall works

pitwall is one Node process and a page in your browser. It polls `claude agents --json --all` every 5 seconds and reads each session's transcript, read-only. It serves what it found to the page over HTTP and a WebSocket on 127.0.0.1.

To message an interactive session, pitwall runs a headless Claude Code session, the relay, which can send only the exact text you wrote. The terminal in the page runs `claude attach` in a pseudo-terminal. [How pitwall works](docs/how-it-works.md) has the diagrams.

## What's built and what's next

- **Built:** the session list, steering and starting sessions, pull requests, recaps, the supervisor, Needs you with snooze and flags, work profiles, the Usage view and run rate, the plugin, and leads and workers.
- **Next:** triage, which ranks what every session needs from you, with reasons; a section in the repo list for each lead's piece of work; and turning on Remote Control for one session from pitwall.

[`PLAN.md`](PLAN.md) has the detail, [`NOW.md`](NOW.md) where the work stands, and [`docs/decisions.md`](docs/decisions.md) the decisions and their reasons.

## Contribute to pitwall

Issues and pull requests are welcome. pitwall has one maintainer, so please open an issue before starting on a feature. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the setup and the rules, and [`AGENTS.md`](AGENTS.md) is the guide for coding agents working in this repo.

## License

Apache-2.0: see [`LICENSE`](LICENSE). The bundled fonts and icons keep their own licenses, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
