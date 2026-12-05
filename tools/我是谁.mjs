#!/usr/bin/env node
/**
 * 我是谁.mjs —— 让工作台里的场景会话认出「我是哪个场景」
 *
 * 为什么要有它：DSH 不会告诉会话它叫什么（注入里只有 "Your name is lead"）。
 *   会话标题只活在 GUI 里。但 DSH_SESSION_ID 是环境变量，是硬钥匙。
 *   用它去 scenarios/*.json 里查 sessionId，就能确定身份。
 *
 * 用法：
 *   node "...\工具\我是谁.mjs"                  # 在场景会话里跑，认自己
 *   node ...\我是谁.mjs --json                 # 给脚本吃
 *   node ...\我是谁.mjs --id session-xxx       # 手动指定会话
 *   node ...\我是谁.mjs --check                # 自检四个场景的路径（不需要在场景里跑）
 *
 * ★ 口径（2026-11-18 收紧，改之前先读这段）
 *   1. 真身唯一：场景的家当住在「场景真身目录」里（现在是 <DSH_HOME>\场景）。
 *      DSH_HOME 由启动脚本传给引擎 —— 2026-11-20 切新树后只认它，不写死盘符；没设才退回旧路径兜底。
 *      本脚本一律 realpath 归一，输出**真身**，不再吐链接路径 —— 谁引用都对得上。
 *      换真身只需在壳上重指 junction，这里不用改代码。
 *   2. 目录名取 scenario 文件的 name 字段，**不是**面板显示标题。
 *      改面板标题不该把目录搬走 —— 这是一个会安静炸掉的坑。
 *   3. 路径打 ✗ 时要明确说「该建什么」，不能只报一个不存在的路径就完事。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { wsOf } from './_场景根.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// SR = 「12-源码照搬」这一层的根。★ 不是 D:\work\StarWorkbench —— 外壳/引擎数据 都在 SR 下。
const SR = process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..')
const SCEN = path.join(SR, '外壳', 'scenarios')

/** realpath；解不开就原样返回，不因为路径不存在而崩 */
function real(p) {
  try { return fs.realpathSync(p) } catch { return p }
}

// ★ 真身归一：不管给的是 junction 还是真身，后面一律用真身。
// 2026-11-20 切新树：场景真身 = <DSH_HOME>\场景。没设 DSH_HOME 才退回旧路径兜底
// （手工跑脚本时会发生；那时如果旧树也已经搬走，下面的 ✗ 会直说缺什么）。
const MEM_RAW = process.env.DSH_SCENE_MEMORY
  || (process.env.DSH_HOME ? path.join(process.env.DSH_HOME, '场景') : path.join(SR, '引擎数据', '.dsh', '场景记忆'))
const MEM = real(MEM_RAW)
const MEM_IS_LINK = path.resolve(MEM_RAW) !== path.resolve(MEM)
// 2026-12-02 归一化-1：技能卡跟着场景走 —— `Work Setting\<场景名>\技能\SKILL.md` 优先；
//   旧的 `skills\<场景 id>\SKILL.md` 留作兼容（`skills\` 现在只剩 boot + 两个模板）。
const WS_ROOT = process.env.DSH_WS_DIR || path.join(path.resolve(HERE, '..', '..', '..'), 'Work Setting')

const argv = process.argv.slice(2)
const idFlag = argv.indexOf('--id')
const SELF = (idFlag >= 0 ? argv[idFlag + 1] : '') || process.env.DSH_SESSION_ID || ''
const asJson = argv.includes('--json')
const asCheck = argv.includes('--check')

function die(msg, hint, extra) {
  if (asJson) {
    console.log(JSON.stringify({ ok: false, error: msg, hint: hint || '', extra: extra || null }, null, 2))
  } else {
    console.error('✗ ' + msg)
    if (hint) console.error('  ' + hint)
    if (extra) for (const l of [].concat(extra)) console.error('  ' + l)
  }
  process.exit(1)
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory() } catch { return false }
}

