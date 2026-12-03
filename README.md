# 织章（Zhizhang）

> 本地优先的中文长篇小说与资讯图文写作工作台 · 当前版本：`3.4.0` · 磁盘格式：`zhizhang/3.0`

织章坚持**「AI 起草，作者裁决」**与**「对话驱动为主，表单按需展开」**。拆书提炼、三级纲要规划、单轨/多路线起稿、红笔审改、双层记忆守护与纯 TypeScript 规则质检由可暂停、可恢复、可追溯用量的流水线执行；写作助手可通过自然语言对话替作者整理并预填**设定集、章纲、章节、作品设置与头条素材来源**，生成内联**提案确认卡**交由作者一键确认落盘——**正文采纳、逐处合并、章节定稿、提案写入、全书规划晋升与头条交稿确认始终由作者显式拍板**。

---

## 核心能力

| 模块 | 工作区包 | 核心能力摘要 |
| --- | --- | --- |
| **番茄长篇** | `@zhizhang/fanqie` | 内置 **9 类 70 张只读技法库**、**3 套内置垂直风格包**（`urban-fast` 都市快爽 / `mystery-noir` 悬疑诡秘 / `ancient-female` 古言大女主，基于 `extends`/`append` 继承）与拆书防抄袭红线；按体量与四档节奏（`fast`/`steady`/`slow`/`layered`）驱动全书三阶段规划与「卷 → 幕 → 章」滚动拖拽章纲；正文机械质检（`inspectChapterText`）+ 单轨/多路线起稿、半章续写与 `deai`/`polish` 精修；动静分层上下文引擎 + SQLite/FTS5 L5 远期章节检索 + 零调用透视；双层记忆（`locked` 铁律、`voiceAnchor` 声线锚点、`asOf` 只读历史时间片、`rollups` 自动阶段摘要、时间线回查）、连载存稿 KPI、跨章接缝体检、事务安全合章（`fanqie.chapter.merge`）、旧书接管、对话提案工具与零依赖只读 MCP（`@zhizhang/fanqie/mcp`） |
| **今日头条图文** | `@zhizhang/toutiao` | 本地来源登记（含对话提案卡一键登记）与网页正文抽取；`plan` 单步合并立项卡、≤ 34 字标题矩阵与轮换结构蓝图；按资讯（`news`）/故事（`story`）/微头条（`micro`）动态路由起稿（默认单轨，可选双切角对比）；原文逐字证据核验与来源哈希失效；纯 TypeScript 规则引擎纯内存质检（`≥ 84` 分且零硬闸，无 `.tmp/` 临时文件）与反刷分定向精修；验收修订锁、`交稿单.md` 固定末句与 `ledger.csv` 发稿台账 |
| **纸感极简工作台 2.0** | `@zhizhang/ui`<br>`@zhizhang/workbench`<br>`apps/desktop` (`@zhizhang/desktop`) | 平铺三栏无顶栏精简布局：中栏去重减负（稿纸零顶栏叠层、次要动作收进更多菜单）、右栏默认单卡以「写作助手」对话为核心入口，流水线低频项统一收进「高级选项」；无缝双击阅读 ↔ 编辑同版式稿纸、行内红删绿增建议浮条与对话内联提案确认卡；CSS Subgrid 行对齐并排双稿纸与零依赖原生 SVG 仪表盘（按需懒加载）；Electron 原生桌面端（离线思源宋体按需加载、`safeStorage`、`asarUnpack` 真多线程 `worker_threads` DOCX 打包）与同源 Web 预览（gzip/ETag + SSE `Last-Event-ID` 重放环与背压防护）共享 58 条单源命令内核 |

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

# 校验内置方法论清单与 stage-map.json 切片完整性
npm run assets -- check

# 运行全部自动化测试（9 份单元测试 + 6 份引擎集成测试，共 119 项）
npm test

