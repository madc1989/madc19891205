#!/usr/bin/env node
/**
 * 【已退休 · 2026-12-04 15:18，MD 确认】
 * 工作台已安装 @daweifu/capability-menu 0.3.0，改用统一能力池 + 常驻/按需/禁用策略。
 * 本脚本与 _插件勾选.md、自研面板均停止维护，仅作历史记录与备份保留。
 * ⛔ 禁止再执行 --apply，禁止按本脚本生成 preset 或改动 cordis.patch.yml。
 *
 * 插件分档.mjs —— 场景 × 插件 勾选表 → 每场景 agent preset + 绑定清单
 *
 * 唯一正本：Ontology/壳/外壳/scenarios/_插件勾选.md 第三节。
 *   按「稳定列 id」展开，不认列的位置 / 顺序（MD 2026-12-04：顺序只影响人怎么读表）。
 *
 * 三段分离（正本 §四）：
 *   ① 加载 = 登记进表        ② 勾选 = 授权（只改表）
 *   ③ 本脚本 = 生成          → 之后仍需：重启引擎 + 建会话换绑 = 生效
 *   ⛔ 本脚本不重启引擎、不建会话、不换绑、不改 host 平面四包的注册开关。
 *
 * 硬规矩（MD 2026-12-04）：**不移动工作台原有插件**。
 *   插件包文件 / package.json bundles / DHS_HOME\mnemon 数据 / Work Setting 场景目录 / 现有会话，全部不碰。
 *   只在 cordis.patch.yml 末尾**追加** preset 声明；host 顶层 - id: mnemon 原件一字不动。
 *   apply 后人工只给 host 四包加「不注册工具」开关（加一行，不改 config）。
 *
 * 用法：
 *   node 外壳\scripts\插件分档.mjs --dry                                    只打印计划，不写任何文件
 *   node 外壳\scripts\插件分档.mjs --dry --out "<草稿目录>"                 打印计划 + 产出草稿到该目录
 *   node 外壳\scripts\插件分档.mjs --dry --mnemon-config minimal            改用「只补 2 行」模式出草稿
 *   node 外壳\scripts\插件分档.mjs --apply                                   备份 → 清 probe → 写 cordis.patch.yml + _插件绑定.json
 *   --mnemon-config none(默认) | minimal | full，三者差异见生成计划「四之二」。
 *   ⛔ --apply 之后仍要人工：host 四包加不注册工具开关 → 重启引擎 → 建会话换绑 → 逐场景验收。
 *
 * 插件行来源：asar 内置 dsh-web-app/presets/standard.patch.yml（2026-12-04 快照，见 ROW）。
 *   引擎升级后要重新核对 ROW 与 COL_ROWS，别照抄旧片段。
 *
 * 固定基础工具 19 个（不进勾选表，必须显式补）：
 *   引擎 15：goal×3 / job_* / schedule_* / list_agents / send_message / wait_agent /
 *            list_subagent_models / plugin_manager
 *   weave 4：context_compact / history_list / history_read / history_search
 *   ⇒ 用 inject: [compactionWeaveGate] 带进来（weave 只对 4 个内置 preset 自动注入）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const findWB = (start) => {
  let d = start;
  for (let i = 0; i < 6; i++) {
    d = path.dirname(d);
    if (fs.existsSync(path.join(d, 'Ontology')) && fs.existsSync(path.join(d, 'DHS_HOME'))) return d;
  }
  return process.env.DSH_WORKBENCH_ROOT || path.resolve(HERE, '..', '..', '..');
};
const WB = findWB(HERE);
const TABLE = path.join(WB, 'Ontology', '壳', '外壳', 'scenarios', '_插件勾选.md');
const IDX = path.join(WB, 'Ontology', '壳', '外壳', 'scenarios', '_场景身份索引.md');
const PATCH = path.join(WB, 'DHS_HOME', 'profiles', 'web', 'cordis.patch.yml');
const BIND = path.join(WB, 'Ontology', '壳', '外壳', 'scenarios', '_插件绑定.json');

const argv = process.argv.slice(2);
const opt = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);
const dry = has('--dry');
const apply = has('--apply');
const outDir = opt('--out', '');
const die = (s) => { console.error('✗ ' + s); process.exit(1); };

// mnemon config 模式：默认 none = 顶层原件不动、preset 只挂包不复制配置（MD 2026-12-04 裁定）
const MNEMON_MODE = (() => {
  const v = opt('--mnemon-config', 'none');
  if (!['none', 'minimal', 'full'].includes(v)) die('--mnemon-config 只能是 none / minimal / full');
  return v;
})();

if (!dry && !apply) die('必须给 --dry 或 --apply（--dry 不写文件，最安全）');
if (dry && apply) die('--dry 与 --apply 不能同时给');

// ─────────────────────────────────────────────────────────────
// 1. 解析唯一正本第三节
// ─────────────────────────────────────────────────────────────
function parseTable(text) {
  const a = text.indexOf('## 三、勾选表');
  const b = text.indexOf('## 四、', a < 0 ? 0 : a);
  if (a < 0 || b < 0) die('正本里找不到「## 三、勾选表」或「## 四、」锚点');
  const body = text.slice(a + '## 三、勾选表'.length, b);
  const lines = body.split(/\r?\n/).filter((l) => /^\s*\|/.test(l));
  const cells = lines.map((l) => l.replace(/^\s*/, '').split('|').slice(1, -1).map((x) => x.trim()));
  const head = cells[0];
  const rows = cells.slice(2);                       // 跳过 |---| 分隔行
  if (head[0] !== '场景 id') die('第三节第 0 列不是「场景 id」，面板解析锚点可能被破坏');
  if (!rows.length) die('第三节没有数据行');
  const widths = new Set(rows.map((r) => r.length));
  if (widths.size !== 1 || !widths.has(head.length)) die('第三节各行列数不一致：' + [...widths].join(','));
  return { head, rows };
}

