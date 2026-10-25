import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { sandbox, stubClaude, BOOT } from './helpers.mjs';

test('hooks register interactive sessions, skip headless ones, and print nothing', () => {
  const sb = sandbox();
  try {
    const id = randomUUID();
    const input = JSON.stringify({ session_id: id, cwd: sb.work, transcript_path: path.join(sb.dir, 't.jsonl'), source: 'startup' });
    const r = sb.run(['hook-start'], { input, extraEnv: { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_PID: '4242' } });
    assert.equal(r.code, 0);
    assert.equal(r.out, '');
    const rec = JSON.parse(fs.readFileSync(path.join(sb.registry, id + '.json'), 'utf8'));
    assert.equal(rec.pid, 4242);
    assert.equal(rec.cwd, sb.work);
    assert.equal(rec.source, 'startup');
    assert.ok(fs.existsSync(path.join(sb.claude, 'rerun', 'installed-at')));

    const headless = randomUUID();
    sb.run(['hook-start'], { input: JSON.stringify({ session_id: headless, cwd: sb.work }), extraEnv: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } });
    assert.ok(!fs.existsSync(path.join(sb.registry, headless + '.json')));

    const end = sb.run(['hook-end'], { input: JSON.stringify({ session_id: id, reason: 'prompt_input_exit' }) });
    assert.equal(end.out, '');
    assert.ok(!fs.existsSync(path.join(sb.registry, id + '.json')));
    assert.match(fs.readFileSync(path.join(sb.claude, 'rerun', 'rerun.log'), 'utf8'), /end .+ reason=prompt_input_exit/);
  } finally { sb.cleanup(); }
});

test('RERUN_HOME moves the registry', () => {
  const sb = sandbox();
  try {
    const home = path.join(sb.dir, 'custom-state');
    const id = randomUUID();
    sb.run(['hook-start'], { input: JSON.stringify({ session_id: id, cwd: sb.work }), extraEnv: { CLAUDE_CODE_ENTRYPOINT: 'cli', RERUN_HOME: home } });
    assert.ok(fs.existsSync(path.join(home, 'registry', id + '.json')));
    assert.ok(!fs.existsSync(sb.registry));
  } finally { sb.cleanup(); }
});

test('list reports dead registry entries with state and damaged files', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const tool = sb.transcript('tool');
    const waiting = sb.transcript('waiting');
    sb.register(tool.id, tool.file);
    sb.register(waiting.id, waiting.file);
    fs.writeFileSync(path.join(sb.work, 'config.json'), '{"half":');
    const r = sb.run(['list', '--json']);
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out);
    assert.equal(j.candidates.length, 2);
    const t = j.candidates.find(c => c.id === tool.id);
    assert.equal(t.state, 'interrupted-tool');
    assert.equal(t.origin, 'registry');
    assert.equal(t.cwd, sb.work);
    assert.match(t.event, /machine restarted/);
    assert.deepEqual(t.fileStates.map(f => f.state), ['DAMAGED: invalid JSON']);
    const human = sb.run(['list']).out;
    assert.match(human, /To resume: 2/);
    assert.match(human, /DAMAGED: invalid JSON/);
  } finally { sb.cleanup(); }
});

