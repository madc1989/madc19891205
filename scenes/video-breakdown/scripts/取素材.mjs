// 取素材.mjs —— 一条视频 → 一个素材目录（本机文件 / 任意链接，平台差异只在取流这一层）
// 用法: node 取素材.mjs --src <path|url> [--kind auto|file|url] [--model small] [--cpu-threads 4]
//        [--max-hours 3] [--playlist] [--part N] [--force]
// 退出码: 0 ok | 2 E_USAGE | 3 E_ACCOUNT | 4 E_FETCH | 5 E_AUDIO | 6 E_ASR | 7 E_PARTIAL | 8 E_WRITE | 9 E_TOO_LONG | 10 E_MULTIPART
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE = path.dirname(HERE);
const ENV = path.join(SCENE, '环境');
const TMP = path.join(ENV, 'tmp');
const OUT_ROOT = path.join(SCENE, '收集');
const PY = path.join(ENV, 'asr', 'Scripts', 'python.exe');
const YTDLP_LOCAL = path.join(SCENE, '工具', 'yt-dlp.exe');

const E = { USAGE: 2, ACCOUNT: 3, FETCH: 4, AUDIO: 5, ASR: 6, PARTIAL: 7, WRITE: 8, TOO_LONG: 9, MULTIPART: 10 };
const die = (code, msg) => { console.error(msg); process.exit(code); };
const today = () => { const d = new Date(); return '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };
const nowIso = () => new Date().toISOString();
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);

function parseArgs(argv) {
  const a = { src: null, kind: 'auto', model: 'small', cpuThreads: 4, maxHours: 3, chunkMinutes: 15, playlist: false, part: null, force: false, title: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--src') a.src = argv[++i];
    else if (k === '--kind') a.kind = argv[++i];
    else if (k === '--model') a.model = argv[++i];
    else if (k === '--cpu-threads') a.cpuThreads = Number(argv[++i]);
    else if (k === '--max-hours') a.maxHours = Number(argv[++i]);
    else if (k === '--chunk-minutes') a.chunkMinutes = Number(argv[++i]);
    else if (k === '--playlist') a.playlist = true;
    else if (k === '--part') a.part = Number(argv[++i]);
    else if (k === '--force') a.force = true;
    else if (k === '--title') a.title = argv[++i];
    else die(E.USAGE, '未知参数: ' + k);
  }
  return a;
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, ...(opts.env || {}) } });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '', error: r.error };
}

function probe(file) {
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size', '-of', 'json', file]);
  if (r.code !== 0) return { dur: 0, size: 0, raw: (r.err || '').slice(0, 300) };
  try {
    const j = JSON.parse(r.out).format || {};
    return { dur: Number(j.duration) || 0, size: Number(j.size) || 0, raw: '' };
  } catch (e) { return { dur: 0, size: 0, raw: e.message }; }
}

function ytdlp() { return fs.existsSync(YTDLP_LOCAL) ? YTDLP_LOCAL : 'yt-dlp'; }

function fetchUrl(url, a) {
  const r = run(ytdlp(), ['-J', '--no-warnings', '--skip-download', url]);
  if (r.code !== 0) die(E.FETCH, 'E_FETCH 取元数据失败（原文前 300 字）:\n' + (r.err || r.out || '').slice(0, 300));
  let info;
  try { info = JSON.parse(r.out); } catch (e) { die(E.FETCH, 'E_FETCH 元数据不是 JSON: ' + e.message); }
  const entries = Array.isArray(info.entries) ? info.entries.filter(Boolean) : [];
  const pCount = entries.length || info.playlist_count || 1;
  // ★ --playlist：逐个 P 跑（把自己当 worker 再调一次，每个 P 独立目录/索引）
  if (pCount > 1 && a.playlist) {
    const codes = [];
    for (let n = 1; n <= pCount; n++) {
      const sub = argv.filter((x, i, arr) => x !== '--playlist' && !(arr[i - 1] === '--part'));
      // 去掉可能残留的 --part 值
      const cleaned = [];
      for (let i = 0; i < sub.length; i++) {
        if (sub[i] === '--part') { i++; continue; }
        cleaned.push(sub[i]);
      }
      cleaned.push('--part', String(n));
      console.log(`[playlist] P${n}/${pCount} 开始`);
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...cleaned], { stdio: 'inherit' });
      codes.push(r.status);
      console.log(`[playlist] P${n}/${pCount} 结束 exit=${r.status}`);
    }
    const bad = codes.filter((c) => c !== 0);
    process.exit(bad.length ? bad[0] : 0);
  }

  let target = info;
  if (pCount > 1) {
    if (a.part == null && !a.playlist) die(E.MULTIPART, `E_MULTIPART 这是多P/合集（共 ${pCount} P）。加 --part N 只取一 P，或 --playlist 全取。一个 P 都没下。`);
    if (a.part != null) {
      if (a.part < 1 || a.part > pCount) die(E.USAGE, `E_USAGE --part ${a.part} 越界（共 ${pCount} P）`);
      target = entries[a.part - 1] || die(E.FETCH, 'E_FETCH 取不到第 ' + a.part + ' P');
    }
  }
  return { info, target, pCount, entries };
}

