#!/usr/bin/env node
// setup.mjs —— 一键把这套工作台装到本机
//
// 做四件事：
//   1) 同步场景：scenes/<id>/scenario.json + context.md → shell/scenarios/
//   2) 挂技能：scenes/<id>/.dsh/skills/<id>  →  scenes/<id>/skills（junction / symlink）
//   3) 建会话（引擎在跑时）：按场景各建一条会话，把 sessionId 写回两份 scenario.json
//   4) 写 config.json（端口 / DSH_HOME / 场景清单）
//
// 用法：
//   node setup.mjs                 # 全做
//   node setup.mjs --dry           # 只看要做什么
//   node setup.mjs --no-sessions   # 不建会话（引擎没起时）
//   node setup.mjs --port 3083     # 指定端口（也可 DSH_PORT）
//
// ⚠ 需要 Node 24.9+；Windows 用 mklink /J，mac/Linux 用 symlink。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.join(ROOT, 'shell');
const SCENES = path.join(ROOT, 'scenes');
const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const val = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const DRY = has('--dry');
const NO_SESSIONS = has('--no-sessions');
const PORT = val('--port', process.env.DSH_PORT || '3083');
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const IS_WIN = process.platform === 'win32';

const log = (...a) => console.log(...a);
const step = (n, t) => console.log('\n[' + n + '] ' + t);

// ---------- 0. 环境 ----------
step(0, '环境');
const [maj, min] = process.versions.node.split('.').map(Number);
log('  node ' + process.versions.node);
if (maj < 24 || (maj === 24 && min < 9)) { console.error('  ✗ 需要 Node 24.9+'); process.exit(1); }
log('  DSH_HOME: ' + DSH_HOME + (fs.existsSync(DSH_HOME) ? '' : '  (不存在，DSH 首次启动会自己建)'));

// ---------- 1. 场景清单 ----------
const scenes = [];
for (const d of fs.readdirSync(SCENES, { withFileTypes: true })) {
  if (!d.isDirectory()) continue;
  const p = path.join(SCENES, d.name, 'scenario.json');
  if (!fs.existsSync(p)) continue;
  const j = JSON.parse(fs.readFileSync(p, 'utf8'));
  scenes.push({ id: j.id || d.name, dir: d.name, name: j.name || d.name, json: j, path: p });
}
if (!scenes.length) { console.error('✗ scenes/ 里没有场景'); process.exit(1); }
step(1, '场景：' + scenes.length + ' 个 — ' + scenes.map((s) => s.name).join(' / '));

// ---------- 2. 同步到 shell/scenarios ----------
step(2, '同步 panel 定义 → shell/scenarios/');
const dstScen = path.join(SHELL, 'scenarios');
if (!DRY) fs.mkdirSync(dstScen, { recursive: true });
for (const s of scenes) {
  const target = path.join(dstScen, s.id + '.json');
  const ctxSrc = path.join(SCENES, s.dir, 'context.md');
  const ctxDst = path.join(dstScen, s.id + '-context.md');
  log('  ' + s.id + '.json' + (DRY ? ' (dry)' : ''));
  if (!DRY) {
    fs.writeFileSync(target, JSON.stringify(s.json, null, 2) + '\n', 'utf8');
    if (fs.existsSync(ctxSrc)) fs.copyFileSync(ctxSrc, ctxDst);
  }
}

// ---------- 3. 技能目录 ----------
step(3, '挂技能目录 scenes/<id>/.dsh/skills/<id> → skills/');
for (const s of scenes) {
  const linkPath = path.join(SCENES, s.dir, '.dsh', 'skills', s.id);
  const relativeTarget = path.join('..', '..', '..', 'skills'); // 从 .dsh/skills/<id> 回到 scene/skills
  if (fs.existsSync(linkPath)) { log('  = ' + s.id + ' 已存在'); continue; }
  log('  + ' + s.id);
  if (DRY) continue;
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  if (IS_WIN) {
    execFileSync('cmd', ['/c', 'mklink', '/J', linkPath, path.join(SCENES, s.dir, 'skills')], { stdio: 'ignore' });
  } else {
    fs.symlinkSync(relativeTarget, linkPath, 'dir');
  }
}

// ---------- 4. 建会话 ----------
step(4, '建会话' + (NO_SESSIONS ? '（跳过）' : ''));
if (!NO_SESSIONS) {
  const creator = path.join(SHELL, 'scripts', '建会话.mjs');
  if (!fs.existsSync(creator)) {
    log('  ! 找不到 shell/scripts/建会话.mjs，跳过');
  } else {
    for (const s of scenes) {
      const already = (s.json.panels || []).some((p) => p.sessionId);
      if (already) { log('  = ' + s.name + ' 已有 sessionId，跳过'); continue; }
      if (DRY) { log('  + ' + s.name + ' (dry)'); continue; }
      try {
        const out = execFileSync(process.execPath, [creator, '--title', s.name, '--cwd', path.join(SCENES, s.dir)], {
          encoding: 'utf8', env: { ...process.env, DSH_PORT: PORT },
        });
        const sid = out.trim().split(/\r?\n/).pop().trim();
        if (!/^session-[0-9a-f-]{8,}$/.test(sid)) throw new Error('没拿到 sessionId：' + sid.slice(0, 80));
        for (const p of s.json.panels || []) if ('sessionId' in p) p.sessionId = sid;
        if (!DRY) fs.writeFileSync(s.path, JSON.stringify(s.json, null, 2) + '\n', 'utf8');
        const ds = path.join(dstScen, s.id + '.json');
        if (!DRY) fs.writeFileSync(ds, JSON.stringify(s.json, null, 2) + '\n', 'utf8');
        log('  + ' + s.name + ' → ' + sid);
      } catch (e) {
        log('  ✗ ' + s.name + '：' + String(e.message || e).split('\n')[0]);
        log('    （引擎没起？先 cd shell && npm start，再重跑 node setup.mjs --no-sync）');
      }
    }
  }
}

// ---------- 5. config ----------
step(5, '写 config.json');
const cfg = { port: Number(PORT), dshHome: DSH_HOME, scenes: scenes.map((s) => ({ id: s.id, name: s.name, dir: path.relative(ROOT, path.join(SCENES, s.dir)) })) };
log('  ' + JSON.stringify(cfg, null, 2).split('\n').join('\n  '));
if (!DRY) fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');

log('\n完成' + (DRY ? '（dry run，什么都没改）' : '') + '。下一步：cd shell && npm install && npm start');
