#!/usr/bin/env node
// Records a real rerun session against a throwaway sandbox (two example projects, one cut off mid-write) and
// renders it as an animated SVG terminal: assets/demo.svg. Usage: node tools/render-demo.mjs
// The output is what the commands printed. Only the sandbox location (shown as /home/dev), the session ids
// (shortened) and the clock values are normalised, so the image is reproducible and has no machine details.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandbox, ROOT } from '../tests/helpers.mjs';

const sb = sandbox();
const scenes = [];
try {
  sb.markInstalledLongAgo();
  const shop = sb.work;
  const app = path.join(path.dirname(shop), 'my-app');
  fs.mkdirSync(app, { recursive: true });
  const a = sb.transcript('tool', { cwd: shop, title: 'Checkout page', prompt: 'Add a checkout page with a summary step', file: 'checkout.json' });
  const b = sb.transcript('waiting', { cwd: app, title: 'Fix flaky login test', prompt: 'Find out why the login test fails on CI' });
  sb.register(a.id, a.file, { cwd: shop });
  sb.register(b.id, b.file, { cwd: app });
  fs.writeFileSync(path.join(shop, 'checkout.json'), '{"steps": [');
  execFileSync('git', ['init', '-q', '-b', 'main', shop]);
  fs.writeFileSync(path.join(shop, 'cart.js'), 'export const cart = [];\n');

  const fwd = s => s.replace(/\\\\/g, '/').replace(/\\/g, '/');
  const root = fwd(sb.dir);
  const short = new Map([[a.id, 'a3f9c2e1-…'], [b.id, '7b10d4aa-…']]);
  const stamp = '[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}';
  const normalise = text => {
    let t = fwd(text);
    t = t.split(`${root}/claude-config`).join('/home/dev/.claude').split(`${root}/work`).join('/home/dev');
    for (const [id, s] of short) t = t.split(id).join(s).split(id.slice(0, 8)).join(s.slice(0, 8));
    t = t.replace(/Machine started .*/, 'Machine started 2026-03-14 09:02   free RAM 21.4 of 32 GB   running sessions 0');
    t = t.replace(new RegExp(`last active ${stamp}`, 'g'), 'last active 2026-03-14 08:41');
    t = t.replace(new RegExp(`Last activity ${stamp}; the machine started ${stamp}`, 'g'), 'Last activity 2026-03-14 08:41; the machine started 2026-03-14 09:02');
    if (t.includes(path.basename(sb.dir)) || /\b[A-Z]:\//.test(t)) throw new Error('sandbox path left in the demo text');
    return t;
  };
  const scene = (shown, args, run = () => sb.run(args).out) => {
    const t0 = Date.now();
    const out = run();
    scenes.push({ cmd: shown, ms: Date.now() - t0, lines: normalise(out).trimEnd().split('\n') });
  };
  scene('node $R list', ['list']);
  scene('node $R open --all --launcher tmux --dry-run', ['open', '--all', '--launcher', 'tmux', '--dry-run']);
  scene('node $R note a3f9c2e1-…', ['note', a.id]);
} finally {
  sb.cleanup();
}

// ---------- render ----------
const COLS = 136, lh = 18, pad = 20, top = 52, width = 1100;
for (const s of scenes) for (const l of [s.cmd, ...s.lines]) if (l.length > COLS) throw new Error(`line longer than ${COLS} columns: ${l}`);
const rows = Math.max(...scenes.map(s => s.lines.length + 1));
const height = top + rows * lh + pad;

const TYPE = 0.035, LINE = 0.018;
let t = 0.6;
const items = []; // { y, text, cls, from, to }
for (const s of scenes) {
  const start = t;
  const steps = Math.min(s.cmd.length, 14);
  const typed = Math.max(0.5, s.cmd.length * TYPE);
  for (let i = 1; i <= steps; i++) {
    const n = Math.round((s.cmd.length * i) / steps);
    const from = start + (typed * (i - 1)) / steps;
    items.push({ row: 0, text: `$ ${s.cmd.slice(0, n)}`, cls: 'cmd', from, to: i === steps ? null : start + (typed * i) / steps, scene: s });
  }
  let at = start + typed + Math.min(1.5, Math.max(0.3, s.ms / 1000));
  s.lines.forEach((l, i) => { items.push({ row: i + 1, text: l, cls: cls(l), from: at, to: null, scene: s }); at += LINE; });
  t = at + 2.2 + s.lines.length * 0.07;
  s.end = t;
}
const total = t + 0.8;
for (const it of items) if (it.to === null) it.to = it.scene.end;

function cls(l) {
  if (/DAMAGED|PROBLEMS|WARNING|EMPTY|MISSING/.test(l)) return 'bad';
  if (/^\* |^# |^## |^(Sessions|Would write|Would run|To resume):?/.test(l)) return 'head';
  if (/^ {2}(tmux|wt\.exe|osascript|gnome-terminal) |^ {2}sh '/.test(l)) return 'run';
  return 'txt';
}
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pct = x => Math.min(100, (x / total) * 100).toFixed(3);
const css = items.map((it, i) => {
  const a = pct(it.from), b = pct(it.to);
  return `@keyframes k${i}{0%,${a}%{opacity:0}${(Number(a) + 0.01).toFixed(3)}%,${b}%{opacity:1}${(Number(b) + 0.01).toFixed(3)}%,100%{opacity:0}}.k${i}{opacity:0;animation:k${i} ${total.toFixed(2)}s linear infinite}`;
}).join('\n');
const body = items.map((it, i) => `<text x="${pad}" y="${top + it.row * lh}" class="${it.cls} k${i}">${esc(it.text)}</text>`).join('\n');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Animated terminal recording: rerun list finds two sessions cut off by a reboot, one of them in the middle of writing a file; open --dry-run shows the tmux commands; note prints the continue note the interrupted session will be told to read.">
<title>rerun demo: list, dry run, continue note</title>
<style>
text{font-family:ui-monospace,SFMono-Regular,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace;font-size:12.5px;white-space:pre}
.txt{fill:#c9d1d9}.cmd{fill:#7ee787;font-weight:600}.head{fill:#f0f6fc;font-weight:600}.bad{fill:#ff7b72}.run{fill:#e5876a}
${css}
</style>
<rect width="${width}" height="${height}" rx="12" fill="#0d1117"/>
<rect width="${width}" height="30" rx="12" fill="#161b22"/><rect y="18" width="${width}" height="12" fill="#161b22"/>
<circle cx="20" cy="15" r="6" fill="#ff5f57"/><circle cx="40" cy="15" r="6" fill="#febc2e"/><circle cx="60" cy="15" r="6" fill="#28c840"/>
<text x="${width / 2}" y="20" text-anchor="middle" style="font-size:12px;fill:#8b949e">R=~/.claude/skills/rerun/scripts/rerun.mjs</text>
${body}
</svg>
`;
fs.writeFileSync(path.join(ROOT, 'assets', 'demo.svg'), svg);

// --still <seconds> <out.svg>: a static frame of the same recording, for reviewing the animation timing.
const si = process.argv.indexOf('--still');
if (si > 0) {
  const at = Number(process.argv[si + 1]);
  const still = svg
    .replace(/@keyframes[^\n]*\n/g, '')
    .replace(/class="(\w+) k(\d+)"/g, (m, c, i) => (items[i].from <= at && at < items[i].to ? `class="${c}"` : `class="${c}" opacity="0"`));
  fs.writeFileSync(process.argv[si + 2], still);
}
console.log(`assets/demo.svg: ${scenes.length} scenes, ${items.length} elements, ${total.toFixed(1)} s loop, ${width}x${height}`);
for (const s of scenes) console.log(`  ${s.cmd}: ${s.lines.length} lines, ran in ${s.ms} ms`);
