#!/usr/bin/env node
// rerun: a registry of open Claude Code sessions, and a way to bring them back after a crash.
//
// Hooks: SessionStart -> `rerun.mjs hook-start`, SessionEnd -> `rerun.mjs hook-end` (Claude Code passes JSON on stdin).
// A session closed cleanly (/exit, Ctrl+C, Ctrl+D, closing the tab) leaves the registry. An entry whose process is
// gone was not closed cleanly (power loss, hard reset, killed process, out of memory) and can be resumed.
//
// Commands:
//   list   [--json] [--days N] [--window H] [--scan]       sessions to resume, with state and file report
//   open   <id ...> | --all [--no-continue] [--launcher L] [--dry-run [--verbose]] [--no-wait]
//   note   <id ...>                                          print the continue note open would give (read-only)
//   seed                                                     register the sessions running right now
//   prune                                                    archive stale entries (no transcript, too old)
//   forget <id ...>                                          archive entries so they are not offered again
// list, note and open --dry-run are read-only; only open, seed, prune, forget and the hooks write.
//   hooks                                                    print the settings.json hook snippet (manual install)
//
// No model is involved: the script only reads files, the process list and git.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths as resolvePaths, settings as resolveSettings, BOOT, UUID, cleanEnv } from './lib/config.mjs';
import { analyse, checkFile, resumeDir, findTranscript, STATES } from './lib/transcript.mjs';
import { claudeProcesses, resumedId, isHeadless } from './lib/processes.mjs';
import { buildPlan, detectLauncher, formatStep, runPlan, LAUNCHERS } from './lib/launchers.mjs';

const P = resolvePaths();
const S = resolveSettings();
const VERSION = '0.1.0';

const [cmd, ...argv] = process.argv.slice(2);
const flag = n => argv.includes(n);
const option = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const ids = argv.filter(a => UUID.test(a)).map(a => a.toLowerCase());

