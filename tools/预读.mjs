#!/usr/bin/env node
/**
 * 预读.mjs —— ④预读：打开之前，能说出「几条 → 几项」（00-核心机制/七-消息与交付.md 第4环）
 *
 * 这一环防的是事故 A「只清不读 = 丢消息」：把"未读"清了、内容没看，
 *   数量归零、事情还在。所以预读不是"数一下"，而是**清点条数 + 归纳成事项**，
 *   让开场必须先面对"有几条消息、归成几件事"，不许悄悄清零。
 *
 * ★ 只读：一个字都不写，不派单、不清未读、不唤醒任何人。只报"条→项"快照。
 *
 * ★ 三个源（2026-12-03 收窄。原源 4「场景 §〇 的下一步」已删 —— 实测它读的文件名对不上
 *   （盘上是 `<场景>场景私有记忆.md`，代码取 `场景私有记忆.md`），长期静默报 0 而无人发现；
 *   且 §〇 本身是交接日志不是任务表，过滤出来的多是「无待办」「等下一张派单」。删掉，不再报假数。）
 *   1) 派单台账里**还没结局的三类**（ask 等答复 / 改动没改完 / 派单没回执）—— ⛔ 不是全部行
 *   2) 通知看板
 *   3) _待办.md 的未办顶层块（块内所有 @ 都收，认中文名 / 场景 id / 面板 id）
 *   ⛔ 回执不进 items：它是「结果」，不是「下一步」；指向的派单没 done 时由「改动没改完」覆盖。
 *
 * 与另两个只读工具的分工（别混）：
 *   · 分诊.mjs       —— 判归属：有主 / 无主 + 该谁做（一-协作机制.md §6）
 *   · 派单.mjs --list —— 对账：谁欠谁、回执销没销（第8环）
 *   · 预读.mjs（本工具）—— 清点+归纳：几条消息 → 几件事（第4环）
 *   三者扫的数据源相近，但回答的问题不同：归属 / 欠账 / 条项。
 *
 * 反例自检（判据硬要求，七-消息与交付.md 第25行）：
 *   若开场只把未读清掉、只看数量归零，应该能举出一次"因为没预读而丢消息"的事故——
 *   就是事故 A。所以本工具每次都把"N 条 → M 项"和这条反例一起打印。
 *
 * 用法：
 *   node 工具\预读.mjs           # 人类可读快照（条 / 项 / 明细 / 反例）
 *   node 工具\预读.mjs --brief   # 一行：N 条 → M 项（开场照着念）
 *   node 工具\预读.mjs --json    # 给脚本吃
 *
 * 路径口径与 我是谁.mjs / 派单.mjs / 分诊.mjs 一致：realpath 归一到场景真身。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SR = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
// 2026-11-20 切新树：场景真身 = <DSH_HOME>\场景；没设 DSH_HOME 才退回旧路径。
const MEM = real(process.env.DSH_SCENE_MEMORY
  || (process.env.DSH_HOME ? path.join(process.env.DSH_HOME, '场景') : path.join(SR, '引擎数据', '.dsh', '场景记忆')))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const BOARD = path.join(SHARED, '_跨场景通知.md')
const TODO = path.join(SHARED, '_待办.md')
const SCEN_DIR = path.join(SR, '外壳', 'scenarios')
const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const brief = argv.includes('--brief')
// ★2026-11-29★ --for <场景>：只算与这个场景有关的 ask（需求 A3 / 第 8 环「谁欠谁」）
const forRaw = (() => { const i = argv.indexOf('--for'); return i >= 0 ? String(argv[i + 1] || '').trim() : '' })()
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const short = (s, n) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x }
// ★ 2026-12-03：待办块可能挂多个 @（@pc-cleanup @monitor）。owner 只存第一个给人看，判归属必须看 owners。
const ownedBy = (it, who) => (Array.isArray(it.owners) ? it.owners.includes(who) : it.owner === who)
// ★ 时间口径与 派单.mjs now() 一致：用本地时间，不用 toISOString()（那是 UTC，比本地差 8 小时）。
const nowLocal = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}

/* 一条"打开前要面对的消息"。src 记来源，id 供 replyTo 归并，text 供指纹。 */
let items = []
const add = (o) => items.push(o)
const askRows = []   // 未结的 ask（--for 用；不改归并逻辑）
const ledgerRows = []  // 台账原始行（--for 四段用）

