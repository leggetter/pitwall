# How pitwall works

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
  opus["Opus 5.6, through claude's login"]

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
  interactive -->|"plugin hook: a turn started, a prompt, a call ran, a turn ended; with the hook token"| server
  bg -->|"plugin hook, the same"| server
  server -->|"poll now"| index
```

- **The index** turns what it reads into a snapshot of the sessions under your roots: each one grouped by repo, with read-only `git`, and whether it needs you. The server pushes a snapshot to the page only when something changed.
- **The plugin's state hook** (W264), in each session that has the [plugin](plugin.md), posts to the server's `/hooks/event` when a turn starts, a permission prompt or question dialog shows, a tool call runs or a turn ends: the session's ID, the event, a notification's type and the time, with a token of its own from `hook-token.json`. The server sets no state from it: for a session it lists, when the row doesn't already show what the event says, it asks the index to poll now and again 1.5 s later, so the snapshot moves within about a second instead of at the next 5-second poll.
- **A conversation** comes over HTTP, a page at a time, and only when you open the session. While the session works and its conversation is on screen, the newest page is fetched every 2 s, read backwards from the end of its transcript.
- **The PR poller** runs three `gh api graphql` searches, one call each, for your open pull requests and those that ask your review or mention you, on its own timer, never with the session poll, so `gh` keeps your GitHub token and pitwall never reads it. The server pushes the list to the page when it changes.
- **The plugin's permission hook** (W263) posts a held prompt to `/hooks/permission` and waits. Your click on the page reaches the server through `/api/*`, and the server answers that one request, with a proof the hook checks. Without an answer, Claude Code's own dialog decides.
- **The terminal in the page** is xterm.js, on its own WebSocket, connected to a pseudo-terminal (PTY) that runs `claude attach <id>`. So you get Claude Code's whole interface, permission prompts included.
- **Recaps** are one short `claude -p` call per session on Haiku 5.5, with no tools and no session saved, once its turn has ended and it's been idle 5 minutes, 15 for an update (30 seconds when a background job says it's done, W257), or when you ask, and kept on disk across restarts. The server adds each session's recap to the snapshot, its title from the recap, and Needs you when the recap says it's waiting on you, and pushes the snapshot again when one lands. While a call runs, Claude Code lists it as a session, `pitwall-recap`, which pitwall leaves out of its list ([D26](decisions.md#d26---recaps-whats-sent-when-and-what-they-can-change)). The recap carries the plan's items too, so there's no call of its own for the plan (W172).
- **The supervisor** is one headless `claude -p` session, `pitwall-supervisor`, on Opus 5.6, that pitwall starts when you open it or message it, owns, and resumes by its session id across restarts. It answers from pitwall's own MCP server, served at `/mcp` by the same server, whose five read-only tools give the sessions with their recaps, a session's latest turns, your pull requests, a recap, and the plan's run rate with the week's heaviest sessions (W160). It can propose a message, with Claude Code's `SendMessage`, a new session, with the server's `spawn_session`, or resuming a finished session with a message as its next turn, with the server's `resume_session`, which runs `claude --resume <id> --bg` as Resume does; Claude Code asks the server's `approve` tool before each, which holds the call as a card until you answer. The server shows its state, cards included, in the snapshot ([D4](decisions.md#d4---the-supervisor-is-a-headless-claude-code-session-that-pitwall-runs-with-read-only-tools-from-its-own-mcp-server)).
- **The relay** exists because the documented way to message an interactive session is Claude Code's cross-session messaging, which only a Claude session can use. So pitwall runs a headless one, `claude -p` named `pitwall-relay`, with `SendMessage` as its only tool, and a gate hook that lets it send only the message you wrote ([D8](decisions.md#d8---messages-to-interactive-sessions-go-through-one-headless-relay-session)).

## Messaging an interactive session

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
