// The published package's shape (W240) and npm's allowScripts (W205): what `npx @leggetter/pitwall` needs,
// and approvals that follow the lockfile, so a bump of node-pty, esbuild or fsevents fails here until it's
// approved again with `npm install-scripts approve <pkg>`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

interface PackageJson {
  name: string;
  private?: boolean;
  bin: Record<string, string>;
  files: string[];
  engines: { node: string };
  publishConfig?: { access?: string; registry?: string };
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  allowScripts: Record<string, boolean>;
}

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as PackageJson;
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
  packages: Record<string, { version?: string }>;
};

describe('package.json', () => {
  it('publishes @leggetter/pitwall, public, with the pitwall command', () => {
    expect(pkg.name).toBe('@leggetter/pitwall');
    expect(pkg.private).toBeUndefined();
    expect(pkg.publishConfig?.access).toBe('public');
    expect(pkg.publishConfig?.registry).toBe('https://registry.npmjs.org/');
    expect(pkg.bin).toEqual({ pitwall: 'dist/cli.js' });
    expect(pkg.engines.node).toBe('>=22');
  });

  // W240's security review: prepack.mjs refuses uncommitted source (L3) and writes the shrinkwrap (L4) that
  // `files` ships and postpack.mjs deletes.
  it('ships only the build, the notices and the shrinkwrap, and checks the source and builds from clean before packing', () => {
    expect(pkg.files).toEqual(['dist/', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'npm-shrinkwrap.json']);
    expect(pkg.scripts.prepack).toBe('node scripts/prepack.mjs && npm run clean && npm run build');
    expect(pkg.scripts.postpack).toBe('node scripts/postpack.mjs');
  });

  it('pins every runtime dependency exactly', () => {
    for (const [name, version] of Object.entries(pkg.dependencies)) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('approves install scripts for node-pty, esbuild and fsevents at the versions the lockfile installs', () => {
    const expected = Object.fromEntries(
      ['node-pty', 'esbuild', 'fsevents'].map((name) => [`${name}@${lock.packages[`node_modules/${name}`]?.version}`, true]),
    );
    expect(pkg.allowScripts).toEqual(expected);
  });
});
