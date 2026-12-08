# pitwall

The pit wall for your Claude Code sessions: watch every session on your machine, see which ones need you, steer them, and start new ones, from a local web UI.

[![CI](https://github.com/leggetter/pitwall/actions/workflows/ci.yml/badge.svg)](https://github.com/leggetter/pitwall/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
![Node 22+](https://img.shields.io/badge/node-%E2%89%A522-339933.svg)
![macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pitwall-dark.png">
  <img alt="pitwall's page: on the left, Needs you, All sessions, Starred, Pull requests and the repos; in the middle, the starred sessions, each with its repo, its status and what it needs from you, including a lead session, release-1.4, with its three workers indented under it; on the right, an open session's recap, with its to-dos tagged with who each waits on, then its conversation, ending with the question it asked you, above the message box" src="docs/images/pitwall-light.png">
</picture>

*The sessions and the conversation in the screenshot are made up.*

If you run several Claude Code sessions at once, across terminals and repos, it's hard to keep track of which ones are waiting on you. pitwall lists every session on your machine in one page, including the ones you started in a terminal, grouped by repo. It shows which sessions need you and why, and lets you message them, attach to them and start new ones.

Every session is a normal Claude Code session. pitwall doesn't replace Claude Code or wrap the model: it works through Claude Code's own commands (`claude agents`, `claude --bg`, `claude attach`) and your existing Claude login.

**Status:** an early tool, in daily use by its author on macOS, and still changing quickly. It runs from a clone of this repo and isn't published to npm yet.

## Quick start

You need:

- **macOS.** CI builds and tests on Ubuntu, but nobody has run pitwall on Linux or Windows yet.
- **Node 22 or later,** with npm.
- **Claude Code,** logged in, with `claude` on your `PATH`. Messaging an interactive session needs 2.1.295 or later.
- **git.** Optionally, **`gh`**, logged in, to see your open pull requests next to their sessions.

Then:

```sh
git clone https://github.com/leggetter/pitwall.git
cd pitwall
npm ci
npm run build
node dist/cli.js ~/code
```

- **`~/code`** stands for a workspace: the directory that holds your work. pitwall lists every Claude Code session whose working directory is in it or below it. Give two or more workspaces, such as `~/work ~/oss`, to get a tab for each. The config file and the code still call them roots.
- **Your browser opens** at `http://127.0.0.1:4517/`. If it doesn't, open the link pitwall prints. The link carries a token that's new each run, so a tab from an earlier run needs the new link.
- **Stop pitwall** with Ctrl+C. Your sessions keep running.
- **`npm ci` may warn** that it skipped install scripts for `esbuild`, `fsevents` and `node-pty`, as npm 11 does by default. On macOS that's fine. [Using pitwall](docs/usage.md) has the detail, and what to do on Linux.

pitwall sends excerpts of your sessions to a model for recaps, and runs a supervisor session when you open it. Both use your Claude login. Start with `--no-recaps --no-supervisor` to keep everything on your machine; [What leaves your machine](#what-leaves-your-machine) says more.

## Features

- **Every session, wherever you started it:** Warp, Cursor, iTerm or any other terminal, plus background sessions started with `claude --bg`. Sessions are grouped by project, a git repo or a plain directory, within each workspace, with worktrees under the repo they belong to.
- **Needs you:** the sessions blocked on you now, and why: a permission prompt, a question it asked you, or what its recap says it's waiting on you for. Snooze one, or flag one that doesn't need you.
- **Recaps:** each session summarized for someone with no context: why it started, what's done, what it's on now, where it is in its plan, and the questions it's waiting on you to answer.
- **Leads and workers:** for a piece of work that spans sessions, mark one session as the lead. The sessions it starts, or that you assign to it, become its workers, listed under it, even when they're in other repos. Each worker is told its lead in its first prompt, and reports back to it when it's done.
- **The supervisor:** a Claude Code session you talk to instead of visiting each session. It reads your sessions, their recaps and your pull requests, and drafts messages, new sessions and resumes. Nothing it drafts is sent until you click Send.
- **Steer and start sessions:** message a running interactive session, drive a background session in a terminal in the page, start a new session in any directory in a workspace, and stop, end or resume sessions.
- **Pull requests next to their sessions:** your open pull requests, and those that ask for your review, listed with the session that worked on them, with CI and review state.
- **Context and usage:** how big each session's context is, a Usage view of tokens by repo, session and model, and your plan's weekly usage against a reserve you set.
- **The pitwall plugin:** an optional Claude Code plugin that lets a session propose a separate session for you to start, and nudges long sessions to hand off. See [The pitwall plugin](#the-pitwall-plugin).

## How it compares

There are many good ways to run several coding agents at once, and the right one depends on how you work. Claude Code's own agent view (`claude agents`) and the Claude Desktop app are good tools for this too.

pitwall was built for one way of working: sessions started by hand in whichever terminal or editor is open, then watched and steered from one place. Of the tools compared (Claude Squad on 2026-10-16, T3 Code and Herdr on 2026-11-26), none listed a session started outside it while that session ran:

| Tool | What it is | The sessions it shows |
| --- | --- | --- |
| [T3 Code](https://t3.codes/) | A desktop, web and phone app for threads across many coding agents, with worktrees, diff review and PR buttons | The threads you start in it. At first run it imports recent conversations once, as copies you continue in T3 Code |
| [Herdr](https://herdr.dev/) | A terminal runtime for coding agents, with working, blocked and idle states and a phone app | The agents running in the terminals it owns |
| [Claude Squad](https://github.com/smtg-ai/claude-squad) | A terminal app that runs agents in tmux, each in its own worktree | The sessions it starts |
| pitwall | A local web UI for Claude Code only | Every Claude Code session on the machine, including those it didn't start |

If you want several agents beyond Claude Code, a desktop app or your phone, one of the others is likely a better fit today. `PLAN.md`'s [Context](PLAN.md#context) has the longer comparison.

## What leaves your machine

pitwall listens on 127.0.0.1 only, has no account, and sends no telemetry. Three features send data out, each with a flag to turn it off:

- **Recaps** send excerpts of each session's transcript to Haiku through `claude -p`, on your Claude login unless pitwall's environment gives `claude` other credentials. At most 500 calls a day. `--no-recaps` turns them off.
- **The supervisor** sends your messages and what its read-only tools return, your sessions' list, recaps and latest turns, to Opus through `claude -p`, only once you open it or message it. `--no-supervisor` turns it off.
- **Pull requests** come from `gh api graphql` on github.com, with your GitHub login. `--no-prs` turns it off.

[What pitwall reads and sends](docs/privacy.md) lists every file and command it reads, exactly what each call sends, and what pitwall does only when you click.

## Security, in brief

A page that can type into your sessions can run code as you, so pitwall guards it. "Security" in [`PLAN.md`](PLAN.md#security) has the rules, [`docs/decisions.md`](docs/decisions.md) the reasoning, and [`SECURITY.md`](SECURITY.md) how to report a vulnerability.

- **Localhost only:** the server listens on 127.0.0.1 alone, and trusts no other host name, not even `localhost`.
- **A token:** every API request and the WebSocket need it. The page proves it holds the token over the WebSocket instead of sending it, and anything that changes state also needs a key that only that page gets.
- **`Host` and `Origin` checks:** `Host` must be `127.0.0.1:<port>` on every request, against DNS rebinding. A WebSocket must come from pitwall's own page, an API request from another origin is refused, and there's no CORS.
- **A strict Content Security Policy:** the page loads only pitwall's own files, and no other site can put it in a frame.
- **Nothing is sent without your click:** a message to a session, and every message, new session or resume the supervisor drafts, goes only after you press Send. A recap can't use a tool, and what comes back is only shown.

## Caveats

- **Undocumented rows:** pitwall finds the interactive sessions running in your terminals through their rows in `claude agents --json`, which Claude Code's docs don't describe: they describe background sessions only. If a release drops those rows, pitwall loses most of its value ([D1](docs/decisions.md#d1---the-session-list-comes-from-claude-agents---json---all)).
- **Internal files:** transcripts, sub-agents' folders and job state are Claude Code's internal formats, which change between versions. pitwall reads them read-only, behind adapters that fail soft: a file it can't read shows as unavailable, or as less detail, never as a crash.
- **A running interactive session can only be messaged, not driven.** For anything more, such as answering a prompt, type `/bg` in the session's terminal to move it to the background, and pitwall can then attach to it ([D2](docs/decisions.md#d2---interactive-sessions-relay-messages-or-bg-for-full-control)).
- **Cost:** each message you send starts a turn on the target session's own model, plus a Haiku turn in the relay that delivers it. Each message to the supervisor is a turn on Opus. On a Claude subscription these count against your usage limits.

## Configuration

Workspaces (`roots` in the file), the GitHub owners each one lists pull requests for, the model and effort for each kind of work, work profiles for New session, the run rate's reserve and the supervisor's read-only connectors can go in `~/.pitwall/config.json`:

```jsonc
{
  "roots": [
    "~/oss",
    { "path": "~/work", "github": { "owners": ["example-co"] } },
  ],
}
```

[Configuration](docs/configuration.md) has every setting. [Using pitwall](docs/usage.md) has every command-line option, the environment variables, and a tour of the page.

## The pitwall plugin

The plugin, in [`plugin/`](plugin/), is for the sessions pitwall watches. It adds a short note at each session's start while pitwall runs, the `pitwall` skill that lets a session propose a separate session for you to start, and hooks that tell a long session or sub-agent to hand off. Sessions pitwall starts get it without an install.

Install it from a clone you keep on `main`, not the one you work in, since its hooks run in every session on the machine:

```sh
git clone https://github.com/leggetter/pitwall.git ~/pitwall-plugin-source
claude plugin marketplace add ~/pitwall-plugin-source/plugin
claude plugin install pitwall@pitwall-local
```

[The pitwall plugin](docs/plugin.md) has the detail.

## How it works

pitwall is one Node process and a page in your browser. It polls `claude agents --json --all` every 5 seconds, reads each session's transcript, read-only, and serves what it found to the page over HTTP and a WebSocket on 127.0.0.1. Messages to interactive sessions go through a headless Claude Code session, the relay, that can send only the exact text you wrote. The terminal in the page runs `claude attach` in a pseudo-terminal.

[How pitwall works](docs/how-it-works.md) has the diagrams.

## Roadmap

- **Built:** the session index, steering and starting sessions, pull requests, recaps, the supervisor, Needs you with snooze and flags, work profiles, the Usage view and run rate, the plugin, and leads and workers.
- **Next:** triage, ranking what every session needs from you with reasons; a place in the repo list for each lead's piece of work; and turning Remote Control on for one session from pitwall.

[`PLAN.md`](PLAN.md) has the detail, [`NOW.md`](NOW.md) where the work stands, and [`docs/decisions.md`](docs/decisions.md) what's been decided and why.

## Contributing

Issues and pull requests are welcome. pitwall is maintained by one person, so open an issue before starting on a feature. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the setup and the rules, and [`AGENTS.md`](AGENTS.md) is the guide for coding agents working in this repo.

## License

Apache-2.0: see [`LICENSE`](LICENSE). The bundled fonts and icons keep their own licenses, listed in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
