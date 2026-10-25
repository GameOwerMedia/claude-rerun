// Test sandbox: a fake Claude Code config directory with transcripts and a registry, so tests never read
// or write the real one under the user's home.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(ROOT, 'skills', 'rerun', 'scripts', 'rerun.mjs');
export const BOOT = Date.now() - os.uptime() * 1000;

const encode = cwd => cwd.replace(/[^A-Za-z0-9]/g, '-');

export function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-test-'));
  const claude = path.join(dir, 'claude-config');
  const home = path.join(dir, 'home');
  const work = path.join(dir, 'work', 'acme-shop');
  for (const d of [claude, home, work]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(CLAUDE|RERUN_|TMUX)/i.test(k)) delete env[k];
  // The process list is injected (empty by default): fast, and independent of what runs on the test machine.
  const procFile = path.join(dir, 'processes.json');
  fs.writeFileSync(procFile, '[]');
  Object.assign(env, { CLAUDE_CONFIG_DIR: claude, HOME: home, USERPROFILE: home, RERUN_PROCESSES_FILE: procFile });
  const sb = {
    dir, claude, home, work, env,
    registry: path.join(claude, 'rerun', 'registry'),
    processes(list) { fs.writeFileSync(procFile, JSON.stringify(list)); },
    run(args, { input = '', extraEnv = {} } = {}) {
      const r = spawnSync(process.execPath, [CLI, ...args], { input, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 120000 });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    // Writes a transcript for `kind` and returns its id.
    transcript(kind, { cwd = work, mtime, title = `acme-shop ${kind}`, prompt = 'Add a checkout page to acme-shop', file: written = 'config.json' } = {}) {
      const id = randomUUID();
      const proj = path.join(claude, 'projects', encode(cwd));
      fs.mkdirSync(proj, { recursive: true });
      const t = n => new Date(Date.now() - 600e3 + n * 1000).toISOString();
      const base = { sessionId: id, cwd, entrypoint: 'cli' };
      const lines = [
        { ...base, type: 'user', timestamp: t(1), message: { role: 'user', content: prompt } },
        { type: 'ai-title', aiTitle: title, sessionId: id },
      ];
      if (kind === 'tool') {
        lines.push({ ...base, type: 'assistant', timestamp: t(2), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Write', input: { file_path: path.join(cwd, written), content: '{' } }] } });
      } else if (kind === 'waiting') {
        lines.push({ ...base, type: 'assistant', timestamp: t(2), message: { role: 'assistant', content: [{ type: 'text', text: 'Done. Shall I add tests?' }] } });
      } else if (kind === 'reply') {
        lines.push({ ...base, type: 'assistant', timestamp: t(2), message: { role: 'assistant', content: [{ type: 'text', text: 'Started.' }] } });
        lines.push({ ...base, type: 'user', timestamp: t(3), message: { role: 'user', content: 'Now the payment form' } });
      } else if (kind === 'headless') {
        lines.forEach(l => { if (l.entrypoint) l.entrypoint = 'sdk-cli'; });
      }
      const file = path.join(proj, id + '.jsonl');
      fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
      if (mtime) fs.utimesSync(file, mtime / 1000, mtime / 1000);
      return { id, file };
    },
    // Registry entry for a session that was running before the last boot (so it is certainly dead now).
    register(id, transcript, extra = {}) {
      fs.mkdirSync(sb.registry, { recursive: true });
      const start = BOOT - 3600e3;
      fs.writeFileSync(path.join(sb.registry, id + '.json'), JSON.stringify({ id, cwd: work, transcript, pid: 999999, start, source: 'startup', firstStart: start, ...extra }));
    },
    markInstalledLongAgo() {
      fs.mkdirSync(path.join(claude, 'rerun'), { recursive: true });
      fs.writeFileSync(path.join(claude, 'rerun', 'installed-at'), '1');
    },
    cleanup() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return sb;
}

// A fake `claude` that records its arguments and the variables rerun must clear or set.
export function stubClaude(dir) {
  const log = path.join(dir, 'stub-claude.log');
  if (process.platform === 'win32') {
    const p = path.join(dir, 'stub-claude.cmd');
    fs.writeFileSync(p, [
      '@echo off',
      `>"${log}" echo ARGS=%*`,
      `>>"${log}" echo CWD=%CD%`,
      `>>"${log}" echo CHILD=[%CLAUDE_CODE_CHILD_SESSION%]`,
      `>>"${log}" echo CLAUDECODE=[%CLAUDECODE%]`,
      `>>"${log}" echo FORCE=[%CLAUDE_CODE_FORCE_SESSION_PERSISTENCE%]`,
    ].join('\r\n') + '\r\n');
    return { cmd: p, log };
  }
  const p = path.join(dir, 'stub-claude');
  fs.writeFileSync(p, [
    '#!/bin/sh',
    // STUB_LOG gives each of several sessions started at once its own log (they run concurrently).
    `log=\${STUB_LOG:-'${log}'}`,
    `{ echo "ARGS=$*"; echo "CWD=$(pwd)"; echo "CHILD=[\${CLAUDE_CODE_CHILD_SESSION:-}]"; echo "CLAUDECODE=[\${CLAUDECODE:-}]"; echo "FORCE=[\${CLAUDE_CODE_FORCE_SESSION_PERSISTENCE:-}]"; } > "$log"`,
  ].join('\n') + '\n', { mode: 0o755 });
  return { cmd: p, log };
}
