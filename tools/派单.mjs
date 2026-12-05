#!/usr/bin/env node
/**
 * 派单.mjs —— 把活**真正送进**另一个场景的会话（不只是写文件）
 *
 * 为什么要有它：发消息.mjs 已停用（2026-11-29）——它只落盘、不记账、不唤醒；派单是它的替代。
 *   对方那个 AI 会话**根本不知道** —— 要等人点开那个面板才可能看见。
 *   （00-核心机制/四-派单机制.md 记的「36 条通知只有 8 条真送到」就是这么来的。）
 *
 * 这个脚本多做一步：调引擎的 session/prompt，把消息**塞进目标会话的队列**，
 *   那条会话会当场跑一轮 ⇒ 面板开始转 ⇒ 就是演示视频里「命令里说一句，别的场景联动」。
 *
 * 用法：
 *   node 工具\派单.mjs --to <面板id|场景id> "正文"              # 空跑：只打印要发给谁
 *   node 工具\派单.mjs --to <面板id|场景id> "正文" --go         # 真发（会唤醒对方，烧 token）
 *   node 工具\派单.mjs --to cmd-chat "结论｜证据｜路径" --kind 回执 --reply <派单id> --from <你的场景名> --go
 *   node 工具\派单.mjs --list                                    # 看台账最近 20 条
 *   node 工具\派单.mjs --to cmd-chat "到底走 A 还是 B" --ask --need md --from 研究   # 询问单（ASK 归一，2026-11-29）
 *   node 工具\派单.mjs --ask --list [--state open|closed|all]     # 只看询问单（默认 open）
 *   node 工具\派单.mjs --改动 --list [--state open|closed|all]    # 只看改动单（默认 open = 未改完）
 *   node 工具\派单.mjs --to cmd-chat "…" --kind 回执 --reply <id> --已改 --from 建造 --go  # 回执说「真改完了」⇒ 原单打 done
 *   node 工具\派单.mjs --close <派单id> --reason "…" [--close-kind 完成|作废] [--by 谁]  # 只改台账、不唤醒任何人
 *
 * --to   面板 id（pc-ai）或场景 id（pc-cleanup）都行
 * --kind 派单（默认）/ 知悉 / 回执 —— 只改首行标记，派单会附「怎么回执」的尾巴
 * --reply <派单id>  回执专用：把原派单行的 ack 回填（销账）；派单尾巴会自动带上，照抄即可
 * --from <场景名>  回执专用：尾巴署名「来自谁」；派单尾巴会自动塞入（=目标场景），照抄即可。
 *                  不带则回退「命令」，兼容手工发的旧回执。
 * --go   真发；不带就是空跑
 * --file <路径> 正文太长时从文件读（避免引号转义）
 * --close <派单id> 无回执也要销账时用：必须给 --reason（撤回/机主授权作废/对方明确不用回执）。
 *                  ★ 只写台账 closed 字段，⛔ 不伪造 ack、⛔ 不投递、⛔ 不唤醒任何人；
 *                    写前自动在 工具\备份\ 留台账快照。AI ⛔ 不许替自己没做的事销账。
 *
 * 安全：
 *   · 端口只从 server.log 里那行 dsh web 取（这台机器是 3083）；
 *     显式拒绝 55405 —— 那是 dsh 自己的运行时，不是这个工作台的引擎。
 *   · token 不打印、不落盘。
 *   · 默认空跑；--go 才真发。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const SELF_PATH = fileURLToPath(import.meta.url)
const HERE = path.dirname(SELF_PATH)
const ROOT = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const SCEN = process.env.DSH_SCEN_DIR || path.join(ROOT, '外壳', 'scenarios')
// ★ 真身归一（与 我是谁.mjs 同一口径）：场景真身唯一，引擎数据\.dsh\场景记忆 只是 junction。
//   realpath 解不开就原样用，不因为路径缺失而崩。
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
// 2026-11-20 切新树：场景真身 = <DSH_HOME>\场景。
// ★2026-11-27★ 禁止静默换树：两个环境变量都没有时**直接退出**，不许再 fallback 到 `引擎数据\`。
//   真因：lead 的 execSync 环境没有 DSH_HOME ⇒ 静默写进另一棵树 ⇒ 全树两本台账、回执成孤儿
//   （e4ce259a / 70517483 / 7d02cfcc / 1b713fa2 全在那边）。回显还照样打「✓ 已记一行」。
if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('✗ 没设 DSH_HOME。派单会写进另一棵树，账会分裂（2026-11-27 真踩过）。')
  console.error('  设 DSH_HOME=<工作台根>\\DHS_HOME 后重跑；或用 DSH_SCENE_MEMORY 直接指场景目录。')
  process.exit(1)
}
const MEM = real(process.env.DSH_SCENE_MEMORY
  || path.join(process.env.DSH_HOME, '场景'))
const BOARD = path.join(MEM, '_共享记忆', '_跨场景通知.md')
const LEDGER = path.join(MEM, '_共享记忆', '_派单台账.jsonl')
const LOG = process.env.DSH_LOG || path.join(ROOT, '外壳', 'server.log')

const FORBIDDEN_PORTS = new Set([55405])
const argv = process.argv.slice(2)
const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] || '') : '' }
const has = (k) => argv.includes(k)
const go = has('--go')
const kind = (val('--kind') || '派单').trim()
// ★2026-11-27★ 改动单：布尔，不动 --kind（kind 管"要不要回执"，change 管"内容是不是改做法"）
const change = has('--改动')
// ★2026-11-29★ 询问单（ASK 归一）：ask 管"这一单是问"，need 管"要谁答"。
//   与 --改动 不互斥（可同单）：ask 看 ask 视图，改动看 change/done 两个字段，各看各的。
const ask = has('--ask')
const needRaw = val('--need').trim()
const askState = (val('--state') || 'open').trim()
// ★2026-11-29★ 改动归一：--已改 只在回执时用，必须配 --reply（没原单就无从「改」）。
//   台账上 ① change:true（发单时主张要改）② done:{at,by}（回执时真改完）—— 不再有「待验」层。
const doneFlag = has('--已改')
const changeState = askState
// ★2026-11-29★ 拆单登记：--拆自 <父单id> → 台账 splitFrom；只对 kind=派单 生效，回执上不认。
const splitFromRaw = val('--拆自').trim()
const to = val('--to')
const replyTo = val('--reply').trim()
const from = val('--from').trim()
const fromFile = val('--file')
const text = (fromFile
  ? (fs.existsSync(fromFile) ? fs.readFileSync(fromFile, 'utf8').trim() : '')
  : argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--to' && argv[i - 1] !== '--kind' && argv[i - 1] !== '--file' && argv[i - 1] !== '--reply' && argv[i - 1] !== '--from' && argv[i - 1] !== '--need' && argv[i - 1] !== '--state' && argv[i - 1] !== '--拆自').join(' ').trim())

const now = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const shortText = (s, n) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x }
const ageDays = (at) => { const t = Date.parse(String(at || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / 86400000)) : 0 }

/* ---------------------------------------------------------------- 台账：读 */

