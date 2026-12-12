import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeConfigFile, readFolderTrust, realFolder, repoRootOf, trustFromConfig } from './claudeTrust.js';

// Made-up configs only: the tests never read the real ~/.claude.json, and nothing here writes one.
const config = (projects: Record<string, unknown>) => JSON.stringify({ numStartups: 3, projects });

describe('claudeTrust (W198)', () => {
  it('reads the folder as trusted when it, or a folder above it, accepted the trust prompt', () => {
    expect(trustFromConfig(config({ '/h/.pitwall/attachments': { hasTrustDialogAccepted: true } }), '/h/.pitwall/attachments')).toBe('trusted');
    expect(trustFromConfig(config({ '/h': { hasTrustDialogAccepted: true } }), '/h/.pitwall/attachments')).toBe('trusted');
    // A false on the folder itself isn't evidence: Claude Code writes one for a folder that inherited trust.
    expect(trustFromConfig(config({ '/h/.pitwall/attachments': { hasTrustDialogAccepted: false }, '/h/.pitwall': { hasTrustDialogAccepted: true } }), '/h/.pitwall/attachments')).toBe('trusted');
  });

  it('reads it as untrusted when nothing on it or above it is true, and never a folder beside it or below it', () => {
    expect(trustFromConfig(config({}), '/h/.pitwall/attachments')).toBe('untrusted');
    expect(trustFromConfig(config({ '/h/.pitwall/attachments': { hasTrustDialogAccepted: false } }), '/h/.pitwall/attachments')).toBe('untrusted');
    expect(trustFromConfig(config({ '/h/.pitwall/attach': { hasTrustDialogAccepted: true } }), '/h/.pitwall/attachments')).toBe('untrusted');
    expect(trustFromConfig(config({ '/h/.pitwall/attachments/0123': { hasTrustDialogAccepted: true } }), '/h/.pitwall/attachments')).toBe('untrusted');
    expect(trustFromConfig(config({ '/h/.pitwall/attachments': { hasTrustDialogAccepted: 'yes' } }), '/h/.pitwall/attachments')).toBe('untrusted');
    // An inherited property is never a folder's entry.
    expect(trustFromConfig('{"projects":{"__proto__":{"hasTrustDialogAccepted":true}}}', '/h/x')).toBe('untrusted');
  });

  it("is unknown for a config it doesn't recognise", () => {
    for (const text of ['', 'not json', 'null', '[]', '{}', '{"projects":[]}', '{"projects":null}', '{"projects":"x"}']) {
      expect(trustFromConfig(text, '/h/x'), text).toBe('unknown');
    }
  });

  it('finds the config in CLAUDE_CONFIG_DIR when it is set and absolute, else in the home folder', () => {
    expect(claudeConfigFile({ CLAUDE_CONFIG_DIR: '/c' }, '/h')).toBe('/c/.claude.json');
    expect(claudeConfigFile({}, '/h')).toBe('/h/.claude.json');
    expect(claudeConfigFile({ CLAUDE_CONFIG_DIR: '' }, '/h')).toBe('/h/.claude.json');
    // Relative: Claude Code reads it from its own directory, so pitwall can't tell which file it is (the review's L5).
    expect(claudeConfigFile({ CLAUDE_CONFIG_DIR: 'relative' }, '/h')).toBeUndefined();
  });

  it('stops at the repository root it is given: a repository inside a trusted folder does not inherit (L1)', () => {
    const trusted = config({ '/h': { hasTrustDialogAccepted: true } });
    expect(trustFromConfig(trusted, '/h/repo/.pitwall/attachments', '/h/repo')).toBe('untrusted');
    expect(trustFromConfig(config({ '/h/repo': { hasTrustDialogAccepted: true } }), '/h/repo/.pitwall/attachments', '/h/repo')).toBe('trusted');
    expect(trustFromConfig(trusted, '/h/repo/.pitwall/attachments')).toBe('trusted');
  });

  describe('readFolderTrust', () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), 'pitwall-test-trust-'));
    });
    afterAll(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('reads a config file, and fails soft to unknown for one that is missing, a folder or unreadable', async () => {
      const file = join(dir, '.claude.json');
      await writeFile(file, config({ [join(dir, 'home')]: { hasTrustDialogAccepted: true } }));
      expect(await readFolderTrust(join(dir, 'home', 'attachments'), file)).toBe('trusted');
      expect(await readFolderTrust(join(dir, 'other'), file)).toBe('untrusted');
      expect(await readFolderTrust('/x', join(dir, 'missing.json'))).toBe('unknown');
      await mkdir(join(dir, 'folder.json'));
      expect(await readFolderTrust('/x', join(dir, 'folder.json'))).toBe('unknown');
      const locked = join(dir, 'locked.json');
      await writeFile(locked, config({ '/x': { hasTrustDialogAccepted: true } }));
      await chmod(locked, 0o000);
      // Root reads it anyway; anyone else can't, and gets unknown.
      expect(['unknown', 'trusted']).toContain(await readFolderTrust('/x', locked));
      await chmod(locked, 0o600);
      expect(await readFolderTrust('/x', undefined)).toBe('unknown');
    });

    it('is unknown, at once, for a FIFO at the config path, rather than hanging on it (L3)', async () => {
      const fifo = join(dir, 'fifo.json');
      execFileSync('mkfifo', [fifo]);
      expect(await readFolderTrust('/x', fifo)).toBe('unknown');
    });

    it('follows a symlinked config to a regular file (a dotfiles link stays legitimate)', async () => {
      const real = join(dir, 'real.json');
      await writeFile(real, config({ '/x': { hasTrustDialogAccepted: true } }));
      await symlink(real, join(dir, 'linked.json'));
      expect(await readFolderTrust('/x', join(dir, 'linked.json'))).toBe('trusted');
    });

    it('reads no trust from above a git repository the folder is in, and names the repository (L1)', async () => {
      const repo = join(dir, 'outer', 'repo');
      await mkdir(join(repo, '.git'), { recursive: true });
      await mkdir(join(repo, 'sub'), { recursive: true });
      const file = join(dir, 'repo.json');
      await writeFile(file, config({ [join(dir, 'outer')]: { hasTrustDialogAccepted: true } }));
      expect(await repoRootOf(join(repo, 'sub'))).toBe(repo);
      expect(await readFolderTrust(join(repo, 'sub'), file)).toBe('untrusted');
      expect(await readFolderTrust(join(dir, 'outer', 'plain'), file)).toBe('trusted');
    });

    it('gives the realpath through a symlinked parent, such as a symlinked home, even before the folder exists (L2)', async () => {
      const realHome = join(dir, 'real-home');
      await mkdir(join(realHome, '.pitwall', 'attachments'), { recursive: true });
      await symlink(realHome, join(dir, 'home-link'));
      const expected = await realpath(join(realHome, '.pitwall', 'attachments'));
      expect(await realFolder(join(dir, 'home-link', '.pitwall', 'attachments'))).toBe(expected);
      expect(await realFolder(join(dir, 'home-link', '.pitwall', 'not-yet'))).toBe(join(await realpath(join(realHome, '.pitwall')), 'not-yet'));
      // The config names the real path, as Claude Code writes it: read through the link, it's trusted.
      const file = join(dir, 'linked-home.json');
      await writeFile(file, config({ [expected]: { hasTrustDialogAccepted: true } }));
      expect(await readFolderTrust(await realFolder(join(dir, 'home-link', '.pitwall', 'attachments')), file)).toBe('trusted');
    });
  });
});