function downloadAudio(url, outTmp) {
  const r = run(ytdlp(), ['-f', 'bestaudio/best', '--no-warnings', '--no-playlist', '-o', path.join(outTmp, 'src.%(ext)s'), url]);
  if (r.code !== 0) die(E.FETCH, 'E_FETCH 取流失败（原文前 300 字）:\n' + (r.err || r.out || '').slice(0, 300));
  const f = fs.readdirSync(outTmp).find((x) => x.startsWith('src.'));
  if (!f) die(E.FETCH, 'E_FETCH 取流完成但没找到音频文件');
  return path.join(outTmp, f);
}

const argv = process.argv.slice(2);

// ★ 越界硬闸：任何身份/凭据参数，一个请求都不发
const joined = argv.join(' ');
if (/--cookies|cookies-from-browser|--username|--password/i.test(joined)) {
  die(E.ACCOUNT, 'E_ACCOUNT 参数里出现凭据类选项（cookies/username/password）。本场景零账号，不发起任何请求。');
}

const a = parseArgs(argv);
if (!a.src) die(E.USAGE, '用法: node 取素材.mjs --src <路径|链接> [--kind auto|file|url] [--model small] [--max-hours 3] [--part N] [--playlist] [--force]');

let src = a.src;
let kind = a.kind;
if (kind === 'auto') kind = /^https?:\/\//i.test(src) ? 'url' : 'file';
if (kind === 'url' && !/^https?:\/\//i.test(src)) die(E.USAGE, 'E_USAGE --kind url 但 --src 不是 http(s) 链接');
if (kind === 'file' && !fs.existsSync(src)) die(E.USAGE, 'E_USAGE 文件不存在: ' + src);

fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(OUT_ROOT, { recursive: true });
const maxSec = a.maxHours * 3600;

// ---- 取流 / 读元数据 ----
let mediaPath = path.resolve(src);
let metaBase = {};
let partIndex = null, partCount = null, collection = false;

if (kind === 'url') {
  const { info, target, pCount } = fetchUrl(src, a);
  partCount = pCount > 1 ? pCount : null;
  partIndex = a.part != null ? a.part : (pCount > 1 ? 1 : null);
  collection = pCount > 1 && a.playlist === true ? false : false;
  const dur = Number(target.duration || info.duration || 0);
  if (dur > maxSec) die(E.TOO_LONG, `E_TOO_LONG 视频 ${Math.round(dur / 60)} 分钟，超过上限 ${a.maxHours} 小时。不下载、不截断、不进索引。`);
  const platform = String(target.extractor_key || info.extractor_key || 'web').toLowerCase();
  const vid = String(target.id || info.id || 'x');
  const id = safe(`${platform}-${vid}${partIndex ? '-p' + partIndex : ''}-${today()}`);
  const dlTmp = path.join(TMP, 'dl-' + id);
  fs.rmSync(dlTmp, { recursive: true, force: true });
  fs.mkdirSync(dlTmp, { recursive: true });
  mediaPath = downloadAudio(target.webpage_url || target.url || src, dlTmp);
  metaBase = {
    id, platform, source: 'url', url: src,
    title: a.title || String(target.title || info.title || id),
    uploader: String(target.uploader || info.uploader || ''),
    durationSec: Math.round(dur),
    publishedAt: String(target.upload_date || info.upload_date || ''),
    partIndex, partCount,
  };
} else {
  const id = safe(`${path.basename(src, path.extname(src))}-${today()}`);
  metaBase = { id, platform: 'local', source: 'file', path: path.resolve(src), title: a.title || path.basename(src), uploader: '', durationSec: 0, publishedAt: '' };
}

const id = metaBase.id;
const dir = path.join(OUT_ROOT, id);

// ---- 音频体检（★ 先体检再建目录：E_AUDIO / E_TOO_LONG 不留空壳）----
const p = probe(mediaPath);
if (p.dur <= 0) die(E.AUDIO, 'E_AUDIO 音频读不出时长（0 秒 / 空文件 / 格式解不了）: ' + p.raw);
if (p.dur > maxSec) die(E.TOO_LONG, `E_TOO_LONG 时长 ${Math.round(p.dur / 60)} 分钟 > 上限 ${a.maxHours} 小时。不处理、不截断。`);

fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(dir, 'parts'), { recursive: true });
metaBase.durationSec = metaBase.durationSec || Math.round(p.dur);