/* ---- 我是谁（2026-11-30 机主定：默认认自己）----
   ★ 原设计「打开前报全局几条」在工作台是错的：11 个场景各跑一次，绝大多数条目不归自己。
   ★ 三种入口：
     · 不带参数              → 用 DSH_SESSION_ID 反查场景（与 开工.mjs 同一套 selfScene），只看自己那摊
     · --for <场景|面板id>   → 看指定那个（认不出 ⇒ 报错退出 2，⛔ 不静默当没匹配上）
     · --all                 → 强制全量（统筹用）
   ★ 自动认自己失败（例如 lead 这种不属于工作台场景的会话）⇒ 退回全量并提示，⛔ 不报错退出。 */
const allFlag = argv.includes('--all')
const selfSc = (() => {
  const sid = String(process.env.DSH_SESSION_ID || '').trim()
  if (!sid || !fs.existsSync(SCEN_DIR)) return ''
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { continue }
    if ((j.panels || []).some((p) => p.sessionId === sid)) return j.name
  }
  return ''
})()
const forMe = allFlag ? '' : (forRaw ? sceneNameOf(forRaw) : selfSc)
const forHow = allFlag ? 'all' : (forRaw ? 'flag' : (selfSc ? 'self' : 'none'))
if (forRaw && !allFlag) {
  const ok = fs.existsSync(SCEN_DIR) && fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_')).some((f) => {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { return false }
    return j.name === forMe
  })
  if (!ok) {
    console.error('✗ --for 认不出「' + forRaw + '」：给中文场景名（建造）或面板 id（bd-ai）。')
    process.exit(2)
  }
}

/* ---- 源 1：派单台账 —— 只取**还没结局的三类**（2026-11-30 机主定）
   ★ 为什么不再全收：旧实现把所有未作废行都塞进 items（771 条），报出「772 条要面对」——
     那些早就 ack/done 的历史往来不是「下一步要做的事」，数字虚高 50 倍，场景看一眼就麻木。
   ★ 判据与 未结.mjs / 开工.mjs 同一套（改一处要三处同步）：
     ① ask 等答复    kind=派单 && ask && !ack
     ② 改动没改完    kind=派单 && change && !ask && !done
     ③ 派单没回执    kind=派单 && !change && !ask && !ack
     （三者都要求 !closed）
   ★ 回执不进 items：它是「结果」不是「下一步」；指向的派单没 done 时已由 ② 覆盖。
   ★ ledgerRows / askRows 仍收**全部未作废行** —— --for 四段和 ask 归类要原始数据。 */
const ledgerCount = { 未结ask: 0, 未结改: 0, 未结派: 0, 已作废: 0 }
if (fs.existsSync(LEDGER)) {
  for (const line of read(LEDGER).split(/\r?\n/)) {
    if (!line.trim()) continue
    let r; try { r = JSON.parse(line) } catch { continue }
    // 已作废的历史派单不再是「下一步」，但要报数 —— 免得销账变成悄悄消失。
    if (r.closed) { ledgerCount.已作废++; continue }
    if (r.kind === '派单' && r.ask === true && !r.ack) askRows.push(r)
    ledgerRows.push(r)
    const openKind =
      (r.kind === '派单' && r.ask === true && !r.ack) ? 'ask'
      : (r.kind === '派单' && r.change === true && r.ask !== true && !r.done) ? '改'
      : (r.kind === '派单' && r.change !== true && r.ask !== true && !r.ack) ? '派'
      : ''
    if (!openKind) continue
    if (openKind === 'ask') ledgerCount.未结ask++
    else if (openKind === '改') ledgerCount.未结改++
    else ledgerCount.未结派++
    add({
      src: '台账', id: r.id ? String(r.id) : '', replyTo: r.replyTo ? String(r.replyTo) : '',
      text: r.text || '', at: r.at || '', kind: r.kind || '',
      owner: r.scene || r.to || '', from: r.from || '',
      need: r.need || '', splitFrom: r.splitFrom || '', openKind,
    })
  }
}

/* ---- 源 2：通知看板 —— 每一行 `- [日期] → 目标（类型）：正文` 都算一条（2026-11-30 改注释）
   ★ 板子 2026-11-29 起是**人工通知板**，派单不再自动写它（旧注释「派单横幅」是镜像时代的词，已过时）。
   ★ 这里**不分类型全收** —— 通知 / 提醒 / 知悉是写的人随手标的，预读只负责把「打开前有几条要面对」摆出来。
     要按类型分流的是 分诊.mjs（通知/知悉不算活）；预读不问「哪条是活」，只问「有几条没看」。
*/