function log(line) {
  try { fs.mkdirSync(P.home, { recursive: true }); fs.appendFileSync(P.log, `${new Date().toISOString()} ${line}\n`); } catch { /* logging is best effort */ }
}
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function stdinJson() { try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; } }
function when(ms) {
  if (!ms) return '?';
  const d = new Date(ms), z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}`;
}
const freeRamGb = () => Math.round(os.freemem() / 2 ** 30 * 10) / 10;
const fwd = p => p.replace(/\\/g, '/');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ---------- hooks: must be fast and print nothing (SessionStart stdout is added to the model's context) ----------

if (cmd === 'hook-start' || cmd === 'start') {
  const h = stdinJson();
  const id = h.session_id;
  const entry = process.env.CLAUDE_CODE_ENTRYPOINT || '';
  if (!id) process.exit(0);
  if (!S.entrypoints.includes(entry)) { log(`skip ${id} entrypoint=${entry || 'none'}`); process.exit(0); }
  try {
    fs.mkdirSync(P.registry, { recursive: true });
    if (!fs.existsSync(P.installedAt)) fs.writeFileSync(P.installedAt, String(Date.now()));
    const file = path.join(P.registry, id + '.json');
    const old = readJson(file) || {};
    const rec = {
      ...old, id, cwd: h.cwd, transcript: h.transcript_path,
      pid: Number(process.env.CLAUDE_PID) || null, start: Date.now(), source: h.source || null,
      firstStart: old.firstStart || Date.now(),
    };
    delete rec.reopened;
    fs.writeFileSync(file, JSON.stringify(rec, null, 1));
    log(`start ${id} pid=${rec.pid} source=${h.source} cwd=${h.cwd}`);
  } catch (e) { log(`error start ${id}: ${e.message}`); }
  process.exit(0);
}

if (cmd === 'hook-end' || cmd === 'end') {
  const h = stdinJson();
  if (h.session_id) {
    try { fs.unlinkSync(path.join(P.registry, h.session_id + '.json')); } catch { /* not registered */ }
    log(`end ${h.session_id} reason=${h.reason}`);
  }
  process.exit(0);
}

// ---------- shared ----------

function registry() {
  try { return fs.readdirSync(P.registry).filter(f => f.endsWith('.json')).map(f => readJson(path.join(P.registry, f))).filter(r => r?.id); }
  catch { return []; }
}

// Claude Code's own record of live sessions (<config>/sessions/<pid>.json). Undocumented; used when present.
function liveRecords() {
  try { return fs.readdirSync(P.sessions).filter(f => f.endsWith('.json')).map(f => readJson(path.join(P.sessions, f))).filter(Boolean); }
  catch { return []; }
}

// A session is alive when a process runs `--resume <id>`, when Claude Code recorded it after the last boot under a
// running pid, or when our entry's pid belongs to a running Claude process started after the last boot.
function liveSessions() {
  const procs = claudeProcesses();
  const pids = new Set(procs.map(p => p.pid));
  const live = new Set();
  for (const p of procs) { const id = resumedId(p.cmd); if (id) live.add(id); }
  for (const s of liveRecords()) if (s.sessionId && s.startedAt > BOOT && pids.has(s.pid)) live.add(s.sessionId);
  for (const e of registry()) if (e.start > BOOT && pids.has(e.pid)) live.add(e.id);
  if (process.env.CLAUDE_CODE_SESSION_ID) live.add(process.env.CLAUDE_CODE_SESSION_ID.toLowerCase());
  return { live, procs };
}

const repoCache = new Map();
function repoOf(file) {
  const dir = path.dirname(file);
  if (repoCache.has(dir)) return repoCache.get(dir);
  let r = null;
  const git = (args, t = 15000) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], timeout: t });
  try {
    const top = git(['-C', dir, 'rev-parse', '--show-toplevel']).trim();
    if (!repoCache.has('#' + top)) {
      const branch = git(['-C', top, 'branch', '--show-current']).trim();
      const changes = git(['--no-optional-locks', '-C', top, 'status', '--porcelain'], 60000).split('\n').filter(Boolean).length;
      repoCache.set('#' + top, { top, branch, changes });
    }
    r = repoCache.get('#' + top);
  } catch { /* not in a repo or git missing */ }
  repoCache.set(dir, r);
  return r;
}

function archive(id, why) {
  try {
    fs.mkdirSync(P.archive, { recursive: true });
    fs.renameSync(path.join(P.registry, id + '.json'), path.join(P.archive, id + '.json'));
    log(`archive ${id}: ${why}`);
  } catch { /* already gone */ }
}

const installedAt = () => { try { return Number(fs.readFileSync(P.installedAt, 'utf8')) || 0; } catch { return 0; } };

function withFileReport(c) {
  c.fileStates = c.files.map(f => ({ file: f, state: checkFile(f) }));
  const repos = new Map();
  for (const f of c.files) { const r = repoOf(f); if (r) repos.set(r.top, r); }
  c.repos = [...repos.values()];
  return c;
}

// Read-only: entries without a transcript or older than --days are returned as `stale`, never moved.
// Only `prune` and `forget` change the registry.
function candidates() {
  const days = Number(option('--days', 3));
  const windowH = Number(option('--window', 3));
  const { live, procs } = liveSessions();
  const out = [];
  const stale = [];
  const seen = new Set();

  // 1. the hook registry
  for (const e of registry()) {
    if (live.has(e.id)) continue;
    if (e.reopened && e.reopened > e.start) continue; // reopened by rerun, waiting for the new process to register
    const tr = e.transcript && fs.existsSync(e.transcript) ? e.transcript : findTranscript(P.projects, e.id);
    if (!tr) { stale.push({ id: e.id, why: 'no transcript' }); continue; }
    const a = analyse(tr);
    if (Date.now() - Math.max(a.lastTs, e.start) > days * 864e5) { stale.push({ id: e.id, why: `older than ${days} days` }); continue; }
    seen.add(e.id);
    out.push({
      id: e.id, origin: 'registry', transcript: tr, cwd: resumeDir(tr, [e.cwd, ...a.cwds].filter(Boolean), os.homedir()),
      event: e.start < BOOT ? 'machine restarted (power loss or hard reset)' : 'process died without a reboot',
      ...a,
    });
  }

  // 2. transcript heuristic, only while the registry does not yet cover the last boot (or with --scan)
  if (installedAt() > BOOT || flag('--scan')) {
    const from = BOOT - windowH * 3600e3;
    let dirs = [];
    try { dirs = fs.readdirSync(P.projects); } catch { /* none */ }
    for (const d of dirs) {
      let files = [];
      try { files = fs.readdirSync(path.join(P.projects, d)).filter(f => f.endsWith('.jsonl')); } catch { continue; }
      for (const f of files) {
        const p = path.join(P.projects, d, f);
        const id = f.slice(0, -6).toLowerCase();
        if (!UUID.test(id) || seen.has(id) || live.has(id)) continue;
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (st.mtimeMs < from || st.mtimeMs > BOOT) continue;
        const a = analyse(p);
        if (a.entrypoint && !S.entrypoints.includes(a.entrypoint)) continue;
        if (!a.hadPrompt) continue;
        out.push({ id, origin: 'heuristic', transcript: p, cwd: resumeDir(p, a.cwds, os.homedir()), event: 'transcript stopped shortly before the last boot', ...a });
      }
    }
  }

  out.forEach(withFileReport);
  out.sort((a, b) => b.lastTs - a.lastTs);
  return { list: out, stale, live, procs };
}

// ---------- list ----------

if (cmd === 'list') {
  const { list, stale, live } = candidates();
  if (flag('--json')) {
    console.log(JSON.stringify({ version: VERSION, boot: BOOT, home: P.home, live: [...live], candidates: list, stale }, null, 1));
    process.exit(0);
  }
  console.log(`Machine started ${when(BOOT)}   free RAM ${freeRamGb()} of ${Math.round(os.totalmem() / 2 ** 30)} GB   running sessions ${live.size}`);
  if (installedAt() > BOOT) console.log('The registry was installed after the last boot, so candidates also come from the transcript heuristic.');
  // Running sessions that Claude Code did not record: usually a sub-session (inherited marker) with transcript saving off.
  if (fs.existsSync(P.sessions)) {
    const recorded = new Set(liveRecords().map(s => s.pid));
    const unsaved = registry().filter(e => e.start > BOOT && live.has(e.id) && e.pid && !recorded.has(e.pid));
    if (unsaved.length) {
      console.log(`\nWARNING: ${unsaved.length} running session(s) may not be saving their transcript ("Transcript saving is off"):`);
      for (const e of unsaved) console.log(`  ${e.id}  pid ${e.pid}`);
      console.log('  Fix: ask the session for a handoff note (see SKILL.md), /exit it, then `rerun.mjs open <id>`.');
    }
  }
  if (stale.length) console.log(`\n${plural(stale.length, 'stale registry entry', 'stale registry entries')} hidden (no transcript, or older than ${option('--days', 3)} days). Archive with: rerun.mjs prune`);
  if (!list.length) { console.log('\nNothing to resume: every registered session is running or was closed cleanly.'); process.exit(0); }
  console.log(`\nTo resume: ${list.length}\n`);
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  for (const c of list) {
    console.log(`* ${c.title}`);
    console.log(`  id ${c.id}`);
    console.log(`  last active ${when(c.lastTs)} · transcript ${Math.max(1, Math.round(c.size / 1e6))} MB · ${c.event} (${c.origin})`);
    console.log(`  directory ${c.cwd}`);
    console.log(`  state: ${STATES[c.state]}`);
    if (c.openTool) console.log(`  unfinished tool call: ${cut(c.openTool, 80)}`);
    if (c.lastPrompt) console.log(`  last prompt: ${cut(c.lastPrompt, 80)}`);
    for (const r of c.repos) console.log(`  repo ${r.top} (${r.branch || 'detached HEAD'}): ${r.changes} uncommitted change(s)`);
    const bad = c.fileStates.filter(f => f.state !== 'ok');
    if (c.fileStates.length) console.log(`  files written in the last hour: ${c.fileStates.length}, ${bad.length ? 'PROBLEMS:' : 'all intact'}`);
    for (const f of bad) console.log(`    ${f.state}: ${f.file}`);
    console.log('');
  }
  process.exit(0);
}

// ---------- open ----------

function wrap(text, width = 88) {
  const out = [];
  let line = '';
  for (const w of text.split(' ')) {
    if (line && line.length + 1 + w.length > width) { out.push(line); line = w; } else line = line ? `${line} ${w}` : w;
  }
  if (line) out.push(line);
  return out;
}

function continueNote(c) {
  const bad = c.fileStates.filter(f => f.state !== 'ok');
  const n = bad.length ? 1 : 0;
  return [
    '# rerun: resuming after an unclean shutdown', '',
    ...wrap(`This session ("${c.title}") was cut off: ${c.event}. Last activity ${when(c.lastTs)}; the machine started ${when(BOOT)}. State when it stopped: **${STATES[c.state]}**.`),
    ...(c.openTool ? ['', ...wrap('A tool call had no result. It may or may not have run: check its effect before repeating it.'), '', '```', c.openTool, '```'] : []),
    '', '## Files written in the last hour',
    ...(c.fileStates.length ? c.fileStates.map(f => `- ${f.state}: \`${f.file}\``) : ['- none']),
    '', '## Repositories',
    ...(c.repos.length ? c.repos.map(r => `- \`${r.top}\` (${r.branch || 'detached HEAD'}): ${r.changes} uncommitted change(s)`) : ['- none']),
    '', '## Next',
    ...(bad.length ? wrap('1. Repair the empty or damaged files first (git, a backup, or the content from this conversation).') : []),
    ...wrap(`${n + 1}. Check whether the last step completed, then tell the user in two or three sentences where the work stopped.`),
    ...wrap(`${n + 2}. Continue. Servers, watchers and background jobs started earlier in this session are not running any more; restart only the ones the task still needs.`),
    '',
  ].join('\n');
}

