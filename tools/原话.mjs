#!/usr/bin/env node
/**
 * 工作台记忆 · 每个场景只看自己的
 * ─────────────────────────────────────────────────────────────
 * 为什么自己写：dsh-mnemon 这类插件默认「记忆常驻每轮、跨项目复用」，
 * 工作台十个场景共用一个 profile、一个 cwd，一次配偏就串味，而且串味不报错。
 * 这个工具把隔离做在**检索入口**上，不是靠配置：
 *
 *   - 原始数据只有一处：DHS_HOME\sessions\<项目>\<session-id>\session.v*.jsonl.zstd
 *     （每个场景本来就是独立会话文件，物理上早就分开了）
 *   - 每条索引都带 scn（场景名）；查询**默认只搜当前会话**，
 *     拿不到当前会话就报错，绝不退化成「搜全部」
 *   - 要搜别的场景必须显式 --scene / --session，输出永远标明是哪个场景的
 *
 * 用法（在 Ontology\壳 下跑，需带 DSH_HOME）：
 *   node 工具\原话.mjs build                 # 增量建索引
 *   node 工具\原话.mjs 派单                    # 搜当前场景
 *   node 工具\原话.mjs 派单 --scene 研究        # 搜指定场景
 *   node 工具\原话.mjs open wlog:7d7a481a#1234 # 开原文
 *   node 工具\原话.mjs list                   # 各场景条数
 *   node 工具\原话.mjs now                    # 当前场景 / 索引新旧
 *
 * ★ 索引只是副本，不是原文。要引用、要核对，用 open 回一手。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const WB_ROOT = process.env.WB_ROOT || '<WORKBENCH>'
const HOME = process.env.DSH_HOME || path.join(WB_ROOT, 'DHS_HOME')
const SESS_ROOT = path.join(HOME, 'sessions')
const STORE = path.join(HOME, 'storages', 'workbench-memory')
const IDX_FILE = path.join(STORE, 'index.jsonl')
const STATE_FILE = path.join(STORE, 'state.json')
const SCENE_TABLE = path.join(WB_ROOT, 'Ontology', '壳', '外壳', 'scenarios', '_场景身份索引.md')

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const MAX_TEXT = 4000
const SELF_SESSION = process.env.DSH_SESSION_ID || ''

// ── 场景名册：会话 id → 场景 ─────────────────────────────
function loadScenes() {
  const bySess = new Map()
  let md = ''
  try { md = fs.readFileSync(SCENE_TABLE, 'utf8') } catch { return bySess }
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue
    const c = line.split('|').map(s => s.trim())
    if (c.length < 7) continue
    const id = c[1].replace(/`/g, '')
    const name = c[4].replace(/`/g, '')
    const sess = c[5].replace(/`/g, '')
    if (!/^session-[0-9a-f-]+$/.test(sess)) continue
    bySess.set(sess, { id, name })
  }
  return bySess
}

// ── 多帧 zstd ───────────────────────────────────────────
function readEvents(file) {
  const buf = fs.readFileSync(file)
  const starts = []
  for (let i = 0; i + 4 <= buf.length; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i)
  }
  const chunks = []
  let bad = 0
  for (let k = 0; k < starts.length; k++) {
    const end = k + 1 < starts.length ? starts[k + 1] : buf.length
    try { chunks.push(zlib.zstdDecompressSync(buf.subarray(starts[k], end))) } catch { bad++ }
  }
  // 先拼字节再解码：一行 JSON / 一个汉字都可能跨帧
  const text = Buffer.concat(chunks).toString('utf8')
  const evs = []
  for (const line of text.split('\n')) {
    if (!line) continue
    try { evs.push(JSON.parse(line)) } catch {}
  }
  return { evs, bad, frames: starts.length }
}

// ── 抽文本 ──────────────────────────────────────────────
function extractText(d) {
  if (!d) return ''
  // ★ user/message 的正文在 data.content；
  //   assistant/message 在 data.message.content（里面还有 reasoning 块，只要 text）
  const raw = (d.message && d.message.content) || d.content
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  const parts = []
  for (const b of raw) {
    if (b && b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n')
}

// 注入不是记忆：整份 AGENTS.md / 运行时快照 / 记忆块都被记成 user 消息
function isInjection(t) {
  const s = t.trimStart()
  if (s.startsWith('<system-reminder>')) return true
  if (s.startsWith('Instructions from:')) return true
  if (s.startsWith('[MNEMON')) return true
  if (s.startsWith('<user_instructions')) return true
  if (s.startsWith('Time sampled while preparing')) return true          // 时间快照
  if (s.startsWith('This is an automatically generated checkpoint')) return true // 压缩摘要
  if (s.includes('selected surface messages') && s.includes('Scope:')) return true
  if (t.length > 12000 && t.includes('全局规矩（引擎级）')) return true
  return false
}

function clip(t) {
  const s = t.replace(/\r\n/g, '\n').trim()
  if (s.length <= MAX_TEXT) return { text: s, truncated: false }
  return { text: s.slice(0, MAX_TEXT), truncated: true }
}

// ── 扫文件 ──────────────────────────────────────────────
function findLogs() {
  const bySess = new Map() // sessId → 最新的那份日志
  const walk = (dir) => {
    let es
    try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      const m = /^session\.v(\d+)\.jsonl\.zstd$/.exec(e.name)
      if (!m) continue
      const sess = path.basename(dir)
      let st
      try { st = fs.statSync(p) } catch { continue }
      const prev = bySess.get(sess)
      if (!prev || st.mtimeMs > prev.mtimeMs) bySess.set(sess, { path: p, mtimeMs: st.mtimeMs, size: st.size, v: Number(m[1]) })
    }
  }
  walk(SESS_ROOT)
  return bySess
}

// ── 会话 → 条目 ────────────────────────────────────────
function entriesFromSession(file, sess, scenes) {
  const scene = scenes.get(sess)
  const scn = scene ? scene.name : '?'
  const scnId = scene ? scene.id : '?'
  const { evs, bad } = readEvents(file)
  const out = []
  for (const e of evs) {
    if (e.type !== 'user/message' && e.type !== 'assistant/message') continue
    const srcKind = e.data && e.data.source && e.data.source.kind
    if (srcKind === 'time-context' || srcKind === 'hook') continue
    const raw = extractText(e.data)
    if (!raw || !raw.trim()) continue
    if (isInjection(raw)) continue
    const { text, truncated } = clip(raw)
    if (text.length < 4) continue
    out.push({
      scn, scnId, sess,
      seq: e.seq,
      ts: e.time || 0,
      kind: e.type === 'user/message' ? 'u' : 'a',
      text, truncated,
    })
  }
  return { entries: out, bad }
}

// ── build ──────────────────────────────────────────────
function build(argv) {
  const args = argv || []
  const force = args.includes('--force')
  const quiet = args.includes('--quiet')
  const say = (...a) => { if (!quiet) console.log(...a) }
  const scenes = loadScenes()
  fs.mkdirSync(STORE, { recursive: true })

  let oldState = {}
  try { oldState = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch {}
  const oldBySess = new Map()
  try {
    for (const line of fs.readFileSync(IDX_FILE, 'utf8').split('\n')) {
      if (!line) continue
      try {
        const o = JSON.parse(line)
        if (!oldBySess.has(o.sess)) oldBySess.set(o.sess, [])
        oldBySess.get(o.sess).push(o)
      } catch {}
    }
  } catch {}

  const logs = findLogs()
  const newState = {}
  const all = []
  let reused = 0, parsed = 0, badFrames = 0

  for (const [sess, info] of logs) {
    const prev = oldState[sess]
    const same = !force && prev && prev.mtimeMs === info.mtimeMs && prev.size === info.size
    if (same && oldBySess.has(sess)) {
      all.push(...oldBySess.get(sess))
      reused++
    } else {
      const { entries, bad } = entriesFromSession(info.path, sess, scenes)
      all.push(...entries)
      badFrames += bad
      parsed++
    }
    newState[sess] = { mtimeMs: info.mtimeMs, size: info.size, path: info.path }
  }


  all.sort((x, y) => (x.ts || 0) - (y.ts || 0))
  const tmp = IDX_FILE + '.tmp'
  fs.writeFileSync(tmp, all.map(o => JSON.stringify(o)).join('\n') + '\n', 'utf8')
  fs.renameSync(tmp, IDX_FILE)
  fs.writeFileSync(STATE_FILE, JSON.stringify({ builtAt: Date.now(), sessions: newState }, null, 1), 'utf8')

  const byScn = new Map()
  for (const o of all) byScn.set(o.scn, (byScn.get(o.scn) || 0) + 1)
  say(`索引完成：${all.length} 条 · 复用 ${reused} 个会话 · 重解 ${parsed} 个 · 坏帧 ${badFrames}`)
  say('场景：' + [...byScn.entries()].map(([k, v]) => `${k} ${v}`).join(' · '))
}

// ── 读索引 ─────────────────────────────────────────────
function loadIndex() {
  const out = []
  try {
    for (const line of fs.readFileSync(IDX_FILE, 'utf8').split('\n')) {
      if (!line) continue
      try { out.push(JSON.parse(line)) } catch {}
    }
  } catch {}
  return out
}

function fmtTime(ms) {
  if (!ms) return '????'
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const KIND_LABEL = { u: '机主', a: '场景' }
const showScn = (n) => (n === '?' ? '(非场景)' : n)

function pointerOf(o) {
  return `wlog:${(o.sess || '').replace(/^session-/, '').slice(0, 8)}#${o.seq}`
}

// ── 当前场景 ───────────────────────────────────────────
function resolveSelfScene(scenes) {
  if (!SELF_SESSION) return null
  const s = scenes.get(SELF_SESSION)
  return s ? s.name : null
}

// ── search ─────────────────────────────────────────────
function search(argv) {
  const scenes = loadScenes()
  const idx = loadIndex()
  if (!idx.length) { console.log('索引是空的 —— 先跑：node 工具\\原话.mjs build'); process.exit(1) }

  const flags = {}
  const words = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--scene') flags.scene = argv[++i]
    else if (a === '--session') flags.session = argv[++i]
    else if (a === '--limit') flags.limit = Number(argv[++i])
    else if (a === '--all') flags.all = true
    else if (a === '--no-build') flags.noBuild = true
    else if (a === '--kind') flags.kind = argv[++i]
    // ★2026-11-29★ 按时间窗取一段（ASK A5）：ask 正文是编排过的，拿它搜原话命中率靠运气
    else if (a === '--around') flags.around = argv[++i]
    else if (a === '--window') flags.window = Number(argv[++i])
    else words.push(a)
  }
  const winMode = Boolean(flags.around)
  if (winMode && !flags.session) {
    console.log('--around 必须配 --session：按时间窗取一段只认一条会话（隔离三条不松）。')
    process.exit(1)
  }
  if (winMode && !(flags.window > 0)) flags.window = 20
  if (winMode && flags.window > 60) flags.window = 60
  if (!words.length && !winMode) { console.log('给个关键词。'); process.exit(1) }

  // ★ 隔离：不给场景就只认当前会话，绝不悄悄搜全部
  let scope = null
  if (flags.all) scope = null
  else if (flags.scene) {
    const hit = [...new Set(idx.map(o => o.scn))].find(n => showScn(n) === flags.scene)
      || [...scenes.values()].find(s => s.id === flags.scene)?.name
    if (!hit) { console.log(`没有叫「${flags.scene}」的场景。可用：` + [...new Set(idx.map(o => o.scn))].join(' / ')); process.exit(1) }
    scope = hit
  } else if (flags.session) scope = null
  else {
    const self = resolveSelfScene(scenes)
    if (!self) {
      console.log('拿不到当前场景（DSH_SESSION_ID 没设，或不在场景名册里）。')
      console.log('要么在场景里跑，要么显式指定：--scene <场景名>  或  --all（会跨场景，慎用）')
      console.log('可用场景：' + [...new Set(idx.map(o => o.scn))].map(showScn).join(' / '))
      process.exit(1)
    }
    scope = self
  }

  // 增量构建实测 0.8 秒 —— 每次搜前先刷，永远是最新的，不需要计划任务
  if (!argv.includes('--no-build')) {
    try { build(['--quiet']) } catch (e) { console.log('（索引刷新失败，用旧索引继续：' + e.message + '）') }
  }

  const qs = words.map(w => w.toLowerCase())
  let rows = idx
  if (scope) rows = rows.filter(o => o.scn === scope)
  if (flags.session) {
    const pfx = flags.session.replace(/^session-/, '')
    rows = rows.filter(o => (o.sess || '').replace(/^session-/, '').startsWith(pfx))
  }
  if (flags.kind) rows = rows.filter(o => o.kind === flags.kind)

  /* ★2026-11-29★ 时间窗模式（无关键词）：按 ts 取 ±window 分钟，seq 升序。
     只认 --session；不给 --scene/--session 的隔离三条一个字不动。 */
  if (winMode) {
    const s = String(flags.around).trim()
    const iso = s.includes('T') ? s : s.replace(' ', 'T') + '+08:00'
    const aroundTs = Date.parse(iso)
    if (!Number.isFinite(aroundTs)) { console.log('--around 看不懂：' + s + '（例：2026-11-29 11:38）'); process.exit(1) }
    const winMs = flags.window * 60000
    const rowsWin = rows
      .filter(o => Number.isFinite(o.ts) && Math.abs(o.ts - aroundTs) <= winMs)
      .sort((a, b) => a.seq - b.seq)
    console.log(`会话 ${flags.session} · 时间窗 ${s} ±${flags.window} 分钟 · ${rowsWin.length} 条`)
    if (!rowsWin.length) { console.log('（没有）'); return }
    for (const o of rowsWin) {
      console.log(`\n${fmtTime(o.ts)} [${o.kind || '?'}] ${o.truncated ? '(节选)' : ''}`)
      console.log(String(o.text || '').split('\n').slice(0, 3).map(l => '  ' + l.slice(0, 140)).join('\n'))
      console.log('  └ ' + pointerOf(o))
    }
    return
  }

  const hits = rows.filter(o => {
    const t = o.text.toLowerCase()
    return qs.every(q => t.includes(q))
  })
  const limit = flags.limit || 10
  const shown = hits.slice(-limit).reverse()

  const label = scope ? `场景「${scope}」` : (flags.session ? `会话 ${flags.session}` : '全部场景（跨会话）')
  console.log(`${label} · 命中 ${hits.length} 条${hits.length > limit ? `（显示最近 ${limit} 条）` : ''}`)
  if (!hits.length) {
    console.log('（没有）')
    return
  }
  for (const o of shown) {
    const tag = scope ? '' : `[${o.scn}] `
    console.log(`\n${tag}${fmtTime(o.ts)} ${KIND_LABEL[o.kind] || o.kind}  ${o.truncated ? '(节选)' : ''}`)
    console.log(o.text.split('\n').slice(0, 6).map(l => '  ' + l.slice(0, 160)).join('\n'))
    console.log('  └ ' + pointerOf(o))
  }
}