let boardCount = 0
if (fs.existsSync(BOARD)) {
  for (const line of read(BOARD).split(/\r?\n/)) {
    if (!/^\s*-\s*\[\d{4}-\d\d-\d\d/.test(line)) continue
    boardCount++
    const m = /^\s*-\s*\[([^\]]+)\]\s*→\s*([^（]+)（([^）]*)）[：:]?\s*(.*)$/.exec(line)
    add({
      src: '通知', id: '', replyTo: '',
      text: m ? m[4] : line.replace(/^\s*-\s*\[[^\]]+\]\s*/, ''),
      at: m ? m[1] : '', kind: '通知', owner: m ? m[2].trim() : '',
    })
  }
}

/* ---- 源 3：待办未勾条目 —— 只认**顶层块**，缩进子项归父条（2026-11-30 修）
   ★ 为什么按块不按行：旧正则 ^\s*[-*] 里的 \s* 吃任意缩进，把 - [x] 条目下的说明子项
     （"  - 诊断（08:16）：根因两层…"）全当成独立待办 —— 实测报 131 条，真实顶层未勾只有 2 条，
     129 条是子项。这些虚数会把「打开前要面对几条」整个撑起来，跟压力表那次虚警同一类病。
   ★ 块 = 顶层条目（行首 0-1 空格）+ 其后所有行；归属 @场景 写在块尾也能认出来（旧逐行版本认不到）。
   ★ 已完成 [x] 整块跳过（含它的子项）。 */
