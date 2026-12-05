#!/usr/bin/env node
/**
 * 临时路径.mjs —— 临时文件 / 备份落点的唯一判据（运行时版，2026-11-20 落地）
 *
 * 规矩（宿主 2026-10-22 定，2026-11-20 从公开骨架落到本机真身）：
 *   ① 大体积 / 一次性（视频、模型、镜像、试跑输出、中间日志）→ <工作台>\_临时\
 *   ② 有点价值 / 要复核（报告草稿、待复核数据）              → <工作台>\工作区\_临时\<名字>-<时间>\
 *   ③ 源码 / 文档改动前的备份快照                            → <工具>\备份\
 *   ⛔ 不再接受 %TEMP% / C 盘临时 / 盘根 \tmp —— 规矩写死在代码里，不靠人记。
 *
 * 与公开骨架（10-源码\机制小工具\临时路径.mjs）的区别：
 *   骨架是脱敏教学版，BIG_ROOT/KEEP_ROOT 是 '<工作目录>\_临时' 字面量；
 *   本版从脚本位置反推工作台真身根，路径是真的，能建目录、能判合规。
 *
 * ★ 2026-11-20 切新树（Ontology\壳\工具），同时修掉老版一个 off-by-one：
 *   老版 HERE=D:\work\StarWorkbench\Ontology\工具 退三级 ⇒ D:\work（多退了一级），
 *   所以它一直指着 D:\work\_临时 —— 那个目录从来没被建过，真正的 _临时 在 StarWorkbench 下。
 *   现在改成「往上找同时含 Ontology\ 和 DHS_HOME\ 的那一层」，找到就是根，不再数级数。
 *
 * 用法：
 *   node 工具\临时路径.mjs --big  --name 视频下载      → 打印并建好 ①
 *   node 工具\临时路径.mjs --keep --name 报告草稿      → 打印并建好 ②
 *   node 工具\临时路径.mjs --name 一次性脚本           → 默认同 --big
 *   node 工具\临时路径.mjs --backup --file <源路径> [--name 说明]
 *                                                     → 复制一份到 ③ 并打印落点
 *   node 工具\临时路径.mjs --check <路径>              → 合规 exit 0 / 违规 exit 1
 *   node 工具\临时路径.mjs --selftest                  → 自检（含违规反例）
 *   node 工具\临时路径.mjs --scan [根]                 → 扫工作台内落在三档之外的临时文件，违规 exit 1
 *                                                     （2026-11-20 挂进 自检.mjs，兑现 04§52「规矩变机制」）
 *
 * 谁用：任何要落临时文件 / 备份的脚本、工具、AI 会话 ⇒ 先调它拿路径，别硬编码 /tmp、%TEMP%、盘符临时目录。
 *      自检 / 体检 ⇒ 调 --scan，把散落在源码旁的临时文件点名出来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));   // …\Ontology\壳\工具
// 工作台真身根 = 往上第一个「同时有 Ontology\ 和 DHS_HOME\」的目录（不数级数，换布局也不飘）。
const findWB = (start) => {
  let d = start;
  for (let i = 0; i < 6; i++) {
    d = path.dirname(d);
    if (fs.existsSync(path.join(d, 'Ontology')) && fs.existsSync(path.join(d, 'DHS_HOME'))) return d;
  }
  return process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..', '..', '..');
};
const WB = findWB(HERE);                                    // <WORKBENCH>

const BIG_ROOT = path.join(WB, '_临时');
const KEEP_ROOT = path.join(WB, '工作区', '_临时');
const BACKUP_ROOT = path.join(HERE, '备份');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const opt = (f, d = '') => { const i = argv.indexOf(f); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : d; };

if (has('--help') || has('-h')) {
  console.log([
    '临时路径.mjs —— 临时文件 / 备份落点唯一判据（运行时版）',
    '  --big  --name X          大体积 / 一次性 → ' + BIG_ROOT,
    '  --keep --name X          要复核的草稿     → ' + KEEP_ROOT,
    '  --backup --file <路径>   备份快照         → ' + BACKUP_ROOT,
    '  --check <路径>           合规 exit 0 / 违规 exit 1',
    '  --selftest               自检（含反例）',
    '  --scan [根]              扫三档之外的临时文件，违规 exit 1（默认扫工作台根）',
  ].join('\n'));
  process.exit(0);
}

const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'batch';

function pick() {
  const name = safe(opt('--name', 'batch'));
  if (has('--keep')) return path.join(KEEP_ROOT, name + '-' + stamp);
  return path.join(BIG_ROOT, name + '-' + stamp);
}

function allowed(p) {
  const a = path.resolve(String(p)).toLowerCase();
  return [BIG_ROOT, KEEP_ROOT, BACKUP_ROOT].some((r) => {
    const root = path.resolve(r).toLowerCase();
    return a === root || a.startsWith(root + path.sep);
  });
}

if (has('--selftest')) {
  let pass = 0, total = 0;
  const t = (name, ok) => { total++; if (ok) pass++; console.log('  ' + (ok ? '✓' : '✗') + ' ' + name); };
  t('--big 落工作台 _临时', pickFrom(['--big', '--name', 'x']).startsWith(BIG_ROOT));
  t('--keep 落工作区 _临时', pickFrom(['--keep', '--name', 'x']).startsWith(KEEP_ROOT));
  t('默认落工作台 _临时', pickFrom(['--name', 'x']).startsWith(BIG_ROOT));
  t('三个真根合规', allowed(BIG_ROOT) && allowed(KEEP_ROOT) && allowed(BACKUP_ROOT));
  const temp = process.env.TEMP || 'C:\\Temp';
  t('%TEMP% 违规', !allowed(path.join(temp, 'x')));
  t('C 盘临时违规', !allowed('C:\\Temp\\x'));
  t('盘根 tmp 违规', !allowed('D:\\tmp\\x'));
  t('工作台外路径违规', !allowed(path.join(path.dirname(WB), '别的项目', 'x')));
  function pickFrom(a) {
    const name = a[a.indexOf('--name') + 1];
    const root = a.includes('--keep') ? KEEP_ROOT : BIG_ROOT;
    return path.join(root, name + '-');
  }
  console.log('  selftest: ' + (pass === total ? 'PASS ' : 'FAIL ') + pass + '/' + total);
  process.exit(pass === total ? 0 : 1);
}

if (has('--check')) {
  const p = opt('--check', '');
  if (!p) { console.error('用法：--check <路径>'); process.exit(2); }
  if (allowed(p)) { console.log('✓ 合规：' + p); process.exit(0); }
  console.log('⛔ 违规：' + p);
  console.log('  临时/备份只许放：' + BIG_ROOT + ' · ' + KEEP_ROOT + ' · ' + BACKUP_ROOT);
  console.log('  ⛔ %TEMP% / C 盘临时 / 盘根 tmp 一律不接受。');
  process.exit(1);
}

if (has('--scan')) {
  // 体检模式：扫工作台内「临时特征文件」有没有落在三档根之外。违规 exit 1。
  // 与 --check（判单个路径）互补：--check 给落点时自查，--scan 给体检时兜底。
  const scanRoot = path.resolve(opt('--scan', WB));
  // 这些目录由各自机制管，不是我们落的临时文件，跳过以免误报。
  const SKIP_DIR = new Set(['node_modules', '.git', 'engine-home', 'electron-profile', 'scenario-backup', '.venv', '__pycache__']);
  const TEMP_NAME = /(^_临时)|\.(tmp|temp|partial|crdownload)$/i;
  const bad = [];
  let seen = 0, skipped = 0;
  const walk = (dir) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIR.has(e.name) || allowed(full)) { skipped++; continue; }
        walk(full);
      } else if (e.isFile() && TEMP_NAME.test(e.name)) {
        seen++;
        if (!allowed(full)) bad.push(full);
      }
    }
  };
  if (fs.existsSync(scanRoot)) walk(scanRoot);
  const rel = (p) => { try { return path.relative(WB, p); } catch { return p; } };
  if (bad.length) {
    console.log('⛔ 临时落点违规 ' + bad.length + ' 处（扫 ' + seen + ' 个临时特征文件）：');
    for (const f of bad.slice(0, 30)) console.log('   ' + rel(f));
    if (bad.length > 30) console.log('   … 另 ' + (bad.length - 30) + ' 处');
    console.log('   只许落：' + BIG_ROOT + ' · ' + KEEP_ROOT + ' · ' + BACKUP_ROOT);
    process.exit(1);
  }
  console.log('✓ 临时落点合规：扫 ' + seen + ' 个临时特征文件，三档外 0 处（跳过 ' + skipped + ' 个受管/白名单目录）');
  process.exit(0);
}

if (has('--backup')) {
  const src = opt('--file', '');
  const name = safe(opt('--name', src ? path.basename(src, path.extname(src)) : 'backup'));
  let out;
  if (src) {
    const abs = path.resolve(src);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) { console.error('不是文件：' + abs); process.exit(2); }
    out = path.join(BACKUP_ROOT, name + '-' + stamp + path.extname(abs));
    fs.mkdirSync(BACKUP_ROOT, { recursive: true });
    fs.copyFileSync(abs, out);
  } else {
    out = path.join(BACKUP_ROOT, name + '-' + stamp);
    fs.mkdirSync(out, { recursive: true });
  }
  console.log(out);
  process.exit(0);
}

const out = pick();
try { fs.mkdirSync(out, { recursive: true }); } catch (e) { console.error('建目录失败：' + e.message); process.exit(2); }
console.log(out);
