#!/usr/bin/env node
// Renders assets/demo.svg from a real run of rerun against a throwaway sandbox with two example projects.
// Usage: node tools/render-demo.mjs
// The sandbox root is shown as /home/dev and the clock values are fixed, so the image is reproducible.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { sandbox, ROOT } from '../tests/helpers.mjs';

const sb = sandbox();
let out = [];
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

  const run = (label, args) => {
    out.push(`$ ${label}`);
    out.push(...sb.run(args, { extraEnv: { RERUN_TMUX_SESSION: 'rerun' } }).out.trimEnd().split('\n'));
    out.push('');
  };
  run('rerun list', ['list']);
  run('rerun open --all --launcher tmux --dry-run', ['open', '--all', '--launcher', 'tmux', '--dry-run']);

  // Neutral, reproducible text.
  const fwd = s => s.replace(/\\\\/g, '/').replace(/\\/g, '/');
  const root = fwd(sb.dir);
  const ids = new Map([[a.id, 'a3f9c2e1-…'], [b.id, '7b10d4aa-…']]);
  let text = fwd(out.join('\n'));
  text = text.split(`${root}/claude-config`).join('/home/dev/.claude').split(`${root}/work`).join('/home/dev');
  if (text.includes(path.basename(sb.dir)) || /\b[A-Z]:\//.test(text)) throw new Error('sandbox path left in the demo text');
  for (const [id, short] of ids) text = text.split(id).join(short).split(id.slice(0, 8)).join(short.slice(0, 8));
  text = text.replace(/Machine started .*/, 'Machine started 2026-03-14 09:02   free RAM 21.4 of 32 GB   running sessions 1');
  const stamp = '[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}';
  text = text.replace(new RegExp(`last active ${stamp}`, 'g'), 'last active 2026-03-14 08:41');
  text = text.replace(new RegExp(`Last activity ${stamp}; the machine started ${stamp}`, 'g'), 'Last activity 2026-03-14 08:41; the machine started 2026-03-14 09:02');
  text = text.replace(/transcript \d+ MB/g, 'transcript 3 MB');
  out = text.split('\n');
} finally {
  sb.cleanup();
}

// Keep the picture short: drop the generated script bodies after the first one.
const keep = [];
let scripts = 0, skipping = false;
for (const l of out) {
  if (l.startsWith('--- script')) { scripts++; skipping = scripts > 1; if (skipping) { keep.push(l, '  (same as above for the second session)'); continue; } }
  else if (l.startsWith('--- ')) skipping = false;
  if (!skipping) keep.push(l);
}

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lh = 18, pad = 22, top = 46;
const width = 1000;
const lines = keep.map(l => (l.length > 108 ? l.slice(0, 107) + '…' : l));
const height = top + lines.length * lh + pad;
const color = l => l.startsWith('$ ') ? 'cmd' : /DAMAGED|PROBLEMS|WARNING/.test(l) ? 'bad' : l.startsWith('* ') || l.startsWith('--- ') ? 'head' : /^(tmux|wt\.exe|osascript|gnome-terminal) /.test(l) ? 'run' : 'txt';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <title>rerun list and open --dry-run on two example projects</title>
  <style>
    text { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; white-space: pre; }
    .txt { fill: #c9d1d9; } .cmd { fill: #7ee787; font-weight: 600; } .head { fill: #f0f6fc; font-weight: 600; }
    .bad { fill: #ff7b72; } .run { fill: #e5876a; }
  </style>
  <rect width="${width}" height="${height}" rx="12" fill="#0d1117"/>
  <rect width="${width}" height="30" rx="12" fill="#161b22"/>
  <rect y="18" width="${width}" height="12" fill="#161b22"/>
  <circle cx="20" cy="15" r="6" fill="#ff5f57"/><circle cx="40" cy="15" r="6" fill="#febc2e"/><circle cx="60" cy="15" r="6" fill="#28c840"/>
  <text x="${width / 2}" y="20" text-anchor="middle" class="txt" style="font-size:12px;fill:#8b949e">~ rerun</text>
${lines.map((l, i) => `  <text x="${pad}" y="${top + i * lh}" class="${color(l)}">${esc(l)}</text>`).join('\n')}
</svg>
`;
fs.writeFileSync(path.join(ROOT, 'assets', 'demo.svg'), svg);
console.log(`assets/demo.svg: ${lines.length} lines`);
