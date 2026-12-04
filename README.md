# 织章（Zhizhang）

> 基于 PI 内核的 Agent-Native 中文长篇小说与资讯图文写作工作台 · 当前版本：`4.1.0` · 磁盘格式：`zhizhang/4.0`

织章 V4.0 完成从「多阶段表单流水线」到 **统一 PI Agent-Native 写作内核** 的彻底代际升级。全软件以 **Lead Agent + 标准渐进式 `SKILL.md` + 5 类专家子代理 + 正交原子工具集** 为单一创作驱动核心，围绕 **4 层字节稳定 KV-Cache 前缀引擎** 与 **Shared-Prefix Fan-Out** 架构显著提升 Prompt Caching 命中率与响应速度；同时严守 **「AI 起草与暂存，作者裁决落盘」** 原则——所有沙箱候选稿采纳、逐段合并、规划晋升、定稿、合章与 13 类结构化提案卡写入始终由作者显式确认。

---

## 核心能力

| 模块 | 工作区包 | 核心能力摘要 |
| --- | --- | --- |
| **统一 Agent 与技能内核** | `@zhizhang/core` | 标准 `SKILL.md` 三级渐进披露（Level 1 常驻目录索引 → Level 2 正文 + 风格包叠加 → Level 3 `references/` 按需读取）、用户技能 CRUD/派生；`ModeAgentSpec` 与 5 类专家子代理契约（`researcher` / `reviewer` / `drafter` / `extractor` / `planner`）；`CacheTelemetry` 缓存遥测、共享前缀拼装与零外部依赖的 SQLite/FTS5 侧车索引 |
| **番茄长篇 Agent 引擎** | `@zhizhang/fanqie` | **8 套内置标准 Skill**（`/write` `/review` `/revise` `/plan-book` `/plan-outline` `/ledger` `/health` `/dissect`）+ **3 套垂直风格包**（`urban-fast` 都市快爽 / `mystery-noir` 悬疑诡秘 / `ancient-female` 古言大女主）+ 内置 **9 类 70 张只读技法库**；**10 个正交原子工具**（6 只读 + 3 沙箱暂存 + 1 统一高权提案 `propose_mutation`）；L0–L6 动静分层上下文引擎 + SQLite/FTS5 L5 远期检索；双层记忆（`locked` 铁律、`voiceAnchor` 声线锚点、`asOf` 历史时间片、`rollups` 阶段摘要）、事务安全合章、旧书接管与零依赖只读 MCP（`@zhizhang/fanqie/mcp`） |
| **今日头条图文 Agent 引擎** | `@zhizhang/toutiao` | **4 套内置标准 Skill**（`/tt-plan` `/tt-write` `/tt-polish` `/tt-deliver`）+ **7 个正交原子工具**（`tt_read` / `tt_search_ledger` / `tt_quality_gate` / `tt_plan_stage` / `tt_draft_stage` / `tt_patch_propose` / `tt_propose_mutation`）；纯 TypeScript 内存规则质检（`≥ 84` 分且零硬闸）、原文逐字证据核验、反刷分监测、验收修订锁、`交稿单.md` 固定末句与 `ledger.csv` 发稿台账 |
| **纸感极简 3.0 工作台** | `@zhizhang/ui`<br>`@zhizhang/workbench`<br>`apps/desktop` (`@zhizhang/desktop`) | 统一右栏 **Agent 指挥舱**（380px，移除旧流水线与多标签页）：支持 `/` 技能斜杠面板、`@` 章节引用、实时 **KV-Cache 命中率胶囊**、PI 树状会话分叉（Fork）与分支切换、执行中实时纠偏（Mid-Stream Steering）、专家子代理进度卡（`SubagentTraceCard`）、沙箱产物卡（`ArtifactCard`）与 13 类 `ProposalCard` 一键确认；中栏纯稿纸 + 解耦 CSS Subgrid 双稿纸对照（`DraftCompare`）与行内红删绿增浮条；2-Tier 模型配置（`primary` 主模型 + 可选 `fast` 轻快模型）与双协作档位（标准审慎 / 心流流畅）；Electron 原生桌面端与同源 Web 预览共享 **50 条**单源命令契约 |

---

## 快速开始

### 环境要求