function readLedger(n) {
  if (!fs.existsSync(LEDGER)) return []
  const lines = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  const out = []
  for (const l of lines.slice(-n)) { try { out.push(JSON.parse(l)) } catch (e) { } }
  return out
}

/* ------------------------------------------ 无回执销账（--close，第5环补口）
   ★ 回执才是正常销账；closed 只记「撤回/机主授权作废/明确不用回执」，
     绝不写进 ack —— 假的 ack 会让账看着闭了、其实没人回过。 */
if (has('--close')) {
  const cid = val('--close').trim()
  const reason = val('--reason').trim()
  const by = val('--by').trim() || '命令'
  // ★2026-12-01★ closed.kind：完成 / 作废。⛔ 不复用 --kind（那个是派单/知悉/回执），用独立参数。
  const closeKind = (val('--close-kind').trim() || '作废')
  if (!['完成', '作废'].includes(closeKind)) {
    console.error('✗ --close-kind 只收「完成」或「作废」，收到：' + closeKind)
    process.exit(1)
  }
  if (!cid || !reason) {
    console.error('用法：node 工具\\派单.mjs --close <派单id> --reason "为什么销账" [--close-kind 完成|作废] [--by 谁]')
    console.error('  ⛔ 不给 reason 不许销账：一条没有原因的 closed 就是死账洗白。')
    process.exit(1)
  }
  if (!fs.existsSync(LEDGER)) { console.error('台账不存在：' + LEDGER); process.exit(1) }
  const all = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  const idx = all.findIndex((l) => { try { const r = JSON.parse(l); return r.id === cid && r.kind === '派单' } catch { return false } })
  if (idx < 0) { console.error('✗ 找不到派单 id ' + cid + '（台账里没有，或它不是派单）'); process.exit(1) }
  const orig = JSON.parse(all[idx])
  if (orig.ack || orig.closed) { console.error('✗ 这条已' + (orig.ack ? '有回执' : '结账（' + ((orig.closed && orig.closed.kind) || '作废') + '）') + '，不许重复销账'); process.exit(1) }
  const bakDir = path.join(HERE, '备份')
  fs.mkdirSync(bakDir, { recursive: true })
  const bak = path.join(bakDir, '台账-close-' + now().replace(/[-: ]/g, '') + '.jsonl')
  fs.copyFileSync(LEDGER, bak)
  orig.closed = { at: now(), by, kind: closeKind, reason, evidence: 'close 留痕；搬前快照 ' + path.relative(HERE, bak) }
  all[idx] = JSON.stringify(orig)
  fs.writeFileSync(LEDGER, all.join('\n') + '\n', 'utf8')
  console.log('✓ 已销账（' + closeKind + '，不是回执）：' + cid)
  console.log('  ' + orig.at + ' → ' + (orig.scene || orig.to) + ' | ' + shortText(orig.text, 60))
  console.log('  原因：' + reason)
  console.log('  谁销的：' + by + ' · ' + orig.closed.at)
  console.log('  台账：' + LEDGER)
  console.log('  快照：' + bak + '（⛔ 没写 ack、没发消息、没唤醒任何人）')
  process.exit(0)
}


/* ------------------------------------------ 补账（--补账 --已改 --reply <id>，2026-11-29）
   ★ 用途：回执时漏了 --已改，账上就留成「主张了改、没说改完」。补账只回填 done，
     不发消息、不唤醒任何场景、不动 ack 正文（空的补一句，写明谁补的）。
   ⛔ 它不是回执：不写新行、不改原正文。done.by 记谁补的，便于日后分辨「谁验过」。 */
