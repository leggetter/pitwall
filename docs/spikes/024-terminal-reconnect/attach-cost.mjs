// Measures `claude attach <id>` in a PTY: time to first byte, time until the screen settles
// (no output for 400 ms), bytes painted, the attach process's RSS and CPU time, and time to exit after SIGHUP.
// Spike 024. usage: node attach-cost.mjs <node_modules dir> <short id> <runs>
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { requireTestSession } from './guard.mjs';

const [modulesDir, id, runsArg] = process.argv.slice(2);
requireTestSession(id);
const require = createRequire(path.join(modulesDir, 'noop.js'));
const pty = require('node-pty');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function psOf(pid) {
  try {
    const out = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(pid)]).toString().trim();
    const [rss, time] = out.split(/\s+/);
    return { rssMB: Math.round(Number(rss) / 1024), cpu: time };
  } catch { return undefined; }
}

const runs = Number(runsArg ?? 3);
for (let i = 0; i < runs; i++) {
  const t0 = performance.now();
  let first, last, bytes = 0, exitedAt;
  const term = pty.spawn('claude', ['attach', id], { name: 'xterm-256color', cols: 120, rows: 40, cwd: process.env.HOME, env: process.env });
  term.onData((d) => { const now = performance.now(); first ??= now; last = now; bytes += Buffer.byteLength(d); });
  term.onExit(() => { exitedAt = performance.now(); });
  // wait until settled: first byte seen and 400 ms quiet, or 10 s
  while (performance.now() - t0 < 10000) {
    await sleep(50);
    if (first !== undefined && performance.now() - last > 400) break;
  }
  const settled = last;
  await sleep(1500);
  const ps = psOf(term.pid);
  const killAt = performance.now();
  term.kill('SIGHUP');
  while (exitedAt === undefined && performance.now() - killAt < 5000) await sleep(20);
  console.log(JSON.stringify({
    run: i + 1,
    firstByteMs: first && Math.round(first - t0),
    settledMs: settled && Math.round(settled - t0),
    bytes,
    rssMB_at_settle_plus_1_5s: ps?.rssMB,
    cpuTime: ps?.cpu,
    exitAfterHupMs: exitedAt && Math.round(exitedAt - killAt),
  }));
  await sleep(500);
}
process.exit(0);