function readScenes() {
  if (!isDir(SCEN)) {
    die('场景表目录不存在：' + SCEN,
      'DSH_WORKBENCH_ROOT 应该指向「有 外壳\\scenarios 的那一层」（即 Ontology）')
  }
  const out = []
  for (const f of fs.readdirSync(SCEN)) {
    if (!f.endsWith('.json')) continue
    let j
    try { j = JSON.parse(fs.readFileSync(path.join(SCEN, f), 'utf8')) } catch { continue }
    const panels = Array.isArray(j.panels) ? j.panels : Object.values(j.panels || {})
    out.push({ file: f, json: j, panels: panels.filter((p) => p && typeof p === 'object') })
  }
  return out
}

/* ========================= 自检模式 ========================= */

if (asCheck) {
  const rows = []
  let bad = 0

  for (const s of readScenes()) {
    const j = s.json
    const dirName = String(j.name || '').trim()
    const harness = s.panels.filter((p) => p.type === 'harness')

    const row = {
      file: s.file,
      sceneId: j.id || s.file.replace(/\.json$/, ''),
      dirName,
      panels: harness.length,
      sessionIds: harness.map((p) => p.sessionId || ''),
      dirExists: false,
      skillExists: false,
      memoryExists: false,
      cardExists: false,
      cardPointed: false,
      cardOk: false,
      cardLines: 0,
      cardBytes: 0
    }

    if (!dirName) {
      row.problem = '场景 json 缺 name 字段，无法确定目录名'
      bad++
      rows.push(row)
      continue
    }

    // 2026-12-02 归一化-2：记忆四件搬进 Work Setting 新根 ⇒ 场景的“家”取 wsOf
    const dir = wsOf(path.join(MEM, dirName))
    row.dir = dir
    row.dirExists = isDir(dir)
    row.memory = path.join(dir, '.mnemon')   // 2026-12-03 起记忆在 .mnemon 记忆空间，旧 md 已归档
    row.memoryExists = isDir(row.memory)

    // ★ 2026-11-21 回原厂口径：技能正文就在 技能目录/<场景 id>/SKILL.md（不再设「场景/<name>/SKILL.md」指路卡）。
    //    上限沿用原厂 §2.2：≤ 12 KB；超了就拆参考文件，别压。
    const CARD_MAX_BYTES = 12288
    // 2026-11-20 16:24 技能真身搬进 engine-home\skills（引擎自己的家）；旧的 引擎数据\.dsh\skills 只留作兼容候选。
    const cardBases = [
      process.env.DSH_HOME ? path.join(process.env.DSH_HOME, 'skills') : '',
      path.join(SR, '..', 'engine-home', 'skills'),
      path.join(SR, '引擎数据', '.dsh', 'skills')
    ].filter(Boolean)
    // 候选顺序：先场景自己的 workspace（2026-12-02 起），再旧的 skills\<场景 id>\
    const cardCandidates = [path.join(WS_ROOT, dirName, '技能', 'SKILL.md')]
    for (const base of cardBases) cardCandidates.push(path.join(base, row.sceneId, 'SKILL.md'))
    for (const c of cardCandidates) {
      if (!fs.existsSync(c)) continue
      row.cardPath = c
      row.cardExists = true
      const raw = fs.readFileSync(c, 'utf8')
      row.cardBytes = Buffer.byteLength(raw)
      row.cardLines = raw.split(/\r?\n/).length
      row.cardOk = row.cardBytes <= CARD_MAX_BYTES
      break
    }

    if (!row.dirExists && !row.memoryExists && !harness.length) {
      row.skipped = '实验场景（不绑会话、没有目录）—— 跳过，不算错'
      rows.push(row)
      continue
    }

    const missing = []
    if (!row.dirExists) missing.push('目录 ' + dir)
    if (!row.memoryExists) missing.push('记忆空间 .mnemon')
    if (!harness.length) missing.push('harness 面板')
    if (harness.some((p) => !p.sessionId)) missing.push('面板缺 sessionId')
    if (!row.cardExists) missing.push("技能正文（Work Setting\\" + dirName + "\\技能\\SKILL.md 或 skills\\" + row.sceneId + "\\SKILL.md）")
    else if (row.cardBytes > CARD_MAX_BYTES) missing.push('技能超长 ' + row.cardBytes + 'B（上限 ' + CARD_MAX_BYTES + 'B —— 拆参考文件，别删判据）')
    if (missing.length) { row.problem = '缺 ' + missing.join(' / '); bad++ }
    rows.push(row)
  }

  if (asJson) {
    console.log(JSON.stringify({
      ok: bad === 0, sceneHome: MEM, sceneHomeRaw: MEM_RAW, isLink: MEM_IS_LINK, scenes: rows
    }, null, 2))
    process.exit(bad === 0 ? 0 : 1)
  }

  console.log('')
  console.log(' 场景真身   ' + MEM + (MEM_IS_LINK ? '   （由 ' + MEM_RAW + ' 解出）' : ''))
  console.log(' 场景表     ' + SCEN)
  console.log('')
  for (const r of rows) {
    if (r.skipped) {
      console.log('  ○ ' + (r.dirName || '(无 name)') + '   [' + r.sceneId + ']   ' + r.skipped)
      console.log('')
      continue
    }
    const ok = !r.problem
    console.log('  ' + (ok ? '✓' : '✗') + ' ' + (r.dirName || '(无 name)') + '   [' + r.sceneId + ']')
    console.log('      ' + (r.memoryExists ? '✓' : '✗') + ' 记忆空间 .mnemon  ' + (r.memory || ''))
    console.log('      ' + (r.cardOk ? '✓' : '✗') + ' 引擎卡 ' + (r.cardExists ? r.cardBytes + 'B/' + r.cardLines + '行' : '(缺)') + '  ' + (r.cardPath || ''))
    console.log('      ' + (r.panels ? '✓' : '✗') + ' 面板 ' + r.panels + ' 个  ' +
      r.sessionIds.map((x) => x ? x.slice(0, 18) + '…' : '(无 sessionId)').join(', '))
    if (r.problem) console.log('      ⚠ ' + r.problem)
    console.log('')
  }
  const checked = rows.filter(function (r) { return !r.skipped }).length
  console.log(bad === 0 ? ' ' + checked + ' 个场景全部一致（含引擎技能卡）。' : ' 有 ' + bad + ' 个场景不对，见上。')
  console.log('')
  process.exit(bad === 0 ? 0 : 1)
}

