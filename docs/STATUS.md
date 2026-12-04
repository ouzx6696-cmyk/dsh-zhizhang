# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前包版本：`4.2.0` ｜ 磁盘格式：`zhizhang/4.0`

## 1. 本地验证矩阵

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 + 代码规范 + 格式 + 架构守卫 | `npm run check` | 通过（`tsc -b` 零错误、`eslint --max-warnings=0` 零警告、`prettier` 全合规、`guard.mjs` 零错误、**0 条 `[G-size]` 提示**） |
| 技能资产清单与引用完整性 | `npm run assets -- check` | 通过（`schemaVersion: 4`，番茄 `46` 份 / `9` 技能 / `3` 风格包 + 头条 `33` 份 / `4` 技能，全部 SHA-256、Frontmatter 与 `references/` 一致） |
| 自动化测试（Node） | `npm test` | 通过（`15` 份套件：单元测试 `9` 份 + 引擎集成测试 `6` 份，共 `113` 项测试、`113` 通过、`0` 失败） |
| Web 预览与全仓构建 | `npm run build` | 通过（全仓 TS 包 + `out/web` + `out/server/{web-server.mjs,docx-worker.js}` + `packages/fanqie/dist/mcp/zhizhang-mcp.mjs`，零新增 `node:*` 外部化告警） |
| Electron 桌面端构建与暂存 | `npm run desktop:build` | 通过（主进程 + `asarUnpack` 独立 `docx-worker` + 预加载 + 渲染层 + 离线字体与内置技能资源暂存） |
| Web 预览模式 E2E + 无障碍 | `npm run test:e2e:web` | 通过（`5/5` 全绿，`@axe-core/playwright` zero critical/serious） |
| Electron 桌面端 E2E + 无障碍 | `npm run test:e2e` | 通过（`6/6` 全绿，`@axe-core/playwright` zero critical/serious） |
| Windows 原生打包与启动烟雾 | `npm run release:verify` | 由本地打包烟雾与 Windows CI `package` 流水线覆盖（含 NSIS/ZIP、`scripts/check-desktop-package.mjs` 启动与 Fuse 校验） |

## 2. 架构守卫基线

由 `scripts/guard.mjs` 与 `scripts/any-baseline.json` 持续守卫（巡检范围：`373` 份 TS/TSX、`39` 份 CSS、`6` 份核心文档）：

- **类型安全**：`any = 0`、`! = 0`、`!: = 0`、AST 非 `const` `as = 14`（基线已同步收紧至 `14`）
- **错误与打包规范**：`packages/*/src/`、`apps/desktop/src/{main,server,session}/`、`network.ts` 与 `exports.ts` 裸 `throw new Error(` 为 `0`；`[G-pack]` 禁止桌面包带入 `out/web` 与 `out/server`
- **模块健康**：全仓无死导出（`unusedExports = 0`），`[G-size]` 超 400 行文件提示为 `0`
- **资产、视觉、规则与文档**：`[G-assets]` 禁止旧 `packages/*/skill/` 与 `.py` 文件；全仓 `.tsx` 零 JSX 中文硬编码；非令牌 CSS 零十六进制色；头条 `PASS_SCORE = 84` 与 `TITLE_MAX = 34` 单一真源；核心文档数严格 `≤ 6` 份

## 3. 工作区包与模块清单

| 包名 | 职责 | 依赖关系 |
| --- | --- | --- |
| `@zhizhang/core` | 纯机制层（`skills/` 标准三级加载/风格叠加/用户技能 CRUD、`agent/` 共享前缀与缓存遥测、`tool/`、`schema/`、`AppError`、原子文件与 `retryFsOp`、`node:sqlite` + CJK FTS5 `index-db`、写锁/意图日志、`ModelGateway`） | 零外部依赖（仅 `node:*`） |
| `@zhizhang/ui` | 纸感极简 3.0 三层令牌、纯 React 无障碍原语、`useRequestGuard`、状态语义与唯一中文文案门面（`@zhizhang/ui/copy`） | `@zhizhang/core`、React、Markdown |
| `@zhizhang/fanqie` | 番茄长篇领域、9 套内置 Skill + 3 套风格包 + 6 份冷启动样稿、10 个原子工具、5 类子代理配置、自然呼吸门禁、四层知情边界、单一动态热态账与 60 行健康度、生命周期脉搏、9 类 70 张技法库、L0–L6 上下文引擎、浏览器安全出口（`./schemas`、`./studio`）与只读 MCP（`./mcp`） | `@zhizhang/core` |
| `@zhizhang/toutiao` | 头条图文领域、4 套内置 Skill、7 个原子工具、纯 TypeScript 内存规则引擎、原文逐字证据核验、反刷分监测、交稿单与台账 | `@zhizhang/core` |
| `@zhizhang/workbench` | 单一真源 **50 条**命令注册表（`COMMAND_SPECS`）、无缝稿纸阅读与源码编辑器、跨书偏好隔离与原子草稿暂存 | `@zhizhang/{core,ui,fanqie,toutiao}` |
| `@zhizhang/desktop` | Electron 主进程、`worker_threads` DOCX 打包、127.0.0.1 Web 预览、SQLite 索引 PI 树状会话存储、统一 PI Agent 会话内核（多会话运行槽、4 层 KV-Cache 前缀、分支纪元压缩与 Handoff、Shared-Prefix Fan-Out、Mid-Stream Steering、2-Tier 路由）与纸感极简 3.0 渲染层（指挥舱、按幕连读、大纲脉搏栏、解耦双稿纸对照） | `@zhizhang/{core,ui,fanqie,toutiao,workbench}` |

## 4. 远端 CI 覆盖与外部边界

- **GitHub Actions（`.github/workflows/ci.yml`）**：
  - `paths-ignore` 精确收敛为 `["docs/**", "README.md", "CHANGELOG.md"]`，确保 `packages/*/skills/**/*.md` 变更必跑全量检查；
  - `check`（Ubuntu，Node 24）：`npm ci` → `npm run check` → `npm run assets -- check` → `npm run build` → Web 预览 E2E
  - `test`（Ubuntu + Windows，Node 24）：`npm test`
  - `e2e`（Windows）：Electron 二进制缓存 + `npm run test:e2e`（含 `@axe-core/playwright`）
  - `package`（Windows，master / tag / 手动 / workflow_call）：NSIS/ZIP 打包、`check-desktop-package.mjs` 启动烟雾与 `SHA256SUMS` 生成
- **受外部环境限制项**：真实付费模型端到端成稿对比基准（自动化测试全程使用 `fake-port.mjs` / `fake-model.mjs` 与 `clock.mjs` 本地确定性桩）
