#!/usr/bin/env node
/**
 * 未结.mjs —— 「未结」一条线：ask 未答 / 改动未改完 / 派单未回执（只读台账）
 *
 * 为什么要有它：问句、改动、没回执的派单散在三个视图里；开工时只想知道「我这摊还有多少没结局」。
 * 三类合并成一张按场景分组的表，一单只进一类（优先级 ask > 改动 > 未回执），⛔ 不重复计数。
 *
 * 用法：
 *   node 工具\未结.mjs                    # 全量 → _共享记忆\_未结.md
 *   node 工具\未结.mjs --for 建造          # 只出建造那一段（认中文名/面板 id）
 *   node 工具\未结.mjs --for bd-ai --json  # 只打计数
 *
 * ⛔ 只读：不写台账、不销账、不改任何单的状态。唯一写入是 _未结.md（--json 时连它也不写）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('✗ 没设 DSH_HOME。台账会读到另一棵树（2026-11-27 踩过）。')
  process.exit(2)
}
const MEM = real(process.env.DSH_SCENE_MEMORY || path.join(process.env.DSH_HOME, '场景'))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const OUT = path.join(SHARED, '_未结.md')
const SCEN_DIR = path.join(ROOT, '外壳', 'scenarios')

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const forRaw = (() => { const i = argv.indexOf('--for'); return i >= 0 ? String(argv[i + 1] || '').trim() : '' })()

const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const now = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const ts = (at) => { const t = Date.parse(String(at || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? t : 0 }
const ageDays = (at) => { const t = ts(at); return t ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : 0 }
const hhmm = (at) => String(at || '').slice(11, 16) || '?'
const firstSentence = (s) => {
  const x = String(s || '').replace(/\s+/g, ' ').trim()
  const m = /^(.{1,80}?)(?:[。！？；]|$)/.exec(x)
  const head = (m ? m[1] : x).trim()
  return head.length > 80 ? head.slice(0, 80) + '…' : head
}

/* --for：与 预读 同一套认名（中文名 / 场景 id / 面板 id），认不出就报错退出 2 */
function sceneNameOf(x) {
  const v = String(x || '').trim()
  if (!v) return ''
  if (!fs.existsSync(SCEN_DIR)) return ''
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { continue }
    if (j.id === v || j.name === v) return j.name
    if ((j.panels || []).some((p) => p.id === v)) return j.name
  }
  return ''
}
const forMe = forRaw ? sceneNameOf(forRaw) : ''
if (forRaw && !forMe) {
  console.error('✗ --for 认不出「' + forRaw + '」：给中文场景名（建造）或面板 id（bd-ai）。')
  process.exit(2)
}

if (!fs.existsSync(LEDGER)) { console.error('台账不存在：' + LEDGER); process.exit(2) }
const rows = read(LEDGER).split(/\r?\n/).filter((l) => l.trim())
  .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)

const isAskOpen = (r) => r.kind === '派单' && r.ask === true && !r.ack && !r.closed
// 改动未改完：不看 ack —— 回了话但没打 --已改，仍是「未改完」（行里会写「已回话·未打 --已改」）
const isChangeOpen = (r) => r.kind === '派单' && r.change === true && !r.done && r.ask !== true && !r.closed
const isSilenceOpen = (r) => r.kind === '派单' && r.change !== true && r.ask !== true && !r.ack && !r.closed
const kindOf = (r) => (isAskOpen(r) ? 'ask' : isChangeOpen(r) ? 'change' : 'silence')
const open = rows.filter((r) => isAskOpen(r) || isChangeOpen(r) || isSilenceOpen(r))

const byScene = new Map()
for (const r of [...open].sort((a, b) => ts(b.at) - ts(a.at))) {
  const sc = String(r.scene || r.to || '?')
  if (forMe && sc !== forMe) continue
  if (!byScene.has(sc)) byScene.set(sc, [])
  byScene.get(sc).push(r)
}

const order = { ask: 0, change: 1, silence: 2 }
const label = { ask: '[ask]', change: '[改]', silence: '[未回]' }
const statusOf = (r) => {
  const k = kindOf(r)
  if (k === 'ask') return '等答复'
  if (k === 'change') return r.ack ? '已回话·未打 --已改' : '未回话·未打 --已改'
  return '未回执'
}
const lineOf = (r) => `- ${label[kindOf(r)]} ${String(r.id || '').slice(0, 8)} ${hhmm(r.at)} ${statusOf(r)} · 第 ${ageDays(r.at)} 天 ·「${firstSentence(r.text)}」`

