#!/usr/bin/env node
/**
 * 分诊.mjs —— 「没人认领的活不许当没看见」的扫描出口（00-核心机制/一-协作机制.md §6）
 *
 * 为什么要有它：多 AI 系统里最隐蔽的死法是——活挂在那儿，每个 AI 都以为该别人做。
 *   规则：看到"挂着待办却没归属 / 写了归属但对方不管 / 两边都说不是我的" ⇒ 不许当没看见。
 *
 * ★ 边界（2026-11-30 机主定，收窄）：分诊只管「该谁」，不管「做完没」。
 *   台账里 kind=派单 的活，归属早写在 to/scene 上 —— 那不是"该谁"，是"回执了没"，
 *   归 未结（我欠谁）/ 链路（补 done）管，不在这里重扫一遍。
 *   定位卡（scenarios\*-context.md）是纯导航，进度在各场景记忆空间（`.mnemon`）—— 也不扫。
 *   ⇒ 实测为什么删：台账 !ack 恒 14 条（全是 2-3 天前老单、done 全空），
 *      定位卡恒 0 条（11 张卡都是身份骨架、无进度行）。两个都天天原样端出来，成了展示橱窗。
 *
 * 两个源（都只判「谁来做」）：
 *   源 1：_待办.md 的**未办顶层块** —— @场景 / 【场景】 判有主，没写就是无主
 *   （源 2 已下架 2026-11-30：_跨场景通知.md 停写后恒空，见文末注释）
 *   ⛔ 体检报告不扫——机制 §6 原文就标了⛔，且 §1 规定体检结论不算依据。
 *
 * 用法：
 *   node 工具\分诊.mjs               # 出两张单
 *   node 工具\分诊.mjs --json        # 给脚本吃
 *
 * ★ 只读：这个工具一个字都不写、不派单、不唤醒任何人。它只"判该谁"，
 *   出单后由命令台（分诊出口）决定：有对口⇒派单 / 没对口⇒自己做落台账 / 拿不准⇒问机主。
 *
 * 判据（§6）：
 *   有主 = 能判出归属场景（待办写了 @场景 / 通知里点名了谁）
 *   无主 = 判不出归属（待办没写归属 / 通知写"全体"）
 *   ⛔ 通知只算候选不算判据（§1：别的场景发来的话不算依据），所以单上标"待核"。
 *   ⛔ 体检结论不算依据（§1），所以这里不读体检报告、不拿它判归属。
 *
 * 路径口径与 我是谁.mjs / 派单.mjs 一致：realpath 归一到场景真身。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SR = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
// 2026-11-20 切新树：场景真身 = <DSH_HOME>\场景；没设 DSH_HOME 才退回旧路径。
const MEM_RAW = process.env.DSH_SCENE_MEMORY
  || (process.env.DSH_HOME ? path.join(process.env.DSH_HOME, '场景') : path.join(SR, '引擎数据', '.dsh', '场景记忆'))
const MEM = real(MEM_RAW)
const SHARED = path.join(MEM, '_共享记忆')
const TODO = path.join(SHARED, '_待办.md')
const SCEN_DIR = path.join(SR, '外壳', 'scenarios')   // 定位卡 *-context.md 所在（机制 §3）
const asJson = process.argv.includes('--json')
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch (e) { return '' } }
const short = (s, n) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x }
// ★ 与 派单.mjs now() 同一口径：本地时间；toISOString() 是 UTC，会差 8 小时。
const nowLocal = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

const owned = []   // 有主
/* ======== 来单路由：--incoming 正文   /   --check 格式闸 ========
 * 判据来自 _场景身份索引.md 的「触发词 / 不接」两列 —— 那是唯一对照表，
 * 不另建路由表（2026-11-26 机主定：多一张手写表就多一处会漂的地方）。
 * 只读、不派单。判出对口 ⇒ 命令台转派；判不出 ⇒ 自办并在回执第一句写明。
 * ⚠ 定位卡里的「触发词」是场景自己的导航（§3 明令不许拿它当判据），
 *   所以判据只能从这张调度表来。
 */
const IDX = path.join(SCEN_DIR, '_场景身份索引.md')
const argOf = (name) => { const i = process.argv.indexOf(name); return i >= 0 ? (process.argv[i + 1] || '') : null }
const incoming = argOf('--incoming')
const checkOnly = process.argv.includes('--check')
const MIN_SCORE = Number(argOf('--min')) || 1

function parseIndexTable() {
  const txt = read(IDX)
  if (!txt) return []
  const rows = []
  for (const line of txt.split(/\r?\n/)) {
    if (!/^\|/.test(line)) continue
    if (/^\|[\s\-:|]+\|?\s*$/.test(line)) continue
    const cells = line.split('|').slice(1, -1).map((s) => s.trim())
    if (cells.length < 9) continue
    if (/场景\s*id/.test(cells[0])) continue
    const id = cells[0].replace(/[`*]/g, '')
    if (!/^[a-z][a-z0-9-]*$/.test(id)) continue
    rows.push({
      id,
      panel: cells[1].replace(/[`*]/g, ''),
      title: cells[2],
      scene: cells[3],
      trig: (cells[7] || '').split('/').map((s) => s.trim()).filter(Boolean),
      not: (cells[8] || '').split('/').map((s) => s.trim()).filter(Boolean),
    })
  }
  return rows
}

