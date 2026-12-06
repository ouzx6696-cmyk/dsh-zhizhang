# 织章（Zhizhang）

> 基于 PI 内核的本地优先中文长篇小说与资讯图文写作工作室 · 磁盘格式：`zhizhang/5.0`（自动无损兼容 `zhizhang/4.0`）

织章以 **Lead Agent + 标准渐进式 `SKILL.md` + 5 类专家子代理 + 正交原子工具集** 为统一创作内核，围绕 **4 层字节稳定 KV-Cache 前缀引擎**、**同书多会话并发运行槽** 与 **以「幕」为单元的长篇呼吸节奏** 构建流畅的本地协作工作台；同时严守 **「AI 起草与暂存，作者裁决落盘」** 原则——所有沙箱候选稿采纳、逐段合并、规划晋升、定稿、合章与 13 类结构化提案卡写入均由作者显式确认。

---

## 核心能力

| 模块 | 工作区包 | 核心能力 |
| --- | --- | --- |
| **统一 Agent 与技能内核** | `@zhizhang/core` | 标准 `SKILL.md` 三级渐进披露与可插拔兼容层（多根发现/外部目录挂载/热插拔启停/块标量与无头推断/任意相对参考/外部工具映射桥）；5 类专家子代理契约（`researcher` / `reviewer` / `drafter` / `extractor` / `planner`）；`CacheTelemetry` 缓存遥测与零外部依赖的 SQLite/FTS5 侧车索引 |
| **番茄长篇写作工作室** | `@zhizhang/fanqie` | **9 套内置标准 Skill**（`/write` `/review` `/revise` `/plan-book` `/plan-outline` `/ledger` `/health` `/dissect` `/takeover`）+ **3 套垂直风格包** + **6 份冷启动流派样稿**（原生样段满 2 段自动锁止）+ **9 类 70 张只读技法库**；**10 个正交原子工具**；自然呼吸意图门禁、被动不变量声明、四层知情边界、单一动态热态账（60 行健康度与三向沉降）、创作生命周期脉搏、事务安全合章与零依赖只读 MCP（`@zhizhang/fanqie/mcp`） |
| **今日头条图文引擎** | `@zhizhang/toutiao` | **4 套内置标准 Skill**（`/tt-plan` `/tt-write` `/tt-polish` `/tt-deliver`）+ **7 个正交原子工具**；纯 TypeScript 内存规则质检（`≥ 84` 分且零硬闸）、原文逐字证据核验、反刷分监测、验收修订锁、`交稿单.md` 固定末句与 `ledger.csv` 发稿台账 |
| **纸感极简 4.0 工作台** | `@zhizhang/ui`<br>`@zhizhang/workbench`（纯无头契约/编辑内核）<br>`apps/desktop` (`@zhizhang/desktop`) | 顶栏统合工作面（`正文 · 按幕连读 · 大纲 · 设定 · 对照`）、左栏直出章节/文章列表（零 Portal）、四合一伴写侧屉；右栏 **380px 统一 Agent 指挥舱**（多会话独立运行槽、按分支结构化纪元压缩、流式分段 Markdown 渲染、一键 Handoff、Fork 分叉与 Steer 实时纠偏）；Electron 桌面端（单一复用 `zhizhang:rpc` 通道）与同源 Web 预览共享 **51 条**单源命令契约 |

---

## 快速开始

### 环境要求

- **Node.js**：`≥ 22.13.0`（支持原生 `node:sqlite`，CI 使用 Node `24`）
- **轻依赖纯 TypeScript 内核**：`@zhizhang/core`、`@zhizhang/fanqie`、`@zhizhang/toutiao` 零外部运行时依赖（质检、诊断与 FTS5 检索均使用纯 TypeScript + Node 原生能力）；桌面端 DOCX 打包使用第三方 `docx` 包，UI 与桌面端依赖 React / Electron 等运行库

### 常用命令

