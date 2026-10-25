// Reading Claude Code transcripts (~/.claude/projects/<project>/<session-id>.jsonl) and working out
// where a session stopped. Transcripts can be hundreds of MB, so only the head and the tail are read.
import fs from 'node:fs';
import path from 'node:path';

export function readEnds(file, head = 2e6, tail = 8e6) {
  const st = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  try {
    const h = Math.min(st.size, head);
    const t = Math.min(st.size, tail);
    const bh = Buffer.alloc(h); fs.readSync(fd, bh, 0, h, 0);
    const bt = Buffer.alloc(t); fs.readSync(fd, bt, 0, t, st.size - t);
    const lh = bh.toString('utf8').split('\n');
    if (h < st.size) lh.pop(); // last line of the head may be cut
    const lt = bt.toString('utf8').split('\n');
    if (t < st.size) lt.shift(); // first line of the tail may be cut
    const parse = arr => arr.map(l => {
      if (!l || l.length > 3e6) return null;
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
    return { head: parse(lh), tail: parse(lt), size: st.size, mtime: st.mtimeMs };
  } finally {
    fs.closeSync(fd);
  }
}

export function text(entry) {
  const c = entry?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter(x => x.type === 'text').map(x => x.text).join(' ');
  return '';
}

// A prompt the user actually typed (not a tool result, not a system/meta message, not a compact summary).
export function isTypedPrompt(entry) {
  if (entry.type !== 'user' || entry.isMeta || entry.isCompactSummary) return false;
  const c = entry.message?.content;
  if (Array.isArray(c) && c.some(x => x.type === 'tool_result')) return false;
  const t = text(entry).trim();
  return !!t && !t.startsWith('<') && !t.startsWith('This session is being continued');
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// State codes. Everything starting with "interrupted" gets a continue note when reopened.
export const STATES = {
  'interrupted-tool': 'interrupted while a tool was running',
  'interrupted-reply': 'interrupted before the model replied',
  'interrupted-work': 'interrupted mid-work',
  'waiting': 'was waiting for your input',
  'empty': 'no conversation',
};

export function analyse(file) {
  const { head, tail, size, mtime } = readEnds(file);
  const all = [...head, ...tail];
  let title = '', aiTitle = '', entrypoint = '', lastTs = 0;
  const cwds = [];
  for (const j of all) {
    if (j.customTitle) title = j.customTitle;
    if (j.aiTitle) aiTitle = j.aiTitle;
    if (j.type === 'summary' && j.summary && !aiTitle) aiTitle = j.summary;
    if (j.cwd && !cwds.includes(j.cwd)) cwds.push(j.cwd);
    if (j.entrypoint && !entrypoint) entrypoint = j.entrypoint;
    if (j.timestamp) { const t = Date.parse(j.timestamp); if (t > lastTs) lastTs = t; }
  }

  const results = new Set();
  for (const j of tail) {
    for (const x of (Array.isArray(j.message?.content) ? j.message.content : [])) {
      if (x.type === 'tool_result') results.add(x.tool_use_id);
    }
  }
  const msgs = tail.filter(j => (j.type === 'user' || j.type === 'assistant') && !j.isMeta);
  let state = 'empty', lastPrompt = '', lastReply = '', openTool = '';
  for (let i = msgs.length - 1; i >= 0; i--) if (isTypedPrompt(msgs[i])) { lastPrompt = text(msgs[i]); break; }
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].type === 'assistant' && text(msgs[i]).trim()) { lastReply = text(msgs[i]); break; }
  const last = msgs[msgs.length - 1];
  if (last) {
    const c = Array.isArray(last.message?.content) ? last.message.content : [];
    const tu = c.find(x => x.type === 'tool_use');
    if (last.type === 'assistant' && tu && !results.has(tu.id)) {
      state = 'interrupted-tool';
      openTool = `${tu.name}: ${JSON.stringify(tu.input).slice(0, 300)}`;
    } else if (last.type === 'assistant') state = 'waiting';
    else if (isTypedPrompt(last)) state = 'interrupted-reply';
    else state = 'interrupted-work';
  }

  // Files written during the last hour of activity: the ones most likely to be half-written.
  const files = new Map();
  for (const j of tail) {
    if (j.type !== 'assistant' || !Array.isArray(j.message?.content)) continue;
    const t = Date.parse(j.timestamp || 0);
    if (lastTs - t > 3600e3) continue;
    for (const x of j.message.content) {
      if (x.type === 'tool_use' && WRITE_TOOLS.has(x.name)) {
        const f = x.input?.file_path || x.input?.notebook_path;
        if (f) files.set(path.normalize(f), t);
      }
    }
  }

  const flat = s => s.replace(/\s+/g, ' ');
  return {
    title: title || aiTitle || '(untitled)',
    entrypoint, cwds, lastTs: lastTs || mtime, mtime, size,
    state, openTool,
    lastPrompt: flat(lastPrompt).slice(0, 300),
    lastReply: flat(lastReply).slice(0, 400),
    files: [...files.keys()],
    hadPrompt: all.some(isTypedPrompt),
  };
}

const BINARY = /\.(png|jpe?g|webp|gif|avif|mp4|mov|webm|mp3|wav|zip|7z|gz|pdf|ico|woff2?|ttf|otf|glb|psd|exe|dll|so|dylib)$/i;

// Cheap integrity check of a file that was being written when the session died.
export function checkFile(f) {
  try {
    const st = fs.statSync(f);
    if (st.isDirectory()) return 'ok';
    if (st.size === 0) return 'EMPTY (0 bytes)';
    if (BINARY.test(f) || st.size > 50e6) return 'ok';
    const b = fs.readFileSync(f);
    if (b.includes(0)) return 'DAMAGED: contains NUL bytes';
    if (/\.json$/i.test(f)) {
      try { JSON.parse(b.toString('utf8').replace(/^﻿/, '')); } catch { return 'DAMAGED: invalid JSON'; }
    }
    return 'ok';
  } catch {
    return 'MISSING';
  }
}

// Claude Code stores a session under projects/<encoded start cwd>, where every character outside
// [A-Za-z0-9] becomes '-'. `claude --resume <id>` only finds sessions of the current directory's
// project, so the tab must be opened in exactly that directory.
export function encodeProjectDir(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function resumeDir(transcript, cwds, fallback) {
  const proj = path.basename(path.dirname(transcript));
  return cwds.find(c => encodeProjectDir(c) === proj) || cwds[0] || fallback;
}

export function findTranscript(projectsDir, id) {
  try {
    for (const d of fs.readdirSync(projectsDir)) {
      const p = path.join(projectsDir, d, id + '.jsonl');
      if (fs.existsSync(p)) return p;
    }
  } catch { /* no projects dir */ }
  return null;
}
