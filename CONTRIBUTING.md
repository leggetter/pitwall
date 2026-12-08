# Contributing to pitwall

Thanks for taking a look. pitwall is maintained by one person and built around one way of working, so a short conversation first saves us both time.

## Before you start

- **Bugs:** open an issue with what you did, what you expected and what happened, plus your macOS, Node and Claude Code versions (`claude --version`). Leave session content out: a transcript can hold code, paths and secrets.
- **Features:** open an issue describing the problem before writing code. pitwall has a plan ([`PLAN.md`](PLAN.md)) and settled decisions ([`docs/decisions.md`](docs/decisions.md)), and a pull request that runs against one of them is hard to merge, however good the code is.
- **Security issues:** don't open an issue. See [`SECURITY.md`](SECURITY.md).

## Set up

You need macOS, Node 22 and npm, and Claude Code logged in.

```sh
git clone https://github.com/leggetter/pitwall.git
cd pitwall
npm ci
npm run dev        # rebuilds the web UI and restarts the server on change, on port 4517
npm run typecheck
npm test
```

`npm run dev` turns recaps off unless `PITWALL_DEV_RECAPS=1`, since each restart would recap every session again. [`AGENTS.md`](AGENTS.md) has every command and the repo's layout.

## Rules

[`AGENTS.md`](AGENTS.md) is the full set, written for people and coding agents alike. The ones that matter most for a first pull request:

- **Never touch a real session.** While you develop and test, don't message, stop, attach to or remove a session you didn't start for the purpose. Use throwaway sessions named `pitwall-test-*`, and remove them afterwards.
- **Use a separate `PITWALL_HOME`** for a pitwall you start to try something, or `--no-recaps`, so it doesn't spend your recap budget.
- **Don't weaken the security rules,** even in dev mode: localhost only, a token on every API request and WebSocket, and `Host` and `Origin` checks. "Security" in [`PLAN.md`](PLAN.md#security) has them all.
- **Prefer Claude Code's documented interfaces.** Anything internal, such as transcript files, goes behind one adapter that fails soft.
- **A UI change runs the app check:** `npm run build && npm run appcheck -- --out <dir>` ([`scripts/appcheck/README.md`](scripts/appcheck/README.md)).
- **Dependencies are pinned exactly and must be at least 14 days old.** Prefer a few lines of code over a new dependency.
- **TypeScript in strict mode.**
- **Commit messages and pull request titles use [Conventional Commits](https://www.conventionalcommits.org/),** such as `fix(recaps): …` or `docs: …`.
- **The repo is public.** Don't commit tokens, transcripts or session content, including in test fixtures.

## Pull requests

- **Keep each one to one change,** with tests for the files it touches, and say how you checked it.
- **CI must pass:** typecheck, tests and build on Node 22.
- **If a coding agent wrote much of it, say so** in the description. That's welcome here: this repo is built with Claude Code.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE), the same as the rest of pitwall.