```bash
# 安装依赖
npm install

# 启动 Web 本地预览（默认绑定 http://127.0.0.1:3000，可用 ZHIZHANG_WEB_HOST / HOST 与 PORT 覆盖）
npm run dev

# 启动 Electron 桌面开发环境
npm run desktop:dev

# 全量静态门禁（tsc -b + eslint --max-warnings=0 + prettier + guard.mjs）
npm run check

# 校验内置 SKILL.md 资产清单、哈希与引用完整性
npm run assets -- check

# 运行全部自动化测试（11 份单元测试 + 6 份引擎集成测试）
npm test

# 基于当前改动运行最小闭环静态检查与回归测试（或启动增量监听）
npm run maintain:changed
npm run maintain:watch

# 全量统合体检（静态门禁 + 测试 + 构建零告警 + CSS @layer 不变量 + 可选 E2E，报告写入 .cache/maintain/report.json）
npm run maintain -- doctor --build --e2e

# 汇总运行期 main.log 异常与渲染层上报错误
npm run maintain -- logs

# 运行自动化测试并输出 V8 源码级覆盖率报告
npm run test:coverage

# 运行 Web 预览模式 Playwright E2E + axe-core 无障碍测试
npm run test:e2e:web

# 运行 Electron 桌面端 Playwright E2E + axe-core 无障碍测试
npm run test:e2e

# 构建全仓 workspace、Web 预览与预构建本地 MCP Server
npm run build

# 构建 Electron 桌面端并暂存离线字体与内置技能资源
npm run desktop:build

# 启动番茄长篇只读本地 MCP Server（stdio JSON-RPC 2.0）
npm run mcp -- --work <番茄作品目录>
```

---

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用环境变量 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（POSIX 强制 `0600` 权限，Windows 依赖用户目录 ACL 继承）、SQLite-first PI 树状会话库（`state.sqlite` Schema v5，自动无损迁移历史 `sessions/` JSON）、用户自定义技能（`skills/`）与按规则去敏的日志；不随写作文件夹备份或同步。
- **本地写作文件夹（`zhizhang/5.0`）**：
  - `.zhizhang/`：跨进程租约（`lease.json`）、可自动重建的 SQLite/FTS5 检索侧车（`index.sqlite`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）；写锁目录位于被锁资源路径的同级目录（`.zhizhang-lock-<kind>-<basename>`），原子意图日志位于各作品/文章/拆书库目录的 `.journal/`。
  - `长篇/`：番茄作品目录（`work.json`、`plan/`、`plan/proposals/`、`bible/bible.json` 单文件原子设定集并自动无损迁移归档旧版 9 文件、`chapters/`、`candidates/`、`history/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa-report.json`、`交稿单.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：自定义拆书来源与技法参考卡（内置 70 张精选技法卡随引擎只读提供，不混入用户目录）。
- **内置技能真源**：`packages/fanqie/skills/`（9 套 Skill + `5` 份 `_shared/` 共享参考 + 3 套风格包）与 `packages/toutiao/skills/`（4 套 Skill），由 [assets/sources.json](assets/sources.json) 与 [assets/manifest.json](assets/manifest.json) 校验一致性、零重复与零孤儿参考。

---

## 文档导航

全仓文档严格收敛为 **6 份职责单一的核心文档**（受 `scripts/guard.mjs` `[G-docs]` 门禁约束）：

### 给创作者
| 文档 | 核心职责 |
| --- | --- |
| [使用指南](docs/USER-GUIDE.md) | 桌面/Web 运行方式、纸感极简 3.0 工作台、多会话指挥舱、按幕连读与接缝透视、2-Tier 模型配置与双模式创作流程 |
| [写作方法论与创作内核](docs/WRITING.md) | 四大创作原则、标准 `SKILL.md` 三级渐进披露、自然呼吸与四层知情边界、热态 60 行新陈代谢、双模式原子工具与资产维护 |

### 给开发者与维护者
| 文档 | 核心职责 |
| --- | --- |
| [系统架构与工程基线](docs/ARCHITECTURE.md) | Monorepo 分层边界、4 层 KV-Cache 前缀引擎、多会话运行槽与分支纪元压缩、Shared-Prefix Fan-Out、安全边界与测试/守卫架构 |
| [项目状态](docs/STATUS.md) | 本地与 CI 验证矩阵、静态守卫基线数据、6 个工作区包职责清单与外部环境边界 |

### 发版记录
| 文档 | 核心职责 |
| --- | --- |
| [更新日志](CHANGELOG.md) | 按语义版本整理的完整变更历史（同步作为 GitHub Release 自动提取来源） |
