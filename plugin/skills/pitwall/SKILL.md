---
name: pitwall
description: Propose a new, separate Claude Code session for a piece of work that shouldn't run in this one, and leave it to the user to start it from pitwall. Use when the user asks to spin off, spawn, start, hand off or split out work into a new session, when you are about to split work and must choose between doing it inline, a sub-agent, a worker session that reports back, or a spin-off, or when you find separate work, such as a fix in another repo, a follow-up, or a side task that would fill this session's context. Not for work whose result you need now in this context: use a sub-agent for that.
---

# Spin off a new session

You propose a new top-level session; the user starts it. pitwall, which watches this machine's Claude Code sessions, reads the proposal from the end of your message and shows it as a card in Needs you, with the folder, the name and the whole prompt. The user reads it, can change any of it in New session, and starts it there. Nothing starts until they do.

The new session works on its own, so this session's context stays small. Unless the block says it reports back (below), its result never comes back. If you need the result to carry on, use a sub-agent instead.

## Splitting work: which of four

When you split work, choose one, in this order:

1. **Inline:** a handful of tool calls, or a lookup whose target you know. Just do it.
2. **A sub-agent** (the Agent tool): you need the result back in this session's context to carry on, it is one piece you can check, nobody will steer it, and it finishes within this turn.
3. **A worker** (a spin-off with `reports-back: yes`): the work outlives this turn, a `/clear` or a hand-off; it needs its own context; the user will steer or try it out themselves; or it waits on something slow (CI, a review, a person). It reports back to you with a short message when it finishes. Only a session the user has made a lead in pitwall can have workers. If this one isn't, the card says so, and the user starts a plain session.
4. **A spin-off** (no `reports-back:` line): separate work whose result you don't need at all, such as an unrelated fix in another repo or a follow-up. No link back, no report.

If you aren't sure between a sub-agent and a worker, ask whether the result must be in your own context to carry on: yes is a sub-agent, no is a worker.

An edit in another repo isn't by itself a reason for a worker or a spin-off: do it yourself, in a worktree (next).

## Edit a repo in a worktree, not with EnterWorktree (W238)

A background session doesn't call `EnterWorktree`. It moves the whole job into that worktree for good: every `/clear` afterwards starts there too, and Claude Code then limits your edits to that folder. To edit a repo, this one or another, make a worktree in it and edit there by absolute path:

```
git -C <repo> worktree add <repo>/.worktrees/<name> -b <branch>
```

Use the repo's own worktree convention if its `AGENTS.md` or `CLAUDE.md` names one. Write and Edit files under that folder, and run git there with `git -C <worktree>`. Claude Code accepts edits inside a linked git worktree with no setting; its refusal of an edit in the shared checkout asks for `EnterWorktree`, but a worktree you made this way is enough. Use one even where nothing refuses the edit, such as a session started in a folder that isn't a repo. The job stays in the folder it started in.

A worker or a spin-off is for work that will become a lead or needs a session of its own, not for every edit in another repo.

## How

1. Say in a sentence or two what you're proposing and why it's a separate session.
2. Just before the block, write one line with the way in, from the pitwall note at the start of this session (its URL and your own session id): `Start it in pitwall: <pitwall URL>/?session=<your session id>&spinoff=latest`. In a terminal the block is only text; this link opens your conversation in pitwall at the card, and the user starts it from there. If there's no pitwall note, write no line.
3. End your message with one `spin-off` block, as the very last thing in it. Nothing after it, not even a sign-off.
4. Then stop. Don't start the work yourself, don't run `claude --bg` or any other command to start a session, and don't wait for it.

```spin-off
folder: ~/code/demo-app
name: fix-export-test
prompt:
Fix the flaky export test in test/export.test.ts. It fails about one run in ten on CI with a timeout in the CSV step.

Find the cause, fix it, and run npm test three times to check it passes each time. Open a pull request with the fix and tell me what the cause was.
```

## The block