const cmdlineClean = ['取素材.mjs', ...argv].map((x) => String(x)).join(' ');
const metaPath = path.join(dir, 'meta.json');
let meta = {
  schema: 1, ...metaBase, collectedAt: nowIso(), audioBytes: p.size,
  asr: { model: a.model, device: 'cpu', computeType: 'int8', lang: 'zh', elapsedSec: null, audioSec: Math.round(p.dur) },
  segments: 0, cmdline: cmdlineClean, status: 'pending', files: [],
};
try { fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1), 'utf8'); } catch (e) { die(E.WRITE, 'E_WRITE 写 meta.json 失败: ' + e.message); }
console.log(`[目录] ${id}`);
console.log(`[音频] ${p.dur.toFixed(1)}s  ${(p.size / 1048576).toFixed(1)}MB  ${mediaPath}`);

// ---- 转写 ----
if (!fs.existsSync(PY)) die(E.ASR, 'E_ASR 找不到 ASR 解释器: ' + PY);
const t0 = Date.now();
const tr = run(PY, [path.join(HERE, '转写.py'), '--src', mediaPath, '--out', dir, '--model', a.model, '--cpu-threads', String(a.cpuThreads), '--chunk-minutes', String(a.chunkMinutes), ...(a.force ? ['--force'] : [])], { env: { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
const elapsed = (Date.now() - t0) / 1000;
process.stdout.write(tr.out || '');
if (tr.err) process.stderr.write(tr.err);
const mSum = /SUMMARY (\{.*\})/.exec(tr.out || '');
let summary = null;
if (mSum) { try { summary = JSON.parse(mSum[1]); } catch { } }
if (tr.code !== 0 && tr.code !== E.PARTIAL) {
  meta.status = 'failed';
  try { fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1), 'utf8'); } catch { }
  const doneCount = (summary && Array.isArray(summary.partsDone)) ? summary.partsDone.length : 0;
  if (!doneCount) {
    // 一段都没成 = 这条不是可转写素材：不留空壳目录冒充素材（失败痕迹只写进 自检 目录下的记录）
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      console.log('[清理] 0 段可用 → 不留半成品目录 ' + id);
    } catch (e) { console.log('[清理失败] ' + e.message); }
  }
  die(E.ASR, 'E_ASR 转写失败（退出码 ' + tr.code + '）');
}

const partial = tr.code === E.PARTIAL || (summary && summary.partsFailed && summary.partsFailed.length > 0);
meta.asr.elapsedSec = Math.round(elapsed);
meta.status = partial ? 'partial' : 'ok';
try { fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1), 'utf8'); } catch (e) { die(E.WRITE, 'E_WRITE 更新 meta.json 失败: ' + e.message); }

// ---- 出素材 ----
const out = run(process.execPath, [path.join(HERE, '出素材.mjs'), '--dir', dir], { env: { PYTHONIOENCODING: 'utf-8' } });
process.stdout.write(out.out || '');
if (out.code !== 0) die(out.code === 6 ? E.ASR : E.WRITE, 'E_WRITE 素材写出失败（退出码 ' + out.code + '）:' + (out.err || '').slice(0, 300));

// ---- 收尾：meta.files ----
try {
  const files = fs.readdirSync(dir).filter((f) => f !== 'parts');
  const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const j = JSON.parse(fs.readFileSync(path.join(dir, '内容.json'), 'utf8'));
  m.segments = j.segments.length;
  m.files = files;
  m.asr.audioSec = Math.round(p.dur);
  fs.writeFileSync(metaPath, JSON.stringify(m, null, 1), 'utf8');
  console.log(`[完成] status=${m.status} 段=${m.segments} 耗时=${meta.asr.elapsedSec}s  RTF=${(meta.asr.elapsedSec / Math.max(1, p.dur)).toFixed(3)}`);
} catch (e) { die(E.WRITE, 'E_WRITE 收尾失败: ' + e.message); }

if (!a.force) { try { fs.rmSync(path.join(TMP, 'dl-' + id), { recursive: true, force: true }); } catch { } }
process.exit(partial ? E.PARTIAL : 0);