import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sandbox } from './helpers.mjs';
import { analyse, checkFile, encodeProjectDir, resumeDir, readEnds } from '../skills/rerun/scripts/lib/transcript.mjs';

test('detects a session interrupted while a tool was running', () => {
  const sb = sandbox();
  try {
    const { file } = sb.transcript('tool');
    const a = analyse(file);
    assert.equal(a.state, 'interrupted-tool');
    assert.match(a.openTool, /^Write: /);
    assert.equal(a.title, 'acme-shop tool');
    assert.equal(a.lastPrompt, 'Add a checkout page to acme-shop');
    assert.deepEqual(a.files, [path.normalize(path.join(sb.work, 'config.json'))]);
    assert.equal(a.entrypoint, 'cli');
    assert.ok(a.hadPrompt);
  } finally { sb.cleanup(); }
});

test('detects waiting and unanswered sessions', () => {
  const sb = sandbox();
  try {
    assert.equal(analyse(sb.transcript('waiting').file).state, 'waiting');
    const r = analyse(sb.transcript('reply').file);
    assert.equal(r.state, 'interrupted-reply');
    assert.equal(r.lastPrompt, 'Now the payment form');
    assert.equal(r.lastReply, 'Started.');
  } finally { sb.cleanup(); }
});

test('reads only head and tail of a large transcript', () => {
  const sb = sandbox();
  try {
    const f = path.join(sb.dir, 'big.jsonl');
    const line = JSON.stringify({ type: 'progress', pad: 'x'.repeat(1000) });
    fs.writeFileSync(f, Array(3000).fill(line).join('\n') + '\n' + JSON.stringify({ type: 'user', message: { content: 'tail prompt' } }) + '\n');
    const r = readEnds(f, 10000, 10000);
    assert.ok(r.head.length < 20 && r.tail.length < 20);
    assert.equal(r.tail.at(-1).message.content, 'tail prompt');
  } finally { sb.cleanup(); }
});

test('file integrity check', () => {
  const sb = sandbox();
  try {
    const p = n => path.join(sb.dir, n);
    fs.writeFileSync(p('empty.txt'), '');
    fs.writeFileSync(p('bad.json'), '{"a":');
    fs.writeFileSync(p('nul.txt'), Buffer.from([65, 0, 66]));
    fs.writeFileSync(p('good.json'), '\uFEFF{"a":1}');
    assert.equal(checkFile(p('empty.txt')), 'EMPTY (0 bytes)');
    assert.equal(checkFile(p('bad.json')), 'DAMAGED: invalid JSON');
    assert.equal(checkFile(p('nul.txt')), 'DAMAGED: contains NUL bytes');
    assert.equal(checkFile(p('good.json')), 'ok');
    assert.equal(checkFile(p('missing.txt')), 'MISSING');
  } finally { sb.cleanup(); }
});

test('resume directory matches the encoded project folder', () => {
  assert.equal(encodeProjectDir('/home/dev/acme-shop'), '-home-dev-acme-shop');
  assert.equal(encodeProjectDir('E:\\work\\my_app'), 'E--work-my-app');
  const tr = path.join('x', 'projects', '-home-dev-acme-shop', 'id.jsonl');
  assert.equal(resumeDir(tr, ['/home/dev', '/home/dev/acme-shop'], '/fallback'), '/home/dev/acme-shop');
  assert.equal(resumeDir(tr, ['/elsewhere'], '/fallback'), '/elsewhere');
  assert.equal(resumeDir(tr, [], '/fallback'), '/fallback');
});
