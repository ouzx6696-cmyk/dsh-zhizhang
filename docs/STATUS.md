# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前版本：`3.2.0` ｜ 磁盘格式：`zhizhang/3.0`

## 1. 本地验证矩阵

> 以下为 `3.2.0` 全仓梳理对齐、写作内核升级、安全加固与文档体系重构后的实测基线：

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 + 代码规范 + 格式 + 架构守卫 | `npm run check` | 通过（`tsc -b` 零错误、`eslint --max-warnings=0` 零警告、`prettier` 全合规、`guard.mjs` 零提示） |
| 资产清单与引用完整性 | `npm run assets -- check` | 通过（`schemaVersion: 3`，唯一真源 `profiles/default/` 51 份资产哈希与 `stage-map.json` 切片全有效，零旧版 `skill/` 与 `.py` 文件） |
| 自动化测试（Node） | `npm test` | 通过（`13` 份聚合套件：单元测试 `7` 份 + 引擎集成测试 `6` 份，共 `96` 项测试，`0` 失败） |
| Web 预览与全仓构建 | `npm run build` | 通过（全仓 TS 包 + `apps/desktop/out/web` + `apps/desktop/out/server`） |
| Electron 桌面端构建与暂存 | `npm run desktop:build` | 通过（主进程 + 预加载 + 渲染层 + 离线字体与写作资源暂存） |
| Electron 桌面端 E2E + 无障碍 | `npm run test:e2e` | 通过（`6/6` 用例全绿，含 `@axe-core/playwright` 主工作区 zero critical/serious 违规） |
| Windows 原生打包与启动烟雾 | `npm run release:verify` | 通过（`electron-builder` NSIS/ZIP 生成、`latest.yml`/ZIP 内容核对、`scripts/check-desktop-package.mjs` Fuse 与打包启动烟雾通过） |

## 2. 架构守卫基线

由 `scripts/guard.mjs` 与 `scripts/any-baseline.json` 持续守卫（当前巡检范围：`351` 个 TS/TSX 文件、`39` 个 CSS 文件、`6` 份核心文档）：

- **类型安全**：`any = 0`、`! = 0`、`!: = 0`、`as = 17`（由 `guard.mjs` 基于 TypeScript AST 统计真实非 `const` 断言，受 `any-baseline.json` 约束只减不增）
- **错误规范**：`packages/*/src/`、`apps/desktop/src/main/` 与 `apps/desktop/src/server/` 裸 `throw new Error(` 为 `0`
- **模块健康**：全仓无死导出（`unusedExports = 0`），`[G-size]` 超过 400 行的文件提示为 `0`
- **资产、视觉、规则与文档**：`[G-assets]` 永久禁止旧版 `packages/*/skill/` 与 `.py` 文件回流；全仓 `.tsx` 零 JSX 中文硬编码；非令牌 CSS 零十六进制色；头条 `PASS_SCORE = 84` 与 `TITLE_MAX = 34` 单一真源于 `packages/toutiao/src/rules/constants.ts`；核心文档数严格控制在 `6` 份

## 3. 工作区包与模块清单

| 包名 | 职责 | 依赖关系 |
| --- | --- | --- |
| `@zhizhang/core` | 纯机制层（Schema/`obj` 可选属性推导/`isRecord`、错误、原子文件/`isEnoent`/乐观锁 `contentRevision`、文本引文定位 `@zhizhang/core/text`、写锁/`isPidAlive`、意图日志/`makeIntentWrite`、流水线与差异化扇出及 `RunRecord.delivery` 持久化、用量统计、模型网关、方法加载与 `createReadMethodTool`） | 零外部依赖（仅 `node:*`） |
| `@zhizhang/ui` | 纸感极简三层令牌、纯 React 无障碍原语、状态语义与收口后的唯一中文文案门面（`@zhizhang/ui/copy`） | `@zhizhang/core`、React、Markdown |
| `@zhizhang/fanqie` | 番茄长篇领域、正文机械质检（`domain/inspect.ts`）、四档节奏（`domain/pace.ts`）、内置 9 类 70 张精选技法库、卷-幕-章三级纲要与按体量裁剪（`short`/`medium`/`long`）、未发布存稿安全合章（`commands/merge-chapters.ts`）、跨章接缝体检、动静分层上下文引擎与唯一真源 `profiles/default/` | `@zhizhang/core` |
| `@zhizhang/toutiao` | 头条图文领域、纯 TypeScript 规则引擎（`PASS_SCORE`/`TITLE_MAX` 单一真源、纯内存 QA 无 `.tmp/` 临时文件）、统一最新草稿读取、四阶段文章流水线、原文逐字证据核验、反刷分监测、交稿单、发稿台账与唯一真源 `profiles/default/` | `@zhizhang/core` |
| `@zhizhang/workbench` | 单一真源 57 条命令注册表（`COMMAND_SPECS` 自动派生类型、校验、策略与 `extraRefresh`）、稿纸阅读与源码编辑器、原子草稿暂存 | `@zhizhang/{core,ui,fanqie,toutiao}` |
| `@zhizhang/desktop` | Electron 主进程、127.0.0.1 Web 预览与 Cookie 鉴权、并行 `RunStore`/目标服务、PI 只读会话引擎（`pi-{adapter,messages}.ts` 隔离）与纸感极简 React 渲染层 | `@zhizhang/{core,ui,fanqie,toutiao,workbench}` |

## 4. 远端 CI 覆盖与外部环境验证项

- **远端 GitHub Actions（`.github/workflows/ci.yml`）**：
  - `check`（Ubuntu，Node 24）：`npm ci` → `npm run check` → `npm run assets -- check` → `npm run build`
  - `test`（Ubuntu + Windows，Node 24）：`npm test`
  - `e2e`（Windows）：Electron 二进制缓存安装 + `npm run test:e2e`（含 `@axe-core/playwright` 主工作区无障碍扫描）
  - `package`（Windows，master / tag / 手动 / workflow_call）：需 `check`、`test`、`e2e` 全部通过后执行 `electron-builder` NSIS/ZIP 打包、`RELEASE-CONDITIONS.json` 记录、`check-desktop-package.mjs` 启动烟雾验证与 `SHA256SUMS` 生成
- **远端发版链路（`.github/workflows/release.yml`）**：
  - 推送 `v*` 标签或手动调度后只读调用 `ci.yml`，校验构建产物签名、版本与 `CHANGELOG.md` 变更摘要并发布 GitHub Release
- **受外部 API 环境限制的验证项**：
  - 真实付费模型端到端成稿对比基准（自动化测试全程使用 `fake-port.mjs` 与 `clock.mjs` 确定性本地桩）