function choose() {
  const { list, live } = candidates();
  const chosen = ids.length ? list.filter(c => ids.includes(c.id)) : flag('--all') ? list : [];
  // ids outside the candidate list (for example a session that died before the registry existed): open if not running
  for (const id of ids) {
    if (chosen.some(c => c.id === id)) continue;
    if (live.has(id)) { console.log(`${id} is already running, skipping.`); continue; }
    const tr = findTranscript(P.projects, id);
    if (!tr) { console.log(`${id}: no transcript found, skipping.`); continue; }
    const a = analyse(tr);
    chosen.push(withFileReport({ id, origin: 'manual', transcript: tr, cwd: resumeDir(tr, a.cwds, os.homedir()), event: 'chosen by hand', ...a }));
  }
  return { list, live, chosen };
}

// note <id ...>: print the continue note that `open` would give each session (read-only).
if (cmd === 'note') {
  if (!ids.length) { console.log('Usage: rerun.mjs note <session-id> ...'); process.exit(1); }
  const { chosen } = choose();
  for (const c of chosen) {
    const handoff = path.join(P.notes, `${c.id}-handoff.md`);
    if (fs.existsSync(handoff)) console.log(`(${c.id} will get its handoff note ${handoff})`);
    else if (!c.state.startsWith('interrupted')) console.log(`(${c.id} ${STATES[c.state]}: it opens without a note)`);
    else process.stdout.write(continueNote(c));
  }
  process.exit(chosen.length ? 0 : 1);
}