- **The fence:** three backticks and `spin-off`, closed by three backticks. If the prompt has a fenced block of its own, open and close the spin-off block with four backticks instead.
- **`folder:`** (required): the directory the new session starts in, as an absolute path or one starting with `~/`. It must already exist, under one of the roots pitwall watches. Usually a repo's own folder.
- **`name:`** (optional): a short name for the session, at most 64 characters: letters, digits, spaces, `.`, `_` and `-`, starting with a letter, digit, `.` or `_`. With `reports-back: yes`, don't give it your own name or a running session's: pitwall refuses a worker named like that, since its report goes to its lead by name.
- **`reports-back:`** (optional): `yes` or `no`, exactly those words, not `true` or `false`: anything else makes the block unreadable and pitwall won't show it. `yes` asks pitwall to start the new session as a worker of this one, so it reports back to this session when it finishes. Leave the line out for a plain spin-off. It names no session: the lead is always this session, which pitwall works out itself. pitwall tells the worker who its lead is and how to report, so don't write that in the prompt.
- **`prompt:`** (required): everything after this line is the new session's first prompt, up to 16,384 characters. Put text on the same line as `prompt:` or start on the next line.
- Only `folder:`, `name:` and `reports-back:` go before `prompt:`, each once.

## The prompt

The new session knows nothing of this conversation. Write the prompt so it stands on its own:

- What to do, and where: the files, the issue or pull request by its URL, the commands.
- What you already know that saves it time: the cause you suspect, what you ruled out.
- What done looks like, and what to report.
- No secrets, tokens or anything copied from a transcript that the new session doesn't need.

Write plain text. pitwall won't show a block with a control, zero-width, bidi or other invisible character in it, and says so on the card instead.

## Handing an item to the lead (W231)

Once an item is handed to the lead or to a worker, it is theirs, and this session stops running it.

- **Scope calls go to the owner:** a question about what the item includes goes to the lead or worker, with your recommendation, not to the user. Ask the user only about a choice that is the user's, such as a decision about their own priorities, access or money.
- **Finish when your own part is done:** when the question this session was asked is answered and its work has gone to the lead, say it's done and suggest ending the session. Don't stay to relay.
- **The owner reports to the user:** tell the lead or worker to send PR links and questions to the user directly, not back through this session. Don't offer "message me when the PR is up".

## One at a time, and never twice

pitwall shows the last block of your newest message in Needs you, and only while it ends the message. A later message without one clears it from Needs you. The block stays a card in your conversation in pitwall, and the link keeps it startable, so don't repeat a proposal in a later message to keep its card: in a terminal that's a screen of text to scroll past. To propose two sessions, propose one, and the next in a later turn.

## A hand-off is a proposal too (W168)

When a session finishes a piece of work and its user will carry on in a fresh context (a hand-off, a `/clear` and "Read NOW.md"), write the link line, then end the message with a `spin-off` block whose prompt starts with this exact line, naming this session by its own id (the `?session=` link in the pitwall note at the start of this session):

```
Continues session <this session's id>.
```

Use the line only to carry on the same piece of work, in the same job, after a context refresh. A different work item, one that isn't this piece of work continued, gets an ordinary proposal without the line (a new session, with Start only), even when it follows from this one. The line is what tells pitwall a proposal is a continuation, and so makes Clear and continue its main button.

pitwall then shows the card with **Clear and continue**, for a background job: on the user's click it types `/clear` into this job and then the prompt, as one message, so the job keeps its name and its pull requests. For any other session the card offers Start, a new session in the folder, with End session beside it. Either way nothing happens until the user clicks.

- Give `folder:` as the repo's absolute path, and leave out `name:`. A hand-off's job stays in the folder it already runs in, so Clear and continue ignores `folder:`; pitwall's card notes it when it differs, so name absolute paths in the prompt.
- After the first line, say what to read and what to do next; the same rules as any prompt above apply.
- The prompt can't start with `/` or `!`, and can't have invisible characters: pitwall won't type it. Starting with `Continues session` is fine.
- If you don't know your own id, write an ordinary proposal without that line: it gets Start only.
- Write the link line as `Continue it in pitwall: <pitwall URL>/?session=<your session id>&spinoff=latest`, not `Start it in pitwall:`. The card's main button carries on in this job; "start it" sends the user to Start new session…, a second session on the same work.
- No other proposal in the turn that hands off, and no step asking the user to start one. The link opens your newest block, so once the hand-off is written, a link to an earlier proposal opens the hand-off's card instead (W217, 2026-12-09). Write the other proposal into `NOW.md` for the next context to propose.
