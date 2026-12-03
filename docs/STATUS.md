# 项目状态

> 导航：[项目总览](../README.md) ｜ [使用指南](USER-GUIDE.md) ｜ [写作方法论与创作内核](WRITING.md) ｜ [系统架构与工程基线](ARCHITECTURE.md) ｜ [更新日志](../CHANGELOG.md)

当前版本：`3.4.0` ｜ 磁盘格式：`zhizhang/3.0`

## 1. 本地验证矩阵

> 以下为 `3.4.0` 写作台减负与 Agent 提案填表、架构/性能/安全/测试体系全量优化及文档重构后的实测基线：

| 检查项 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 + 代码规范 + 格式 + 架构守卫 | `npm run check` | 通过（`tsc -b` 零错误、`eslint --max-warnings=0` 零警告、`prettier` 全合规、`guard.mjs` 零错误零体积提示） |
| 资产清单与引用完整性 | `npm run assets -- check` | 通过（`schemaVersion: 3`，资产清单与方案阶段映射与磁盘一致，零旧版 `skill/` 与 `.py` 文件） |
| 自动化测试（Node） | `npm test` | 通过（`15` 份聚合套件：单元测试 `9` 份 + 引擎集成测试 `6` 份，共 `119` 项测试，`0` 失败） |
| 测试覆盖率采样（Node 24） | `npm run test:coverage` | 通过（`.cache/zhizhang-test` 启用 V8 原生 `--experimental-test-coverage` + 内联 SourceMap，`119/119` 全绿） |
| Web 预览与全仓构建 | `npm run build` | 通过（全仓 TS 包 + `apps/desktop/out/web` + `out/server` + 预构建 `zhizhang-mcp.mjs`；`StudioDashboard` `10.42 kB`，`Studio` `67.59 kB`） |
| Electron 桌面端构建与暂存 | `npm run desktop:build` | 通过（主进程 + `asarUnpack` 独立 `docx-worker` + 预加载 + 渲染层 + 离线字体与写作方案资源暂存；已彻底卸载 `d3`/`@types/d3` 精简 70 个传递包） |
| Web 预览模式 E2E + 无障碍 | `npm run test:e2e:web` | 通过（`5/5` 用例全绿：口令门禁、模型连接、番茄建书 + 提案卡入库、SSE `Last-Event-ID` 重放、`@axe-core/playwright` zero critical/serious） |
| Electron 桌面端 E2E + 无障碍 | `npm run test:e2e` | 通过（`6/6` 用例全绿：含 Agent 提案卡落盘校验与 `@axe-core/playwright` zero critical/serious 违规） |
| Windows 原生打包与启动烟雾 | `npm run release:verify` | 由 Windows CI `package` 流水线与发版验证覆盖（`electron-builder` NSIS/ZIP、`latest.yml`、`scripts/check-desktop-package.mjs` Fuse 烟雾） |

## 2. 架构守卫基线

由 `scripts/guard.mjs` 与 `scripts/any-baseline.json` 持续守卫（当前巡检范围：`381` 个 TS/TSX 文件、`40` 个 CSS 文件、`6` 份核心文档）：

- **类型安全**：`any = 0`、`! = 0`、`!: = 0`、`as = 17`（由 `guard.mjs` 基于 TypeScript AST 统计真实非 `const` 断言，受 `any-baseline.json` 约束只减不增）
- **错误规范**：`packages/*/src/`、`apps/desktop/src/main/` 与 `apps/desktop/src/server/` 裸 `throw new Error(` 为 `0`
- **模块健康**：全仓无死导出（`unusedExports = 0`），`[G-size]` 超过 400 行的文件提示为 `0`
- **资产、视觉、规则与文档**：`[G-assets]` 永久禁止旧版 `packages/*/skill/` 与 `.py` 文件回流；全仓 `.tsx` 零 JSX 中文硬编码；非令牌 CSS 零十六进制色；头条 `PASS_SCORE = 84` 与 `TITLE_MAX = 34` 单一真源于 `packages/toutiao/src/rules/constants.ts`；核心文档数严格控制在 `6` 份

## 3. 工作区包与模块清单