if (cmd === 'open') {
  const dry = flag('--dry-run');
  const noContinue = flag('--no-continue');
  const { list, chosen } = choose();
  if (!chosen.length) { console.log(list.length ? 'Name session ids or pass --all.' : 'Nothing to resume.'); process.exit(list.length && !ids.length ? 1 : 0); }

  let launcher = option('--launcher', S.launcher);
  if (launcher === 'auto') launcher = detectLauncher();
  if (!LAUNCHERS.includes(launcher)) { console.log(`Unknown launcher "${launcher}". Use one of: auto, ${LAUNCHERS.join(', ')}.`); process.exit(2); }

  const notes = []; // { path, content } or { path, renameFrom }
  const items = chosen.map(c => {
    let prompt = null;
    // A handoff note the session wrote itself before /exit (for example because it was not saving its transcript).
    const handoff = path.join(P.notes, `${c.id}-handoff.md`);
    if (fs.existsSync(handoff)) {
      const used = path.join(P.notes, `${c.id}-handoff-${Date.now()}.md`);
      notes.push({ path: used, renameFrom: handoff });
      prompt = `rerun: this session was restored. Read your handoff note ${fwd(used)} and continue the work.`;
      c.handoff = true;
    } else if (c.state.startsWith('interrupted') && !noContinue) {
      const note = path.join(P.notes, `${c.id}.md`);
      notes.push({ path: note, content: continueNote(c) });
      prompt = `rerun: this session was restored after a crash. Read ${fwd(note)} and continue the work.`;
      c.continued = true;
    }
    return { id: c.id, cwd: c.cwd, title: c.title, prompt };
  });

  let tmuxHasSession = false;
  if (launcher === 'tmux' && !(process.env.TMUX && !S.tmuxSocket)) {
    try {
      execFileSync('tmux', [...(S.tmuxSocket ? ['-L', S.tmuxSocket] : []), 'has-session', '-t', S.tmuxSession], { stdio: 'ignore', timeout: 10000 });
      tmuxHasSession = true;
    } catch { /* no such session or no server */ }
  }
  const plan = buildPlan(items, {
    launcher, launchDir: P.launch, platform: process.platform, claudeCmd: S.claudeCmd, keepShell: S.keepShell,
    tmuxSession: S.tmuxSession, tmuxSocket: S.tmuxSocket, tmuxHasSession, insideTmux: !!process.env.TMUX,
  });

  if (dry) {
    console.log(`Dry run (launcher: ${launcher}): nothing is written, started or changed.\n`);
    console.log('Sessions:');
    for (const c of chosen) console.log(`  ${c.title} (${c.id.slice(0, 8)}) in ${c.cwd}${c.handoff ? ', with its handoff note' : c.continued ? ', with a continue note' : ''}`);
    console.log('Would write:');
    for (const n of notes) console.log(`  ${n.renameFrom ? 'rename' : 'note  '} ${n.path}`);
    for (const s of plan.scripts) console.log(`  script ${s.path}`);
    console.log(plan.steps.length ? 'Would run:' : 'Would print:');
    for (const st of plan.steps) console.log(`  ${formatStep(st)}`);
    for (const n of plan.notes) console.log(`  ${n}`);
    if (flag('--verbose')) {
      for (const n of notes) if (n.content) console.log(`\n--- ${n.path}\n${n.content}`);
      for (const s of plan.scripts) console.log(`\n--- ${s.path}\n${s.content.replace(/\r\n/g, '\n')}`);
    } else console.log('\nAdd --verbose to print the notes and scripts.');
    process.exit(0);
  }

  fs.mkdirSync(P.notes, { recursive: true });
  fs.mkdirSync(P.launch, { recursive: true });
  for (const n of notes) n.renameFrom ? fs.renameSync(n.renameFrom, n.path) : fs.writeFileSync(n.path, n.content);
  for (const s of plan.scripts) fs.writeFileSync(s.path, s.content, { mode: 0o755 });

  for (const st of plan.steps) log(`launch ${formatStep(st)}`);
  for (const r of runPlan(plan, { env: cleanEnv() })) {
    if (!r.ok) { console.log(`Could not run ${r.step.file}: ${r.error}`); process.exitCode = 1; }
    else if (r.fallback) log(`fallback ${formatStep(r.step.fallback)}`);
  }
  const t0 = Date.now();
  for (const c of chosen) {
    const file = path.join(P.registry, c.id + '.json');
    const e = readJson(file);
    if (e) fs.writeFileSync(file, JSON.stringify({ ...e, reopened: t0 }, null, 1));
    log(`open ${c.id} (${c.title}) in ${c.cwd} via ${launcher}`);
  }
  for (const n of plan.notes) console.log(n);

  if (launcher === 'print' || flag('--no-wait')) {
    if (launcher !== 'print') console.log(`Started ${chosen.length} session(s) via ${launcher}; not waiting for them (--no-wait).`);
    process.exit(process.exitCode || 0);
  }

  // Verify: the process started (up to 40 s) and Claude Code recorded the session (up to 60 s).
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const started = new Set(), ready = new Set();
  const hasRecords = fs.existsSync(P.sessions);
  for (let t = 0; t < 60 && ready.size < chosen.length; t += 3) {
    sleep(3000);
    for (const p of claudeProcesses({ fresh: true })) { const id = resumedId(p.cmd); if (id && !isHeadless(p.cmd)) started.add(id); }
    for (const s of liveRecords()) if (s.sessionId && s.startedAt > t0 - 5000) ready.add(s.sessionId);
    if (!hasRecords && started.size >= chosen.length) break;
    if (t >= 40 && started.size < chosen.length) break;
  }
  console.log(`Opened ${chosen.length} session(s) via ${launcher}. Free RAM: ${freeRamGb()} GB.\n`);
  for (const c of chosen) {
    const st = ready.has(c.id) ? 'ready, saving its transcript'
      : started.has(c.id) ? (hasRecords ? 'process running, not yet recorded by Claude Code: look at the tab (a prompt at startup or a long load)' : 'process running')
        : 'DID NOT START: check the tab for an error';
    console.log(`- ${c.title} (${c.id.slice(0, 8)}): ${st}${c.handoff ? ', got its handoff note' : c.continued ? ', told to continue' : ''}`);
  }
  process.exit(process.exitCode || 0);
}

