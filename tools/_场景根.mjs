#!/usr/bin/env node
/**
 * _场景根.mjs —— 「一个场景的内容根在哪」的唯一出处（2026-12-01 P0）
 *
 * 为什么要它：场景自有内容正在从 `DHS_HOME\场景\<名>\` 搬进 `<工作台根>\Work Setting\<名>\`。
 *   搬运是**逐场景**做的，所以同一时刻有的场景已在新根、有的还在旧根。
 *   工具里凡是拼「项目记忆 / 归档 / 状态 / 产出 …」的地方，都必须走这里，**不许各写一份**。
 *
 * 判据（★ H1：不许用 existsSync(ws)）：
 *   `Work Setting\监视`、`Work Setting\审阅` 这两个目录**先被建成了空壳**（0 文件）。
 *   如果按「目录存在就算搬完」判，P0 一落地它们会立刻切到空壳根 ⇒ check 从 1 红变 3 红、
 *   `开工.mjs` 还会把 `状态` 建到空壳里，状态就此分裂。
 *   所以**只认迁移脚本在「内容全搬完 + 三件工具跑绿」之后写下的标记文件 `.ws-迁移完成`**。
 *
 * 环境变量：
 *   DSH_WS_DIR    —— 覆盖 Work Setting 根（测试/演练用，正常不设）
 *   DSH_WS_STRICT —— `=1` 时未迁移的场景直接 exit 2（用来「漏改就当场报错」，不是静默读旧根）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 本文件所在目录：…\Ontology\壳\工具 */
const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 工作台根 = 工具目录上溯**三级**：工具 → 壳 → Ontology → Starworkbench（★ H7：两级会指到 …\Ontology） */
export const ROOT = path.resolve(HERE, '..', '..', '..')

/** 已迁移场景的内容根 */
export const WS_ROOT = process.env.DSH_WS_DIR || path.join(ROOT, 'Work Setting')

/** 漏改即报错模式 */
export const STRICT = process.env.DSH_WS_STRICT === '1'

/**
 * 给一个「旧根下的场景目录」，返回它**当前**的内容根：已迁移 → Work Setting 下同名目录；未迁移 → 原目录。
 * @param {string} sceneDir 形如 `DHS_HOME\场景\监视`
 * @returns {string}
 */
export function wsOf(sceneDir) {
  const ws = path.join(WS_ROOT, path.basename(sceneDir))
  if (fs.existsSync(path.join(ws, '.ws-迁移完成'))) return ws
  if (STRICT) {
    console.error('✗ strict：' + ws + ' 还没迁移（缺 .ws-迁移完成）—— 该场景的内容仍在旧根 ' + sceneDir)
    process.exit(2)
  }
  return sceneDir
}

/** 该场景是否已迁移（只问，不做 fallback） */
export function migrated(sceneDir) {
  return fs.existsSync(path.join(WS_ROOT, path.basename(sceneDir), '.ws-迁移完成'))
}
