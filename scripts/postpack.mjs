// `npm pack` and `npm publish` run this after the tarball is made (package.json's postpack): deletes the
// npm-shrinkwrap.json prepack.mjs wrote, so the repo's lockfile stays package-lock.json (W240's security review, L4).
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

rmSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'npm-shrinkwrap.json'), { force: true });
