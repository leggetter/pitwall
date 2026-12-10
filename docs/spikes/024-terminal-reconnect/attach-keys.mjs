// Sends one key sequence to a fresh `claude attach` and reports whether the attach exits and what it paints.
// Spike 024. usage: node attach-keys.mjs <node_modules dir> <short id> <label> <hex bytes>
import { createRequire } from 'node:module';
import path from 'node:path';
import { requireTestSession } from './guard.mjs';
const [modulesDir, id, label, hex] = process.argv.slice(2);
requireTestSession(id);
const pty = createRequire(path.join(modulesDir, 'noop.js'))('node-pty');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const term = pty.spawn('claude', ['attach', id], { name: 'xterm-256color', cols: 120, rows: 40, cwd: process.env.HOME, env: process.env });
let out = '', exit;
term.onData((d) => { out += d; });
term.onExit((e) => { exit = e; });
await sleep(1500);
const before = out.length;
term.write(Buffer.from(hex, 'hex').toString('latin1'));
await sleep(2500);
const after = out.slice(before).replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]/g, '').replace(/\s+/g, ' ').trim();
console.log(JSON.stringify({ label, exited: exit ?? false, newText: after.slice(0, 300) }));
if (!exit) term.kill('SIGHUP');
await sleep(300);
process.exit(0);