if (has('--补账')) {
  const bid = val('--reply').trim()
  const by = val('--from').trim() || '补账'
  if (!bid) {
    console.error('用法：node 工具\\派单.mjs --补账 --已改 --reply <派单id> [--from 谁]')
    process.exit(1)
  }
  if (!doneFlag) {
    console.error('✗ 补账只做一件事：把 --已改 补到原单。必须带 --已改。')
    process.exit(1)
  }
  if (!fs.existsSync(LEDGER)) { console.error('台账不存在：' + LEDGER); process.exit(1) }
  const all = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
  const idx = all.findIndex((l) => { try { const r = JSON.parse(l); return r.id === bid && r.kind === '派单' } catch { return false } })
  if (idx < 0) { console.error('✗ 找不到派单 id ' + bid + '（台账里没有，或它不是派单）'); process.exit(1) }
  const orig = JSON.parse(all[idx])
  if (orig.done) { console.log('· 已有 done，跳过：' + bid + '（' + orig.done.at + '·' + orig.done.by + '）'); process.exit(0) }
  if (orig.closed) { console.error('✗ 这条已作废（' + orig.closed.at + '），作废单不补已改'); process.exit(1) }
  const bakDir = path.join(HERE, '备份')
  fs.mkdirSync(bakDir, { recursive: true })
  const bak = path.join(bakDir, '台账-补账-' + now().replace(/[-: ]/g, '') + '.jsonl')
  fs.copyFileSync(LEDGER, bak)
  if (!orig.ack) orig.ack = { at: now(), by, text: '补账：原回执漏了 --已改' }
  orig.done = { at: now(), by }
  all[idx] = JSON.stringify(orig)
  fs.writeFileSync(LEDGER, all.join('\n') + '\n', 'utf8')
  console.log('✓ 已补 done：' + bid + ' · ' + orig.done.at + ' · ' + by)
  console.log('  ' + orig.at + ' | ' + shortText(orig.text, 56))
  process.exit(0)
}

/* ------------------------------ 询问单列表（--ask --list，2026-11-29）
   与普通 --list 分开：普通 --list 的输出格式一个字不动（需求 §五 边界）。 */
if (has('--ask') && has('--list')) {
  const all = fs.existsSync(LEDGER)
    ? fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
    : []
  const asks = all.filter((r) => r.ask === true)
  const st = ['open', 'closed', 'all'].includes(askState) ? askState : 'open'
  const isClosed = (r) => Boolean(r.ack || r.closed)
  const rows = asks.filter((r) => (st === 'all' ? true : st === 'closed' ? isClosed(r) : !isClosed(r)))
  console.log('\n【询问单 · state=' + st + '】' + rows.length + ' 条（台账 ask 共 ' + asks.length + ' 条）')
  for (const r of rows.slice(-30)) {
    const state = r.ack ? ('已答[' + String(r.ack.at).slice(11) + '·' + r.ack.by + ']')
      : r.closed ? ('已作废[' + String(r.closed.at).slice(11) + ']') : ('等答复' + (r.at ? ' ' + ageDays(r.at) + '天' : ''))
    console.log([String(r.id || '').slice(0, 8), r.at, (r.from || '?') + '→' + (r.need || '?'), state, '|', shortText(r.text, 46)].join('  '))
  }
  console.log('\n  已结 = 有 ack 或 closed；未结 = 两者都空。台账：' + LEDGER)
  process.exit(0)
}

if (has('--改动') && has('--list')) {
  const all = fs.existsSync(LEDGER)
    ? fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
    : []
  const changes = all.filter((r) => r.change === true)
  const st = ['open', 'closed', 'all'].includes(changeState) ? changeState : 'open'
  const isDone = (r) => Boolean(r.done || r.closed)
  const rows = changes.filter((r) => (st === 'all' ? true : st === 'closed' ? isDone(r) : !isDone(r)))
  console.log('\n【改动单 · state=' + st + '】' + rows.length + ' 条（台账 change 共 ' + changes.length + ' 条）')
  for (const r of rows.slice(-30)) {
    const state = r.done ? ('已改[' + String(r.done.at).slice(11) + '·' + r.done.by + ']')
      : r.closed ? ('已作废[' + String(r.closed.at).slice(11) + ']') : ('未改完' + (r.at ? ' ' + ageDays(r.at) + '天' : ''))
    console.log([String(r.id || '').slice(0, 8), r.at, (r.from || '?'), state, '|', shortText(r.text, 46)].join('  '))
  }
  console.log('\n  已改 = 有 done 或 closed；未改完 = 两者都空。台账：' + LEDGER)
  process.exit(0)
}

