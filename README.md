# 织章（Zhizhang）

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

> 本地优先的中文写作工作室：番茄长篇小说 + 今日头条图文，Electron 桌面端与 Web 本地预览共用同一后端。

| 项 | 当前值 |
| --- | --- |
| 包版本 | `7.0.0`（7 份 `package.json` 与 `APP_VERSION` 一致） |
| 本轮交付 | [V7.0.0 全量优化交付与验收](docs/STATUS.md#7-v700-全量优化交付与验收) |
| 界面与工作流 | **静墨书案**前端 + 番茄长篇引擎 + 今日头条三赛道 |
| 磁盘格式 | `zhizhang/6.0`（严格校验，不兼容更早格式） |
| 运行环境 | Node.js `>= 22.19.0`（依赖内置 `node:sqlite`） |
| 项目基线 | 详见 [项目状态](docs/STATUS.md) 与 [更新日志](CHANGELOG.md) |

## 它是什么

织章是一个面向作者的 AI 协作工作台。核心约定只有一条：**AI 负责检索、起草和暂存，作者负责裁决和落盘**。正文采纳、定稿、合章、设定写入、头条交稿与发布标记等改动正式文件的操作，都需要作者在界面上显式确认。

- **番茄长篇**：独立创作基因（故事类型 / 叙述风格 / 兑现节奏 / 作者约定）、免建档试写与多章候选试读、立项与卷幕规划、章节起稿、双轨 16 码机械诊断、按幕连读、设定集与伏笔账、盘面持久化快照验真的旧书 TXT/目录接管、`.txt`/`.docx` 导出。
- **今日头条**：立项卡与标题矩阵、确定性三赛道路由（`news` / `story` / `micro`）、纯 TypeScript 规则质检、来源逐字核验、验收→交稿→已发全周期闭环与台账联动恢复。
- **静墨书案工作台与 Agent 内核**：1280px 三区共存（作品目录 + 稿纸 + 统一四签伴写栏）、Lead Agent + 5 类专家子代理、三态认知隔离（构盘 / 写手 / 审改）、标准 `SKILL.md` 渐进加载（61 份资产）、4 层字节稳定 KV-Cache 前缀、作品级模型去向策略（自动清理失效路径）与同书多会话并发。

## 仓库结构

| 层 | 包 | 一句话职责 |
| --- | --- | --- |
| L0 | `packages/core`（`@zhizhang/core`） | 零第三方依赖的模式无关机制层：模式插件契约、技能发现、通用文档 SQLite/FTS5（Schema v4）、原子写、通用写锁与日志、路径沙箱、文本解码 |
| L1 | `packages/ui`（`@zhizhang/ui`） | 静墨书案 CSS 令牌（日/夜主题）、UI 原语、唯一中文文案门面与状态映射 |
| L1.5 | `packages/agent`（`@zhizhang/agent`） | 会话管理、Agent 循环、前缀引擎、三态守卫、压缩与分支、子代理扇出 |
| L2 | `packages/fanqie`（`@zhizhang/fanqie`） | 番茄长篇引擎：10 个工具、9 套技能（28 份资产）、章节索引适配、诊断、上下文装配、只读 MCP |
| L2 | `packages/toutiao`（`@zhizhang/toutiao`） | 今日头条引擎：7 个工具、4 套技能（33 份资产）、规则质检、确定性赛道路由、台账 |
| L3 | `apps/desktop`（`@zhizhang/desktop`） | Electron 主进程、Web 预览服务、PI 模型适配、静墨书案 React 渲染层、56 条命令契约 |

分层规则、目录地图和扩展方法见 [系统架构](docs/ARCHITECTURE.md)。

## 快速开始

```bash
npm ci                      # 按 lockfile 安装依赖
npm run dev                 # Web 本地预览，默认 http://127.0.0.1:3000
npm run desktop:dev         # Electron 桌面端开发模式
```

Windows PowerShell 如果禁止运行 `npm.ps1`，请改用 `npm.cmd`，例如 `npm.cmd run dev`。

### 常用命令

| 用途 | 命令 |
| --- | --- |
| 静态门禁 | `npm run check`（`tsc -b` + ESLint 零告警 + Prettier + `guard.mjs`） |
| 技能资产校验 | `npm run assets -- check`；修改技能后先 `npm run assets -- manifest` |
| 单元 / 契约 / 集成测试 | `npm test`（可加 `-- --unit`、`--contract`、`--integration` 或路径子串过滤） |
| 增量闭环 | `npm run maintain:changed`；常驻监听 `npm run maintain:watch`；无 Git 源码包请用 `npm run verify` |
| 一键验收 | `npm run verify`（静态检查、测试、双端构建、不变量、Web E2E） |
| 端到端与视觉 | `npm run test:e2e:web` / `npm run test:e2e:interaction` / `npm run test:visual` / `npm run test:e2e`（Electron） |
| 构建 | `npm run build`（Web + MCP）/ `npm run desktop:build`（桌面） |
| 打包 | `npm run desktop:pack`（NSIS）/ `npm run desktop:portable`（ZIP） |
| 发行前总检 | `npm run release:verify`（仅 Windows） |
| 清理 | `npm run clean`；连同安装包一起清理用 `npm run clean -- --release` |
| 性能基准 | `npm run bench:chapters` / `bench:workflows` / `bench:context` |
| 只读 MCP | `npm run mcp -- --work <番茄作品目录>` |

## 数据放在哪里

- **应用状态**：桌面端为 `~/.zhizhang/`（可用 `ZHIZHANG_STATE_ROOT` 覆盖），包含设置、加密密钥 `secrets.bin`、会话库 `state.sqlite`、用户技能 `skills/` 和诊断日志。Web 预览固定使用仓库内的 `.cache/web-preview/`。
- **写作文件夹**：`长篇/`（番茄作品）、`头条/`（文章与 `ledger.csv`）、`拆书库/`，以及元数据目录 `.zhizhang/`（租约、索引、回收站、随书技能）。完整布局见 [系统架构 · 存储](docs/ARCHITECTURE.md#4-存储布局)。
- **备份与还原**：作品与会话分开选取，请参考 [使用指南 · 备份](docs/USER-GUIDE.md#6-提案中断备份与恢复)，不要递归备份整个状态目录。
- **内置技能真源**：`packages/fanqie/skills/` 与 `packages/toutiao/skills/`，由 [manifest.json](assets/manifest.json) 校验哈希。

## 文档

仓库文档固定为 6 份，由 `guard.mjs` 的 `[G-docs]`（数量 ≤ 6）和 `[G-links]`（本地链接有效）守卫；前端设计方案与原型归档见 [静墨书案设计方案](design/studio/README.md)（已于 `v6.0.0` 落地）。

| 读者 | 文档 | 内容 |
| --- | --- | --- |
| 作者 / 使用者 | [使用指南](docs/USER-GUIDE.md) | 安装运行、界面布局、模型配置、长篇与头条流程、备份恢复、快捷键 |
| 作者 / 提示词维护者 | [写作方法论](docs/WRITING.md) | 创作原则、技能体系、两个引擎的工具与规则、技能资产维护 |
| 开发者 | [系统架构](docs/ARCHITECTURE.md) | 分层与源码地图、核心契约、运行时不变量、存储与安全、开发流程与扩展清单 |
| 维护者 | [项目状态](docs/STATUS.md) | 当前真实基线：版本标识、规模、验证结果、已知缺口与待办 |
| 所有人 | [更新日志](CHANGELOG.md) | 按版本记录的变更历史，也是 GitHub Release 说明的来源 |

## 许可证

本项目自 2026-12-20 起按 [MIT + NO CLAUDE License（MITNC-1.0）](LICENSE) 提供。该许可证属于 **source-available（源代码可用）** 许可证，而非 OSI 认可的开源许可证。此前已发布的版本仍按其发布时随附的许可证提供；第三方组件继续适用各自的许可证。