// ── open ───────────────────────────────────────────────
function open(argv) {
  const p = argv[0]
  if (!p) { console.log('用法：原话.mjs open wlog:<会话8位>#<seq>'); process.exit(1) }


  const m = /^wlog:([0-9a-f]{6,})#(\d+)$/.exec(p)
  if (!m) { console.log('指针格式不对：wlog:<会话8位>#<seq>'); process.exit(1) }
  const pfx = m[1], seq = Number(m[2])
  const scenes = loadScenes()
  const logs = findLogs()
  let hit = null
  for (const [sess, info] of logs) {
    if (!sess.replace(/^session-/, '').startsWith(pfx)) continue
    hit = { sess, info }
    break
  }
  if (!hit) { console.log('找不到以 ' + pfx + ' 开头的会话'); process.exit(1) }
  const { evs } = readEvents(hit.info.path)
  const e = evs.find(x => x.seq === seq)
  if (!e) { console.log('那个会话里没有 seq=' + seq); process.exit(1) }
  const t = extractText(e.data)
  const scn = scenes.get(hit.sess)?.name || '?'
  console.log(`[${scn}] ${e.type} · seq=${e.seq} · ${fmtTime(e.time)}`)
  console.log('─'.repeat(60))
  console.log(t || '(空)')
  console.log('─'.repeat(60))
  console.log('└ 原文：' + hit.info.path)
}