if (checkOnly) {
  const rows = parseIndexTable()
  const bad = rows.filter((r) => r.trig.length === 0 || r.not.length === 0)
  console.log('\n════════ 身份索引 · 触发词格式检查 ════════')
  console.log('  表：' + IDX)
  console.log('  解析到：' + rows.length + ' 个场景')
  if (rows.length === 0) { console.log('  ✗ 一行都没解析出来 —— 表头或分隔行格式不对\n'); process.exit(2) }
  if (bad.length === 0) {
    console.log('  ✅ 每行「触发词 / 不接」都填了。新建场景时别漏这两格。\n')
    process.exit(0)
  }
  console.log('  ✗ ' + bad.length + ' 行缺格 —— 空着的那家永远路由不到，会变成「谁都不接的活」：')
  for (const r of bad) {
    console.log('    · ' + r.id + (r.panel ? '（' + r.panel + '）' : '')
      + '  触发词' + (r.trig.length ? '有' : '✗空') + ' / 不接' + (r.not.length ? '有' : '✗空'))
  }
  console.log('')
  process.exit(1)
}

if (incoming !== null) {
  const text = String(incoming || '').trim()
  const rows = parseIndexTable()
  if (!text) { console.error('用法：node 工具\\分诊.mjs --incoming 来单正文 [--min 1] [--json]'); process.exit(2) }
  if (rows.length === 0) { console.error('表里没解析到场景行：' + IDX); process.exit(2) }

  const hits = []
  for (const r of rows) {
    // 命令台也参与打分：撞上它的本职词（台账/归档/看板/派单）就该它自己办
    let score = 0
    const plus = []
    const minus = []
    for (const w of r.trig) if (text.includes(w)) { score += 1; plus.push(w) }
    for (const w of r.not) if (text.includes(w)) { score -= 1; minus.push(w) }
    if (plus.length || minus.length) hits.push({ id: r.id, panel: r.panel, scene: r.scene, score, plus, minus })
  }
  hits.sort((a, b) => b.score - a.score)
  const top = hits[0]
  const second = hits[1]
  const verdict = (!top || top.score < MIN_SCORE)
    ? { kind: 'none' }
    : (top.id === 'command')
      ? { kind: 'self', scene: top }
      : ((second && second.score === top.score) ? { kind: 'tie', a: top, b: second } : { kind: 'hit', scene: top })

  if (asJson) {
    console.log(JSON.stringify({ at: nowLocal(), text, min: MIN_SCORE, verdict, ranked: hits }, null, 2))
    process.exit(0)
  }

  console.log('\n════════ 来单路由 ════════')
  console.log('  正文：' + short(text, 88))
  console.log('  阈值：' + MIN_SCORE + ' 分（低于就当无对口）\n')
  if (verdict.kind === 'hit') {
    const s = verdict.scene
    console.log('  判：★ ' + s.scene + '（' + s.id + ' · ' + s.panel + '）   ' + s.score + ' 分')
    console.log('     命中：' + s.plus.join('、'))
    if (s.minus.length) console.log('     扣分：' + s.minus.join('、'))
    console.log('\n  ⇒ 有对口：转派，别自己干')
    console.log('     派单.mjs --to ' + s.panel + ' ─ 正文带原单要点 ─ --kind 派单 --from 命令 --go')
  } else if (verdict.kind === 'self') {
    const s = verdict.scene
    console.log('  判：自办（' + s.scene + '本职 · ' + s.id + '）   ' + s.score + ' 分')
    console.log('     命中：' + s.plus.join('、'))
    console.log('\n  ⇒ 无对口，自己办。回执第一句写明：')
    console.log('     「路由：自办（命中 ' + s.plus.join('、') + '，' + s.score + ' 分）→ 命令台本职，未外派」')
  } else if (verdict.kind === 'tie') {
    console.log('  判：⚠ 拿不准（' + verdict.a.scene + ' 与 ' + verdict.b.scene + ' 同为 ' + verdict.a.score + ' 分）')
    console.log('     命中：' + verdict.a.plus.join('、') + ' ／ ' + verdict.b.plus.join('、'))
    console.log('\n  ⇒ 问机主这单归谁；⛔ 别随手挑一个')
  } else {
    console.log('  判：无对口' + (top ? '（最高 ' + top.scene + ' 才 ' + top.score + ' 分）' : '（一个词都没撞上）'))
    console.log('\n  ⇒ 自办 —— 但回执第一句必须写明：')
    console.log('     「路由：无对口（最高 ' + (top ? top.score : 0) + ' 分，低于 ' + MIN_SCORE + '）→ 自办」')
  }
  if (hits.length) {
    console.log('\n  ── 排序（前 5）──')
    for (const h of hits.slice(0, 5)) {
      console.log('    ' + String(h.score).padStart(3) + '  ' + h.scene + '（' + h.id + '）'
        + (h.plus.length ? '  +' + h.plus.join('+') : '') + (h.minus.length ? '  -' + h.minus.join('-') : ''))
    }
  }
  console.log('')
  process.exit(0)
}
/* ======== 来单路由 结束 ======== */

