# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前版本：`4.0.0` ｜ 磁盘格式：`zhizhang/4.0`

## 1. 本地验证矩阵

> 以下为 `4.0.0` 统一 PI Agent-Native 写作内核、4 层 KV-Cache 前缀引擎、标准 `SKILL.md` 体系、纸感极简 3.0 指挥舱与全套验证后的实测基线：

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 + 代码规范 + 格式 + 架构守卫 | `npm run check` | 通过（`tsc -b` 零错误、`eslint --max-warnings=0` 零警告、`prettier` 全合规、`guard.mjs` 零错误零 `[G-size]` 提示） |
| 技能资产清单与引用完整性 | `npm run assets -- check` | 通过（`schemaVersion: 4`，全部内置 `SKILL.md`、Frontmatter、`references/` 与风格包校验通过，零旧版 `profiles/`、`skill/` 与 `.py` 文件） |
| 自动化测试（Node） | `npm test` | 通过（`15` 份聚合套件：单元测试 `9` 份 + 引擎集成测试 `6` 份，共 `109` 项测试，`0` 失败；含 4 层 KV-Cache 字节稳定、Shared-Prefix Fan-Out、PI Tree Fork/Compact 与 Wave 1–5 回归验证） |
| Web 预览与全仓构建 | `npm run build` | 通过（全仓 TS 包 + `apps/desktop/out/web` + `out/server/web-server.mjs` + `out/server/docx-worker.js` + 预构建 `packages/fanqie/dist/mcp/zhizhang-mcp.mjs`） |
| Electron 桌面端构建与暂存 | `npm run desktop:build` | 通过（主进程 + `asarUnpack` 独立 `docx-worker` + 预加载 + 渲染层 + 离线字体与内置技能资源 `resources/zhizhang/skills/` 暂存） |
| Web 预览模式 E2E + 无障碍 | `npm run test:e2e:web` | 通过（`5/5` 用例全绿：口令门禁、2-Tier 模型连接、番茄建书 + `propose_mutation` 提案卡入库、SSE `Last-Event-ID` 重放、`@axe-core/playwright` zero critical/serious） |
| Electron 桌面端 E2E + 无障碍 | `npm run test:e2e` | 通过（`6/6` 用例全绿：首启 2-Tier 模型连接、番茄建书写章看板、Agent `draft_stage` → 产物卡对照采纳 + KV-Cache 胶囊、`/` 技能面板 + 停止 + `propose_mutation` 入库、头条建文流转、`@axe-core/playwright` zero critical/serious） |
| Windows 原生打包与启动烟雾 | `npm run release:verify` | 已在本地完成 Windows `electron-builder` NSIS/ZIP 打包与 `scripts/check-desktop-package.mjs`（`4.0.0` 启动与 Fuse 烟雾测试）实测通过，同时由 Windows CI `package` 流水线覆盖 |

## 2. 架构守卫基线

由 `scripts/guard.mjs` 与 `scripts/any-baseline.json` 持续守卫（当前巡检范围：`358` 个 TS/TSX 文件、`38` 个 CSS 文件、`6` 份核心文档）：

- **类型安全**：`any = 0`、`! = 0`、`!: = 0`、`as = 14`（由 `guard.mjs` 基于 TypeScript AST 统计真实非 `const` 断言，低于 `any-baseline.json` 基线 `17`）
- **错误与打包规范**：`packages/*/src/`、`apps/desktop/src/{main,server,session}/`、`network.ts` 与 `exports.ts` 裸 `throw new Error(` 为 `0`；`[G-pack]` 禁止安装包带入 `out/web` 与 `out/server`
- **模块健康**：全仓无死导出（`unusedExports = 0`），`[G-size]` 超过 400 行的文件提示为 `0`
- **资产、视觉、规则与文档**：`[G-assets]` 永久禁止旧版 `packages/*/skill/`、`profiles/` 与 `.py` 文件回流；全仓 `.tsx` 零 JSX 中文硬编码；非令牌 CSS 零十六进制色；头条 `PASS_SCORE = 84` 与 `TITLE_MAX = 34` 单一真源于 `packages/toutiao/src/rules/constants.ts`；核心文档数严格控制在 `6` 份

