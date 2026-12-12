# The other pitwall projects compared

Other open-source projects called pitwall also watch or steer AI coding agents. This page compares them with this repo's pitwall, ranks them by how much they're used, lists ideas worth borrowing, and sets out how crowded the name is.

Everything here was read on 2026-12-12 from each project's README, site, LICENSE file, the GitHub API (`gh repo view`, `gh api …/releases`, `…/commits`), npm's download API, the VS Code Marketplace gallery API, Orca's plugin page and Hacker News' Algolia search. Nobody installed or ran any of these apps. If something here is wrong or out of date, please open an issue.

- **Stars are small numbers,** and a handful can come from friends, so read them as a weak signal.
- **Release-asset downloads aren't users:** they count every fetch of every file, including install scripts, auto-updaters and checksums.
- **❔ means the pages read didn't mention the feature,** not that the project lacks it.

## Summary

- **The name is crowded:** at least 19 other GitHub repos named pitwall (or `orca-pit-wall`) are tools for AI coding agents. Fifteen of them were created between 2026-09-28 and 2026-11-28, and many use the same tagline, "a pit wall for your coding agents". The unscoped npm name `pitwall` is taken by one of them.
- **None is established:** the most-starred, quanticstudios/pitwall, has 24 stars. No Hacker News, Reddit or X discussion of any of them was found. The tools for this job that people do use have other names: T3 Code (97,592 stars), Herdr (55,251), cmux (29,164), Vibe Kanban (28,981), Happy (25,053).
- **Most watch through Claude Code's hooks and own the terminals they steer:** they can answer a permission prompt because the session runs in their pane. pitwall instead lists every session on the machine through `claude agents` and messages sessions it didn't start, but it can't answer an interactive session's prompt.
- **What only pitwall does:** a supervisor session that drafts messages and sends them only on your click, a recap of every session, Needs you with the reason, and your GitHub pull requests next to the sessions that worked on them.

## The projects

### aenzenith/pitwall (pitwall-dev.app)

- **What it is:** a desktop app that runs your projects' dev servers and tells you when a Claude Code or Codex session is waiting on you. It also has terminal tabs and panes, its own Claude chat, a Board of task cards handed to agents, scheduled runs ("Laps") and plan-limit gauges ("Fuel"). [README](https://github.com/aenzenith/pitwall), [site](https://pitwall-dev.app/)
- **Platforms and install:** macOS 13 or later on Apple Silicon (signed and notarized), Windows 10 and 11 (unsigned), Linux as an AppImage or `.deb`. Homebrew through its own tap, `brew install --cask aenzenith/tap/pitwall`, a VS Code extension (`aenzenith.pitwall-vscode`) and GitHub Releases.
- **Agents:** Claude Code and Codex.
- **Licence and price:** MIT, free.
- **How it gets session state:** "through a hook it adds to Claude Code's settings, whether the session runs in a terminal, in VS Code or in one of Pitwall's tabs" (README). Codex has its own hook.
- **Steering:** answers a question or permission prompt for sessions in its own tabs, starts sessions from Board cards with a model and mode, sends one message to many tabs at once (skipping busy ones), and starts, stops and restarts dev servers.
- **AI layer:** its own Claude chat with voice input (local whisper.cpp), and an MCP server ("Team radio") through which agents read server status, see each other's sessions and add or take Board cards. Actions are off by default.
- **Notifications:** on the desktop, and to a phone through ntfy, Telegram or a webhook.
- **Adoption:** 11 stars, 0 forks. 79 releases from v1.0.0 (2026-10-03) to v1.38.0 (2026-12-12), with 1,954 release-asset downloads. 556 commits, 478 of them by the author; the contributors API lists only the release bot. The VS Code extension shows 357 downloads (version 1.2.1, last updated 2026-10-24).

### quanticstudios/pitwall

