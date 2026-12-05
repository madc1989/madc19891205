#!/usr/bin/env node
/**
 * 链路.mjs —— 一条派单的六跳只读验收器（2026-11-29）
 *
 * 目的：把「预读 → 派单 → 回执 → 台账 → 原文 → ask/改动」这条路变成可重复执行的一条命令。
 * ⛔ 只读：不写台账、不写视图文件、不 build、不唤醒任何人。
 *   要落文件只许 --out <路径>（stdout 之外另存一份）。
 *
 * 用法：
 *   node 工具\链路.mjs 4bef459b            # 给单 id（支持 8 位前缀）
 *   node 工具\链路.mjs 4bef459b --json     # {"id":…,"hops":[{"n":1,"ok":true,"why":…}],"verdict":"…"}
 *   node 工具\链路.mjs 4bef459b --out x.txt
 *
 * 退出码：0 = 六跳全通 ｜ 1 = 有跳断 ｜ 2 = 参数/环境错
 *
 * 第 4 跳特别口径（最容易做错的一条）：
 *   0 条 ≠ 这单没有原文。必须分「索引旧于该单」和「索引已新但仍无命中」——
 *   混成一句「0 条」就是 2026-11-29 下午误判链路断的原样复现。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }

if (!process.env.DSH_SCENE_MEMORY && !process.env.DSH_HOME) {
  console.error('❌ 没设 DSH_HOME。会读到另一棵树（2026-11-27 踩过）。设 DSH_HOME=<工作台根>\\DHS_HOME 后重跑。')
  process.exit(2)
}
const MEM = real(process.env.DSH_SCENE_MEMORY || path.join(process.env.DSH_HOME, '场景'))
const SHARED = path.join(MEM, '_共享记忆')
const LEDGER = path.join(SHARED, '_派单台账.jsonl')
const ASKMD = path.join(SHARED, '_ASK.md')
const CHMD = path.join(SHARED, '_改动.md')
// ★ 索引路径（2026-11-29 需求单里写错过一次：实际在 DSH_HOME\storages\workbench-memory\）
const STORE = path.join(process.env.DSH_HOME, 'storages', 'workbench-memory')
const IDX = path.join(STORE, 'index.jsonl')
const STATE = path.join(STORE, 'state.json')

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const outPath = (() => { const i = argv.indexOf('--out'); return i >= 0 ? String(argv[i + 1] || '') : '' })()
const idArg = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out')
if (!idArg) {
  console.log('用法：node 工具\\链路.mjs <派单id 或 8 位前缀> [--json] [--out <路径>]')
  process.exit(2)
}
const prefix = String(idArg).trim().toLowerCase()

const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const fmt = (ms) => {
  if (!Number.isFinite(ms)) return '?'
  const d = new Date(ms); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const atMs = (at) => { const t = Date.parse(String(at || '').replace(' ', 'T') + '+08:00'); return Number.isFinite(t) ? t : NaN }
const id8 = (s) => String(s || '').slice(0, 8)
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim()

const hops = []
const hop = (n, ok, why) => { hops.push({ n, ok: Boolean(ok), why }); return ok }

/* ── ① 台账本行 ───────────────────────────────────────────── */
if (!fs.existsSync(LEDGER)) {
  hop(1, false, '台账不存在：' + LEDGER)
}
const all = fs.existsSync(LEDGER)
  ? read(LEDGER).split(/\r?\n/).filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l) } catch (e) { return null } }).filter(Boolean)
  : []
const matches = all.filter((r) => r.kind === '派单' && String(r.id || '').toLowerCase().startsWith(prefix))
const order = matches.length ? matches[matches.length - 1] : null
if (!order) {
  hop(1, false, '台账里找不到 kind=派单 且 id 以「' + prefix + '」开头的行')
} else {
  const flags = [order.change ? 'change' : '', order.ask ? 'ask' : '', order.need ? 'need=' + order.need : ''].filter(Boolean).join(' ') || '（无标记）'
  hop(1, true, 'id=' + order.id + ' at=' + order.at + ' ' + (order.from || '?') + '→' + (order.scene || order.to || '?') + ' ' + flags
    + (matches.length > 1 ? '（前缀命中 ' + matches.length + ' 条，取最后一条）' : ''))
}

