// Real launch through tmux on a private socket with a fake `claude`. Skipped when tmux is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sandbox, stubClaude } from './helpers.mjs';
import { which } from '../skills/rerun/scripts/lib/launchers.mjs';

const hasTmux = process.platform !== 'win32' && !!which('tmux');

test('tmux launcher resumes the session in a detached tmux session', { skip: !hasTmux && 'tmux not installed' }, async () => {
  const sb = sandbox();
  const socket = `rerun-test-${process.pid}`;
  try {
    sb.markInstalledLongAgo();
    const tool = sb.transcript('tool');
    sb.register(tool.id, tool.file);
    const stub = stubClaude(sb.dir);
    const r = sb.run(['open', '--all', '--launcher', 'tmux', '--no-wait'], {
      extraEnv: { RERUN_CLAUDE: stub.cmd, RERUN_TMUX_SOCKET: socket, RERUN_KEEP_SHELL: '0', CLAUDE_CODE_CHILD_SESSION: '1' },
    });
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, new RegExp(`tmux -L ${socket} attach -t rerun`));
    const done = () => { try { return fs.readFileSync(stub.log, 'utf8').includes('FORCE='); } catch { return false; } };
    for (let i = 0; i < 100 && !done(); i++) await new Promise(res => setTimeout(res, 100));
    const log = fs.readFileSync(stub.log, 'utf8');
    assert.match(log, new RegExp(`ARGS=--resume ${tool.id} rerun: this session was restored`));
    assert.match(log, /CHILD=\[\]/);
    assert.match(log, /FORCE=\[1\]/);
  } finally {
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* already gone */ }
    sb.cleanup();
  }
});