let todoCount = 0
if (fs.existsSync(TODO)) {
  const blocks = []
  let cur = null
  for (const line of read(TODO).split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) { if (cur) { blocks.push(cur); cur = null } continue }
    if (/^ {0,1}[-*]\s+\S/.test(line)) {
      if (cur) blocks.push(cur)
      cur = { head: line, body: [line] }
      continue
    }
    if (cur && line.trim()) cur.body.push(line)
  }
  if (cur) blocks.push(cur)
  for (const b of blocks) {
    if (/^\s*[-*]\s+\[[xX]\]/.test(b.head)) continue
    const t = b.head.replace(/^\s*[-*]\s+(\[[^\]]*\]\s*)?/, '').trim()
    if (!t || /^（?(暂无|空|没有)/.test(t)) continue
    // ★ 2026-12-03 修三处（三处叠在一起，导致一条都认不出主人）：
    //   ① 块内**所有** @ 都收 —— 旧版只取第一个，撞上正文里的包名（@deepseek-ai/dsh-base）就把真的顶掉
    //   ② 每个 token 归一成中文场景名 —— 待办里历来写面板 id（@cmd-chat / @pc-cleanup），旧版拿中文名比，永远不等
    //   ③ 丢不像归属的 —— 含 / \\ . 的一律丢（包名、路径、域名都在这一刀挡掉）
    const owners = [...new Set(
      [...b.body.join('\n').matchAll(/@([^\s，,。；;、（）()]+)/g)]
        .map((x) => String(x[1]).replace(/[`*]/g, '').trim())
        .filter((x) => x && /^[A-Za-z0-9\u4e00-\u9fa5_-]+$/.test(x))
        .map((x) => sceneNameOf(x))
        .filter(Boolean)
    )]
    todoCount++
    add({ src: '待办', id: '', replyTo: '', text: t, at: '', kind: '待办', owner: owners[0] || '', owners })
  }
}

/* ---- --for：四段（2026-11-29 17:05 需求）
   ① 发给我·还没办  scene=我 且未收 且 ⛔ 不含 ask（ask 在 ②）
   ② 要我答的 ask   ask=true 且 need=我 且未收
   ③ 我发出去·没收  from=我 且未收（历史无 from 算不了，必须报可算范围）
   ④ 我拆出去·没收  splitFrom 指向的父单 scene=我 且父单未销（子单未收）
   ①② 是别人等我；③④ 是我欠别人。顺序固定。 */
function sceneNameOf(x) {
  const v = String(x || '').trim()
  if (!v) return ''
  if (v === 'md' || v === 'cmd') return v
  if (!fs.existsSync(SCEN_DIR)) return v
  for (const f of fs.readdirSync(SCEN_DIR).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
    let j; try { j = JSON.parse(read(path.join(SCEN_DIR, f))) } catch { continue }
    if (j.id === v || j.name === v) return j.name
    if ((j.panels || []).some((p) => p.id === v)) return j.name
  }
  return v
}

const orderRows = ledgerRows.filter((r) => r.kind === '派单')
const byOrderId = new Map(orderRows.map((r) => [String(r.id), r]))
const unresolved = (r) => r.kind === '派单' && !r.ack && !r.closed
const sec1 = forMe ? orderRows.filter((r) => unresolved(r) && String(r.scene || '') === forMe && r.ask !== true) : []
const sec2 = forMe ? orderRows.filter((r) => unresolved(r) && r.ask === true && String(r.need || '') === forMe) : []
const sec3 = forMe ? orderRows.filter((r) => unresolved(r) && String(r.from || '') === forMe) : []
const sec4 = forMe ? orderRows.filter((r) => {
  if (!r.splitFrom || r.ack || r.closed) return false
  const p = byOrderId.get(String(r.splitFrom))
  return Boolean(p) && String(p.scene || '') === forMe && !p.ack && !p.closed
}) : []
const fromHave = orderRows.filter((r) => r.from).length
const fromNone = orderRows.filter((r) => !r.from).length
const splitHave = orderRows.filter((r) => r.splitFrom).length
const splitNone = orderRows.filter((r) => !r.splitFrom).length
const askMine = forMe ? askRows.filter((r) => String(r.from || '') === forMe) : []
const askToMe = forMe ? askRows.filter((r) => String(r.need || '') === forMe) : []

/* ---- 收窄：--for 时主计数只算「与我有关」
   = 收件=我 / 我发出 / need=我 / 我拆出的子单 / 待办里 @我。
   ⛔ 归并逻辑不动，只换输入集；不给 --for 时维持全局口径。 */
if (forMe) {
  const myOrderIds = new Set(orderRows.filter((r) => String(r.scene || '') === forMe).map((r) => String(r.id)))
  items = items.filter((it) => ownedBy(it, forMe) || it.from === forMe
    || (it.need && it.need === forMe)
    || (it.splitFrom && myOrderIds.has(String(it.splitFrom)))
    || (it.src === '待办' && String(it.text).includes('@' + forMe))
    || (it.src === '通知' && it.owner === '全体'))
  // 构成计数也收窄，否则【条】是 1、下面却报全台账 15，两处对不上
  ledgerCount.未结ask = items.filter((x) => x.src === '台账' && x.openKind === 'ask').length
  ledgerCount.未结改 = items.filter((x) => x.src === '台账' && x.openKind === '改').length
  ledgerCount.未结派 = items.filter((x) => x.src === '台账' && x.openKind === '派').length
  boardCount = items.filter((x) => x.src === '通知').length
  todoCount = items.filter((x) => x.src === '待办').length
}

/* ---- 归纳：几条消息 → 几件事 ----
   指纹优先级：replyTo 链根 > 【标签】> 正文前 14 字。
   同一 replyTo 链归并到根；没有关联键的按标签/文本聚合（如台账派单与通知横幅里同一条）。
   归并只是"打开前先归纳"，不替人做决定——明细里保留每条来源，可逐条核对。 */
const byId = new Map()
for (const it of items) if (it.id) byId.set(it.id, it)

const ownFp = (it) => {
  const s = String(it.text || '').replace(/\s+/g, ' ')
  const tag = /【([^】]{1,16})】/.exec(s)
  if (tag) return '【' + tag[1] + '】'
  const t = s.replace(/\s/g, '').slice(0, 14)
  return t ? '「' + t + '」' : '(空正文)'
}
const rootFp = (it, seen = new Set()) => {
  if (it.replyTo && byId.has(it.replyTo) && !seen.has(it.replyTo)) {
    seen.add(it.replyTo)
    return rootFp(byId.get(it.replyTo), seen)
  }
  return ownFp(it)
}

const groups = new Map()
for (const it of items) {
  const fp = rootFp(it)
  if (!groups.has(fp)) groups.set(fp, [])
  groups.get(fp).push(it)
}
const itemsSorted = [...groups.entries()]
  .map(([fp, list]) => ({
    fp,
    n: list.length,
    srcs: [...new Set(list.map((x) => x.src))].join('+'),
    owners: [...new Set(list.flatMap((x) => (Array.isArray(x.owners) ? x.owners : [x.owner])).filter(Boolean))].join('/'),
    at: list.map((x) => x.at).filter(Boolean).sort()[0] || '',
    sample: short(list[0].text, 42),
  }))
  .sort((a, b) => b.n - a.n || a.fp.localeCompare(b.fp, 'zh'))

const out = {
  at: nowLocal(),
  sceneHome: MEM,
  groups: itemsSorted,
  counts: {
    条: items.length, 项: groups.size,
    台账未结: ledgerCount.未结ask + ledgerCount.未结改 + ledgerCount.未结派,
    未结ask: ledgerCount.未结ask, 未结改: ledgerCount.未结改, 未结派: ledgerCount.未结派,
    台账已作废: ledgerCount.已作废, 通知: boardCount, 待办: todoCount,
  },
  forHow,
  ...(forMe ? { for: forMe, sections: { 发我未办: sec1.length, 要我答的ask: sec2.length, 我发未收: sec3.length, 我拆未收: sec4.length }, ask: { 等答复: askMine.length + askToMe.length, 我欠催: askMine.length, 我在欠: askToMe.length } } : {}),
  counterExample: '若开场只清未读、只看数量归零，就丢消息（事故 A）。先报「N 条 → M 项」，逐项确认后才允许清。',
  then: '判归属跑 分诊.mjs；对账跑 派单.mjs --list。本工具只读，不清未读、不派单。',
}

if (asJson) { console.log(JSON.stringify(out, null, 2)); process.exit(0) }
/* ---- --brief：一行，但带构成拆解（2026-11-30 机主定：能对账才算闭环）
   ★ 拆开的几项加起来必须等于「条」。相等就一眼可信；不等就当场挂 ⚠，别让人自己算。 */
if (brief) {
  const c = out.counts
  const parts = ['台账 ' + c.台账未结, '通知 ' + c.通知, '待办 ' + c.待办]
  const sum = c.台账未结 + c.通知 + c.待办
  const eq = sum === c.条 ? '' : ' ⚠对不上(和=' + sum + ')'
  console.log('预读 ' + out.at
    + (forMe ? ' · ' + forMe : (forHow === 'none' ? ' · 认不出你是谁⇒全量' : ' · 全量(--all)'))
    + '：' + c.条 + eq + ' 条 → ' + c.项 + ' 项 ｜ ' + parts.join(' · ')
    + ' ｜ 先报数，逐项确认后才允许清未读')
  process.exit(0)
}

console.log('\n════════ 预读 · ' + out.at + ' ════════')
console.log('  ⛔ 只读快照，没清未读、没派单、没唤醒任何人。\n')
console.log('【条】' + items.length + ' 条打开前要面对的消息'
  + (forMe ? '（只算与「' + forMe + '」有关：收到它的 / 它发出的 / @它的待办）'
    : (forHow === 'none' ? '（认不出你是谁 ⇒ 报全量；--for <场景> 看别人，--all 强制全量）' : '（全量 · --all）')))
console.log('  · 派单台账：未结 ' + (ledgerCount.未结ask + ledgerCount.未结改 + ledgerCount.未结派)
  + '（ask ' + ledgerCount.未结ask + ' · 改 ' + ledgerCount.未结改 + ' · 未回 ' + ledgerCount.未结派 + '）'
  + ' · 另 ' + ledgerCount.已作废 + ' 条已作废不计入')
console.log('  · 通知看板：' + boardCount + ' 条横幅')
console.log('  · 待办 ' + todoCount)
if (forMe) {
  console.log('\n【--for ' + forMe + '】四段（①② 别人等我；③④ 我欠别人）')
  console.log('  ① 发给我·还没办   ' + sec1.length + ' 条（不含 ask）')
  console.log('  ② 要我答的 ask    ' + sec2.length + ' 条')
  console.log('  ③ 我发出去·没收   ' + sec3.length + ' 条（可算范围：有 from 的 ' + fromHave + ' 条；历史 ' + fromNone + ' 条无 from → 算不了）')
  console.log('  ④ 我拆出去·没收   ' + sec4.length + ' 条（可算范围：带 splitFrom 的 ' + splitHave + ' 条；历史 ' + splitNone + ' 条无 splitFrom → 算不了）')
}
console.log('\n【项】' + groups.size + ' 件事（按 replyTo 链 /【标签】/ 正文指纹归并）')
const show = itemsSorted.slice(0, 12)
for (let i = 0; i < show.length; i++) {
  const g = show[i]
  console.log('  ' + String(i + 1).padStart(2) + '. [' + g.n + '条] ' + g.fp + '  ← ' + g.srcs + (g.owners ? ' · ' + g.owners : '') + (g.at ? ' · ' + g.at : ''))
  console.log('       ' + g.sample)
}
if (itemsSorted.length > show.length) console.log('  … 另 ' + (itemsSorted.length - show.length) + ' 项（--json 看全）')

console.log('\n── 反例自检（判据硬要求）──')
console.log('  ⛔ ' + out.counterExample)
console.log('  ⇒ ' + out.then + '\n')
process.exit(0)