/* ── ② 回执 ───────────────────────────────────────────────── */
let receipt = null
if (!order) {
  hop(2, false, '跳过：第 1 跳未找到本单')
} else {
  const rs = all.filter((r) => r.kind === '回执' && String(r.replyTo || '') === order.id)
  receipt = rs.length ? rs[rs.length - 1] : null
  // 拆单登记（2026-11-29）：子单都回了、父单没 ack 时，账上看着像没人干活 —— 这里把结构说出来。
  const kids = all.filter((r) => r.kind === '派单' && r.splitFrom === order.id)
  const kidRep = kids.filter((k) => k.ack || k.closed).length
  const kidDesc = kids.length
    ? '拆 ' + kids.length + ' 路 · ' + kidRep + ' 路已回执（' + kids.map((k) => id8(k.id) + (k.ack || k.closed ? '已回执' : '未回执')).join('、') + '）'
    : ''
  const allReplied = kids.length > 0 && kidRep === kids.length
  const parentAck = order.ack ? ' · ✅已销账@' + order.ack.at : ''
  if (receipt) {
    hop(2, true, 'id=' + receipt.id + ' at=' + receipt.at + ' by=' + (receipt.scene || receipt.to || '?') + '「' + oneLine(receipt.text).slice(0, 60) + '」'
      + (kidDesc ? ' ｜ ' + kidDesc + parentAck : ''))
  } else if (order.ack) {
    // 已销账但台账里没有独立回执行（早期手工回执）：按已销账处理，但把事实说清
    hop(2, true, '本行已销账@' + order.ack.at + '·' + order.ack.by + '（台账里没找到 replyTo 指向它的回执行）'
      + (kidDesc ? ' ｜ ' + kidDesc : ''))
  } else if (kids.length) {
    hop(2, false, '父单本身没有回执；' + kidDesc + (allReplied ? ' ⇒ 待销账（不替发起方批）' : ''))
  } else {
    hop(2, false, '没有任何回执的 replyTo 指向 ' + order.id)
  }
}

/* ── ③ 回填（ack / done） ─────────────────────────────────── */
if (!order) {
  hop(3, false, '跳过：第 1 跳未找到本单')
} else if (!order.ack) {
  hop(3, false, '本行 ack 为空 —— 回执没销到账上')
} else {
  let why = 'ack@' + order.ack.at + '·' + order.ack.by
  if (order.change === true) {
    why += order.done ? '  done@' + order.done.at + '·' + order.done.by : '  ⚠ 回了话、没打 --已改（改动未结，不算断）'
  }
  hop(3, true, why)
}

/* ── ④ 原文（直接读索引，⛔ 不 build、不 spawn 原话.mjs） ───── */
if (!order) {
  hop(4, false, '跳过：第 1 跳未找到本单')
} else {
  const t0 = atMs(order.at)
  const win = 10 * 60000
  const lo = t0 - win, hi = t0 + win
  let hits = []
  if (!fs.existsSync(IDX)) {
    hop(4, false, '索引不存在：' + IDX + '（先跑 原话.mjs build）')
  } else {
    for (const line of read(IDX).split(/\r?\n/)) {
      if (!line.trim()) continue
      let o; try { o = JSON.parse(line) } catch (e) { continue }
      if (o.sess !== order.sessionId) continue
      if (!Number.isFinite(o.ts) || o.ts < lo || o.ts > hi) continue
      hits.push(o)
    }
    // ★2026-11-29 修①：窗口内优先取**正文含本单 id** 的那条；没有才取 ts 最接近 at 的。
    //   取第一条会指到派单本身（#16014）而不是真原文（#16130）。
    const lowerId = String(order.id).toLowerCase()
    const idHits = hits.filter((h) => String(h.text || '').toLowerCase().includes(lowerId))
    let h = null, rule = ''
    if (idHits.length) {
      h = idHits.slice().sort((a, b) => a.seq - b.seq)[0]
      rule = '规则=正文含本单 id（候选 ' + idHits.length + ' 条）'
    } else if (hits.length) {
      h = hits.slice().sort((a, b) => Math.abs(a.ts - t0) - Math.abs(b.ts - t0))[0]
      rule = '规则=ts 最接近 at（无正文含 id 的命中）'
    }
    if (h) {
      hop(4, true, 'wlog:' + String(order.sessionId).replace(/^session-/, '').slice(0, 8) + '#' + h.seq
        + '（窗口 ' + fmt(lo).slice(11) + '–' + fmt(hi).slice(11) + '，命中 ' + hits.length + ' 条；' + rule + '）'
        + '「' + oneLine(h.text).slice(0, 60) + '」')
    } else {
      let builtAt = NaN
      try { builtAt = Number(JSON.parse(read(STATE)).builtAt) } catch (e) { }
      if (!Number.isFinite(builtAt)) {
        hop(4, false, '0 命中，且索引元数据缺失（state.json 读不到 builtAt）—— 先跑 原话.mjs build')
      } else if (builtAt < t0) {
        hop(4, false, '索引旧于该单（建于 ' + fmt(builtAt) + '，单在 ' + order.at + '）→ 先跑 原话.mjs build 再验')
      } else {
        hop(4, false, '索引已新（建于 ' + fmt(builtAt) + '）但仍无命中，这条原文可能没落盘')
      }
    }
  }
}