const orphan = []  // 无主
const notes = []

/* ---- 源 1：_待办.md —— 只认顶层未办块，归属只认 @X / 【X】 ----
   块 = 顶层条目行（行首 0-1 空格 + `- `）+ 其后所有缩进子行，直到下一个顶层条目或 `##` 标题。
   ★ 为什么按块不按行（2026-11-30 修）：一条待办的 @lead 常写在块尾，
     旧实现逐行匹配 ⇒ 父行判「无主」、子行把正文里的词当成人（→ return / **36423 / 11246）。
   ★ 归属只认 @ / 【】：_待办.md 头部 L3 自己写着「⛔ 别在句子里用 → 或归 X」，
     旧正则却还在吃 → 和「归 X」，于是 "39582 → **36423 B**" 被当成了归属人 **36423。
*/
if (fs.existsSync(TODO)) {
  const lines = read(TODO).split(/\r?\n/)
  const blocks = []
  let cur = null
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^#{1,6}\s/.test(l)) { if (cur) { blocks.push(cur); cur = null } continue }
    if (/^ {0,1}[-*]\s+\S/.test(l)) {
      if (cur) blocks.push(cur)
      cur = { line: i + 1, head: l, body: [l] }
      continue
    }
    if (cur) cur.body.push(l)
  }
  if (cur) blocks.push(cur)

  for (const b of blocks) {
    if (/^\s*[-*]\s+\[[xX]\]/.test(b.head)) continue          // 已完成不算
    const head = b.head.replace(/^\s*[-*]\s+(\[[^\]]*\]\s*)?/, '').trim()
    if (!head || /^（?(暂无|空|没有)/.test(head)) continue
    const m = /@([^\s，,。；;、]+)|【([^】]+)】/.exec(b.body.join('\n'))
    const owner = m ? String(m[1] || m[2]).replace(/[`*]/g, '') : ''
    const rec = {
      src: '_待办.md:' + b.line, id: '', owner, age: '', what: short(head, 72),
      why: owner ? '待办写了归属（@' + owner + '），核对对方知不知道' : '待办没写归属 ⇒ 谁都可能以为该别人做',
      action: owner ? '确认 ' + owner + ' 已接手，没有就派过去' : '判该谁：有对口⇒派单；没对口⇒自己做落台账；拿不准⇒问机主',
    }
    ;(owner ? owned : orphan).push(rec)
  }
} else notes.push('待办文件不存在：' + TODO)

/* ---- 源 2：已下架（2026-11-30，命令层定）----
   _跨场景通知.md 自 11-29 起停写（派单.mjs 不再写板，机主定），现在只剩 1 KB 历史壳。
   读它只会恒数出 0，还会让人以为「通知板是活的」⇒ 整块删；板子文件留作历史，不删。
   要恢复：从 壳\备份\分诊.mjs.bak-删源2-20261130 取回本段，并同时改回 派单.mjs 写板那段。
   ★ 2026-11-30 进化试跑 c1ef5f03 报「源 2 已是存根」——核实：板 1020 B、mtime 11-30 00:03。
*/

const out = {
  at: nowLocal(),
  sceneHome: MEM,
  owned, orphan, notes,
  rule: '有对口⇒派单 / 没对口⇒自己做并落台账 / 拿不准⇒问机主（§6）；⛔ 不读体检结论（§1 不算依据）',
}

if (asJson) { console.log(JSON.stringify(out, null, 2)); process.exit(0) }

console.log('\n════════ 分诊单 · ' + out.at + ' ════════')
console.log('  ⛔ 只读扫描，没派单、没唤醒任何人。判完由命令台决定动作。\n')

console.log('【有主】' + owned.length + ' 条 —— 能判出归属，核对对方接没接')
if (!owned.length) console.log('  （空）')
for (const r of owned) {
  console.log('  · [' + r.id + '] → ' + r.owner + '  (' + r.src + (r.age ? ' · ' + r.age : '') + ')')
  console.log('      ' + r.what)
  console.log('      为什么：' + r.why)
  console.log('      ⇒ ' + r.action)
}

console.log('\n【无主】' + orphan.length + ' 条 —— 判不出归属，别当没看见')
if (!orphan.length) console.log('  （空）')
for (const r of orphan) {
  console.log('  · [' + (r.id || r.src) + '] ' + r.what + (r.owner ? '（挂 ' + r.owner + '）' : ''))
  console.log('      为什么：' + r.why)
  console.log('      ⇒ ' + r.action)
}

if (notes.length) {
  console.log('\n── 提示 ──')
  for (const n of notes) console.log('  · ' + n)
}
console.log('\n分诊动作（§6）：' + out.rule)
console.log('（本工具只读；真要派单走 派单.mjs --go）\n')
process.exit(0)