#!/usr/bin/env node
/**
 * 归档.mjs —— ⑦归档：三个月后还能查「谁、何时、办了没」（00-核心机制/七-消息与交付.md 第7环）
 *
 * 判据不是"删掉旧的"，是"旧的搬走还能查"。所以本工具做三件事：
 *   1. report  —— 只读报：哪些活跃消息超期可归档（默认 3 个月）
 *   2. run     —— 真搬：先快照 → 按月搬进 归档\YYYY-MM\ → 逐行核对没丢 → 主文件留指针
 *   3. 查 <词> —— 跨归档 + 活跃一起搜（谁/何时/办了没，一行命中）
 *
 * 硬要求（00-核心机制/二-记忆机制.md §6「减肥的硬要求：只搬不丢，而且必须能证明」）：
 *   · 先存"搬之前"快照，再动手（没快照就没法证明没丢）
 *   · 逐行核对：搬前超期行 == 归档文件行；搬后主文件 == 原非超期行；0 差异才算成功
 *   · 主文件不删内容不留黑洞——留一行指针指到归档批次
 *
 * 归档什么：
 *   · 派单台账 _派单台账.jsonl（按行 at 的月份）
 *   · 通知看板 _跨场景通知.md（按横幅 [YYYY-MM-DD ...] 的月份）
 *   每批次一个目录：归档\YYYY-MM\ 下放 ledger.jsonl + board.md + 快照 + 核对报告
 *
 * ★ report / 查 / --help 只读；只有 run 才写，且只写归档目录 + 重写两个主文件（重写前必有快照）。
 *
 * 用法：
 *   node 工具\归档.mjs                      # = report
 *   node 工具\归档.mjs report [--months 3]   # 只报可归档的，不动文件
 *   node 工具\归档.mjs run [--months 3]      # 真搬（先快照+核对）
 *   node 工具\归档.mjs 查 <关键词>           # 跨归档+活跃检索
 *
 * 路径口径与 预读/分诊/派单 一致：realpath 归一到场景真身。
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
const ARCHIVE = path.join(SHARED, '归档')

const argv = process.argv.slice(2)
const cmd = (argv[0] && !argv[0].startsWith('--')) ? argv[0] : 'report'
const mi = argv.indexOf('--months')
const MONTHS = mi >= 0 ? Math.max(1, Number(argv[mi + 1]) || 3) : 3
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
const short = (s, n) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x }

/*  cutoff = 当前月份往前推 MONTHS 个月；早于 cutoff 的月份算超期。
   例：今天 2026-11、MONTHS=3 → cutoff=2026-08 → 2026-08 及更早可归档？
   取"严格早于 cutoff"= 2026-07 及更早，正好留满 3 个月活跃窗口（8/9/10/11）。 */
const now = new Date()
// ★ 与 派单.mjs now() 同一口径：本地时间（toISOString() 是 UTC，会差 8 小时）。
const nowLocal = () => {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
}
const cutoff = new Date(now.getFullYear(), now.getMonth() - MONTHS, 1)
const cutKey = cutoff.getFullYear() + '-' + String(cutoff.getMonth() + 1).padStart(2, '0')
const isOld = (at) => { const k = String(at || '').slice(0, 7); return /^\d{4}-\d{2}$/.test(k) && k < cutKey }

/* 台账：一行一条，at 定月份 */
const ledgerLines = read(LEDGER).split(/\r?\n/).filter((l) => l.trim())
const ledgerRows = ledgerLines.map((l) => { try { return JSON.parse(l) } catch { return null } })
const ledgerOld = [], ledgerKeep = []
ledgerLines.forEach((l, i) => { (isOld(ledgerRows[i] && ledgerRows[i].at) ? ledgerOld : ledgerKeep).push(l) })

