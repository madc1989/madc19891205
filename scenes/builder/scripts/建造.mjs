#!/usr/bin/env node
/**
 * 建造.mjs —— 「建造」场景的施工脚本（本场景 D 档，不登记成工作台工具）
 *
 * 依据：`Work Setting\研究\方案\建造场景-2026-11-25.md` §三.6 / §四 P1–P3。
 * 本轮只实现 init / check / plan 三步（apply / verify / rollback 留后面，未实现）。
 *
 * 用法：
 *   node "Work Setting\建造\脚本\建造.mjs" init  --vars <场景变量.json> [--out <产出目录>]
 *   node "Work Setting\建造\脚本\建造.mjs" check --out <产出目录> [--as builder] [--json]
 *   node "Work Setting\建造\脚本\建造.mjs" plan  --out <产出目录> [--json]
 *
 * 硬约束（照技能卡）：
 *   · init 只写产出目录（stage 镜像 + 变量表副本），不碰任何目标路径
 *   · check 不写任何目标路径（只读 + 判档 + 冲突检测）
 *   · plan 只写产出目录里的 落地单.json / 落地单.md
 *   · apply 不由本脚本自动执行（落笔人 = 机主 / 授权的 lead）
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WORKBENCH = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..', '..', '..')
const DSH_HOME = process.env.DSH_HOME || path.join(WORKBENCH, 'DHS_HOME')
const SHELL = path.join(WORKBENCH, 'Ontology', '壳')
const SCENARIOS = path.join(SHELL, '外壳', 'scenarios')
const INDEX = path.join(SCENARIOS, '_场景身份索引.md')
const QUANXIAN = path.join(SHELL, '工具', '修改权.mjs')

const argv = process.argv.slice(2)
const cmd = (argv[0] || '').toLowerCase()
const val = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] || '') : d }
const has = (k) => argv.includes(k)

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')
const now = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
const stamp = () => now().replace(/[-: ]/g, '').slice(0, 14)

function die(msg, code = 1) { console.error(`✗ ${msg}`); process.exit(code) }

/* ---------- 变量表 ---------- */

function loadVars(file) {
  let raw
  try { raw = readText(file) } catch (e) { die(`读不到变量表：${file}\n${e.message}`) }
  let v
  try { v = JSON.parse(raw) } catch (e) { die(`变量表不是合法 JSON：${file}\n${e.message}`) }
  if (!v || typeof v !== 'object') die('变量表必须是 JSON 对象')
  for (const k of ['id', 'name', 'panelId']) {
    if (typeof v[k] !== 'string' || !v[k].trim()) die(`变量表缺必填字段：${k}`)
  }
  if (!Array.isArray(v.files) || v.files.length === 0) die('变量表缺 files[]（至少一项）')
  v.files.forEach((f, i) => {
    if (!f || typeof f.target !== 'string' || !f.target.trim()) die(`files[${i}] 缺 target`)
    const a = f.action || 'create'
    if (!['create', 'insert', 'replace'].includes(a)) die(`files[${i}] action 只能是 create/insert/replace：${a}`)
    if (typeof f.content !== 'string') die(`files[${i}] 缺 content`)
    if (a === 'insert' && (typeof f.anchor !== 'string' || !f.anchor.trim())) die(`files[${i}] insert 必须带 anchor（锚点整行）`)
  })
  // 同一目标出现两次 ⇒ stage 镜像会互相覆盖、落地单也说不清先做哪个
  const seen = new Map()
  v.files.forEach((f, i) => {
    const key = path.normalize(absTarget(f.target)).toLowerCase()
    if (seen.has(key)) die(`files[${i}] 与 files[${seen.get(key)}] 目标重复：${f.target}（同一目标只能一项）`)
    seen.set(key, i)
  })
  return v
}

function substitute(text, v) {
  const vars = Object.assign({}, v.vars || {}, {
    id: v.id, name: v.name, panelId: v.panelId,
    sessionTitle: v.sessionTitle || v.name,
    sessionId: v.sessionId || '',
    today: now().slice(0, 10),
  })
  return String(text).replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m))
}

