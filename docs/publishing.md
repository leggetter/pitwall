# Publishing pitwall to npm

How a maintainer publishes `@leggetter/pitwall`. Publishing is done by hand, from the maintainer's npm account; there's no publish workflow yet (W240 in `PLAN.md`).

## Before the first publish

- **Turn on two-factor authentication for writes** on the npm account: `npm profile enable-2fa auth-and-writes`. Every publish then asks for a one-time password.
- **Use an npm version that runs install scripts:** any npm does today. Never publish with `--ignore-scripts`: it skips `prepack`, so the tarball would carry whatever `dist/` happens to be on disk, unchecked, and no `npm-shrinkwrap.json`.

## Publish a version

1. **Start from a fresh clone at the merged commit,** not a working checkout. A working checkout can have uncommitted changes, a `dist/` a running pitwall serves, or a `npm run dev` build:

   ```sh
   git clone https://github.com/leggetter/pitwall.git /tmp/pitwall-publish
   cd /tmp/pitwall-publish
   git checkout <merged commit>
   npm ci
   ```

2. **Pack it, and check what's in the tarball.** `npm pack` runs `prepack` (`scripts/prepack.mjs`), which refuses when `src`, `plugin`, `web` or `docs/states.md` have changes that aren't committed, writes `npm-shrinkwrap.json` from `package-lock.json` without the dev-only packages, and then makes a clean build. `postpack` deletes the shrinkwrap again.

   ```sh
   npm pack --pack-destination /tmp
   tar -tzf /tmp/leggetter-pitwall-<version>.tgz | sed 's|^package/||' | grep -v '^dist/'
   ```

   That should list exactly `LICENSE`, `README.md`, `THIRD_PARTY_NOTICES.md`, `npm-shrinkwrap.json` and `package.json`. Then check nothing that shouldn't ship is in `dist/`, and that the shrinkwrap names only the runtime dependencies:

   ```sh
   tar -tzf /tmp/leggetter-pitwall-<version>.tgz | grep -E '\.map$|\.test\.|\.env|scratch/|\.worktrees/|pluginHookKit'
   tar -xzOf /tmp/leggetter-pitwall-<version>.tgz package/npm-shrinkwrap.json | node -e 'let s="";process.stdin.on("data",(d)=>(s+=d)).on("end",()=>console.log(Object.keys(JSON.parse(s).packages)))'
   ```

   The first prints nothing. The second prints `''` and the `node_modules/` entries for `@hono/node-server`, `hono`, `node-addon-api`, `node-pty` and `ws`, and nothing else. A dependency change adds or removes entries here; check those against `package.json`'s `dependencies`.

3. **Publish that tarball,** so what's published is the file you checked, not a second build:

   ```sh
   npm publish /tmp/leggetter-pitwall-<version>.tgz
   ```

   `package.json`'s `publishConfig` names `https://registry.npmjs.org/` and public access. npm still prefers a registry an `.npmrc` sets for the `@leggetter` scope, so first check `npm config get @leggetter:registry` prints `undefined`. npm asks for the one-time password.

4. **After the first publish only,** require two-factor authentication for every publish of the package and disallow tokens, so a leaked token can't publish it:

   ```sh
   npm access set mfa=publish @leggetter/pitwall
   ```

5. **Check the published package:** `npm view @leggetter/pitwall@<version> dist.tarball dist.integrity`, then `npx @leggetter/pitwall@<version> --version` from your home directory.

## Why it's done this way

From W240's security review (2026-12-12, `PLAN.md`):

- **A fresh clone, and `prepack`'s check:** the tarball is built from the working tree, not from a commit, so anything uncommitted in it would ship. `prepack` refuses uncommitted or untracked changes in what the build reads. Outside a git checkout, such as a source archive, it only warns, since there's no commit to compare with; publishing from one isn't supported.
- **`npm-shrinkwrap.json` in the tarball:** without it, the dependencies of pitwall's dependencies resolve by range on the user's machine on the day they install, such as `node-pty`'s `node-addon-api ^7.1.0`. With it, `npx` and `npm install -g` install exactly the versions in `package-lock.json`, which follow the repo's 14-day rule, and no dev dependencies. `package-lock.json` stays the repo's lockfile.
- **Two-factor authentication, and no tokens:** a publish is the one step that puts code on other people's machines.