test('list skips running sessions, hides stale entries without moving them; prune archives them', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const cur = sb.transcript('tool');
    const old = sb.transcript('waiting');
    sb.register(cur.id, cur.file);
    sb.register(old.id, old.file, { start: Date.now() - 10 * 864e5 });
    const ts = (Date.now() - 10 * 864e5) / 1000;
    const lines = fs.readFileSync(old.file, 'utf8').replace(/"timestamp":"[^"]+"/g, `"timestamp":"${new Date(ts * 1000).toISOString()}"`);
    fs.writeFileSync(old.file, lines);
    const resumed = sb.transcript('reply');
    sb.register(resumed.id, resumed.file);
    sb.processes([{ pid: 4321, cmd: `claude --resume ${resumed.id}` }]);
    const env = { CLAUDE_CODE_SESSION_ID: cur.id };
    const j = JSON.parse(sb.run(['list', '--json'], { extraEnv: env }).out);
    assert.equal(j.candidates.length, 0);
    assert.deepEqual(j.stale.map(x => x.id), [old.id]);
    assert.match(sb.run(['list'], { extraEnv: env }).out, /1 stale registry entry hidden/);
    assert.equal(sb.run(['open', '--all', '--dry-run', '--launcher', 'print'], { extraEnv: env }).code, 0);
    assert.ok(!fs.existsSync(path.join(sb.claude, 'rerun', 'archive')), 'list and --dry-run must not archive');
    assert.ok(fs.existsSync(path.join(sb.registry, old.id + '.json')));
    assert.match(sb.run(['prune'], { extraEnv: env }).out, /Archived 1 stale entry/);
    assert.ok(fs.existsSync(path.join(sb.claude, 'rerun', 'archive', old.id + '.json')));
    assert.ok(fs.existsSync(path.join(sb.registry, cur.id + '.json')));
    assert.ok(fs.existsSync(path.join(sb.registry, resumed.id + '.json')));
  } finally { sb.cleanup(); }
});

test('heuristic finds transcripts cut off shortly before boot when the registry is new', () => {
  const sb = sandbox();
  try {
    const cut = sb.transcript('reply', { mtime: BOOT - 1800e3 });
    sb.transcript('headless', { mtime: BOOT - 1800e3 });
    sb.transcript('waiting', { mtime: BOOT - 10 * 3600e3 });
    const j = JSON.parse(sb.run(['list', '--json', '--scan']).out);
    assert.deepEqual(j.candidates.map(c => c.id), [cut.id]);
    assert.equal(j.candidates[0].origin, 'heuristic');
  } finally { sb.cleanup(); }
});

test('open --dry-run prints the plan and changes nothing', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const tool = sb.transcript('tool');
    const waiting = sb.transcript('waiting');
    sb.register(tool.id, tool.file);
    sb.register(waiting.id, waiting.file);
    const before = fs.readFileSync(path.join(sb.registry, tool.id + '.json'), 'utf8');
    for (const launcher of ['wt', 'cmd', 'tmux', 'gnome', 'terminal', 'iterm', 'print']) {
      const r = sb.run(['open', '--all', '--dry-run', '--launcher', launcher]);
      assert.equal(r.code, 0, `${launcher}: ${r.err}`);
      assert.match(r.out, /Dry run/);
      assert.match(r.out, new RegExp(`note   .+${tool.id}\\.md`));
      assert.match(r.out, /script .+\.(sh|cmd)/);
      if (launcher === 'tmux') assert.match(r.out, /^  tmux new-session -d -s rerun/m);
      if (launcher === 'wt') assert.match(r.out, /^  wt\.exe -w new new-tab/m);
    }
    const note = sb.run(['note', tool.id, waiting.id]);
    assert.equal(note.code, 0);
    assert.match(note.out, /^# rerun: resuming after an unclean shutdown/m);
    assert.match(note.out, /DAMAGED|MISSING/);
    assert.match(note.out, new RegExp(`${waiting.id} was waiting for your input: it opens without a note`));
    const verbose = sb.run(['open', '--all', '--dry-run', '--launcher', 'tmux', '--verbose']).out;
    assert.match(verbose, /A tool call had no result/);
    assert.match(verbose, /unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION/);
    assert.ok(!fs.existsSync(path.join(sb.claude, 'rerun', 'notes')));
    assert.ok(!fs.existsSync(path.join(sb.claude, 'rerun', 'launch')));
    assert.equal(fs.readFileSync(path.join(sb.registry, tool.id + '.json'), 'utf8'), before);
    const nc = sb.run(['open', tool.id, '--dry-run', '--launcher', 'print', '--no-continue']).out;
    assert.ok(!/note   /.test(nc));
    const bad = sb.run(['open', '--all', '--dry-run', '--launcher', 'konsole']);
    assert.equal(bad.code, 2);
  } finally { sb.cleanup(); }
});

