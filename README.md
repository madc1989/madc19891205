# Starworkbench · 星作工作台

> 把「一个聊天窗口」变成「一间按场景分工的工作室」。
> 跑在 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）引擎上的多场景外壳：**12 个场景，各有一张技能卡、一块面板、一套分工**。

## 它是什么

- **壳**：Electron 窗口，内嵌 DSH 引擎的 Web UI，左边一列场景，点哪个切哪个。
- **场景**：命令 / B站 / 本地电脑 / 自我复盘 / 建造 / 审阅 / 研究 / 调查 / 监视 / 定时器 / 进化 / 视频分解。
- **技能卡**：每个场景一张 `SKILL.md`，写清「归谁、怎么判、硬线在哪」。
- **工具**：`tools/*.mjs`，派单、预读、分诊、归档、修改权、销账……场景之间靠它们协作。

## 三步跑起来

前置：**Node.js 24.9+**、**DSH 引擎**（DeepSeek Harness，本仓库不含引擎本体）。

```bash
# 1. 装一遍：同步场景、挂技能目录、写 config（引擎没起时先跳过建会话）
node setup.mjs --no-sessions

# 2. 装外壳依赖（第一次会下 Electron，慢是正常的）
cd shell && npm install && cd ..

# 3. 起壳（默认 3083，可 DSH_PORT=xxxx 改）
cd shell && npm start
```

进界面后回到仓库根目录，**再跑一次** `node setup.mjs` —— 它会按 12 个场景各建一条会话，
把 sessionId 写回面板定义。之后点场景就能直接对话。

> 只做一遍就能跑：`setup.mjs` 是幂等的，已有 sessionId 的场景会跳过。

## 目录

```
shell/    Electron 外壳（main.js / preload / renderer / 面板实现 / scenarios 运行目录）
tools/    工具集（派单 / 预读 / 分诊 / 归档 / 修改权 / 销账 / 我是谁 …）
scenes/   12 个场景：scenario.json（面板定义）+ context.md + skills/ + scripts/
```

## 不包含什么

会话记录、记忆、凭据、模型配置、备份、日志 —— 这些每台机器自己长出来，一律不进仓库。
```scenarios/*.json` 里的 `sessionId` 全部留空，首次启动自动生成。

## 场景一览

| id | 场景 | id | 场景 |
|---|---|---|---|
| command | 命令 | builder | 建造 |
| bilibili | B站 | review | 审阅 |
| pc-cleanup | 本地电脑 | research | 研究 |
| self-review | 自我复盘 | investigate | 调查 |
| monitor | 监视 | timer | 定时器 |
| evolution | 进化 | video-breakdown | 视频分解 |

## 来源

外壳基础来自 [luanyujia-workbench](https://github.com/mashanglinyu/luanyujia-workbench)（MIT），
本项目在其基础上重写并扩展为 12 场景版；详见 [NOTICE](NOTICE)。
