// `npm pack` and `npm publish` run this first (package.json's prepack), before the clean build.
// W240's security review (2026-12-12), docs/publishing.md:
//
// - L3: refuses when what the build reads (src, plugin, web, docs/states.md) has uncommitted or
//   untracked changes, so the tarball is the committed source. Outside a git checkout, such as a
//   source archive downloaded from GitHub, there is no commit to compare with: it warns and goes
//   on, since that isn't how pitwall is published (docs/publishing.md: a fresh clone).
// - L4: writes npm-shrinkwrap.json from package-lock.json without the dev-only packages, so an
//   install of the package gets the exact versions pitwall was tested with, node-pty's
//   node-addon-api included, not whatever its ranges float to that day. package-lock.json stays
//   the repo's lockfile; postpack.mjs deletes the shrinkwrap, and .gitignore keeps it out of git.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_INPUTS = ['src', 'plugin', 'web', 'docs/states.md'];

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

let inCheckout = false;
try {
  inCheckout = git(['rev-parse', '--is-inside-work-tree']).trim() === 'true';
} catch {
  inCheckout = false;
}
if (inCheckout) {
  const dirty = git(['status', '--porcelain', '--', ...BUILD_INPUTS]).trim();
  if (dirty !== '') {
    console.error(`prepack: refusing to pack: ${BUILD_INPUTS.join(', ')} have changes that aren't committed:\n${dirty}`);
    console.error('prepack: pack and publish from a fresh clone at the merged commit (docs/publishing.md).');
    process.exit(1);
  }
} else {
  console.error('prepack: not a git checkout, so the source can\'t be checked against a commit. Publish from a fresh clone (docs/publishing.md).');
}

const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const packages = {};
for (const [key, entry] of Object.entries(lock.packages ?? {})) {
  // The root entry stays; dev-only packages, and those only dev and optional ones need, go.
  if (key !== '' && (entry.dev === true || entry.devOptional === true)) continue;
  packages[key] = entry;
}
writeFileSync(path.join(root, 'npm-shrinkwrap.json'), `${JSON.stringify({ ...lock, packages }, null, 2)}\n`);
console.error(`prepack: wrote npm-shrinkwrap.json, ${Object.keys(packages).length - 1} runtime packages, from package-lock.json`);