- **Node.js**：`≥ 22.13.0`（支持原生 `node:sqlite`，远端 CI 使用 Node `24`）
- **零外部运行时依赖**：全文检校、规则评分、本地 FTS5 检索与桌面打包均使用纯 TypeScript + Node 原生模块，无需 Python 运行时

### 常用命令

```bash
# 安装依赖
npm install

# 启动 Web 本地预览（默认绑定 http://127.0.0.1:3000，自动初始化示例作品）
npm run dev

# 启动 Electron 桌面开发环境
npm run desktop:dev

# 全量静态门禁（tsc -b + eslint --max-warnings=0 + prettier + guard.mjs）
npm run check

# 校验内置 SKILL.md 资产清单与引用完整性
npm run assets -- check

# 运行全部自动化测试（9 份单元测试 + 6 份引擎集成测试，共 112 项）
npm test

# 运行自动化测试并输出 Node 24 原生 V8 源码级覆盖率报告
npm run test:coverage

# 运行 Web 预览模式 Playwright E2E + axe-core 无障碍测试（5 项）
npm run test:e2e:web

# 运行 Electron 桌面端 Playwright E2E + axe-core 无障碍测试（6 项）
npm run test:e2e

# 构建全部 workspace、Web 预览产物与预构建本地 MCP Server
npm run build

# 构建 Electron 桌面端并暂存离线字体与写作技能资源
npm run desktop:build

# 启动番茄长篇只读本地 MCP Server（stdio JSON-RPC 2.0）
npm run mcp -- --work <番茄作品目录>
```

---

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用环境变量 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（`0600` 权限）、树状会话元数据索引（`state.sqlite`）、PI 树状会话记录（`sessions/`）、用户自定义技能（`skills/`）与去敏日志；不随写作文件夹备份或同步。
- **本地写作文件夹**：统一采用 `zhizhang/4.0` 磁盘格式（破坏性升级，不兼容旧 `zhizhang/2.0` 与 `3.0` 格式）：
  - `.zhizhang/`：跨进程租约（`lease.json`）、写锁目录（`.zhizhang-lock/`）、原子意图日志（`intents/`）、可自动重建的 SQLite/FTS5 章节检索侧车（`index.sqlite`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）。
  - `长篇/`：番茄作品目录（`work.json`、`plan/`、`plan/proposals/`、`bible/`、`chapters/`、`candidates/`、`history/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa-report.json`、`交稿单.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：自定义拆书来源与技法参考卡（内置 70 张精选技法卡随引擎只读提供，不混入用户目录）。
- **内置技能唯一真源**：位于 `packages/fanqie/skills/`（8 套 Skill + 3 套 `styles/` 垂直风格包）与 `packages/toutiao/skills/`（4 套 Skill），由 `assets/sources.json`（`schemaVersion: 4`）与 `assets/manifest.json` 校验哈希与引用完整性。

---

## 文档体系

全仓文档严格收敛为 **6 份职责单一的核心文档**（受 `scripts/guard.mjs` `[G-docs]` 门禁约束）：

| 文档 | 核心职责 | 适用读者 |
| --- | --- | --- |
| [README.md](README.md) | 产品定位、V4.0 Agent-Native 能力总览、本地启动命令、目录与隐私边界、文档总索引 | 所有新访客与用户 |
| [使用指南](docs/USER-GUIDE.md) | 桌面/Web 运行方式、纸感极简 3.0 指挥舱（`/` 技能、Steer、Fork、KV-Cache 胶囊）、2-Tier 模型配置与双模式创作流程 | 创作者与终端用户 |
| [写作方法论与创作内核](docs/WRITING.md) | 四大创作原则、标准 `SKILL.md` 三级渐进披露与风格叠加、双模式原子工具与子代理协作、质量底线与资产维护 | 创作者、Skill/方法论维护者 |
| [系统架构与工程基线](docs/ARCHITECTURE.md) | Monorepo 分层图、4 层 KV-Cache 字节稳定前缀引擎、Shared-Prefix Fan-Out、PI Tree 会话、安全边界与测试/CI 基线 | 架构师与核心开发者 |
| [项目状态](docs/STATUS.md) | `4.1.0` 实测验证矩阵、静态守卫零提示基线、构建包体数据、6 个工作区包清单与远端 CI 覆盖 | 开发者与发版审计 |
| [更新日志](CHANGELOG.md) | 按语义版本组织的完整发布历史（作为 GitHub Release 自动提取来源） | 所有用户与贡献者 |
