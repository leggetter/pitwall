// scripts/launchagent/ (W248): the plist install.sh renders, and what run.sh does before it execs
// pitwall. Nothing here loads a LaunchAgent or runs launchctl: install.sh --print only renders, and
// run.sh runs against a stand-in dist/cli.js that prints what it was given.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/launchagent');
const scripts = ['install.sh', 'run.sh', 'uninstall.sh'];
const TOKEN = 'Wq3pZ7xK9mN2vB5cR8tY1uI4oP6aS0dF-gH_jL';
const darwin = process.platform === 'darwin';

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'pitwall-launchagent-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function bash(args: string[], env: Record<string, string> = {}) {
  return spawnSync('bash', args, { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(tmp, 'home'), ...env } });
}

describe('the scripts', () => {
  it.each(scripts)('%s passes bash -n', (script) => {
    const result = bash(['-n', path.join(dir, script)]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('install.sh --print', () => {
  function render(extra: string[] = []) {
    const tokenFile = path.join(tmp, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
    const a = path.join(tmp, 'roots', 'a b');
    const b = path.join(tmp, 'roots', 'x&y<z>');
    mkdirSync(a, { recursive: true });
    mkdirSync(b, { recursive: true });
    const result = bash([path.join(dir, 'install.sh'), '--print', '--port', '4518', '--token-file', tokenFile, '--path', '/opt/bin:/usr/bin', ...extra, a, b]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    return result.stdout;
  }

  it('fills every placeholder, escapes the values and has no token', () => {
    const plist = render();
    expect(plist).not.toMatch(/@[A-Z_]+@/);
    expect(plist).not.toContain(TOKEN);
    expect(plist).not.toMatch(/&(?!amp;|lt;|gt;)/);
    expect(plist).toContain('x&amp;y&lt;z&gt;');
    expect(plist).toContain('<string>dev.pitwall.4518</string>');
    for (const key of ['Label', 'ProgramArguments', 'EnvironmentVariables', 'RunAtLoad', 'KeepAlive', 'SuccessfulExit', 'ProcessType', 'StandardOutPath', 'StandardErrorPath'])
      expect(plist).toContain(`<key>${key}</key>`);
  });

  it('refuses a label launchctl would choke on and a port out of range', () => {
    expect(bash([path.join(dir, 'install.sh'), '--print', '--label', 'a b']).status).toBe(1);
    expect(bash([path.join(dir, 'install.sh'), '--print', '--port', '70000']).status).toBe(1);
  });

  it.runIf(darwin)('is a property list plutil reads, with the keys the design chose', () => {
    const file = path.join(tmp, 'p.plist');
    writeFileSync(file, render(['--label', 'dev.pitwall.test']));
    const json = spawnSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
    expect(json.status).toBe(0);
    const p = JSON.parse(json.stdout) as Record<string, unknown>;
    const home = path.join(tmp, 'home');
    expect(p.Label).toBe('dev.pitwall.test');
    expect(p.RunAtLoad).toBe(true);
    // Restarted after a crash or a non-zero exit; not after a deliberate stop, where pitwall exits 0.
    expect(p.KeepAlive).toEqual({ SuccessfulExit: false });
    expect(p.ProcessType).toBe('Interactive');
    expect(p.StandardOutPath).toBe(path.join(home, '.pitwall', 'pitwall-4518.log'));
    expect(p.StandardErrorPath).toBe(p.StandardOutPath);
    const args = p.ProgramArguments as string[];
    expect(args[0]).toBe('/bin/bash');
    expect(args[1]).toMatch(/scripts\/launchagent\/run\.sh$/);
    expect(args.slice(2).map((root) => path.basename(root))).toEqual(['a b', 'x&y<z>']);
    const env = p.EnvironmentVariables as Record<string, string>;
    expect(env.PITWALL_LA_PORT).toBe('4518');
    expect(env.PITWALL_LA_TOKEN_FILE).toBe(path.join(tmp, 'token'));
    expect(env.PATH).toBe('/opt/bin:/usr/bin');
    expect(Object.keys(env)).not.toContain('PITWALL_TOKEN');
  });
});

describe('run.sh', () => {
  let checkout: string;
  let tokenFile: string;
  beforeAll(() => {
    checkout = path.join(tmp, 'checkout');
    mkdirSync(path.join(checkout, 'dist'), { recursive: true });
    // Stands in for pitwall: prints its arguments and whether the token arrived, never the token.
    writeFileSync(
      path.join(checkout, 'dist', 'cli.js'),
      'console.log(JSON.stringify({ argv: process.argv.slice(2), token: process.env.PITWALL_TOKEN === process.env.EXPECT }))',
    );
    tokenFile = path.join(tmp, 'run-token');
  });

  function run(roots: string[] = []) {
    return bash([path.join(dir, 'run.sh'), ...roots], {
      PITWALL_LA_CHECKOUT: checkout,
      PITWALL_LA_PORT: '4999',
      PITWALL_LA_TOKEN_FILE: tokenFile,
      PITWALL_LA_NODE_BIN: path.dirname(process.execPath),
      EXPECT: TOKEN,
    });
  }

  it('says what is wrong and exits 0, so KeepAlive does not retry, when the token file is missing', () => {
    rmSync(tokenFile, { force: true });
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("can't read the token file");
    expect(result.stdout).not.toContain('argv');
  });

  it('refuses a token file others can read', () => {
    writeFileSync(tokenFile, TOKEN);
    chmodSync(tokenFile, 0o644);
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('can be read by others');
  });

  it('refuses a token pitwall would reject', () => {
    writeFileSync(tokenFile, 'short', { mode: 0o600 });
    chmodSync(tokenFile, 0o600);
    expect(run().stderr).toContain("isn't 32 or more");
  });

  it('execs node dist/cli.js with the roots, the port and --no-open, the token in the environment only', () => {
    writeFileSync(tokenFile, `${TOKEN}\n`);
    chmodSync(tokenFile, 0o600);
    const none = run();
    expect(none.stderr).toBe('');
    const last = (out: string) => JSON.parse(out.trim().split('\n').at(-1) ?? '') as { argv: string[]; token: boolean };
    expect(last(none.stdout)).toEqual({ argv: ['--port', '4999', '--no-open'], token: true });
    const two = run(['/tmp/a b', '/tmp/c']);
    expect(last(two.stdout)).toEqual({ argv: ['/tmp/a b', '/tmp/c', '--port', '4999', '--no-open'], token: true });
    expect(two.stdout + two.stderr).not.toContain(TOKEN);
  });
});
