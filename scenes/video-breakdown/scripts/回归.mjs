#!/usr/bin/env node
// 回归.mjs —— 负向用例（2026-11-24 立）：不可转写的素材必须「大声失败 + 不留半成品」
// 用例 BV1ys411R7yC：歌词是自创语言的演唱，两个 P 都没有可转写的文字内容。
// 断言四条：exit=6 / 输出里说清「不可转写」/ 收集\ 不留目录 / 索引不留行
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SC = path.dirname(HERE);
const SRC = 'https://www.bilibili.com/video/BV1ys411R7yC';
const BASE_ID = 'bilibili-BV1ys411R7yC';
const PARTS = [1, 2];
const WANT = 6;
const COLLECT = path.join(SC, '收集');
const INDEX = path.join(COLLECT, '_索引.jsonl');

function indexHas(id) {
  if (!fs.existsSync(INDEX)) return false;
  return fs.readFileSync(INDEX, 'utf8').includes(id);
}

const rows = [];
let bad = 0;
for (const part of PARTS) {
  console.log('[case] P' + part + ' 跑起来 ...');
  const r = spawnSync(process.execPath, [path.join(HERE, '取素材.mjs'), '--src', SRC, '--part', String(part)], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
  });
  const exit = r.status;
  const reason = ((r.stderr || '') + (r.stdout || '')).includes('不可转写');
  const dirs = fs.existsSync(COLLECT)
    ? fs.readdirSync(COLLECT).filter((n) => n.startsWith(BASE_ID + '_p' + part))
    : [];
  const idx = indexHas(BASE_ID);
  const ok = exit === WANT && reason && dirs.length === 0 && !idx;
  if (!ok) bad++;
  rows.push({ part, exit, reason, dirs: dirs.length, idx, ok });
}

console.log('');
for (const x of rows) {
  const f = (c) => (c ? 'ok' : 'NG');
  console.log('[P' + x.part + '] exit=' + x.exit + '/' + WANT + ' ' + f(x.exit === WANT) +
    ' | 说清原因 ' + f(x.reason) +
    ' | 残留目录 ' + x.dirs + ' ' + f(x.dirs === 0) +
    ' | 索引行 ' + (x.idx ? '有' : '无') + ' ' + f(!x.idx) +
    ' => ' + (x.ok ? 'PASS' : 'FAIL'));
}
console.log(bad ? 'REGRESSION FAIL ' + bad + '/' + PARTS.length : 'REGRESSION PASS ' + PARTS.length + '/' + PARTS.length);
process.exit(bad ? 1 : 0);
