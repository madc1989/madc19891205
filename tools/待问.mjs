#!/usr/bin/env node
/**
 * 待问.mjs —— ASK 归一·视图（只读台账，只写 _ASK.md）
 *
 * 为什么要有它：问句散在三处（卡点 / 待机主确认 / 场景记忆 §五+§〇），
 *   只有一处能销账。归一后「问」全在 `_派单台账.jsonl`，这个工具只做一件事：
 *   把台账里的 ask 行渲染成给人看的视图（等答复 / 已答），⛔ 不写台账、不碰旧两个 md。
 *
 * 用法：
 *   node 工具\待问.mjs                 # 全量 → _共享记忆\_ASK.md
 *   node 工具\待问.mjs --since 7d      # 只列近 7 天的 ask
 *   node 工具\待问.mjs --json          # 只打印两段计数（给脚本吃）
 *
 * 判据（需求 §四-1/2）：
 *   · 提一条 ask ⇒ 台账多一行 ask:true/from/need，`派单.mjs --ask --list` 能看见；
 *   · 回一条 `--reply <id>` ⇒ 该行 ack 非空 ⇒ 从这里掉进「已答」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('✗ 没设 DSH_HOME。台账会读到另一棵树（2026-11-27 踩过）。')
  process.exit(1)
}
const MEM = real(process.env.DSH_SCENE_MEMORY || path.join(process.env.DSH_HOME, '场景'))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const OUT = path.join(SHARED, '_ASK.md')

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
  return head.length > 80 ? head.slice(0, 80) + '…' : head + (m && /[。！？；]/.test(m[0]) ? '。' : '')
}

if (!fs.existsSync(LEDGER)) { console.error('台账不存在：' + LEDGER); process.exit(1) }
const all = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
const asks = all.filter((r) => r.ask === true)
const isClosed = (r) => Boolean(r.ack || r.closed)
const cutoff = sinceDays ? Date.now() - sinceDays * 86400000 : 0
const inWindow = (r) => (cutoff ? ts(r.at) >= cutoff : true)

const open = asks.filter((r) => !isClosed(r) && inWindow(r)).sort((a, b) => ts(a.at) - ts(b.at))
const closed = asks.filter((r) => isClosed(r) && inWindow(r))
  .sort((a, b) => ts((b.ack && b.ack.at) || (b.closed && b.closed.at) || b.at) - ts((a.ack && a.ack.at) || (a.closed && a.closed.at) || a.at))
  // 2026-11-29 机主定：已答**全量攒着**，不再截 50 条（以后要搬到别处）。
  // ⚠ 旧的 `.slice(-50)` 其实是在降序数组上取尾 —— 留的是**最老**的 50 条，不是最近。
  //   全量后这个反了的截断自然消失；要「看最近几条」改用 `--since Nd` 或只看头部。

const id8 = (r) => String(r.id || '').slice(0, 8)
const replyByAsk = new Map()
for (const r of all) if (r.kind === '回执' && r.replyTo) replyByAsk.set(String(r.replyTo), r)

/* 按 need 分段（2026-11-29 · 机主定：机主只看第一段）
   md → 等机主；cmd → 等命令台；中文场景名 → 等 <场景>；空/认不出 → need 未标
   ⛔ need 空绝不许进「等机主」。 */
const SCEN_DIR = path.join(ROOT, '外壳', 'scenarios')
const sceneNames = new Set()
try {
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(fs.readFileSync(path.join(SCEN_DIR, f), 'utf8')) } catch (e) { continue }
    if (j.name) sceneNames.add(j.name)
  }
} catch (e) { }
const bucketOf = (r) => {
  const n = String(r.need || '').trim()
  if (n === 'md') return 'md'
  if (n === 'cmd') return 'cmd'
  if (n && sceneNames.has(n)) return 'scene:' + n
  return 'none'
}
const upgradeOf = (r) => { const m = /升级自\s*([0-9a-f]{8})/i.exec(String(r.text || '')); return m ? m[1].toLowerCase() : '' }
const lineOpen = (r) => {
  const out = [`- [${id8(r)}] ${String(r.at || '').slice(11, 16) || '?'} · 问：${r.from || '?'} · 第 ${ageDays(r.at)} 天 ·「${firstSentence(r.text)}」`]
  const up = upgradeOf(r)
  if (up) out.push('  · 升级自 ' + up)
  return out
}
const lineClosed = (r) => {
  const rep = replyByAsk.get(String(r.id))
  const st = r.ack ? ('答：' + (r.ack.by || '?')) : '作废'
  const at = (r.ack && r.ack.at) || (r.closed && r.closed.at) || r.at || '?'
  const body = r.ack ? ('「' + firstSentence(r.ack.text) + '」') : ('「' + (r.closed && r.closed.reason || '') + '」')
  return `- [${id8(r)}] ${at} · ${st} · 由 ${id8(rep || r)} · ${body}`
}

const mdList = open.filter((r) => bucketOf(r) === 'md')
const cmdList = open.filter((r) => bucketOf(r) === 'cmd')
const noneList = open.filter((r) => bucketOf(r) === 'none')
const sceneGroups = new Map()
for (const r of open) {
  const b = bucketOf(r)
  if (!b.startsWith('scene:')) continue
  const name = b.slice(6)
  if (!sceneGroups.has(name)) sceneGroups.set(name, [])
  sceneGroups.get(name).push(r)
}
const sceneOrder = [...sceneGroups.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh'))

const md = [
  '# ASK · 谁在等谁答（自动生成，⛔ 别手改）',
  '',
  `> 生成：${now()}${sinceDays ? ` · 只看近 ${sinceDays} 天` : ' · 全量'} ｜ 源：\`_派单台账.jsonl\`（只读）`,
  '> ★ 机主只看第一段「等机主」。其余段落是给命令台和各场景看的。',
  '',
  `## 等机主（${mdList.length}）`,
  ...(mdList.length ? mdList.flatMap(lineOpen) : ['（无）']),
  '',
  `## 等命令台（${cmdList.length}）`,
  ...(cmdList.length ? cmdList.flatMap(lineOpen) : ['（无）']),
  '',
  ...sceneOrder.flatMap(([name, list]) => [`## 等 ${name}（${list.length}）`, ...list.flatMap(lineOpen), '']),
  `## need 未标（${noneList.length}）`,
  ...(noneList.length ? noneList.flatMap(lineOpen) : ['（无）']),
  '',
  `## 已答（${closed.length}）`,
  ...(closed.length ? closed.map(lineClosed) : ['（无）']),
  '',
]

if (asJson) {
  console.log(JSON.stringify({
    at: now(), ledger: LEDGER, open: open.length, closed: closed.length, sinceDays,
    byNeed: { md: mdList.length, cmd: cmdList.length, others: open.length - mdList.length - cmdList.length },
  }, null, 2))
  process.exit(0)
}

fs.mkdirSync(SHARED, { recursive: true })
fs.writeFileSync(OUT, md.join('\n'), 'utf8')
console.log('✓ ' + OUT)
console.log('  等机主 ' + mdList.length + ' ｜ 等命令台 ' + cmdList.length + ' ｜ 等场景 ' + (open.length - mdList.length - cmdList.length - noneList.length)
  + ' ｜ need 未标 ' + noneList.length + ' ｜ 已答 ' + closed.length)
if (mdList.length) {
  for (const r of mdList.slice(0, 3)) console.log('   · [机主] ' + lineOpen(r)[0].slice(2))
}
process.exit(0)
