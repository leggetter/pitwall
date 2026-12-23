// The short ids this pitwall started with `claude --bg` in the last 30
// seconds. Spawn (actions.ts) records each one Claude Code reports; attach
// (attach.ts) reads them, so a session that's only starting is never mistaken
// for one that crashed, even when Claude Code's startedAt for it is older
// than the spawn (see STARTING_GRACE_MS in attach.ts). Resume records the
// short id it reports here too, and, in a second instance, the session id it
// resumed, which attach checks for a session the snapshot still shows as
// ended (W66).

/** How long a spawned short id counts as just spawned. */
export const RECENT_SPAWN_MS = 30_000;

export class RecentSpawns {
  private readonly started = new Map<string, number>();
  /** The name pitwall passed with `--name`, by short id, for as long as its spawn is recorded (W267's review, L1). */
  private readonly names = new Map<string, string>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = RECENT_SPAWN_MS,
  ) {}

  /** Records a short id `claude --bg` just reported. */
  add(shortId: string): void {
    this.prune();
    this.started.set(shortId, this.now());
  }

  /** True when this pitwall spawned `shortId` within the window. */
  has(shortId: string): boolean {
    const at = this.started.get(shortId);
    return at !== undefined && this.now() - at < this.windowMs;
  }

  /**
   * Notes the name pitwall started `shortId` with (`--name`: what you typed in New session or Start a
   * worker…, or a spawn card you approved), after add(). Lead notices quote only such a name, never
   * Claude Code's title made from the conversation.
   */
  noteName(shortId: string, name: string): void {
    if (this.started.has(shortId)) this.names.set(shortId, name);
  }

  /** The name noted for `shortId` while it counts as just spawned; else undefined. */
  nameOf(shortId: string): string | undefined {
    return this.has(shortId) ? this.names.get(shortId) : undefined;
  }

  /** Spawns are rate-limited (actions.ts), so this stays a handful of entries. */
  private prune(): void {
    const now = this.now();
    for (const [shortId, at] of this.started) {
      if (now - at < this.windowMs) continue;
      this.started.delete(shortId);
      this.names.delete(shortId);
    }
  }
}