if (has('--list')) {
  const rows = readLedger(20)
  // 读全量算未回执总数（readLedger 只截尾 n 条，这里要总数）
  const all = fs.existsSync(LEDGER)
    ? fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
    : []
  const isOpen = (r) => r.kind === '派单' && !r.ack && !r.closed
  const open = all.filter(isOpen)
  const voided = all.filter((r) => r.kind === '派单' && r.closed && !r.ack).length
  if (!rows.length) { console.log('（台账还是空的：' + LEDGER + '）'); process.exit(0) }
  // 拆单显示（2026-11-29）：父单行尾追加「拆 N 路 · M 路已回执」，全回则 ⇒ 待销账；
  // ⛔ 只显示，绝不自动给父单写 ack/done —— 销账永远是人的动作。
  const splitTagOf = (r) => {
    if (r.kind !== '派单') return ''
    const ch = all.filter((x) => x.kind === '派单' && x.splitFrom === r.id)
    if (!ch.length) return ''
    const rep = ch.filter((x) => x.ack || x.closed).length
    let tag = '  拆 ' + ch.length + ' 路 · ' + rep + ' 路已回执' + (rep === ch.length ? ' ⇒ 待销账' : '')
    if (r.ack || r.closed) tag += ' · ✅已销账@' + ((r.ack && r.ack.at) || (r.closed && r.closed.at))
    return tag
  }
  for (const r of rows) {
    const a = r.ack ? ('已销账[' + String(r.ack.at).slice(11) + '·' + r.ack.by + (r.ack.mode ? '·' + r.ack.mode : '') + ']')
      : r.closed ? ('已结账[' + String(r.closed.at).slice(11) + '·' + (r.closed.kind || (String(r.closed.reason || '').includes('已完成') ? '完成' : '作废')) + ']') : '未回执'
    const idTag = r.id ? String(r.id).slice(0, 8) : '--------'
    const rp = r.replyTo ? (' ↩' + String(r.replyTo).slice(0, 8)) : ''
    const age = isOpen(r) && r.at ? ' ⏳' + ageDays(r.at) + '天' : ''
    console.log([idTag, r.at, (r.from ? r.from + '→' : ''), r.kind, '→', r.to, r.delivered, a + age, rp, '|', String(r.text || '').slice(0, 46)].join('  ') + splitTagOf(r))
  }
  console.log('\n  台账：' + LEDGER)
  { const doneCnt = all.filter((r) => r.kind === '派单' && r.closed && ((r.closed.kind ? r.closed.kind === '完成' : String((r.closed.reason || '')).includes('已完成')))).length
    console.log('  全量未回执派单：' + open.length + ' 条（总 ' + all.length + ' 条；已结账 ' + voided + ' 条 = 完成 ' + doneCnt + ' + 作废 ' + (voided - doneCnt) + '）') }
  if (open.length) console.log('  ⚠ 超 1 天没回执 ' + open.filter((r) => ageDays(r.at) >= 1).length + ' 条 ⇒ 别让它沉成死账：核对回执，或用 --close <id> --reason "…" 按授权作废')
  process.exit(0)
}

if (!to || !text) {
  console.log('用法：node 工具\\派单.mjs --to <面板id|场景id> "正文"        （空跑）')
  console.log('      node 工具\\派单.mjs --to <面板id|场景id> "正文" --go   （真发）')
  console.log('      node 工具\\派单.mjs --list')
  process.exit(1)
}
if (ask && !needRaw) {
  console.error('✗ --ask 必须给 --need <md|cmd|场景名>：不然没人知道这问等谁答。')
  console.error('  例：--to cmd-chat "到底走 A 还是 B" --ask --need md --from 研究')
  process.exit(1)
}
if (doneFlag && !replyTo) {
  console.error('✗ --已改 只在回执时用，必须配 --reply <原派单id>：没有原单就无从「改」。')
  process.exit(1)
}
if (doneFlag && kind !== '回执') {
  console.error('✗ --已改 只在 --kind 回执 时用（发单时用 --改动；改完才说「已改」）。')
  process.exit(1)
}

