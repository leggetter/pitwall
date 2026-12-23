import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStopNoteStore, readStopNotes, STOP_NOTE_MAX_AGE_MS, STOP_NOTES_MAX, STOP_NOTES_MAX_BYTES } from './stopNotes.js';

const NOW = Date.parse('2026-12-17T20:00:00.000Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('stop notes (W268)', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'pitwall-stop-notes-'));
    file = path.join(dir, 'home', 'stop-notes.json');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the notes 0600 in a folder it makes, and reads them back', async () => {
    const store = createStopNoteStore(file);
    expect(store.load(NOW)).toEqual(new Map());
    expect(store.save(new Map([[id(1), NOW - 1_000]]), NOW)).toBe(true);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 1, stops: { [id(1)]: NOW - 1_000 } });
    expect(createStopNoteStore(file).load(NOW)).toEqual(new Map([[id(1), NOW - 1_000]]));
  });

  it('drops notes older than the cutoff, and keeps the newest STOP_NOTES_MAX', () => {
    const store = createStopNoteStore(file);
    const many = new Map<string, number>();
    for (let n = 0; n < STOP_NOTES_MAX + 10; n++) many.set(id(n), NOW - n * 1_000);
    many.set(id(99_999), NOW - STOP_NOTE_MAX_AGE_MS - 1);
    store.save(many, NOW);
    const loaded = createStopNoteStore(file).load(NOW);
    expect(loaded.size).toBe(STOP_NOTES_MAX);
    expect(loaded.has(id(0))).toBe(true);
    expect(loaded.has(id(STOP_NOTES_MAX))).toBe(false);
    expect(loaded.has(id(99_999))).toBe(false);
  });

  it("keeps another pitwall's notes on the same home, and doesn't bring back one it dropped", async () => {
    const mine = createStopNoteStore(file);
    mine.save(new Map([[id(1), NOW - 5_000]]), NOW);
    mine.load(NOW);
    // Another pitwall writes its own note to the same file.
    const theirs = createStopNoteStore(file);
    theirs.load(NOW);
    theirs.save(new Map([[id(1), NOW - 5_000], [id(2), NOW - 4_000]]), NOW);
    // This one drops id(1), after the job ran again: the file's copy of the same stop doesn't bring it back.
    mine.forget(id(1), NOW - 5_000);
    expect(mine.save(new Map(), NOW)).toBe(true);
    expect(JSON.parse(await readFile(file, 'utf8')).stops).toEqual({ [id(2)]: NOW - 4_000 });
    // A later stop of id(1), written by the other pitwall, is kept.
    theirs.save(new Map([[id(1), NOW - 1_000], [id(2), NOW - 4_000]]), NOW);
    mine.save(new Map(), NOW);
    expect(JSON.parse(await readFile(file, 'utf8')).stops).toEqual({ [id(1)]: NOW - 1_000, [id(2)]: NOW - 4_000 });
  });

  it("keeps a note another pitwall pruned only because it doesn't list the job (W268's review)", () => {
    // 4518 saves note X.
    const first = createStopNoteStore(file);
    first.load(NOW);
    expect(first.save(new Map([[id(1), NOW - 5_000]]), NOW)).toBe(true);
    // A second pitwall with other roots loads X, prunes it (the job isn't under its roots) and saves.
    const other = createStopNoteStore(file);
    expect(other.load(NOW)).toEqual(new Map([[id(1), NOW - 5_000]]));
    expect(other.save(new Map(), NOW)).toBe(true);
    // 4518 restarts and still has X.
    expect(createStopNoteStore(file).load(NOW)).toEqual(new Map([[id(1), NOW - 5_000]]));
  });

  it('reads a bad, oversized, unsafe or linked file as no notes', async () => {
    await createStopNoteStore(file).save(new Map(), NOW);
    const bad = path.join(dir, 'bad.json');
    for (const body of ['{ not json', '[]', JSON.stringify({ v: 2, stops: {} }), JSON.stringify({ v: 1, stops: [] })]) {
      await writeFile(bad, body, { mode: 0o600 });
      expect(readStopNotes(bad)).toEqual([]);
    }
    // Entries that aren't a session UUID and a finite time are skipped, the rest kept.
    await writeFile(bad, JSON.stringify({ v: 1, stops: { 'not-a-uuid': NOW, [id(1)]: 'soon', [id(2)]: NOW } }), { mode: 0o600 });
    expect(readStopNotes(bad)).toEqual([[id(2), NOW]]);
    await writeFile(bad, JSON.stringify({ v: 1, stops: { [id(2)]: NOW }, pad: 'x'.repeat(STOP_NOTES_MAX_BYTES) }), { mode: 0o600 });
    expect(readStopNotes(bad)).toEqual([]);
    await writeFile(bad, JSON.stringify({ v: 1, stops: { [id(2)]: NOW } }), { mode: 0o600 });
    await chmod(bad, 0o622);
    expect(readStopNotes(bad)).toEqual([]);
    expect(readStopNotes(path.join(dir, 'missing.json'))).toEqual([]);
  });

  it("fails soft when the file can't be written", async () => {
    // The home is a file, so the folder can't be made.
    await writeFile(path.join(dir, 'home'), '');
    const store = createStopNoteStore(file);
    expect(store.load(NOW)).toEqual(new Map());
    expect(store.save(new Map([[id(1), NOW]]), NOW)).toBe(false);
  });
});
