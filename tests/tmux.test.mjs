// tmux launcher: a stub tmux that is slow to create its session (catches launch steps that do not wait for each
// other), and a real tmux on a private socket with a fake `claude`. POSIX only; the real one needs tmux installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandbox, stubClaude } from './helpers.mjs';
import { which } from '../skills/rerun/scripts/lib/launchers.mjs';

const posix = process.platform !== 'win32';
const hasTmux = posix && !!which('tmux');

function twoSessions(sb) {
  sb.markInstalledLongAgo();
  const app = path.join(path.dirname(sb.work), 'my-app');
  fs.mkdirSync(app, { recursive: true });
  const a = sb.transcript('tool');
  const b = sb.transcript('reply', { cwd: app, title: 'my-app reply' });
  sb.register(a.id, a.file);
  sb.register(b.id, b.file, { cwd: app });
  return [a, b];
}

test('tmux steps wait for each other: new-window only after new-session finished', { skip: !posix && 'POSIX shell needed for the stub' }, () => {
  const sb = sandbox();
  try {
    const [a, b] = twoSessions(sb);
    const bin = path.join(sb.dir, 'bin');
    fs.mkdirSync(bin);
    const marker = path.join(sb.dir, 'session-ready');
    const log = path.join(sb.dir, 'tmux.log');
    fs.writeFileSync(path.join(bin, 'tmux'), [
      '#!/bin/sh',
      `case "$1" in`,
      `  has-session) exit 1 ;;`,
      `  new-session) sleep 1; touch '${marker}'; echo "new-session $*" >> '${log}' ;;`,
      `  new-window) [ -f '${marker}' ] || { echo "new-window BEFORE session" >> '${log}'; exit 1; }; echo "new-window $*" >> '${log}' ;;`,
      `esac`,
    ].join('\n') + '\n', { mode: 0o755 });
    const r = sb.run(['open', '--all', '--launcher', 'tmux', '--no-wait'], { extraEnv: { PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
    assert.equal(r.code, 0, r.out + r.err);
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^new-session /);
    assert.match(lines[1], /^new-window /);
    assert.ok([a.id, b.id].every(id => fs.readFileSync(log, 'utf8').includes(`${id}.sh`)));
  } finally { sb.cleanup(); }
});

test('real tmux resumes two sessions in one detached session', { skip: !hasTmux && 'tmux not installed' }, async () => {
  const sb = sandbox();
  const socket = `rerun-test-${process.pid}`;
  try {
    const [a, b] = twoSessions(sb);
    const stub = stubClaude(sb.dir);
    // the stub writes one log; give each session its own by wrapping it
    const wrapper = path.join(sb.dir, 'claude-wrapper');
    fs.writeFileSync(wrapper, `#!/bin/sh\n'${stub.cmd}' "$@"\ncp '${stub.log}' '${stub.log}.'"$2"\n`, { mode: 0o755 });
    const r = sb.run(['open', '--all', '--launcher', 'tmux', '--no-wait'], {
      extraEnv: { RERUN_CLAUDE: wrapper, RERUN_TMUX_SOCKET: socket, RERUN_KEEP_SHELL: '0', CLAUDE_CODE_CHILD_SESSION: '1' },
    });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, new RegExp(`tmux -L ${socket} attach -t rerun`));
    const logOf = id => `${stub.log}.${id}`;
    const done = () => [a.id, b.id].every(id => { try { return fs.readFileSync(logOf(id), 'utf8').includes('FORCE='); } catch { return false; } });
    for (let i = 0; i < 100 && !done(); i++) await new Promise(res => setTimeout(res, 100));
    const la = fs.readFileSync(logOf(a.id), 'utf8');
    const lb = fs.readFileSync(logOf(b.id), 'utf8');
    assert.match(la, new RegExp(`ARGS=--resume ${a.id} rerun: this session was restored after a crash`));
    assert.match(lb, new RegExp(`ARGS=--resume ${b.id} rerun: this session was restored after a crash`));
    for (const l of [la, lb]) { assert.match(l, /CHILD=\[\]/); assert.match(l, /FORCE=\[1\]/); }
  } finally {
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* already gone */ }
    sb.cleanup();
  }
});
