#!/usr/bin/env node
/**
 * 开工.mjs —— 开工一行：几条消息 / 几件未结 + 自记「上次读到哪」（2026-11-29）
 *
 * 为什么另起一个：`预读.mjs` 的契约是「只读、无副作用」（第 4 环防事故 A）。
 * 状态不能塞进它，否则「我读过预读了」会变成新的自我安慰。所以包装器自己记状态。
 *
 * 用法：
 *   node 工具\开工.mjs                  # 一行（≤2 行 / ≤200 B）
 *   node 工具\开工.mjs --for 建造        # 未结只报建造那一段
 *   node 工具\开工.mjs --json           # {at,total,ask,change,silence,newLedgerRows,newBoardLines,since,scene}
 *   node 工具\开工.mjs --full           # 退回全量（按场景明细 + 指路），不 spawn 别的工具
 *
 * ⛔ 不写台账、不清未读、不派单、不唤醒；唯一写入 = 自己那个 `场景\<场景>\状态\开工.json`。
 * ⛔ 不 spawn `预读.mjs` / `未结.mjs`（Electron 宿主下 process.exit 会吞管道输出）。
 *    未结三类判据与 `未结.mjs` 保持一致 —— 同一段逻辑照抄于此，改一处必须同步改另一处。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { wsOf } from './_场景根.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('✗ 没设 DSH_HOME（会读到另一棵树）。')
  process.exit(2)
}
const MEM = real(process.env.DSH_SCENE_MEMORY || path.join(process.env.DSH_HOME, '场景'))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const BOARD = path.join(SHARED, '_跨场景通知.md')
const SCEN_DIR = path.join(ROOT, '外壳', 'scenarios')

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const full = argv.includes('--full')
const forRaw = (() => { const i = argv.indexOf('--for'); return i >= 0 ? String(argv[i + 1] || '').trim() : '' })()

const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const now = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const hm = () => String(now()).slice(11, 16)
const ts = (at) => { const t = Date.parse(String(at || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? t : 0 }

/* 场景认名（中文名 / 场景 id / 面板 id） */
function sceneNameOf(x) {
  const v = String(x || '').trim()
  if (!v || !fs.existsSync(SCEN_DIR)) return ''
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { continue }
    if (j.id === v || j.name === v) return j.name
    if ((j.panels || []).some((p) => p.id === v)) return j.name
  }
  return ''
}
const forMe = forRaw ? sceneNameOf(forRaw) : ''
if (forRaw && !forMe) {
  console.error('✗ --for 认不出「' + forRaw + '」：给中文场景名或面板 id。')
  process.exit(2)
}

/* 自己是谁：DSH_SESSION_ID → 面板 sessionId → 场景名。认不出就是空（不落盘） */
function selfScene() {
  const sid = String(process.env.DSH_SESSION_ID || '').trim()
  if (!sid || !fs.existsSync(SCEN_DIR)) return ''
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { continue }
    if ((j.panels || []).some((p) => p.sessionId === sid)) return j.name
  }
  return ''
}

const rows = read(LEDGER).split(/\r?\n/).filter((l) => l.trim())
  .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
const ledgerRows = read(LEDGER).split(/\r?\n/).filter((l) => l.trim()).length
const boardLines = read(BOARD).split(/\r?\n/).filter((l) => l.trim()).length

/* 未结三类 —— 与 未结.mjs 同一口径（改动不看 ack） */
const isAskOpen = (r) => r.kind === '派单' && r.ask === true && !r.ack && !r.closed
const isChangeOpen = (r) => r.kind === '派单' && r.change === true && !r.done && r.ask !== true && !r.closed
const isSilenceOpen = (r) => r.kind === '派单' && r.change !== true && r.ask !== true && !r.ack && !r.closed
const kindOf = (r) => (isAskOpen(r) ? 'ask' : isChangeOpen(r) ? 'change' : 'silence')
const open = rows.filter((r) => isAskOpen(r) || isChangeOpen(r) || isSilenceOpen(r))
const scoped = forMe ? open.filter((r) => String(r.scene || r.to || '') === forMe) : open
const count = (list) => ({
  ask: list.filter((r) => kindOf(r) === 'ask').length,
  change: list.filter((r) => kindOf(r) === 'change').length,
  silence: list.filter((r) => kindOf(r) === 'silence').length,
})
const c = count(scoped)

