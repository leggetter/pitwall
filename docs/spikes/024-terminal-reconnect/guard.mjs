// Refuses any background session whose name doesn't start with pitwall-test- (AGENTS.md: never touch a real session).
import { execFileSync } from 'node:child_process';

export function requireTestSession(shortId) {
  const listed = JSON.parse(execFileSync('claude', ['agents', '--json']).toString());
  const rows = Array.isArray(listed) ? listed : listed.agents ?? [];
  const row = rows.find((r) => r.id === shortId);
  if (!row || typeof row.name !== 'string' || !row.name.startsWith('pitwall-test-')) {
    console.error(`refusing ${shortId}: not a listed session named pitwall-test-*`);
    process.exit(2);
  }
}