# 运行自动化测试并输出 Node 24 原生 V8 源码级覆盖率报告
npm run test:coverage

# 运行 Web 预览模式 Playwright E2E + axe-core 无障碍测试（5 项）
npm run test:e2e:web

# 运行 Electron 桌面端 Playwright E2E + axe-core 无障碍测试（6 项）
npm run test:e2e

# 构建全部 workspace、Web 预览产物与预构建本地 MCP Server
npm run build

# 构建 Electron 桌面端并暂存离线字体与写作资源
npm run desktop:build

# 启动番茄长篇只读本地 MCP Server（stdio JSON-RPC 2.0）
npm run mcp -- --work <番茄作品目录>
```

---

## 数据目录与隐私边界

- **应用状态目录**：`~/.zhizhang/`（可用环境变量 `ZHIZHANG_STATE_ROOT` 覆盖），保存全局设置、系统密钥库加密的 `secrets.bin`（`0600` 权限）、运行与会话元数据索引（`state.sqlite`）、运行记录、助手会话、自定义方法论覆盖（`profiles/`）与去敏日志；不随写作文件夹备份或同步。
- **本地写作文件夹**：统一采用 `zhizhang/3.0` 磁盘格式（可平滑读取 `zhizhang/2.0` 并在下次写入或接管时升级）：
  - `.zhizhang/`：跨进程租约（`lease.json`）、写锁目录（`.zhizhang-lock/`）、原子意图日志（`intents/`）、可自动重建的 SQLite/FTS5 章节检索侧车（`index.sqlite`）、未保存草稿暂存（`drafts/`）与回收站（`trash/`）。
  - `长篇/`：番茄作品目录（`work.json`、`plan/`、`bible/`、`chapters/`、`candidates/`、`history/`、`sources/legacy-import/`）。
  - `头条/`：头条文章目录（`meta.json`、`sources/`、`drafts/`、`qa-report.json`、`交稿单.md`）与发稿台账 `ledger.csv`。
  - `拆书库/`：自定义拆书来源与技法参考卡（内置 70 张精选技法卡随引擎只读提供，不混入用户目录）。
- **内置方法论唯一真源**：位于 `packages/fanqie/profiles/{default,urban-fast,mystery-noir,ancient-female}/` 与 `packages/toutiao/profiles/default/`，由 `assets/sources.json`（`schemaVersion: 3`，5 源）与 `assets/manifest.json`（60 份资产）校验哈希完整性。

---

## 文档体系

全仓文档严格收敛为 **6 份职责单一的核心文档**（受 `scripts/guard.mjs` `[G-docs]` 门禁约束）：

| 文档 | 核心职责 | 适用读者 |
| --- | --- | --- |
| [README.md](README.md) | 产品定位、能力总览、本地启动命令、目录与隐私边界、文档总索引 | 所有新访客与用户 |
| [使用指南](docs/USER-GUIDE.md) | 桌面/Web 运行方式、精简三栏与对话提案操作、设置向导、番茄与头条流程、MCP 与故障排查 | 创作者与终端用户 |
| [写作方法论与创作内核](docs/WRITING.md) | 四大创作原则、确定性 `stage-map.json` 机制、番茄与头条双引擎工作流、质量底线与资产维护 | 创作者、Prompt/方法论维护者 |
| [系统架构与工程基线](docs/ARCHITECTURE.md) | Monorepo 分层图、L0/契约基元、双宿主与 SSE 重放机制、安全边界矩阵、前端性能与测试/CI 基线 | 架构师与核心开发者 |
| [项目状态](docs/STATUS.md) | 当前版本实测验证矩阵、静态守卫零提示基线、构建包体数据、6 个工作区包清单与远端 CI 覆盖 | 开发者与发版审计 |
| [更新日志](CHANGELOG.md) | 按语义版本组织的完整发布历史（作为 GitHub Release 自动提取来源） | 所有用户与贡献者 |
