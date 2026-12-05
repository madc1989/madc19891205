// 查.mjs —— 在已采素材里按词检索（命中给 路径:行号:上下文）
// 用法: node 查.mjs "<词>" [--json] [--root <目录>]
// 退出码: 0 有命中 / 1 无命中 / 2 用法
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENE = path.dirname(HERE);

const argv = process.argv.slice(2);
let word = null, json = false, root = path.join(SCENE, '收集');
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === '--json') json = true;
  else if (k === '--root') root = argv[++i];
  else if (!word) word = k;
  else { console.error('多给了参数: ' + k); process.exit(2); }
}
if (!word) { console.error('用法: node 查.mjs "<词>" [--json] [--root <目录>]'); process.exit(2); }

const hits = [];
function walk(d) {
  let ents = [];
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'parts') walk(p); }
    else if (/^(内容|摘要)\.md$/.test(e.name)) {
      let lines = [];
      try { lines = fs.readFileSync(p, 'utf8').split(/\r?\n/); } catch { continue; }
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(word.toLowerCase())) {
          hits.push({ file: path.relative(root, p).replace(/\\/g, '/'), line: i + 1, text: lines[i].trim() });
        }
      }
    }
  }
}
walk(root);

if (json) { console.log(JSON.stringify({ word, count: hits.length, hits }, null, 1)); }
else {
  if (!hits.length) console.log(`没有命中: ${word}`);
  for (const h of hits) console.log(`${h.file}:${h.line}: ${h.text}`);
  if (hits.length) console.log(`—— ${hits.length} 处命中`);
}
process.exit(hits.length ? 0 : 1);