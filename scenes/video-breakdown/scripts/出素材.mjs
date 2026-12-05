// 出素材.mjs —— 同一份 segments → 内容.md / 内容.json / 内容.srt + 索引（+ --selfcheck 三件一致性）
// 用法: node 出素材.mjs --dir <收集目录下的一条>
//       node 出素材.mjs --selfcheck <同一条>
// 退出码: 0 ok / 2 用法 / 8 写出失败 / 1 自检不等
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE = path.dirname(HERE);
const OUT_ROOT = path.join(SCENE, '收集');

const die = (code, msg) => { console.error(msg); process.exit(code); };

function parseArgs(argv) {
  const a = { dir: null, selfcheck: null, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--dir') a.dir = argv[++i];
    else if (k === '--selfcheck') a.selfcheck = argv[++i];
    else if (k === '--quiet') a.quiet = true;
    else die(2, '未知参数: ' + k);
  }
  return a;
}

const pad = (n, w = 2) => String(n).padStart(w, '0');
function tsSrt(sec) {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000), s = Math.floor(ms % 60000 / 1000), r = ms % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(r, 3)}`;
}
function tsMmss(sec) {
  const t = Math.floor(sec);
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

// 合并分块 → 连续段（偏移累加 + 序号重排）
function mergeParts(dir) {
  const pd = path.join(dir, 'parts');
  if (!fs.existsSync(pd)) return [];
  const files = fs.readdirSync(pd).filter((f) => /^part\d+\.json$/.test(f)).sort();
  const out = [];
  for (const f of files) {
    const obj = JSON.parse(fs.readFileSync(path.join(pd, f), 'utf8'));
    const off = Number(obj.start) || 0;
    for (const sg of obj.segments || []) {
      out.push({ i: out.length, start: +(off + Number(sg.start)).toFixed(3), end: +(off + Number(sg.end)).toFixed(3), text: String(sg.text).trim() });
    }
  }
  return out.filter((x) => x.text);
}

function render(dir) {
  const metaPath = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaPath)) die(2, '缺 meta.json: ' + metaPath);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const segments = mergeParts(dir);
  if (!segments.length) die(6, '0 段：不写半成品');

  const text = segments.map((s) => s.text).join('');
  const json = { schema: 1, lang: 'zh', text, segments };

  const srtLines = [];
  for (const s of segments) {
    srtLines.push(String(s.i + 1), `${tsSrt(s.start)} --> ${tsSrt(s.end)}`, s.text, '');
  }

  const md = [];
  md.push('# ' + (meta.title || meta.id));
  md.push('');
  md.push([
    '> 平台：' + (meta.platform || '未知'),
    '来源：' + (meta.source === 'url' ? meta.url : meta.path),
    '时长：' + (meta.durationSec || 0) + 's',
    '段数：' + segments.length,
    '采集：' + (meta.collectedAt || ''),
    'ASR：' + [meta.asr?.model, meta.asr?.device, meta.asr?.computeType].filter(Boolean).join('/'),
    '状态：' + (meta.status || 'ok')
  ].join(' · '));
  md.push('');
  md.push('## 正文');
  md.push('');
  for (const s of segments) md.push(`- [${tsMmss(s.start)}] ${s.text}`);
  md.push('');

  // ★ 按磁盘实数回填 meta（中断/重跑会让 meta 停在 pending，这里以 parts 为准）
  try {
    const pd = path.join(dir, 'parts');
    let elapsed = 0, partCount = 0;
    if (fs.existsSync(pd)) {
      for (const fn of fs.readdirSync(pd).filter((x) => /^part\d+\.json$/.test(x))) {
        try {
          const o = JSON.parse(fs.readFileSync(path.join(pd, fn), 'utf8'));
          elapsed += Number(o.elapsedSec) || 0;
          partCount++;
        } catch { }
      }
    }
    meta.segments = segments.length;
    if (partCount > 0 && meta.asr) {
      meta.asr.elapsedSec = Math.round(elapsed);
      meta.asr.audioSec = Math.round(Number(meta.durationSec) || meta.asr.audioSec || 0);
    }
    if (meta.status === 'pending' && segments.length > 0) meta.status = 'ok';
    meta.files = fs.readdirSync(dir).filter((x) => x !== 'parts');
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1), 'utf8');
  } catch (e) {
    console.error('WARN meta 回填失败: ' + e.message);
  }

  try {
    fs.writeFileSync(path.join(dir, '内容.json'), JSON.stringify(json, null, 1), 'utf8');
    fs.writeFileSync(path.join(dir, '内容.srt'), srtLines.join('\r\n'), 'utf8');
    fs.writeFileSync(path.join(dir, '内容.md'), md.join('\n'), 'utf8');
  } catch (e) {
    die(8, '写出失败: ' + e.message);
  }
  return { meta, segments };
}

function updateIndex(dir, meta, segments) {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const jl = path.join(OUT_ROOT, '_索引.jsonl');
  const keep = [];
  if (fs.existsSync(jl)) {
    for (const line of fs.readFileSync(jl, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o.id === meta.id && (o.partIndex ?? null) === (meta.partIndex ?? null)) continue;
      keep.push(o);
    }
  }
  keep.push({
    id: meta.id, dir: path.relative(OUT_ROOT, dir).replace(/\\/g, '/'), title: meta.title || meta.id,
    platform: meta.platform || '', source: meta.source || '', durationSec: meta.durationSec || 0,
    segments: segments.length, partIndex: meta.partIndex ?? null, partCount: meta.partCount ?? null,
    collection: meta.collection ?? false, collectedAt: meta.collectedAt || '', status: meta.status || 'ok'
  });
  keep.sort((a, b) => String(a.collectedAt).localeCompare(String(b.collectedAt)));
  fs.writeFileSync(jl, keep.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf8');

  const md = ['# 视频分解 · 索引', '', `共 ${keep.length} 条`, '', '| id | 标题 | 段数 | 时长s | 状态 | 采集 |', '|---|---|---|---|---|---|'];
  for (const o of keep) md.push(`| ${o.id} | ${String(o.title).replace(/\|/g, '/')} | ${o.segments} | ${o.durationSec} | ${o.status} | ${o.collectedAt} |`);
  md.push('');
  fs.writeFileSync(path.join(OUT_ROOT, '_索引.md'), md.join('\n'), 'utf8');
}

// ★ 摘要锚点：摘要.md 由会话写。没写就摆一个 todo 骨架（写完删），写了就把 todo 清掉
function summaryTodo(dir, meta, segments) {
  const todoPath = path.join(dir, '摘要.todo.md');
  const sumPath = path.join(dir, '摘要.md');
  if (fs.existsSync(sumPath)) {
    try { if (fs.existsSync(todoPath)) fs.unlinkSync(todoPath); } catch { }
    return { missing: false };
  }
  const ranges = [];
  const pd = path.join(dir, 'parts');
  if (fs.existsSync(pd)) {
    for (const fn of fs.readdirSync(pd).filter((x) => /^part\d+\.json$/.test(x)).sort()) {
      try {
        const o = JSON.parse(fs.readFileSync(path.join(pd, fn), 'utf8'));
        ranges.push(fn.replace('.json', '') + ' = ' + tsSrt(o.start) + ' – ' + tsSrt(o.end));
      } catch { }
    }
  }
  const L = [];
  L.push('# 摘要待写（写完删掉这个文件）');
  L.push('');
  L.push('> 这条**还没有摘要**。SKILL §五 硬要求：摘要由本会话写，不是脚本生成。');
  L.push('> ⛔ 时间戳一律从 `内容.json` 抄，不许自己编；稿子是繁体就照抄繁体，别自己转简体。');
  L.push('');
  L.push('- 标题：' + (meta.title || meta.id));
  L.push('- 时长 / 段数：' + (meta.durationSec || 0) + 's / ' + segments.length + ' 段');
  L.push('- 稿子：`内容.md`（人读，带 [mm:ss]）· `内容.json`（时间戳来源）');
  if (ranges.length > 1) L.push('- 分块读（长视频按块来，别一次吞）：' + ranges.join('；'));
  L.push('');
  L.push('## 一、讲了什么');
  L.push('');
  L.push('## 二、关键点（带时间戳）');
  L.push('');
  L.push('## 三、可复用素材（带时间戳）');
  L.push('');
  L.push('## 四、待核');
  L.push('');
  L.push('> 写完后跑这一条，本文件会自动清掉，别手动删：');
  L.push('> `node 脚本\\出素材.mjs --dir 收集\\<本条目录>`');
  fs.writeFileSync(todoPath, L.join('\n') + '\n', 'utf8');
  return { missing: true };
}

function selfcheck(dir) {
  const problems = [];
  const jf = path.join(dir, '内容.json'), sf = path.join(dir, '内容.srt'), mf = path.join(dir, '内容.md');
  for (const f of [jf, sf, mf]) if (!fs.existsSync(f)) problems.push('缺文件: ' + path.basename(f));
  if (problems.length) return problems;
  const j = JSON.parse(fs.readFileSync(jf, 'utf8'));
  const jsegs = j.segments || [];

  // srt 解析
  const blocks = fs.readFileSync(sf, 'utf8').split(/\r?\n\r?\n/).map((b) => b.trim()).filter(Boolean);
  const ssegs = blocks.map((b) => {
    const lines = b.split(/\r?\n/);
    const idx = Number(lines[0]);
    const m = /^(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})$/.exec(lines[1] || '');
    if (!m) return null;
    const toSec = (h, mi, s, ms) => (+h) * 3600 + (+mi) * 60 + (+s) + (+ms) / 1000;
    return { idx, start: toSec(m[1], m[2], m[3], m[4]), end: toSec(m[5], m[6], m[7], m[8]), text: lines.slice(2).join(' ').trim() };
  });
  if (ssegs.some((x) => !x)) { problems.push('srt 有时间码格式错'); return problems; }
  if (ssegs.length !== jsegs.length) problems.push(`段数不等: srt=${ssegs.length} json=${jsegs.length}`);
  const n = Math.min(ssegs.length, jsegs.length);
  for (let k = 0; k < n; k++) {
    const a = ssegs[k], b = jsegs[k];
    if (a.idx !== b.i + 1) problems.push(`#${k} 序号不等: srt=${a.idx} json=${b.i + 1}`);
    if (Math.abs(a.start - b.start) > 0.002) problems.push(`#${k} 起点不等: ${a.start} vs ${b.start}`);
    if (Math.abs(a.end - b.end) > 0.002) problems.push(`#${k} 终点不等: ${a.end} vs ${b.end}`);
    if (a.text !== b.text) problems.push(`#${k} 文本不等: ${JSON.stringify(a.text)} vs ${JSON.stringify(b.text)}`);
  }
  // md 时间戳都要能在 json 找到
  const mdLines = fs.readFileSync(mf, 'utf8').split(/\r?\n/);
  const mdTs = [];
  for (const line of mdLines) {
    const m = /^- \[(\d{2}):(\d{2})\] /.exec(line);
    if (m) mdTs.push((+m[1]) * 60 + (+m[2]));
  }
  const jsonStarts = new Map();
  for (const s of jsegs) {
    const k = Math.floor(s.start);
    jsonStarts.set(k, (jsonStarts.get(k) || 0) + 1);
  }
  for (const t of mdTs) {
    const c = jsonStarts.get(t) || 0;
    if (c <= 0) { problems.push(`md 时间戳 ${t}s 在 json 里找不到`); break; }
    jsonStarts.set(t, c - 1);
  }
  if (mdTs.length !== jsegs.length) problems.push(`md 行数不等: md=${mdTs.length} json=${jsegs.length}`);
  // 单调
  for (let k = 1; k < jsegs.length; k++) {
    if (jsegs[k].start < jsegs[k - 1].start) { problems.push(`json 时间戳非单调: #${k}`); break; }
  }
  return problems;
}