- **What it is:** a desktop terminal for coding agents with a sidebar of each agent's state (Working, Input, Approval, Plan, Done, Error), and one key that jumps to the agent that most recently started waiting. A Claude Code pane can show a chat drawn from the transcript, with the terminal one key away. It runs fleets (an orchestrator and workers, each in its own worktree) and has a code review view. [README](https://github.com/quanticstudios/pitwall), [site](https://quanticstudios.github.io/pitwall/)
- **Platforms and install:** Linux, macOS and Windows, x86_64 and arm64. "pitwall runs every day on Linux; the macOS and Windows builds are newer and have had little use" (README). Homebrew through its own tap (`brew install quanticstudios/tap/pitwall`), Scoop, an install script, an AUR tarball, and `pitwall-core`, a build with no GUI.
- **Agents:** Claude Code, Codex, OpenCode, Gemini CLI, Antigravity CLI, Cursor CLI, pi and Oh My Pi.
- **Licence and price:** MIT, free.
- **How it gets session state:** it owns the terminal panes, installs agent hooks "so the agents report their state", and reads Claude Code's transcript for the chat view.
- **Steering:** Allow or Deny a permission prompt, answer a question from its options, reply or queue a message, steer a message into a running turn (Ctrl+Enter), and start agents with a model, effort and permission mode.
- **Phone:** off until you turn it on. It serves a page over your own Tailscale network (built in, HTTPS, only your Tailscale identity by default), paired with a QR code; an Android app lists tabs on several computers and answers approvals. "No account and no relay."
- **AI layer:** no supervisor found; the fleet is started from a prompt you write.
- **Adoption:** 24 stars, 4 forks, 4 contributors (the author with 843 commits). 108 releases from v0.1.0-alpha.1 (2026-10-03) to v0.5.7 (2026-12-09), with 16,472 release-asset downloads. 9 open issues and PRs.

### vvojciech/pitwall

