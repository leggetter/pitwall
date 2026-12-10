// scripts/launchagent/ (W248): the plist install.sh renders, and what run.sh does before it execs
// pitwall. Nothing here loads a LaunchAgent or runs launchctl: install.sh without --load only writes
// files under a made-up HOME, and run.sh runs against a stand-in dist/cli.js that prints what it was given.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveToken } from '../cli.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/launchagent');
const scripts = ['install.sh', 'run.sh', 'uninstall.sh'];
const TOKEN = 'Wq3pZ7xK9mN2vB5cR8tY1uI4oP6aS0dF-gH_jL';
const darwin = process.platform === 'darwin';

let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'pitwall-launchagent-'));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// The job runs /bin/bash, which is bash 3.2 on macOS, not the bash 5 on PATH from Homebrew or CI.
const BASH = darwin ? '/bin/bash' : 'bash';

function bash(args: string[], env: Record<string, string> = {}) {
  return spawnSync(BASH, args, { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: path.join(tmp, 'home'), ...env } });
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
    expect(plist).not.toMatch(/&(?!amp;|lt;|gt;|#64;)/);
    expect(plist).toContain('x&amp;y&lt;z&gt;');
    expect(plist).toContain('<string>dev.pitwall.4518</string>');
    for (const key of ['Label', 'ProgramArguments', 'EnvironmentVariables', 'RunAtLoad', 'KeepAlive', 'SuccessfulExit', 'ProcessType', 'StandardOutPath', 'StandardErrorPath'])
      expect(plist).toContain(`<key>${key}</key>`);
  });

  it('refuses a label launchctl would choke on, and a port out of range or with a leading 0', () => {
    expect(bash([path.join(dir, 'install.sh'), '--print', '--label', 'a b']).status).toBe(1);
    for (const port of ['70000', '0', '08', '010', '65536', '-1', '4518x']) {
      const result = bash([path.join(dir, 'install.sh'), '--print', '--port', port]);
      expect(result.status, port).toBe(1);
      expect(result.stderr, port).toContain('--port must be 1 to 65535');
    }
    expect(bash([path.join(dir, 'install.sh'), '--print', '--port', '65535']).status).toBe(0);
  });

  it.runIf(darwin)('fills a placeholder written in a value as the value itself', () => {
    const root = path.join(tmp, 'roots', '@PATH@ @LOG@');
    mkdirSync(root, { recursive: true });
    const file = path.join(tmp, 'at.plist');
    const result = bash([path.join(dir, 'install.sh'), '--print', '--path', '/x/@PORT@:/usr/bin', root]);
    expect(result.status).toBe(0);
    writeFileSync(file, result.stdout);
    const json = spawnSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
    const p = JSON.parse(json.stdout) as { ProgramArguments: string[]; EnvironmentVariables: Record<string, string> };
    expect(p.ProgramArguments.slice(2)).toEqual([realpathSync(root)]);
    expect(p.EnvironmentVariables.PATH).toBe('/x/@PORT@:/usr/bin');
    expect(p.EnvironmentVariables.PITWALL_LA_PORT).toBe('4517');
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

describe.runIf(darwin)('install.sh without --print', () => {
  // A HOME of its own, so it writes under tmp; without --load it never runs launchctl.
  function install(home: string) {
    return bash([path.join(dir, 'install.sh'), '--port', '4999', '--path', '/usr/bin:/bin'], { HOME: home });
  }

  it('makes ~/.pitwall 0700, and the log and the token file 0600, under a umask of 022', () => {
    const home = path.join(tmp, 'home-install');
    const result = spawnSync(BASH, ['-c', 'umask 022 && exec "$0" "$@"', path.join(dir, 'install.sh'), '--port', '4999', '--path', '/usr/bin:/bin'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home },
    });
    expect(result.status).toBe(0);
    const mode = (file: string) => statSync(file).mode & 0o777;
    expect(mode(path.join(home, '.pitwall'))).toBe(0o700);
    expect(mode(path.join(home, '.pitwall', 'pitwall-4999.log'))).toBe(0o600);
    expect(mode(path.join(home, '.pitwall', 'token-4999'))).toBe(0o600);
    expect(existsSync(path.join(home, 'Library', 'LaunchAgents', 'dev.pitwall.4999.plist'))).toBe(true);
    expect(result.stdout + result.stderr).not.toContain(readFileSync(path.join(home, '.pitwall', 'token-4999'), 'utf8'));
  });

  it('makes a token that pitwall itself accepts', () => {
    for (let i = 0; i < 5; i++) {
      const home = path.join(tmp, `home-token-${i}`);
      expect(install(home).status).toBe(0);
      const token = readFileSync(path.join(home, '.pitwall', 'token-4999'), 'utf8');
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(resolveToken({ PITWALL_TOKEN: token })).toBe(token);
    }
  });

  it('warns about a ~/.pitwall others can read, which pitwall refuses', () => {
    const home = path.join(tmp, 'home-open');
    mkdirSync(path.join(home, '.pitwall'), { recursive: true, mode: 0o755 });
    chmodSync(path.join(home, '.pitwall'), 0o755);
    const result = install(home);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('chmod 700');
  });
});

describe('run.sh', () => {
  let checkout: string;
  let tokenFile: string;
  beforeAll(() => {
    checkout = path.join(tmp, 'checkout');
    mkdirSync(path.join(checkout, 'dist'), { recursive: true });
    writeFileSync(path.join(checkout, 'package.json'), '{ "type": "module" }');
    // Stands in for pitwall: resolveToken refuses any token but EXPECT, and run as the program it
    // prints its arguments and whether the token arrived, never the token.
    writeFileSync(
      path.join(checkout, 'dist', 'cli.js'),
      [
        "export function resolveToken(env) { if (env.PITWALL_TOKEN !== env.EXPECT) throw new Error('PITWALL_TOKEN must have at least 8 different characters'); return env.PITWALL_TOKEN; }",
        'if (process.argv[1]?.endsWith("cli.js")) console.log(JSON.stringify({ argv: process.argv.slice(2), token: process.env.PITWALL_TOKEN === process.env.EXPECT }));',
      ].join('\n'),
    );
    tokenFile = path.join(tmp, 'run-token');
  });

  function run(roots: string[] = [], port = '4999') {
    return bash([path.join(dir, 'run.sh'), ...roots], {
      PITWALL_LA_CHECKOUT: checkout,
      PITWALL_LA_PORT: port,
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

  it("refuses a token pitwall's own check rejects, with its reason, and exits 0", () => {
    writeFileSync(tokenFile, 'short', { mode: 0o600 });
    chmodSync(tokenFile, 0o600);
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('pitwall refused the token');
    expect(result.stderr).toContain('at least 8 different characters');
    expect(result.stdout).not.toContain('argv');
  });

  it('refuses a port with a leading 0 or out of range, and exits 0', () => {
    writeFileSync(tokenFile, TOKEN);
    chmodSync(tokenFile, 0o600);
    for (const port of ['08', '0', '65536', 'x']) {
      const result = run([], port);
      expect(result.status, port).toBe(0);
      expect(result.stderr, port).toContain("isn't a port from 1 to 65535");
    }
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