## 3. 工作区包与模块清单

| 包名 | 职责 | 依赖关系 |
| --- | --- | --- |
| `@zhizhang/core` | 纯机制层（`skills/` 标准 `SKILL.md` 三级加载/风格叠加/用户技能 CRUD/校验、`agent/` 共享前缀拼装与 `CacheTelemetry` 缓存遥测、`tool/` 含 `hostOnly` 与角色权能、Schema/`obj`/`model-json`、`AppError`、原子文件/`retryFsOp`、`node:sqlite` + CJK FTS5 `index-db`、写锁/意图日志、`ModelGateway`） | 零外部依赖（仅 `node:*`） |
| `@zhizhang/ui` | 纸感极简 3.0 三层令牌、纯 React 无障碍原语、`useRequestGuard`、状态语义与唯一中文文案门面（`@zhizhang/ui/copy`） | `@zhizhang/core`、React、Markdown |
| `@zhizhang/fanqie` | 番茄长篇领域、8 套内置标准 Skill + 3 套垂直风格包、10 个正交原子工具、5 类专家子代理配置、机械质检、四档节奏、内置 9 类 70 张全索引技法库、L0–L6 上下文引擎与 L5 FTS5 检索、双层记忆（深度冻结零拷贝读缓存）、规划暂存/晋升、事务安全合章与严格过滤 `hostOnly` 的只读 MCP（`@zhizhang/fanqie/mcp`） | `@zhizhang/core` |
| `@zhizhang/toutiao` | 头条图文领域、4 套内置标准 Skill、7 个正交原子工具、纯 TypeScript 内存规则引擎（`PASS_SCORE`/`TITLE_MAX` 单一真源）、统一最新草稿读取、原文逐字证据核验、反刷分监测、交稿单与台账 | `@zhizhang/core` |
| `@zhizhang/workbench` | 单一真源 **50 条**命令注册表（`COMMAND_SPECS` 含 `skills.*`、`fanqie.plan.promote` 与 `fanqie.chapter.review`）、无缝稿纸阅读与源码编辑器（`useReadingPosition` + `useReaderFind` `Ctrl+F` 查找、双列表方向键导航）、跨书偏好隔离与原子草稿暂存 | `@zhizhang/{core,ui,fanqie,toutiao}` |
| `@zhizhang/desktop` | Electron 主进程、`asarUnpack` + `worker_threads` DOCX 打包、127.0.0.1 Web 预览（SSE `Last-Event-ID` 重放环/背压/Cookie 鉴权）、SQLite 索引 PI 树状会话存储、统一 PI Agent 会话内核（4 层 KV-Cache 字节稳定前缀引擎、Shared-Prefix Fan-Out、Mid-Stream Steering、2-Tier 模型路由），以及纸感极简 3.0 React 渲染层（380px 统一 Agent 指挥舱 + 解耦 `DraftCompare` + `SkillsPanel`） | `@zhizhang/{core,ui,fanqie,toutiao,workbench}` |

## 4. 远端 CI 覆盖与外部环境验证项

- **远端 GitHub Actions（`.github/workflows/ci.yml`）**：
  - `paths-ignore` 精确收敛为 `["docs/**", "README.md", "CHANGELOG.md"]`，确保 `packages/*/skills/**/*.md` 技能文档变更必跑全量检查；
  - `check`（Ubuntu，Node 24）：`npm ci` → `npm run check` → `npm run assets -- check` → `npm run build` → Web 预览模式 E2E（`playwright.web.config.mjs`）
  - `test`（Ubuntu + Windows，Node 24）：`npm test`
  - `e2e`（Windows）：Electron 二进制缓存安装 + `npm run test:e2e`（含 `@axe-core/playwright` 主工作区无障碍扫描）
  - `package`（Windows，master / tag / 手动 / workflow_call）：全部前置门禁通过后执行 `electron-builder` NSIS/ZIP 打包、`check-desktop-package.mjs` 启动烟雾验证与 `SHA256SUMS` 生成
- **受外部 API 环境限制的验证项**：
  - 真实付费模型端到端成稿对比基准（自动化测试全程使用 `fake-port.mjs` / `fake-model.mjs` 与 `clock.mjs` 确定性本地桩）