- **What it is:** a panel in iTerm2 with a card for each agent: its state, task, last action, a timer and a context ring. iTerm2's tabs turn amber, green or red. From a card you can allow or deny, answer questions, undo a turn, hand off to another agent, run review loops and race agents in worktrees. It also has a code map, an activity page and plan-limit bars. [README](https://github.com/vvojciech/pitwall)
- **Platforms and install:** macOS, iTerm2 3.6 or later, Python 3.9 or later; an install script or a clone. Not on PyPI (PyPI's `pitwall` is an unrelated F1 tool).
- **Agents:** Claude Code and Codex.
- **Licence and price:** MIT, free.
- **How it gets session state:** Claude Code and Codex run `pitwall hook <agent> <event>` (10 hooks in `~/.claude/settings.json`, 7 in Codex's), a local service drives iTerm2 through its Python API, it wraps the status line command for plan limits, and it reads the transcripts for usage.
- **Steering:** through iTerm2 keystrokes, sent "only when Pitwall sees the expected menu on screen"; "messages to an agent are never typed during its turn" (README).
- **AI layer:** review loops (a second agent reviews until it says APPROVED) and hand-off; no supervisor.
- **Adoption:** 10 stars, 0 forks. 20 releases from v0.1.0 (2026-10-10) to v0.10.2 (2026-12-09).

### axlaser/pitwall

- **What it is:** a Claude Code plugin for the terminal: a live box above the prompt (repo, model, context bar, tokens), a side panel with cards for usage, the session, the prompt cache and each sub-agent, and 14 themes. "Claude Code shows you what it's doing. pitwall shows you what it's costing." [README](https://github.com/axlaser/pitwall)
- **Platforms and install:** wherever Claude Code's terminal runs, Claude Code 2.1.299 or later; `claude plugin install pitwall --marketplace axlaser/pitwall`. Off in the desktop app.
- **Agents:** Claude Code.
- **Licence and price:** MIT, free.
- **How it gets session state:** it "draws into Claude Code and reacts to its events" and "reads only what Claude Code already writes", with no network calls. One session at a time: the one it runs in.
- **Steering:** within its own session only: switch model and effort, stop a sub-agent, compact, open a sub-agent's transcript.
- **Features of note:** cost split by source (main session, advisor, sub-agents, background), a prompt-cache countdown with what the next turn costs warm or cold, and pace ticks on the rate limits.
- **Adoption:** 9 stars, 1 fork, 3 watchers. 2 releases, v1.0.0 (2026-10-17) and v1.0.1 (2026-12-07). Not on npm.

### ThiagoEMatumoto/pitwall

- **What it is:** "a desktop cockpit for running and supervising many Claude Code sessions across your projects and repositories". An Electron app where each session runs in a real pseudo-terminal, shown as a terminal or a chat, with voice dictation into the composer (never sent by itself), spoken turn summaries, an Excalidraw canvas the agent patches over MCP, and child sessions addressed by nickname. It also has Baton (a session writes a briefing for the session that carries on from it), scheduled headless jobs, sync between machines through a git bundle, and a usage dashboard. [README](https://github.com/ThiagoEMatumoto/pitwall)
- **Platforms and install:** macOS, Windows and Linux, from GitHub Releases.
- **Agents:** Claude Code.
- **Licence and price:** MIT, free.
- **How it gets session state:** it owns the pseudo-terminals, and reads the transcripts in `~/.claude` for the chat and usage.
- **Steering:** sends, queues and starts sessions, with a model, effort and permission mode per message.
- **AI layer:** sessions delegate to child sessions through MCP tools (`session_handoff`, `handoff_progress`, `handoff_ask`); Haiku condenses long dictations and summarizes turns. No separate supervisor you approve.
- **Adoption:** 3 stars, 2 forks, 10 open issues and PRs, about 2,059 commits by one author. 116 releases from v0.1.0 (2026-06-01) to v0.93.0 (2026-11-18), with 2,109 release-asset downloads. Last push 2026-11-18.

### sonthh/orca-pitwall

- **What it is:** a read-only plugin for [Orca](https://github.com/stablyai/orca), an open-source desktop app for running coding agents. In Orca's sidebar it shows a card for each agent: a needs-you alert with the exact command waiting, a dot for what's new since you looked, a context bar, cost at API list prices and cache share, sub-agents, background shells and cron jobs, every tool call, and Claude Code's Remote Control sessions. [README](https://github.com/sonthh/orca-pitwall), [plugin page](https://orca.dev/plugins/sonthh/orca-pitwall)
- **Platforms and install:** wherever Orca runs (macOS, Windows, Linux); `orca plugin install https://github.com/sonthh/orca-pitwall`, Orca 1.4.259 or later.
- **Agents:** Claude Code in full ("Pitwall reads Claude Code transcripts today"); other agents Orca runs get a card with less detail.
- **Licence and price:** MIT, free.
- **How it gets session state:** Orca's agent and workspace APIs, its tool-call hooks, Claude Code's transcripts, and `~/.claude/sessions/*.json` for Remote Control sessions, which its README calls undocumented and "says only busy or idle".
- **Steering:** none. Its one write brings a terminal to the front.
- **Adoption:** 16 stars, 2 forks, 1 open issue. 3 releases, 2026-11-20 to 2026-11-22. **227 installs** on Orca's plugin page, the only install count any of these projects publishes. Orca itself has 176,838 stars.

### ashawareb/pitwall (npm `pitwall`)

- **What it is:** a local web app for reviewing a Claude Code session after it ran: a timeline, a diff that links each edit to the prompt and thinking that led to it, "sectors" that group edits, and a scrubber that replays the code at any point. [README](https://github.com/ashawareb/pitwall), [npm](https://www.npmjs.com/package/pitwall)
- **Platforms and install:** `npx pitwall` or `npm i -g pitwall`, Node 20 or later.
- **Agents:** Claude Code.
- **Licence and price:** MIT, free.
- **How it gets session state:** "reads the session log Claude Code already writes to `~/.claude/projects/`". No network calls; listens on 127.0.0.1.
- **Steering:** none; review only.
- **Adoption:** 1 star. Two versions, 0.1.0 and 0.1.1, both on 2026-04-19, and no push since. npm downloads: 445 from 2026-04-01 to 2026-12-11, 35 in the month to 2026-12-11, 12 in the week to 2026-12-11.

### Other agent tools named pitwall

Found with `gh search repos pitwall` the same day. Each description is the repo's own.

| Repo | Created | Stars | What it says it is |
| --- | --- | --- | --- |
| [pitwalls/pitwall](https://github.com/pitwalls/pitwall) | 2026-10-07 | 4 | "the pit wall for your coding agents — see who needs you, queue prompts, review diffs"; a desktop app for macOS, Linux and Windows, Apache-2.0 |
| [lima1016/pitwall](https://github.com/lima1016/pitwall) | 2026-11-10 | 4 | "Lightweight control tower for Claude Code sessions — approve, reply, and track memory across projects" |
| [ujjeeq/pitwall](https://github.com/ujjeeq/pitwall) | 2026-04-25 | 3 | "Local dashboard for running multiple AI coding agents in parallel" |
| [shijisohail/pitwall](https://github.com/shijisohail/pitwall) | 2026-10-31 | 3 | "Native macOS app for Claude Code: run many sessions in tabs, approve tool requests in one click" |
| [dmytrodemchenko/pitwall](https://github.com/dmytrodemchenko/pitwall) | 2026-10-30 | 3 | "a menu bar monitor for Claude Code" |
| [aontwit/pitwall](https://github.com/aontwit/pitwall) | 2026-10-10 | 3 | "The agent loop that queues your work, proves every PR, and leaves the merge to you" |
| [suv0/pitwall](https://github.com/suv0/pitwall) | 2026-11-28 | 2 | "A calm control panel and tray app for background AI coding agents" |
| [ShipAngel/pitwall](https://github.com/ShipAngel/pitwall) | 2026-09-28 | 2 | "A local dashboard for your GitHub PRs, Linear tickets and Claude Code sessions" |
| [Juanpe/orca-pit-wall](https://github.com/Juanpe/orca-pit-wall) | 2026-11-23 | 6 | "Read-only Orca panel: who is waiting on you, who is working" |
| [afadil/pitwall](https://github.com/afadil/pitwall) | 2026-10-05 | 0 | "A pit wall for your coding agents: Claude and Codex sessions on one board, with their PRs, CI and review state" |
| [aguschirico/pitwall](https://github.com/aguschirico/pitwall) | 2026-11-10 | 0 | "A pit wall for your Claude Code sessions: every session on this machine, which ones wait on you, and why" |
| [sharifamlani/pitwall](https://github.com/sharifamlani/pitwall) | 2026-11-16 | 0 | "every Claude Code session across your repos, in one sidebar" |

A wider search the same day turned up about nine more with 0 or 1 star.

## Feature comparison

✅ has it · 🟡 has part of it · ❌ doesn't have it · ❔ not mentioned

| Feature | pitwall (this repo) | aenzenith | quanticstudios | vvojciech | axlaser | ThiagoEMatumoto | orca-pitwall | ashawareb |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Form | Local web UI | Desktop app, VS Code extension | Desktop terminal | iTerm2 panel | Claude Code plugin | Desktop app (Electron) | Orca plugin | Local web UI |
| Platforms | macOS | macOS (Apple Silicon), Windows, Linux | Linux, macOS, Windows | macOS | Any, in the terminal | macOS, Windows, Linux | Where Orca runs | Any with Node 20 |
| Agents | Claude Code | Claude Code, Codex | 8 agent CLIs | Claude Code, Codex | Claude Code | Claude Code | Claude Code, others in less detail | Claude Code |
| Licence | Apache-2.0 | MIT | MIT | MIT | MIT | MIT | MIT | MIT |
| Session state from | `claude agents --json`, transcripts | Hooks | Hooks, its own panes, transcripts | Hooks, iTerm2's API, status line | Plugin events | Its own pseudo-terminals, transcripts | Orca's API, hooks, transcripts | Transcripts |
| Lists sessions started outside it, while they run | ✅ From any terminal | ✅ Through its hook | ❔ | 🟡 In iTerm2 | ❌ Its own session | ❔ | 🟡 Remote Control sessions, busy or idle | ❌ Past sessions only |
| Shows which sessions need you | ✅ With the reason | ✅ | ✅ Input, Approval, Plan | ✅ Tab colours, cards | ❌ | ❔ | ✅ With the exact command | ❌ |
| Notifications | 🟡 A count in the tab title | ✅ Desktop and phone (ntfy, Telegram, webhook) | 🟡 Phone page and Android app | 🟡 Tab colours | ❌ | 🟡 Spoken summaries | 🟡 In Orca's sidebar | ❌ |
| Message a running session | ✅ | 🟡 Its own tabs, one to many | ✅ Into a running turn too | ✅ Between turns | ❌ | ✅ Its own sessions | ❌ | ❌ |
| Answer permission prompts | 🟡 Background sessions only | 🟡 Its own tabs | ✅ | ✅ | ❌ | ❔ | ❌ | ❌ |
| Start sessions | ✅ | ✅ From Board cards | ✅ | 🟡 Races, hand-off | ❌ | ✅ | ❌ | ❌ |
| Lead with workers, or sessions that start sessions | ✅ Across repos | 🟡 Agents take Board cards over MCP | ✅ Fleets | 🟡 Hand-off, review loops | ❌ | ✅ Children by nickname | ❌ | ❌ |
| A session you ask about all your sessions | ✅ Sends only on your click | 🟡 Its own Claude chat | ❔ | ❔ | ❌ | ❔ | ❌ | ❌ |
| Recap of each session | ✅ | ❔ | ❔ | 🟡 Task and last action | ❌ | 🟡 Turn summaries, Baton | 🟡 A turn receipt | 🟡 Timeline after the fact |
| Context size per session | ✅ | ❔ | ❔ | ✅ | ✅ | ❔ | ✅ | ❔ |
| Cost and cache per session | 🟡 Tokens in the Usage view | ❔ | ❔ | ❔ | ✅ With a cache countdown | ❔ | ✅ | ❔ |
| Plan limits and pace | ✅ | ✅ Claude and Codex | ❔ | ✅ Claude and Codex | ✅ | 🟡 Usage dashboard | ❔ | ❌ |
| Your PRs next to their sessions | ✅ | ❔ | ❔ | ❔ | ❌ | ❔ | ❔ | ❌ |
| Diff or review of a session's changes | ❌ | ❔ | ✅ | 🟡 Code map, undo a turn | ❌ | ❔ | 🟡 Every tool call | ✅ Linked to the prompt, with replay |
| A worktree for each session | 🟡 Lists them | ❔ | ✅ | ✅ Races | ❌ | ❔ | 🟡 Orca's | ❌ |
| Phone or remote access | ❌ | 🟡 Notifications | ✅ Tailscale, Android | ❌ | ❌ | 🟡 Sync between machines | ❌ | ❌ |
| Scheduled jobs | ❌ | ✅ | ❔ | ❔ | ❌ | ✅ | 🟡 Shows them | ❌ |
| Dev servers | ❌ | ✅ | ❔ | 🟡 Frees a busy port | ❌ | ❔ | ❌ | ❌ |
| Voice | ❌ | ✅ Dictation | ❔ | ❔ | ❌ | ✅ In and out | ❌ | ❌ |
| Hand-off when context is large | ✅ Hooks and Clear and continue | ❔ | ❔ | 🟡 Hand-off to another agent | 🟡 Compact | ✅ Baton | 🟡 A warning before auto-compact | ❌ |

## Adoption, ranked

Ranked by the strongest evidence of other people using each project. Discussion counts were the same for all of them: Hacker News' search for "pitwall" found only Formula 1 projects, and web searches found no Reddit or X posts about any of these tools.

| Rank | Project | Evidence |
| --- | --- | --- |
| 1 | quanticstudios/pitwall | 24 stars, 4 forks, 2 outside contributors, 108 releases in 10 weeks, 16,472 release-asset downloads, packaged for Homebrew, Scoop and the AUR |
| 2 | sonthh/orca-pitwall | 227 installs on Orca's plugin page, 16 stars; carried by Orca's audience, but no release since 2026-11-22 |
| 3 | aenzenith/pitwall | 11 stars, 79 releases since 2026-10-03, 1,954 release-asset downloads, 357 VS Code extension downloads, a site |
| 4 | vvojciech/pitwall | 10 stars, 20 releases since 2026-10-10, still releasing |
| 5 | axlaser/pitwall | 9 stars, 3 watchers, 2 releases |
| 6 | ThiagoEMatumoto/pitwall | 3 stars, 2 forks and 10 open issues and PRs, but one author; 116 releases and 2,109 release-asset downloads, quiet since 2026-11-18 |
| 7 | ashawareb/pitwall | 1 star; 445 npm downloads in its life, 35 in the last month; no release since 2026-04-19 |

- **This repo,** leggetter/pitwall, has 2 stars and no release, and isn't on npm yet, so it sits with the bottom of this list on public evidence.
- **None is established.** The highest is 24 stars and no project has a public discussion. For comparison, the tools people use for this job, with stars on 2026-12-12: [T3 Code](https://github.com/pingdotgg/t3code) 97,592, [Herdr](https://github.com/herdrdev/herdr) 55,251, [cmux](https://github.com/manaflow-ai/cmux) 29,164, [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) 28,981, [Happy](https://github.com/slopus/happy) 25,053, [opcode](https://github.com/winfunc/opcode) 22,496, [Claude Code UI](https://github.com/siteboon/claudecodeui) 14,990, [Claude Squad](https://github.com/smtg-ai/claude-squad) 8,965. [Conductor](https://conductor.build) is closed source, so it has no star count.

## Ideas worth borrowing

Ranked by value to someone running many Claude Code sessions at once. Where `PLAN.md` already has the idea, the row says so.

| # | Idea | Who has it | How it could fit pitwall |
| --- | --- | --- | --- |
| 1 | **Answer an interactive session's permission prompt from the page** | quanticstudios, vvojciech, dmytrodemchenko (from a notification), lima1016 | A permission hook in the pitwall plugin that holds the prompt and asks pitwall, so the Needs you card gets Allow and Deny without `/bg`; it needs a security review, since the hook would act on a click from the page |
| 2 | **Hooks push state the moment it changes** | aenzenith, quanticstudios, vvojciech, orca-pitwall | The plugin already runs in every session; a Notification and Stop hook could tell pitwall's server "waiting for permission" or "turn ended" at once, instead of waiting for the 5-second poll and the transcript |
| 3 | **Jump to the session that most recently started waiting, with one key** | quanticstudios | A keyboard shortcut on the page that opens the newest session in Needs you, then the next |
| 4 | **Cost and cache per session, with when the cache goes cold** | axlaser, orca-pitwall | The Session view's header shows the session's cost and cache share from the Usage ledger, and for an idle session how long until its prompt cache expires and what the next turn would cost cold |
| 5 | **A diff of the session's changes, linked to the prompt that made each one** | ashawareb, quanticstudios, pitwalls/pitwall | `PLAN.md`'s Changes tab (from T3 Code), with ashawareb's twist: each hunk links to the turn in the Conversation tab that made it |
| 6 | **One message to many sessions** | aenzenith (skips busy sessions) | Select sessions in Needs you or a lead's workers and send one message to each, through the same relay, each sent only on your click |
| 7 | **A notification when a session starts waiting** | aenzenith, dmytrodemchenko | A macOS notification from the page while it's open in another tab; `PLAN.md` set notifications away from the page aside on 2026-11-26 ("Not for now"), so this is only for when you're at the computer in another app |
| 8 | **A session's background shells, cron jobs and loops** | orca-pitwall | The Session view lists what the session left running (Monitors, `/loop`, background shells), so a session that looks idle but has work running isn't mistaken for done |

Already in pitwall's plan or built, so not repeated above: phone access (W215 and W216, Remote Control), a worktree for each new session, scheduled jobs, and Baton's briefing for the next session (Clear and continue).

### What pitwall does that none of them do

Going by the pages read, none of the seven projects above has these:

- **A supervisor session** that reads all your sessions, their recaps and your pull requests, and drafts messages, new sessions and resumes that go only after you click Send.
- **A recap of every session:** why it started, what's done, where it is in its plan and what it's waiting on you for.
- **Needs you with the reason,** from a permission prompt, a question or the recap, with snooze and flag.
- **Your GitHub pull requests,** review requests and mentions, with CI and review state, next to the session that worked on each. Of the smaller projects, afadil/pitwall and ShipAngel/pitwall describe PRs next to sessions.
- **Messages to an interactive session it didn't start,** in any terminal, through Claude Code's documented commands rather than a terminal it owns.
- **Leads and workers across repos** that include sessions you started elsewhere, assigned after the fact.
- **A run rate against a weekly reserve** you set, not only the plan's percentages.

## The naming picture

- **Crowded for this exact job:** the 12 repos in the table above, the seven projects compared, and about nine more with 0 or 1 star are all AI coding agent tools called pitwall. Most were created between October and December 2026.
- **The same tagline:** "a pit wall for your coding agents" (afadil, vvojciech, pitwalls, orca-pitwall) and "a pit wall for Claude Code" or "for your Claude Code sessions" (axlaser, aguschirico). aguschirico's "which ones wait on you, and why" is close to pitwall's own Needs you wording.
- **Package names:** unscoped `pitwall` on npm is ashawareb's; `@404sl/pitwall` is another product. PyPI's `pitwall` is a Formula 1 tool. Homebrew's core and cask repos have no `pitwall`, but quanticstudios' and aenzenith's taps do. This repo's `@leggetter/pitwall` is scoped, so publishing isn't blocked, but `npx pitwall` runs ashawareb's app.
- **Domains:** pitwall.app is a Formula 1 database, pitwall.sh a Formula 1 timing client, pitwall.ai an agency site, pitwall-dev.app is aenzenith's and pitwall.build is 404sl's. pitwall.dev and pitwall.com didn't resolve when checked.
- **Outside AI tools:** more than 20 Formula 1 and sim-racing projects on GitHub alone use the name (live timing, telemetry, strategy).

Names and metaphors these projects and the adopted tools already use, to avoid:

- **Racing:** pit wall, pit crew, paddock, telemetry, fuel, laps, team radio, sectors, lap replay, chequered flag, tower.
- **Control rooms:** mission control (aenzenith), control center, control tower (lima1016), cockpit (ThiagoEMatumoto), control panel (suv0), dashboard.
- **Groups and orchestration:** squad (Claude Squad), conductor (Conductor), herd (Herdr), hub (icons8/hub), fleet, orchestrator and workers (quanticstudios), deck (agent-deck), kanban (Vibe Kanban), farm, superset, mux (cmux).
- **Other single words:** T3 Code, Happy, opcode, Crystal and Nimbalyst, Sculptor, emdash, Orca, Omnara.

This research didn't check any alternative name's availability.
