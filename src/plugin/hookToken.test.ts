// readHookToken() (W264), plugin/hooks/common.mjs: the token file's mode is checked on the same open its
// contents are read from (W264's security review, L3). node:fs is wrapped so the test can swap the file for a
// readable one straight after the hook opens it, the moment a second open would have read the swapped file.
import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const fsHooks = vi.hoisted(() => ({ opened: [] as string[], afterOpen: undefined as ((file: string) => void) | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const openSync = ((file: Parameters<typeof actual.openSync>[0], ...rest: unknown[]) => {
    const fd = (actual.openSync as (...args: unknown[]) => number)(file, ...rest);
    fsHooks.opened.push(String(file));
    fsHooks.afterOpen?.(String(file));
    return fd;
  }) as typeof actual.openSync;
  return { ...actual, default: { ...actual, openSync }, openSync };
});

const { readHookToken } = await import('../../plugin/hooks/common.mjs');

const URL_ = 'http://127.0.0.1:4599';
const TOKEN = 'a'.repeat(43);
const SWAPPED = 'b'.repeat(43);

let tmp: string;
let file: string;
beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'pitwall-test-hooktoken-'));
  chmodSync(tmp, 0o700);
  file = path.join(tmp, 'hook-token.json');
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => {
  fsHooks.opened.length = 0;
  fsHooks.afterOpen = undefined;
});

function writeToken(target: string, token: string, mode: number) {
  writeFileSync(target, JSON.stringify({ v: 1, url: URL_, token }), { mode });
  chmodSync(target, mode);
}

describe.skipIf(process.platform === 'win32')('readHookToken()', () => {
  it('opens the file once, so a readable file swapped in after the mode check is never read', () => {
    writeToken(file, TOKEN, 0o600);
    const other = path.join(tmp, 'other.json');
    fsHooks.afterOpen = (opened) => {
      if (opened !== file) return;
      fsHooks.afterOpen = undefined;
      writeToken(other, SWAPPED, 0o644);
      renameSync(other, file);
    };
    expect(readHookToken(file, URL_)).toBe(TOKEN);
    expect(fsHooks.opened.filter((opened) => opened === file)).toHaveLength(1);
    // The swapped-in file is readable by others, so it's refused on its own open.
    expect(readHookToken(file, URL_)).toBeUndefined();
  });

  it('refuses a token file anyone else may read or write', () => {
    for (const mode of [0o640, 0o604, 0o620, 0o602]) {
      writeToken(file, TOKEN, mode);
      expect(readHookToken(file, URL_)).toBeUndefined();
    }
    writeToken(file, TOKEN, 0o600);
    expect(readHookToken(file, URL_)).toBe(TOKEN);
  });
});
