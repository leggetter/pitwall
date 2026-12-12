# Spike 026: editing another repo's worktree without EnterWorktree

For W238 (a session stays in the folder it started in, not pinned to a worktree), 2026-12-12, Claude Code 2.1.346.

**Question:** can a background session (`claude --bg`) that has not called `EnterWorktree` make a git worktree with `git worktree add` (Bash) and edit files there with the Write and Edit tools, with no settings change (no `"worktree": {"bgIsolation": "none"}`)? Or does Claude Code's guard refuse those edits?

**Answer:** yes, it works with no setting. The guard refuses Write and Edit only on the shared checkout of the repo the session started in. A path inside any linked git worktree is accepted, including one the session made itself with `git worktree add`, in its own repo or another. The job is not pinned: `state.json`'s `worktreePath` stayed `null` in every run. A session started in a folder that isn't a repo, such as `~/work`, met no guard at all, and the guard never covers Bash.

## How it ran

Four throwaway background jobs, all on Haiku at low effort, `--permission-mode acceptEdits`, `--allowedTools "Bash,Write,Edit,Read"`, and `--strict-mcp-config` (a `.mcp.json` in a parent folder otherwise stopped the job at an MCP approval dialog). Each was named `pitwall-test-026-<n>` and given a numbered list of tool calls, told not to call `EnterWorktree` or `ExitWorktree`, not to retry and not to change settings. Results come from each job's transcript (tool calls and results) and `~/.claude/jobs/<short id>/state.json` (`cwd`, `worktreePath`).

- **Job 1, started in a plain folder:** a folder under `~/tmp` (not a repo) holding two new repos, `repo-a` and `repo-b`, one commit each, no remotes, no `.claude/settings.json`.
- **Jobs 3 and 4, started in a repo:** this repo's main checkout, which is trusted and has no `bgIsolation`. A new throwaway repo can't be used: a folder that is its own git root doesn't inherit trust from a trusted parent (`Workspace not trusted. Run claude in <folder> once and accept the trust prompt`), and accepting that prompt for the spike was refused by the auto-mode classifier. Job 3's writes in this repo went to the gitignored `scratch/` folder. `--add-dir` gave both jobs the folder under `~/tmp`.
- **Job 2 never started** (the same trust refusal).

Afterwards every job was stopped with `claude stop` and removed with `claude rm`, along with its transcript. Job 4's two worktrees and branches were removed, and so were the throwaway folder and the one file Job 3's Bash step wrote in `scratch/`. `claude agents --json --all` lists none of them.

## Findings

| # | Session started in | Action | Result |
|---|---|---|---|
| 1 | plain folder | Write into `repo-a` (shared checkout) | allowed |
| 1 | plain folder | `git -C repo-a worktree add ../wt-sibling -b t-sibling`, then Write and Edit there | allowed |
| 1 | plain folder | `git -C repo-a worktree add .worktrees/t-inner -b t-inner`, then Write there | allowed |
| 1 | plain folder | Bash `echo > repo-b/bash.txt`, Write into `repo-b` | allowed |
| 3 | this repo | Write into this repo (`scratch/`, shared checkout) | **refused by the guard** |
| 3 | this repo | Bash `echo > scratch/…` in this repo | allowed |
| 3 | this repo | Write into another repo's shared checkout (`repo-b`) | allowed |
| 3 | this repo | `git -C repo-b worktree add <sibling> -b t-b`, then Write and Edit there | allowed |
| 3 | this repo | `git -C repo-b worktree add .worktrees/t-b2 -b t-b2`, then Write there | allowed |
| 4 | this repo | `git worktree add .worktrees/<name> -b <branch>` (its own repo), then Write there | allowed |
| 4 | this repo | `git worktree add <folder under ~/tmp> -b <branch>` (its own repo, outside it), then Write there | allowed |

`state.json` for every job: `cwd` the folder it started in, `worktreePath: null`.

Job 4's Edit step failed for an unrelated reason: the prompt's search string matched 70 times, so Edit asked for a unique one. Its Write steps, and the Edits in jobs 1 and 3, show that file edits in a linked worktree pass the guard.

The guard's refusal (job 3, step 1), verbatim:

```
This background session hasn't isolated its changes yet. Call EnterWorktree first so edits land in a worktree instead of the shared checkout, then retry this edit using the worktree path (a path inside a linked git worktree is accepted; enter one that you made yourself with EnterWorktree and its `path`). (To disable this guard for this repo, set `"worktree": {"bgIsolation": "none"}` in .claude/settings.json.)
```

The message tells the session to call `EnterWorktree`, which is the call that pins the job (W238). But its own parenthesis is the rule the test bore out: "a path inside a linked git worktree is accepted". The binary's other texts say the same ("make the edit inside a linked git worktree made for this task … paths inside a worktree are accepted"), so a model that reads only the first sentence reaches for `EnterWorktree` when it doesn't need to.

## What it means for W238

Point 1, the rule for sessions, can teach this instead of leaving only a worker or a spin-off:

- **Don't call `EnterWorktree` when your work spans folders or repos:** it moves the whole job into that worktree, across `/clear`.
- **To edit a repo, make a worktree in it and edit there by absolute path:** `git -C <repo> worktree add <repo>/.worktrees/<name> -b <branch>`, then Write and Edit under that folder, and run git there with `git -C <worktree>`. The job stays where it started. This works for the session's own repo too.
- **Spin-offs stay for work that becomes a lead,** as Phil asked (2026-12-08).
- **Use the worktree even where nothing enforces it:** a session started in a plain folder, and Bash anywhere, pass the guard, so the worktree is the convention the skill teaches, not something Claude Code enforces.

## Limits

- **One model, one mode:** Haiku at low effort in `acceptEdits`. The guard ran before permissions (job 3's refusal came back as a tool error, with no prompt), so other modes are unlikely to differ, but `auto` and `default` weren't run.
- **The session's own folder as a repo was tested only in this repo,** for the trust reason above. That run produced the guard's refusal, so the guard was active there.
- **`--add-dir` was given** for the jobs started in this repo, so writes outside it weren't held at a permission prompt. That matches "wherever I allow it" (Phil, 2026-12-08); it is not a guard setting.
- **Not tested:** a job that has already called `EnterWorktree` (pinned), `ExitWorktree`, and sub-agents.