| 包名 | 职责 | 依赖关系 |
| --- | --- | --- |
| `@zhizhang/core` | 纯机制层（Schema/`obj`/`model-json`、`AppError`/`isErrorCode`、原子文件/`retryFsOp`/`normalizePathKey`、文本引文定位、`node:sqlite` 重入句柄复用 + CJK FTS5 侧车 `index-db`、写锁/意图日志、`StageRunner`/`ModelGateway`、`ModeModule` 模式解耦、`defineTool` 含 `hostOnly` 标记、方法加载与 `createReadMethodTool`） | 零外部依赖（仅 `node:*`） |
| `@zhizhang/ui` | 纸感极简三层令牌、纯 React 无障碍原语（`<Field>` 自动关联 `id`/`aria-describedby`、`Dialog` 含 `aria-labelledby` 与防拖出误关）、`useRequestGuard`、状态语义与唯一中文文案门面（`@zhizhang/ui/copy`） | `@zhizhang/core`、React、Markdown |
| `@zhizhang/fanqie` | 番茄长篇领域、机械质检、四档节奏、内置 9 类 70 张全索引技法库、3 套垂直风格包、三级纲要与裁剪、L5 FTS5 检索与 L3/L6 排序、双层记忆（深度冻结零拷贝读缓存、防 TOCTOU 双签名核验与随机 nonce 意图）、4 个零副作用提案工具、事务安全合章、接缝体检与严格过滤 `hostOnly` 的只读 MCP（`@zhizhang/fanqie/mcp`） | `@zhizhang/core` |
| `@zhizhang/toutiao` | 头条图文领域、纯 TypeScript 规则引擎（`PASS_SCORE`/`TITLE_MAX` 单一真源、纯内存 QA）、统一最新草稿读取、来源提案工具、四阶段文章流水线、原文逐字证据核验、反刷分监测、交稿单与台账 | `@zhizhang/core` |
| `@zhizhang/workbench` | 单一真源 58 条命令注册表（`COMMAND_SPECS` 自动派生类型、校验、策略与 `extraRefresh`）、无缝稿纸阅读与源码编辑器（共享 `useReadingPosition` + `useReaderFind` `Ctrl+F` 查找、双列表方向键导航）、跨书偏好隔离与竞态守卫、原子草稿暂存 | `@zhizhang/{core,ui,fanqie,toutiao}` |
| `@zhizhang/desktop` | Electron 主进程、`asarUnpack` + `worker_threads` DOCX 打包、127.0.0.1 Web 预览（SSE 单调 `id:` / `Last-Event-ID` 断线重放 / 背压 / 代理限流 / 优雅退出）、SQLite 索引 `RunStore`（`listPaused` / `listAllSummaries`）、基于 `pi-ai` 的只读与提案会话引擎（含工具 Schema Token 计量），以及 RAF 独立流式状态、零依赖原生 SVG 仪表盘（`dashboard-svg.ts`，已卸载 `d3`）与 `≤ 960px` 抽屉响应式的纸感极简 2.0 React 渲染层 | `@zhizhang/{core,ui,fanqie,toutiao,workbench}` |

## 4. 远端 CI 覆盖与外部环境验证项

- **远端 GitHub Actions（`.github/workflows/ci.yml`）**：
  - `paths-ignore` 精准收敛为 `["docs/**", "README.md", "CHANGELOG.md"]`，确保 `packages/*/profiles/**/*.md` 写作方法文档变更必跑全量检查；
  - `check`（Ubuntu，Node 24）：`npm ci` → `npm run check` → `npm run assets -- check` → `npm run build` → Web 预览模式 E2E（`playwright.web.config.mjs`）
  - `test`（Ubuntu + Windows，Node 24）：`npm test`
  - `e2e`（Windows）：Electron 二进制缓存安装 + `npm run test:e2e`（含 `@axe-core/playwright` 主工作区无障碍扫描）
  - `package`（Windows，master / tag / 手动 / workflow_call）：复用 Electron 二进制缓存，需 `check`、`test`、`e2e` 全部通过后执行 `electron-builder` NSIS/ZIP 打包、`RELEASE-CONDITIONS.json` 记录、`check-desktop-package.mjs` 启动烟雾验证与 `SHA256SUMS` 生成
- **远端发版链路（`.github/workflows/release.yml`）**：
  - 推送 `v*` 标签或手动调度后只读调用 `ci.yml`，校验构建产物签名、版本与 `CHANGELOG.md` 变更摘要并发布 GitHub Release
- **受外部 API 环境限制的验证项**：
  - 真实付费模型端到端成稿对比基准（自动化测试全程使用 `fake-port.mjs` 与 `clock.mjs` 确定性本地桩）