// ── list / now ─────────────────────────────────────────
function list() {
  const idx = loadIndex()
  const byScn = new Map()
  for (const o of idx) {
    if (!byScn.has(o.scn)) byScn.set(o.scn, { n: 0, min: Infinity, max: 0 })
    const s = byScn.get(o.scn)
    s.n++
    if (o.ts) { s.min = Math.min(s.min, o.ts); s.max = Math.max(s.max, o.ts) }
  }
  if (!byScn.size) { console.log('索引是空的 —— 先跑 build'); return }
  for (const [k, v] of [...byScn.entries()].sort((a, b) => b[1].n - a[1].n)) {
    console.log(`${showScn(k).padEnd(8)} ${String(v.n).padStart(6)} 条   ${fmtTime(v.min)} → ${fmtTime(v.max)}`)
  }
}

function now() {
  const scenes = loadScenes()
  const self = resolveSelfScene(scenes)
  console.log('当前场景：' + (self || '（认不出 · DSH_SESSION_ID=' + (SELF_SESSION || '空') + '）'))
  let st = null
  try { st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) } catch {}
  if (!st) { console.log('索引：还没建过'); return }
  const age = Math.round((Date.now() - st.builtAt) / 1000)
  const humans = age < 60 ? age + ' 秒' : age < 3600 ? Math.round(age / 60) + ' 分钟' : Math.round(age / 3600) + ' 小时'
  console.log(`索引：建于 ${fmtTime(st.builtAt)}（${humans}前）· ${Object.keys(st.sessions || {}).length} 个会话`)
  if (self) {
    const idx = loadIndex()
    const mine = idx.filter(o => o.scn === self)
    console.log(`我这个场景：${mine.length} 条`)
  }
}

// ── main ───────────────────────────────────────────────
const argv = process.argv.slice(2)
const cmd = argv[0]
if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(`工作台记忆 —— 每个场景只看自己的

  node 原话.mjs build                  增量建索引
  node 原话.mjs <关键词...>              搜当前场景（默认，搜前自动增量刷新）
  node 原话.mjs <关键词> --no-build       不刷新，直接用旧索引（快）
  node 原话.mjs <关键词> --scene 研究     搜指定场景
  node 原话.mjs <关键词> --all           跨场景搜（每条会标场景）
  node 原话.mjs open wlog:xxxxxxxx#12   开原文
  node 原话.mjs list                    各场景条数
  node 原话.mjs now                     当前场景 / 索引新旧

★ 不指定场景时只搜当前会话；认不出当前会话就报错，不会退化成搜全部。`)
  process.exit(0)
}
if (cmd === 'build') build(argv.slice(1))
else if (cmd === 'open') open(argv.slice(1))
else if (cmd === 'list') list()
else if (cmd === 'now') now()
else search(argv)