// ---------- seed ----------

if (cmd === 'seed') {
  fs.mkdirSync(P.registry, { recursive: true });
  if (!fs.existsSync(P.installedAt)) fs.writeFileSync(P.installedAt, String(Date.now()));
  const procs = claudeProcesses();
  const known = new Map();
  for (const s of liveRecords()) {
    if (s.sessionId && (s.kind === 'interactive' || !s.kind) && procs.some(p => p.pid === s.pid)) known.set(s.sessionId, { pid: s.pid, cwd: s.cwd });
  }
  for (const p of procs) {
    const id = resumedId(p.cmd);
    if (id && !isHeadless(p.cmd) && !known.has(id)) known.set(id, { pid: p.pid, cwd: null });
  }
  let n = 0;
  for (const [id, s] of known) {
    const tr = findTranscript(P.projects, id);
    if (!tr) continue;
    const file = path.join(P.registry, id + '.json');
    const old = readJson(file) || {};
    const cwd = s.cwd || resumeDir(tr, analyse(tr).cwds, os.homedir());
    fs.writeFileSync(file, JSON.stringify({ ...old, id, cwd, transcript: tr, pid: s.pid, start: Date.now(), source: 'seed', firstStart: old.firstStart || Date.now() }, null, 1));
    log(`seed ${id} pid=${s.pid}`);
    console.log(`registered: ${id} pid=${s.pid} ${cwd}`);
    n++;
  }
  console.log(`Registered running sessions: ${n}.`);
  process.exit(0);
}