/* ── ⑤ 视图（ask / 改动） ─────────────────────────────────── */
if (!order) {
  hop(5, false, '跳过：第 1 跳未找到本单')
} else if (!order.ask && !order.change) {
  hop(5, true, '本单非 ask / 非改动，无视图可查（跳过）')
} else {
  const findIn = (file, label) => {
    if (!fs.existsSync(file)) return { ok: false, why: label + ' 不存在' }
    let mt = NaN
    try { mt = fs.statSync(file).mtimeMs } catch (e) { }
    const stale = Number.isFinite(mt) && mt < atMs(order.at)
    // ★2026-11-29 修②：视图 mtime 早于本单 ⇒ 只打 ⚠，⛔ 不判 ❌（重跑 待改/待问 就新了）
    const warn = stale
      ? ' ⚠视图旧（mtime ' + fmt(mt) + ' < 单 ' + order.at + '）→ 重跑 ' + (label === '_ASK.md' ? '待问.mjs' : '待改.mjs') + ' 即可'
      : ''
    const lines = read(file).split(/\r?\n/)
    let sec = ''
    for (const l of lines) {
      if (/^##\s/.test(l)) sec = l.replace(/^##\s*/, '').trim()
      if (l.includes('[' + id8(order.id) + ']')) return { ok: true, why: label + '「' + sec + '」' + warn }
    }
    if (stale) return { ok: true, why: label + ' 里暂时没有 [' + id8(order.id) + ']' + warn }
    return { ok: false, why: label + ' 里找不到 [' + id8(order.id) + ']' }
  }
  const parts = []
  if (order.ask) parts.push(findIn(ASKMD, '_ASK.md'))
  if (order.change) parts.push(findIn(CHMD, '_改动.md'))
  const bad = parts.filter((p) => !p.ok)
  hop(5, bad.length === 0, parts.map((p) => (p.ok ? '' : '❌ ') + p.why).join(' ｜ '))
}

/* ── ⑥ 结论 ───────────────────────────────────────────────── */
const broken = hops.find((h) => !h.ok)
const verdict = broken ? ('断在第 ' + broken.n + ' 跳：' + broken.why) : '链路通（6/6）'
const head = '════ 链路 · ' + (order ? order.id : prefix) + ' ════'
const names = ['台账', '回执', '回填', '原文', '视图', '结论']
const lines = [head]
for (const h of hops) {
  lines.push('  ' + '①②③④⑤⑥'[h.n - 1] + ' ' + names[h.n - 1] + '  ' + (h.ok ? '✅' : '❌') + ' ' + h.why)
}
lines.push('')
lines.push('  ⑥ 结论  ' + (broken ? '❌ ' : '✅ ') + verdict)
lines.push(broken ? '\n  有跳断了：按上面那行的提示修；本工具只读，没写台账、没建索引、没唤醒任何人。'
  : '\n  六跳全通。本工具只读，没写台账、没建索引、没唤醒任何人。')
const text = lines.join('\n') + '\n'

if (asJson) {
  console.log(JSON.stringify({ id: order ? order.id : null, hops, verdict }, null, 2))
} else {
  console.log(text)
}
if (outPath) {
  try { fs.writeFileSync(outPath, asJson ? JSON.stringify({ id: order ? order.id : null, hops, verdict }, null, 2) : text, 'utf8'); console.log('  已另存：' + outPath) }
  catch (e) { console.error('✗ --out 写失败：' + e.message); process.exit(2) }
}
process.exit(broken ? 1 : 0)