/* ========================= 认人模式 ========================= */

if (!SELF) die('没有 DSH_SESSION_ID',
  '这个脚本要在工作台的场景会话里跑；命令行手跑用 --id session-xxx')

let found = null
let scanned = 0
for (const s of readScenes()) {
  for (const p of s.panels) {
    scanned++
    if (p.sessionId && p.sessionId === SELF) {
      found = {
        sceneId: s.json.id || s.file.replace(/\.json$/, ''),
        // ★ name 优先：面板显示标题只作兜底，改它不该搬目录
        sceneName: String(s.json.name || p.sessionTitle || '').trim(),
        panelId: p.id,
        panelTitle: p.title,
        file: s.file
      }
    }
  }
}

if (!found) {
  die('这条会话不在任何场景里',
    'DSH_SESSION_ID = ' + SELF + '；扫了 ' + scanned + ' 个面板',
    ['多半是 外壳\\scenarios\\*.json 里那个面板的 sessionId 没回填成你现在这条。',
      '把那个 panel 的 sessionId 改成 ' + SELF + ' 就好。'])
}

if (!found.sceneName) {
  die('场景 ' + found.sceneId + ' 缺 name 字段',
    '在 ' + found.file + ' 里补一个 "name": "<场景目录名>"')
}

const sceneDir = wsOf(path.join(MEM, found.sceneName))
// 2026-11-21 回原厂：技能正文 = <DSH_HOME>\skills\<场景 id>\SKILL.md；场景目录只放记忆
const SKILLS = path.join(path.dirname(MEM), 'skills')
// 2026-12-02 归一化-1：先读自己 workspace 的卡（Work Setting\<场景名>\技能\），没有再回落旧 skills\<id>\
const wsSkillFile = path.join(WS_ROOT, found.sceneName, '技能', 'SKILL.md')
const skillFile = fs.existsSync(wsSkillFile) ? wsSkillFile : path.join(SKILLS, found.sceneId, 'SKILL.md')
const memFile = path.join(sceneDir, '.mnemon')
const isCommand = found.panelId === 'cmd-chat'