function absTarget(t) {
  return path.isAbsolute(t) ? path.normalize(t) : path.resolve(WORKBENCH, t)
}

function stageRel(target) {
  const rel = path.relative(WORKBENCH, target)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel
  return path.join('_abs', target.replace(/[:\\/]+/g, '_'))
}

/* ---------- init ---------- */

function cmdInit() {
  const varsFile = val('--vars')
  if (!varsFile) die('用法：init --vars <场景变量.json> [--out <产出目录>]')
  const v = loadVars(varsFile)
  const out = path.resolve(val('--out') || path.join(HERE, '..', '产出', `${v.id}-${stamp()}`))
  const stageDir = path.join(out, 'stage')

  fs.mkdirSync(stageDir, { recursive: true })
  const manifest = { id: v.id, name: v.name, panelId: v.panelId, createdAt: now(), varsFile: path.resolve(varsFile), items: [] }

  for (const [i, f] of v.files.entries()) {
    const target = absTarget(f.target)
    const action = f.action || 'create'
    const content = substitute(f.content, v)
    const rel = stageRel(target)
    const stageFile = path.join(stageDir, rel)
    fs.mkdirSync(path.dirname(stageFile), { recursive: true })
    fs.writeFileSync(stageFile, content, 'utf8')
    manifest.items.push({
      n: i + 1,
      target,
      action,
      stageRel: rel,
      anchor: action === 'insert' ? f.anchor : null,
      note: f.note || '',
      afterSha: sha(Buffer.from(content, 'utf8')),
      bytes: Buffer.byteLength(content, 'utf8'),
    })
    console.log(`  ✓ stage ${String(i + 1).padStart(2)}  ${action.padEnd(7)} ${rel}`)
  }

  fs.writeFileSync(path.join(stageDir, '_manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  fs.writeFileSync(path.join(out, '场景变量.json'), JSON.stringify(v, null, 2) + '\n', 'utf8')
  // 记录变量表来源，供 check 追溯
  fs.writeFileSync(path.join(out, '_init.json'), JSON.stringify({ varsFile: path.resolve(varsFile), at: now(), items: manifest.items.length }, null, 2) + '\n', 'utf8')

  console.log(`\n✓ init 完成：${manifest.items.length} 个 stage 文件`)
  console.log(`  产出目录：${out}`)
  console.log(`  下一步：node "${path.join(HERE, '建造.mjs')}" check --out "${out}"`)
}

/* ---------- 公共：读产出目录 ---------- */

function loadOut(outDir) {
  if (!outDir) die('缺 --out <产出目录>')
  const out = path.resolve(outDir)
  const mf = path.join(out, 'stage', '_manifest.json')
  if (!fs.existsSync(mf)) die(`找不到 stage\\_manifest.json —— 先跑 init：${mf}`)
  let manifest
  try { manifest = JSON.parse(readText(mf)) } catch (e) { die(`_manifest.json 不是合法 JSON：${e.message}`) }
  const varsPath = path.join(out, '场景变量.json')
  let vars = null
  if (fs.existsSync(varsPath)) { try { vars = JSON.parse(readText(varsPath)) } catch (e) { die(`场景变量.json 不是合法 JSON：${e.message}`) } }
  return { out, manifest, vars, stageDir: path.join(out, 'stage') }
}

function readStage(o, it) {
  const p = path.join(o.stageDir, it.stageRel)
  if (!fs.existsSync(p)) return null
  return fs.readFileSync(p)
}

/* ---------- check ---------- */

function fixTier(target, as) {
  try {
    const outTxt = execFileSync(process.execPath, [QUANXIAN, '--check', target, '--as', as, '--json'], { encoding: 'utf8' })
    const j = JSON.parse(outTxt.replace(/^\uFEFF/, ''))
    return { tier: j.tier, can: !!j.can, scope: j.scope || '', why: j.why || '' }
  } catch (e) {
    // 修改权 退出码非 0 时 stdout 可能仍是 JSON
    const s = (e.stdout || '').toString()
    try { const j = JSON.parse(s.replace(/^\uFEFF/, '')); return { tier: j.tier, can: !!j.can, scope: j.scope || '', why: j.why || '' } } catch { }
    return { tier: '?', can: false, scope: '', why: String(e.message).split('\n')[0] }
  }
}

function frontMatterName(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return null
  const n = /(^|\n)name\s*:\s*(.+)/.exec(m[1])
  return n ? n[2].trim().replace(/^["']|["']$/g, '') : null
}

function checkCore(o, as) {
  const { manifest, vars } = o
  const rows = []
  const add = (level, code, msg) => rows.push({ level, code, msg })

  /* 1 · 身份字段 */
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(manifest.id)) add('FAIL', 'ID-FMT', `场景 id 不合规：${manifest.id}（要求 [a-z][a-z0-9-]，2–32 位）`)
  if (!String(manifest.name || '').trim()) add('FAIL', 'NAME-EMPTY', '场景中文名为空')
  if (!/^[a-z][a-z0-9-]{1,31}$/.test(manifest.panelId)) add('FAIL', 'PANEL-FMT', `面板 id 不合规：${manifest.panelId}`)

  /* 2 · 唯一性 */
  const jsonFile = path.join(SCENARIOS, `${manifest.id}.json`)
  if (fs.existsSync(jsonFile)) add('FAIL', 'ID-DUP', `scenarios\\${manifest.id}.json 已存在`)
  if (fs.existsSync(INDEX)) {
    const idx = readText(INDEX)
    if (new RegExp('`' + manifest.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '`').test(idx)) add('FAIL', 'ID-IDX', `身份索引里已有 \`${manifest.id}\``)
  } else add('FAIL', 'IDX-MISS', `找不到身份索引：${INDEX}`)
  if (fs.existsSync(SCENARIOS)) {
    for (const f of fs.readdirSync(SCENARIOS).filter((x) => x.endsWith('.json'))) {
      try {
        const j = JSON.parse(readText(path.join(SCENARIOS, f)))
        for (const p of (j.panels || [])) {
          if (p.id === manifest.panelId) add('FAIL', 'PANEL-DUP', `面板 id ${manifest.panelId} 已被 ${f} 占用`)
        }
      } catch { /* 别人的 json 坏不是本单的问题 */ }
    }
  }

  /* 3 · stage 内容校验 */
  for (const it of manifest.items) {
    const buf = readStage(o, it)
    if (!buf) { add('FAIL', 'STAGE-MISS', `#${it.n} stage 文件缺失：${it.stageRel}`); continue }
    if (sha(buf) !== it.afterSha) add('FAIL', 'STAGE-SHA', `#${it.n} stage 与 manifest 记录的 sha 不一致`)
    const text = buf.toString('utf8')
    if (it.target.toLowerCase().endsWith('.json')) {
      try { JSON.parse(text) } catch (e) { add('FAIL', 'JSON-BAD', `#${it.n} 目标 ${it.target} 内容不是合法 JSON：${e.message}`) }
    }
    if (path.basename(it.target).toLowerCase() === 'skill.md') {
      const bytes = buf.length
      if (bytes > 12288) add('FAIL', 'SKILL-BIG', `#${it.n} 技能卡 ${bytes} B > 12288 B`)
      const want = path.basename(path.dirname(it.target))
      const got = frontMatterName(text)
      if (!got) add('FAIL', 'SKILL-FM', `#${it.n} 技能卡缺 front-matter 的 name`)
      else if (got !== want) add('FAIL', 'SKILL-NAME', `#${it.n} 技能卡 front-matter name=${got}，目录名=${want}`)
    }
  }

  /* 4 · 判档 + 5 · 冲突检测 */
  for (const it of manifest.items) {
    const t = fixTier(it.target, as)
    if (t.tier === 'E') add('FAIL', 'TIER-E', `#${it.n} ${it.target} 判 E 档（别人的地盘）—— 不许写`)
    else if (t.tier === 'C' || t.tier === 'A') add('WARN', 'TIER-C', `#${it.n} ${it.target} 判 ${t.tier} 档 —— 本脚本不落笔，须命令/lead 执行`)
    else if (t.tier === '?') add('WARN', 'TIER-?', `#${it.n} 判档失败：${t.why}`)

    const exists = fs.existsSync(it.target)
    const curSha = exists ? sha(fs.readFileSync(it.target)) : null
    it.beforeSha = curSha
    if (it.action === 'create') {
      if (exists) add('FAIL', 'CONFLICT', `#${it.n} create 但目标已存在：${it.target}`)
    } else if (it.action === 'replace') {
      if (!exists) add('FAIL', 'NO-TARGET', `#${it.n} replace 但目标不存在：${it.target}`)
    } else if (it.action === 'insert') {
      if (!exists) add('FAIL', 'NO-TARGET', `#${it.n} insert 但目标不存在：${it.target}`)
      else {
        const lines = readText(it.target).split(/\r?\n/)
        const hits = lines.filter((l) => l === it.anchor).length
        if (hits === 0) add('FAIL', 'ANCHOR-0', `#${it.n} insert 锚点找不到：${it.anchor}`)
        else if (hits > 1) add('FAIL', 'ANCHOR-N', `#${it.n} insert 锚点命中 ${hits} 次（必须唯一）：${it.anchor}`)
      }
    }
  }

  return rows
}

function printRows(rows) {
  const order = { FAIL: 0, WARN: 1, PASS: 2 }
  rows.sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9))
  for (const r of rows) {
    const icon = r.level === 'FAIL' ? '✗' : r.level === 'WARN' ? '⚠' : '✓'
    console.log(`  ${icon} ${r.level.padEnd(4)} ${r.code.padEnd(10)} ${r.msg}`)
  }
}

function cmdCheck() {
  const o = loadOut(val('--out'))
  const as = val('--as', 'builder')
  console.log(`检查 · ${o.out}`)
  console.log(`  场景 id=${o.manifest.id}  名=${o.manifest.name}  面板=${o.manifest.panelId}  项=${o.manifest.items.length}`)
  const rows = checkCore(o, as)
  const fails = rows.filter((r) => r.level === 'FAIL').length
  const warns = rows.filter((r) => r.level === 'WARN').length
  if (rows.length === 0) console.log('  ✓ 全部通过（0 项问题）')
  else printRows(rows)
  console.log(`\n${fails === 0 ? '✓ check 通过' : '✗ check 未通过'}：FAIL ${fails} · WARN ${warns} · 共 ${rows.length} 条`)
  if (has('--json')) {
    const j = { out: o.out, id: o.manifest.id, ok: fails === 0, fails, warns, rows }
    fs.writeFileSync(path.join(o.out, 'check结果.json'), JSON.stringify(j, null, 2) + '\n', 'utf8')
    console.log(`  （已写 ${path.join(o.out, 'check结果.json')}）`)
  }
  process.exit(fails === 0 ? 0 : 1)
}

/* ---------- plan ---------- */

function cmdPlan() {
  const o = loadOut(val('--out'))
  const rows = checkCore(o, 'builder')
  const fails = rows.filter((r) => r.level === 'FAIL')
  if (fails.length) {
    console.log('✗ plan 拒绝出单：check 未通过')
    printRows(fails)
    process.exit(1)
  }
  const items = o.manifest.items.map((it) => {
    const inserted = it.action === 'insert'
      ? String(readStage(o, it) || '').replace(/\r\n/g, '\n').replace(/\n$/, '')
      : null
    // insert 的 after-sha 必须是「插完之后的整文件」sha，不是插入片段本身的 sha
    let after = it.afterSha
    if (it.action === 'insert' && fs.existsSync(it.target)) {
      const sim = insertInto(readText(it.target), it.anchor, inserted)
      after = sim.ok ? sha(Buffer.from(sim.text, 'utf8')) : null
    }
    return {
      n: it.n,
      target: it.target,
      action: it.action,
      afterSha: after,
      beforeSha: it.beforeSha || null,
      anchor: it.anchor || null,
      insertedText: inserted,
      stageRel: it.stageRel,
      bytes: it.bytes,
      note: it.note || '',
    }
  })
  const doc = { id: o.manifest.id, name: o.manifest.name, panelId: o.manifest.panelId, generatedAt: now(), out: o.out, items }
  const jsonPath = path.join(o.out, '落地单.json')
  fs.writeFileSync(jsonPath, JSON.stringify(doc, null, 2) + '\n', 'utf8')

  const md = []
  md.push(`# 落地单 · ${o.manifest.name}（${o.manifest.id}）`, '')
  md.push(`> 生成：${now()} · 生成器：建造.mjs plan · 共 ${items.length} 项`, '')
  md.push('| # | 动作 | 目标路径 | after-sha | before-sha | 字节 |', '|---:|---|---|---|---|---:|')
  for (const it of items) {
    md.push(`| ${it.n} | ${it.action} | \`${it.target}\` | \`${it.afterSha.slice(0, 12)}\` | ${it.beforeSha ? '`' + it.beforeSha.slice(0, 12) + '`' : '—（新文件）'} | ${it.bytes} |`)
  }
  md.push('', '## insert 明细', '')
  const ins = items.filter((x) => x.action === 'insert')
  if (!ins.length) md.push('（无）')
  for (const it of ins) {
    md.push(`- #${it.n} 锚点：\`${it.anchor}\` → 插入行：\`${it.insertedText}\``)
  }
  md.push('', '## 落笔口径', '', '- `apply` 由机主或授权的 lead 执行（本脚本不自动落笔）。', '- 本单未 apply；目标文件未被改动。', '')
  const mdPath = path.join(o.out, '落地单.md')
  fs.writeFileSync(mdPath, md.join('\n'), 'utf8')

  const cnt = { create: 0, insert: 0, replace: 0 }
  items.forEach((i) => cnt[i.action]++)
  console.log(`✓ plan 完成：共 ${items.length} 项（create ${cnt.create} · insert ${cnt.insert} · replace ${cnt.replace}）`)
  console.log(`  落地单：${jsonPath}`)
  console.log(`  人读版：${mdPath}`)
  console.log('  ⛔ 未 apply：落笔人 = 机主 / 授权的 lead')
}

/* ---------- apply / verify / rollback ---------- */

const planPath = (out) => path.join(out, '落地单.json')
const recordPath = (out) => path.join(out, '_建造记录.json')

function loadPlan(o) {
  const p = planPath(o.out)
  if (!fs.existsSync(p)) die(`找不到落地单：${p} —— 先跑 plan`)
  let plan
  try { plan = JSON.parse(readText(p)) } catch (e) { die(`落地单不是合法 JSON：${e.message}`) }
  if (!Array.isArray(plan.items) || plan.items.length === 0) die('落地单没有 items')
  for (const it of plan.items) {
    if (typeof it.target !== 'string' || !it.target.trim()) die(`落地单项 #${it.n} 缺 target`)
    if (!['create', 'insert', 'replace'].includes(it.action)) die(`落地单项 #${it.n} action 非法：${it.action}`)
  }
  // 落地单必须与 stage 一一对应（防止落地单被改过、或指到 stage 外）
  const byN = new Map(o.manifest.items.map((x) => [x.n, x]))
  if (plan.items.length !== o.manifest.items.length) die(`落地单 ${plan.items.length} 项 ≠ manifest ${o.manifest.items.length} 项`)
  for (const it of plan.items) {
    const m = byN.get(it.n)
    if (!m) die(`落地单项 #${it.n} 在 manifest 里没有对应项`)
    if (path.normalize(m.target).toLowerCase() !== path.normalize(it.target).toLowerCase()) die(`#${it.n} 落地单目标与 manifest 不一致：${it.target}`)
    if (!fs.existsSync(path.join(o.stageDir, m.stageRel))) die(`#${it.n} stage 文件缺失：${m.stageRel}`)
  }
  return plan
}

function loadRecord(out) {
  const p = recordPath(out)
  if (!fs.existsSync(p)) return null
  try { return JSON.parse(readText(p)) } catch (e) { die(`_建造记录.json 不是合法 JSON：${e.message}`) }
}

function saveRecord(out, rec) { fs.writeFileSync(recordPath(out), JSON.stringify(rec, null, 2) + '\n', 'utf8') }

function mkdirsTracked(dir) {
  const missing = []
  let d = dir
  while (!fs.existsSync(d)) {
    missing.push(d)
    const up = path.dirname(d)
    if (up === d) break
    d = up
  }
  fs.mkdirSync(dir, { recursive: true })
  return missing
}

function insertInto(raw, anchor, insertedText) {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const idx = lines.findIndex((l) => l === anchor)
  if (idx < 0) return { ok: false, why: '锚点找不到' }
  if (lines.filter((l) => l === anchor).length > 1) return { ok: false, why: '锚点不唯一' }
  const ins = insertedText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  lines.splice(idx + 1, 0, ...ins)
  return { ok: true, text: lines.join(eol) }
}

function insertAfterAnchor(target, anchor, insertedText) {
  const r = insertInto(readText(target), anchor, insertedText)
  if (!r.ok) return r
  fs.writeFileSync(target, r.text, 'utf8')
  return { ok: true }
}

function removeInserted(target, anchor, insertedText) {
  const raw = readText(target)
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  const idx = lines.findIndex((l) => l === anchor)
  if (idx < 0) return { ok: false, why: '锚点找不到' }
  const ins = insertedText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const chunk = lines.slice(idx + 1, idx + 1 + ins.length)
  if (chunk.join('\n') !== ins.join('\n')) return { ok: false, why: '锚点后的行与记录不一致，不动（防删错）' }
  lines.splice(idx + 1, ins.length)
  fs.writeFileSync(target, lines.join(eol), 'utf8')
  return { ok: true }
}

function cmdApply() {
  const o = loadOut(val('--out'))
  const plan = loadPlan(o)
  const force = has('--force')
  const dry = has('--dry') || !force   // 默认 dry
  const as = val('--as', 'builder')
  console.log(`apply · ${o.out}`)
  console.log(`  模式：${dry ? 'DRY（不写盘，只看清单）' : 'FORCE（写盘）'} · 项数：${plan.items.length}`)

  let hard = 0
  const todo = []
  for (const it of plan.items) {
    const exists = fs.existsSync(it.target)
    const cur = exists ? sha(fs.readFileSync(it.target)) : null
    const t = fixTier(it.target, as)
    let verdict = '可执行'
    if (t.tier === 'E') { verdict = '✗ E 档（别人的地盘）—— 拒绝'; hard++ }
    else if (t.tier === 'C' || t.tier === 'A') verdict = `⚠ ${t.tier} 档 —— 属命令/lead 落笔范围`
    if (it.action === 'create') {
      if (exists && cur === it.afterSha) { verdict = '跳过（已落地，sha 相同）'; todo.push({ it, skip: true }) }
      else if (exists && !force) { verdict = '✗ 目标已存在（create）'; hard++ }
      else if (exists && force) verdict = '覆盖（--force）'
    } else if (it.action === 'replace') {
      if (!exists) { verdict = '✗ 目标不存在（replace）'; hard++ }
      else if (it.beforeSha && cur !== it.beforeSha && !force) { verdict = '✗ before-sha 不符'; hard++ }
    } else {
      if (!exists) { verdict = '✗ 目标不存在（insert）'; hard++ }
      else {
        const lines = readText(it.target).split(/\r?\n/)
        const hits = lines.filter((l) => l === it.anchor).length
        if (hits !== 1) { verdict = `✗ 锚点命中 ${hits} 次`; hard++ }
      }
    }
    console.log(`  #${String(it.n).padStart(2)} ${it.action.padEnd(7)} ${verdict}`)
    console.log(`       ${it.target}`)
    console.log(`       before=${it.beforeSha ? it.beforeSha.slice(0, 12) : '—'}  after=${it.afterSha.slice(0, 12)}  ${t.tier} 档`)
    if (!todo.find((x) => x.it.n === it.n && x.skip)) todo.push({ it, skip: false })
  }

  if (hard) {
    console.log(`\n✗ 预检未通过：${hard} 条硬冲突${dry ? '（dry 不写盘）' : '，拒绝写盘'}`)
    process.exit(1)
  }
  if (dry) { console.log('\n✓ dry 通过：清单可执行，0 写入'); return }

  const rec = { version: 1, id: plan.id, name: plan.name, out: o.out, appliedAt: now(), rolledBack: false, items: [] }
  const backupDir = path.join(o.out, 'backup')
  let written = 0
  for (const { it, skip } of todo) {
    if (skip) continue
    const entry = {
      n: it.n, target: it.target, action: it.action,
      beforeSha: null, afterSha: null, backup: null,
      anchor: it.anchor || null, insertedText: it.insertedText || null,
      createdDirs: [], at: now(),
    }
    if (fs.existsSync(it.target)) {
      entry.beforeSha = sha(fs.readFileSync(it.target))
      fs.mkdirSync(backupDir, { recursive: true })
      const bp = path.join(backupDir, `${String(it.n).padStart(2, '0')}_${path.basename(it.target).replace(/[^\w.-]+/g, '_')}`)
      fs.copyFileSync(it.target, bp)
      entry.backup = bp
    }
    const content = fs.readFileSync(path.join(o.stageDir, o.manifest.items.find((m) => m.n === it.n).stageRel))
    entry.createdDirs = mkdirsTracked(path.dirname(it.target))
    if (it.action === 'insert') {
      const r = insertAfterAnchor(it.target, it.anchor, it.insertedText)
      if (!r.ok) { console.error(`✗ #${it.n} insert 失败：${r.why}`); saveRecord(o.out, rec); process.exit(1) }
    } else {
      fs.writeFileSync(it.target, content, 'utf8')
    }
    entry.afterSha = sha(fs.readFileSync(it.target))
    rec.items.push(entry)
    saveRecord(o.out, rec)
    written++
    console.log(`  ✓ #${String(it.n).padStart(2)} ${it.action} 已写 ${it.target}`)
  }
  rec.finishedAt = now()
  rec.applied = true
  saveRecord(o.out, rec)
  console.log(`\n✓ apply 完成：写 ${written} 项（跳过 ${todo.filter((x) => x.skip).length} 项）`)
  console.log(`  记录：${recordPath(o.out)}`)
}

function cmdVerify() {
  const o = loadOut(val('--out'))
  const rec = loadRecord(o.out)
  if (!rec) die(`没有 _建造记录.json —— 还没 apply：${recordPath(o.out)}`)
  if (!rec.applied) die('_建造记录.json 显示 apply 未完成')
  console.log(`verify · ${o.out}`)
  let bad = 0
  let plan = null
  if (fs.existsSync(planPath(o.out))) { try { plan = JSON.parse(readText(planPath(o.out))) } catch { } }
  for (const it of rec.items) {
    const exists = fs.existsSync(it.target)
    if (!exists) { console.log(`  ✗ #${it.n} 文件不存在：${it.target}`); bad++; continue }
    const cur = sha(fs.readFileSync(it.target))
    if (cur !== it.afterSha) { console.log(`  ✗ #${it.n} sha 不符：期望 ${it.afterSha.slice(0, 12)} 实际 ${cur.slice(0, 12)}`); bad++; continue }
    const pi = plan && plan.items.find((x) => x.n === it.n)
    if (pi && pi.afterSha && pi.afterSha !== cur) { console.log(`  ✗ #${it.n} 与落地单 after-sha 不一致：单 ${pi.afterSha.slice(0, 12)} 实际 ${cur.slice(0, 12)}`); bad++; continue }
    if (it.action === 'insert') {
      const lines = readText(it.target).split(/\r?\n/)
      const idx = lines.findIndex((l) => l === it.anchor)
      const ins = String(it.insertedText || '').replace(/\n$/, '').split('\n')
      if (idx < 0 || lines.slice(idx + 1, idx + 1 + ins.length).join('\n') !== ins.join('\n')) {
        console.log(`  ✗ #${it.n} 插入行不在锚点后：${it.target}`); bad++; continue
      }
    }
    console.log(`  ✓ #${String(it.n).padStart(2)} ${it.action.padEnd(7)} sha ${cur.slice(0, 12)}`)
  }
  const missing = o.manifest.items.filter((m) => !rec.items.find((r) => r.n === m.n))
  if (missing.length) { console.log(`  ✗ 落地单外/未落地项 ${missing.length} 个`); bad += missing.length }
  console.log(`\n${bad === 0 ? '✓ verify 全绿' : '✗ verify 未过'}：${rec.items.length} 项 · 红 ${bad}`)
  process.exit(bad === 0 ? 0 : 1)
}

function cmdRollback() {
  const o = loadOut(val('--out'))
  const rec = loadRecord(o.out)
  if (!rec || !rec.items.length) { console.log('✓ 没有可撤的记录（_建造记录.json 空或缺）'); return }
  const dry = has('--dry')
  console.log(`rollback · ${o.out}${dry ? '（DRY）' : ''}`)
  let bad = 0
  const reversed = [...rec.items].reverse()
  for (const it of reversed) {
    if (it.rolledBackAt) { console.log(`  · #${it.n} 已撤过，跳过`); continue }
    const exists = fs.existsSync(it.target)
    if (it.action === 'create') {
      if (exists) {
        if (dry) { console.log(`  dry 删 #${it.n} ${it.target}`); continue }
        fs.unlinkSync(it.target)
        console.log(`  ✓ #${it.n} create 已删 ${it.target}`)
      } else console.log(`  · #${it.n} 已不存在，跳过`)
      for (const d of it.createdDirs || []) { try { if (fs.existsSync(d) && fs.readdirSync(d).length === 0) fs.rmdirSync(d) } catch { } }
    } else if (it.action === 'replace') {
      if (!it.backup || !fs.existsSync(it.backup)) { console.log(`  ✗ #${it.n} 没有备份，无法恢复`); bad++; continue }
      if (dry) { console.log(`  dry 恢复 #${it.n} ${it.target}`); continue }
      fs.copyFileSync(it.backup, it.target)
      console.log(`  ✓ #${it.n} replace 已从备份恢复 ${it.target}`)
    } else {
      if (!exists) { console.log(`  · #${it.n} 目标不在，跳过`); continue }
      if (dry) { console.log(`  dry 删插入行 #${it.n} ${it.target}`); continue }
      const r = removeInserted(it.target, it.anchor, it.insertedText)
      if (!r.ok) { console.log(`  ✗ #${it.n} ${r.why}`); bad++; continue }
      console.log(`  ✓ #${it.n} insert 已删插入行 ${it.target}`)
    }
    if (!dry) { it.rolledBackAt = now(); saveRecord(o.out, rec) }
  }
  if (dry) return
  rec.rolledBack = true
  rec.rolledBackAt = now()
  saveRecord(o.out, rec)
  console.log(`\n${bad === 0 ? `✓ rollback 完成（撤 ${reversed.length} 项）` : `✗ rollback 有 ${bad} 项没撤净`}`)
  process.exit(bad === 0 ? 0 : 1)
}

/* ---------- 入口 ---------- */

try {
  if (cmd === 'init') cmdInit()
  else if (cmd === 'check') cmdCheck()
  else if (cmd === 'plan') cmdPlan()
  else if (cmd === 'apply') cmdApply()
  else if (cmd === 'verify') cmdVerify()
  else if (cmd === 'rollback') cmdRollback()
  else if (cmd === 'vars' || cmd === '--help' || cmd === 'help') {
    console.log('用法：建造.mjs <命令> [选项]')
    console.log('  init     --vars <场景变量.json> [--out <产出目录>]')
    console.log('  check    --out <产出目录> [--as builder] [--json]     不写目标')
    console.log('  plan     --out <产出目录>                            出落地单')
    console.log('  apply    --out <产出目录> [--dry|--force] [--as builder]  默认 --dry')
    console.log('  verify   --out <产出目录>                            核对记录与 sha')
    console.log('  rollback --out <产出目录> [--dry]                    只认 _建造记录.json')
  } else {
    console.error('用法：建造.mjs <init|check|plan|apply|verify|rollback> [选项]')
    process.exit(2)
  }
} catch (e) {
  console.error(`✗ 建造.mjs 异常：${e && e.message ? e.message : e}`)
  if (process.env.DEBUG) console.error(e.stack)
  process.exit(1)
}