/* ------------------------------------------- 三条硬上限（机制 §5.2，发前自检）
   防 AI 互相客套烧钱。检查的是**用户写的正文 text**，不含工具自动拼的回执命令尾巴
   （那条尾巴是给对方的操作指引，不算消息字数）。
   · 单条 ≤200字 / ≤10行：超了拦下（字数两种入口都拦；--file 只多给行数）。
     长正文没有"放宽"的入口 —— 报告放文件里，消息只给指针（2026-11-20 命令台踩过，误以为 --file 能绕）。
   · 纯确认语不许发（收到/好的/谢谢…）：它不携带信息，只是社交。
   · 收到"知悉"一个字都不许回：回执若 --reply 指向一条知悉，拦下。
   · ≤3条/件事：脚本看不到"这是第几条"（跨会话），这条靠 SKILL 纪律 + --list 按链自查，
     不假装在这里强制。
*/
const LIMIT = { chars: 200, lines: 10 }
const notes_limit = []   // 上限自检的口径提示（如"行数只对 --file 生效"），空跑/真发都打印
const plain = String(text).replace(/[\s，。！？、；：,.!?;:]/g, '').toLowerCase()
const PURE_ACK = new Set(['收到', '好的', '好', '谢谢', '收到谢谢', '好的谢谢', 'ok', 'ok了', '知道了', '收到好的'])
if (PURE_ACK.has(plain)) {
  console.error('✗ 三条硬上限（§5.2）：纯确认语不许发（"' + text + '"不携带任何信息，只是社交 ⇒ 又开一条线）。')
  process.exit(1)
}
const nChars = [...String(text)].length            // 按 Unicode 码点数中文字符，避免代理对误计
// ★ 行数口径（莉莉审查 2026-11-19）：argv 参数拼出来的正文没有换行 ⇒ nLines 恒为 1，
//   行数检查在"直接把正文写进命令行"时是空转的。多行正文的唯一入口是 --file，只有那时行数才是真拦。
//   字数对两种入口都真拦。这里不假装行数一直有效，如实标注来源。
const linesMeaningful = Boolean(fromFile)          // 只有 --file 传来的正文，行数才有意义
const nLines = String(text).split(/\r?\n/).length
if (nChars > LIMIT.chars || (linesMeaningful && nLines > LIMIT.lines)) {
  console.error('✗ 三条硬上限（§5.2）：单条正文超限 —— ' + nChars + ' 字 / ' + nLines + ' 行（上限 ' + LIMIT.chars + ' 字 / ' + LIMIT.lines + ' 行）。')
  console.error('  回执不是报告：报告放文件里，消息只给指针（200 字是硬上限，--file 也绕不过，它只放宽 10 行）。')
  console.error('  （只算你写的正文，工具自动拼的回执命令尾巴不算字数。）')
  process.exit(1)
}
if (!linesMeaningful) {
  // 直接写进 argv 的正文没有换行，行数检查不适用——明说，避免"以为拦了其实没拦"。
  notes_limit.push('行数上限（≤10行）只对 --file 入口生效：命令行正文无换行、恒为 1 行，字数仍照拦。多段正文请用 --file。')
}
if (kind === '回执' && replyTo) {
  const orig = fs.existsSync(LEDGER)
    ? fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
        .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
        .find((r) => r.id === replyTo)
    : null
  // ★2026-11-29★ 编 id = 造假，不是手滑：--reply 必须指向一条真单。
  if (!orig) {
    console.error('✗ --reply ' + replyTo + '：台账里没有这个 id。⛔ 不许编 id —— 回执必须指向一条真单。')
    console.error('  没有「回执：」尾巴 = 这条不需要回（回执/知悉都没有那行）；或你没照抄尾巴里的 id。')
    process.exit(1)
  }
  if (orig.kind === '回执') {
    console.error('✗ --reply ' + replyTo + ' 指向的是一条回执。回执是终态（没有尾巴），⛔ 不许回它的回执。')
    process.exit(1)
  }
  if (orig.kind === '知悉') {
    console.error('✗ 三条硬上限（§5.2）：收到"知悉"一个字都不许回 —— --reply ' + replyTo + ' 指向的是一条知悉，别回。')
    process.exit(1)
  }
}

/* ------------------------------------------------- 目标解析：面板 id 或场景 id */

function readScenes() {
  const out = []
  if (!fs.existsSync(SCEN)) return out
  for (const f of fs.readdirSync(SCEN)) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue
    try {
      const j = JSON.parse(fs.readFileSync(path.join(SCEN, f), 'utf8'))
      if (j && j.id && Array.isArray(j.panels)) out.push(j)
    } catch (e) { /* 坏 json 跳过 */ }
  }
  return out
}

function resolveTarget(key) {
  for (const sc of readScenes()) {
    for (const p of sc.panels) {
      if (p.type !== 'harness') continue
      if (p.id === key || p.sessionId === key) {
        return { sceneId: sc.id, sceneName: sc.name, panelId: p.id, title: p.title, sessionId: p.sessionId || '', sessionTitle: p.sessionTitle || '' }
      }
    }
    if (sc.id === key) {
      const p = sc.panels.find((x) => x.type === 'harness')
      if (p) return { sceneId: sc.id, sceneName: sc.name, panelId: p.id, title: p.title, sessionId: p.sessionId || '', sessionTitle: p.sessionTitle || '' }
    }
  }
  return null
}

const target = resolveTarget(to)
if (!target) {
  console.error('✗ 找不到目标：' + to)
  console.error('  可用的 AI 面板：' + (readScenes().flatMap((s) => s.panels.filter((p) => p.type === 'harness').map((p) => p.id + '（' + s.name + '）')).join('  ') || '（一个都没有）'))
  process.exit(1)
}
if (!target.sessionId) {
  console.error('✗ 目标面板 ' + target.panelId + ' 没写 sessionId ⇒ 没法唤醒（先按 02-会话定位与跟随 绑会话）')
  process.exit(1)
}

/* need 归一（2026-11-29）：面板 id / 场景 id / 中文名 都收，**存中文场景名**（与台账 scene 字段同口径）；
   md / cmd 原样保留（md 不是工作台面板，只标注不投递）。解析不到就原样存，别编。 */
function canonNeed(x) {
  const v = String(x || '').trim()
  if (!v) return ''
  if (v === 'md' || v === 'cmd') return v
  const t = resolveTarget(v)
  if (t) return t.sceneName
  for (const sc of readScenes()) if (sc.name === v || sc.id === v) return sc.name
  return v
}
const need = canonNeed(needRaw)

/* 拆自：父单必须真在台账里（kind=派单）。找不到就退出，⛔ 不写一行指向空气的账。
   回执上不认这个参数（边缘不合法：回执没有「拆」的概念）。 */
let splitFrom = ''
if (splitFromRaw && kind === '派单') {
  const rows = fs.existsSync(LEDGER)
    ? fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
        .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
    : []
  const p = rows.find((r) => r.kind === '派单' && (r.id === splitFromRaw || String(r.id || '').toLowerCase().startsWith(splitFromRaw.toLowerCase())))
  if (!p) {
    console.error('✗ --拆自 ' + splitFromRaw + '：台账里找不到这个父单（kind=派单）⇒ 不写一行指向空气的账。')
    process.exit(1)
  }
  splitFrom = p.id
}