/* 回执销账（2026-11-19）：从台账反查本场景最近一笔「未销账」派单的 id，
   拼进回执命令的 --reply —— 对方照抄这条命令回执，派单.mjs 就能回填那笔的 ack。
   ★ 只读；台账坏/没有未销账派单就退化为不带 --reply 的旧格式，不影响认身份。
   ★ 为什么不写死在 SKILL.md：--reply 的值是每笔派单随机生成的，静态模板里填不了。 */
function openDispatchFor(panelId, sceneName) {
  try {
    const ledger = path.join(MEM, '_共享记忆', '_派单台账.jsonl')
    if (!fs.existsSync(ledger)) return null
    const rows = fs.readFileSync(ledger, 'utf8').split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => { try { return JSON.parse(l) } catch (e) { return null } })
      .filter(Boolean)
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]
      if (r.kind === '派单' && !r.ack && !r.closed && r.id && (r.to === panelId || r.scene === sceneName)) return r
    }
  } catch (e) { /* 台账读不动：退回旧格式，不崩 */ }
  return null
}
const openD = isCommand ? null : openDispatchFor(found.panelId, found.sceneName)

const dirExists = isDir(sceneDir)
const skillExists = fs.existsSync(skillFile)
const memExists = fs.existsSync(memFile)
const sharedDir = path.join(MEM, '_共享记忆')

const out = {
  ok: true,
  self: {
    sessionId: SELF,
    sceneId: found.sceneId,
    sceneName: found.sceneName,
    panelId: found.panelId,
    panelTitle: found.panelTitle
  },
  paths: {
    sceneHome: MEM,
    sceneHomeRaw: MEM_RAW,
    sceneHomeIsLink: MEM_IS_LINK,
    sceneDir,
    sceneDirExists: dirExists,
    skill: skillFile,
    skillExists,
    memory: memFile,
    memoryExists: memExists,
    sharedMemory: sharedDir,
    sharedMemoryExists: isDir(sharedDir)
  },
  receipt: isCommand ? null : {
    target: 'cmd-chat',
    // 有未销账派单就带 --reply（照抄即销账）+ --from（署名本场景）；没有就退回旧格式
    replyTo: openD ? openD.id : '',
    command: 'node "' + path.join(HERE, '派单.mjs') + '" --to cmd-chat "<结论>｜<证据>｜<路径>" --kind 回执'
      + (openD ? ' --reply ' + openD.id : '') + ' --from ' + found.sceneName + ' --go'
  }
}

if (asJson) {
  console.log(JSON.stringify(out, null, 2))
  process.exit(0)
}

console.log('')
console.log('你是「' + found.sceneName + '」')
console.log('  面板        ' + found.panelId + '（' + found.panelTitle + '）')
console.log('  场景 id     ' + found.sceneId)
console.log('  会话        ' + SELF)
console.log('')
console.log('你的家当（' + MEM + '）')
console.log('  技能        ' + (skillExists ? '✓ ' : '✗ 缺 ') + skillFile)
console.log('  记忆        ' + (memExists ? '✓ ' : '✗ 缺 ') + memFile)
console.log('  共享记忆    ' + (out.paths.sharedMemoryExists ? '✓ ' : '✗ 缺 ') + sharedDir)
console.log('')
if (!dirExists || !skillExists || !memExists) {
  console.log('⚠ 打 ✗ 的是「这个场景还没建好」，不是路找错了：')
  if (!dirExists) console.log('   · 建目录 ' + sceneDir)
  if (!skillExists) console.log('   · 在里面建 SKILL.md（写你的职责边界、不能干什么）')
  if (!memExists) console.log('   · 在里面建 .mnemon 记忆空间（用 mnemon 建库或导入）')
  console.log('')
}
if (isCommand) {
  console.log('你是路由台：只读 + 派活，⛔ 不动手干活。')
} else {
  console.log('干完怎么回执')
  if (openD) console.log('  ★ 你有 1 笔派单还没销账（' + String(openD.id).slice(0, 8) + '），以下命令已带 --reply，照抄回执即自动销账：')
  console.log('  ' + out.receipt.command)
  if (!openD) console.log('  （台账里没有你的未销账派单，这条不带 --reply；主动汇报用它，不销账。）')
}
console.log('')
