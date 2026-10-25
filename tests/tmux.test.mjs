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

// Real tmux on a private socket. Each fake session logs to its own file (they run at the same time), and the
// test polls with a deadline instead of assuming tmux is done when the CLI returns.
async function realTmux(keepShell) {
  const sb = sandbox();
  const socket = `rerun-test-${process.pid}-${keepShell ? 'shell' : 'exit'}`;
  const tmux = (...args) => {
    try { return execFileSync('tmux', ['-L', socket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }); } catch { return null; }
  };
  try {
    const [a, b] = twoSessions(sb);
    const stub = stubClaude(sb.dir);
    const logOf = id => `${stub.log}.${id}`;
    // The launch script runs: claude --resume <id> [prompt], so $2 is the session id.
    const wrapper = path.join(sb.dir, 'claude-wrapper');
    fs.writeFileSync(wrapper, `#!/bin/sh\nSTUB_LOG='${stub.log}.'"$2" exec '${stub.cmd}' "$@"\n`, { mode: 0o755 });
    const r = sb.run(['open', '--all', '--launcher', 'tmux', '--no-wait'], {
      extraEnv: { RERUN_CLAUDE: wrapper, RERUN_TMUX_SOCKET: socket, RERUN_KEEP_SHELL: keepShell ? '1' : '0', CLAUDE_CODE_CHILD_SESSION: '1' },
    });
    const read = id => { try { return fs.readFileSync(logOf(id), 'utf8'); } catch { return ''; } };
    const windows = () => (tmux('list-windows', '-t', 'rerun', '-F', '#{window_name}') || '').split('\n').filter(Boolean);
    const diag = () => [
      '', `rerun exit code: ${r.code}`, `stdout: ${r.out}`, `stderr: ${r.err}`, `tmux windows: ${JSON.stringify(windows())}`,
      `log a: ${JSON.stringify(read(a.id))}`, `log b: ${JSON.stringify(read(b.id))}`, `files: ${fs.readdirSync(sb.dir).join(', ')}`,
    ].join('\n');
    assert.equal(r.code, 0, diag());
    assert.match(r.out, new RegExp(`tmux -L ${socket} attach -t rerun`));
    const done = () => [a.id, b.id].every(id => read(id).includes('FORCE='));
    // With a shell kept, both windows stay open; without one, each closes as soon as the fake claude exits.
    const settled = () => done() && (!keepShell || windows().length === 2);
    const deadline = Date.now() + 20000;
    while (!settled() && Date.now() < deadline) await new Promise(res => setTimeout(res, 100));
    assert.ok(settled(), 'tmux did not run both sessions within 20 s' + diag());
    for (const s of [a, b]) {
      const l = read(s.id);
      assert.match(l, new RegExp(`ARGS=--resume ${s.id} rerun: this session was restored after a crash`), diag());
      assert.match(l, /CHILD=\[\]/);
      assert.match(l, /FORCE=\[1\]/);
    }
  } finally {
    tmux('kill-server');
    sb.cleanup();
  }
}

test('real tmux resumes two sessions in one detached session', { skip: !hasTmux && 'tmux not installed' }, () => realTmux(true));

test('real tmux: the second window still opens when the first one already exited (no shell kept)', { skip: !hasTmux && 'tmux not installed' }, () => realTmux(false));