/* ----------------------------------------------------- 引擎地址：只认 server.log */

function engineBase() {
  if (process.env.DSH_GUI_BASE) return process.env.DSH_GUI_BASE.replace(/\/+$/, '')
  if (!fs.existsSync(LOG)) return ''
  const m = [...fs.readFileSync(LOG, 'utf8').matchAll(/dsh web:\s*http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]{16,})/g)]
  if (!m.length) return ''
  return 'http://127.0.0.1:' + m[m.length - 1][1]
}

function engineTokens() {
  if (!fs.existsSync(LOG)) return []
  return [...fs.readFileSync(LOG, 'utf8').matchAll(/dsh web:\s*http:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]{16,})/g)]
    .slice(-6).reverse().map((m) => ({ port: Number(m[1]), token: m[2] }))
}

const BASE = engineBase()
const port = BASE ? Number(BASE.split(':').pop()) : 0
if (BASE && FORBIDDEN_PORTS.has(port)) {
  console.error('✗ 拒绝：解析到端口 ' + port + ' —— 那是 dsh 自己的运行时，不是这个工作台的引擎。')
  process.exit(1)
}

/* --------------------------------------------------------------- 正文组装 */

// 销账 id：派单时生成写进台账，并塞进回执尾巴；回执凭 --reply 回填原行的 ack。
const DISPATCH_ID = crypto.randomBytes(4).toString('hex')
const PREFIX = { 派单: '【派单】', 知悉: '【不需要回执·知悉】', 回执: '【回执】' }
const head = (PREFIX[kind] || PREFIX['派单']) + ' ' + text
// 署名：派单恒为命令台；回执用 --from（派单模板已自动塞入目标场景名），
// 没有 --from 就回退「命令」——兼容手工发的旧回执，不至于没署名。
const SIGN = from || '命令'   // ★2026-11-29★ 派单也认 --from（=发起方）；没给就仍是「命令」
// ★ 2026-11-25 机主定：回执模板不再塞进每单正文。
//   实测 46 条派单里模板占 60.2%（13,018 字／21,623 字，每条 470 字中 283 字是模板）。
//   而且模板带 ⛔/「都别删」这类极性词，会让 weave 的约束审计把派单当用户硬约束 →
//   命令台 /compact 被 CONSTRAINT_POLARITY_LOST 拦死（2026-11-25 20:39 实测）。
//   回执格式各场景技能卡都写了；未销账 id 由 我是谁.mjs 打印，收单方照抄即可。
// ★2026-11-29★ 回执回发起方（上游七环之六：办完要回到发起方）。
//   派单时 --from = 发起方；解析得到 ⇒ 回执尾巴就发给它；
//   解析不到（例如 lead 不是工作台场景）⇒ 仍落 cmd-chat，由命令台转。
const back = (kind === '派单' && from) ? (() => {
  const t = resolveTarget(from)
  if (t) return t
  for (const sc of readScenes()) {
    if (sc.name !== from) continue
    const q = sc.panels.find((x) => x.type === 'harness')
    if (q) return { sceneId: sc.id, sceneName: sc.name, panelId: q.id, title: q.title, sessionId: q.sessionId || '' }
  }
  return null
})() : null
const REPLY_TO = back ? back.panelId : 'cmd-chat'

const tail = kind === '派单'
  // 2026-11-26 恢复一行最小尾巴（机主定：三层保险）。昨天的教训：全删之后 builder/monitor/video-breakdown
  //   三张卡没写发法，收单方不知道用什么命令回执 → 建造那单没回执。这里只用中性表述，不带极性词
  //   （⛔/「都别删」那类会让 weave 的约束审计把派单当用户硬约束，压不动）。
  ? '\n\n先跑 开工.mjs --for <你> 看积压（一行，别每轮跑）'
    // ★2026-11-30★ 跨引擎发起方（如 lead，不在工作台里）：它看不到你这一轮，会话里答一句它收不到。
    + ((from && !back) ? '\nⓘ 发起方「' + from + '」不在工作台里：它看不到你这一轮，在会话里答一句收不到 —— 做完必须回执。' : '')
    // ★2026-11-30★ 改动单的尾巴必须带 --已改 —— 否则收单方照抄模板回执，原单 ack 有了、done 永远空，
    //   一直挂在「改动未改完」里（实测：命令台自己凭记忆加才打得上，别的场景全漏）。
    + '\n\n回执：node "tools\\派单.mjs" --to ' + REPLY_TO + ' "<结论>｜<证据>｜<路径>" --kind 回执 --reply ' + DISPATCH_ID + (change ? ' --已改' : '') + ' --from <你的场景> --go'
    + (change ? '\n（真改完才带 --已改；只报进度就删掉）' : '')
    + '\n\n—— 来自「' + SIGN + '」·' + now()
  : '\n\n—— 来自「' + SIGN + '」·' + now()
    + ((kind === '知悉' || kind === '回执') && !/【结束】\s*$/.test(text) ? '\n【结束】' : '')  // 机制 §5.2：知悉/回执是收尾，自动加【结束】（正文已有就不重复）；派单要对方回执，不加
const body = head + tail

/* ------------------------------------------------------------------ 空跑 */

