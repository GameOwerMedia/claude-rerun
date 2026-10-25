// Paths and settings. Everything is resolved from environment variables at call time, so tests and
// users can point rerun at any Claude Code config directory and any registry location.
import os from 'node:os';
import path from 'node:path';

export function claudeDir(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
}

export function paths(env = process.env) {
  const claude = claudeDir(env);
  const home = env.RERUN_HOME ? path.resolve(env.RERUN_HOME) : path.join(claude, 'rerun');
  return {
    claude,
    home,
    registry: path.join(home, 'registry'),
    archive: path.join(home, 'archive'),
    notes: path.join(home, 'notes'),
    launch: path.join(home, 'launch'),
    log: path.join(home, 'rerun.log'),
    installedAt: path.join(home, 'installed-at'),
    // Written by Claude Code itself (not by rerun): live session records and per-project transcripts.
    sessions: path.join(claude, 'sessions'),
    projects: path.join(claude, 'projects'),
  };
}

export function settings(env = process.env) {
  return {
    launcher: env.RERUN_LAUNCHER || 'auto',
    claudeCmd: env.RERUN_CLAUDE || 'claude',
    tmuxSession: env.RERUN_TMUX_SESSION || 'rerun',
    tmuxSocket: env.RERUN_TMUX_SOCKET || '',
    keepShell: env.RERUN_KEEP_SHELL !== '0',
    entrypoints: (env.RERUN_ENTRYPOINTS || 'cli').split(',').map(s => s.trim()).filter(Boolean),
  };
}

export const BOOT = Date.now() - os.uptime() * 1000;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Variables Claude Code sets for its child processes. A `claude` started with them inherited treats itself
// as a sub-session; with CLAUDE_CODE_CHILD_SESSION set it turns transcript saving off ("Transcript saving
// is off"), so the resumed tab would silently lose its history. Every launcher removes them.
export const INHERITED_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_INVOKED_SKILLS',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_BRIDGE_SESSION_ID',
  'CLAUDE_PID',
];
// Not cleared on purpose: user preferences such as CLAUDE_EFFORT or CLAUDE_CONFIG_DIR.

export function cleanEnv(env = process.env) {
  const out = { ...env };
  for (const k of INHERITED_VARS) delete out[k];
  out.CLAUDE_CODE_FORCE_SESSION_PERSISTENCE = '1';
  return out;
}