const args = parseArgs(process.argv.slice(2));
if (args.selfcheck) {
  const dir = path.resolve(args.selfcheck);
  const problems = selfcheck(dir);
  if (problems.length) {
    console.log('SELFCHECK FAIL');
    for (const p of problems.slice(0, 12)) console.log('  - ' + p);
    process.exit(1);
  }
  const j = JSON.parse(fs.readFileSync(path.join(dir, '内容.json'), 'utf8'));
  console.log(`SELFCHECK OK  段数=${j.segments.length}  首段=${j.segments[0].start}s  末段尾=${j.segments.at(-1).end}s`);
  process.exit(0);
}

if (!args.dir) die(2, '用法: node 出素材.mjs --dir <目录> | --selfcheck <目录>');
const dir = path.resolve(args.dir);
const { meta, segments } = render(dir);
updateIndex(dir, meta, segments);
const st = summaryTodo(dir, meta, segments);
const problems = selfcheck(dir);
if (problems.length) {
  console.log('WARN 自检不通过: ' + problems.slice(0, 3).join(' / '));
}
if (!args.quiet) console.log(`OK ${meta.id} 段=${segments.length} 末段尾=${segments.at(-1).end}s 自检=${problems.length ? 'FAIL' : 'OK'}`);
if (st.missing) console.log('[待办] 摘要.md 未写 —— 已摆 摘要.todo.md 骨架；SKILL 五：这不是可选项');
process.exit(0);