console.log('\n' + (go ? '【真发】' : '【空跑 · 加 --go 才真发】'))
console.log('  目标场景：' + target.sceneName + '（' + target.sceneId + '）')
console.log('  目标面板：' + target.panelId + '  「' + (target.title || '') + '」')
console.log('  目标会话：' + target.sessionId)
if (kind === '派单') {
  console.log('  发起方：' + (from || '（未给 --from ⇒ 回执落 cmd-chat）'))
  console.log('  回执回到：' + (back ? back.panelId + '　「' + (back.title || '') + '」' + (back.sessionId ? '' : '  ⚠ 这个面板没 sessionId，回不去') : 'cmd-chat'))
}
console.log('  会话标题：' + (target.sessionTitle || '（未写）'))
console.log('  引擎地址：' + (BASE || '✗ 读不到（server.log 里没有 dsh web 行）'))
console.log('  类型标记：' + kind)
console.log('    改动单：' + (change
    ? '是  ← 台账 change=true；回执要带 --已改 才算「改完」（done）'
    : '否  ← 账上不记改动；真要改请加 --改动'))
if (ask) {
  console.log('    询问单：是  ← 等 ' + (need || '（未给）') + ' · 已开 0 天 · 答复用回执 --reply 销账'
    + (change ? '　（同单带 --改动：ask 与改动各看各的字段，互不影响）' : ''))
}
if (splitFrom) console.log('    拆自：' + splitFrom + '（父单在台账里存在；只记结构，不等于替它销账）')
/* ★2026-11-30★ 提示（不拦、不报错，只提醒）：
   正文里写着「改动单」却没带 --改动 ⇒ 台账 change=false、回执尾巴不带 --已改 ⇒ done 永远打不上，
   这单做完也会一直挂在「改动未改完」里。真实踩过（b66c6ec9 正文首句就是【改动单·预读两处】而 change=false）。
   判据只认正文有没有那三个字，不猜语义 —— 措辞巧合就忽略这句，它不改变任何行为。 */
if (kind === '派单' && !change && /改动单/.test(text)) {
  console.log('\n  ⚠ 正文像改动单，但没带 --改动：回执尾巴就不带 --已改，done 打不上。')
  console.log('    要改就补 --改动 重跑（空跑还没发）；只是措辞像就忽略。')
}

/* ★2026-11-30★ 拆单提示（不拦、不报错，只提醒）：
   正文提到另一枚「未结派单」的 id、又没带 --拆自 ⇒ 如果那真是拆单，父单会一直挂着没人销账。
   判据只认「正文里有没有那 8 位 id」，不猜语义 —— 改派/纠错/回溯都会命中，所以只是提示，不写台账、不改任何字段。 */
if (kind === '派单' && !splitFrom) {
  try {
    const rows = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
      .map((l) => JSON.parse(l))
    const openIds = rows
      .filter((r) => r.kind === '派单' && !r.ack && !r.closed)
      .filter((r) => String(text).includes(String(r.id)))
    if (openIds.length) {
      console.log('\n  ⓘ 正文提到了未结派单 ' + openIds.map((r) => r.id).join('、')
        + '：如果这是拆单，补 --拆自 <父单id>；只是引用就忽略。')
    }
  } catch (e) { }   // 台账读不了、字段缺失 —— 一律吞掉，绝不因此影响派单
}

console.log('\n  正文（' + Buffer.byteLength(body, 'utf8') + ' B）：')
console.log('  ┌' + '─'.repeat(60))
for (const line of body.split(/\r?\n/)) console.log('  │ ' + line)
console.log('  └' + '─'.repeat(60))
for (const n of notes_limit) console.log('  ⓘ ' + n)

if (!go) { console.log('\n空跑结束，一个字都没发。确认无误后加 --go。\n'); process.exit(0) }

/* ------------------------------------------------------------ 真发：token→cookie */

if (!BASE) { console.error('\n✗ 读不到引擎地址：' + LOG + ' 里没有 dsh web 行 ⇒ 引擎没在跑？先启动工作台。'); process.exit(1) }

async function getCookie() {
  const toks = engineTokens().filter((t) => !FORBIDDEN_PORTS.has(t.port))
  for (const t of toks.slice(0, 4)) {
    try {
      // redirect:'manual' —— 跟随后反而 401（2026-09 实测，见 sessions.mjs 注释）
      const r = await fetch('http://127.0.0.1:' + t.port + '/?token=' + t.token, { redirect: 'manual' })
      const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
      if (sc.length) return sc.map((c) => c.split(';')[0]).join('; ')
    } catch (e) { /* 换下一条 */ }
  }
  return ''
}

const cookie = await getCookie()
if (!cookie) { console.error('\n✗ 换不到 cookie（引擎没在跑，或 token 全失效）⇒ 重启工作台后再试。'); process.exit(1) }

async function rpc(method, args) {
  const r = await fetch(BASE + '/api/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method, payload: { args } }),
  })
  const t = await r.text()
  let j = null; try { j = JSON.parse(t) } catch (e) { }
  return { status: r.status, j, t }
}