// ─────────────────────────────────────────────────────────────
// 2. 解析身份索引（面板 id / 会话名 / 当前会话 id → cwd）
// ─────────────────────────────────────────────────────────────
function parseIdentity(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\|\s*`([a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|\s*([^|]*)\|\s*([^|]*)\|\s*`([^`]+)`\s*\|/);
    if (!m) continue;
    out[m[1]] = { panelId: m[2], panelTitle: m[3].trim(), sessionTitle: m[4].trim(), sessionId: m[5] };
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// 3. 插件行库（standard.patch.yml 快照；缩进在拼装时统一补 10 空格）
// ─────────────────────────────────────────────────────────────
const ROW = {
  persona: [
    '- id: persona',
    "  name: '@deepseek-ai/dsh-persona'",
    '  config:',
    '    prefix: You are a coding agent powered by the {{model}} model.',
  ],
  'agent-instructions': [
    '- id: agent-instructions',
    "  name: '@deepseek-ai/dsh-agent-instructions'",
    '  config:',
    '    maxBytes: 65536',
  ],
  'time-context': [
    '- id: time-context',
    "  name: '@deepseek-ai/dsh-time-context'",
  ],
  'tool-jobs': [
    '- id: tool-jobs',
    "  name: '@deepseek-ai/dsh-tool-jobs'",
  ],
  'tool-schedule': [
    '- id: tool-schedule',
    "  name: '@deepseek-ai/dsh-tool-schedule'",
  ],
  'command-goal': [
    '- id: command-goal',
    "  name: '@deepseek-ai/dsh-command-goal'",
  ],
  'tool-goal': [
    '- id: tool-goal',
    "  name: '@deepseek-ai/dsh-tool-goal'",
  ],
  'tool-plugin-manager': [
    '- id: tool-plugin-manager',
    "  name: '@deepseek-ai/dsh-plugin-manager/tools'",
    '  disabled: !!js "!ctx.get(\'profileContext\')"',
  ],
  compaction: [
    '- id: compaction',
    '  name: cordis:group',
    '  group: true',
    '  isolate:',
    '    compaction: true',
    '    toolResultPruner: true',
    '  config:',
    '    - id: compaction-basic',
    "      name: '@deepseek-ai/dsh-compaction-basic'",
    '    - id: command-compact',
    "      name: '@deepseek-ai/dsh-command-compact'",
    '    - id: tool-result-pruner',
    "      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'",
    '      config:',
    '        thresholdChars: 8192',
    '        headChars: 4096',
    '        tailChars: 1024',
  ],
  // delegation group 只含基础控制行；勾 delegate 时由 buildPreset 追加另外 4 行
  delegationBase: [
    '- id: delegation',
    '  name: cordis:group',
    '  group: true',
    '  isolate:',
    '    workflowEngine: true',
    '  config:',
    '    - id: tool-subagent-control',
    "      name: '@deepseek-ai/dsh-tool-subagent-control'",
    '      config:',
    '        interrupt: false',
  ],
  delegationExtra: [
    '    - id: tool-subagent',
    "      name: '@deepseek-ai/dsh-tool-subagent'",
    '      config:',
    '        provider: spawn',
    '        toolName: subagent',
    '        modelSelection: true',
    '        modelDiscovery: true',
    '    - id: tool-subagent-fork',
    "      name: '@deepseek-ai/dsh-tool-subagent'",
    '      config:',
    '        provider: fork',
    '        toolName: subagent_fork',
    '    - id: workflow-ptc',
    "      name: '@deepseek-ai/dsh-workflow-ptc'",
    '      config:',
    '        provider: spawn',
    '    - id: tool-workflow',
    "      name: '@deepseek-ai/dsh-tool-workflow'",
  ],
  planning: [
    '- id: planning',
    '  name: cordis:group',
    '  group: true',
    '  isolate:',
    '    planMode: true',
    '  config:',
    '    - id: plan-mode',
    "      name: '@deepseek-ai/dsh-plan-mode'",
    '      config:',
    '        section: |',
    '          You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode.',
    '          Imperative language to implement changes means plan the implementation, not execute it.',
    '          Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository.',
    '          Do not edit or write files, change configuration, or run formatters or code generation that rewrites tracked files.',
  ],
  'tool-pwsh': [
    '- id: tool-pwsh',
    "  name: '@deepseek-ai/dsh-tool-pwsh'",
    '  disabled: !!js process.platform !== \'win32\'',
  ],
  'tool-fs': [
    '- id: tool-fs',
    "  name: '@deepseek-ai/dsh-tool-fs'",
    '  config:',
    '    applyPatch: false',
  ],
  'tool-fs-search': [
    '- id: tool-fs-search',
    "  name: '@deepseek-ai/dsh-tool-fs-search'",
    '  config:',
    '    sampleOverCapGlobResults: false',
  ],
  'skill-filesystem': [
    '- id: skill-filesystem',
    "  name: '@deepseek-ai/dsh-skill-filesystem'",
    '  config:',
    '    customSkillDirs:',
    '      - !!js process.getBuiltinModule(\'node:path\').join(process.getBuiltinModule(\'node:path\').dirname(process.getBuiltinModule(\'node:module\').createRequire(baseUrl).resolve(\'@deepseek-ai/dsh-agent-preset/package.json\')), \'skills\')',
  ],
  'tool-skill': [
    '- id: tool-skill',
    "  name: '@deepseek-ai/dsh-tool-skill'",
  ],
  'tool-web': [
    '- id: tool-web',
    "  name: '@deepseek-ai/dsh-tool-web'",
    '  config:',
    '    fetch: true',
    '    searchTimeoutMs: 60000',
  ],
  'tool-todo': [
    '- id: tool-todo',
    "  name: '@deepseek-ai/dsh-tool-todo'",
    '  config:',
    '    allowParallelInProgress: true',
  ],
  'tool-ask-user': [
    '- id: tool-ask-user',
    "  name: '@deepseek-ai/dsh-tool-ask-user'",
  ],
  present: [
    '- id: present',
    "  name: '@deepseek-ai/dsh-tool-present'",
  ],
};

// 固定基础行：每个 preset 都挂，不进勾选表
const FIXED = [
  'persona', 'agent-instructions', 'time-context',
  'tool-jobs', 'tool-schedule', 'command-goal', 'tool-goal',
  'tool-plugin-manager', 'compaction', 'delegationBase',
];

// 列 → 插件行（基础工具行）。第三方包不在这里，见 THIRD_PARTY。
const COL_ROWS = {
  'shell+fs': ['tool-pwsh', 'tool-fs'],
  'search': ['tool-fs-search'],
  'skill': ['skill-filesystem', 'tool-skill'],
  'web': ['tool-web'],
  'todo/ask': ['tool-todo', 'tool-ask-user', 'present'],
  'delegate': ['delegationExtra', 'planning'],   // planning group 跟着 delegate 走
  'industry': [], 'video': [], 'fast': [], 'mnemon': [],
};

// 第三方包：row id 必须唯一，避开 host / bundle 层已有 entry id（issue #470）
const THIRD_PARTY = {
  industry: { name: 'dsh-industry-research', version: '0.3.27' },
  video: { name: 'dsh-video-storyboard', version: '0.8.1' },
  fast: { name: 'dsh-fast', version: '0.2.31' },
  mnemon: { name: 'dsh-mnemon', version: '0.5.58' },
};

// dsh-mnemon config 的三种模式（MD 2026-12-04 裁定：顶层原件不动、preset 不复制配置）
//   none    = 默认。只挂包、不带 config；顶层 - id: mnemon 一字不动。
//   minimal = 只补 storageScope + dataDir 两行，保住数据位置；其余回包内默认。
//   full    = 整段 40 行跟包搬（早先裁定，已作废，保留供对照 / 回退）。
// ⚠ none 的硬后果见 生成计划.md「四之二」：包内 resolveConfig({}) 默认 global → ~/.mnemon，
//   embedding / runtimeMemory / memoryView / idleReview 也全部回默认。必须单场景试点实测。
// 来源：profiles/web/cordis.patch.yml 顶层 - id: mnemon 的 config。缩进在拼装时补 4 空格。
const MNEMON_CONFIG_FULL = [
  'storageScope: workspace',
  'dataDir: <WORKBENCH>\\DHS_HOME\\mnemon',
  'runtimeMemory:',
  '  bm25Recall: false',
  '  indexPush: true',
  '  deferLowPriority: false',
  '  inheritToSubagents: false',
  '  snapshotRefresh: session-start',
  '  memoryLimitBytes: 10240',
  '  userLimitBytes: 4096',
  '  maintenanceMaxTokens: 8192',
  'embedding:',
  '  enabled: true',
  '  endpoint: http://127.0.0.1:1234/v1',
  '  model: text-embedding-qwen3-embedding-0.6b',
  '  apiKey: ""',
  '  apiKeyEnv: ""',
  '  protocol: auto',
  'memoryView:',
  '  strategyTypeId: default-three-tier',
  '  entries:',
  '    include:mnemon-strategy-default-three-tier:',
  '      config: {}',
  '    include:mnemon-source-documents:',
  '      config: {}',
  '    include:mnemon-source-skills:',
  '      config: {}',
  'idleReview:',
  '  enabled: false',
  '  silent: true',
  '  runtimeMemory: true',
  '  persistWatermark: false',
  '  provider: spawn',
  '  fallback: spawn',
  '  agentTeams: pause',
  '  minIntervalMs: 300000',
  '  maxPerSession: 20',
  '  maxContextChars: 24000',
  '  maxTokens: 16384',
];

// minimal：逐字照抄顶层两行，只用于保住记忆库位置（实际落点以试点实测为准）
const MNEMON_CONFIG_MINIMAL = [
  'storageScope: workspace',
  'dataDir: D:\\\\work\\\\NEW\\\\Starworkbench\\\\DHS_HOME\\\\mnemon',
];

// ─────────────────────────────────────────────────────────────
// 4. 组装每场景 preset
// ─────────────────────────────────────────────────────────────
function thirdPartyRow(scene, col) {
  const t = THIRD_PARTY[col];
  const lines = [
    '- id: p-' + scene + '-' + col,
    '  name: ' + t.name,
  ];
  if (col === 'industry') {
    // 调查场景的产物落点原来是 host 顶层 config 覆盖，搬进 preset 后由该行自带
    lines.push('  config:', "    industryRoot: 'scenes\\调查\\industry-research'");
  }
  if (col === 'mnemon') {
    const cfg = MNEMON_MODE === 'full' ? MNEMON_CONFIG_FULL
              : MNEMON_MODE === 'minimal' ? MNEMON_CONFIG_MINIMAL
              : null;
    if (cfg) {
      lines.push('  config:');
      cfg.forEach((l) => lines.push('    ' + l));
    }
  }
  return lines;
}

function buildPreset(scene, cols, order) {
  const plugins = [];
  FIXED.forEach((k) => plugins.push(...ROW[k]));
  cols.forEach((c) => {
    (COL_ROWS[c] || []).forEach((k) => plugins.push(...(k === 'delegationExtra' ? ROW.delegationExtra : ROW[k])));
    if (THIRD_PARTY[c]) plugins.push(...thirdPartyRow(scene, c));
  });
  const entry = [
    '    - id: preset-' + scene,
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    '        id: preset-' + scene,
    '        order: ' + order,
    '        plugins:',
  ];
  plugins.forEach((l) => entry.push('          ' + l));
  return { entry, pluginRowIds: plugins.filter((l) => /^- id: /.test(l)).map((l) => l.slice(6)) };
}

// ─────────────────────────────────────────────────────────────
// 5. 主流程
// ─────────────────────────────────────────────────────────────
const tableText = fs.readFileSync(TABLE, 'utf8');
const idxText = fs.readFileSync(IDX, 'utf8');
const T = parseTable(tableText);
const IDENT = parseIdentity(idxText);
const cols = T.head.slice(1);

const unknown = cols.filter((c) => !(c in COL_ROWS));
if (unknown.length) die('第三节出现第二节没有的稳定列 id：' + unknown.join(', ') + '（先补 COL_ROWS / THIRD_PARTY）');

const scenes = T.rows.map((r, i) => {
  const scene = r[0];
  const checked = cols.filter((c, j) => r[j + 1] === '✓');
  const id = IDENT[scene] || {};
  const cwd = id.sessionTitle ? path.join(WB, 'Work Setting', id.sessionTitle) : '';
  const preset = buildPreset(scene, checked, 10 + i);
  return {
    sceneId: scene,
    presetId: 'preset-' + scene,
    agentPreset: 'preset-' + scene,
    panelId: id.panelId || '',
    sessionTitle: id.sessionTitle || '',
    cwd,
    currentSessionId: id.sessionId || '',
    checkedColumns: checked,
    pluginRowIds: preset.pluginRowIds,
    pluginRowCount: preset.pluginRowIds.length,
    entry: preset.entry,
  };
});

const missingIdent = scenes.filter((s) => !s.panelId);
if (missingIdent.length) die('身份索引里找不到这些场景：' + missingIdent.map((s) => s.sceneId).join(', '));

// 打印计划
console.log('正本：' + TABLE);
console.log('表头（' + cols.length + ' 个稳定列 id）：' + cols.join(' / '));
console.log('场景 ' + scenes.length + ' 个；身份索引对齐 ' + (scenes.length - missingIdent.length) + '/' + scenes.length);
console.log('');
scenes.forEach((s) => {
  console.log('  ' + s.sceneId.padEnd(18) + ' → ' + s.presetId.padEnd(24) +
    ' 勾 ' + s.checkedColumns.length + ' 列 / 插件行 ' + String(s.pluginRowCount).padStart(2) + ' 条  [' + s.checkedColumns.join(', ') + ']');
});
console.log('');
console.log('固定基础行（每场景都有）：' + FIXED.join(', '));
console.log('weave 4 工具：靠每条 inject: [compactionWeaveGate] 补进来（weave 只自动注入 4 个内置 preset）');
console.log('第三方包 row id 统一 p-<场景>-<列>，避开 host/bundle 层 entry id（issue #470）');
console.log('mnemon config 模式：' + MNEMON_MODE + '（顶层原件不动；none 会让记忆库退回 global，见生成计划四之二）');

// ── 产出草稿 ──
function draftText() {
  const L = [];
  L.push('# 插件分档 · cordis.patch.yml 草稿（只读审阅用，⛔ 未写入引擎配置）');
  L.push('# 生成：插件分档.mjs --dry　｜　正本：scenarios/_插件勾选.md 第三节');
  L.push('#');
  L.push('# 【apply 时必读】这段整体追加到 profiles/web/cordis.patch.yml 末尾；不移动任何原有插件。');
  L.push('#   ① 先备份原文件；② 只删 probe 的 - insert: 块与探针注释，');
  L.push('#      ⛔ 别删夹在里面的 - id: ui-chat / - id: agent-default-model 两条正常配置；');
  L.push('#   ③ host 顶层四包只加「不注册工具」开关，config 原件一字不动、不删、不搬；');
  L.push('#   ④ 写完重启引擎；⑤ 建会话带 agentPreset，再换绑。本草稿不含 ③④⑤。');
  L.push('#');
  L.push('# mnemon config 模式：' + MNEMON_MODE + '　｜　顶层 - id: mnemon 原件保留不动。');
  L.push('#   none = preset 只挂包不带 config（⚠ 记忆库会退回 global，见生成计划四之二）；');
  L.push('#   minimal = 补 storageScope + dataDir 两行保住数据位置；full = 整段 40 行（已作废）。');
  L.push('');
  L.push('- insert:');
  scenes.forEach((s) => { s.entry.forEach((l) => L.push(l)); });
  L.push('');
  L.push('# weave：只对 4 个内置 preset 自动注入，自定义 preset 必须逐条显式 inject');
  scenes.forEach((s) => {
    L.push('- id: ' + s.presetId);
    L.push('  inject: [compactionWeaveGate]');
  });
  L.push('');
  return L.join('\n');
}

function bindJson() {
  return {
    _note: '草稿，未 apply。agentPreset 是 session/create 要传的值；--preset <场景id> 由此表查出。',
    source: 'scenarios/_插件勾选.md 第三节',
    generatedBy: '外壳/scripts/插件分档.mjs --dry',
    mnemonConfigMode: MNEMON_MODE,
    mnemonConfigNote: '顶层 - id: mnemon 原件不动。none = preset 只挂包不带 config（记忆库退回 global）；minimal = 补 2 行保住数据位置；full = 整段 40 行（已作废）。三种都未实测，须单场景试点。',
    scenes: Object.fromEntries(scenes.map((s) => [s.sceneId, {
      sceneId: s.sceneId,
      presetId: s.presetId,
      agentPreset: s.agentPreset,
      panelId: s.panelId,
      sessionTitle: s.sessionTitle,
      cwd: s.cwd,
      currentSessionId: s.currentSessionId,
      checkedColumns: s.checkedColumns,
      pluginRowIds: s.pluginRowIds,
      pluginRowCount: s.pluginRowCount,
      estimatedTools: null,
      _estimatedToolsNote: '试点实测后填回；不要拿估算值当验收依据',
    }])),
  };
}

function planText() {
  const L = [];
  L.push('# 插件分档 · 生成计划（草稿，未 apply）');
  L.push('');
  L.push('## 一、这一步做了什么 / 没做什么');
  L.push('');
  L.push('- 做了：新增 `外壳/scripts/插件分档.mjs`；跑 `--dry` 产出 11 份 preset 草稿、`_插件绑定.json` 草稿、本计划。');
  L.push('- 没做：**不 apply、不重启引擎、不动 host 平面、不删 probe、不建会话、不换绑**。运行中的工作台零影响。');
  L.push('- 正本 `_插件勾选.md` 一行没改；`cordis.patch.yml` 一行没改。');
  L.push('- **不移动任何原有插件**：`node_modules` 包文件、`package.json` 的 bundles、`DHS_HOME\\mnemon` 记忆数据、`Work Setting\\` 场景目录、现有 11 条会话，全部不碰。');
  L.push('- 只在 `cordis.patch.yml` **末尾追加** preset 声明；`mnemon` config 模式 = `' + MNEMON_MODE + '`（顶层原件一字不动，详见「四之二」）。');
  L.push('');
  L.push('## 二、每场景展开结果（按当前勾选，照表生成）');
  L.push('');
  L.push('| 场景 | preset id | 勾选列 | 插件行数 | 当前会话 | cwd |');
  L.push('|---|---|---|---|---|---|');
  scenes.forEach((s) => {
    L.push('| `' + s.sceneId + '` | `' + s.presetId + '` | ' + s.checkedColumns.join(', ') +
      ' | ' + s.pluginRowCount + ' | `' + s.currentSessionId + '` | `' + s.cwd + '` |');
  });
  L.push('');
  L.push('> 当前表：`fast` 全空、`industry` 只给 `investigate`、`video` 只给 `video-breakdown` / `bilibili`、`mnemon` 全勾。');
  L.push('> ⚠ 第一次生效后没勾的能力就真的没了 —— apply 前请复核这版初值。');
  L.push('');
  L.push('## 三、生成器结构（写进脚本的硬规矩）');
  L.push('');
  L.push('- 按**稳定列 id**展开，不认列位置；行列调序不影响任何 preset。');
  L.push('- 固定挂 10 组基础行（persona / agent-instructions / time-context / tool-jobs / tool-schedule / command-goal / tool-goal / tool-plugin-manager / compaction / delegationBase），对应 19 个基础工具里的 15 个。');
  L.push('- `delegation` group 拆开：`tool-subagent-control` 固定挂（基础控制工具），另外 4 行只在勾 `delegate` 时追加；`planning` group 跟着 `delegate` 走。');
  L.push('- weave 4 个工具靠每个 preset 一条 `inject: [compactionWeaveGate]` 补进来 —— weave 包内只对 `preset-standard/ptc/minimal/cordis` 自动注入，自定义 preset 不会。');
  L.push('- 第三方包 row id 用 `p-<场景>-<列>`，避开 host / bundle 层已有 entry id（issue #470）。');
  L.push('- `mnemon` 按 MD 2026-12-04 裁定：**顶层原件不动、preset 只挂包不复制配置**（`--mnemon-config ' + MNEMON_MODE + '`）。三种模式与数据位置风险见「四之二」。');
  L.push('');
  L.push('## 四、apply 前必须解决的 6 件事（本脚本没做，别当成已生效）');
  L.push('');
  L.push('1. **host 四包只加「不注册工具」开关**：`industry` / `video` / `fast` / `mnemon` 在 host 平面仍会注册工具，不勾的场景照样看得见。加一个 `disabled` / `config.enabled: false` 之类即可，⛔ **config 原件一字不动、不删、不搬、不改位置**。');
  L.push('2. **mnemon 依赖待验证**：包内 `mnemon-bundle` group 提供 sources / strategy 等子 entry；preset 私有层只挂 `p-<场景>-mnemon` 时，整套组件能否完整启动、记忆库落点与分库是否保持，**必须单场景试点实测**。别假设一定行（见「四之二」）。');
  L.push('3. **probe 清理要精确**：`cordis.patch.yml` 82–131 行探针段里夹着 `- id: ui-chat` 和 `- id: agent-default-model` 两条正常配置，删整段会误删。只删 `- insert:` 的 `preset-probe` 块和探针注释。');
  L.push('4. **建会话.mjs 补 `--preset`**：现在 `session/create` 只传 `workspaceId` / `cwd`，而引擎 RPC 支持 `agentPreset`（asar `dsh-api-session-controller/src/commands.ts:120-158`）。要把 `_插件绑定.json` 的 `agentPreset` 传进去。');
  L.push('5. **重启引擎**：preset 声明启动时读；现有 11 条会话都是无 preset 建的，preset 在创建时锁定 ⇒ 必须新建换绑，不能原地改。');
  L.push('6. **逐场景验收**：新会话里问「列出你可见的全部工具名和总数」，对照本表这一行；工具数实测后回填 `_插件绑定.json` 的 `estimatedTools`。');
  L.push('');
  L.push('## 四之二、mnemon 不带 config 的后果（12-04 查证，必读）');
  L.push('');
  L.push('- 包内 `lib/index.js:908`：`resolveConfig({})` 里，`storageScope` 缺省时回落 `"global"`；`lib/index.js:335` → 数据落到 `~/.mnemon`（或 `MNEMON_DATA_DIR`），**不再是现在按工作区分库的位置**。');
  L.push('- 顶层 `- id: mnemon`（`cordis.patch.yml:136–176`）与 preset 里的 `p-<场景>-mnemon` 是不同 entry，按 entry 独立实例化，**config 不会继承过去**（包内注释把 `- id: mnemon` 称为「public configuration target」，其余组件只继承它的 enabled 状态）。');
  L.push('- 因此 `none` 模式下一起回默认的不止位置：`embedding`（顶层 `true` + qwen3 本地端点 → 包内默认 `false` + nomic-embed-text）、`runtimeMemory`、`memoryView`、`idleReview`；顶层另有一行 `mnemon-source-documents: disabled: true`，preset 不带时该 source 也会变回启用。');
  L.push('- `minimal` 模式只补 `storageScope` + `dataDir` 两行（逐字照抄顶层），保住数据位置，其余仍回默认；`full` 是早先「整段 40 行」的旧裁定，**已作废**，只保留供对照 / 回退。');
  L.push('- ⛔ 三种模式**都没有验证过引擎实际行为**；单场景试点必须实测三件事：记忆库实际落点、是否仍按 cwd 分库、可见工具数。实测不符就换模式重跑 `--dry`，不要硬 apply。');
  L.push('- 当前草稿模式：**`' + MNEMON_MODE + '`**。切换只需 `node 插件分档.mjs --dry --out "<同目录>" --mnemon-config minimal`（或 `full`），不会动工作台任何文件。');
  L.push('');
  L.push('## 五、建议的落地顺序');
  L.push('');
  L.push('1. 先拿 1 个最精简场景试点（`pc-cleanup`：只有 shell+fs / search / mnemon），验证工具数、记忆空间分库、业务不受影响。');
  L.push('2. 试点通过再铺开 11 个：`--apply` → host 四包加不注册工具开关（config 原件不动）→ 重启 → 逐场景建会话换绑 → 同步 `_场景身份索引.md`。');
  L.push('3. 每换绑一个就用 `sessions.mjs --check` 核一次，别一次全换。');
  L.push('');
  L.push('## 六、重启 / 换绑的执行窗口');
  L.push('');
  L.push('- 会打断正在跑的工作台（莉莉 12-02 刚搬完场景工作区、12-03 记忆空间刚上）。窗口由机主定。');
  L.push('- 本脚本与草稿都不碰这一层；重启和换绑要在工作台侧执行。');
  L.push('');
  return L.join('\n');
}

function overviewHtml() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const rows = scenes.map((s) => '<tr><td class="id">' + esc(s.sceneId) + '</td><td class="id">' + esc(s.presetId) +
    '</td><td class="cnt">' + s.pluginRowCount + '</td><td>' + s.checkedColumns.map((c) => '<span class="pill">' + esc(c) + '</span>').join('') +
    '</td><td class="dim">' + esc(s.sessionTitle) + '</td></tr>').join('\n');
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>插件分档草稿总览</title>' +
    '<style>body{background:#151a24;color:#e6ecf7;font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;padding:28px;max-width:1180px;margin:auto}' +
    'h1{font-size:20px;color:#cfe0ff;margin:0 0 6px}h2{font-size:15px;color:#9fb4d8;margin:26px 0 10px}' +
    '.sub{color:#93a0b6;font-size:12px;margin-bottom:18px}.warn{background:rgba(234,179,8,.10);border:1px solid rgba(234,179,8,.35);color:#f0c674;padding:12px 14px;border-radius:10px;margin:14px 0;font-size:13px}' +
    'table{width:100%;border-collapse:collapse;font-size:12px}th,td{border-bottom:1px solid rgba(255,255,255,.08);padding:8px 10px;text-align:left;vertical-align:top}' +
    'th{color:#a9b4c6;font-weight:500;background:rgba(79,140,255,.07)}td.id{font-family:ui-monospace,Consolas,monospace;color:#cfe0ff}td.cnt{text-align:center;color:#9fe8c8}td.dim{color:#8b93a7}' +
    '.pill{display:inline-block;background:rgba(79,140,255,.12);border:1px solid rgba(79,140,255,.25);color:#b9cdff;border-radius:5px;padding:1px 6px;margin:1px 3px 1px 0;font-size:11px}' +
    'code{background:rgba(255,255,255,.05);padding:1px 5px;border-radius:4px;font-size:12px}' +
    'ul{color:#b9c4d6;font-size:13px}li{margin:5px 0}</style></head><body>' +
    '<h1>插件分档 · 草稿总览</h1><div class="sub">生成：插件分档.mjs --dry　｜　正本：scenarios/_插件勾选.md 第三节　｜　11 场景 × ' + cols.length + ' 列</div>' +
    '<div class="warn">⛔ 这只是草稿：<b>未 apply、未重启引擎、未动 host 平面、未删 probe、未建会话、未换绑</b>。运行中的工作台零影响。<br>不移动任何原有插件：包文件 / bundles / mnemon 数据 / Work Setting / 现有会话全不碰，只在 cordis.patch.yml 末尾追加 preset。mnemon config 模式 = <b>' + MNEMON_MODE + '</b>（顶层原件一字不动）。</div>' +
    '<h2>每场景展开结果</h2><table><thead><tr><th>场景 id</th><th>preset id / agentPreset</th><th>插件行</th><th>勾选列</th><th>会话名</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<h2>固定挂、不进勾选表</h2><ul>' +
    '<li>10 组基础行：<code>persona / agent-instructions / time-context / tool-jobs / tool-schedule / command-goal / tool-goal / tool-plugin-manager / compaction / delegationBase</code></li>' +
    '<li>weave 4 工具：每 preset 一条 <code>inject: [compactionWeaveGate]</code>（weave 只自动注入 4 个内置 preset）</li>' +
    '<li><code>delegation</code> group 拆开：<code>tool-subagent-control</code> 固定，另 4 行只在勾 <code>delegate</code> 时追加</li>' +
    '<li><code>mnemon</code> 顶层原件不动；preset 只挂包、<b>不复制配置</b>（模式 <code>' + MNEMON_MODE + '</code>）。⚠ 不带 config 会退回 global 单库，见计划「四之二」</li>' +
    '<li>第三方包 row id 用 <code>p-&lt;场景&gt;-&lt;列&gt;</code>，避开 host / bundle 层 entry id（issue #470）</li></ul>' +
    '<h2>apply 前必须解决</h2><ul>' +
    '<li>host 四包（industry / video / fast / mnemon）只加「不注册工具」开关，config 原件不删不搬</li>' +
    '<li>mnemon 在 preset 私有层能否完整启动、分库是否仍生效 → 单场景试点实测</li>' +
    '<li>probe 段里夹着 <code>ui-chat</code> / <code>agent-default-model</code>，清理时别误删</li>' +
    '<li><code>建会话.mjs</code> 补 <code>--preset</code>（引擎 RPC 支持 <code>agentPreset</code>）</li>' +
    '<li>重启引擎 + 新建 11 条会话换绑（现有会话无 preset，创建时锁定）</li>' +
    '<li>逐场景验收「可见工具数」，实测回填</li></ul>' +
    '</body></html>';
}

if (dry) {
  if (outDir) {
    if (!fs.existsSync(outDir)) die('--out 目录不存在：' + outDir + '（先用 临时路径.mjs --keep --name X 建）');
    fs.writeFileSync(path.join(outDir, 'cordis.patch.草稿.yml'), draftText(), 'utf8');
    fs.writeFileSync(path.join(outDir, '_插件绑定.json'), JSON.stringify(bindJson(), null, 2), 'utf8');
    fs.writeFileSync(path.join(outDir, '生成计划.md'), planText(), 'utf8');
    fs.writeFileSync(path.join(outDir, '草稿总览.html'), overviewHtml(), 'utf8');
    console.log('');
    console.log('草稿已写入：' + outDir);
    ['cordis.patch.草稿.yml', '_插件绑定.json', '生成计划.md', '草稿总览.html'].forEach((f) => console.log('  · ' + f));
  } else {
    console.log('');
    console.log('--dry 未给 --out：只打印了计划，没有写任何文件。');
  }
  console.log('');
  console.log('⛔ 未 apply / 未重启 / 未动 host / 未删 probe / 未建会话 / 未换绑。');
  process.exit(0);
}

// ── --apply（本轮不执行；写在这里供审完草稿后直接跑）──
if (apply) {
  const raw = fs.readFileSync(PATCH, 'utf8');
  const backup = PATCH + '.bak-插件分档apply-' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
  fs.writeFileSync(backup, raw, 'utf8');
  console.log('备份：' + backup);

  // 精确删 probe：只删 - insert: 的 preset-probe 块 + 探针注释头尾，保留 ui-chat / agent-default-model
  const lines = raw.split(/\r?\n/);
  const kept = [];
  let inProbeComment = false, inProbeInsert = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.includes('# >>> 探针 · preset 能否挂第三方工具插件')) { inProbeComment = true; continue; }
    if (inProbeComment && l.includes('# <<< 探针 · preset 挂第三方工具插件 <<<')) { inProbeComment = false; continue; }
    if (inProbeComment && /^#/.test(l.trim())) continue;
    if (l.trim() === '- insert:' && i + 1 < lines.length && /id: preset-probe/.test(lines[i + 1])) { inProbeInsert = true; continue; }
    if (inProbeInsert) {
      // insert 块到第一个非缩进、非子项的行结束（- id: ui-chat 那一层）
      if (/^- id: /.test(l) && !/^\s/.test(l)) { inProbeInsert = false; }
      else { continue; }
    }
    kept.push(l);
  }
  let next = kept.join('\n').replace(/\n{3,}/g, '\n\n');
  if (!next.endsWith('\n')) next += '\n';
  next += '\n' + draftText().split('\n').filter((l) => !l.startsWith('# 【apply') && !l.startsWith('#    ') && !l.startsWith('# 生成') && !l.startsWith('#')).join('\n');
  fs.writeFileSync(PATCH, next, 'utf8');
  fs.writeFileSync(BIND, JSON.stringify(bindJson(), null, 2), 'utf8');
  console.log('已写：' + PATCH);
  console.log('已写：' + BIND);
  console.log('');
  console.log('⛔ 仍需人工：host 四包停注册 → 重启引擎 → 建会话带 agentPreset → 换绑 → 逐场景验收。');
  process.exit(0);
}
