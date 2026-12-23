# AGENTS.md

Instructions for agents working in this repo.

## What this is

pitwall is the pit wall for the Claude Code sessions on this machine: it watches every one, lets you steer it, and starts new ones, from a local web UI. It lists them grouped by repo, and will have a supervisor session (M5) you can talk to instead of visiting each session.

Read `NOW.md` first, then the `PLAN.md` sections it points to. `NOW.md` says where the work stands and what is next; `PLAN.md` has the design, the security rules and the open milestones; finished milestones are in `docs/plan-archive.md`.

## Status

M1, the read-only index, M2, interacting with sessions from the web UI, M3, the design system and restyle, and M3.1, the work after M3, are merged into `main` ([PR #6](https://github.com/leggetter/pitwall/pull/6), [PR #19](https://github.com/leggetter/pitwall/pull/19), [PR #51](https://github.com/leggetter/pitwall/pull/51), [PR #87](https://github.com/leggetter/pitwall/pull/87)).

M3.1 was built on `m3.1/integration` ([PR #69](https://github.com/leggetter/pitwall/pull/69) to [PR #86](https://github.com/leggetter/pitwall/pull/86)) and merged on 2026-10-28, after W85's security review approved it. End session for interactive sessions (spike 005) merged into `main` as W90 in [PR #93](https://github.com/leggetter/pitwall/pull/93), and W85's non-blocking findings were W87.

M4, Phil's open pull requests, was built on `m4/integration` (W92 to W117) and merged into `main` on 2026-11-02 in [PR #117](https://github.com/leggetter/pitwall/pull/117), after Phil's try-out and W108's security review.

M5, the supervisor, was built on `m5/integration` (W109 to W129) and merged into `main` on 2026-11-02 in [PR #138](https://github.com/leggetter/pitwall/pull/138), after Phil's try-out, W116's security review and the re-review of W124 to W128: per-session recaps, pitwall's MCP server, the supervisor and its panel, approvals for messages, new sessions and resumes, New session from here (since taken out, W130, D27), and model and effort per kind of work. M5.1, the work after M5, was built on `m5.1/integration` (W130 to W164) and merged into `main` on 2026-11-09 in [PR #197](https://github.com/leggetter/pitwall/pull/197), after W164's security review: Needs you narrowed to sessions blocked on you now, with flag and snooze, recaps that give the picture, spin-off proposals' first piece, and fixes from daily use. M5.2, efficiency, was built on `m5.2/integration` (W155 to W160, W166, W169, W170, W172, W177, W180 to W182) and merged into `main` on 2026-11-10 in [PR #234](https://github.com/leggetter/pitwall/pull/234), after W180's security review: work profiles, the Usage view and run rate, the supervisor reading them, the supervisor over the page, and fixes from daily use. M5.3, the rest, was built on `m5.3/integration` (W176 to W192) and merged into `main` on 2026-11-13 in [PR #265](https://github.com/leggetter/pitwall/pull/265), after W192's security review: the pitwall plugin, the supervisor's read-only connectors, Not for me, recaps a cold reader can act on, and fixes from daily use. M5.4, the items M5.3 didn't build, was built on `m5.4/integration` (W165 to W201) and merged into `main` on 2026-11-18 in [PR #302](https://github.com/leggetter/pitwall/pull/302), after W201's security review: a diagnostics log, session lineage, Clear and continue, fresh sub-agents, a pitwall link in a new tab, and fixes to Needs you. Since then, small items branch from `main` and merge into `main`. See `NOW.md`.

## Rules

- **A UI change runs the app check:** `npm run build && npm run appcheck -- --out <dir>`, and adds or extends its part in `scripts/appcheck/parts/`. On macOS, never send key presses to Google Chrome's headless mode: it plays the user's alert sound for each key a page doesn't handle (W64). The harness refuses any browser but the pinned `chrome-headless-shell` there.
- **The plan is the source of truth.** Update `NOW.md` in the same commit as the work, and `PLAN.md` where the design changed. A settled decision moves to `docs/decisions.md` with its reasoning, under the ID it had in the plan.
- **Prefer documented Claude Code interfaces:** `claude agents --json`, `claude --bg`, `claude attach`, `claude logs`, and cross-session messaging. Anything internal goes behind one adapter module and fails soft: show "unavailable", never crash. That covers transcript JSONL, sub-agents' `subagents/` folders, `~/.claude/jobs/*/state.json`, `~/.claude/daemon.log` (`src/index/daemonLog.ts`, W268) and the inbox socket wire format.
- **A pitwall you start for a try-out or a check gets its own `PITWALL_HOME`,** or `--no-recaps` unless recaps are what's being tried: every pitwall on one home shares the recap budget, and on 2026-11-02 try-outs spent about 150 of Phil's 200 (W132).
- **Never touch a real session.** During development and tests, don't message, stop, attach to or remove a session the user didn't name. Spikes and tests use throwaway sessions named `pitwall-test-*`, and remove them afterwards.
- **Keep the security rules in `PLAN.md`:** localhost only, a token on every API request and WebSocket, `Host` and `Origin` checks. Don't weaken them for convenience, including in dev mode.
- **TypeScript in strict mode,** Node >= 22, npm.
- **Dependencies are pinned exactly and must be at least 14 days old.** Pick the newest version published 14 or more days ago (`npm view <pkg> time --json`) and install with `npm install <pkg>@<version> --before=<date>`, so transitive dependencies follow the same cutoff. `.npmrc` enforces exact versions. Prefer a few lines of code over a new dependency.
- **Commits and PRs:** conventional commits for commit messages and PR titles. Keep the PR summary short and put detail in a `<details>` block.
- **Say what an ID is.** A work item (`W134`), decision (`D4`), spike (`spike 012`), issue or PR (`#143`) gets its title, or a few words of what it is, in parentheses: every time in a reply's Open questions and Next steps, and at its first mention anywhere else, in replies, `NOW.md`, PR descriptions and commit messages. For example: "W134 (work profiles)", "D4 (the supervisor: read-only tools, acts only after your click)", "#143 (Session view: expand the conversation or terminal to the full page)". Look the title up in `PLAN.md`, `docs/decisions.md`, `docs/plan-archive.md` or `gh`; don't guess. Phil (2026-11-04): "I've no idea what W134 is."
- **Worktrees go in `.worktrees/<name>`** inside the main checkout, which `.gitignore` ignores (Phil, 2026-10-27), not in folders beside it. ripgrep, the editors' search, vitest and tsc leave them alone, and New session's directory list skips hidden folders. A plain `git clean -fdx` skips them as nested repositories; only `-ff` would delete them. After `git worktree add`, run `npm ci` in the worktree, since without its own `node_modules` its tests resolve modules from the main checkout and Vite's file allowlist fails 33 font tests (W140), and copy the main checkout's `.claude/settings.local.json`, if there is one, into the worktree's `.claude/`, so its sessions start as small (Efficiency).
- **Name UI regions as `docs/ui-map.md` does,** in replies, the plan, code and tests (W222). A new region gets its name there in the PR that adds it.
- **Write for a public repo.** It's public (Phil, 2026-10-28; confirmed 2026-11-09), so don't commit tokens, transcripts, session content or internal Hookdeck details, including in fixtures. In the docs, `~/work` and `~/oss` stand for Phil's two roots (Phil, 2026-10-23).

## Efficiency

Usage limits are weekly, and pitwall's own work should leave room for the weekend (Phil, 2026-11-02). These hold for every session working on pitwall, whether started from pitwall or a terminal.

- **Checks while you work are targeted:** run the tests for the files you change, and the full `npm test` once, at the end. CI runs it again.
- **The app check runs only for the parts a change touches,** at two or three widths (`--only`, `--widths`, `--themes`), through `scratch/run-locked.sh` under `caffeinate -i`. The full run is for a milestone merge.
- **Up to three items in parallel** (Phil, 2026-11-27, "yes"): each item gets its own worktree and builder, picked so that no two touch the same code, and the lead reviews and merges them one at a time. Within one item, one agent at a time.
- **Size a builder's piece to about 40 calls or under 150K of context** (Phil, 2026-11-27, "yes", from the research in #363): at the sub-agent limit (pitwall's setting, `contextLimits.subagents` or Preferences, Context limits, W246), an agent finishes only if it is about 40 calls or fewer from a checkable end, its next step isn't a wait over 5 minutes, and it hasn't failed the same fix twice; otherwise it commits and reports. It stops at twice the limit. The `SendMessage` guard uses the same limit.
- **Match the model and effort to the work:** high effort for building and ordinary reviews, xhigh only for security reviews. Use a smaller model for mechanical work, such as plan and doc updates, where the session can choose.
- **A builder reviews its own work with a fresh sub-agent before it reports** (Phil, 2026-12-23, "yes"): it starts one with the Agent tool, at high effort for an ordinary review and xhigh for a security review, giving it the PR, the branch and what to check, not its own conclusions. It fixes the findings, has a further fresh sub-agent check any security fix, and puts the verdict in the PR body under Decisions. Then it reports to the lead, who reads the report and merges. Why: a separate review card cost Phil a click per review, and the lead's follow-ups to a finished worker kept failing because Claude Code had ended its process. The lead still asks for a separate reviewer session when it judges a change risky.
- **Small review fixes are made by the coordinating session,** not by another agent round. Resuming a big agent re-reads its whole context.
- **Read what you need:** excerpts and `grep`, not whole large files, and counts, not full outputs. Some lines are very long (`docs/decisions.md`'s entries, up to 3,200 characters; `PLAN.md`'s are under 1,100 since its Security bullets and M5.1 work breakdown were split into sub-bullets), so a `grep` that matches one prints all of it: cut it, `grep -n … | cut -c1-200`, or `grep -o '.\{0,80\}word.\{0,80\}'`, and read the whole line only when you need it.
- **Keep the starting context small:** `.claude/settings.json` turns off claude.ai connectors in this repo (`disableClaudeAiConnectors`), and an untracked `.claude/settings.local.json` turns off the plugins and skills a person's setup adds that pitwall work doesn't use (`enabledPlugins`, `skillOverrides`, `syncClaudeAiSkills`). Either applies only to sessions whose folder is this repo or one of its worktrees, never to the sessions pitwall watches or starts elsewhere. On 2026-11-04 the two cut a fresh session's first call from 53.1K to 28.6K. Measure it with `claude -p "Reply with OK." --output-format json --no-session-persistence --max-turns 1` and its `usage`, not `/context`: its output stays in the conversation, about 56K a run.
- **One session per work item:** hand off with the `handoff` skill after each merge, not only at the hand-off limit. A session starts at about 29K of context before any work (measured 2026-11-04, after the settings above), and every call re-reads all of it. A coordinator that reviews and merges two items in a row reached 209K over 103 calls.
- **Long sessions get compacted or handed off:** a session whose every turn re-reads a very large context should hand off with the `handoff` skill (`.claude/skills/handoff/SKILL.md`), which updates `NOW.md` and commits, then `/clear` and start the next session with "Read NOW.md". Or compact. Past the hand-off limit (pitwall's setting, `contextLimits.handoff` or Preferences, Context limits, W246), the hand-off hook (`plugin/hooks/handoffNudge.mjs`, W133, moved there by W197) says so after a turn, while pitwall runs. `.claude/settings.json` runs it for every session in this repo; the plugin runs it for the sessions pitwall starts and, once installed, every other session (README).

## Commands

Use Node 22 (CI runs 22.x) and npm.

```
npm ci                   install exactly what package-lock.json records
npm run build            server with tsc to dist/, the plugin copied to dist/plugin, web UI with Vite to dist/web
npm run dev -- [root...] rebuild the web UI and restart the server on change. Uses port 4517
                         (PITWALL_DEV_PORT overrides it), refuses to start if it's busy, and opens
                         the browser once, through the launch file, after the server listens.
                         One token per run, unless PITWALL_TOKEN is set in the environment or
                         the repo's .env (see .env.example). Passes --no-recaps unless
                         PITWALL_DEV_RECAPS=1, since each restart would recap every session again
npm run typecheck        server (tsconfig.json) and web UI (web/tsconfig.json)
npm test                 vitest run: src/**/*.test.ts and web/**/*.test.tsx
npm start -- [root...]   run the built CLI, node dist/cli.js. `--interval <seconds>` sets the poll (default 5),
                         `--port <n>` the port (default 4517, or a free one if it's busy),
                         `--no-open` leaves the browser alone, `--no-prs` turns off your open
                         pull requests, so pitwall never runs gh, `--no-recaps` turns off recaps, so
                         pitwall never sends transcript excerpts to the model, `--no-supervisor` turns
                         off the supervisor, so pitwall never runs it, `--no-connectors` gives it none of
                         the config file's connectors (W184), `--connector-tools <name>` lists one's tools and
                         exits, `--no-usage` turns off the plan's
                         percentages, so pitwall never runs `/usage`, and `--config <path>`
                         reads that config file instead of ~/.pitwall/config.json (README's Configuration)
npm run appcheck -- --out <dir>   the headless app check of the production build, after npm run build
                         (scripts/appcheck/README.md); --list, --only <part>, --widths, --themes, --ports
npm run appcheck:install-shell    once on macOS: the pinned chrome-headless-shell it runs in
```

There is no Vite dev server. `npm run dev` runs `vite build --watch --mode development` and `tsx watch src/cli.ts`, and the pitwall server serves `dist/web`. Development mode adds the design system's gallery at `http://127.0.0.1:4517/#uikit` (`docs/design-system.md`); `npm run build` leaves it out.

## Layout

```
NOW.md                   where the work stands and what is next; every session reads it first and updates it before it ends
PLAN.md                  the living design: architecture, security, open milestones, open questions
docs/plan-archive.md     history: M0 to M5 work breakdowns, findings and decisions
.claude/skills/handoff/  the handoff skill: update NOW.md, commit, /clear
plugin/                  the pitwall plugin (W176), for the sessions pitwall watches, installed once (README): a
                         SessionStart hook, hooks/sessionNote.mjs, that adds a short note while pitwall runs (found
                         through $PITWALL_HOME/server.json, src/server/serverFile.ts), and the `pitwall` skill, W163's
                         spin-off proposals. Outside .claude/, so it isn't one of this repo's project plugins. Its
                         test is src/plugin/sessionNote.test.ts; typechecked, not built. W197 (fresh sub-agents) added
                         hooks/subagentGuard.mjs (PreToolUse on SendMessage: refuses a message to a finished sub-agent past
                         the sub-agent limit), hooks/subagentNudge.mjs (PostToolUse: tells a sub-agent past that limit, and
                         twice it, to finish and report), hooks/handoffNudge.mjs (the Stop hook W133 had in .claude/hooks/)
                         and hooks/common.mjs (what they share: is pitwall running, safe tail reads, the nudge state). W264
                         added hooks/sessionEvent.mjs (async, on UserPromptSubmit, Notification, PostToolUse and Stop: posts
                         the session id and event to POST /hooks/event, src/server/hookEvents.ts, with the token in
                         $PITWALL_HOME/hook-token.json; the server only polls sooner). W263
                         added hooks/permissionPrompt.mjs (PermissionRequest, waited for: asks POST /hooks/permission,
                         src/server/permissionPrompts.ts, and prints your click's allow or deny only with its proof). The
                         limits are pitwall's contextLimits setting (W246), read from server.json;
                         their tests and kit are src/plugin/*.test.ts and pluginHookKit.ts. The server adds
                         `--plugin-dir=<dist/plugin>`, the copy `npm run build` makes (scripts/copy-plugin.mjs), to the
                         sessions it starts or resumes, except a stopped job's wake (src/server/pluginDir.ts)
.claude/settings.json    pitwall's own project settings, checked in: disableClaudeAiConnectors, and the Stop hook that runs the
                         plugin's hand-off nudge, plugin/hooks/handoffNudge.mjs, for every session in this repo
                         .claude/settings.local.json, untracked, is a person's own (Efficiency)
README.md                for newcomers: what pitwall is, install and run, what you can do, a feature comparison with
                         T3 Code, Herdr, hub and n8n Werk, what it sends off the machine, the roadmap; short, linking to the docs
                         below. Its <a id="configuration"> anchor stays: the app links to README#configuration
CONTRIBUTING.md          for outside contributors: issues first, setup, the rules that matter most
SECURITY.md              how to report a vulnerability (GitHub private vulnerability reporting) and the scope
.github/ISSUE_TEMPLATE/  bug report and feature request forms, and the security link
docs/usage.md            the command line, its options and variables, and a tour of the page (from the README)
docs/configuration.md    the config file, every setting (from the README; the app links to README#configuration)
docs/publishing.md       how a maintainer publishes @leggetter/pitwall to npm (W240): a fresh clone, the tarball checked, 2FA
docs/privacy.md          everything pitwall reads, what it sends to a model or GitHub, what it does only on a click
docs/plugin.md           the pitwall plugin: what it adds, installing it, how it finds pitwall
docs/how-it-works.md     the architecture diagram, the relay and messaging an interactive session
docs/decisions.md        settled decisions, D1 to D28, with their reasoning
docs/design-system.md    the web UI's design system: tokens, layout, components, content, accessibility
docs/ui-map.md           the web UI's regions, one name each, and where each one's code is (W222)
docs/images/             screenshots for README.md
docs/spikes/             spike write-ups, one file per spike, with a script beside some
docs/research/           research write-ups, such as other-pitwalls.md: the other AI-agent tools named pitwall, compared
src/shared/protocol.ts   the contract between the index, the server and the web UI
src/index/               the session index. Entry point index.ts: startIndexer()
src/server/              the local HTTP and WebSocket server. Entry point index.ts: startServer()
src/prs/                 your open pull requests (M4): three gh api graphql searches, in pages of 25, yours,
                         those that ask your review and those that mention you (W101), read defensively,
                         on its own poller, each PR placed under its repo or root (W105, place.ts).
                         Entry point index.ts: createPrPoller(), prsOff() for --no-prs
src/recaps/              per-session recaps (M5, W110, D26): engine.ts schedules them, a short claude -p on Haiku
                         per session, at most 2 at a time and 500 a day, and decorates the snapshot; input.ts
                         builds the input, prompt.ts the command line, environment and strict parsing, call.ts
                         runs one, store.ts keeps each session's recap on disk across restarts (W132), handoff.ts turns the recap's `handoff` quote
                         into a Clear and continue proposal only when it appears in the newest message (W210, Handed off). Since
                         W172 the recap carries the plan's items and changes too; W123's separate Plan status
                         call is gone. The transcript reads are src/index/recapSources.ts; the
                         snapshot's view and routes are src/server/snapshotRecaps.ts and recapRoutes.ts.
                         Off with --no-recaps
src/supervisor/          the supervisor (M5, W113, W115, D4): one claude -p session on Opus 5.6 that pitwall starts
                         when the page asks, owns and resumes by its session id; prompt.ts its command line,
                         environment and versioned system prompt, state.ts its 0600 state file, supervisor.ts
                         the process and its stream, approvals.ts its cards in memory, gate.ts and
                         supervisorGateHook.mjs the deny-only recipient gate. Its MCP server is
                         src/server/mcp.ts (the route, by hand), mcpTools.ts (the read-only tools, W112) and
                         supervisorActions.ts (approve, spawn_session and the checks, W115); the snapshot's
                         view and routes are src/server/snapshotSupervisor.ts and supervisorRoutes.ts. Its
                         read-only connectors (W184, D28): connectors.ts the config and what a start adds,
                         connectorServer.ts the credential routes, connectorLauncher.mjs a stdio connector's
                         environment, connectorTools.ts `--connector-tools`, claudeAi.ts the claude.ai connectors (W191: the
                         mcp_status adapter, the deny lists, `--claude-ai-connectors`). Off with --no-supervisor
src/usage/               the usage report's reads and totals (M5.1, W131): scan.ts streams transcripts and keeps
                         numbers only, report.ts aggregates them by repo, model, day, hour and sub-agent,
                         prices.ts has the API list prices behind its stand-in cost, format.ts the text tables,
                         rateLimits.ts the plan's five-hour and weekly percentages from `/usage`, with no model
                         call (W157, spike 013), fail-soft to "unavailable". The Usage view's (W158): ledger.ts
                         reads each transcript on from where it stopped, days.ts keeps each day's totals in
                         $PITWALL_HOME/usage-days.json, view.ts builds a window's figures, service.ts puts them
                         together for src/server/usageRoutes.ts' GET /api/usage. The run rate's (W159):
                         runRate.ts the pace against the weekend reserve and the projection, readings.ts
                         the week's readings in $PITWALL_HOME/usage-readings.json, GET /api/run-rate
src/cli.ts               the `pitwall` command (bin, built to dist/cli.js)
src/config.ts            the config file (W103, D24): ~/.pitwall/config.json or --config, JSON with comments,
                         the roots and each root's GitHub owners, ownersByRoot() for the PR side, and `work`,
                         the model and effort for each kind of work (W119), which src/server/work.ts checks,
                         layers with the app's overrides for the run and serves at /api/work, and `profiles`,
                         New session's work profiles (W155), which src/server/profiles.ts checks and merges, and
                         `contextLimits`, the hand-off and sub-agent limits (W246), which src/server/contextLimits.ts checks,
                         layers with the app's overrides for the run and serves at /api/context-limits
src/test/                test helpers shared across test files, such as the v3 proof, made-up PRs, and
                         noClaude.ts, which fails any server test that would run `claude` or `gh` without
                         PITWALL_LIVE=1, or open an editor at all; not built. Recap and supervisor tests pass
                         a fake spawner, and server tests a stand-in supervisor (supervisor.ts), so none runs claude
web/                     the React web UI, built by Vite to dist/web
web/public/theme-init.js sets the theme before first paint (a same-origin script, for the CSP)
web/src/uikit/           the dev-only `#uikit` gallery; `npm run build` leaves it out
web/src/test/            test helpers and fixtures shared across the web UI's tests; not built
scripts/dev.ts           runs the two watchers behind `npm run dev`
scripts/prepack.mjs      npm pack's first step (W240): refuses uncommitted source, writes npm-shrinkwrap.json from
                         package-lock.json without dev packages; scripts/postpack.mjs deletes it
scripts/usage-report.ts  npx tsx scripts/usage-report.ts [--days 14] [--json]: aggregate token usage from every
                         repo's transcripts, read-only, totals only, to test the efficiency rules (W131)
scripts/flag-report.ts   npx tsx scripts/flag-report.ts [--days 30] [--json]: counts and texts from the flag log,
                         ~/.pitwall/flags.jsonl (W153), read-only; the texts are session content, so it stays local
scripts/diagnostics-report.ts
                         npx tsx scripts/diagnostics-report.ts [--days 7] [--session <id>] [--json]: why sessions were in
                         Needs you and for how long, from ~/.pitwall/diagnostics.jsonl (W165, written by
                         src/server/diagnostics.ts; ids and reasons only), read-only
scripts/lineage.ts       npx tsx scripts/lineage.ts <session id> [--json]: the sessions one continues and is continued by, with
                         each transcript's path, from ~/.pitwall/lineage.jsonl (W167, written by src/server/lineage.ts; ids and
                         paths only), read-only
scripts/extract-icons.ts regenerates web/src/icons/paths.ts from a pinned Material Symbols commit
scripts/readme-screenshot.ts
                         writes <outDir>/hero-<theme>.png from made-up sessions on the app check's fake
                         server; after a UI change it shows, copy hero-light.png and hero-dark.png to
                         docs/images/pitwall-light.png and pitwall-dark.png (the README shows the one for the theme)
scripts/appcheck/        the app check: a fake server using pitwall's own security code, a Chrome driver,
                         and one part per area in parts/; typechecked, not built, not in npm test
LICENSE                  Apache-2.0 (D21, docs/decisions.md)
THIRD_PARTY_NOTICES.md   licences for the bundled fonts and icons
.env.example             how to make a fixed PITWALL_TOKEN for npm run dev (D7), and PITWALL_DEV_RECAPS;
                         .env is gitignored
CLAUDE.md                imports this file for Claude Code
tsconfig.json            server typecheck: src/ with tests, plugin/hooks/, scripts/, config files
tsconfig.build.json      server build: src/ to dist/, without tests
web/tsconfig.json        web UI typecheck (DOM, react-jsx, bundler resolution)
vite.config.ts           web UI build
vitest.config.ts         test runner config
.github/workflows/ci.yml CI: npm ci, typecheck, test, build on Node 22.x
```