const count = (list) => ({
  ask: list.filter((r) => kindOf(r) === 'ask').length,
  change: list.filter((r) => kindOf(r) === 'change').length,
  silence: list.filter((r) => kindOf(r) === 'silence').length,
})
const all = [...byScene.values()].flat()
const total = count(all)
const sceneCount = (list) => {
  const c = count(list)
  const parts = []
  if (c.ask) parts.push('ask ' + c.ask)
  if (c.change) parts.push('改动 ' + c.change)
  if (c.silence) parts.push('未回执 ' + c.silence)
  return list.length + ' 条：' + (parts.join(' · ') || '0')
}

const groups = [...byScene.entries()]
  .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh'))
  .map(([sc, list]) => {
    list.sort((a, b) => (order[kindOf(a)] - order[kindOf(b)]) || (ts(b.at) - ts(a.at)))
    return { scene: sc, list }
  })

if (asJson) {
  const bySceneObj = {}
  for (const g of groups) bySceneObj[g.scene] = g.list.length
  console.log(JSON.stringify({ at: now(), total: all.length, ask: total.ask, change: total.change, silence: total.silence, byScene: bySceneObj }, null, 2))
  process.exit(0)
}

const md = [
  '# 未结 · 发出去了还没有结局的单（自动生成，⛔ 别手改）',
  '',
  `> 生成：${now()}${forMe ? ' · 只看「' + forMe + '」' : ' · 全量'} ｜ 源：\`_派单台账.jsonl\`（只读）`,
  '> 未结 = 发出去了还没有结局。三类：ask 等答复 / 改动等 --已改 / 派单等回执。一单只进一类。',
  '',
  `共 ${all.length} 条（ask ${total.ask} · 改动 ${total.change} · 未回执 ${total.silence}）`,
  '',
]
for (const g of groups) {
  md.push(`## ${g.scene}（${sceneCount(g.list)}）`)
  for (const r of g.list) md.push(lineOf(r))
  md.push('')
}
if (!groups.length) md.push('（没有未结的单）', '')

/* ★2026-12-01★ 最近结账（只读 closed，⛔ 不进上面的未结计数）
   为什么要有：close 掉的单从不进任何视图 ⇒ 进化（S1 读 _未结.md）连「有这几条」都看不见，
   更归纳不出「为什么一批单没回执」。这是给它看的料，不是给催单用的。 */
const sinceClosed = Date.now() - 7 * 86400000
const tsOf = (s) => { const t = Date.parse(String(s || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? t : 0 }
const done7 = rows
  .filter((r) => r.closed && tsOf(r.closed.at) >= sinceClosed)
  .sort((a, b) => tsOf(b.closed.at) - tsOf(a.closed.at))
if (done7.length) {
  md.push('---', '')
  md.push('## 最近 7 天结账（' + done7.length + ' 条）—— ⛔ 不是未结，是给进化看的料', '')
  md.push('> 已 `--close` 销账（作废，或「做过但没回执」），**不计入上面的未结数**。')
  md.push('> 看它们是为了归纳「为什么一批单走到结账」，⛔ 不是去催谁。', '')
  for (const r of done7) {
    const why = String((r.closed && r.closed.reason) || '').replace(/\s+/g, ' ')
    md.push(`- ${r.closed.kind || '?'} ${String(r.id || '').slice(0, 8)} 结于 ${String(r.closed.at || '').slice(5, 16)} · ${r.closed.by || '?'} · ${String(r.scene || r.to || '?')} · 「${why.length > 46 ? why.slice(0, 46) + '…' : why}」`)
  }
  md.push('')
}

fs.mkdirSync(SHARED, { recursive: true })
fs.writeFileSync(OUT, md.join('\n'), 'utf8')
console.log('✓ ' + OUT)
console.log(`  共 ${all.length} 条（ask ${total.ask} · 改动 ${total.change} · 未回执 ${total.silence}）` + (forMe ? ` ｜ 只看：${forMe}` : ''))
for (const g of groups.slice(0, 4)) console.log(`   · ${g.scene}：${sceneCount(g.list)}`)
process.exit(0)
