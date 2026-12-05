#!/usr/bin/env node
/**
 * 待改.mjs —— 改动归一·视图（只读台账，只写 _改动.md）
 *
 * 正本只有台账：change:true（发单时主张要改）+ done:{at,by}（回执带 --已改）。
 * 这个工具只把两态渲染成给人看的视图（还没改完 / 已改），⛔ 不写台账、不碰 `_进化记录.md`。
 *
 * 用法：
 *   node 工具\待改.mjs                 # 全量 → _共享记忆\_改动.md
 *   node 工具\待改.mjs --since 7d      # 只列近 7 天
 *   node 工具\待改.mjs --json          # 只打印两段计数
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('✗ 没设 DSH_HOME。台账会读到另一棵树（2026-11-27 踩过）。')
  process.exit(1)
}
const MEM = real(process.env.DSH_SCENE_MEMORY || path.join(process.env.DSH_HOME, '场景'))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const OUT = path.join(SHARED, '_改动.md')

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const sinceRaw = (() => { const i = argv.indexOf('--since'); return i >= 0 ? String(argv[i + 1] || '') : '' })()
const sinceDays = (() => { const m = /^(\d{1,3})d$/.exec(sinceRaw); return m ? Number(m[1]) : 0 })()

const now = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const ts = (at) => { const t = Date.parse(String(at || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? t : 0 }
const ageDays = (at) => { const t = ts(at); return t ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : 0 }
const firstSentence = (s) => {
  const x = String(s || '').replace(/\s+/g, ' ').trim()
  const m = /^(.{1,80}?)(?:[。！？；]|$)/.exec(x)
  const head = (m ? m[1] : x).trim()
  return head.length > 80 ? head.slice(0, 80) + '…' : head
}

if (!fs.existsSync(LEDGER)) { console.error('台账不存在：' + LEDGER); process.exit(1) }
const all = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
const changes = all.filter((r) => r.change === true)
const isDone = (r) => Boolean(r.done || r.closed)
const cutoff = sinceDays ? Date.now() - sinceDays * 86400000 : 0
const inWindow = (r) => (cutoff ? ts(r.at) >= cutoff : true)

const open = changes.filter((r) => !isDone(r) && inWindow(r)).sort((a, b) => ts(a.at) - ts(b.at))
const done = changes.filter((r) => isDone(r) && inWindow(r))
  .sort((a, b) => ts((b.done && b.done.at) || (b.closed && b.closed.at) || b.at) - ts((a.done && a.done.at) || (a.closed && a.closed.at) || a.at))
  // 2026-11-29 机主定：已改**全量攒着**，不再截 50 条（同 待问.mjs，以后一起搬）。
  // ⚠ 旧的 `.slice(-50)` 在降序数组上取尾 = 留**最老**的 50 条，丢的是最近的。

const id8 = (r) => String(r.id || '').slice(0, 8)
// 拆单显示（2026-11-29）：父单行尾「拆 N 路 · M 路已回执」；全回 ⇒ 待销账；父单已销 ⇒ ✅已销账@时间。
// ⛔ 只显示，不自动给父单写 ack/done。
const splitTagOf = (r) => {
  const ch = all.filter((x) => x.kind === '派单' && x.splitFrom === r.id)
  if (!ch.length) return ''
  const rep = ch.filter((x) => x.ack || x.closed).length
  let tag = '  拆 ' + ch.length + ' 路 · ' + rep + ' 路已回执' + (rep === ch.length ? ' ⇒ 待销账' : '')
  if (r.ack || r.closed) tag += ' · ✅已销账@' + ((r.ack && r.ack.at) || (r.closed && r.closed.at))
  return tag
}
const lineOpen = (r) => `- [${id8(r)}] ${r.at || '?'} · ${r.from || '?'} · 主张改 · 未改完 · 「${firstSentence(r.text)}」` + splitTagOf(r)
const lineDone = (r) => {
  const at = (r.done && r.done.at) || (r.closed && r.closed.at) || r.at || '?'
  const who = (r.done && r.done.by) || (r.closed && ('作废·' + (r.closed.by || ''))) || '?'
  const tag = r.done ? ('已改 ' + String(at).slice(11)) : ('作废 ' + String(at).slice(11))
  return `- [${id8(r)}] ${r.at || '?'} · ${r.from || '?'} · ${tag}（${who}） · 「${firstSentence(r.text)}」` + splitTagOf(r)
}

const md = [
  '# 改动 · 还没改完（自动生成，⛔ 别手改）',
  '',
  `> 生成：${now()}${sinceDays ? ` · 只看近 ${sinceDays} 天` : ' · 全量'} ｜ 源：\`_派单台账.jsonl\`（只读）`,
  '> 正本只有台账：发单 `--改动` 落 `change:true`；回执 `--已改` 落 `done:{at,by}`。没有「待验」层。',
  '',
  `## 还没改完（${open.length} 条）`,
  ...(open.length ? open.map(lineOpen) : ['（无）']),
  '',
  `## 已改（${done.length} 条）`,
  ...(done.length ? done.map(lineDone) : ['（无）']),
  '',
]

if (asJson) {
  console.log(JSON.stringify({ at: now(), ledger: LEDGER, open: open.length, done: done.length, sinceDays }, null, 2))
  process.exit(0)
}

fs.mkdirSync(SHARED, { recursive: true })
fs.writeFileSync(OUT, md.join('\n'), 'utf8')
console.log('✓ ' + OUT)
console.log('  还没改完 ' + open.length + ' 条 ｜ 已改 ' + done.length + ' 条' + (sinceDays ? '（近 ' + sinceDays + ' 天）' : '') + ' ｜ 台账 change 共 ' + changes.length + ' 条')
if (open.length) {
  for (const r of open.slice(0, 5)) console.log('   · ' + lineOpen(r).slice(2))
  if (open.length > 5) console.log('   … 另 ' + (open.length - 5) + ' 条见文件')
}
process.exit(0)
