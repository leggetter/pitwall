import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claudeConfigFile, readFolderTrust, trustFromConfig } from './claudeTrust.js';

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
    expect(claudeConfigFile({ CLAUDE_CONFIG_DIR: 'relative' }, '/h')).toBe('/h/.claude.json');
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
    });
  });
});