const r = await rpc('session/prompt', {
  request: {
    requestId: (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
    sessionId: target.sessionId,
    mode: 'queue',
    content: [{ type: 'text', text: body }],
  },
})

const ok = r.status === 200
console.log('\n  ' + (ok ? '✓' : '✗') + ' session/prompt → HTTP ' + r.status + (ok ? '（消息已进「' + target.sceneName + '」的队列，那一轮会自己跑起来）' : '  ' + String(r.t).slice(0, 200)))

if (!ok) { console.error('  没送出去 ⇒ 不写台账、不写对方记忆（避免「看着发了其实没到」）。'); process.exit(1) }

/* ------------------------------------------------------ 落盘（尽力而为）

   **投递才是主结果，落盘是追加记录。**
   · 消息已进对方队列（session/prompt 是 HTTP，不碰文件系统）⇒ 退出码 0
   · 记账写不进去 ⇒ 只警告、退出码仍是 0，并在最后一行写清"投递成功、记账未成 + 原因"
   ⛔ 不许因为记账失败就让调用方以为整件事没发出去。
*/

const line = '- [' + now() + '] → ' + target.sceneName + '（' + kind + '，已唤醒）：' + text
const notes = []
let acked = '', wroteBoard = false, wroteLedger = false

function tryWrite(label, fn) {
  try { fn(); return true }
  catch (e) {
    const msg = (e && e.code) ? (e.code + ': ' + e.message) : String(e)
    notes.push(label + ' 未写成 —— ' + msg)
    return false
  }
}

// ★ 2026-11-29 机主定：停写看板。它只是台账的人读副本 —— 每单写两本账，预读又读两遍。
//   历史已归档 壳\备份\_归档\_跨场景通知.md.2026-11-29-归档。
//   三个读者（预读/开工/分诊）读不到就报 0，不再增长；要恢复改回 tryWrite 那一版。
wroteBoard = false

wroteLedger = tryWrite('台账(_派单台账.jsonl)', () => {
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true })
  const row = {
    id: DISPATCH_ID, at: now(), kind, to: target.panelId, scene: target.sceneName,
    sessionId: target.sessionId, delivered: 'accepted', ack: null,
    board: wroteBoard, text, ...(change ? { change: true } : {}),
    ...(ask ? { ask: true, need } : {}),
    ...(kind === '派单' && splitFrom ? { splitFrom } : {}),
    // 2026-12-01 修：回执/知悉也要记 from —— 否则 408 条回执全都查不出「谁回的」。
    //   fromPanel 仍只对派单有意义（那是「对方回哪」），回执上是 REPLY_TO，记进去会误导。
    ...(from ? { from, ...(kind === '派单' ? { fromPanel: REPLY_TO } : {}) } : {}),
  }
  if (kind === '回执' && replyTo) row.replyTo = replyTo
  fs.appendFileSync(LEDGER, JSON.stringify(row) + '\n', 'utf8')

  // 回执到账：把原派单行的 ack 从 null 回填成回执摘要（销账）。
  // jsonl 没有行号锚点，按 id 整文件重写最稳；找不到就留 notes 报警，不改任何行。
  if (kind === '回执' && replyTo) {
    const all = fs.readFileSync(LEDGER, 'utf8').split(/\r?\n/).filter((l) => l.trim())
    let hit = false
    let origRow = null
    const out = all.map((l) => {
      let r; try { r = JSON.parse(l) } catch (e) { return l }
      if (r.id === replyTo && r.kind === '派单') {
        hit = true
        origRow = r
        r.ack = { at: row.at, by: target.sceneName, text }
        // ★2026-11-29★ 改动归一：回执带 --已改 ⇒ 在原派单行打 done（与 ack 并列，同一处重写）。
        if (doneFlag) r.done = { at: row.at, by: (from || target.sceneName) }
        return JSON.stringify(r)
      }
      return l
    })
    if (hit) {
      fs.writeFileSync(LEDGER, out.join('\n') + '\n', 'utf8')
      acked = replyTo
    } else {
      notes.push('回执 --reply=' + replyTo + ' 没找到对应派单行（台账里没有这个 id）')
    }
  }
})

/* ------------------------------------------------------------------ 汇报 */

const ledgerOk = wroteLedger
console.log('\n  ✓ 投递成功（这一条是主结果）')
// 2026-11-30 看板自 11-29 停写（机主定），照实说，别打成「未写」当失败看
console.log('    · 看板：已停写（机主 11-29 定）')
console.log('    ' + (ledgerOk ? '✓' : '·') + ' 台账：' + LEDGER + (ledgerOk ? '（已记一行）' : '（未记）'))
if (kind === '派单' && ledgerOk) console.log('    派单 id：' + DISPATCH_ID + '（对方回执会自动带 --reply ' + DISPATCH_ID + '）')
if (acked) console.log('    ✓ 销账完成：派单 ' + acked + ' 的 ack 已回填')

if (!ledgerOk) {
  console.log('\n  ⚠ 记账没全成 —— 但**活已经派出去了**，别重复派。')
  for (const n of notes) console.log('    · ' + n)
  console.log('  投递是主结果；只按上面的 notes 补账，不要因为记账失败重派。')
}

console.log(ledgerOk
  ? '\n  查台账：node 工具\\派单.mjs --list'
  : '\n  （台账没写进去，--list 看不到这条；那条记录已在上面打印过，可手工留档）')
console.log('\n发完了。' + (kind === '回执' && acked
  ? '账已销。'
  : '对方的回执会作为新消息进「命令」那条会话，并凭 --reply 自动销账，不用在这儿等。') + '\n')

process.exit(0)