const selfSc = selfScene()
// ★2026-11-29 修①：状态按 --for 定位 —— 否则 `--for 建造` 会读写「我」那份，
//   出现「命令的 --for 建造 写进命令状态、建造那份停在旧时间」的错对象问题。
const targetScene = forMe || selfSc
// 2026-12-01 P0：状态目录走 wsOf —— 已迁移的场景写新根，未迁移的仍写旧根（标记文件判据）
const stateDir = targetScene ? path.join(wsOf(path.join(MEM, targetScene)), '状态') : ''
const stateFile = stateDir ? path.join(stateDir, '开工.json') : ''
let prev = null
if (stateFile && fs.existsSync(stateFile)) { try { prev = JSON.parse(read(stateFile)) } catch (e) { prev = null } }
const hasBase = Boolean(prev) && Number.isFinite(Number(prev.ledgerRows)) && Number.isFinite(Number(prev.boardLines))
// ★修②：无状态 ⇒ 报「增量不可算（无状态）」，⛔ 不拿别人状态填 0、也不假装首次就是 +N
const newLedger = hasBase ? Math.max(0, ledgerRows - Number(prev.ledgerRows)) : null
const newBoard = hasBase ? Math.max(0, boardLines - Number(prev.boardLines)) : null
const since = hasBase && prev.at ? String(prev.at).slice(11, 16) : ''

if (asJson) {
  console.log(JSON.stringify({
    at: now(), total: scoped.length, ask: c.ask, change: c.change, silence: c.silence,
    newLedgerRows: newLedger, newBoardLines: newBoard, since: prev && prev.at ? prev.at : null,
    scene: targetScene || null, hasState: hasBase,
  }, null, 2))
  if (targetScene) writeState()
  process.exit(0)
}

function writeState() {
  try {
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(stateFile, JSON.stringify({ at: now(), ledgerRows, boardLines, total: open.length }, null, 1), 'utf8')
  } catch (e) { /* 状态写失败不影响输出 */ }
}

const head = '开工 ' + hm() + ' · 未结 ' + scoped.length + '（ask ' + c.ask + '·改 ' + c.change + '·未回 ' + c.silence + '）'
let deltaText
if (!hasBase) deltaText = '增量不可算（无状态）'
else if (newLedger === 0 && newBoard === 0) deltaText = '自 ' + since + ' 起 0 条新'
else deltaText = '自 ' + since + ' 起 台账 +' + newLedger + ' 行 / 看板 +' + newBoard + ' 行'
// ③ 括号配平：尾巴要么整条加、要么不加，⛔ 不许按字节砍到括号中间
const tail = ' → 明细：_未结.md（--for ' + (forMe || targetScene || '<场景>') + ' 看自己的段）'
const balanced = (s) => s.split('（').length === s.split('）').length && s.split('(').length === s.split(')').length
let line = head + ' · ' + deltaText + tail
if (Buffer.byteLength(line, 'utf8') > 200) line = head + ' · ' + deltaText
if (!balanced(line)) line = head + ' · ' + deltaText
if (Buffer.byteLength(line, 'utf8') > 200) line = head + ' · ' + deltaText.replace(/（[^）]*）/g, '')

if (full) {
  console.log(line)
  const byScene = new Map()
  for (const r of scoped) {
    const s = String(r.scene || r.to || '?')
    byScene.set(s, (byScene.get(s) || 0) + 1)
  }
  console.log('  ' + [...byScene.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => s + ' ' + n).join(' · ')
    + ' ｜ 明细看 _未结.md / 全量消息跑 预读.mjs')
} else {
  console.log(line)
}
if (targetScene) writeState()
process.exit(0)