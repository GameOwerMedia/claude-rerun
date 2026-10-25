// Listing running Claude Code processes. Read-only: rerun never signals or kills a process.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const RESUME = /--resume[\s="']+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export function resumedId(cmdline) {
  const m = cmdline.match(RESUME);
  return m ? m[1].toLowerCase() : null;
}

// True for the command line of an interactive or headless Claude Code process (native binary or npm CLI).
export function isClaude(cmdline) {
  return /(^|[\\/\s"])claude(\.exe)?("|\s|$)/i.test(cmdline) || /claude-code[\\/](cli|bin)/i.test(cmdline);
}

export function isHeadless(cmdline) {
  return /(\s|^)(-p|--print)(\s|$)/.test(cmdline);
}

let cache = null;

// One scan per run (the Windows query takes a second or two). RERUN_PROCESSES_FILE replaces the scan with a JSON
// array of { pid, cmd } objects; the test suite uses it, and it helps when debugging liveness decisions.
export function claudeProcesses({ fresh = false } = {}) {
  if (cache && !fresh) return cache;
  cache = scan();
  return cache;
}

function scan() {
  if (process.env.RERUN_PROCESSES_FILE) {
    try { return JSON.parse(fs.readFileSync(process.env.RERUN_PROCESSES_FILE, 'utf8')).filter(p => isClaude(p.cmd || '')); } catch { return []; }
  }
  try {
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe' OR Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        encoding: 'utf8', windowsHide: true, timeout: 60000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (!out) return [];
      const j = JSON.parse(out);
      return (Array.isArray(j) ? j : [j])
        .map(x => ({ pid: x.ProcessId, cmd: x.CommandLine || '' }))
        .filter(p => isClaude(p.cmd));
    }
    const out = execFileSync('ps', ['-A', '-o', 'pid=,args='], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
      const i = l.indexOf(' ');
      return { pid: Number(l.slice(0, i)), cmd: l.slice(i + 1) };
    }).filter(p => p.pid && isClaude(p.cmd));
  } catch {
    return [];
  }
}
