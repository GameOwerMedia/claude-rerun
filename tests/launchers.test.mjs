import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildPlan, detectLauncher, cmdScript, shScript, shq, cleanTitle, formatStep, runPlan } from '../skills/rerun/scripts/lib/launchers.mjs';
import { INHERITED_VARS } from '../skills/rerun/scripts/lib/config.mjs';

const ID = randomUUID();
const ID2 = randomUUID();
const items = [
  { id: ID, cwd: '/home/dev/acme shop', title: 'Checkout; "page"', prompt: "Read /tmp/n.md and continue. It's 100%" },
  { id: ID2, cwd: '/home/dev/my-app', title: 'Second', prompt: null },
];
const opts = { launchDir: '/state/launch', claudeCmd: 'claude', tmuxSession: 'rerun' };

test('sh script clears inherited variables, forces persistence, quotes safely', () => {
  const s = shScript(items[0], opts);
  assert.match(s, /^#!\/bin\/sh\n/);
  assert.ok(s.includes(`cd '/home/dev/acme shop' || exit 1`));
  for (const v of INHERITED_VARS) assert.ok(s.includes(v), v);
  assert.ok(s.includes('export CLAUDE_CODE_FORCE_SESSION_PERSISTENCE'));
  assert.ok(s.includes(`'claude' --resume '${ID}' 'Read /tmp/n.md and continue. It'\\''s 100%'`));
  assert.ok(s.trimEnd().endsWith('exec "${SHELL:-/bin/sh}"'));
  assert.ok(!shScript(items[0], { ...opts, keepShell: false }).includes('exec'));
});

test('cmd script uses CRLF and escapes percent signs', () => {
  const s = cmdScript({ ...items[0], cwd: 'E:\\work\\acme shop' }, opts);
  assert.ok(s.includes('\r\n'));
  assert.ok(!/[^\r]\n/.test(s));
  assert.ok(s.includes('set "CLAUDE_CODE_CHILD_SESSION="'));
  assert.ok(s.includes('set "CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1"'));
  assert.ok(s.includes('cd /d "E:\\work\\acme shop"'));
  assert.ok(s.includes(`call claude --resume ${ID} "Read /tmp/n.md and continue. It's 100%%"`));
});

test('titles are sanitised for terminal argument parsers', () => {
  assert.equal(cleanTitle('Checkout; "page"'), 'Checkout page');
  assert.equal(cleanTitle(''), 'claude');
  assert.equal(cleanTitle('x'.repeat(80)).length, 40);
  assert.equal(shq("a'b"), `'a'\\''b'`);
});

test('Windows Terminal: one new window, one tab per session', () => {
  const p = buildPlan(items, { ...opts, launcher: 'wt', launchDir: 'E:\\state\\launch' });
  assert.equal(p.steps.length, 1);
  const { file, args } = p.steps[0];
  assert.equal(file, 'wt.exe');
  assert.deepEqual(args.slice(0, 2), ['-w', 'new']);
  assert.equal(args.filter(a => a === 'new-tab').length, 2);
  assert.equal(args.filter(a => a === ';').length, 1);
  assert.ok(args.includes(path.join('E:\\state\\launch', `${ID}.cmd`)));
  assert.ok(args.includes('/k'));
  assert.ok(p.scripts.every(s => s.path.endsWith('.cmd')));
});

test('cmd fallback: one console window per session, verbatim arguments', () => {
  const p = buildPlan(items, { ...opts, launcher: 'cmd', launchDir: 'E:\\state' });
  assert.equal(p.steps.length, 2);
  assert.ok(p.steps[0].verbatim);
  assert.match(p.steps[0].args[0], /^\/c start "Checkout page" \/D "\/home\/dev\/acme shop" cmd \/k ".+\.cmd"$/);
});

test('tmux: creates a detached session, then windows; honours a socket', () => {
  const p = buildPlan(items, { ...opts, launcher: 'tmux', tmuxSocket: 'test-sock' });
  assert.deepEqual(p.steps.map(s => s.args.slice(0, 3)), [['-L', 'test-sock', 'new-session'], ['-L', 'test-sock', 'new-window']]);
  assert.ok(p.steps[0].args.includes('-d'));
  assert.equal(p.steps[0].args.at(-1), `sh ${shq(path.join('/state/launch', `${ID}.sh`))}`);
  assert.ok(p.notes[0].includes('tmux -L test-sock attach -t rerun'));
  const existing = buildPlan(items, { ...opts, launcher: 'tmux', tmuxHasSession: true });
  assert.ok(existing.steps.every(s => s.args[0] === 'new-window' && s.args.includes('rerun:')));
  const inside = buildPlan(items, { ...opts, launcher: 'tmux', insideTmux: true });
  assert.ok(inside.steps.every(s => s.args[0] === 'new-window' && !s.args.includes('-t')));
  assert.equal(inside.notes.length, 0);
});

test('gnome-terminal, Terminal.app and iTerm plans', () => {
  const g = buildPlan(items, { ...opts, launcher: 'gnome' });
  assert.equal(g.steps[0].args[0], '--window');
  assert.equal(g.steps[1].args[0], '--tab');
  assert.ok(g.steps[0].args.includes('--working-directory=/home/dev/acme shop'));
  const t = buildPlan(items, { ...opts, launcher: 'terminal' });
  assert.equal(t.steps[0].file, 'osascript');
  assert.equal(t.steps[0].args.filter(a => a.startsWith('do script')).length, 2);
  assert.ok(!t.scripts[0].content.includes('exec "${SHELL'));
  const i = buildPlan(items, { ...opts, launcher: 'iterm' });
  assert.ok(i.steps[0].args.includes('set t to (create tab with default profile)'));
});

test('print launcher only describes the commands', () => {
  const p = buildPlan(items, { ...opts, launcher: 'print' });
  assert.equal(p.steps.length, 0);
  assert.equal(p.notes.length, 3);
});

test('unknown launcher is rejected', () => {
  assert.throws(() => buildPlan(items, { ...opts, launcher: 'konsole' }), /unknown launcher/);
});

test('auto-detection', () => {
  const has = list => n => list.includes(n);
  assert.equal(detectLauncher({ env: { TMUX: '/tmp/x' }, platform: 'linux', has: has(['tmux']) }), 'tmux');
  assert.equal(detectLauncher({ env: {}, platform: 'win32', has: has(['wt.exe']) }), 'wt');
  assert.equal(detectLauncher({ env: {}, platform: 'win32', has: has([]) }), 'cmd');
  assert.equal(detectLauncher({ env: { TERM_PROGRAM: 'iTerm.app' }, platform: 'darwin', has: has([]) }), 'iterm');
  assert.equal(detectLauncher({ env: {}, platform: 'darwin', has: has([]) }), 'terminal');
  assert.equal(detectLauncher({ env: { DISPLAY: ':0' }, platform: 'linux', has: has(['gnome-terminal', 'tmux']) }), 'gnome');
  assert.equal(detectLauncher({ env: {}, platform: 'linux', has: has(['gnome-terminal', 'tmux']) }), 'tmux');
  assert.equal(detectLauncher({ env: {}, platform: 'linux', has: has([]) }), 'print');
});

test('formatStep quotes arguments with spaces', () => {
  assert.equal(formatStep({ file: 'tmux', args: ['new-window', '-c', '/a b'] }), 'tmux new-window -c "/a b"');
});

test('wt: a directory containing ";" is not passed to wt (the script changes directory itself)', () => {
  const p = buildPlan([{ ...items[1], cwd: '/home/dev/a;b' }], { ...opts, launcher: 'wt' });
  assert.ok(!p.steps[0].args.includes('-d'));
  assert.ok(!p.steps[0].args.includes('/home/dev/a;b'));
  assert.ok(p.scripts[0].content.includes('cd /d "/home/dev/a;b"'));
});

test('runPlan runs steps one after another and waits for each', () => {
  const p = buildPlan(items, { ...opts, launcher: 'tmux' });
  const log = [];
  let running = 0;
  const run = (file, args) => {
    running++;
    log.push(`${args[0]} running=${running}`);
    running--;
    // Only the first call succeeds: the second window fails, and so does its fallback.
    return { status: log.length === 1 ? 0 : 1 };
  };
  const res = runPlan(p, { run });
  assert.deepEqual(log, ['new-session running=1', 'new-window running=1', 'new-session running=1']);
  assert.deepEqual(res.map(r => r.ok), [true, false]);
  assert.equal(res[1].error, 'exit code 1');
});

test('tmux: a window added after the session already ended recreates the session', () => {
  const p = buildPlan(items, { ...opts, launcher: 'tmux', tmuxSocket: 'test-sock' });
  assert.equal(p.steps[0].fallback, undefined);
  assert.deepEqual(p.steps[1].fallback.args.slice(0, 6), ['-L', 'test-sock', 'new-session', '-d', '-s', 'rerun']);
  assert.equal(p.steps[1].fallback.args.at(-1), p.steps[1].args.at(-1));
  const calls = [];
  // The first window's command exited at once and took the session with it: new-window finds no server.
  const res = runPlan(p, { run: (file, args) => { calls.push(args[2]); return { status: args[2] === 'new-window' ? 1 : 0 }; } });
  assert.deepEqual(calls, ['new-session', 'new-window', 'new-session']);
  assert.deepEqual(res.map(r => [r.ok, !!r.fallback]), [[true, false], [true, true]]);
  const inside = buildPlan(items, { ...opts, launcher: 'tmux', insideTmux: true });
  assert.ok(inside.steps.every(s => !s.fallback), 'inside tmux the current session cannot be recreated');
});