// ---------- prune and forget: the only commands that move registry entries ----------

if (cmd === 'prune') {
  const { stale } = candidates();
  for (const s of stale) { archive(s.id, s.why); console.log(`archived: ${s.id} (${s.why})`); }
  console.log(`Archived ${plural(stale.length, 'stale entry', 'stale entries')}.`);
  process.exit(0);
}

if (cmd === 'forget') {
  if (!ids.length) { console.log('Usage: rerun.mjs forget <session-id> ...'); process.exit(1); }
  let missing = 0;
  for (const id of ids) {
    if (!fs.existsSync(path.join(P.registry, id + '.json'))) { console.log(`not in the registry: ${id}`); missing++; continue; }
    archive(id, 'forget');
    console.log(`forgotten: ${id}`);
  }
  process.exit(missing ? 1 : 0);
}

// ---------- hooks (manual install) ----------

if (cmd === 'hooks') {
  const script = fwd(fileURLToPath(import.meta.url));
  const hook = sub => [{ hooks: [{ type: 'command', command: `node "${script}" ${sub}`, timeout: 10 }] }];
  console.log('Add this to the "hooks" object of your Claude Code settings.json (merge with existing hooks):\n');
  console.log(JSON.stringify({ hooks: { SessionStart: hook('hook-start'), SessionEnd: hook('hook-end') } }, null, 2));
  console.log(`\nRegistry: ${P.home} (set RERUN_HOME to change it; set it in the "env" block of settings.json so hooks see it).`);
  process.exit(0);
}

if (cmd === '--version' || cmd === 'version') { console.log(VERSION); process.exit(0); }

console.log(`rerun ${VERSION}: bring Claude Code sessions back after a crash.

Usage:
  rerun.mjs list   [--json] [--days N] [--window H] [--scan]
  rerun.mjs open   <id ...> | --all [--no-continue] [--launcher ${['auto', ...LAUNCHERS].join('|')}] [--dry-run [--verbose]] [--no-wait]
  rerun.mjs note   <id ...>
  rerun.mjs seed
  rerun.mjs prune
  rerun.mjs forget <id ...>
  rerun.mjs hooks
Hooks call: hook-start, hook-end.  Registry: ${P.home}`);
process.exit(cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0);
