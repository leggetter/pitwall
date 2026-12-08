# Security policy

pitwall can type into your Claude Code sessions, start new ones and run commands as you, so a flaw in it can be serious. Thank you for reporting one privately.

## Reporting a vulnerability

Report it through GitHub's private vulnerability reporting: [open a report](https://github.com/leggetter/pitwall/security/advisories/new). Please don't open a public issue, pull request or discussion about it.

Include what you found, how to reproduce it, the commit you tested, and what an attacker could do with it. pitwall is maintained by one person, so replies are best effort; I aim to acknowledge a report within 7 days, and will keep you updated until it's fixed. I'm happy to credit you in the fix's advisory.

## Supported versions

pitwall has no releases yet. Fixes go into `main` only, so test against the latest `main`.

## Scope

In scope, for example:

- **The local server:** reaching pitwall's API or WebSocket without its token, from another origin, or through DNS rebinding.
- **Sending without a click:** anything that makes pitwall message, start, stop, end or resume a session, or clone a repo, without the user's click, including through text a session, recap, pull request or connector puts in front of the supervisor.
- **The relay and the supervisor's gates:** getting either to send something other than the text the user approved.
- **Files pitwall reads or writes:** the config file, its state in `~/.pitwall/`, and the plugin's hooks.
- **Leaking session content:** transcript text reaching anywhere other than what [What pitwall reads and sends](docs/privacy.md) describes.

Out of scope:

- **Claude Code itself.** Report its vulnerabilities to Anthropic.
- **An attacker who already runs code as your user** on your machine.
- **What a model says in a recap or the supervisor's answer,** unless it leads to an action without the user's click.

"Security" in [`PLAN.md`](PLAN.md#security) has the rules pitwall is built to, and [`docs/decisions.md`](docs/decisions.md) the reasoning behind them.