/* 通知看板：横幅行 "- [YYYY-MM-DD ...]" 定月份；非横幅（标题/说明）永远留主文件 */
const boardAll = read(BOARD).split(/\r?\n/)
const boardOld = [], boardKeep = []
for (const l of boardAll) {
  const m = /^\s*-\s*\[(\d{4}-\d{2}-\d{2})/.exec(l)
  if (m && isOld(m[1])) boardOld.push(l); else boardKeep.push(l)
}

const bucketOf = (at) => String(at || '').slice(0, 7)
const groupBy = (arr, keyOf) => arr.reduce((m, x) => { const k = keyOf(x); (m[k] = m[k] || []).push(x); return m }, {})
const ledgerBuckets = groupBy(ledgerOld, (l) => { const i = ledgerLines.indexOf(l); return bucketOf(ledgerRows[i] && ledgerRows[i].at) })
const boardBuckets = groupBy(boardOld, (l) => { const m = /^\s*-\s*\[(\d{4}-\d{2}-\d{2})/.exec(l); return m ? m[1].slice(0, 7) : '未知' })

function report() {
  console.log('\n════════ 归档体检 · ' + nowLocal().slice(0, 10) + ' ════════')
  console.log('  活跃窗口：最近 ' + MONTHS + ' 个月（' + cutKey + ' 及以后留主文件；更早归档）')
  console.log('\n台账：' + ledgerLines.length + ' 条 → 可归档 ' + ledgerOld.length + ' 条 / 留 ' + ledgerKeep.length + ' 条')
  for (const [k, v] of Object.entries(ledgerBuckets)) console.log('    ' + k + '：' + v.length + ' 条')
  console.log('通知：横幅可归档 ' + boardOld.length + ' 条 / 留 ' + boardKeep.filter((l) => /^\s*-\s*\[/.test(l)).length + ' 条（非横幅行永远留）')
  for (const [k, v] of Object.entries(boardBuckets)) console.log('    ' + k + '：' + v.length + ' 条')
  if (!ledgerOld.length && !boardOld.length) {
    console.log('\n  ✓ 当前没有超期消息——台账全在活跃窗口内，不用归档。')
    console.log('    （归档环是"到线动作"，不是每次都动；等三个月前的消息攒出来再 run。）\n')
  } else {
    console.log('\n  ⇒ 真搬跑 `node 工具\\归档.mjs run`。会先快照、按月归档、逐行核对、主文件留指针。')
    console.log('    本命令只读，什么都没动。\n')
  }
}

/* 查 <词>：扫归档目录所有 ledger.jsonl / board.md + 活跃主文件，命中行一起打印 */
function search(q) {
  if (!q) { console.error('用法：node 工具\\归档.mjs 查 <关键词>'); process.exit(1) }
  const hits = []
  const scan = (file, where) => {
    if (!fs.existsSync(file)) return
    read(file).split(/\r?\n/).forEach((l, i) => {
      if (!l.trim() || !l.toLowerCase().includes(q.toLowerCase())) return
      let who = '', when = '', done = ''
      if (/\.jsonl$/i.test(file)) {
        try { const o = JSON.parse(l); who = o.scene || o.to || ''; when = o.at || ''; done = o.ack ? '已回执' : (o.closed ? '已作废:' + String(o.closed.reason || '').slice(0, 24) : (o.kind === '回执' ? '回执' : '未销账')) } catch {}
        hits.push({ where: where + ':' + (i + 1), who, when, done, text: short(l, 120) })
      } else {
        const w = /→\s*([^（]+)（/.exec(l); who = w ? w[1].trim() : ''
        const t = /\[(\d{4}-\d{2}-\d{2}[^\]]*)\]/.exec(l); when = t ? t[1] : ''
        hits.push({ where: where + ':' + (i + 1), who, when, done: '', text: short(l, 120) })
      }
    })
  }
  scan(LEDGER, '活跃台账'); scan(BOARD, '活跃通知')
  if (fs.existsSync(ARCHIVE)) {
    for (const d of fs.readdirSync(ARCHIVE).sort()) {
      scan(path.join(ARCHIVE, d, 'ledger.jsonl'), '归档/' + d + '/台账')
      scan(path.join(ARCHIVE, d, 'board.md'), '归档/' + d + '/通知')
    }
  }
  console.log('\n════════ 归档检索：「' + q + '」→ ' + hits.length + ' 条命中 ════════')
  if (!hits.length) console.log('  （没有命中。注意：非横幅的历史正文若被搬走，在这里能搜到。）')
  for (const h of hits) {
    console.log('  · ' + h.where + ' | ' + (h.when || '—') + ' | ' + (h.who || '?') + (h.done ? ' | ' + h.done : ''))
    console.log('      ' + h.text)
  }
  console.log('')
}

/* run：先快照 → 按月搬 → 逐行核对（0 差异才算成功）→ 主文件留指针 */
function run() {
  if (!ledgerOld.length && !boardOld.length) { console.log('没有超期消息可归档（活跃窗口 ' + cutKey + ' 起）。一个字没动。'); return }
  const stamp = nowLocal().replace(' ', 'T').replace(/[:]/g, '-')
  const snapDir = path.join(ARCHIVE, '_快照', stamp)
  fs.mkdirSync(snapDir, { recursive: true })

  /* ① 快照：搬之前原样存两份（含全量），这是"能证明没丢"的前提（§6） */
  fs.writeFileSync(path.join(snapDir, '台账.before.jsonl'), read(LEDGER))
  fs.writeFileSync(path.join(snapDir, '通知.before.md'), read(BOARD))
  console.log('① 快照已存：' + path.relative(SHARED, snapDir))

  /* ② 按月归档：账与通知各自按 at 月份分桶写入 */
  const months = [...new Set([...Object.keys(ledgerBuckets), ...Object.keys(boardBuckets)])].sort()
  for (const mon of months) {
    const dir = path.join(ARCHIVE, mon)
    fs.mkdirSync(dir, { recursive: true })
    const lRows = ledgerBuckets[mon] || [], bRows = boardBuckets[mon] || []
    if (lRows.length) fs.writeFileSync(path.join(dir, 'ledger.jsonl'), lRows.join('\n') + '\n')
    if (bRows.length) fs.writeFileSync(path.join(dir, 'board.md'), bRows.join('\n') + '\n')
    console.log('② 归档 ' + mon + '：台账 ' + lRows.length + ' 条 / 通知 ' + bRows.length + ' 条')
  }

  /* ③ 重写主文件：只留活跃行 + 一行指针（指针不伪装成数据行，台账用 JSON、看板用注释） */
  const pointerL = JSON.stringify({ kind: '归档指针', at: cutKey, note: '更早消息见 _共享记忆\\归档\\YYYY-MM\\；用 归档.mjs 查 <词> 跨档检索' })
  const newLedger = [...ledgerKeep, pointerL].join('\n') + '\n'
  const pointerB = '<!-- 归档指针：更早通知见 归档\\YYYY-MM\\，用 归档.mjs 查 <词> -->'
  const newBoard = boardKeep.join('\n').replace(/\s*$/, '') + '\n' + pointerB + '\n'
  fs.writeFileSync(LEDGER, newLedger)
  fs.writeFileSync(BOARD, newBoard)

  /* ④ 逐行核对：搬前超期行 == 归档行；搬后主文件非指针行 == 原保留行。0 差异才算成功 */
  const problems = []
  for (const mon of months) {
    const lRows = (ledgerBuckets[mon] || []).sort()
    const archived = read(path.join(ARCHIVE, mon, 'ledger.jsonl')).split(/\r?\n/).filter((l) => l.trim()).sort()
    if (JSON.stringify(lRows) !== JSON.stringify(archived)) problems.push(mon + ' 台账搬前≠归档')
    const bRows = (boardBuckets[mon] || []).sort()
    const archivedB = read(path.join(ARCHIVE, mon, 'board.md')).split(/\r?\n/).filter((l) => l.trim()).sort()
    if (JSON.stringify(bRows) !== JSON.stringify(archivedB)) problems.push(mon + ' 通知搬前≠归档')
  }
  const afterLedger = read(LEDGER).split(/\r?\n/).filter((l) => l.trim() && !/归档指针/.test(l))
  if (JSON.stringify(afterLedger) !== JSON.stringify(ledgerKeep)) problems.push('主台账保留行≠搬前非超期行')
  const afterBoard = read(BOARD).split(/\r?\n/).filter((l) => l.trim() && !/归档指针/.test(l))
  if (JSON.stringify(afterBoard) !== JSON.stringify(boardKeep.filter((l) => l.trim()))) problems.push('主通知保留行≠搬前非超期行')

  const reportFile = path.join(snapDir, '核对报告.txt')
  fs.writeFileSync(reportFile, [
    '归档核对 · ' + stamp,
    '阈值：' + cutKey + ' 之前归档',
    '搬前台账 ' + ledgerLines.length + ' / 超期 ' + ledgerOld.length + ' / 保留 ' + ledgerKeep.length,
    '搬前通知横幅超期 ' + boardOld.length,
    '核对差异：' + (problems.length ? problems.join('；') : '0 —— 只搬不丢，逐行相等'),
  ].join('\n') + '\n')

  console.log('③ 主文件已重写（只留活跃行 + 指针）')
  console.log('④ 逐行核对：' + (problems.length ? '✗ ' + problems.join('；') : '✓ 0 差异——搬前非超期行 == 搬后主文件；超期行 == 归档文件'))
  console.log('   证据：' + path.relative(SHARED, reportFile))
  if (problems.length) { console.error('核对不通过！快照在 ' + snapDir + '，请人工比对后再决定是否回滚。'); process.exit(1) }
  console.log('归档完成。检索：`node 工具\\归档.mjs 查 <词>`（跨归档+活跃）。\n')
}

if (cmd === '查') search(argv.slice(1).join(' ').trim())
else if (cmd === 'run') run()
else if (cmd === 'report' || cmd === 'help' || cmd === '--help') {
  if (cmd === 'help' || cmd === '--help') console.log('用法：report（默认，只读） / run（真搬，先快照+核对） / 查 <词>（跨档检索） / --months N（默认3）')
  else report()
} else { console.error('未知命令：' + cmd + '（可用 report / run / 查 <词> / --help）'); process.exit(1) }
