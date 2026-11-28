# 织章（Zhizhang）

织章是面向中文长篇小说与资讯图文作者的**本地优先写作工作台**，坚持**「AI 起草，作者裁决」**与**「轻快单轨为主，关键节点开启差异化多方案」**。拆书提炼、三级纲要规划、单轨/多路线起稿、红笔审改、双层记忆守护与纯 TypeScript 规则质检交给可暂停、可恢复、预算可控的流水线；**正文采纳、逐处合并、定稿、设定铁律落盘与交稿确认始终由作者拍板**。

## 核心能力

| 创作模式 | 对应包 | 核心工作流 |
| --- | --- | --- |
| **番茄长篇** | `@zhizhang/fanqie` | 轻拆/深拆技法仓与防抄袭红线卡 → 三阶段全书规划（提案隔离）与「卷 → 幕 → 章」三级树及按幕滚动生成章纲 → 动静分层上下文引擎（可缓存静态前缀 + 远到近动态章节包）与零调用发稿前上下文透视 → 写作任务单直推、轻快单轨起稿与关键章 2–3 路差异化盲评 → 自动探测半章续写与专项去 AI 腔/轻润色 → 双层记忆库（实体铁律强锁 + `asOf(N)` 动态切片 + `rollups.json` 卷幕阶段记忆 + 精准上下文感知记账 + 跨书时间线回查）→ 存稿缓冲 KPI 与旧书零模型接管 |
| **今日头条图文** | `@zhizhang/toutiao` | 本地来源登记与正文提取 → 立项卡/标题矩阵（≤ 34 字）/轮换蓝图单步合并 → 资讯/故事/微头条动态路由起稿（默认单轨，可选双切角对比）→ 原文逐字证据核验与来源哈希失效 → 纯 TypeScript 规则质检（≥ 84 分且零硬闸）与反刷分红笔精修 → 验收修订锁、固定末句交稿单与发稿台账 |
| **柔和纸面工作台** | `@zhizhang/ui` + `@zhizhang/workbench` + `@zhizhang/desktop` | 无顶栏三栏布局（平铺左栏 + 浮起离线衬线稿纸 + 三段式快捷流水线与只读助手双卡右栏）、日夜双主题（`day` / `night`）、一色一意（赭橙严格仅表作者裁决）、D3 创作内核仪表盘、发稿前上下文透视器、三级大纲树、多路线对照逐处采纳与只读助手任务单联动 |

## 快速开始

### 环境要求

- Node.js `≥ 22.0.0`（远端 CI 使用 Node `24`；全仓纯 TypeScript 规则引擎，无需 Python 运行时）

### 常用命令

```bash
# 安装依赖
npm install

# 启动 Web 本地预览（http://0.0.0.0:3000，自动初始化示例作品与头条）
npm run dev

# 启动 Electron 桌面开发环境
npm run desktop:dev

# 全量静态检查（tsc -b + ESLint + Prettier + 架构守卫 guard.mjs）
npm run check

# 内置资产清单、上游版本与 stage-map.json 标题切片完整性校验
npm run assets -- check

# 全量自动化测试（Node 单元测试与引擎集成测试）
npm test

# 构建全仓 workspace 与 Web 预览前端产物
npm run build

# 构建并暂存 Electron 桌面端产物（主进程 + 预加载 + 渲染层 + 离线字体许可）
npm run desktop:build
```

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（`0600` 权限）、运行记录、会话历史、自定义方法论覆盖（`profiles/`）与去敏日志；不随写作文件夹同步或备份。
- **本地写作文件夹**：统一采用 `zhizhang/3.0` 磁盘格式：
  - `.zhizhang/`：跨进程租约（`lease.json`）、写锁目录（`.zhizhang-lock/`）、原子意图日志（`intents/`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）。
  - `长篇/`：番茄长篇作品目录（`work.json`、`plan/` 三级纲要与提案隔离、`bible/` 实体铁律与阶段记忆、`chapters/`、`candidates/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa/`、`delivery.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：拆书原文来源与结构化技法参考卡。
- **内置方法论资产**：唯一真源位于 `packages/{fanqie,toutiao}/profiles/default/`，由 `assets/sources.json`（`schemaVersion: 3`）与 `assets/manifest.json` 校验完整性，零旧版 `skill/` 与 Python 资产残留。

## 文档导航

仓库维护 6 份核心文档（受 `scripts/guard.mjs` `[G-docs]` 门禁约束）：

- [写作方法论与创作内核](docs/WRITING.md)：顶层创作哲学、确定性方法体系、番茄长篇与今日头条完整写作逻辑、单一真源规则表与资产维护
- [系统架构与工程基线](docs/ARCHITECTURE.md)：分层依赖边界、核心公共基元、双宿主运行架构、存储与并发安全、性能缓存基线、柔和纸面令牌体系与静态守卫
- [使用指南](docs/USER-GUIDE.md)：柔和纸面三栏工作台、三级大纲树、上下文透视器、设定集铁律与阶段记忆、任务单联动、旧书接管、只读助手与故障排查
- [项目状态](docs/STATUS.md)：最新实测验证矩阵、架构守卫指标、模块清单与远端 CI 覆盖
- [更新日志](CHANGELOG.md)：版本发布、工作流精简与架构清理记录