test('open uses a handoff note when the session left one', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const w = sb.transcript('waiting');
    sb.register(w.id, w.file);
    const notes = path.join(sb.claude, 'rerun', 'notes');
    fs.mkdirSync(notes, { recursive: true });
    fs.writeFileSync(path.join(notes, `${w.id}-handoff.md`), '# Handoff\nDone: cart. Next: checkout.\n');
    const r = sb.run(['open', w.id, '--launcher', 'print']);
    assert.equal(r.code, 0, r.err);
    const left = fs.readdirSync(notes);
    assert.equal(left.length, 1);
    assert.match(left[0], new RegExp(`^${w.id}-handoff-\\d+\\.md$`));
    const script = fs.readFileSync(path.join(sb.claude, 'rerun', 'launch', fs.readdirSync(path.join(sb.claude, 'rerun', 'launch'))[0]), 'utf8');
    assert.match(script, /Read your handoff note/);
  } finally { sb.cleanup(); }
});

test('end to end: open writes a launcher that resumes with a clean environment', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const tool = sb.transcript('tool');
    sb.register(tool.id, tool.file);
    const stub = stubClaude(sb.dir);
    const r = sb.run(['open', '--all', '--launcher', 'print'], { extraEnv: { RERUN_CLAUDE: stub.cmd } });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /Run each line in a new terminal/);
    const rec = JSON.parse(fs.readFileSync(path.join(sb.registry, tool.id + '.json'), 'utf8'));
    assert.ok(rec.reopened >= rec.start);
    // a reopened entry is not offered again until the new process registers
    assert.equal(JSON.parse(sb.run(['list', '--json']).out).candidates.length, 0);

    const launchDir = path.join(sb.claude, 'rerun', 'launch');
    const script = path.join(launchDir, fs.readdirSync(launchDir)[0]);
    const note = path.join(sb.claude, 'rerun', 'notes', tool.id + '.md');
    assert.match(fs.readFileSync(note, 'utf8'), /interrupted while a tool was running/);
    // Pretend to be a shell inside a Claude Code session: the launcher must strip these.
    const env = { ...sb.env, CLAUDE_CODE_CHILD_SESSION: '1', CLAUDECODE: '1' };
    const res = process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/c', script], { env, encoding: 'utf8', cwd: sb.dir })
      : spawnSync('sh', [script], { env, encoding: 'utf8', cwd: sb.dir });
    assert.equal(res.status, 0, res.stderr);
    const log = fs.readFileSync(stub.log, 'utf8');
    assert.match(log, new RegExp(`ARGS=--resume ${tool.id} "?rerun: this session was restored after a crash\\. Read .+${tool.id}\\.md and continue the work\\.`));
    assert.match(log, /CHILD=\[\]/);
    assert.match(log, /CLAUDECODE=\[\]/);
    assert.match(log, /FORCE=\[1\]/);
    const cwd = log.match(/CWD=(.*)/)[1].trim();
    assert.equal(fs.realpathSync(cwd), fs.realpathSync(sb.work));
  } finally { sb.cleanup(); }
});

test('forget archives, hooks prints a settings snippet, help exits 0', () => {
  const sb = sandbox();
  try {
    sb.markInstalledLongAgo();
    const w = sb.transcript('waiting');
    sb.register(w.id, w.file);
    assert.match(sb.run(['forget', w.id]).out, /forgotten/);
    const again = sb.run(['forget', w.id]);
    assert.equal(again.code, 1);
    assert.match(again.out, /not in the registry/);
    assert.ok(fs.existsSync(path.join(sb.claude, 'rerun', 'archive', w.id + '.json')));
    const h = sb.run(['hooks']).out;
    const json = JSON.parse(h.slice(h.indexOf('{'), h.lastIndexOf('}') + 1));
    assert.match(json.hooks.SessionStart[0].hooks[0].command, /rerun\.mjs" hook-start$/);
    assert.equal(sb.run(['help']).code, 0);
    assert.equal(sb.run(['nope']).code, 1);
  } finally { sb.cleanup(); }
});
