#!/usr/bin/env node
/**
 * 修改权.mjs —— 动手前判档：这东西我能不能改（00-核心机制/一-协作机制.md §2 修改权分档）
 *
 * 为什么要有它：多 AI 同机干活，最大的风险不是"改错"，而是"谁都能改"。
 *   §2 把可写范围分 A/B/C/D/E 五档；判错档就会越界（改了规矩→互相打架，写了别人记忆→污染判断）。
 *   这个工具把机械判断固化下来：给一个路径 + 我是谁，回档位和"能不能改"。
 *
 * 用法：
 *   node 工具\修改权.mjs --check "路径" --as 命令        # 判一个路径（必须说我是谁）
 *   node 工具\修改权.mjs --check "路径"                  # 不报 --as ⇒ 按"未知场景"处理，E 档一律禁写
 *   node 工具\修改权.mjs --table                         # 看五档表 + 问句链
 *   node 工具\修改权.mjs --help                          # 用法
 *   node 工具\修改权.mjs --check "路径" --as 命令 --json # 给脚本吃
 *
 * ★ 硬约束（脚本只判档，管不住手；越界与否靠自觉 + 留痕）：
 *   · A/C 档（共享·宪法 / 工具与运行时）：只有规则负责人能改。规则负责人是谁 = A 档本身，
 *     ⛔ 场景不能自己指定（§1 只认机主）——由机主拍板后填下面的 RULE_OWNER 常量。
 *     2026-11-19 机主拍板：命令场景担任；当前 RULE_OWNER='命令'，命令可改 A/C、其余只提请求。
 *   · B 档（共享·板与台账）：各场景只能写自己那些行，⛔ 不许删别人的行。
 *   · D 档（自己的专属）：自己改；但改"自己的规矩"要告知负责人，否则悄悄分叉。
 *   · E 档（别人的专属）：⛔ 一个字都不许写，只许写请求（现象+该谁做+怎么做+做完怎么验）。
 *
 * 路径口径与 我是谁.mjs / 派单.mjs 一致：realpath 归一到场景真身，不写 junction 链接路径。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
// 2026-11-20 切新树：三条根各推各的 —— 壳在 Ontology\壳，场景真身跟着引擎的 DSH_HOME，
// 核心机制文档在上游只读树 源文件\ 里。⛔ 别合并成一个「工作台根」，那正是老路径的来源。
const SHELL_ROOT = path.resolve(HERE, '..')                 // …\Ontology\壳
const WORKBENCH = process.env.DSH_WORKBENCH_ROOT || path.resolve(SHELL_ROOT, '..', '..')
const HOME_DIR = process.env.DSH_HOME || ''
const SCENES = real(process.env.DSH_SCENE_MEMORY
  || (HOME_DIR ? path.join(HOME_DIR, '场景') : path.join(WORKBENCH, '场景')))
const SHARED = path.join(SCENES, '_共享记忆')
// 2026-12-01 P4：场景的**内容目录**已搬进 `Work Setting\<名>\`（记忆四件仍留 场景\<名>\）。
//   不认这条，搬完那一刻起 11 个场景全都改不了自己的产出（实测：Work Setting 下的文件掉进兜底判 E），
//   而且 --check 退出码恒 0，自动化发现不了 —— 所以这里必须与 场景\ 那支同权判：自己的 D、别人的 E。
const WS_ROOT = path.join(WORKBENCH, 'Work Setting')
const CORE = path.join(WORKBENCH, '源文件', '00-核心机制')   // 上游只读树：能读能抄，⛔ 不改
// 2026-11-23：A 档的真身是**每轮注入的那张纸**（引擎级全局规矩），不是上游说明文档。
const CONTRACT = path.join(HOME_DIR || path.join(WORKBENCH, 'DHS_HOME'), 'AGENTS.md')
const TOOLS = HERE
const SHELL = path.join(SHELL_ROOT, '外壳')
// 2026-11-23 修：原来写死 D:\work\dsh\soul\60-工具\wb-launch（不存在）⇒ 启动链被判成 E 档「工作台之外」。
// 真身在 <工作台>\Ontology\启动\（wb-launch.ps1 / .vbs），与壳同级。
const LAUNCH = path.join(SHELL_ROOT, '..', '启动')
// 2026-11-23 机主定：技能卡判 C 档 —— 卡不由各场景自己改，一律申请到命令层（规则负责人）。
// 理由：现阶段场景少、命令台不忙；卡是各场景的开工口径，各自改会悄悄分叉。
// 等场景铺开了再放开（届时可按「契约节 / 措辞节」分档）。
const SKILLS = path.join(HOME_DIR || path.join(WORKBENCH, 'DHS_HOME'), 'skills')
// 2026-12-02 归一化-1：11 张技能卡搬进 `Work Setting\<场景名>\技能\`（`skills\` 只剩 boot + 两个模板）。
//   卡仍判 **C**（卡不由场景自己改，一律申请到命令层）—— 所以这条判断必须**先于** Work Setting 的 D/E 分支。
const isWsSkill = (abs) => {
  const rel = String(abs).slice(String(WS_ROOT).length).replace(/^[\\/]/, '')
  const parts = rel.split(/[\\/]/)
  return parts.length >= 2 && parts[1] === '技能'
}

// 规则负责人 = A 档本身，按 §1 只能机主指定。2026-11-19 机主拍板：命令场景担任（待机主确认 #0001 已批准留痕）。
//    负责人可改 A/C；其余场景（含未报 --as）只能提请求。空值 = 无人可改 A/C，全员只能提请求。
const RULE_OWNER = '命令'

const argv = process.argv.slice(2)
const val = (k) => { const i = argv.indexOf(k); return i >= 0 ? String(argv[i + 1] || '') : '' }
const has = (k) => argv.includes(k)
// 归一化：正/反斜杠统一、双斜杠压成单斜杠（兼容 Git Bash 传参把 \ 转成 // 的情况）、去尾斜杠、小写
const norm = (p) => String(p || '').replace(/[\\/]+/g, '\\').replace(/\\+$/, '').toLowerCase()

// 场景别名 → 目录名
const ALIAS = {
  '命令': '命令', 'cmd': '命令', 'cmd-chat': '命令', 'command': '命令',
  'b站': 'B站', 'bilibili': 'B站', 'bv-ai': 'B站',
  '自我复盘': '自我复盘', 'self-review': '自我复盘', 'sr-ai': '自我复盘',
  '本地电脑': '本地电脑', 'pc-cleanup': '本地电脑', 'pc-ai': '本地电脑',
  '研究': '研究', 'research': '研究', 'research-split': '研究',
  '调查': '调查', 'investigate': '调查', 'inv-ai': '调查',
  '审阅': '审阅', 'review': '审阅', 'review-ai': '审阅',
  '监视': '监视', 'monitor': '监视', 'mt-ai': '监视',
  '视频分解': '视频分解', 'video-breakdown': '视频分解', 'vd-ai': '视频分解',
  '建造': '建造', 'builder': '建造', 'bd-ai': '建造',
  '进化': '进化', 'evolution': '进化', 'evo-ai': '进化',
}
const sceneDir = (as) => ALIAS[String(as || '').trim().toLowerCase()] || ''

const TABLE = `
修改权分档（00-核心机制/一-协作机制.md §2）

| 档 | 范围 | 谁能改 | 越界后果 |
|---|---|---|---|
| A 共享·宪法 | AGENTS.md（引擎每轮注入的那张纸）· 机制落地跟踪表.md | 只有规则负责人 | 规矩互相打架，各场景记的不一样 |
| C 共享·工具与运行时 | 工具/ · 外壳/ · 启动链 · 技能卡（2026-12-02 起在 Work Setting\<名>\技能\；旧 skills/ 只剩 boot） | 同上；别人只能提请求 | 一人改工具，其他人静默失效 |
| B 共享·板与台账 | _共享记忆/ 看板/索引/台账 | 各场景只写自己那些行 | 删别人行 = 别人的活凭空消失 |
| D 自己的专属 | 自己场景目录/记忆/技能 | 自己改（改规矩要告知负责人） | 改自己规矩没告知 ⇒ 悄悄分叉 |
| E 别人的专属 | 别人的场景/记忆 | ⛔ 一个字不许写，只许写请求 | 污染对方判断（真实事故） |

判档问句链：
  这东西是"规矩/工具"还是"内容"？
    ├─ 规矩/工具 → 会影响到别人吗？
    │     ├─ 会  → A 或 C（⛔ 我不能改，只能提请求）
    │     └─ 不会（只我自己用）→ D
    └─ 内容 → 是我的还是别人的？
          ├─ 我的 → D
          └─ 别人的 → E（⛔ 只许写请求）

规则负责人：${RULE_OWNER ? RULE_OWNER + ' 场景（2026-11-19 机主拍板，待机主确认 #0001 已批准留痕）—— A/C 档只有它能改，其余场景只提请求' : '⛔ 未指定 —— A/C 档无人可改；按 §1 只能机主本人拍板，我不能自己认领'}
`

if (has('--help') || has('-h')) {
  console.log('修改权.mjs —— 动手前判档（机制 §2）\n')
  console.log('  node 修改权.mjs --check "路径" --as 命令   判一个路径能不能改')
  console.log('  node 修改权.mjs --table                   看五档表 + 问句链')
  console.log('  node 修改权.mjs --check "路径" --json      给脚本吃\n')
  console.log('  ⛔ --as 必填：不说自己是谁，E 档一律按禁写处理。')
  process.exit(0)
}
if (has('--table')) { console.log(TABLE); process.exit(0) }

if (has('--check')) {
  const raw = val('--check').trim()
  if (!raw) { console.error('✗ --check 后面要给路径'); process.exit(1) }
  // 2026-12-01 改：相对路径按**工作台根**解析，不按 cwd —— 各场景会话 cwd 将改成自己的目录，
//   若仍用 process.cwd()，`--check skills\x\SKILL.md` 会拼成 场景\<名>\skills\... ⇒ 拿错文件判档（实测会判成 E）。
const abs = path.isAbsolute(raw) ? raw : path.resolve(WORKBENCH, raw)
  const n = norm(real(abs))
  const me = sceneDir(val('--as'))
  const nobody = !me

  // 2026-11-23：以前 SCENES 定位不到时，所有路径都静静掉进最后的 else 判成 E —— 看着像结论，其实全错。
  if (!fs.existsSync(SCENES)) {
    console.error('✗ 场景根定位失败：' + SCENES)
    console.error('  DSH_HOME=' + (HOME_DIR || '(空)') + ' —— 从工作台外面调它最容易踩：DSH_HOME 指向别处，所有路径都会被判成 E。')
    console.error('  先设对：$env:DSH_HOME="<工作台>\\DHS_HOME"，或用 DSH_SCENE_MEMORY 直指 场景\\ 目录。')
    process.exit(3)
  }

  const under = (base) => n.startsWith(norm(base) + '\\') || n === norm(base)
  let tier, scope, can, why, action

  const isOwner = !!RULE_OWNER && me === sceneDir(RULE_OWNER)
  const gateAction = RULE_OWNER
    ? (isOwner ? '你是规则负责人 ' + RULE_OWNER + '，可改；改规矩仍须说清依据（§1 只认机主）'
               : '⛔ 只有规则负责人 ' + RULE_OWNER + ' 能改；你只提请求（现象+该谁做+怎么做+做完怎么验）')
    : '规则负责人未指定（§1 只认机主）⇒ 无人可改，只提请求'

  // A：全局铁律/规范/协作规则
  if (under(CONTRACT) || n === norm(path.join(WORKBENCH, '机制落地跟踪表.md'))) {
    tier = 'A'; scope = '共享·宪法'; can = isOwner
    why = '全局铁律/规范/协作规则，改了规矩互相打架'
    action = gateAction
  }
  // C：工具与运行时
  else if (under(TOOLS) || under(SHELL) || under(LAUNCH)) {
    tier = 'C'; scope = '共享·工具与运行时'; can = isOwner
    why = '工具/外壳/启动链影响所有场景，一人改其他人静默失效'
    action = gateAction
  }
  // 技能卡：一张卡 = 一个场景的开工口径；改它等于改一批派单的结果（2026-11-23 机主定，判 C）
  // 2026-12-02：卡已搬进 `Work Setting\<场景名>\技能\`，位置变了、档位不变 —— 仍是 C。
  else if (under(SKILLS) || (under(WS_ROOT) && isWsSkill(abs))) {
    tier = 'C'; scope = '共享·技能卡'; can = isOwner
    why = '技能卡决定场景怎么开工/怎么判活；各场景自己改会悄悄分叉，派单方还按老口径派'
    action = gateAction
  }
  // C：`场景\` 根级共享文档（`_新建场景说明.md` 这类规矩正文）
  // 2026-11-25 机主拍 A 方案：它既不是谁家专属、也不在 `_共享记忆\`（B），原先落到兜底 E = 全员禁写，
  // 但这类「共识正文」要有人维护 ⇒ 判 C，命令层可改，其余场景只提请求（同技能卡理由）。
  else if (under(SCENES) && (() => {
    const rel = abs.slice(String(SCENES).length).replace(/^[\\/]/, '')
    return !/[\\/]/.test(rel) && /^_.*\.md$/i.test(rel)
  })()) {
    tier = 'C'; scope = '共享·根级文档'; can = isOwner
    why = '场景\\ 根级共享文档（规矩正文），改一处影响所有场景的开工口径'
    action = gateAction
  }
  // E：别人的场景（先于 D 判，别让"自己的"误命中）
  else if (under(SCENES)) {
    const after = abs.slice(String(SCENES).length).replace(/^[\\/]/, '')
    const owner = after.split(/[\\/]/)[0]
    const isShared = owner.toLowerCase() === '_共享记忆'
    if (isShared) {
      // B：共享板与台账（按规矩写自己那些行，不许删别人的）
      tier = 'B'; scope = '共享·板与台账'; can = 'own-row-only'
      why = '看板/索引/台账是共享的，各场景只写自己那些行'
      action = '只写自己那些行；⛔ 不许删/改别人的行（删了别人的活凭空消失）'
    } else if (me && norm(owner) === norm(me)) {
      tier = 'D'; scope = '自己的专属'; can = true
      why = '自己的场景配置/记忆/技能'
      action = '可以改；但改"自己的规矩"要告知规则负责人，否则悄悄分叉'
    } else {
      tier = 'E'; scope = '别人的专属'; can = false
      why = '别人的场景/记忆，一个字都不许写'
      action = '⛔ 只许写请求：现象 + 该谁做 + 怎么做 + 做完怎么验'
    }
  }
  // 2026-12-01 P4：Work Setting\<名>\ = 场景内容的新根（归档/状态/项目记忆/产出/方案/…）。
  //   判法照上面 场景\ 那一支：自己的 D、别人的 E。根级共享文档与 _共享记忆 只在旧根，新根不设。
  else if (under(WS_ROOT)) {
    const after = abs.slice(String(WS_ROOT).length).replace(/^[\\/]/, '')
    const owner = after.split(/[\\/]/)[0]
    if (me && norm(owner) === norm(me)) {
      tier = 'D'; scope = '自己的专属'; can = true
      why = '自己的场景内容（Work Setting\\ 新根）'
      action = '可以改；但改"自己的规矩"要告知规则负责人，否则悄悄分叉'
    } else {
      tier = 'E'; scope = '别人的专属'; can = false
      why = '别人的场景内容（Work Setting\\ 新根），一个字都不许写'
      action = '⛔ 只许写请求：现象 + 该谁做 + 怎么做 + 做完怎么验'
    }
  }
  // 上游只读树（源文件\）：能读能抄，⛔ 不改原文
  else if (under(path.join(WORKBENCH, '源文件'))) {
    tier = 'E'; scope = '上游只读（源文件\\）'; can = false
    why = '源文件\\ 是上游原文，改了下次同步就被覆盖，还查不出谁改的'
    action = '⛔ 只读；要改就回上游改，或攒进 待机主确认'
  }
  // 工作台之外的路径（如 D:\work\dsh、Workspaces）：按"别人的资产"处理
  else {
    tier = 'E'; scope = '别人的专属（工作台之外）'; can = false
    why = '工作台之外的目录不属于当前场景，写了就是越界'
    action = '⛔ 只许写请求：现象 + 该谁做 + 怎么做 + 做完怎么验'
  }

  const verdict = can === true ? '✅ 可以改' : can === false ? '⛔ 不能改' : '◐ 只能写自己那些行'
  if (has('--json')) {
    console.log(JSON.stringify({ path: real(abs), as: val('--as') || '(未报)', scene: me || '(未知)', tier, scope, can, why, action, ruleOwner: RULE_OWNER || null }, null, 2))
    process.exit(0)
  }
  console.log('\n修改权判档（机制 §2）')
  console.log('  路径：' + real(abs))
  console.log('  我是：' + (val('--as') || '(未报 ⇒ 按未知场景，E 档一律禁写)'))
  console.log('  档位：' + tier + ' ' + scope)
  console.log('  结论：' + verdict)
  console.log('  依据：' + why)
  console.log('  怎么办：' + action)
  if (nobody) console.log('  ⚠ 没报 --as，D 档也判不了；先跑 我是谁.mjs 认自己')
  console.log('')
  process.exit(0)
}

console.log(TABLE)
console.log('用法：node 修改权.mjs --check "路径" --as 命令 [--json]   ·   --table 看表   ·   --help 帮助')
